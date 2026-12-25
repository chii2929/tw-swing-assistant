"""Event-driven daily backtest, walk-forward selection and 5-minute day-trade test."""
from __future__ import annotations

import itertools
from collections import defaultdict

import numpy as np
import pandas as pd

from . import strategy as S, universe as U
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


def day_trade_test(intraday: dict[str, list[dict]], daily: dict[str, pd.DataFrame], cfg: dict, codes=None) -> dict:
    """ORB on Yahoo 5m bars (about 60 days exist). One lot per signal, fills one tick worse, stop checked first."""
    dt, pnls, rets, days, log = cfg["daytrade"], [], [], set(), []
    for code, bars in intraday.items():
        if codes and code not in codes or code not in daily:
            continue
        by_day = defaultdict(list)
        for b in bars:
            by_day[b["d"]].append(b)
        dd = daily[code]
        for day, bs in sorted(by_day.items()):
            ts = pd.Timestamp(day)
            hist = dd[dd.index < ts]
            if len(hist) < 20 or len(bs) < 30:
                continue
            days.add(day)
            prev, av = hist["raw_close"].iloc[-1], hist["volume"].iloc[-20:].mean()
            for i in range(3, len(bs) - 1):
                sig = S.orb_signal(bs[:i + 1], prev, av, dt)
                if not sig:
                    continue
                e = ceil_tick(bs[i + 1]["o"] + tick(bs[i + 1]["o"]))
                stop, tgt = sig["stop"], sig["target"]
                if e > sig["entry"] * 1.005 or e <= stop:
                    break
                px = None
                for b in bs[i + 1:]:
                    if b["l"] <= stop:
                        px, why = min(b["o"], stop), "停損"
                    elif b["h"] > tgt:
                        px, why = max(tgt, b["o"]) if b is not bs[i + 1] else tgt, "停利"
                    elif b["t"] >= dt["flat_time"]:
                        px, why = b["o"], "收盤前平倉"
                    if px:
                        break
                px = floor_tick((px or bs[-1]["c"]) - tick(e))
                buy, sellv = e * 1000, px * 1000
                pnl = sellv - buy - fee(buy, cfg) - fee(sellv, cfg) - tax(sellv, cfg, "daytrade")
                pnls.append(pnl)
                rets.append(pnl / buy)
                log.append({"code": code, "day": day, "entry": e, "exit": px, "ret": round(pnl / buy, 4), "why": why})
                break
    win, loss = [x for x in rets if x > 0], [x for x in rets if x <= 0]
    n = len(rets)
    return {"days": len(days), "trades": n, "win_rate": round(len(win) / n, 4) if n else 0,
            "avg_ret": round(float(np.mean(rets)), 5) if n else 0,
            "t_stat": round(float(np.mean(rets) / (np.std(rets, ddof=1) / np.sqrt(n))), 2) if n > 2 else 0,
            "profit_factor": round(sum(win) / -sum(loss), 2) if loss else None, "log": log[-40:]}
