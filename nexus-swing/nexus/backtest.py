"""Event-driven daily backtest, walk-forward selection and 5-minute day-trade test."""
from __future__ import annotations

import itertools
from collections import defaultdict

import numpy as np
import pandas as pd

from . import multi as M, apex as A, strategy as S, universe as U
from .market import ceil_tick, fee, floor_tick, tax, tick


def metrics(equity: pd.Series, pnls: list[float]) -> dict:
    if len(equity) < 2:
        return {}
    ret = equity.pct_change().dropna()
    win, loss = [p for p in pnls if p > 0], [p for p in pnls if p <= 0]
    years = len(equity) / 245
    return {
        "total_return": round(float(equity.iloc[-1] / equity.iloc[0] - 1), 4),
        "cagr": round(float((equity.iloc[-1] / equity.iloc[0]) ** (1 / years) - 1), 4),
        "sharpe": round(float(ret.mean() / ret.std() * np.sqrt(245)), 2) if ret.std() > 0 else 0.0,
        "max_drawdown": round(float((1 - equity / equity.cummax()).max()), 4),
        "trades": len(pnls), "win_rate": round(len(win) / len(pnls), 4) if pnls else 0.0,
        "profit_factor": round(sum(win) / -sum(loss), 2) if loss and sum(loss) < 0 else None,
        "avg_pnl": round(float(np.mean(pnls)), 1) if pnls else 0.0,
    }


class Prepared:
    """Factor matrices computed once and reused for every parameter set."""

    def __init__(self, p: S.Panel, cfg: dict) -> None:
        st = cfg["strategy"]
        f = S.factors(p, st["weights"])
        self.dates, self.codes = p.close.index, list(p.close.columns)
        a = lambda d: d.reindex(columns=self.codes).to_numpy(float)
        self.o, self.h, self.l, self.c = a(p.open), a(p.high), a(p.low), a(p.close)
        self.last = a(p.close.ffill())
        self.atr, self.score, self.ma60 = a(f["atr"]), a(f["score"]), a(f["ma60"])
        self.setup = S.setups(p, f, st).to_numpy(bool)
        self.regime = S.regime(p.index).to_numpy()
        self.rebalance = [False] + [S.rebalance_day(b, a) for a, b in zip(self.dates, self.dates[1:])]


def simulate(d: Prepared, cfg: dict, params: dict, start: int, end: int, cash0: float | None = None, carry: dict | None = None):
    """Trade rows start..end-1. Decisions use close t-1, fills at open t with one tick of slippage."""
    r = cfg["risk"]
    cash = float(cash0 or cfg["account"]["initial_cash"])
    pos: dict[int, dict] = {}
    equity, trades, eq = [], [], cash
    fuse = carry if carry is not None else {}
    fuse.setdefault("peak", cash)
    fuse.setdefault("halt", 0)

    def sell(j, px, t, why):
        nonlocal cash
        x = pos.pop(j)
        px = floor_tick(px - tick(px))
        amt = px * x["shares"]
        net = amt - fee(amt, cfg) - tax(amt, cfg)
        cash += net
        trades.append({"code": d.codes[j], "in": str(d.dates[x["t"]].date()), "out": str(d.dates[t].date()), "entry": round(x["entry"], 2),
                       "exit": px, "shares": x["shares"], "pnl": round(net - x["cost"]), "why": why})

    for t in range(start, end):
        reg = d.regime[t - 1]
        for j in list(pos):
            x = pos[j]
            if np.isnan(d.o[t, j]) or (d.h[t, j] == d.l[t, j] and d.c[t, j] < d.last[t - 1, j] * 0.91):
                continue        # halted or locked limit-down: cannot sell
            why = x["exit"] or S.exit_reason(d.last[t - 1, j], d.ma60[t - 1, j], d.score[t - 1, j], reg, d.rebalance[t], params)
            if why:
                sell(j, d.o[t, j], t, why)
            elif d.l[t, j] <= x["stop"]:
                sell(j, min(d.o[t, j], x["stop"]), t, "停損")
        slots = round(r["positions"] * r["exposure"][reg]) if not fuse["halt"] else 0
        if d.rebalance[t] and slots > len(pos):
            for j in sorted(np.where(d.setup[t - 1] & ~np.isnan(d.score[t - 1]))[0], key=lambda j: -d.score[t - 1, j])[:r["positions"] * 2]:
                if len(pos) >= slots:
                    break
                o, prev, atr, cl = d.o[t, j], d.c[t - 1, j], d.atr[t - 1, j], U.CLUSTER_OF[d.codes[j]]
                if j in pos or np.isnan(o) or sum(U.CLUSTER_OF[d.codes[k]] == cl for k in pos) >= r["max_per_cluster"]:
                    continue
                px = ceil_tick(o + tick(o))
                if px > prev + r["gap_atr_multiple"] * atr or o >= prev * 1.095:
                    continue
                n = S.size(eq, cash, px, cfg)
                if not n:
                    continue
                cost = n * px + fee(n * px, cfg)
                cash -= cost
                stop = S.initial_stop(px, atr, params)
                pos[j] = {"entry": px, "shares": n, "cost": cost, "stop": stop, "t": t,
                          "exit": "停損（零股次日）" if d.l[t, j] <= stop else None}      # odd lots cannot be sold same day
        eq = cash + sum(x["shares"] * d.last[t, j] for j, x in pos.items())
        S.update_fuse(fuse, eq, r)
        equity.append(eq)
    for j in list(pos):         # realise everything so segments are self-contained
        sell(j, d.last[end - 1, j], end - 1, "區段結束")
    if equity:
        equity[-1] = cash
    return pd.Series(equity, index=d.dates[start:end]), trades


def grid(cfg: dict) -> list[dict]:
    g = cfg["strategy"]["grid"]
    return [dict(zip(g, v)) for v in itertools.product(*g.values())]


def select(d: Prepared, cfg: dict, start: int, end: int) -> tuple[dict, float]:
    def key(p):
        e, t = simulate(d, cfg, p, start, end)
        m = metrics(e, [x["pnl"] for x in t])
        return float(m["sharpe"]) if m and m["trades"] >= 10 else -9
    scored = [(key(p), i, p) for i, p in enumerate(grid(cfg))]
    best = max(scored, key=lambda x: (x[0], -x[1]))
    return best[2], best[0]


def walk_forward(p: S.Panel, cfg: dict, bench: pd.Series | None, train: int = 490, test: int = 122) -> dict:
    """Pick parameters on `train` days, trade the following unseen `test` days, roll forward."""
    d = Prepared(p, cfg)
    n, warm = len(d.dates), 65
    fuse: dict = {}             # drawdown fuse carries across segments, exactly as it does live
    curves, trades, segs, cash = [], [], [], float(cfg["account"]["initial_cash"])
    t = warm + train
    while t < n - 20:
        end = min(t + test, n)
        params, tr = select(d, cfg, t - train, t)
        e, tl = simulate(d, cfg, params, t, end, cash, fuse)
        m = metrics(e, [x["pnl"] for x in tl])
        segs.append({"from": str(d.dates[t].date()), "to": str(d.dates[end - 1].date()), "params": params,
                     "train_sharpe": tr, "ret": round(float(e.iloc[-1] / cash - 1), 4), "trades": m["trades"]})
        cash = float(e.iloc[-1])
        curves.append(e)
        trades += tl
        t = end
    if not curves:
        raise ValueError("歷史資料不足以進行 walk-forward")
    oos = pd.concat(curves)
    ew = (p.close.pct_change(fill_method=None).mean(axis=1).reindex(oos.index).fillna(0) + 1).cumprod()
    idx = p.index.reindex(oos.index)
    b = bench.reindex(oos.index).ffill() if bench is not None else idx
    latest, ls = select(d, cfg, max(warm, n - train), n)
    by_why = defaultdict(lambda: [0, 0])
    for x in trades:
        by_why[x["why"]][0] += 1
        by_why[x["why"]][1] += x["pnl"]
    norm = lambda s: [round(float(v), 4) for v in (s / s.iloc[0])]
    step = max(1, len(oos) // 250)
    return {
        "period": [str(oos.index[0].date()), str(oos.index[-1].date())], "oos": metrics(oos, [x["pnl"] for x in trades]),
        "benchmark_0050": metrics(b, []), "equal_weight_universe": metrics(ew, []),
        "segments": segs, "params": latest, "params_train_sharpe": ls, "exits": {k: v for k, v in by_why.items()},
        "curve": {"dates": [str(x.date()) for x in oos.index[::step]], "strategy": norm(oos)[::step],
                  "benchmark": norm(b)[::step], "universe": norm(ew)[::step]},
        "trades": trades[-60:], "universe_size": len(d.codes),
    }


def apex_trade(s: dict, x: dict, k: int, d: dict, cost: dict) -> dict | None:
    """One APEX setup confirmed at bar k: in at the next open, out by the live rules. The stop is checked first in a bar."""
    sd, n = s["side"], len(x["t"])
    if k + 1 >= n:
        return None
    o = x["o"][k + 1]
    e = ceil_tick(o + cost["slip"] * tick(o)) if sd > 0 else floor_tick(o - cost["slip"] * tick(o))
    if sd * (e - s["entry"]) > s["entry"] * 0.005 or sd * (e - s["stop"]) <= 0:
        return None
    p, px, why, due = {"side": sd, "entry": e, "stop": s["stop"], "target": s["target"], "risk": s["risk"], "trail": s["trend"] >= d["trail_trend"]}, None, "收盤", None
    for j in range(k + 1, n):
        op = x["o"][j]
        bad, good = (x["l"][j], x["h"][j]) if sd > 0 else (x["h"][j], x["l"][j])
        if due:
            px, why = op, due
        elif sd * (bad - p["stop"]) <= 0:
            px, why = min(op, p["stop"]) if sd > 0 else max(op, p["stop"]), "移動停利" if sd * (p["stop"] - e) > 0 else "停損"
        elif not p["trail"] and j > k + 1 and sd * (good - p["target"]) > 0:
            px, why = p["target"], "停利"
        elif x["t"][j] >= d["flat_time"]:
            px, why = op, "收盤前平倉"
        if px is not None:
            break
        due = A.on_bar(p, x, j, k + 1, d)
    px = x["c"][-1] if px is None else px
    out = floor_tick(px - cost["slip"] * tick(px)) if sd > 0 else ceil_tick(px + cost["slip"] * tick(px))
    buy, sell = (e, out) if sd > 0 else (out, e)
    return {"net": (sell - buy - cost["fee"] * (buy + sell) - cost["tax"] * sell) / e, "entry": e, "exit": out, "why": why}


def apex_test(intraday: dict[str, list[dict]], daily: dict[str, pd.DataFrame], cfg: dict) -> dict:
    """The APEX day-trade rules on Yahoo 5m bars (about 60 days exist), first qualifying setup per stock and day."""
    d, f = cfg["daytrade"], cfg["fees"]
    cost = {"fee": f["rate"] * f["discount"], "tax": f["tax_daytrade"], "slip": d["slippage_ticks"]}
    by: dict[str, dict] = defaultdict(dict)
    for c, bars in intraday.items():
        g = defaultdict(list)
        for b in bars:
            g[b["d"]].append(b)
        for day, bs in g.items():
            if len(bs) < 30 or bs[0]["t"] != "09:00" or c not in daily:
                continue
            ts = pd.Timestamp(day)
            if not bs[0]["v"] and ts in daily[c].index and (tot := daily[c].at[ts, "volume"]) == tot:       # Yahoo leaves the first bar's volume out
                bs[0] = bs[0] | {"v": max(0, int(tot) - sum(b["v"] for b in bs))}
            by[day][c] = A.series(bs)
    log, days = [], sorted(x for x in by if U.BENCHMARK in by[x])
    for day in days:
        X, ts = by[day], pd.Timestamp(day)
        past = {c: h for c in X if len(h := daily[c][daily[c].index < ts].iloc[-61:])}
        if U.BENCHMARK not in past:
            continue
        lists = A.prescreen({c: h for c, h in past.items() if c != U.BENCHMARK}, U.CLUSTER_OF, d, 1000)
        prev, ix = {c: float(h["raw_close"].iloc[-1]) for c, h in past.items()}, X[U.BENCHMARK]
        core = [c for c in past if c in U.CLUSTER_OF]
        n = max(len(X[c]["t"]) for c in core) if core else 0
        ret = {c: np.append(v := X[c]["c"], np.full(n - len(v), v[-1])) / prev[c] - 1 for c in core}
        breadth = np.mean([r > 0 for r in ret.values()], axis=0) if ret else []
        for c, lv in lists.items():
            x, m = X[c], [ret[q] for q in core if q != c and U.CLUSTER_OF[q] == U.CLUSTER_OF.get(c)]
            for k in range(3, len(x["t"]) - 1):
                if not d["first_entry"] <= x["t"][k + 1] < d["last_entry"] or k >= len(ix["c"]):
                    continue
                ctx = {"regime": A.market(ix, k, breadth[k]), "index_ret": ix["c"][k] / prev[U.BENCHMARK] - 1,
                       "sector_ret": float(np.mean([r[k] for r in m])) if len(m) >= 3 else None, "sector_up": float(np.mean([r[k] > 0 for r in m])) if len(m) >= 3 else None}
                s = next((s for s in A.evaluate(x, k, lv, d, cost, ctx) if A.passes(s, d)), None)
                if s and (r := apex_trade(s, x, k, d, cost)):
                    log.append({"code": c, "day": day, "id": s["id"], "entry": r["entry"], "exit": r["exit"], "ret": round(r["net"], 4), "why": r["why"]})
                    break
    rets = [t["ret"] for t in log]
    n, win, loss = len(rets), [r for r in rets if r > 0], [r for r in rets if r <= 0]
    return {"days": len(days), "trades": n, "win_rate": round(len(win) / n, 4) if n else 0, "avg_ret": round(float(np.mean(rets)), 5) if n else 0,
            "t_stat": round(float(np.mean(rets) / (np.std(rets, ddof=1) / np.sqrt(n))), 2) if n > 2 and np.std(rets) else 0,
            "profit_factor": round(sum(win) / -sum(loss), 2) if sum(loss) else None, "log": log[-40:]}


def multi_test(p: S.Panel, sector: dict[str, str], cfg: dict, start: int = 260) -> dict:
    """The APEX swing account on daily bars, price and sector data only: today's fundamentals must not leak into the past."""
    m, fc, reg = cfg["multi"], cfg["fees"], S.regime(p.index)
    cost = {"fee": fc["rate"] * fc["discount"], "tax": fc["tax_swing"], "tax_etf": fc["tax_etf"], "slip": cfg["daytrade"]["slippage_ticks"]}
    f = M.features(p, sector, None, reg)
    sig, sc = M.setups(f), {h: M.scores(f, h) for h in M.HORIZON}
    O, H, L, C = (f[k] for k in ("open", "high", "low", "close"))
    cash, pos, log, curve, used = float(cfg["account"]["multi_cash"]), {}, [], [], []
    def out(c, px, why, day):
        nonlocal cash
        x = pos.pop(c)
        px -= tick(px) * cost["slip"]
        net = x["shares"] * px * (1 - cost["fee"] - cost["tax"])
        cash += net
        log.append({"code": c, "id": x["id"], "horizon": x["horizon"], "in": x["in"], "out": day, "pnl": net - x["cost"], "ret": net / x["cost"] - 1, "r": (net - x["cost"]) / x["risk"], "held": x["held"], "why": why})
    for i in range(start, len(C)):
        day = str(C.index[i].date())
        for c in list(pos):                                     # sells first, as the live account does
            x, o, h, l = pos[c], O[c].iloc[i], H[c].iloc[i], L[c].iloc[i]
            if not l > 0:
                continue
            if x["exit"]:
                out(c, o, x["exit"], day)
            elif l <= x["stop"]:
                out(c, min(o, x["stop"]), "停損", day)
            elif x["horizon"] == "short" and h >= x["target"]:
                out(c, max(o, x["target"]), "達到目標價", day)
        eq = cash + sum(x["shares"] * C[c].iloc[:i].ffill().iloc[-1] for c, x in pos.items())
        cap = m["exposure"][reg.iloc[i - 1]]
        for r in M.screen(f, m, cost, i - 1, sig, sc)[0]:
            c = r["code"]
            o, l = O[c].iloc[i], L[c].iloc[i]
            if len(pos) >= m["positions"] or c in pos or not l > 0 or l > r["limit"] or o <= r["stop"] or any(g["code"] == c and g["out"] == day for g in log[-9:]):
                continue
            if sum(sector.get(y) == sector.get(c) for y in pos) >= m["max_per_cluster"]:
                continue
            held = sum(x["shares"] * x["last"] for x in pos.values())
            risk = sum(max(0, x["last"] - x["stop"]) * x["shares"] for x in pos.values())
            n = M.size(r, r["horizon"], eq, cash, eq * cap - held, m)
            if not n or risk + n * r["loss"] > eq * m["max_open_risk"]:
                continue
            e = min(o, r["limit"])
            px = e + tick(e) * cost["slip"]
            cash -= n * px * (1 + cost["fee"])
            pos[c] = r | {"shares": n, "entry": px, "initial_stop": r["stop"], "cost": n * px * (1 + cost["fee"]), "risk": n * r["loss"], "held": 0, "in": day, "exit": None, "last": px}
            if l <= r["stop"]:
                pos[c]["exit"] = "停損（零股不得當沖，次日出場）"
        for c, x in pos.items():
            if C[c].iloc[i] > 0:
                x["held"] += 1
                x["last"] = float(C[c].iloc[i])
                x["exit"] = x["exit"] or M.review(x, {k: float(f[k][c].iloc[i]) for k in ("close", "atr", "ma60", "ma120")}, m)
        curve.append(cash + sum(x["shares"] * x["last"] for x in pos.values()))
        used.append(1 - cash / curve[-1])
    eq = pd.Series(curve, C.index[start:])
    t = pd.DataFrame(log)
    by = lambda k: {a: {"n": len(g), "avg_r": round(g["r"].mean(), 3), "avg_ret": round(g["ret"].mean(), 4), "win": round((g["r"] > 0).mean(), 3)} for a, g in t.groupby(k)} if len(t) else {}
    return metrics(eq, [x["pnl"] for x in log]) | {"avg_r": round(t["r"].mean(), 3) if len(t) else 0, "exposure": round(float(np.mean(used)), 3), "by_setup": by("id"), "by_horizon": by("horizon"), "equity": eq, "log": log}
