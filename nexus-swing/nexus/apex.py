"""APEX V2 day-trade rules (the owner's spec, 2026-12-29) as fixed, testable code. No I/O, no language model.

Backtest and live engine call the same functions on completed 5-minute bars. Short setups are the long ones on a
mirrored chart (prices negated), so each rule exists once. What the spec asks for but no source provides (tick
direction, order-book history, broker branches, dated news) scores zero instead of being guessed; see APEX.md.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .market import ceil_tick, floor_tick, tick

NAMES = {"L01": "開盤區間突破回測", "L02": "多頭回踩", "L03": "假跌破反轉", "L04": "跳空延續", "L05": "開低收復", "L06": "強勢整理再突破",
         "S01": "開高走弱", "S02": "弱勢反彈", "S03": "假突破", "S04": "開盤區間跌破反彈", "S05": "跳空走弱延續", "S06": "弱勢整理再跌破",
         "R01": "區間下緣反轉", "R02": "區間上緣反轉"}
SHORT = {"L01": "S04", "L02": "S02", "L03": "S03", "L04": "S05", "L05": "S01", "L06": "S06", "R01": "R02"}


# ---- evening screen on daily bars (modules 5, 6) ----

def prescreen(hist: dict[str, pd.DataFrame], sector: dict[str, str], cfg: dict, max_price: float, at: int = -1) -> dict[str, dict]:
    """Long, short and two-way candidates after the close of bar `at`. Uses nothing later than that bar."""
    rows = {}
    for c, d in hist.items():
        d = d.iloc[:len(d) + at + 1] if at < -1 else d
        if len(d) < 61:
            continue
        o, h, l, k, v = (d[x].to_numpy(float)[-61:] for x in ("raw_open", "raw_high", "raw_low", "raw_close", "volume"))
        if not (np.isfinite(k).all() and np.isfinite(v).all() and h[-1] > 0) or k[-1] > max_price:
            continue
        tr = np.maximum(h[1:] - l[1:], np.maximum(abs(h[1:] - k[:-1]), abs(l[1:] - k[:-1])))[-14:].mean()
        av, turn = v[-21:-1].mean(), (k[-20:] * v[-20:]).mean()
        if turn < cfg["min_turnover"] or tr / k[-1] < cfg["min_atr_pct"] or av <= 0:
            continue
        rng = h[-1] - l[-1]
        rows[c] = dict(close=k[-1], prev_high=h[-1], prev_low=l[-1], hi5=h[-5:].max(), lo5=l[-5:].min(), hi20=h[-20:].max(), lo20=l[-20:].min(), atr=tr,
                       avg_volume=v[-20:].mean(), turnover=turn, rvol=v[-1] / av, loc=(k[-1] - l[-1]) / rng if rng else 0.5, body=(k[-1] - o[-1]) / rng if rng else 0.0,
                       new_hi=k[-1] > h[-21:-1].max(), new_lo=k[-1] < l[-21:-1].min(), ma20=k[-20:].mean(), ma60=k[-60:].mean(),
                       r5=k[-1] / k[-6] - 1, r20=k[-1] / k[-21] - 1, sector=sector.get(c, "其他"))
    if not rows:
        return {}
    t = pd.DataFrame(rows).T.infer_objects()
    sec = t.groupby("sector")["r5"].mean().rank(pct=True)
    t["sec"], t["rs"] = t["sector"].map(sec), t["r20"].rank(pct=True)
    room = (t["atr"] / t["close"] * 300).clip(upper=15)
    liq = np.where(t["turnover"] >= 3e8, 10, 5)
    vol = (t["rvol"] >= 1.5) * 10
    t["long"] = t["new_hi"] * 10 + ((t["close"] > t["ma20"]) & (t["ma20"] > t["ma60"])) * 10 + vol + ((t["loc"] >= 0.7) & (t["body"] > 0)) * 10 + t["sec"] * 15 + t["rs"] * 10 + room + liq
    t["short"] = t["new_lo"] * 10 + ((t["close"] < t["ma20"]) & (t["ma20"] < t["ma60"])) * 10 + vol + ((t["loc"] <= 0.3) & (t["body"] < 0)) * 10 + (1 - t["sec"]) * 15 + (1 - t["rs"]) * 10 + room + liq
    need, n = cfg["min_watch_score"], cfg["watch_size"]
    battle = t[(t["rvol"] >= 2) & (t["atr"] / t["close"] > (t["atr"] / t["close"]).median())]
    lists = {"多方": t[t["long"] >= need].nlargest(n, "long").index, "空方": t[t["short"] >= need].nlargest(n, "short").index,
             "雙向": battle.assign(x=battle["rvol"] * battle["atr"] / battle["close"]).nlargest(n, "x").index}
    out: dict[str, dict] = {}
    for name, codes in lists.items():
        for c in codes:
            out.setdefault(c, {k: (v if isinstance(v, str) else round(float(v), 4)) for k, v in t.loc[c].items()} | {"lists": []})["lists"].append(name)
    return out


def day_levels(d: pd.DataFrame) -> dict | None:
    """The prices `reference` needs, for any one stock."""
    h, l, k = (d[x].to_numpy(float)[-21:] for x in ("raw_high", "raw_low", "raw_close"))
    if len(k) < 21 or not (np.isfinite(k).all() and np.isfinite(h).all() and np.isfinite(l).all()):
        return None
    tr = np.maximum(h[1:] - l[1:], np.maximum(abs(h[1:] - k[:-1]), abs(l[1:] - k[:-1])))[-14:].mean()
    return {n: float(v) for n, v in dict(close=k[-1], prev_high=h[-1], prev_low=l[-1], hi5=h[-5:].max(), lo5=l[-5:].min(), hi20=h[-20:].max(), lo20=l[-20:].min(), atr=tr).items()}


def reference(lv: dict, side: int, cfg: dict, cost: dict) -> dict | None:
    """Pre-open price plan for one lot from daily levels: the worst entry that still leaves the required net reward/risk.

    For the owner to read. Real entries wait for an intraday setup and compute their own stop and target.
    """
    c = side * lv["close"]
    tk = tick(lv["close"])
    fees = lv["close"] * (2 * cost["fee"] + cost["tax"]) + 2 * cost["slip"] * tk
    under, over = (("prev_low", "lo5", "lo20"), ("prev_high", "hi5", "hi20")) if side > 0 else (("prev_high", "hi5", "hi20"), ("prev_low", "lo5", "lo20"))
    stop = max([side * lv[k] for k in under if side * lv[k] < c], default=c - lv["atr"]) - tk
    cap = side * lv["close"] * (1 + side * 0.095)               # beyond the daily price limit nothing can be reached
    for goal in sorted({min(cap, x) for x in [*(side * lv[k] for k in over if side * lv[k] > c + tk), c + lv["atr"]]}):
        e = min((goal + cfg["min_rr"] * stop - (1 + cfg["min_rr"]) * fees) / (1 + cfg["min_rr"]), stop + lv["close"] * cfg["max_stop_pct"], c)
        limit, st, tg = (floor_tick(e), floor_tick(stop), floor_tick(goal)) if side > 0 else (ceil_tick(-e), ceil_tick(-stop), ceil_tick(-goal))
        win, loss = side * (tg - limit) - fees, side * (limit - st) + fees
        if side * (limit - st) >= 2 * tk and win > 0:
            return {"side": side, "limit": limit, "stop": st, "target": tg, "win": round(win * 1000), "loss": round(loss * 1000), "rr": round(win / loss, 2), "gap": round(limit / lv["close"] - 1, 4)}
    return None


# ---- intraday state (modules 4, 8, 10) ----

def series(bars: list[dict]) -> dict:
    o, h, l, c, v = (np.array([b[k] for b in bars], float) for k in "ohlcv")
    cv = np.cumsum(v)
    vw = np.where(cv > 0, np.cumsum((h + l + c) / 3 * v) / np.maximum(cv, 1), c)
    return {"o": o, "h": h, "l": l, "c": c, "v": v, "vw": vw, "t": [b["t"] for b in bars]}


def atr5(x: dict, k: int) -> float:
    a = max(0, k - 13)
    return float((x["h"][a:k + 1] - x["l"][a:k + 1]).mean())


def market(index: dict | None, k: int, breadth: float | None) -> str:
    """bull / bear / range / unknown, from an index ETF against its average price plus the share of rising stocks."""
    if index is None or breadth is None or k < 1 or k >= len(index["c"]):
        return "unknown"
    c, vw = index["c"][k], index["vw"]
    if c > vw[k] and vw[k] > vw[k - 1] and breadth >= 0.6:
        return "bull"
    if c < vw[k] and vw[k] < vw[k - 1] and breadth <= 0.4:
        return "bear"
    return "range"


def swings(h: np.ndarray, l: np.ndarray, k: int) -> tuple[list[int], list[int]]:
    """Swing highs and lows already confirmed at bar k (two completed bars on each side)."""
    hi = [i for i in range(2, k - 1) if h[i] > max(h[i - 2], h[i - 1], h[i + 1], h[i + 2])]
    lo = [i for i in range(2, k - 1) if l[i] < min(l[i - 2], l[i - 1], l[i + 1], l[i + 2])]
    return hi, lo


def mirror(x: dict) -> dict:
    return x | {"o": -x["o"], "h": -x["l"], "l": -x["h"], "c": -x["c"], "vw": -x["vw"]}


# ---- setups (module 13), long side; returns {id: stop reference} ----

def setups(x: dict, k: int, lv: dict, cfg: dict, regime: str, rs: float, rs_sec: float | None) -> dict[str, float]:
    o, h, l, c, v, vw = x["o"], x["h"], x["l"], x["c"], x["v"], x["vw"]
    n, pc, p = cfg["opening_range_min"] // 5, lv["close"], c[k]
    unit, out = abs(pc), {}
    if k < n:
        return out
    rh, rl = h[:n].max(), l[:n].min()
    past = v[max(1, k - 20):k]
    surge = v[k] / past.mean() if len(past) and past.mean() > 0 else 0
    up, rising, turn = p > vw[k], vw[k] > vw[k - 1], p > h[k - 1]
    gap, touch = o[0] - pc, unit * 0.002
    # L01: a valid breakout, then a successful retest. Buying the breakout bar itself is chasing, so it is not used.
    b = next((i for i in range(n, k) if c[i] > rh), None)
    if b is not None and rs > 0 and up and rising:
        pb = v[max(1, b - 20):b].mean()
        if c[b] > vw[b] and vw[b] > vw[b - 1] and pb > 0 and v[b] / pb >= 1.5 and l[k] <= max(rh, vw[k]) + touch and p > max(rh, o[k]) and p - vw[k] <= unit * cfg["max_above_vwap"]:
            out["L01"] = min(l[b + 1:k + 1].min(), rh)
    hi, lo = swings(h, l, k)
    bull = len(hi) > 1 and len(lo) > 1 and h[hi[-1]] > h[hi[-2]] and l[lo[-1]] > l[lo[-2]]
    if bull and hi[-1] < k - 1:
        a, z = max([i for i in lo if i < hi[-1]], default=0), hi[-1]
        leg, back = v[a:z + 1].mean(), v[z + 1:k].mean()
        low = l[z + 1:k + 1].min()
        near = min(abs(low - y) for y in (vw[k], rh, h[hi[-2]])) <= touch * 1.5
        if near and back <= 0.7 * leg and low > l[a] and turn and p > o[k]:
            out["L02"] = low
    for s in (lv["prev_low"], lv["lo5"], rl):
        for i in range(max(n, k - 4), k):
            back = i if c[i] > s else i + 1
            if l[i] < s < c[i - 1] and back < k and c[back] > s and l[back + 1:k + 1].min() >= l[i] and turn and p > max(s, o[k]):
                out["L03"] = l[i]
    if k >= n + 4:
        box_h, box_l, bv = h[k - 4:k].max(), l[k - 4:k].min(), v[k - 4:k].mean()
        day = h[:k].max() - l[:k].min()
        if gap >= 0.25 * lv["atr"] and l[:k + 1].min() > pc and up and rs > 0 and (rs_sec or 0) > 0 and p > box_h and box_h - box_l <= 0.6 * day:
            out["L04"] = box_l
        if up and rising and p - pc > 0.01 * unit and box_h - box_l <= 0.5 * day and bv < v[1:k - 4].mean() and p > box_h and surge >= 1.5:
            out["L06"] = box_l
    if gap <= -0.25 * lv["atr"] and k >= n + 2 and l[:k - 2].min() < l[k - 2:k + 1].min() and up and c[k - 1] <= max(vw[k - 1], o[0]) and p > max(vw[k], o[0]) and turn and surge >= 1.5:
        out["L05"] = l[k - 2:k + 1].min()
    if regime == "range" and k >= 12 and not bull:
        top, bot = h[:k].max(), l[:k].min()
        if top - bot >= 0.5 * lv["atr"] and l[k] <= bot + 0.1 * (top - bot) and l[k] >= bot - touch and turn and p > o[k] and abs(vw[k] - vw[k - 3]) <= touch:
            out["R01"] = min(l[k], bot)
    return out


def evaluate(x: dict, k: int, lv: dict, cfg: dict, cost: dict, ctx: dict, can_short: bool = True) -> list[dict]:
    """Every setup confirmed by completed bar k, scored (module 14) and with its stop, target and net reward/risk.

    ctx: regime, index_ret, sector_ret, sector_up (share of the sector rising), all as of bar k and possibly None.
    """
    regime, pc, px = ctx["regime"], lv["close"], float(x["c"][k])
    ret = px / pc - 1
    if regime == "unknown" or abs(ret) > cfg["max_move"]:
        return []
    tk, found = tick(px), []
    pace = x["v"][:k + 1].sum() / (lv["avg_volume"] * min(1.0, 0.15 + 0.85 * (k + 1) / 54))       # estimated same-time relative volume
    for side in (1, -1):
        if (side < 0 and not can_short) or (regime == "bull" and side < 0) or (regime == "bear" and side > 0):
            continue
        y = x if side > 0 else mirror(x)
        L = lv if side > 0 else {"close": -pc, "prev_low": -lv["prev_high"], "lo5": -lv["hi5"], "atr": lv["atr"]}
        rs = side * (ret - ctx["index_ret"])
        rs_sec = None if ctx["sector_ret"] is None else side * (ret - ctx["sector_ret"])
        hits = setups(y, k, L, cfg, regime, rs, rs_sec)
        if not hits:
            continue
        e, a5 = side * px, atr5(x, k)
        hi, lo = swings(y["h"], y["l"], k)
        struct = len(hi) > 1 and len(lo) > 1 and y["h"][hi[-1]] > y["h"][hi[-2]] and y["l"][lo[-1]] > y["l"][lo[-2]]
        past = x["v"][max(1, k - 20):k]
        surge = x["v"][k] / past.mean() if len(past) and past.mean() > 0 else 0
        up, rising = e > y["vw"][k], y["vw"][k] > y["vw"][k - 1]
        sec_ok = ctx["sector_ret"] is not None and side * ctx["sector_ret"] > 0
        broad = ctx["sector_up"] is not None and (ctx["sector_up"] if side > 0 else 1 - ctx["sector_up"]) >= 0.6
        levels = [side * lv[q] for q in (("prev_high", "hi5", "hi20") if side > 0 else ("prev_low", "lo5", "lo20"))]
        trade_cost = px * (2 * cost["fee"] + cost["tax"]) + 2 * cost["slip"] * tk
        for sid, ref in hits.items():
            risk = max(e - (ref - max(tk, 0.07 * a5)), 0.5 * a5, 2 * tk)
            if risk > px * cfg["max_stop_pct"]:
                continue
            if sid == "R01":
                goal = (y["h"][:k].max() + y["l"][:k].min()) / 2
            else:
                goal = min([q for q in levels if q > e + tk], default=e + lv["atr"])
            goal = min(goal, side * pc * (1 + side * 0.095))
            rr = (goal - e - trade_cost) / (risk + trade_cost)
            slip_r = cost["slip"] * tk / risk
            parts = {"結構": 10 * struct + 10, "量": (0 if pace < 1 else 3 if pace < 1.5 else 5 if pace < 2 else 7) + 5 * (surge >= 1.5 or sid == "L02") + 3 * (sid in ("L01", "L02")),
                     "均價": 7 * up + 5 * rising + 3 * (sid in ("L01", "L02", "L05")), "大盤族群": 5 * (regime == ("bull" if side > 0 else "bear")) + 7 * sec_ok + 3 * broad,
                     "相對強弱": 5 * (rs > 0) + 5 * ((rs_sec or 0) > 0), "盈虧比": 0 if rr < 2 else 8 if rr < 2.5 else 11 if rr < 3 else 15,
                     "流動性": 2 * (tk / px <= 0.003) + 2 * (slip_r <= 0.15) + 1}
            trend = 30 * struct + 10 * up + 10 * rising + 10 * (rs > 0) + 10 * ((rs_sec or 0) > 0) + 15 * (surge >= 1.5) + 15 * (sec_ok and regime != "range")
            found.append({"id": sid if side > 0 else SHORT[sid], "side": side, "entry": px, "stop": round(side * (e - risk), 4), "target": round(side * goal, 4), "risk": risk,
                          "cost": trade_cost, "rr": round(rr, 2), "score": int(sum(parts.values())), "parts": parts, "trend": int(trend), "atr5": a5, "pace": round(float(pace), 2)})
    return sorted(found, key=lambda s: (-s["score"], -s["rr"]))


def passes(s: dict, cfg: dict) -> bool:
    return s["score"] >= cfg["min_score"] and s["rr"] >= cfg["min_rr"]


# ---- money (modules 17, 23) ----

def size(s: dict, day_limit: float, cfg: dict, drawdown: float, day_pnl: float, open_risk: float, cash: float) -> int:
    """Lots for this trade. Every amount is a share of what the owner allows to be lost today."""
    dd = 0.0 if drawdown >= cfg["max_drawdown"] else 0.25 if drawdown >= 0.06 else 0.5 if drawdown >= 0.04 else 0.75 if drawdown >= 0.02 else 1.0
    room = min(day_limit + min(0.0, day_pnl), day_limit * cfg["open_share"]) - open_risk
    one = (s["risk"] + s["cost"]) * 1000
    n = int(min(day_limit * cfg["risk_share"] * dd, room) // one)
    if n < 1 and one <= min(day_limit * cfg["max_share"] * dd, room):
        n = 1               # one lot is the smallest day trade; the spec's ceiling per trade still holds
    return max(0, min(n, int(cash // (s["entry"] * 1000 * 1.005))))


# ---- exits (modules 20, 21) ----

def manage(p: dict, price: float, t: str, cfg: dict) -> str | None:
    """Reason to leave now, on the live price. p: side, stop, target, trail."""
    s = p["side"]
    if s * (price - p["stop"]) <= 0:
        return "移動停利" if s * (p["stop"] - p["entry"]) > 0 else "當沖停損"
    if not p["trail"] and s * (price - p["target"]) >= 0:
        return "當沖停利"
    return "收盤前平倉" if t >= cfg["flat_time"] else None


def on_bar(p: dict, x: dict, k: int, since: int, cfg: dict) -> str | None:
    """After each completed bar: raise the trailing stop (never loosen it) and apply the time stop."""
    s = p["side"]
    best = x["h"][since:k + 1].max() if s > 0 else x["l"][since:k + 1].min()
    run, held = s * (best - p["entry"]) / p["risk"], k - since + 1
    if p["trail"] and run >= 1:
        p["stop"] = s * max(s * p["stop"], s * best - cfg["trail_atr"] * atr5(x, k))
    c = x["c"][k]
    if held >= 2 and run < 0.5 and s * (c - x["c"][k - 1]) < 0 and s * (c - x["vw"][k]) < 0:
        return "時間停損"
    if held >= 4 and run < 0.5 and s * (c - p["entry"]) <= 0:
        return "時間停損"
    return None
