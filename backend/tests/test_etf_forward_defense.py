import pandas as pd
import pytest

from quant.db import connect, migrate
from quant.defense import analyze_failures, evaluate_defense_mode, floor_tw_tick
from quant.etf_allocator import compute_etf_plan
from quant.exit_machine import ClosedTrade
from quant.forward_account import restore_forward_from_snapshot, step_forward_account
from quant.mock import make_backtest_universe, make_index


def test_tw_tick_rounding_prevents_invalid_orders():
    assert floor_tw_tick(142.06) == 142.0   # 100~500 tick = 0.5
    assert floor_tw_tick(139.88) == 139.5
    assert floor_tw_tick(48.37) == 48.35    # 10~50 tick = 0.05
    assert floor_tw_tick(85.99) == 85.9     # 50~100 tick = 0.1
    assert floor_tw_tick(625.7) == 625.0    # 500~1000 tick = 1.0


def test_etf_allocator_bull_overheat_and_bear_regimes(cfg):
    # 1. Normal bull index
    idx_bull = make_index(n=120, drift=0.0005)
    plan_bull = compute_etf_plan(
        idx_bull, price_006208=110.0, price_00631l=220.0, cfg=cfg,
        existing_cash_budget=100_000, monthly_budget=10_000,
        held_006208_shares=100, held_00631l_shares=50,
    )
    assert plan_bull.etf_006208.monthly_buy_shares > 0
    assert plan_bull.monthly_to_swing_ntd > 0

    # 2. Overheated spike (> +12% above MA60) -> 00631L recommends SELL_HIGH_LOCK (< 0 delta)
    idx_hot = idx_bull.copy()
    for k in range(-8, 0):
        idx_hot.iloc[k, idx_hot.columns.get_loc("close")] *= 1.15
        idx_hot.iloc[k, idx_hot.columns.get_loc("high")] *= 1.16
    plan_hot = compute_etf_plan(
        idx_hot, price_006208=125.0, price_00631l=280.0, cfg=cfg,
        existing_cash_budget=50_000, monthly_budget=10_000,
        held_006208_shares=200, held_00631l_shares=120,
    )
    assert plan_hot.etf_00631l.signal == "SELL_HIGH_LOCK"
    assert plan_hot.etf_00631l.rebalance_delta_shares < 0

    # 3. Bear protection (< MA60 & MA60 falling) -> BEAR_REDUCE on 00631L
    closes = [20000.0] * 60 + [20000.0 - 80 * i for i in range(1, 40)]
    idx_bear = pd.DataFrame({
        "open": closes, "high": closes, "low": closes, "close": closes,
    })
    plan_bear = compute_etf_plan(
        idx_bear, price_006208=95.0, price_00631l=160.0, cfg=cfg,
        existing_cash_budget=80_000, monthly_budget=10_000,
        held_006208_shares=100, held_00631l_shares=100,
    )
    assert plan_bear.is_bear_protection
    assert plan_bear.etf_00631l.signal == "BEAR_REDUCE"
    assert plan_bear.etf_00631l.monthly_buy_shares == 0


def test_defense_three_tiers_and_failure_attribution(cfg):
    loss_fb = ClosedTrade("A", "d1", "d2", 100, 95, 100, -500, 20, 20, 29, -569, -1.1, 1, "STOP_LOSS")
    # Normal with 1 loss
    d_norm = evaluate_defense_mode([loss_fb], 0.02, cfg)
    assert d_norm.mode == "NORMAL" and d_norm.risk_scale == 1.0

    # 3 consecutive losses -> DEFENSIVE_HALF (0.75% risk, max 2 positions)
    d_half = evaluate_defense_mode([loss_fb, loss_fb, loss_fb], 0.04, cfg)
    assert d_half.mode == "DEFENSIVE_HALF"
    assert d_half.effective_risk_pct == pytest.approx(0.0075)
    assert d_half.max_positions == 2

    # 15% drawdown -> CIRCUIT_BREAKER (0 positions)
    d_cb = evaluate_defense_mode([loss_fb], 0.16, cfg)
    assert d_cb.mode == "CIRCUIT_BREAKER" and d_cb.max_positions == 0

    attr = analyze_failures([loss_fb, loss_fb])
    assert attr.false_breakout_count == 2
    assert "假突破" in attr.dominant_issue


def test_forward_account_starts_clean_and_executes_next_day_without_past_leakage(cfg):
    u_full = make_backtest_universe(n=160)
    # Day 1 (inception): slice to n-1 (bar 158), queue a BUY order
    u_day1 = make_backtest_universe(n=160)
    u_day1.index = u_full.index.iloc[:-1]
    u_day1.prices = {k: v.iloc[:-1] for k, v in u_full.prices.items()}

    conn = connect()
    migrate(conn)
    d1_str = str(u_day1.index.index[-1].date())

    cand_day1 = [{
        "code": "3000", "name": "晶創光電", "industry": "半導體",
        "close": float(u_day1.prices["3000"]["close"].iloc[-1]),
        "atr14": 1.2,
        "stop_price": float(u_day1.prices["3000"]["close"].iloc[-1]) - 2.5,
    }]
    fwd1 = step_forward_account(conn, d1_str, u_day1, cand_day1, True, cfg, default_budget=50_000)
    # Crucially: 0 past trades imported! Win rate starts clean at 0/0!
    assert fwd1["stats"]["total_trades"] == 0
    assert fwd1["active_positions"] == []
    assert len(fwd1["orders"]) == 1 and fwd1["orders"][0]["status"] == "PENDING"

    # Day 2 (next trading day): open fills PENDING order if open <= limit_price
    d2_str = str(u_full.index.index[-1].date())
    # Set day 2 open equal to day 1 close so it fills cleanly
    u_full.prices["3000"].iloc[-1, u_full.prices["3000"].columns.get_loc("open")] = cand_day1[0]["close"]
    fwd2 = step_forward_account(conn, d2_str, u_full, [], True, cfg, default_budget=50_000)
    assert fwd2["orders"][0]["status"] == "FILLED"
    assert len(fwd2["active_positions"]) == 1
    assert fwd2["cash"] < 50_000


def test_autonomous_etf_and_midday_execution_plus_stateless_restore(cfg):
    u_full = make_backtest_universe(n=160)
    u_day1 = make_backtest_universe(n=160)
    u_day1.index = u_full.index.iloc[:-1]
    u_day1.prices = {k: v.iloc[:-1] for k, v in u_full.prices.items()}
    u_day1.etf_prices = {"006208": 110.0, "00631L": 220.0}

    plan = compute_etf_plan(
        u_day1.index, price_006208=110.0, price_00631l=220.0, cfg=cfg,
        existing_cash_budget=100_000, monthly_budget=10_000,
    )

    conn1 = connect()
    migrate(conn1)
    d1_str = str(u_day1.index.index[-1].date())

    # Day 1: AI autonomously buys 006208 & 00631L with zero human clicks!
    fwd1 = step_forward_account(
        conn1, d1_str, u_day1, [], True, cfg,
        default_budget=100_000, etf_plan=plan, stage="final",
    )
    etf_codes = {h["code"] for h in fwd1["etf_holdings"]}
    assert {"006208", "00631L"} <= etf_codes
    assert any(lg["action"] == "ETF_BUY" for lg in fwd1["ledger_logs"])
    assert fwd1["cash"] < 100_000

    # Stateless CI restore onto a brand-new SQLite database + Day 2 midday auto stock buy
    conn2 = connect()
    migrate(conn2)
    restore_forward_from_snapshot(conn2, fwd1)

    u_full.etf_prices = {"006208": 112.0, "00631L": 225.0}
    d2_str = str(u_full.index.index[-1].date())
    cand_midday = [{
        "code": "3000", "name": "晶創光電", "industry": "半導體",
        "close": float(u_full.prices["3000"]["close"].iloc[-1]),
        "atr14": 1.2,
        "stop_price": float(u_full.prices["3000"]["close"].iloc[-1]) - 2.5,
    }]
    fwd2 = step_forward_account(
        conn2, d2_str, u_full, cand_midday, True, cfg,
        default_budget=100_000, etf_plan=plan, stage="midday",
    )
    assert len(fwd2["etf_holdings"]) == 2
    assert len(fwd2["active_positions"]) == 1
    assert any(lg["action"] == "STOCK_BUY" and "12:51" in lg["session"] for lg in fwd2["ledger_logs"])


def test_40k_reset_defers_etf_to_tomorrow_open_and_executes_surge_plus_etf(cfg):
    u_full = make_backtest_universe(n=160)
    # Re-index last two bars to 2026-12-03 (tonight) and 2026-12-04 (tomorrow open)
    new_idx = list(u_full.index.index[:-2]) + [pd.Timestamp("2026-12-03"), pd.Timestamp("2026-12-04")]
    u_full.index.index = pd.DatetimeIndex(new_idx)
    for k in u_full.prices:
        u_full.prices[k].index = pd.DatetimeIndex(new_idx)
    u_full.etf_prices = {"006208": 223.25, "00631L": 29.02}

    u_tonight = make_backtest_universe(n=160)
    u_tonight.index = u_full.index.iloc[:-1]
    u_tonight.prices = {k: v.iloc[:-1] for k, v in u_full.prices.items()}
    u_tonight.etf_prices = {"006208": 223.25, "00631L": 29.02}

    conn = connect()
    migrate(conn)

    # Old 50k snapshot from 2026-12-01 MUST be ignored by reset guard
    restore_forward_from_snapshot(
        conn,
        {"inception_date": "2026-12-01", "allocated_budget": 50000, "cash": 27000},
        min_inception_date=cfg.forward.reset_inception_date,
        expected_budget=float(cfg.forward.initial_budget),
    )

    plan_40k = compute_etf_plan(
        u_tonight.index, price_006208=223.25, price_00631l=29.02, cfg=cfg,
        existing_cash_budget=float(cfg.forward.initial_budget),
    )
    surge_cands = [{
        "code": "3000", "name": "晶創光電", "industry": "半導體",
        "close": float(u_tonight.prices["3000"]["close"].iloc[-1]),
        "atr14": 2.0,
        "stop_trigger_price": float(u_tonight.prices["3000"]["close"].iloc[-1]) - 5.0,
    }]

    # Opt-in bear surge mode: tonight (2026-12-03, even if market_allows_entry=False) queues PENDING surge order!
    cfg_bear_opt = cfg.model_copy(deep=True)
    cfg_bear_opt.forward.enable_surge_in_bear = True
    fwd_tonight = step_forward_account(
        conn, "2026-12-03", u_tonight, [], False, cfg_bear_opt,
        etf_plan=plan_40k, stage="final", surge_candidates=surge_cands,
    )
    assert fwd_tonight["allocated_budget"] == 40_000
    assert fwd_tonight["cash"] == 40_000
    assert fwd_tonight["etf_holdings"] == []
    assert len(fwd_tonight["orders"]) == 1 and fwd_tonight["orders"][0]["status"] == "PENDING"

    # Tomorrow morning (2026-12-04): fills BOTH queued surge stock AND 006208/00631L ETFs within 40,000!
    u_full.prices["3000"].iloc[-1, u_full.prices["3000"].columns.get_loc("open")] = surge_cands[0]["close"]
    fwd_tomorrow = step_forward_account(
        conn, "2026-12-04", u_full, [], False, cfg_bear_opt,
        etf_plan=plan_40k, stage="final", surge_candidates=[],
    )
    assert len(fwd_tomorrow["active_positions"]) == 1
    assert {"006208", "00631L"} <= {h["code"] for h in fwd_tomorrow["etf_holdings"]}
    assert fwd_tomorrow["cash"] >= 0


def test_midday_skips_locked_limit_up_and_bear_blocks_surge_by_default(cfg):
    assert cfg.forward.enable_surge_in_bear is False
    u = make_backtest_universe(n=160)
    conn = connect()
    migrate(conn)

    locked_cand = {
        "code": "3000", "name": "鎖漲停股", "industry": "半導體",
        "close": 110.0, "atr14": 3.0, "stop_trigger_price": 102.0,
        "day_ret": 0.098, "is_locked_limit_up": True, "surge_stage": "LIMIT_UP_MOMENTUM",
    }
    pre_cand = {
        "code": "3001", "name": "起漲卡位股", "industry": "電子",
        "close": 104.8, "atr14": 3.0, "stop_trigger_price": 98.0,
        "day_ret": 0.048, "is_locked_limit_up": False, "surge_stage": "PRE_IGNITION",
    }
    # 1. Bear market blocks surge auto-entry by default
    fwd_bear = step_forward_account(
        conn, "2026-12-08", u, [], False, cfg, stage="midday",
        surge_candidates=[locked_cand, pre_cand],
    )
    assert fwd_bear["active_positions"] == []

    # 2. Bull market midday skips locked limit-up (3000) and fills actionable pre-ignition (3001)
    fwd_bull = step_forward_account(
        conn, "2026-12-08", u, [], True, cfg, stage="midday",
        surge_candidates=[locked_cand, pre_cand],
    )
    held_codes = [p["code"] for p in fwd_bull["active_positions"]]
    assert "3000" not in held_codes
    assert "3001" in held_codes


def test_etf_allocator_outputs_concrete_dip_and_overheat_prices(cfg):
    idx_bull = make_index(n=120, drift=0.0005)
    plan = compute_etf_plan(
        idx_bull, price_006208=110.0, price_00631l=220.0, cfg=cfg,
        existing_cash_budget=100_000, monthly_budget=10_000,
    )
    for adv in (plan.etf_006208, plan.etf_00631l):
        assert adv.dip_buy_price > 0
        assert adv.ma60_ref_price > 0
        assert adv.overheat_sell_price > adv.dip_buy_price
        assert adv.taiex_overheat_level > adv.taiex_dip_level > 0


def test_forward_account_morning_drawdown_uses_full_equity_not_cash_only(cfg):
    """Regression test: when ETF holdings > 15% of capital, cash < 0.85*peak_equity must NOT falsely trigger CIRCUIT_BREAKER."""
    u_full = make_backtest_universe(n=160)
    u_day1 = make_backtest_universe(n=160)
    u_day1.index = u_full.index.iloc[:-1]
    u_day1.prices = {k: v.iloc[:-1] for k, v in u_full.prices.items()}
    u_day1.etf_prices = {"006208": 110.0, "00631L": 220.0}
    u_full.etf_prices = {"006208": 110.0, "00631L": 220.0}

    plan = compute_etf_plan(
        u_day1.index, price_006208=110.0, price_00631l=220.0, cfg=cfg,
        existing_cash_budget=100_000, monthly_budget=10_000,
    )
    conn = connect()
    migrate(conn)
    d1_str = str(u_day1.index.index[-1].date())
    cand_day1 = [{
        "code": "3000", "name": "晶創光電", "industry": "半導體",
        "close": float(u_day1.prices["3000"]["close"].iloc[-1]),
        "atr14": 1.2,
        "stop_price": float(u_day1.prices["3000"]["close"].iloc[-1]) - 2.5,
    }]
    # Day 1: buys ~50% ETFs (cash drops to ~50k << 85% of 100k peak!) AND queues a pending stock order
    fwd1 = step_forward_account(
        conn, d1_str, u_day1, cand_day1, True, cfg,
        default_budget=100_000, etf_plan=plan, stage="final",
    )
    assert fwd1["cash"] < 80_000
    assert len(fwd1["orders"]) == 1 and fwd1["orders"][0]["status"] == "PENDING"

    # Day 2: morning pending stock order MUST fill (full equity ~100k, drawdown ~0%)!
    d2_str = str(u_full.index.index[-1].date())
    u_full.prices["3000"].iloc[-1, u_full.prices["3000"].columns.get_loc("open")] = cand_day1[0]["close"]
    fwd2 = step_forward_account(
        conn, d2_str, u_full, [], True, cfg,
        default_budget=100_000, etf_plan=plan, stage="final",
    )
    assert fwd2["orders"][0]["status"] == "FILLED"
    assert len(fwd2["active_positions"]) == 1


def test_parse_price_frame_adjusts_inverse_etf_reverse_split():
    from quant.finmind_client import is_etf_code, is_inverse_etf, parse_price_frame

    assert is_etf_code("00632R") and is_inverse_etf("00632R")
    assert not is_inverse_etf("006208")
    rows = [
        {"date": "2024-12-09", "open": 3.30, "max": 3.35, "min": 3.25, "close": 3.28, "Trading_Volume": 100000, "Trading_money": 328000},
        {"date": "2024-12-10", "open": 3.28, "max": 3.32, "min": 3.26, "close": 3.28, "Trading_Volume": 100000, "Trading_money": 328000},
        {"date": "2024-12-11", "open": 23.09, "max": 23.20, "min": 22.90, "close": 23.05, "Trading_Volume": 15000, "Trading_money": 345750},
    ]
    df = parse_price_frame(pd.DataFrame(rows))
    # Pre-split close (3.28) must be scaled up by ~7.04x to match 23.09 seamlessly
    assert 22.5 < float(df["close"].iloc[0]) < 23.5
    assert abs(float(df["close"].iloc[2]) / float(df["close"].iloc[1]) - 1.0) < 0.05


def test_run_daily_blocks_telegram_window_on_weekends_and_twse_holidays():
    from datetime import datetime, timedelta, timezone
    from quant.run_daily import is_stage_within_tw_window, is_tw_trading_day

    tw_tz = timezone(timedelta(hours=8))
    sat = datetime(2026, 12, 12, 18, 26, tzinfo=tw_tz)  # Saturday
    sun = datetime(2026, 12, 13, 8, 23, tzinfo=tw_tz)   # Sunday
    holiday = datetime(2026, 12, 25, 18, 26, tzinfo=tw_tz)  # TWSE holiday
    fri = datetime(2026, 12, 11, 18, 26, tzinfo=tw_tz)  # Friday

    assert is_tw_trading_day(sat) is False
    assert is_tw_trading_day(sun) is False
    assert is_tw_trading_day(holiday) is False
    assert is_tw_trading_day(fri) is True

    assert is_stage_within_tw_window("final", sat)[0] is False
    assert is_stage_within_tw_window("morning", sun)[0] is False
    assert is_stage_within_tw_window("final", holiday)[0] is False
    assert is_stage_within_tw_window("final", fri)[0] is True


def test_cloud_gist_monitor_reconciles_low_open_fill_adjusts_stop_and_alerts():
    from quant.gist_cloud_monitor import reconcile_and_alert_gist_data

    gist_data = {
        "appSim": {
            "cash": 30000,
            "stockPositions": [
                {
                    "id": "p1",
                    "code": "2330",
                    "name": "台積電",
                    "shares": 10,
                    "entry_price": 1000.0,
                    "current_stop": 960.0,
                    "side": "LONG",
                }
            ],
            "pendingOrders": [
                {
                    "id": "od1",
                    "targetTradeDate": "2026-12-14",
                    "code": "6418",
                    "name": "詠昇",
                    "industry": "電子",
                    "tradeMode": "SWING",
                    "side": "LONG",
                    "limitPrice": 40.0,
                    "stopPrice": 36.0,
                    "takeProfitPrice": 48.0,
                    "shares": 100,
                    "reservedCash": 4002,
                    "status": "PENDING",
                    "note": "test",
                }
            ],
            "logs": [],
        }
    }
    # 6418 opens LOWER at 35.5 (below old stop 36.0!) -> must fill at 35.5 AND shift stop to 31.5 (35.5 - 4.0) so it does NOT falsely trigger stop!
    # 2330 dips to 955 (below 960 stop) -> must trigger Telegram stop-loss alert!
    quotes = {
        "6418": {"code": "6418", "date": "2026-12-14", "open": 35.5, "high": 36.2, "low": 35.0, "close": 35.8},
        "2330": {"code": "2330", "date": "2026-12-14", "open": 980.0, "high": 985.0, "low": 955.0, "close": 958.0},
    }
    updated, changed, fills, stops = reconcile_and_alert_gist_data(gist_data, quotes, "2026-12-14")
    assert changed is True
    assert len(fills) == 1
    assert updated["appSim"]["pendingOrders"][0]["status"] == "FILLED"
    filled_pos = next(p for p in updated["appSim"]["stockPositions"] if p["code"] == "6418")
    assert filled_pos["entry_price"] == 35.5
    assert filled_pos["current_stop"] == 31.5  # shifted down proportionally, NOT falsely breached!
    assert len(stops) == 1 and "2330" in stops[0]
    assert "6418" not in stops[0]


def test_cloud_ai_day_trading_enforces_twse_1000_share_lots_and_eod_offset():
    """Verify TWSE rule: Day-trading MUST be in 1,000-share lots (整張), skips unaffordable stocks,
    and force-closes at EOD with 0.15% day-trade tax & Cathay 2.8折 fee.
    """
    from quant.gist_cloud_monitor import reconcile_and_alert_gist_data

    gist_data = {
        "appSim": {"cash": 50000, "stockPositions": [], "pendingOrders": [], "logs": []},
        "aiDayTradeSim": {
            "enabled": True,
            "initialCapital": 100000,
            "cash": 100000,
            "positions": [],
            "closedTrades": [],
            "logs": [],
        },
    }
    quotes = {
        # Too expensive for 100k cash (1 lot = 1,000 * 150 = 150,000 > 100,000) -> MUST be skipped, never odd lot!
        "2317": {"code": "2317", "name": "鴻海", "date": "2026-12-14", "open": 146.0, "high": 152.0, "low": 145.5, "close": 150.0, "prev_close": 144.0},
        # Affordable for 100k cash (1 lot = 1,000 * 50 = 50,000 <= 100,000) -> opens strictly 1,000 shares!
        "2603": {"code": "2603", "name": "長榮", "date": "2026-12-14", "open": 48.5, "high": 50.5, "low": 48.2, "close": 50.0, "prev_close": 48.0},
    }
    updated, changed, _, _ = reconcile_and_alert_gist_data(
        gist_data, quotes, "2026-12-14", is_eod_close=False
    )
    assert changed is True
    dt_pos = updated["aiDayTradeSim"]["positions"]
    assert len(dt_pos) == 1
    assert dt_pos[0]["code"] == "2603"
    assert dt_pos[0]["shares"] % 1000 == 0 and dt_pos[0]["shares"] >= 1000

    # EOD close at 51.0 -> must offset and apply 0.15% day-trade tax + Cathay 2.8折 fees
    eod_quotes = {
        "2603": {"code": "2603", "name": "長榮", "date": "2026-12-14", "open": 48.5, "high": 51.2, "low": 49.5, "close": 51.0, "prev_close": 48.0},
    }
    updated2, changed2, _, _ = reconcile_and_alert_gist_data(
        updated, eod_quotes, "2026-12-14", is_eod_close=True
    )
    assert changed2 is True
    assert updated2["aiDayTradeSim"]["positions"] == []
    assert len(updated2["aiDayTradeSim"]["closedTrades"]) == 1
    tr = updated2["aiDayTradeSim"]["closedTrades"][0]
    assert tr["exit_reason"] == "AI_DT_EOD_OFFSET"
    assert tr["net_pnl"] > 0


def test_stock_news_digest_plain_language_direction_and_sources():
    from quant.news import NewsItem, summarize_stock_news

    bull_items = [
        NewsItem("台積電(2330) 單月營收創歷史新高 AI伺服器先進封裝接單滿載", "2026-12-14", "Yahoo股市", "https://tw.stock.yahoo.com/news/1"),
        NewsItem("外資連買台積電 調升目標價", "2026-12-14", "富聯網 Money-Link", "https://ww2.money-link.com.tw/news/2"),
    ]
    d_bull = summarize_stock_news("2330", "台積電", bull_items)
    assert d_bull["direction"] == "BULLISH"
    assert "偏多" in d_bull["direction_label"]
    assert "tw.stock.yahoo.com" in d_bull["yahoo_url"]
    assert "ww2.money-link.com.tw" in d_bull["moneylink_url"]
    assert len(d_bull["items"]) == 2

    bear_items = [
        NewsItem("某某股(3001) 法說會釋保守展望 下修毛利率且客戶砍單", "2026-12-14", "富聯網 Money-Link", "https://ww2.money-link.com.tw/news/3"),
    ]
    d_bear = summarize_stock_news("3001", "某某股", bear_items)
    assert d_bear["direction"] == "BEARISH"
    assert "偏空" in d_bear["direction_label"]


def test_twse_tpex_disposition_pending_and_attention_alerts_and_telegram():
    from quant.gist_cloud_monitor import reconcile_and_alert_gist_data
    from quant.twse_alerts import parse_twse_tpex_alerts

    alerts = parse_twse_tpex_alerts(
        twse_punish=[
            {
                "Date": "1151210",
                "Code": "2388",
                "Name": "威盛",
                "DispositionPeriod": "115/12/11～115/12/24",
                "DispositionMeasures": "第一次處置",
                "ReasonsOfDisposition": "連續三次",
            }
        ],
        twse_notice=[
            {
                "Date": "1151214",
                "Code": "3008",
                "Name": "大立光",
                "NumberOfAnnouncement": "2",
                "TradingInfoForAttention": "最近六個營業日累積收盤價漲幅達32%",
            }
        ],
        tpex_disposal=[
            {
                "Date": "1151214",
                "SecuritiesCompanyCode": "1799",
                "CompanyName": "易威",
                "DispositionPeriod": "1151215~1151221",
                "DispositionReasons": "連續3個營業日",
                "DisposalCondition": "約每5分鐘撮合一次",
            }
        ],
        tpex_warning=[
            {
                "Date": "1151214",
                "SecuritiesCompanyCode": "1569",
                "CompanyName": "濱川",
                "TradingInformation": "最近六個營業日累積跌幅達31%",
            }
        ],
        today_tw="2026-12-14",
    )
    assert alerts["2388"]["level"] == "DISPOSITION"
    assert alerts["1799"]["level"] == "PENDING_DISPOSITION"
    assert alerts["3008"]["level"] == "PENDING_DISPOSITION"  # 2nd notice -> high disposition risk!
    assert alerts["1569"]["level"] == "ATTENTION"

    # Cloud Gist monitor must ONLY send Telegram regulatory alerts for real held / simulated / pending stocks
    # (NEVER for pure watchlist observation items!)
    gist_data = {
        "watchlist": [{"code": "1569", "name": "濱川"}],  # pure watchlist -> MUST NOT alert!
        "ledger": [{"id": "l1", "code": "1799", "name": "易威", "side": "BUY", "shares": 1000, "price": 50.0}],
        "appSim": {"cash": 50000, "stockPositions": [], "pendingOrders": [], "logs": []},
    }
    updated, changed, _, alerts_out = reconcile_and_alert_gist_data(
        gist_data, {}, "2026-12-14", regulatory_alerts=alerts
    )
    assert changed is True
    assert len(alerts_out) == 1
    assert "1799" in alerts_out[0] and "即將處置" in alerts_out[0]
    assert all("1569" not in m for m in alerts_out)
    # Second run on same day must deduplicate (no duplicate Telegram spam!)
    _, changed2, _, alerts_out2 = reconcile_and_alert_gist_data(
        updated, {}, "2026-12-14", regulatory_alerts=alerts
    )
    assert alerts_out2 == []







