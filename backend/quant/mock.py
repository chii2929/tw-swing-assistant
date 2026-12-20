"""Deterministic mock data (fixed seeds, rule 26)."""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from .global_market import GlobalMarketInput, make_mock_global_market


def _frame(close, high, low, open_, volume, dates) -> pd.DataFrame:
    df = pd.DataFrame({"open": open_, "high": high, "low": low, "close": close,
                       "volume": volume}, index=dates)
    df["turnover"] = df["close"] * df["volume"]
    return df


def make_dates(n: int, end: str = "2026-11-30") -> pd.DatetimeIndex:
    return pd.bdate_range(end=end, periods=n)


def make_index(n: int = 120, drift: float = 0.0005, seed: int = 1) -> pd.DataFrame:
    dates = make_dates(n)
    idx = np.arange(n, dtype=float)
    # Gentle bullish trend with realistic two-way breath so RSI14 sits around ~58
    wiggle = 0.0025 * np.sin(idx * 1.1)
    close = 18000.0 * ((1.0 + drift) ** idx) * (1.0 + wiggle)
    return _frame(close, close * 1.004, close * 0.996, close, np.full(n, 3e9), dates)


def make_breakout_stock(n: int = 120, base: float = 100.0, daily: float = 0.002,
                        volume: float = 1_000_000, breakout_gain: float = 0.03):
    """A stock that satisfies every screening condition on its last day."""
    dates = make_dates(n)
    close = base * (1 + daily) ** np.arange(n)
    open_ = np.r_[close[0], close[:-1]] * 1.0005
    high = close * 1.003
    low = close * 0.997
    vol = np.full(n, float(volume))
    # last day: strong breakout candle
    o = close[-2] * 1.002
    c = o * (1 + breakout_gain)
    open_[-1], close[-1] = o, c
    high[-1], low[-1] = c * 1.002, o * 0.999
    vol[-1] = volume * 2.0
    df = _frame(close, high, low, open_, vol, dates)
    inst = pd.DataFrame(
        {"foreign_net": [0.0] * (n - 5) + [0.05 * volume] * 4 + [0.0],
         "trust_net": [0.0] * (n - 5) + [0.02 * volume] * 4 + [0.0]}, index=dates)
    return df, inst


def make_random_stock(seed: int, n: int = 120, base: float = 50.0):
    rng = np.random.default_rng(seed)
    dates = make_dates(n)
    ret = rng.normal(0.0, 0.02, n)
    close = base * np.cumprod(1 + ret)
    spread = np.abs(rng.normal(0.01, 0.005, n))
    high, low = close * (1 + spread), close * (1 - spread)
    open_ = np.r_[close[0], close[:-1]] * (1 + rng.normal(0, 0.004, n))
    vol = rng.integers(200_000, 2_000_000, n).astype(float)
    df = _frame(close, np.maximum.reduce([high, open_, close]),
                np.minimum.reduce([low, open_, close]), open_, vol, dates)
    inst = pd.DataFrame({"foreign_net": rng.normal(0, 30_000, n),
                         "trust_net": rng.normal(0, 10_000, n)}, index=dates)
    return df, inst


@dataclass
class MockUniverse:
    prices: dict[str, pd.DataFrame]
    inst: dict[str, pd.DataFrame]
    revenue_yoy: dict[str, float]
    industry: dict[str, str]
    index: pd.DataFrame
    names: dict[str, str] = field(default_factory=dict)
    stock_directory: dict[str, list[str]] = field(default_factory=lambda: {
        "2330": ["台積電", "半導體業"],
        "2317": ["鴻海", "其他電子業"],
        "2454": ["聯發科", "半導體業"],
        "2308": ["台達電", "電子零組件業"],
        "2382": ["廣達", "電腦及週邊設備業"],
        "2603": ["長榮", "航運業"],
        "2618": ["長榮航", "航運業"],
        "3231": ["緯創", "電腦及週邊設備業"],
        "3017": ["奇鋐", "電腦及週邊設備業"],
        "6446": ["藥華藥", "生技醫療業"],
        "006208": ["富邦台50", "ETF"],
        "00631L": ["元大台灣50正2", "ETF"],
    })
    etf_prices: dict[str, float] = field(default_factory=lambda: {"006208": 114.55, "00631L": 238.40})
    dispositions: set[str] = field(default_factory=set)
    news_scenarios: dict[str, str] = field(default_factory=dict)
    global_market: GlobalMarketInput = field(default_factory=make_mock_global_market)
    whale_holdings: dict[str, pd.DataFrame] = field(default_factory=dict)
    odd_lot_prices: dict[str, dict] = field(default_factory=dict)
    market_daily_quotes: dict[str, dict] = field(default_factory=dict)


def make_universe(seed: int = 42, n_random: int = 30, n_planted: int = 3) -> MockUniverse:
    prices, inst, rev, ind = {}, {}, {}, {}
    sectors = ["半導體", "電子零組件", "金融", "航運", "生技"]
    for i in range(n_random):
        code = f"{2000 + i}"
        prices[code], inst[code] = make_random_stock(seed + i)
        rev[code] = float(np.random.default_rng(seed + i).normal(0.1, 0.15))
        ind[code] = sectors[i % len(sectors)]
    for j in range(n_planted):
        code = f"{3000 + j}"
        prices[code], inst[code] = make_breakout_stock(base=80 + 20 * j)
        rev[code] = 0.25
        ind[code] = sectors[j % 2]
    return MockUniverse(prices, inst, rev, ind, make_index())


def make_wave_stock(
    n: int,
    signal_idx: int,
    post_returns: list[float],
    base: float = 100.0,
    volume: float = 1_000_000.0,
):
    """Stock that triggers a valid breakout at `signal_idx` then follows `post_returns`."""
    dates = make_dates(n)
    close = np.empty(n, dtype=float)
    open_ = np.empty(n, dtype=float)
    high = np.empty(n, dtype=float)
    low = np.empty(n, dtype=float)
    vol = np.full(n, volume, dtype=float)

    # Steady uptrend up to signal_idx - 1
    for i in range(signal_idx):
        close[i] = base * (1.002 ** i)
        open_[i] = close[i - 1] * 1.0005 if i > 0 else close[i] * 0.999
        high[i] = close[i] * 1.003
        low[i] = close[i] * 0.997

    # Breakout candle on signal_idx
    o_sig = close[signal_idx - 1] * 1.002
    c_sig = o_sig * 1.03
    open_[signal_idx], close[signal_idx] = o_sig, c_sig
    high[signal_idx], low[signal_idx] = c_sig * 1.002, o_sig * 0.999
    vol[signal_idx] = volume * 2.0

    # Post-signal path (T+1 opens flat at yesterday's close so gap_ok passes)
    for k, r in enumerate(post_returns, start=1):
        idx = signal_idx + k
        if idx >= n:
            break
        prev_c = close[idx - 1]
        open_[idx] = prev_c * 1.001
        close[idx] = prev_c * (1.0 + r)
        high[idx] = max(open_[idx], close[idx]) * 1.004
        low[idx] = min(open_[idx], close[idx]) * 0.996

    last_filled = min(n - 1, signal_idx + len(post_returns))
    for idx in range(last_filled + 1, n):
        close[idx] = close[idx - 1] * 1.0005
        open_[idx] = close[idx - 1]
        high[idx] = close[idx] * 1.002
        low[idx] = close[idx] * 0.998

    df = _frame(close, high, low, open_, vol, dates)
    f_net = np.zeros(n)
    t_net = np.zeros(n)
    f_net[signal_idx - 4:signal_idx] = 0.05 * volume
    t_net[signal_idx - 4:signal_idx] = 0.02 * volume
    inst = pd.DataFrame({"foreign_net": f_net, "trust_net": t_net}, index=dates)
    return df, inst


def make_backtest_universe(n: int = 160, seed: int = 7) -> MockUniverse:
    """Multi-wave universe producing wins, trailing stops, partial exits, and stop-losses."""
    u = make_universe(seed=seed, n_random=10, n_planted=0)
    u.index = make_index(n=n, drift=0.0004)
    # Re-create random stocks with length n
    sectors = ["半導體", "電子零組件", "金融", "航運", "生技"]
    u.prices.clear()
    u.inst.clear()
    for i in range(8):
        code = f"{2100 + i}"
        u.prices[code], u.inst[code] = make_random_stock(seed + i, n=n)
        u.revenue_yoy[code] = 0.08
        u.industry[code] = sectors[i % len(sectors)]

    waves = [
        # Strong +26% winner then pullback -> TRAIL_STOP win
        ("3101", "瑞芯半導", "半導體", 70, [0.04, 0.05, 0.05, 0.05, 0.04, -0.09, -0.05], 90.0),
        # Moderate +15% then dip below 10MA -> PARTIAL_EXIT + BREAKEVEN_STOP
        ("3102", "致遠電通", "電子零組件", 85, [0.04, 0.04, 0.04, 0.03, -0.02, -0.03, -0.10], 110.0),
        # Quick stop-loss (-4%)
        ("3103", "海峰航運", "航運", 100, [-0.04, -0.02], 80.0),
        # Another strong +24% winner -> TRAIL_STOP win
        ("3104", "康盛生醫", "生技", 112, [0.05, 0.05, 0.06, 0.05, -0.09], 95.0),
        # Stagnant 8 days (<3%) -> TIME_STOP
        ("3105", "華信金控", "金融", 125, [0.002] * 9, 85.0),
        # Current-day fresh candidate on last bar (n - 1)
        ("3000", "晶創光電", "半導體業", n - 1, [], 100.0),
        ("3001", "宇軒科技", "電子零組件業", n - 1, [], 120.0),
        ("3002", "宏達電控", "半導體業", n - 1, [], 140.0),
        ("6690", "安碁資訊", "資訊服務業", n - 1, [], 185.0),
        ("6446", "藥華藥", "生技醫療業", 118, [0.03, 0.04, 0.03, -0.02], 520.0),
    ]
    for code, name, sec, sig_i, post, base in waves:
        u.prices[code], u.inst[code] = make_wave_stock(n, sig_i, post, base=base)
        u.revenue_yoy[code] = 0.28
        u.industry[code] = sec
        u.names[code] = name
    u.news_scenarios["3001"] = "one_off_gain"
    u.dispositions.add("3002")

    # Deterministic synthetic weekly whale holdings (>=400 & >=1000 lots) & EOD odd-lot prices
    from .whale_backtest import make_synthetic_whale_frame

    for idx_w, (code, df_c) in enumerate(u.prices.items()):
        u.whale_holdings[code] = make_synthetic_whale_frame(df_c, u.inst.get(code), seed=seed * 100 + idx_w)
        last_close = float(df_c["close"].iloc[-1])
        odd_px = round(last_close + (0.5 if last_close >= 100 else 0.1), 2)
        u.odd_lot_prices[code] = {
            "price": odd_px,
            "bid": round(max(0.01, odd_px - 0.5), 2),
            "ask": odd_px,
            "volume": 12500,
            "time": str(df_c.index[-1].date()),
            "source": "FINMIND_ODD_EOD",
        }
    return u
