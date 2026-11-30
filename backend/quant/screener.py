"""Stock screener. Evaluates the LAST row of the given frames (as_of = last date).

Callers must truncate frames to as_of (rule 2). Missing data => condition fails (rule 5).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

import pandas as pd

from .config import Config
from .indicators import (amplitude, atr, close_position, pct_return, prior_avg_volume,
                         prior_high, sma)

# Gate order = funnel order.
CONDITIONS = [
    "liquidity", "revenue", "trend", "rel_strength", "amplitude",
    "chip_days", "chip_ratio", "breakout", "volume", "candle",
]


@dataclass
class StockResult:
    code: str
    checks: dict[str, bool]
    metrics: dict[str, float]
    notes: list[str] = field(default_factory=list)
    ex_div_flag: bool = False

    @property
    def passed(self) -> bool:
        return all(self.checks.values())

    @property
    def failed(self) -> list[str]:
        return [k for k, v in self.checks.items() if not v]

    @property
    def near_miss(self) -> bool:
        return len(self.failed) == 1


def _num(x) -> Optional[float]:
    return None if x is None or pd.isna(x) else float(x)


def evaluate_stock(
    code: str,
    df: pd.DataFrame,
    index_ret20: float,
    inst: Optional[pd.DataFrame],
    revenue_yoy: Optional[float],
    cfg: Config,
    ex_div_within_window: bool = False,
) -> StockResult:
    """df cols: open high low close volume turnover. inst cols: foreign_net trust_net (shares)."""
    checks = {c: False for c in CONDITIONS}
    m: dict[str, float] = {}
    notes: list[str] = []
    need = max(cfg.trend.ma_long + 1, cfg.liquidity.turnover_window,
               cfg.breakout.high_window + 1, cfg.risk.atr_window + 1)
    if len(df) < need:
        notes.append(f"history<{need}")
        return StockResult(code, checks, m, notes, ex_div_within_window)

    t, lq, bo, ch = cfg.trend, cfg.liquidity, cfg.breakout, cfg.chip
    last = df.iloc[-1]
    ma_s, ma_l = sma(df["close"], t.ma_short), sma(df["close"], t.ma_long)

    # liquidity
    avg_turn = _num(df["turnover"].rolling(lq.turnover_window).mean().iloc[-1])
    m["avg_turnover_20"] = avg_turn if avg_turn is not None else float("nan")
    checks["liquidity"] = avg_turn is not None and avg_turn >= lq.min_avg_turnover

    # revenue
    if revenue_yoy is None:
        notes.append("revenue_missing")
    else:
        m["revenue_yoy"] = revenue_yoy
        checks["revenue"] = revenue_yoy >= lq.min_revenue_yoy

    # trend
    c, s, l = float(last["close"]), _num(ma_s.iloc[-1]), _num(ma_l.iloc[-1])
    s_prev = _num(ma_s.iloc[-2])
    m.update(close=c, ma20=s or float("nan"), ma60=l or float("nan"))
    checks["trend"] = None not in (s, l, s_prev) and c > s > l and s > s_prev

    # relative strength
    ret = _num(pct_return(df["close"], t.return_window).iloc[-1])
    m["ret20"] = ret if ret is not None else float("nan")
    checks["rel_strength"] = ret is not None and ret > index_ret20

    # amplitude
    amp = _num(amplitude(df, t.amplitude_window).iloc[-1])
    m["amp10"] = amp if amp is not None else float("nan")
    checks["amplitude"] = amp is not None and amp <= t.max_amplitude

    # chip
    if inst is None or len(inst) < ch.window:
        notes.append("inst_missing")
    else:
        tail = inst.iloc[-ch.window:]
        net = tail["foreign_net"] + tail["trust_net"]
        vol = df["volume"].iloc[-ch.window:].sum()
        days = int((net > 0).sum())
        ratio = float(net.sum() / vol) if vol > 0 else float("nan")
        m["chip_buy_days"], m["chip_ratio"] = days, ratio
        checks["chip_days"] = days >= ch.min_buy_days
        checks["chip_ratio"] = (not pd.isna(ratio)) and ratio >= ch.min_net_buy_ratio

    # breakout
    ph = _num(prior_high(df, bo.high_window).iloc[-1])
    m["prior_high20"] = ph if ph is not None else float("nan")
    checks["breakout"] = ph is not None and c > ph

    pv = _num(prior_avg_volume(df, bo.volume_window).iloc[-1])
    m["vol_ratio"] = float(last["volume"]) / pv if pv else float("nan")
    checks["volume"] = pv is not None and pv > 0 and float(last["volume"]) >= bo.volume_multiple * pv

    cp = _num(close_position(df).iloc[-1])
    m["close_pos"] = cp if cp is not None else float("nan")
    checks["candle"] = float(last["close"]) > float(last["open"]) and cp is not None \
        and cp >= bo.min_close_position

    a = _num(atr(df, cfg.risk.atr_window).iloc[-1])
    m["atr14"] = a if a is not None else float("nan")
    m["low"] = float(last["low"])
    return StockResult(code, checks, m, notes, ex_div_within_window)


def funnel(results: list[StockResult]) -> list[tuple[str, int]]:
    """Sequential gate counts: how many survive each condition in CONDITIONS order."""
    out = [("universe", len(results))]
    alive = results
    for cond in CONDITIONS:
        alive = [r for r in alive if r.checks[cond]]
        out.append((cond, len(alive)))
    return out
