"""Replay of a day-trade plan ("time machine"): the odds of a limit order placed before the open. No I/O.

Two answers, both after fees, tax and slippage: thousands of artificial sessions built from this stock's own recent
5-minute bars, and what the same price rule really did on each of those past days. It informs the owner; no order uses it.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

SLOTS = [f"{9 + i // 12:02d}:{i % 12 * 5:02d}" for i in range(51)]      # 09:00 to the bar that closes at 13:15, when day trades are flattened
MIN_DAYS = 20


def sessions(bars: list[dict], closes: pd.Series) -> tuple[list[str], np.ndarray]:
    """Dates and an array (day, slot, o/h/l/c), each bar relative to the close before it; the first to yesterday's close."""
    at, days = {t: i for i, t in enumerate(SLOTS)}, {}
    for b in bars:
        if b["t"] in at and b["c"] > 0:
            days.setdefault(b["d"], {})[at[b["t"]]] = b
    prev = closes.dropna()
    names, out = [], []
    for d, got in sorted(days.items()):
        before = prev[prev.index < pd.Timestamp(d)]
        if 0 not in got or len(got) < 26 or not len(before):
            continue
        last, rows = float(before.iloc[-1]), []
        for i in range(len(SLOTS)):
            b = got.get(i)
            rows.append([b[k] / last for k in "ohlc"] if b else [1.0] * 4)      # no trade in five minutes: price unchanged
            last = b["c"] if b else last
        if abs(rows[0][0] - 1) <= 0.105:
            names.append(d)
            out.append(rows)
    return names, np.array(out, float).reshape(-1, len(SLOTS), 4)


def paths(rel: np.ndarray, close: float) -> np.ndarray:
    """Prices from relative bars, held inside the 10 % daily limit."""
    base = np.concatenate([np.full((len(rel), 1), close), close * np.cumprod(rel[:, :, 3], axis=1)[:, :-1]], axis=1)
    return np.clip(rel * base[:, :, None], close * 0.9, close * 1.1)


def draw(rel: np.ndarray, n: int, rng: np.random.Generator, window: int = 2) -> np.ndarray:
    """`n` sessions, each bar taken from a random past day at about the same time; the first bar only from other first bars."""
    k = rel.shape[1]
    slot = np.clip(np.arange(k) + rng.integers(-window, window + 1, (n, k)), 1, k - 1)
    slot[:, 0] = 0
    return rel[rng.integers(0, len(rel), (n, k)), slot]


def play(p: np.ndarray, plan: dict) -> dict:
    """What a resting limit order does on each session. Stop before target when one bar touches both, no target on the entry bar."""
    s = plan["side"]
    o, c = s * p[:, :, 0], s * p[:, :, 3]
    h, l = (p[:, :, 1], p[:, :, 2]) if s > 0 else (-p[:, :, 2], -p[:, :, 1])
    limit, stop, goal = (s * plan[k] for k in ("limit", "stop", "target"))
    fees = goal - limit - plan["win"]
    n = len(p)
    entry, net, how = np.full(n, np.nan), np.full(n, np.nan), np.zeros(n, int)       # how: 0 never filled, 1 target, 2 stop, 3 time
    dead = o[:, 0] <= stop                                                          # opened beyond the stop: the plan is void
    for i in range(p.shape[1]):
        new = np.isnan(entry) & ~dead & (l[:, i] <= limit)
        entry[new] = np.minimum(limit, o[new, i])
        live = ~np.isnan(entry) & (how == 0)
        out = live & (l[:, i] <= stop)
        net[out] = np.where(new[out], stop, np.minimum(stop, o[out, i])) - entry[out] - fees
        how[out] = 2
        won = live & ~out & ~new & (h[:, i] >= goal)
        net[won], how[won] = goal - entry[won] - fees, 1
    left = ~np.isnan(entry) & (how == 0)
    net[left], how[left] = c[left, -1] - entry[left] - fees, 3
    return {"how": how, "net": net}


def summary(r: dict) -> dict:
    hit = r["how"] > 0
    k, net = int(hit.sum()), r["net"][hit]
    f = lambda x: round(float(x), 4)
    return {"n": len(hit), "filled": k} | ({"fill": f(k / len(hit)), "target": f((r["how"] == 1).sum() / k), "stop": f((r["how"] == 2).sum() / k), "time": f((r["how"] == 3).sum() / k),
                                          "green": f((net > 0).mean()), "avg": f(net.mean())} if k else {})


def odds(rel: np.ndarray, plan: dict, close: float, n: int = 10_000, seed: int = 19) -> dict | None:
    if len(rel) < MIN_DAYS:
        return None
    return summary(play(paths(draw(rel, n, np.random.default_rng(seed)), close), plan))


def history(names: list[str], rel: np.ndarray, daily: pd.DataFrame, make) -> dict:
    """The same rule on each real session. `make(daily bars before that day)` returns that day's plan or None."""
    how, net = [], []
    for d, day in zip(names, rel):
        past = daily[daily.index < pd.Timestamp(d)]
        plan = make(past)
        if plan:
            r = play(paths(day[None], float(past["raw_close"].iloc[-1])), plan)
            how.append(r["how"][0])
            net.append(r["net"][0])
    return summary({"how": np.array(how, int), "net": np.array(net, float)}) if how else {"n": 0, "filled": 0}
