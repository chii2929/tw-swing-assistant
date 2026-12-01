"""Indicator primitives. Inputs must be adjusted-price DataFrames (rule 1)."""
from __future__ import annotations

import pandas as pd


def sma(s: pd.Series, window: int) -> pd.Series:
    return s.rolling(window).mean()


def true_range(df: pd.DataFrame) -> pd.Series:
    prev_close = df["close"].shift(1)
    parts = pd.concat(
        [df["high"] - df["low"], (df["high"] - prev_close).abs(), (df["low"] - prev_close).abs()],
        axis=1,
    )
    return parts.max(axis=1, skipna=True)


def atr(df: pd.DataFrame, window: int = 14) -> pd.Series:
    """Wilder ATR (rule 8). First `window-1` values are NaN."""
    tr = true_range(df)
    out = tr.ewm(alpha=1 / window, adjust=False, min_periods=window).mean()
    return out


def amplitude(df: pd.DataFrame, window: int) -> pd.Series:
    """Prior-`window` consolidation amplitude BEFORE today (rule 9)."""
    hi = df["high"].shift(1).rolling(window).max()
    lo = df["low"].shift(1).rolling(window).min()
    return (hi - lo) / lo


def pct_return(s: pd.Series, window: int) -> pd.Series:
    return s / s.shift(window) - 1


def prior_high(df: pd.DataFrame, window: int) -> pd.Series:
    """Highest high of the `window` days BEFORE today (rule 10)."""
    return df["high"].shift(1).rolling(window).max()


def prior_close_high(df: pd.DataFrame, window: int) -> pd.Series:
    """Highest close of the `window` days BEFORE today (rule 10)."""
    return df["close"].shift(1).rolling(window).max()


def prior_avg_volume(df: pd.DataFrame, window: int) -> pd.Series:
    """Average volume of the `window` days BEFORE today (rule 11)."""
    return df["volume"].shift(1).rolling(window).mean()


def close_position(df: pd.DataFrame) -> pd.Series:
    """(close-low)/(high-low); NaN when high == low (rule 12)."""
    rng = (df["high"] - df["low"]).where(df["high"] > df["low"])
    return (df["close"] - df["low"]) / rng


def adjust_prices(df: pd.DataFrame, actions: pd.DataFrame | None) -> pd.DataFrame:
    """Backward-adjust OHLC for cash & stock dividends up to df.index[-1] (rules 1, 2).

    actions cols: ex_date (matching df.index dtype or parseable), cash_div (NT$/share),
    stock_div (NT$ stock dividend per share, par=10 => +stock_div/10 shares).
    Only events strictly within df.index range are applied, so truncating df to as_of
    never leaks future corporate actions.
    """
    out = df.copy()
    for col in ("open", "high", "low", "close"):
        out[f"raw_{col}"] = out[col]
    if actions is None or actions.empty or out.empty:
        return out

    act = actions.copy()
    act["ex_date"] = pd.to_datetime(act["ex_date"])
    act = act[(act["ex_date"] > out.index[0]) & (act["ex_date"] <= out.index[-1])]
    act = act.sort_values("ex_date", ascending=False)

    factor = pd.Series(1.0, index=out.index)
    for _, row in act.iterrows():
        ex_dt = row["ex_date"]
        prev_mask = out.index < ex_dt
        if not prev_mask.any():
            continue
        prev_close = float(out.loc[prev_mask, "raw_close"].iloc[-1])
        cash = float(row.get("cash_div", 0.0) or 0.0)
        stock = float(row.get("stock_div", 0.0) or 0.0)
        if prev_close <= cash:
            continue
        # Ex-right/dividend theoretical reference ratio: (P - cash) / (1 + stock/10) / P
        event_ratio = ((prev_close - cash) / (1.0 + stock / 10.0)) / prev_close
        factor.loc[prev_mask] *= event_ratio

    for col in ("open", "high", "low", "close"):
        out[col] = out[col] * factor
    return out

