"""Unified JSON snapshot builder for both GitHub Pages iPhone PWA & FastAPI."""
from __future__ import annotations

import json
import math
import sqlite3
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

from .backtest import run_backtest
from .blind_benchmark import run_blind_benchmark
from .config import Config, load_config
from .defense import analyze_failures, floor_tw_tick
from .etf_allocator import compute_etf_plan
from .exit_machine import ClosedTrade, load_active_positions
from .fees import broker_fee, round_trip_pnl
from .forward_account import step_forward_account
from .health import evaluate_health
from .indicators import atr as calc_atr, sma
from .montecarlo import run_monte_carlo
from .news import make_mock_news, summarize_stock_news
from .pipeline import DailyJobOutput, run_daily_job
from .screener import scan_surge_radar
from .sector_taxonomy import build_sector_explorer
from .stats import compute_curve_stats, compute_trade_stats
from .whale_backtest import build_whale_radar, run_whale_ab_backtest

DISCLAIMER = "本系統僅供個人量化研究與決策輔助，不構成任何投資建議，亦不自動執行券商下單。"


def _df_chart_bars(df: pd.DataFrame, tail: int = 60) -> list[dict]:
    ma5 = sma(df["close"], 5)
    ma10 = sma(df["close"], 10)
    ma20 = sma(df["close"], 20)
    ma60 = sma(df["close"], 60)
    sub = df.iloc[-tail:]
    bars: list[dict] = []
    for dt, row in sub.iterrows():
        d_str = str(dt.date()) if hasattr(dt, "date") else str(dt)
        bars.append({
            "time": d_str,
            "open": round(float(row["open"]), 2),
            "high": round(float(row["high"]), 2),
            "low": round(float(row["low"]), 2),
            "close": round(float(row["close"]), 2),
            "volume": int(row["volume"]),
            "ma5": None if pd.isna(ma5.loc[dt]) else round(float(ma5.loc[dt]), 2),
            "ma10": None if pd.isna(ma10.loc[dt]) else round(float(ma10.loc[dt]), 2),
            "ma20": None if pd.isna(ma20.loc[dt]) else round(float(ma20.loc[dt]), 2),
            "ma60": None if pd.isna(ma60.loc[dt]) else round(float(ma60.loc[dt]), 2),
        })
    return bars


def load_db_closed_trades(conn: sqlite3.Connection) -> list[ClosedTrade]:
    rows = conn.execute("SELECT * FROM closed_trades_history ORDER BY id DESC").fetchall()
    return [
        ClosedTrade(
            code=r["code"], entry_date=r["entry_date"], exit_date=r["exit_date"],
            entry_price=r["entry_price"], exit_price=r["exit_price"], shares=r["shares"],
            gross_pnl=r["gross_pnl"], buy_fee=r["buy_fee"], sell_fee=r["sell_fee"],
            tax=r["tax"], net_pnl=r["net_pnl"], r_multiple=r["r_multiple"],
            hold_days=r["hold_days"], exit_reason=r["exit_reason"],
            is_simulated=bool(r["is_simulated"]),
        )
        for r in rows
    ]


def build_positions_payload(conn: sqlite3.Connection, u) -> dict:
    masters = {
        r["code"]: (r["name"], r["industry"])
        for r in conn.execute("SELECT code, name, industry FROM stocks_master")
    }
    active_list: list[dict] = []
    for p in load_active_positions(conn):
        name, ind = masters.get(p.code, (p.code, "未分類"))
        df = u.prices.get(p.code) if u is not None else None
        cur_px = float(df["close"].iloc[-1]) if df is not None and not df.empty else p.entry_price
        hold_days = int((df.index > pd.Timestamp(p.entry_date)).sum()) if df is not None else 0
        unr_pnl = (cur_px - p.entry_price) * p.shares
        unr_pct = cur_px / p.entry_price - 1.0 if p.entry_price > 0 else 0.0
        active_list.append({
            **asdict(p),
            "name": name,
            "industry": ind,
            "current_price": round(cur_px, 2),
            "unrealized_pnl": round(unr_pnl, 0),
            "unrealized_pct": round(unr_pct, 4),
            "hold_days": hold_days,
        })

    ev_rows = conn.execute(
        "SELECT * FROM position_events_log ORDER BY id DESC LIMIT 100"
    ).fetchall()
    events = [dict(r) for r in ev_rows]
    return {"active": active_list, "events": events}


def build_paper_journal_payload(conn: sqlite3.Connection, cfg: Config) -> dict:
    trades_desc = load_db_closed_trades(conn)
    trades_chrono = list(reversed(trades_desc))
    t_stats = compute_trade_stats(trades_chrono, cfg)
    return {
        "stats": asdict(t_stats),
        "closed_trades": [asdict(t) for t in trades_desc],
    }


def _build_watchlist_updates(
    u,
    cfg: Config,
    watchlist_codes: list[str],
    masters: dict[str, dict],
    directory: dict[str, list[str]],
    market_allows_entry: bool,
) -> list[dict]:
    """Compute daily update + suggested shares for custom watchlist codes (including Inverse ETFs like 00632R)."""
    from .finmind_client import is_etf_code, is_inverse_etf

    updates: list[dict] = []
    ref_cap = float(cfg.forward.initial_budget)
    for raw_code in watchlist_codes:
        code = str(raw_code).strip().upper()
        df = u.prices.get(code)
        if df is None or len(df) < 15:
            continue
        m_info = masters.get(code, {})
        dir_info = directory.get(code)
        name = m_info.get("name") or (dir_info[0] if dir_info else code)
        industry = m_info.get("industry") or (dir_info[1] if dir_info else u.industry.get(code, "台股"))
        is_etf = is_etf_code(code)
        is_inv = is_inverse_etf(code, name)

        close = float(df["close"].iloc[-1])
        prev_close = float(df["close"].iloc[-2]) if len(df) >= 2 else close
        day_ret = (close / prev_close - 1.0) if prev_close > 0 else 0.0
        low = float(df["low"].iloc[-1])
        ma10_s = sma(df["close"], 10)
        ma20_s = sma(df["close"], 20)
        ma60_s = sma(df["close"], 60)
        atr_s = calc_atr(df, cfg.risk.atr_window)
        ma10 = None if pd.isna(ma10_s.iloc[-1]) else round(float(ma10_s.iloc[-1]), 2)
        ma20 = None if pd.isna(ma20_s.iloc[-1]) else round(float(ma20_s.iloc[-1]), 2)
        ma60 = None if pd.isna(ma60_s.iloc[-1]) else round(float(ma60_s.iloc[-1]), 2)
        atr14 = float(atr_s.iloc[-1]) if not pd.isna(atr_s.iloc[-1]) else close * 0.03

        stop_mult = 1.8 if is_inv else cfg.risk.atr_stop_multiple
        gap_mult = 0.35 if is_inv else cfg.risk.gap_atr_multiple
        raw_stop = max(
            close - stop_mult * atr14,
            min(low, (ma20 * 0.985 if is_inv else ma20) if ma20 is not None else low),
        )
        stop_trig = floor_tw_tick(raw_stop, is_etf=is_etf)
        if stop_trig >= close:
            stop_trig = floor_tw_tick(close * (0.965 if is_inv else 0.95), is_etf=is_etf)
        limit_buy = floor_tw_tick(close + gap_mult * atr14, is_etf=is_etf)
        risk_gap = max(0.05 if is_etf else 0.5, limit_buy - stop_trig)
        cap_pct = 0.40 if is_inv else cfg.risk.max_position_pct
        sug_shares = max(
            1,
            min(
                math.floor((ref_cap * cfg.risk.max_risk_per_trade) / risk_gap),
                math.floor((ref_cap * cap_pct) / limit_buy),
            ),
        )
        est_cost = round(limit_buy * sug_shares + broker_fee(limit_buy * sug_shares, cfg.fees))

        if is_inv:
            bias20 = ((close - ma20) / ma20) if (ma20 is not None and ma20 > 0) else 0.0
            inv_up = ma20 is not None and close > ma20
            if not market_allows_entry and inv_up and bias20 <= 0.05:
                verdict_badge = "🟢 大盤空頭順風（反一波段可布局）"
                verdict_tone = "buy"
                action_plan = (
                    f"大盤空頭保護期為反一順風區，建議限價 <= {limit_buy:.2f} 元買進 {sug_shares} 股"
                    f"（約 NT${est_cost:,}），停損 {stop_trig:.2f} 元，達 +6%~+10% 或跌破 10MA 分批鎖利。"
                )
            elif not market_allows_entry and inv_up and bias20 > 0.05:
                verdict_badge = "🟡 反一短線乖離偏大（勿追恐慌尾端）"
                verdict_tone = "warn"
                action_plan = (
                    f"反一高於 20MA 達 {bias20*100:.1f}% (>5%)，嚴防大盤超跌暴力反彈；"
                    f"建議等拉回 {ma10 or ma20:.2f} 附近再承接，勿追高。"
                )
            elif market_allows_entry:
                verdict_badge = "🔴 大盤多頭逆風（反一宜停利/觀望）"
                verdict_tone = "sell"
                action_plan = (
                    f"台股大盤位於多頭環境，反向 ETF 具期貨轉倉與波動耗損（證交稅 0.1%），"
                    f"建議空手觀望或逢反彈減碼退場，嚴禁久抱攤平。"
                )
            else:
                verdict_badge = "🟡 反一尚未站上月線（等破線確認）"
                verdict_tone = "warn"
                action_plan = f"反一收盤仍低於 20MA ({ma20 or close:.2f})，待站穩月線確認大盤轉弱再切入。"
        else:
            trend_ok = (
                ma20 is not None
                and ma60 is not None
                and close > ma20
                and ma20 > ma60
            )
            if trend_ok and market_allows_entry:
                verdict_badge = "🟢 多頭偏強（可依限價布局）"
                verdict_tone = "buy"
                action_plan = f"建議限價 <= {limit_buy:.2f} 元買進 {sug_shares} 股（約 NT${est_cost:,}），停損 {stop_trig:.2f} 元。"
            elif trend_ok:
                verdict_badge = "🟡 逆勢多頭（大盤空頭期僅小倉）"
                verdict_tone = "warn"
                action_plan = f"個股走強但大盤偏空，若切入限價 <= {limit_buy:.2f} 元、建議 {sug_shares} 股內嚴守停損 {stop_trig:.2f}。"
            elif ma60 is not None and close > ma60:
                verdict_badge = "🟡 季線上整理（等轉強）"
                verdict_tone = "warn"
                action_plan = f"暫不追價，觀察站回 20MA ({ma20 or close:.2f}) 再評估，參考建議股數 {sug_shares} 股。"
            else:
                verdict_badge = "🔴 趨勢偏弱（空手觀望）"
                verdict_tone = "sell"
                action_plan = f"收盤低於月/季線支撐，建議觀望不接刀，待站穩 20MA 再追蹤。"

        dt_str = str(df.index[-1].date()) if hasattr(df.index[-1], "date") else str(df.index[-1])

        updates.append({
            "code": code,
            "name": name,
            "industry": industry,
            "trade_date": dt_str,
            "close": round(close, 2),
            "day_ret": round(day_ret, 4),
            "ma10": ma10,
            "ma20": ma20,
            "ma60": ma60,
            "atr14": round(atr14, 2),
            "limit_buy_price": limit_buy,
            "stop_trigger_price": stop_trig,
            "suggested_shares": sug_shares,
            "est_cost": est_cost,
            "verdict_badge": verdict_badge,
            "verdict_tone": verdict_tone,
            "action_plan": action_plan,
        })
    return updates


def build_snapshot(
    conn: sqlite3.Connection,
    u,
    cfg: Config,
    job: DailyJobOutput | None = None,
    stage: str = "final",
    watchlist_codes: list[str] | None = None,
    news_digests: dict[str, dict] | None = None,
    regulatory_alerts: dict[str, dict] | None = None,
) -> dict:
    """Run (or reuse) daily job + ETF plan + Forward Live Account + Historical Backtest."""
    daily = job or run_daily_job(conn, u, cfg)
    bt = run_backtest(u, cfg)
    blind_bm = run_blind_benchmark(u, cfg)
    c_stats = compute_curve_stats(bt.initial_capital, bt.equity_curve, cfg)
    t_stats = compute_trade_stats(bt.closed_trades, cfg)
    mc = run_monte_carlo(bt.closed_trades, cfg)
    health = evaluate_health(c_stats, t_stats, mc, cfg)
    bt_attr = analyze_failures(bt.closed_trades)

    masters = {
        r["code"]: dict(r)
        for r in conn.execute("SELECT * FROM stocks_master")
    }
    directory: dict[str, list[str]] = dict(getattr(u, "stock_directory", {}) or {})
    for code_k, m_row in masters.items():
        if code_k not in directory:
            directory[code_k] = [m_row.get("name", code_k), m_row.get("industry", "台股")]

    actionable_items: list[dict] = []
    rejected_items: list[dict] = []
    chart_codes: set[str] = set()

    for r, plan in daily.screen.candidates:
        m_info = masters.get(r.code, {})
        rev = daily.ai_reviews.get(r.code)
        verdict = rev.verdict if rev else "WATCH"
        raw_stop = plan.stop or r.metrics["low"]
        limit_buy = floor_tw_tick(r.metrics["close"] + cfg.risk.gap_atr_multiple * r.metrics["atr14"])
        stop_trig = floor_tw_tick(raw_stop)
        lu_px = floor_tw_tick(r.metrics["close"] * 1.10)
        tp20_px = floor_tw_tick(r.metrics["close"] * (1.0 + cfg.exit.surge_tp_short_pct))
        tp30_px = floor_tw_tick(r.metrics["close"] * (1.0 + cfg.exit.surge_tp_wave_pct))
        ref_cap = float(cfg.forward.initial_budget)
        risk_gap = max(0.5, limit_buy - stop_trig)
        sug_sh_40k = max(
            1,
            min(
                math.floor((ref_cap * cfg.risk.max_risk_per_trade) / risk_gap),
                math.floor((ref_cap * cfg.risk.max_position_pct) / limit_buy),
            ),
        )
        est_cost = round(limit_buy * sug_sh_40k + broker_fee(limit_buy * sug_sh_40k, cfg.fees))
        est_stop_net = round(round_trip_pnl(limit_buy, stop_trig, sug_sh_40k, cfg.fees).net)
        est_lu_net = round(round_trip_pnl(limit_buy, lu_px, sug_sh_40k, cfg.fees).net)
        est_tp20_net = round(round_trip_pnl(limit_buy, tp20_px, sug_sh_40k, cfg.fees).net)
        est_tp30_net = round(round_trip_pnl(limit_buy, tp30_px, sug_sh_40k, cfg.fees).net)

        item = {
            "code": r.code,
            "name": m_info.get("name", r.code),
            "industry": m_info.get("industry", u.industry.get(r.code, "未分類")),
            "close": round(r.metrics["close"], 2),
            "atr14": round(r.metrics["atr14"], 2),
            "stop_price": round(raw_stop, 2),
            "limit_buy_price": limit_buy,
            "stop_trigger_price": stop_trig,
            "limit_up_price": lu_px,
            "tp20_price": tp20_px,
            "tp30_price": tp30_px,
            "suggested_shares": sug_sh_40k,
            "position_cost": est_cost,
            "risk_amount": abs(est_stop_net),
            "est_stop_net_pnl": est_stop_net,
            "est_lu_net_pnl": est_lu_net,
            "est_tp20_net_pnl": est_tp20_net,
            "est_tp30_net_pnl": est_tp30_net,
            "plan_approved": plan.approved,
            "plan_reason": plan.reason,
            "ex_div_flag": r.ex_div_flag,
            "verdict": verdict,
            "setup_type": r.setup_type,
            "is_disposition": rev.is_disposition if rev else False,
            "revenue_inflation_risk": rev.revenue_inflation_risk if rev else False,
            "one_off_gain_risk": rev.one_off_gain_risk if rev else False,
            "bearish_event_risk": rev.bearish_event_risk if rev else False,
            "ai_summary": rev.summary if rev else "",
            "metrics": {k: round(float(v), 4) for k, v in r.metrics.items() if not pd.isna(v)},
        }
        if verdict == "REJECT" or item["is_disposition"]:
            rejected_items.append(item)
        else:
            chart_codes.add(r.code)
            actionable_items.append(item)

    # Sort actionable: BUY first, then multi-factor composite_score descending
    actionable_items.sort(
        key=lambda x: (
            0 if x["verdict"] == "BUY" else 1,
            -x["metrics"].get("composite_score", x["metrics"].get("ret20", 0.0)),
            x["code"],
        )
    )
    buy_only = [x for x in actionable_items if x["verdict"] == "BUY"]
    surge_items = scan_surge_radar(u, cfg)
    for sg in surge_items:
        chart_codes.add(sg["code"])

    # ETF Core-Satellite Plan (006208 + 00631L, based on live 40,000 budget)
    etf_px = getattr(u, "etf_prices", None) or {"006208": 114.55, "00631L": 238.40}
    etf_plan = compute_etf_plan(
        u.index,
        price_006208=float(etf_px.get("006208", 114.55)),
        price_00631l=float(etf_px.get("00631L", 238.40)),
        cfg=cfg,
        existing_cash_budget=float(cfg.forward.initial_budget),
    )

    # Post-inception Forward Auto-Managed Account (autonomous ETF + Stock + Surge trading)
    forward_live = step_forward_account(
        conn=conn,
        trade_date=daily.trade_date,
        u=u,
        buy_candidates=buy_only,
        market_allows_entry=daily.market.allow_new_entries,
        cfg=cfg,
        etf_plan=etf_plan,
        stage=stage,
        surge_candidates=surge_items,
    )
    for fp in forward_live.get("active_positions", []):
        chart_codes.add(fp["code"])

    near_items = [
        {
            "code": r.code,
            "name": masters.get(r.code, {}).get("name", r.code),
            "industry": masters.get(r.code, {}).get("industry", u.industry.get(r.code, "未分類")),
            "close": round(r.metrics["close"], 2),
            "failed_checks": r.failed,
            "ex_div_flag": r.ex_div_flag,
        }
        for r in daily.screen.near_misses
    ]
    resilient_items = [
        {
            "code": r.code,
            "name": masters.get(r.code, {}).get("name", r.code),
            "industry": masters.get(r.code, {}).get("industry", u.industry.get(r.code, "未分類")),
            "close": round(r.metrics["close"], 2),
            "setup_type": r.setup_type,
            "ret20": round(r.metrics.get("ret20", 0.0), 4),
        }
        for r in (daily.screen.bear_resilient or [])
    ]
    for res_r in (daily.screen.bear_resilient or []):
        chart_codes.add(res_r.code)

    pos_payload = build_positions_payload(conn, u)
    for ap in pos_payload["active"]:
        chart_codes.add(ap["code"])

    wl_codes = list(
        dict.fromkeys(
            [str(c).strip().upper() for c in (watchlist_codes if watchlist_codes is not None else cfg.watchlist) if str(c).strip()]
        )
    )
    watchlist_updates = _build_watchlist_updates(
        u, cfg, wl_codes, masters, directory, daily.market.allow_new_entries
    )
    for wu in watchlist_updates:
        chart_codes.add(wu["code"])

    charts = {"TAIEX": _df_chart_bars(u.index, tail=80)}
    for code in sorted(chart_codes):
        if code in u.prices:
            charts[code] = _df_chart_bars(u.prices[code], tail=60)

    intraday_charts: dict[str, list[dict]] = {}
    if u.__class__.__name__ == "LiveUniverse" and chart_codes:
        import httpx
        from .finmind_client import fetch_yahoo_intraday_5m

        mtypes = getattr(u, "market_type", {}) or {}
        with httpx.Client(timeout=5.0, headers={"User-Agent": "Mozilla/5.0"}) as http:
            for code in sorted(chart_codes)[:24]:
                bars_5m = fetch_yahoo_intraday_5m(
                    code, market_type=mtypes.get(code, "twse"), client=http
                )
                if bars_5m:
                    intraday_charts[code] = bars_5m

    final_news_digests: dict[str, dict] = dict(news_digests or {})
    if not final_news_digests:
        scenarios = getattr(u, "news_scenarios", {}) or {}
        dispositions = getattr(u, "dispositions", set()) or set()
        digest_targets: list[tuple[str, str]] = []
        seen_dt: set[str] = set()
        for lst in (actionable_items, surge_items, resilient_items, watchlist_updates):
            for it in lst:
                c = str(it.get("code") or "").strip().upper()
                if c and c not in seen_dt:
                    seen_dt.add(c)
                    digest_targets.append((c, str(it.get("name") or c)))
        for c, nm in digest_targets[:20]:
            sc = scenarios.get(c, "disposition" if c in dispositions else "clean")
            mock_items = make_mock_news(c, nm, daily.trade_date, scenario=sc)
            final_news_digests[c] = summarize_stock_news(c, nm, mock_items)

    whale_radar = build_whale_radar(u, top_n=25)
    whale_ab_report = (
        run_whale_ab_backtest(
            u,
            cfg,
            data_source="TDCC 集保股權分散表 (≥400張 & ≥1,000張)" if getattr(u, "whale_holdings", None) else "模擬資料",
        )
        if getattr(u, "whale_holdings", None)
        else None
    )
    sector_explorer = build_sector_explorer(u, cfg)
    odd_lot_prices = getattr(u, "odd_lot_prices", None) or {}

    # Ensure charts include whale_radar & top sector_explorer stocks for instant K-line expansion
    for item in whale_radar[:15]:
        c_code = item["code"]
        if c_code not in charts and c_code in u.prices:
            charts[c_code] = _df_chart_bars(u.prices[c_code], tail=60)
    for item in sector_explorer["stocks"][:40]:
        c_code = item["code"]
        if c_code not in charts and c_code in u.prices:
            charts[c_code] = _df_chart_bars(u.prices[c_code], tail=60)

    return {
        "meta": {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "trade_date": daily.trade_date,
            "capital": cfg.capital,
            "disclaimer": DISCLAIMER,
        },
        "dashboard": {
            "market": {
                **asdict(daily.market),
                "allow_new_entries": daily.market.allow_new_entries,
            },
            "global_market": asdict(daily.global_market),
            "funnel": [{"stage": k, "count": v} for k, v in daily.screen.funnel],
            "candidates": actionable_items,
            "rejected_candidates": rejected_items,
            "resilient_candidates": resilient_items,
            "surge_radar": surge_items,
            "near_misses": near_items,
        },
        "watchlist_updates": watchlist_updates,
        "news_digests": final_news_digests,
        "regulatory_alerts": regulatory_alerts or {},
        "etf": asdict(etf_plan),
        "forward_live": forward_live,
        "positions": pos_payload,
        "evaluation": {
            "is_historical_backtest": True,
            "note": "歷史回測僅供驗證策略邏輯期望值，不計入『AI 自動實操艙』的真實上線勝率。",
            "curve_stats": asdict(c_stats),
            "trade_stats": asdict(t_stats),
            "monte_carlo": asdict(mc),
            "health": asdict(health),
            "failure_attribution": asdict(bt_attr),
            "equity_curve": [asdict(pt) for pt in bt.equity_curve],
            "system_trades": [asdict(t) for t in bt.closed_trades],
            "skipped_gaps": bt.skipped_gaps,
            "blind_benchmark": blind_bm,
        },
        "paper_journal": build_paper_journal_payload(conn, cfg),
        "stock_directory": directory,
        "odd_lot_prices": odd_lot_prices,
        "whale_radar": whale_radar,
        "whale_ab_report": whale_ab_report,
        "sector_explorer": sector_explorer,
        "charts": charts,
        "intraday_charts": intraday_charts,
    }


def export_snapshot_file(out_path: str | Path, conn: sqlite3.Connection, u, cfg: Config) -> Path:
    data = build_snapshot(conn, u, cfg)
    p = Path(out_path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return p


if __name__ == "__main__":
    from .db import connect, migrate
    from .mock import make_backtest_universe

    cfg = load_config()
    u = make_backtest_universe()
    conn = connect()
    migrate(conn)
    snap = build_snapshot(conn, u, cfg)
    print(
        f"Snapshot ready | date={snap['meta']['trade_date']} | "
        f"actionable={len(snap['dashboard']['candidates'])} rejected={len(snap['dashboard']['rejected_candidates'])} | "
        f"forward_orders={len(snap['forward_live']['orders'])}"
    )
