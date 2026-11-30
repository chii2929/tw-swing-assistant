"""Position sizing, initial stop, gap rule, portfolio constraints (rules 14-18)."""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional

from .config import Config
from .fees import broker_fee


def initial_stop(close: float, atr14: float, low: float, ma20: float, cfg: Config) -> float:
    """MAX(close - 2*ATR14, MIN(low, MA20))."""
    return max(close - cfg.risk.atr_stop_multiple * atr14, min(low, ma20))


def gap_ok(prev_close: float, open_price: float, atr14: float, cfg: Config) -> bool:
    """False (skip chase) if open > prev_close + 0.5*ATR14."""
    return open_price <= prev_close + cfg.risk.gap_atr_multiple * atr14


@dataclass(frozen=True)
class Held:
    code: str
    industry: str
    market_value: float


@dataclass(frozen=True)
class EntryPlan:
    approved: bool
    reason: str
    shares: int = 0
    entry: float = 0.0
    stop: float = 0.0
    risk_amount: float = 0.0
    cost: float = 0.0


def plan_entry(
    code: str,
    industry: str,
    entry: float,
    stop: float,
    held: list[Held],
    cash: Optional[float],
    cfg: Config,
) -> EntryPlan:
    r = cfg.risk
    if stop >= entry:
        return EntryPlan(False, "invalid_stop")
    if len(held) >= r.max_positions:
        return EntryPlan(False, "max_positions")
    if sum(1 for h in held if h.industry == industry) >= r.max_per_industry:
        return EntryPlan(False, "max_per_industry")
    if any(h.code == code for h in held):
        return EntryPlan(False, "already_held")

    cap = cfg.capital
    by_risk = math.floor(cap * r.max_risk_per_trade / (entry - stop))
    by_cap = math.floor(cap * r.max_position_pct / entry)
    avail = cash if cash is not None else cap - sum(h.market_value for h in held)
    shares = min(by_risk, by_cap)
    # shrink until cost incl. buy fee fits in cash
    while shares > 0 and entry * shares + broker_fee(entry * shares, cfg.fees) > avail:
        shares -= 1
    if shares <= 0:
        return EntryPlan(False, "insufficient_size")
    cost = entry * shares + broker_fee(entry * shares, cfg.fees)
    return EntryPlan(True, "ok", shares, entry, stop, (entry - stop) * shares, cost)
