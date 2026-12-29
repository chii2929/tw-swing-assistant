"""APEX Swing & Investment V1 (the owner's spec, 2026-12-29) as fixed, testable rules. No I/O, no language model.

One feature table serves the evening screen, the backtest and the price plans. Every value on row t uses data up to t's
close. What no source provides (quarterly statements, consensus, guidance, broker branches, borrow fees) stays unknown:
it scores nothing, and the total is scaled to the points that can be known. See APEX-SWING.md.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

from .market import ceil_tick, floor_tick, tick

HORIZON = {"short": "短線", "medium": "中線", "long": "長線"}
NAMES = {"L01": "放量突破整理區", "L02": "多頭量縮回檔", "L03": "假跌破反轉", "L04": "主流族群領頭股", "L08": "獲利成長的長期多頭", "L09": "營收成長加速段", "L10": "強勢整理延續",
         "S01": "高檔突破失敗", "S02": "空頭反彈", "S03": "放量跌破支撐", "S09": "弱勢族群落後股", "S10": "多頭結構破壞"}
USES = {"L01": ("short", "medium"), "L02": ("medium",), "L03": ("short",), "L04": ("medium",), "L08": ("long",), "L09": ("medium",), "L10": ("short", "medium")}
# the spec's weights; None marks the parts without any data source
WEIGHTS = {
    "short": {"tech": 25, "momentum": 20, "chips": 15, "sector": 15, "catalyst": 10, "surprise": 5, "quality": 5, "value": 5},
    "medium": {"tech": 20, "quality": 20, "sector": 15, "catalyst": 10, "chips": 10, "surprise": 10, "value": 10, "macro": 5},
    "long": {"quality": 25, "sector": 20, "value": 20, "moat": 15, "surprise": 10, "macro": 5, "tech": 5},
}
SUPPORT = {"short": ("lo5", "lo10", "ma20"), "medium": ("lo20", "ma60"), "long": ("lo60", "ma120")}


def features(p, sector: dict[str, str], facts: dict[str, dict] | None = None, regime: pd.Series | None = None) -> dict[str, pd.DataFrame]:
    """`facts` {code: {pe, pb, rev_yoy, net, whale, margin}} describes today only, so the backtest passes None."""
    c, h, l, o, v = p.close, p.high, p.low, p.open, p.volume
    ma = {n: c.rolling(n).mean() for n in (20, 60, 120)}
    prev = c.shift(1)
    tr = np.fmax(np.fmax((h - l).to_numpy(), (h - prev).abs().to_numpy()), (l - prev).abs().to_numpy())
    f = {"close": c, "open": o, "high": h, "low": l, "atr": pd.DataFrame(tr, c.index, c.columns).where(c.notna()).ewm(alpha=1 / 14, adjust=False, min_periods=14).mean(),
         "turnover": (c * v).rolling(20).mean(), "rvol": v / v.rolling(20).mean().shift(1)}
    f |= {f"ma{n}": x for n, x in ma.items()} | {f"lo{n}": l.rolling(n).min() for n in (5, 10, 20, 60)} | {f"hi{n}": h.rolling(n, min_periods=min(n, 120)).max() for n in (20, 60, 120, 250)}
    rank = lambda x: x.rank(axis=1, pct=True)
    sec = pd.Series({x: sector.get(x) or "其他" for x in c.columns})
    def by_sector(x):
        g = x.T.groupby(sec).mean().T.rank(axis=1, pct=True)
        return pd.DataFrame(g[sec.values].to_numpy(), c.index, c.columns)
    f["r20"], f["r60"] = rank(c / c.shift(20)), rank(c / c.shift(60))
    f["sec20"], f["sec60"] = by_sector(c / c.shift(20)), by_sector(c / c.shift(60))
    f["loc"] = ((c - l) / (h - l).where(h > l)).fillna(0.5)
    up = (v * (2 * f["loc"] - 1)).rolling(20).sum() / v.rolling(20).sum()
    flow = by_sector((c * v).rolling(5).mean() / (c * v).rolling(60).mean())
    f["tech"] = (c > ma[20]) * 0.25 + (ma[20] > ma[60]) * 0.25 + (ma[60] > ma[60].shift(10)) * 0.2 + ((c / f["hi60"] - 0.8) / 0.2).clip(0, 1) * 0.3
    f["momentum"] = f["r20"] * 0.5 + rank(up) * 0.3 + rank(v.rolling(5).mean() / v.rolling(60).mean()) * 0.2
    f["sector"] = {"short": f["sec20"] * 0.6 + flow * 0.4, "medium": f["sec60"] * 0.6 + flow * 0.4, "long": f["sec60"]}
    f["macro"] = None if regime is None else pd.DataFrame(np.repeat(regime.map({"bull": 1.0, "neutral": 0.6, "bear": 0.2}).to_numpy()[:, None], len(c.columns), 1), c.index, c.columns)
    known = {k: None for k in ("chips", "quality", "value", "rev_yoy")}
    if facts:
        t = pd.DataFrame({x: facts.get(x) or {} for x in c.columns}, index=["pe", "pb", "rev_yoy", "net", "whale", "margin"]).T.astype(float)
        av = v.iloc[-20:].mean() / 1000
        parts = pd.DataFrame({"net": (t["net"] / av * 5 + 0.5).clip(0, 1), "whale": (t["whale"] * 100 + 0.5).clip(0, 1), "margin": (0.5 - t["margin"] / av * 5).clip(0, 1)})
        rev, roe = ((t["rev_yoy"] + 0.1) / 0.4).clip(0, 1), (t["pb"] / t["pe"] / 0.2).clip(0, 1)
        roe = roe.where(t["pe"].notna(), t["pb"].where(t["pb"].isna(), 0.0))         # the exchanges publish no P/E for a loss
        pe = t["pe"].where(t["pe"] > 0)
        cheap = (1 - pe.groupby(sec).rank(pct=True)).where(pe.notna(), t["pb"].where(t["pb"].isna(), 0.0))
        known = {"chips": parts.mean(axis=1), "quality": pd.concat([rev, roe], axis=1).mean(axis=1), "value": cheap, "rev_yoy": t["rev_yoy"], "roe": t["pb"] / t["pe"]}
    f["facts"] = known
    return f


def scores(f: dict, horizon: str, sector_known: bool = True) -> tuple[pd.DataFrame, pd.DataFrame]:
    """(long score 0-100, share of the spec's points that could be judged). The short score is 100 minus the long one."""
    c = f["close"]
    got, most = pd.DataFrame(0.0, c.index, c.columns), pd.DataFrame(0.0, c.index, c.columns)
    for k, w in WEIGHTS[horizon].items():
        if k in ("catalyst", "surprise", "moat"):
            continue
        x = f["sector"][horizon] if k == "sector" else f["facts"][k] if k in ("chips", "quality", "value") else f[k]
        if x is None:
            continue
        if isinstance(x, pd.Series):                # facts are only true today
            x = pd.DataFrame(np.where(np.arange(len(c))[:, None] == len(c) - 1, x.reindex(c.columns).to_numpy()[None, :], np.nan), c.index, c.columns)
        got, most = got + x.fillna(0) * w, most + x.notna() * float(w)
    return (got / most.where(most > 0) * 100), most / 100


def setups(f: dict) -> dict[str, pd.DataFrame]:
    c, h, l, o = f["close"], f["high"], f["low"], f["open"]
    ma20, ma60, atr, rv = f["ma20"], f["ma60"], f["atr"], f["rvol"]
    up, down, prev = (c > ma60) & (ma20 > ma60) & (ma60 > ma60.shift(10)), (c < ma60) & (ma20 < ma60) & (ma60 < ma60.shift(10)), c.shift(1)
    top40, low40 = h.rolling(40).max().shift(1), l.rolling(40).min().shift(1)
    tight = (h.rolling(20).max().shift(1) - l.rolling(20).min().shift(1)) <= 6 * atr
    quiet = f["rvol"].rolling(3).mean() < 0.85
    lo20, hi20 = f["lo20"].shift(3), f["hi20"].shift(1)
    out = {
        "L01": (c > top40) & (prev <= top40) & tight & (rv >= 1.5) & (f["loc"] >= 0.6),
        "L02": up & (l.rolling(3).min() <= ma20 * 1.01) & (c >= ma20 * 0.98) & quiet & (c > prev),
        "L03": (l.rolling(3).min() < lo20) & (c > lo20) & (c > o) & (f["loc"] >= 0.6) & (c > prev),
        "L04": up & (f["sec20"] >= 0.8) & (f["r20"] >= 0.9) & (c > hi20),
        "L10": up & (f["r60"] >= 0.8) & ((h.rolling(10).max() - l.rolling(10).min()) <= 3.5 * atr) & (c >= f["hi60"] * 0.95),
        "S01": (h.rolling(3).max() > top40.shift(2)) & (c < top40.shift(2)) & (rv.rolling(3).max() >= 2) & (f["loc"] <= 0.3),
        "S02": down & (h.rolling(3).max() >= ma20 * 0.99) & (c < ma20) & (c < prev),
        "S03": (c < low40) & (prev >= low40) & (rv >= 1.5) & (f["loc"] <= 0.4),
        "S09": down & (f["sec20"] <= 0.2) & (f["r20"] <= 0.1) & (c < f["lo20"].shift(1)),
        "S10": (c < ma60) & (prev >= ma60.shift(1)) & (ma20 < ma20.shift(5)) & (c.shift(20) > ma60.shift(20)),
    }
    rev, roe = f["facts"].get("rev_yoy"), f["facts"].get("roe")
    if rev is not None:
        out["L09"] = (c > ma20) & up & (f["r20"] >= 0.7) & (rev >= 0.3)
        out["L08"] = (c > f["ma120"]) & (f["ma120"] > f["ma120"].shift(20)) & (rev >= 0.1) & (roe >= 0.15)
    return out


# ---- prices ----

def levels(f: dict, code: str, at: int = -1) -> dict | None:
    keys = ("close", "atr", "ma20", "ma60", "ma120", "lo5", "lo10", "lo20", "lo60", "hi20", "hi60", "hi120", "hi250")
    lv = {k: float(f[k][code].iloc[at]) for k in keys}
    return lv if all(math.isfinite(lv[k]) for k in ("close", "atr", "lo20", "hi20")) else None


def levels_of(d: pd.DataFrame) -> dict | None:
    """The same levels for one stock, from its own daily bars."""
    d = d.dropna(subset=["close"])
    if len(d) < 25:
        return None
    c, h, l = d["close"], d["high"], d["low"]
    prev = c.shift(1)
    tr = pd.concat([h - l, (h - prev).abs(), (l - prev).abs()], axis=1).max(axis=1)
    lv = {"close": c.iloc[-1], "atr": tr.ewm(alpha=1 / 14, adjust=False).mean().iloc[-1]}
    lv |= {f"ma{n}": c.iloc[-n:].mean() if len(c) >= n else math.nan for n in (20, 60, 120)}
    lv |= {f"lo{n}": l.iloc[-n:].min() if len(c) >= n else math.nan for n in (5, 10, 20, 60)} | {f"hi{n}": h.iloc[-n:].max() for n in (20, 60, 120, 250)}
    return {k: float(x) for k, x in lv.items()}


def trade_cost(price: float, cost: dict, etf: bool = False) -> float:
    """Round trip per share: both fees, tax and slippage."""
    return price * (2 * cost["fee"] + (cost["tax_etf"] if etf else cost["tax"])) + 2 * cost["slip"] * tick(price, etf)


def plan(lv: dict, horizon: str, cfg: dict, cost: dict, etf: bool = False) -> dict | None:
    """Limit, stop and target per share. The limit is the highest price that still leaves the required net reward/risk."""
    c, a, h = lv["close"], lv["atr"], cfg[horizon]
    if not a > 0:
        return None
    under = [lv[k] for k in SUPPORT[horizon] if lv.get(k) and lv[k] < c]
    stop = c - min(max(c - max(under, default=c) + 0.25 * a, h["stop_atr"][0] * a), h["stop_atr"][1] * a)
    fees, rr = trade_cost(c, cost, etf), cfg["min_rr"]
    for goal in sorted([lv[k] for k in ("hi20", "hi60", "hi120", "hi250") if lv.get(k) and c + 0.5 * a < lv[k] < c + h["goal_atr"] * a] + [c + h["goal_atr"] * a]):
        entry = min((goal + rr * stop) / (1 + rr) - fees, c + 0.3 * a)
        if entry < c - h["reach_atr"] * a:           # too deep to be filled; aim for the next resistance
            continue
        limit, st, tg = floor_tick(entry, etf), floor_tick(stop, etf), floor_tick(goal, etf)
        win, loss = tg - limit - fees, limit - st + fees
        if st > 0 and limit > st and win > 0:
            return {"limit": limit, "stop": st, "target": tg, "win": round(win, 4), "loss": round(loss, 4), "rr": round(win / loss, 2), "gap": round(limit / c - 1, 4)}
    return None


def fixed(limit: float, stop: float, cost: dict, rr: float = 2.0, etf: bool = False) -> dict | None:
    """Same card for an account whose own rules set limit and stop; the target is where the net gain is `rr` times the net loss."""
    if not limit > stop > 0:
        return None
    fees = trade_cost(limit, cost, etf)
    tg = ceil_tick(limit + rr * (limit - stop + fees) + fees, etf)
    win, loss = tg - limit - fees, limit - stop + fees
    return {"limit": limit, "stop": stop, "target": tg, "win": round(win, 4), "loss": round(loss, 4), "rr": round(win / loss, 2)}


def size(x: dict, horizon: str, equity: float, cash: float, room: float, cfg: dict) -> int:
    """Shares so that being stopped out costs the horizon's risk budget, capped by one-stock weight, cash and total exposure."""
    n = math.floor(min(equity * cfg[horizon]["risk"] / x["loss"], min(equity * cfg["max_weight"], cash * 0.99, room) / x["limit"]))
    return n if n * x["limit"] >= 3000 else 0


# ---- evening screen and position review ----

def screen(f: dict, cfg: dict, cost: dict, at: int = -1, s: dict | None = None, sc: dict | None = None) -> tuple[list[dict], list[dict]]:
    """(long candidates with a plan, short observations), best first. A stock appears once."""
    s = s or setups(f)
    sc = sc or {h: scores(f, h) for h in HORIZON}
    ok = (f["turnover"].iloc[at] >= cfg["min_turnover"]) & (f["close"].iloc[at] >= cfg["min_price"])
    rows, shorts = {}, {}
    key = lambda h, mark: (cfg["order"].index(h), -mark)       # short trades lost money in the backtest, so they come last
    now = {k: x.iloc[at] for k, x in s.items()}
    val = {h: (a.iloc[at], b.iloc[at]) for h, (a, b) in sc.items()}
    for k, hit in now.items():
        for c in hit.index[(hit & ok).to_numpy(bool)]:
            for h in USES.get(k, ("medium",)):
                mark, part = float(val[h][0][c]), float(val[h][1][c])
                if not part >= cfg["min_known"] or not math.isfinite(mark):
                    continue
                if k[0] == "S":
                    if 100 - mark >= cfg["min_score"] and 100 - mark > shorts.get(c, {"score": 0})["score"]:
                        shorts[c] = {"code": c, "id": k, "why": NAMES[k], "horizon": h, "score": round(100 - mark, 1), "known": round(part, 2)}
                elif mark >= cfg["min_score"] and (c not in rows or key(h, mark) < key(rows[c]["horizon"], rows[c]["score"])):
                    lv = levels(f, c, at)
                    if lv and (x := plan(lv, h, cfg, cost)):
                        rows[c] = {"code": c, "id": k, "why": NAMES[k], "horizon": h, "score": round(mark, 1), "known": round(part, 2), "close": round(lv["close"], 2), "atr": round(lv["atr"], 3)} | x
    return (sorted(rows.values(), key=lambda r: key(r["horizon"], r["score"]))[:cfg["watch_size"]],
            sorted(shorts.values(), key=lambda r: -r["score"])[:cfg["watch_size"]])


def review(p: dict, r: dict, cfg: dict) -> str | None:
    """After each close: raise the trailing stop, and say why the position must be sold at the next open, if it must."""
    h = cfg[p["horizon"]]
    p["high"] = max(p.get("high", p["entry"]), r["close"])
    p["hit"] = p.get("hit") or p["high"] >= p["target"]
    if p["high"] - p["entry"] >= p["entry"] - p["initial_stop"]:         # one unit of risk ahead: start following
        p["stop"] = max(p["stop"], floor_tick(p["high"] - h["trail_atr"] * (0.6 if p["hit"] else 1) * r["atr"]))
    if p["held"] >= h["max_days"]:
        return f"{HORIZON[p['horizon']]}持有期滿"
    if p["horizon"] == "medium" and r["close"] < r["ma60"]:
        return "跌破季線"
    if p["horizon"] == "long" and r["close"] < r["ma120"]:
        return "跌破半年線"
    if p["horizon"] == "long" and (r.get("rev_yoy") or 0) < -0.1:
        return "營收轉為衰退，論點失效"
    return None
