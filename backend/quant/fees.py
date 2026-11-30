"""Fee / tax calculation (rule 19). Integer NT$."""
from __future__ import annotations

import math
from dataclasses import dataclass

from .config import FeesCfg


def _round_half_up(x: float) -> int:
    return int(math.floor(x + 0.5))


def broker_fee(amount: float, cfg: FeesCfg) -> int:
    if amount <= 0:
        return 0
    return max(cfg.min_fee, _round_half_up(amount * cfg.rate * cfg.discount))


def sell_tax(amount: float, cfg: FeesCfg) -> int:
    return _round_half_up(amount * cfg.sell_tax) if amount > 0 else 0


@dataclass(frozen=True)
class TradePnL:
    gross: float
    buy_fee: int
    sell_fee: int
    tax: int
    net: float


def round_trip_pnl(entry_price: float, exit_price: float, shares: int, cfg: FeesCfg) -> TradePnL:
    buy_amt = entry_price * shares
    sell_amt = exit_price * shares
    bf = broker_fee(buy_amt, cfg)
    sf = broker_fee(sell_amt, cfg)
    tax = sell_tax(sell_amt, cfg)
    gross = sell_amt - buy_amt
    return TradePnL(gross=gross, buy_fee=bf, sell_fee=sf, tax=tax, net=gross - bf - sf - tax)
