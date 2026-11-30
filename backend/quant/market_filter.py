"""TAIEX bear-protection filter."""
from __future__ import annotations

from dataclasses import dataclass

import pandas as pd

from .config import Config
from .indicators import sma


@dataclass(frozen=True)
class MarketState:
    bear: bool
    close: float
    ma60: float
    ma60_falling: bool
    ret20: float

    @property
    def allow_new_entries(self) -> bool:
        return not self.bear


def market_state(index_df: pd.DataFrame, cfg: Config) -> MarketState:
    """Bear protection iff close < MA60 AND MA60 falling (today < yesterday)."""
    w = cfg.market_filter.ma_window
    if len(index_df) < w + 1:
        raise ValueError(f"index needs >= {w + 1} rows")
    ma = sma(index_df["close"], w)
    close = float(index_df["close"].iloc[-1])
    ma_now, ma_prev = float(ma.iloc[-1]), float(ma.iloc[-2])
    falling = ma_now < ma_prev
    rw = cfg.trend.return_window
    ret = close / float(index_df["close"].iloc[-1 - rw]) - 1
    return MarketState(bear=(close < ma_now and falling), close=close, ma60=ma_now,
                       ma60_falling=falling, ret20=ret)
