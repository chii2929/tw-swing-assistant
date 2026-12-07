"""Zero-lookahead Blind Simulation & Benchmark Comparison Engine.

Compares three strategies on the exact same chronological grid using ONLY data <= dt:
  1. Benchmark Buy & Hold (TAIEX / 006208 1x market proxy)
  2. Pure Swing Strategy (with realistic slippage + limit-up/limit-down lock checks)
  3. Dual-Pool Strategy (ETF Core 006208 + 00631L dynamic allocation + Swing satellite)

Also splits the equity curves into non-overlapping Walk-Forward chronological segments
to test consistency across different market regimes (bull / chop / bear).
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass, replace

import numpy as np
import pandas as pd

from .backtest import PendingSignal, _revenue_yoy_as_of
from .config import Config
from .etf_allocator import compute_etf_plan
from .exit_machine import ClosedTrade, Position, bar_input_from_df, step_position
from .fees import broker_fee, sell_tax
from .market_filter import market_state
from .screener import StockResult, evaluate_stock, score_stock_results
from .sizing import Held, gap_ok, initial_stop, plan_entry
from .stats import compute_trade_stats

ETF_SELL_TAX = 0.001


@dataclass(frozen=True)
class BlindCurvePoint:
    date: str
    benchmark_equity: float
    swing_equity: float
    dual_pool_equity: float
    benchmark_dd: float
    swing_dd: float
    dual_pool_dd: float


@dataclass(frozen=True)
class StrategySummary:
    final_equity: float
    total_return: float
    cagr: float
    max_drawdown: float
    sharpe: float


@dataclass(frozen=True)
class WalkForwardSegment:
    segment: int
    start_date: str
    end_date: str
    trading_days: int
    benchmark_return: float
    swing_return: float
    dual_pool_return: float
    swing_alpha: float
    dual_pool_alpha: float
    swing_beat_benchmark: bool
    dual_beat_benchmark: bool


def is_limit_up_locked(
    bar_open: float,
    bar_high: float,
    bar_low: float,
    prev_close: float,
    limit_lock_pct: float,
) -> bool:
    """True when a stock opens & stays locked at limit-up all day (unfillable buy)."""
    if prev_close <= 0:
        return False
    return (bar_high - bar_low) <= 1e-9 and (bar_open / prev_close - 1.0) >= limit_lock_pct


def is_limit_down_locked(
    bar_high: float,
    bar_low: float,
    bar_close: float,
    prev_close: float,
    limit_lock_pct: float,
) -> bool:
    """True when a stock is locked at limit-down all day (unfillable sell)."""
    if prev_close <= 0:
        return False
    return (bar_high - bar_low) <= 1e-9 and (bar_close / prev_close - 1.0) <= -limit_lock_pct


def _summarize_series(equities: list[float], initial_capital: float, cfg: Config) -> StrategySummary:
    if not equities or initial_capital <= 0:
        return StrategySummary(initial_capital, 0.0, 0.0, 0.0, 0.0)
    arr = np.array(equities, dtype=float)
    final_eq = float(arr[-1])
    total_ret = final_eq / initial_capital - 1.0
    n_days = len(arr)
    years = n_days / float(cfg.evaluation.trading_days_per_year)
    cagr = (final_eq / initial_capital) ** (1.0 / years) - 1.0 if years > 0 and final_eq > 0 else 0.0
    peaks = np.maximum.accumulate(arr)
    dds = np.where(peaks > 0, (peaks - arr) / peaks, 0.0)
    mdd = float(np.max(dds)) if len(dds) else 0.0

    sharpe = 0.0
    if len(arr) >= 2:
        rets = np.diff(arr) / np.where(arr[:-1] > 0, arr[:-1], 1.0)
        std = float(np.std(rets, ddof=1)) if len(rets) > 1 else 0.0
        if std > 1e-12:
            rf_daily = cfg.evaluation.risk_free_rate / float(cfg.evaluation.trading_days_per_year)
            sharpe = float(((np.mean(rets) - rf_daily) / std) * math.sqrt(cfg.evaluation.trading_days_per_year))

    return StrategySummary(
        final_equity=round(final_eq, 2),
        total_return=round(total_ret, 4),
        cagr=round(cagr, 4),
        max_drawdown=round(mdd, 4),
        sharpe=round(sharpe, 3),
    )


def _apply_exit_slippage(tr: ClosedTrade, slippage: float, cfg: Config) -> ClosedTrade:
    """Recompute closed trade PnL after realistic exit slippage."""
    if slippage <= 0:
        return tr
    slipped_exit = max(0.01, tr.exit_price * (1.0 - slippage))
    sell_amt = slipped_exit * tr.shares
    sf = broker_fee(sell_amt, cfg.fees)
    tx = sell_tax(sell_amt, cfg.fees)
    gross = (slipped_exit - tr.entry_price) * tr.shares
    net = gross - tr.buy_fee - sf - tx
    return replace(
        tr,
        exit_price=round(slipped_exit, 4),
        gross_pnl=gross,
        sell_fee=sf,
        tax=tx,
        net_pnl=net,
    )


def run_blind_benchmark(u, cfg: Config, start_idx: int | None = None) -> dict:
    """Run zero-lookahead blind simulation with slippage, limit-lock, and TAIEX benchmark."""
    dates = u.index.index
    warmup = max(
        cfg.trend.ma_long + 1,
        cfg.trend.mid_return_window + 1,
        cfg.market_filter.ma_window + 1,
        cfg.liquidity.turnover_window,
        cfg.breakout.high_window + 1,
        cfg.risk.atr_window + 1,
    )
    first_i = max(warmup - 1, start_idx or 0)
    init_cap = float(cfg.capital)
    slip = max(0.0, float(cfg.evaluation.slippage_bps) / 10000.0)
    lock_pct = float(cfg.evaluation.limit_lock_pct)
    drag_daily = float(cfg.evaluation.etf_2x_annual_drag) / float(cfg.evaluation.trading_days_per_year)

    if first_i >= len(dates):
        empty_sum = asdict(StrategySummary(init_cap, 0.0, 0.0, 0.0, 0.0))
        return {
            "slippage_bps": cfg.evaluation.slippage_bps,
            "limit_lock_pct": lock_pct,
            "start_date": "",
            "end_date": "",
            "trading_days": 0,
            "benchmark": empty_sum,
            "swing_blind": empty_sum,
            "dual_pool_blind": empty_sum,
            "swing_alpha": 0.0,
            "dual_pool_alpha": 0.0,
            "swing_trade_stats": asdict(compute_trade_stats([], cfg)),
            "blocked_limit_up_entries": 0,
            "deferred_limit_down_exits": 0,
            "walk_forward_segments": [],
            "curve": [],
            "audit_notes": ["歷史交易日數不足，無法執行盲測。"],
        }

    # --- State 1: Benchmark Buy & Hold (100% TAIEX 1x proxy, paying initial fee + slippage) ---
    base_idx_close = float(u.index["close"].iloc[first_i])
    bench_entry_px = base_idx_close * (1.0 + slip)
    bench_fee = broker_fee(init_cap, cfg.fees)
    bench_units = max(0.0, (init_cap - bench_fee) / bench_entry_px) if bench_entry_px > 0 else 0.0
    bench_peak = init_cap

    # --- State 2: Pure Swing Blind Portfolio (with slippage & limit lock, zero future dispositions) ---
    swing_cash = init_cap
    swing_peak = init_cap
    swing_positions: dict[str, Position] = {}
    pending: list[PendingSignal] = []
    swing_closed: list[ClosedTrade] = []
    blocked_limit_up = 0
    deferred_limit_down = 0

    # --- State 3: Dual-Pool Blind Portfolio (ETF Core 006208 + 00631L + Swing Satellite) ---
    # Track 1x market price (normalized to 100) and 2x leveraged ETF proxy (daily compounded - drag)
    px_1x = 100.0
    px_2x = 100.0
    prev_idx_close = base_idx_close
    dual_cash = init_cap
    dual_units_1x = 0.0
    dual_units_2x = 0.0
    dual_peak = init_cap
    dual_positions: dict[str, Position] = {}

    curve: list[BlindCurvePoint] = []
    bench_eqs: list[float] = []
    swing_eqs: list[float] = []
    dual_eqs: list[float] = []

    for i in range(first_i, len(dates)):
        dt = dates[i]
        dt_str = str(dt.date()) if hasattr(dt, "date") else str(dt)
        idx_close = float(u.index["close"].iloc[i])

        if i > first_i and prev_idx_close > 0:
            idx_ret = idx_close / prev_idx_close - 1.0
            px_1x = max(0.01, px_1x * (1.0 + idx_ret))
            px_2x = max(0.01, px_2x * max(0.05, 1.0 + 2.0 * idx_ret - drag_daily))
        prev_idx_close = idx_close

        # 1. Morning Open: execute yesterday's signals on BOTH Pure Swing and Dual-Pool satellite
        for sig in pending:
            full_df = u.prices.get(sig.code)
            if full_df is None:
                continue
            df_t = full_df.loc[:dt]
            if df_t.empty or df_t.index[-1] != dt:
                continue
            open_px = float(df_t["open"].iloc[-1])
            high_px = float(df_t["high"].iloc[-1])
            low_px = float(df_t["low"].iloc[-1])
            if is_limit_up_locked(open_px, high_px, low_px, sig.prev_close, lock_pct):
                blocked_limit_up += 1
                continue
            if not gap_ok(sig.prev_close, open_px, sig.atr14, cfg):
                continue

            exec_entry = open_px * (1.0 + slip)

            # 1a. Pure Swing portfolio entry
            if sig.code not in swing_positions:
                held_s = [
                    Held(
                        code=c,
                        industry=u.industry.get(c, "未分類"),
                        market_value=float(u.prices[c].loc[:dt, "open"].iloc[-1]) * p.shares,
                    )
                    for c, p in swing_positions.items()
                ]
                plan_s = plan_entry(
                    code=sig.code,
                    industry=u.industry.get(sig.code, "未分類"),
                    entry=exec_entry,
                    stop=sig.stop,
                    held=held_s,
                    cash=swing_cash,
                    cfg=cfg,
                )
                if plan_s.approved:
                    swing_cash -= plan_s.cost
                    swing_positions[sig.code] = Position(
                        code=sig.code,
                        entry_date=dt_str,
                        entry_price=exec_entry,
                        shares=plan_s.shares,
                        initial_shares=plan_s.shares,
                        initial_stop=sig.stop,
                        current_stop=sig.stop,
                        highest_price=exec_entry,
                        is_simulated=True,
                    )

            # 1b. Dual-Pool satellite entry (uses remaining cash in dual pool)
            if sig.code not in dual_positions and dual_cash > exec_entry:
                held_d = [
                    Held(
                        code=c,
                        industry=u.industry.get(c, "未分類"),
                        market_value=float(u.prices[c].loc[:dt, "open"].iloc[-1]) * p.shares,
                    )
                    for c, p in dual_positions.items()
                ]
                plan_d = plan_entry(
                    code=sig.code,
                    industry=u.industry.get(sig.code, "未分類"),
                    entry=exec_entry,
                    stop=sig.stop,
                    held=held_d,
                    cash=dual_cash,
                    cfg=cfg,
                )
                if plan_d.approved:
                    dual_cash -= plan_d.cost
                    dual_positions[sig.code] = Position(
                        code=sig.code,
                        entry_date=dt_str,
                        entry_price=exec_entry,
                        shares=plan_d.shares,
                        initial_shares=plan_d.shares,
                        initial_stop=sig.stop,
                        current_stop=sig.stop,
                        highest_price=exec_entry,
                        is_simulated=True,
                    )
        pending = []

        # 2. EOD: step active positions (checking limit-down lock before allowing exit!)
        def _step_book(
            book: dict[str, Position],
            cash_val: float,
            record_trades: bool,
        ) -> float:
            nonlocal deferred_limit_down
            for code in list(book.keys()):
                pos = book[code]
                df_t = u.prices[code].loc[:dt]
                if df_t.empty or df_t.index[-1] != dt:
                    continue
                prev_c = float(df_t["close"].iloc[-2]) if len(df_t) >= 2 else pos.entry_price
                bar = bar_input_from_df(df_t, pos.entry_date, cfg)
                locked_down = is_limit_down_locked(bar.high, bar.low, bar.close, prev_c, lock_pct)
                outcome = step_position(pos, bar, cfg)

                if locked_down and outcome.closed_trades:
                    # Cannot sell when locked at limit-down all day; defer exit to next session
                    if record_trades:
                        deferred_limit_down += 1
                    continue

                for raw_tr in outcome.closed_trades:
                    tr = _apply_exit_slippage(raw_tr, slip, cfg)
                    if record_trades:
                        swing_closed.append(tr)
                    cash_val += tr.exit_price * tr.shares - tr.sell_fee - tr.tax

                if outcome.position is None:
                    del book[code]
                else:
                    book[code] = outcome.position
            return cash_val

        swing_cash = _step_book(swing_positions, swing_cash, record_trades=True)
        dual_cash = _step_book(dual_positions, dual_cash, record_trades=False)

        # 2b. Dual-Pool EOD ETF dynamic allocation rebalance (using strictly idx <= dt)
        idx_t = u.index.loc[:dt]
        dual_stock_val = sum(
            float(u.prices[c].loc[:dt, "close"].iloc[-1]) * p.shares
            for c, p in dual_positions.items()
        )
        dual_etf_val = dual_units_1x * px_1x + dual_units_2x * px_2x
        dual_eq_pre = max(1.0, dual_cash + dual_stock_val + dual_etf_val)

        etf_plan = compute_etf_plan(
            idx_t,
            price_006208=px_1x,
            price_00631l=px_2x,
            cfg=cfg,
            existing_cash_budget=dual_eq_pre,
        )
        w1_target = etf_plan.etf_006208.target_weight
        w2_target = etf_plan.etf_00631l.target_weight

        # Rebalance sells first if weight exceeds target by >= 4%
        cur_w2 = (dual_units_2x * px_2x) / dual_eq_pre
        if dual_units_2x > 0 and (cur_w2 - w2_target) >= 0.04:
            target_val = dual_eq_pre * w2_target
            sell_units = max(0.0, dual_units_2x - target_val / px_2x)
            if sell_units > 0:
                gross_amt = sell_units * px_2x * (1.0 - slip)
                fee_tax = broker_fee(gross_amt, cfg.fees) + math.floor(gross_amt * ETF_SELL_TAX + 0.5)
                dual_cash += max(0.0, gross_amt - fee_tax)
                dual_units_2x -= sell_units

        cur_w1 = (dual_units_1x * px_1x) / dual_eq_pre
        if dual_units_1x > 0 and (cur_w1 - w1_target) >= 0.04:
            target_val = dual_eq_pre * w1_target
            sell_units = max(0.0, dual_units_1x - target_val / px_1x)
            if sell_units > 0:
                gross_amt = sell_units * px_1x * (1.0 - slip)
                fee_tax = broker_fee(gross_amt, cfg.fees) + math.floor(gross_amt * ETF_SELL_TAX + 0.5)
                dual_cash += max(0.0, gross_amt - fee_tax)
                dual_units_1x -= sell_units

        # Rebalance buys if underweight by >= 4% and cash allows
        cur_w1 = (dual_units_1x * px_1x) / dual_eq_pre
        if (w1_target - cur_w1) >= 0.04 and dual_cash > 100:
            need_amt = min(dual_cash * 0.995, (w1_target - cur_w1) * dual_eq_pre)
            fee = broker_fee(need_amt, cfg.fees)
            if need_amt > fee:
                buy_units = (need_amt - fee) / (px_1x * (1.0 + slip))
                dual_units_1x += buy_units
                dual_cash -= need_amt

        cur_w2 = (dual_units_2x * px_2x) / dual_eq_pre
        if (w2_target - cur_w2) >= 0.04 and dual_cash > 100:
            need_amt = min(dual_cash * 0.995, (w2_target - cur_w2) * dual_eq_pre)
            fee = broker_fee(need_amt, cfg.fees)
            if need_amt > fee:
                buy_units = (need_amt - fee) / (px_2x * (1.0 + slip))
                dual_units_2x += buy_units
                dual_cash -= need_amt

        # 3. Mark-to-market all 3 curves
        bench_eq = bench_units * idx_close
        bench_peak = max(bench_peak, bench_eq)
        bench_dd = (bench_peak - bench_eq) / bench_peak if bench_peak > 0 else 0.0

        swing_mkt = sum(
            float(u.prices[c].loc[:dt, "close"].iloc[-1]) * p.shares
            for c, p in swing_positions.items()
        )
        swing_eq = swing_cash + swing_mkt
        swing_peak = max(swing_peak, swing_eq)
        swing_dd = (swing_peak - swing_eq) / swing_peak if swing_peak > 0 else 0.0

        dual_eq = dual_cash + dual_stock_val + dual_units_1x * px_1x + dual_units_2x * px_2x
        dual_peak = max(dual_peak, dual_eq)
        dual_dd = (dual_peak - dual_eq) / dual_peak if dual_peak > 0 else 0.0

        bench_eqs.append(bench_eq)
        swing_eqs.append(swing_eq)
        dual_eqs.append(dual_eq)
        curve.append(
            BlindCurvePoint(
                date=dt_str,
                benchmark_equity=round(bench_eq, 1),
                swing_equity=round(swing_eq, 1),
                dual_pool_equity=round(dual_eq, 1),
                benchmark_dd=round(bench_dd, 4),
                swing_dd=round(swing_dd, 4),
                dual_pool_dd=round(dual_dd, 4),
            )
        )

        # 4. Post-close screening for T+1 open signals (STRICTLY data <= dt, no future dispositions)
        ms = market_state(idx_t, cfg)
        if ms.allow_new_entries:
            eval_results: list[StockResult] = []
            for code, full_df in u.prices.items():
                df_t = full_df.loc[:dt]
                if df_t.empty or df_t.index[-1] != dt:
                    continue
                inst_t = u.inst[code].loc[:dt] if code in u.inst else None
                eval_results.append(
                    evaluate_stock(
                        code,
                        df_t,
                        ms.ret20,
                        inst_t,
                        _revenue_yoy_as_of(u, code, dt),
                        cfg,
                    )
                )
            score_stock_results(eval_results, cfg)
            next_sigs: list[PendingSignal] = []
            for res in eval_results:
                if not res.passed:
                    continue
                stop = initial_stop(
                    res.metrics["close"],
                    res.metrics["atr14"],
                    res.metrics["low"],
                    res.metrics["ma20"],
                    cfg,
                )
                next_sigs.append(
                    PendingSignal(
                        code=res.code,
                        signal_date=dt_str,
                        prev_close=res.metrics["close"],
                        atr14=res.metrics["atr14"],
                        stop=stop,
                        ret20=res.metrics["ret20"],
                        score=res.metrics.get("composite_score", 0.0),
                    )
                )
            next_sigs.sort(key=lambda s: (-s.score, s.code))
            pending = next_sigs

    bench_sum = _summarize_series(bench_eqs, init_cap, cfg)
    swing_sum = _summarize_series(swing_eqs, init_cap, cfg)
    dual_sum = _summarize_series(dual_eqs, init_cap, cfg)

    # Walk-Forward chronological out-of-sample segments
    n_seg = max(1, min(int(cfg.evaluation.walk_forward_segments), len(curve) // 20 or 1))
    segments: list[WalkForwardSegment] = []
    if len(curve) >= 2:
        edges = [round(k * len(curve) / n_seg) for k in range(n_seg + 1)]
        for s_idx in range(n_seg):
            a, b = edges[s_idx], edges[s_idx + 1] - 1
            if b <= a:
                continue
            c_a, c_b = curve[a], curve[b]
            b_ret = c_b.benchmark_equity / c_a.benchmark_equity - 1.0 if c_a.benchmark_equity > 0 else 0.0
            s_ret = c_b.swing_equity / c_a.swing_equity - 1.0 if c_a.swing_equity > 0 else 0.0
            d_ret = c_b.dual_pool_equity / c_a.dual_pool_equity - 1.0 if c_a.dual_pool_equity > 0 else 0.0
            segments.append(
                WalkForwardSegment(
                    segment=s_idx + 1,
                    start_date=c_a.date,
                    end_date=c_b.date,
                    trading_days=b - a + 1,
                    benchmark_return=round(b_ret, 4),
                    swing_return=round(s_ret, 4),
                    dual_pool_return=round(d_ret, 4),
                    swing_alpha=round(s_ret - b_ret, 4),
                    dual_pool_alpha=round(d_ret - b_ret, 4),
                    swing_beat_benchmark=s_ret > b_ret,
                    dual_beat_benchmark=d_ret > b_ret,
                )
            )

    audit_notes = [
        f"嚴格零未來函數：每日收盤僅取 <= 當日 K 線、法人籌碼與已公布月營收，次日開盤進場。",
        f"真實交易摩擦：已計入手續費、證交稅（個股 0.3% / ETF 0.1%）、單邊 {cfg.evaluation.slippage_bps:.0f} bps 滑價，以及漲停鎖死禁買 ({blocked_limit_up} 次) / 跌停鎖死延後賣出 ({deferred_limit_down} 次)。",
        "透明風險提醒：免費 API 每日僅抓取當期高流動性選股池（約 105 檔），歷史回測仍可能殘留部分倖存者偏差；真正 100% 零偏差驗證請以「AI 全自動模擬倉」上線後逐日實操為準。",
    ]

    return {
        "slippage_bps": cfg.evaluation.slippage_bps,
        "limit_lock_pct": lock_pct,
        "start_date": curve[0].date if curve else "",
        "end_date": curve[-1].date if curve else "",
        "trading_days": len(curve),
        "benchmark": asdict(bench_sum),
        "swing_blind": asdict(swing_sum),
        "dual_pool_blind": asdict(dual_sum),
        "swing_alpha": round(swing_sum.total_return - bench_sum.total_return, 4),
        "dual_pool_alpha": round(dual_sum.total_return - bench_sum.total_return, 4),
        "swing_trade_stats": asdict(compute_trade_stats(swing_closed, cfg)),
        "blocked_limit_up_entries": blocked_limit_up,
        "deferred_limit_down_exits": deferred_limit_down,
        "walk_forward_segments": [asdict(seg) for seg in segments],
        "curve": [asdict(pt) for pt in curve],
        "audit_notes": audit_notes,
    }
