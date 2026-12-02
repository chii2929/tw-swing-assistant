"""Historical backtest & auto paper-trading engine (rules 1, 2, 14-20).

Execution timing:
  - Day T after close: evaluate market filter + stock screener using data <= T only.
  - Day T+1 open: check gap rule (open <= close_T + 0.5*ATR14), size position, deduct cash + buy fee.
  - Day t EOD: step active positions via exit_machine (STOP_LOSS / TIME_STOP / PARTIAL_EXIT / trail),
    credit net sell proceeds, and mark portfolio equity to market.
"""
from __future__ import annotations

from dataclasses import dataclass

import pandas as pd

from .config import Config
from .exit_machine import ClosedTrade, Position, PositionEvent, bar_input_from_df, step_position
from .market_filter import market_state
from .screener import StockResult, evaluate_stock, score_stock_results
from .sizing import Held, gap_ok, initial_stop, plan_entry


@dataclass(frozen=True)
class PendingSignal:
    code: str
    signal_date: str
    prev_close: float
    atr14: float
    stop: float
    ret20: float
    score: float = 0.0


def _revenue_yoy_as_of(u, code: str, dt) -> float | None:
    """Point-in-time revenue YoY on `dt` if series exists, else static fallback."""
    series_map = getattr(u, "revenue_yoy_series", None)
    if series_map and code in series_map:
        s = series_map[code].loc[:dt]
        if s.empty or pd.isna(s.iloc[-1]):
            return None
        return float(s.iloc[-1])
    return u.revenue_yoy.get(code)


@dataclass(frozen=True)
class EquityPoint:
    date: str
    equity: float
    cash: float
    market_value: float
    drawdown: float
    open_positions: int


@dataclass
class BacktestResult:
    initial_capital: float
    final_equity: float
    cash: float
    equity_curve: list[EquityPoint]
    closed_trades: list[ClosedTrade]
    open_positions: list[Position]
    events: list[tuple[str, PositionEvent]]
    skipped_gaps: list[dict]


def run_backtest(u, cfg: Config, start_idx: int | None = None) -> BacktestResult:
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
    dispositions: set[str] = getattr(u, "dispositions", set()) or set()

    cash = float(cfg.capital)
    peak_eq = cash
    positions: dict[str, Position] = {}
    pending: list[PendingSignal] = []
    closed_trades: list[ClosedTrade] = []
    events: list[tuple[str, PositionEvent]] = []
    skipped_gaps: list[dict] = []
    curve: list[EquityPoint] = []

    for i in range(first_i, len(dates)):
        dt = dates[i]
        dt_str = str(dt.date()) if hasattr(dt, "date") else str(dt)

        # 1. Morning Open: execute yesterday's signals at today's open
        for sig in pending:
            full_df = u.prices.get(sig.code)
            if full_df is None:
                continue
            df_t = full_df.loc[:dt]
            if df_t.empty or df_t.index[-1] != dt:
                continue
            open_px = float(df_t["open"].iloc[-1])
            if not gap_ok(sig.prev_close, open_px, sig.atr14, cfg):
                skipped_gaps.append({
                    "date": dt_str, "code": sig.code,
                    "prev_close": sig.prev_close, "open": open_px, "atr14": sig.atr14,
                })
                continue

            held = [
                Held(
                    code=c,
                    industry=u.industry.get(c, "未分類"),
                    market_value=float(u.prices[c].loc[:dt, "open"].iloc[-1]) * p.shares,
                )
                for c, p in positions.items()
            ]
            plan = plan_entry(
                code=sig.code,
                industry=u.industry.get(sig.code, "未分類"),
                entry=open_px,
                stop=sig.stop,
                held=held,
                cash=cash,
                cfg=cfg,
            )
            if not plan.approved:
                continue

            cash -= plan.cost
            pos = Position(
                code=sig.code,
                entry_date=dt_str,
                entry_price=open_px,
                shares=plan.shares,
                initial_shares=plan.shares,
                initial_stop=sig.stop,
                current_stop=sig.stop,
                highest_price=open_px,
                is_simulated=True,
            )
            positions[sig.code] = pos
            events.append((sig.code, PositionEvent(
                dt_str, "ENTRY", price=open_px, shares=plan.shares,
                stop_before=sig.stop, stop_after=sig.stop, detail=f"signal={sig.signal_date}",
            )))
        pending = []

        # 2. EOD: step all active positions via exit state machine
        for code in list(positions.keys()):
            pos = positions[code]
            df_t = u.prices[code].loc[:dt]
            if df_t.empty or df_t.index[-1] != dt:
                continue
            bar = bar_input_from_df(df_t, pos.entry_date, cfg)
            outcome = step_position(pos, bar, cfg)
            for ev in outcome.events:
                events.append((code, ev))
            for tr in outcome.closed_trades:
                closed_trades.append(tr)
                # Initial buy cost was already deducted on entry; credit net sell proceeds
                cash += tr.exit_price * tr.shares - tr.sell_fee - tr.tax
            if outcome.position is None:
                del positions[code]
            else:
                positions[code] = outcome.position

        # 3. Mark-to-market equity curve
        mkt_val = sum(
            float(u.prices[c].loc[:dt, "close"].iloc[-1]) * p.shares
            for c, p in positions.items()
        )
        eq = cash + mkt_val
        peak_eq = max(peak_eq, eq)
        dd = (peak_eq - eq) / peak_eq if peak_eq > 0 else 0.0
        curve.append(EquityPoint(
            date=dt_str, equity=eq, cash=cash, market_value=mkt_val,
            drawdown=dd, open_positions=len(positions),
        ))

        # 4. Post-close screening for T+1 open signals (strictly using data <= dt)
        idx_t = u.index.loc[:dt]
        ms = market_state(idx_t, cfg)
        if ms.allow_new_entries:
            eval_results: list[StockResult] = []
            for code, full_df in u.prices.items():
                if code in dispositions:
                    continue
                df_t = full_df.loc[:dt]
                if df_t.empty or df_t.index[-1] != dt:
                    continue
                inst_t = u.inst[code].loc[:dt] if code in u.inst else None
                eval_results.append(
                    evaluate_stock(
                        code, df_t, ms.ret20, inst_t,
                        _revenue_yoy_as_of(u, code, dt), cfg,
                    )
                )
            score_stock_results(eval_results, cfg)
            next_sigs: list[PendingSignal] = []
            for res in eval_results:
                if res.code in positions or not res.passed:
                    continue
                stop = initial_stop(
                    res.metrics["close"], res.metrics["atr14"],
                    res.metrics["low"], res.metrics["ma20"], cfg,
                )
                next_sigs.append(PendingSignal(
                    code=res.code,
                    signal_date=dt_str,
                    prev_close=res.metrics["close"],
                    atr14=res.metrics["atr14"],
                    stop=stop,
                    ret20=res.metrics["ret20"],
                    score=res.metrics.get("composite_score", 0.0),
                ))
            next_sigs.sort(key=lambda s: (-s.score, s.code))
            pending = next_sigs

    final_eq = curve[-1].equity if curve else cash
    return BacktestResult(
        initial_capital=float(cfg.capital),
        final_equity=final_eq,
        cash=cash,
        equity_curve=curve,
        closed_trades=closed_trades,
        open_positions=list(positions.values()),
        events=events,
        skipped_gaps=skipped_gaps,
    )
