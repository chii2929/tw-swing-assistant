"""Taiwan market rules: ticks, fees, taxes, clock."""
from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone

TW = timezone(timedelta(hours=8))


def now() -> datetime:
    return datetime.now(TW)


def hm(t: datetime) -> str:
    return t.strftime("%H:%M")


def is_etf(code: str) -> bool:
    return code.startswith("00")


def tick(price: float, etf: bool = False) -> float:
    if etf:
        return 0.01 if price < 50 else 0.05
    for limit, step in ((10, 0.01), (50, 0.05), (100, 0.1), (500, 0.5), (1000, 1.0)):
        if price < limit:
            return step
    return 5.0


def floor_tick(price: float, etf: bool = False) -> float:
    t = tick(price, etf)
    return round(math.floor(price / t + 1e-6) * t, 2)


def ceil_tick(price: float, etf: bool = False) -> float:
    t = tick(price, etf)
    return round(math.ceil(price / t - 1e-6) * t, 2)


def fee(amount: float, cfg: dict) -> int:
    f = cfg["fees"]
    return 0 if amount <= 0 else max(int(f["min_fee"]), math.floor(amount * f["rate"] * f["discount"]))


def tax(amount: float, cfg: dict, kind: str = "swing", etf: bool = False) -> int:
    f = cfg["fees"]
    rate = f["tax_etf"] if etf else f["tax_daytrade"] if kind == "daytrade" else f["tax_swing"]
    return math.floor(amount * rate)


def add_business_days(d: datetime, n: int) -> str:
    """T+n settlement date, weekends only (holidays shift it later in reality)."""
    while n:
        d += timedelta(days=1)
        n -= d.weekday() < 5
    return d.strftime("%Y-%m-%d")
