"""Pure decision logic shared verbatim by backtest and live engine.

`Panel` frames are date x code. Every value on row t uses data up to t's close only
(overseas anchors on date t close before Taiwan opens on t+1, when orders execute).
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
import pandas as pd

from . import universe as U


@dataclass
class Panel:
    open: pd.DataFrame
    high: pd.DataFrame
    low: pd.DataFrame
    close: pd.DataFrame
    volume: pd.DataFrame
    index: pd.Series        # TAIEX close
    anchors: pd.DataFrame   # overseas closes

    def upto(self, n: int) -> "Panel":
        return Panel(*(getattr(self, k).iloc[:n] for k in
                       ("open", "high", "low", "close", "volume", "index", "anchors")))


def make_panel(bars: dict[str, pd.DataFrame], codes: list[str] | None = None) -> Panel:
    idx = bars[U.INDEX]["close"]
    dates = idx.index
    codes = [c for c in codes or U.CODES if c in bars]
    f = {k: pd.DataFrame({c: bars[c][k] for c in codes}).reindex(dates) for k in ("open", "high", "low", "close", "volume")}
    anc = pd.DataFrame({a: bars[a]["close"] for a in U.ANCHORS if a in bars})
    anc = anc.reindex(anc.index.union(dates)).ffill().reindex(dates) if len(anc.columns) else pd.DataFrame(index=dates)
    return Panel(**f, index=idx, anchors=anc)


def factors(p: Panel, weights: dict) -> dict[str, pd.DataFrame]:
    c, h, l, v = p.close, p.high, p.low, p.volume
    ma20, ma60 = c.rolling(20).mean(), c.rolling(60).mean()
    prev = c.shift(1)
    tr = pd.concat([h - l, (h - prev).abs(), (l - prev).abs()]).groupby(level=0).max()
    tr = tr.reindex(c.index).where(c.notna())
    atr = tr.ewm(alpha=1 / 14, adjust=False, min_periods=14).mean()

    rank = lambda x: x.rank(axis=1, pct=True) * 100
    technical = rank(rank(c / ma20 - 1) + rank(ma20 / ma60 - 1) + rank(c / h.rolling(60).max()))
    strength = rank(rank(c / c.shift(20)) + rank(c / c.shift(60)))
    flow = rank((v * (2 * ((c - l) / (h - l).where(h > l)).fillna(0.5) - 1)).rolling(10).sum() / v.rolling(10).sum())
    stability = rank(-(atr / c))

    # lead-lag: linked leaders moved, follower has not caught up yet
    ret3 = c / c.shift(3) - 1
    lead = pd.concat([ret3, p.anchors / p.anchors.shift(3) - 1], axis=1)
    num, den = {}, {}
    for a, b, w in U.EDGES:
        if a in lead and b in c:
            num[b] = num.get(b, 0) + lead[a].fillna(0) * w
            den[b] = den.get(b, 0) + w
    net = pd.DataFrame({b: num[b] / den[b] for b in num}, index=c.index)
    network = rank(net.reindex(columns=c.columns) - 0.5 * ret3).fillna(50)

    parts = dict(technical=technical, strength=strength, network=network, flow=flow, stability=stability)
    score = sum(parts[k] * w for k, w in weights.items()) / sum(weights.values())
    return parts | dict(score=score, atr=atr, ma20=ma20, ma60=ma60, turnover=(c * v).rolling(20).mean())


def setups(p: Panel, f: dict, s: dict) -> pd.DataFrame:
    """Boolean eligibility: liquid and in an uptrend."""
    c = p.close
    return (c > f["ma60"]) & (f["ma20"] > f["ma60"]) & (f["turnover"] >= s["min_turnover"]) & (c >= s["min_price"])


def scan_factors(p: Panel, sc: dict) -> dict[str, pd.DataFrame]:
    """Full-market rule: half-year momentum (skipping the last week) combined with low volatility."""
    c, h, l = p.close, p.high, p.low
    turnover = (c * p.volume).rolling(60, min_periods=40).mean()
    ok = (turnover >= sc["min_turnover"]) & (c >= sc["min_price"])
    rank = lambda x: x.where(ok).rank(axis=1, pct=True) * 100
    score = rank(rank(c.shift(5) / c.shift(126)) + rank(-c.pct_change(fill_method=None).rolling(60).std()))
    ma20, ma60, prev = c.rolling(20).mean(), c.rolling(60).mean(), c.shift(1)
    tr = np.fmax(np.fmax((h - l).to_numpy(), (h - prev).abs().to_numpy()), (l - prev).abs().to_numpy())
    atr = pd.DataFrame(tr, c.index, c.columns).where(c.notna()).ewm(alpha=1 / 14, adjust=False, min_periods=14).mean()
    return dict(score=score.where(ok, 0), atr=atr, ma60=ma60, turnover=turnover, ok=ok,
                setup=ok & (c > ma60) & (ma20 > ma60) & (score > 0))


def regime(index: pd.Series) -> pd.Series:
    ma20, ma60 = index.rolling(20).mean(), index.rolling(60).mean()
    r = pd.Series("neutral", index=index.index)
    r[(index > ma60) & (ma20 > ma60)] = "bull"
    r[(index < ma60) & (ma60 < ma60.shift(1))] = "bear"
    return r


def rebalance_day(today, previous) -> bool:
    """First trading day of an ISO week."""
    return pd.Timestamp(today).isocalendar()[:2] != pd.Timestamp(previous).isocalendar()[:2]


def exit_reason(close: float, ma60: float, score: float, market: str, rebalance: bool, params: dict) -> str | None:
    """Decided before the open from the previous close; executed at the open."""
    if market == "bear":
        return "大盤轉空，全數退場"
    if close < ma60:
        return "跌破季線"
    if rebalance and score < params["keep_score"]:
        return "輪動汰弱"
    return None


def update_fuse(b: dict, equity: float, r: dict) -> bool:
    """After each close: trip at dd_halt, then rest halt_days and restart from current equity. True when tripped now."""
    b["peak"] = max(b["peak"], equity)
    if b["halt"]:
        b["halt"] -= 1
        if not b["halt"]:
            b["peak"] = equity
    elif equity <= b["peak"] * (1 - r["dd_halt"]):
        b["halt"] = r["halt_days"]
        return True
    return False


def initial_stop(entry: float, atr: float, params: dict) -> float:
    return entry - params["atr_stop"] * atr


def size(equity: float, cash: float, price: float, cfg: dict) -> int:
    """Equal weight. Under NT$3,000 the minimum fee makes a trade pointless."""
    n = math.floor(min(equity / cfg["risk"]["positions"], cash * 0.99) / price) if price > 0 else 0
    return n if n * price >= 3000 else 0


# ---- day trade: opening range breakout, bought on the pullback, long only ----

def orb_state(bars: list[dict], prev_close: float, avg_volume: float, d: dict) -> dict | None:
    """Where a day-trade candidate stands against the rule, for display and for `orb_signal`.

    `broke`: None before the first close above the opening range, then "ok" or why that breakout does not count.
    `entry_at`: index of the first bar that pulled back to support after a valid breakout and closed up again.
    """
    n = d["opening_range_min"] // 5
    if not bars or prev_close <= 0 or avg_volume <= 0:
        return None
    hi, lo = max(b["h"] for b in bars[:n]), min(b["l"] for b in bars[:n])
    vol = val = 0.0
    broke, at, entry_at, low = None, None, None, None
    for i, b in enumerate(bars):
        vol += b["v"]
        val += (b["h"] + b["l"] + b["c"]) / 3 * b["v"]
        vwap = val / vol if vol else b["c"]
        # Taiwan volume is front-loaded: roughly 25% in the first 20 min, then linear.
        pace = vol / (avg_volume * min(1.0, 0.15 + 0.85 * (i + 1) / 54))
        if i < n:
            continue
        if at is None:
            if b["c"] > hi:
                at, broke = i, "below_vwap" if b["c"] <= vwap else "low_volume" if pace < d["volume_pace"] else "ok"
        elif broke == "ok" and entry_at is None:
            low = b["l"] if low is None else min(low, b["l"])
            if b["l"] <= max(hi, vwap * (1 + d["pullback_touch"])) and b["c"] > b["o"] and vwap < b["c"] <= vwap * (1 + d["max_above_vwap"]):
                entry_at = i
    return {"t": bars[-1]["t"], "last": bars[-1]["c"], "range_high": hi, "range_low": lo, "ready": len(bars) > n, "vwap": vwap, "pace": pace,
            "broke": broke, "entry_at": entry_at, "pullback_low": low}


def orb_signal(bars: list[dict], prev_close: float, avg_volume: float, d: dict) -> dict | None:
    """Evaluate the last completed 5m bar of today's `bars`. avg_volume = 20d mean daily shares."""
    s = orb_state(bars, prev_close, avg_volume, d)
    if not s or s["entry_at"] != len(bars) - 1 or bars[-1]["t"] > d["last_entry"]:
        return None
    entry = bars[-1]["c"]
    if not 0 <= entry / prev_close - 1 <= 0.07 or bars[0]["o"] / prev_close - 1 > d["max_gap"]:
        return None
    stop = max(min(s["pullback_low"] * 0.999, entry * 0.996), entry * (1 - d["max_stop_pct"]))
    return {"entry": entry, "stop": stop, "target": entry + d["reward_r"] * (entry - stop)}
