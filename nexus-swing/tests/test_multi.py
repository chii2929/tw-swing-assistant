import numpy as np
import pandas as pd
import pytest

from nexus import backtest as B, broker as BK, feeds, multi as M, strategy as S, universe as U
from test_engine import eng  # noqa: F401
from test_scan import scan  # noqa: F401
from conftest import make_hist

COST = {"fee": 0.0004, "tax": 0.003, "tax_etf": 0.001, "slip": 1}
LV = {"close": 50.0, "atr": 1.5, "ma20": 48.5, "ma60": 46.0, "ma120": 43.0, "lo5": 48.8, "lo10": 48.0, "lo20": 47.0, "lo60": 42.0, "hi20": 50.5, "hi60": 53.0, "hi120": 58.0, "hi250": 60.0}


@pytest.mark.parametrize("h", list(M.HORIZON))
def test_plan_leaves_the_required_reward(cfg, h):
    m = cfg["multi"]
    r = M.plan(LV, h, m, COST)
    assert r["stop"] < r["limit"] <= 50 + 0.3 * 1.5 + 0.1 and r["target"] > r["limit"] and r["rr"] >= 1.85
    lo, hi = m[h]["stop_atr"]
    assert lo * 1.5 - 0.1 <= 50 - r["stop"] <= hi * 1.5 + 0.1
    assert r["win"] < r["target"] - r["limit"] and r["loss"] > r["limit"] - r["stop"]          # costs are inside
    n = M.size(r, h, 100_000, 100_000, 100_000, m)
    assert 0 < n * r["loss"] <= 100_000 * m[h]["risk"] and n * r["limit"] <= 20_000
    assert M.size(r, h, 100_000, 100_000, 1_000, m) == 0                                       # no exposure left
    assert M.plan(LV | {"atr": 0.0}, h, m, COST) is None


def test_fixed_card_target_is_twice_the_loss():
    r = M.fixed(50, 46, COST)
    assert 2 <= r["rr"] < 2.1 and M.fixed(46, 50, COST) is None


def panel(n=300):
    h = make_hist(n)
    return S.make_panel(h), {c: U.CLUSTER_OF[c] for c in U.CODES}


def test_nothing_uses_the_future(cfg):
    p, sec = panel()
    reg = S.regime(p.index)
    full, cut = M.features(p, sec, None, reg), M.features(p.upto(280), sec, None, reg.iloc[:280])
    for h in M.HORIZON:
        pd.testing.assert_series_equal(M.scores(full, h)[0].iloc[279], M.scores(cut, h)[0].iloc[279])
    a, b = M.setups(full), M.setups(cut)
    assert all(a[k].iloc[279].equals(b[k].iloc[279]) for k in a)


def test_unknown_facts_are_not_scored_and_block_long_term(cfg):
    p, sec = panel()
    f = M.features(p, sec, None, S.regime(p.index))
    assert (M.scores(f, "long")[1].iloc[-1] < cfg["multi"]["min_known"]).all() and "L08" not in M.setups(f)
    good = {c: {"pe": 10, "pb": 2.0, "rev_yoy": 0.4, "net": 100, "whale": 0.002, "margin": 0} for c in U.CODES}
    bad = {c: x | ({"pe": None, "rev_yoy": -0.3} if c == U.CODES[0] else {}) for c, x in good.items()}
    g, b = (M.scores(M.features(p, sec, x, S.regime(p.index)), "long") for x in (good, bad))
    assert (g[1].iloc[-1] >= 0.6).all() and b[0][U.CODES[0]].iloc[-1] < g[0][U.CODES[0]].iloc[-1] - 20
    assert (g[1].iloc[-2] < 0.6).all()                                                         # today's facts never reach yesterday


def test_breakout_needs_volume():
    n = 120
    idx = pd.bdate_range(end="2026-12-23", periods=n)
    c = np.full(n, 50.0) + np.sin(np.arange(n)) * 0.5
    c[-1] = 53
    d = pd.DataFrame({"open": c - 0.2, "high": c + 0.3, "low": c - 0.5, "close": c, "volume": np.full(n, 1e6)}, idx)
    def hit(vol):
        d.loc[idx[-1], "volume"] = vol
        p = S.Panel(*(d[[k]].rename(columns={k: "9001"}) for k in ("open", "high", "low", "close", "volume")), index=d["close"], anchors=pd.DataFrame(index=idx))
        return bool(M.setups(M.features(p, {}))["L01"]["9001"].iloc[-1])
    assert hit(3e6) and not hit(1.1e6)


def test_review_trails_and_times_out(cfg):
    m = cfg["multi"]
    p = {"horizon": "short", "entry": 50.0, "initial_stop": 48.0, "stop": 48.0, "target": 60.0, "held": 1}
    r = {"close": 51.0, "atr": 1.0, "ma60": 45.0, "ma120": 40.0}
    assert M.review(p, r, m) is None and p["stop"] == 48
    M.review(p, r | {"close": 54.0}, m); assert p["stop"] == 52
    M.review(p, r | {"close": 53.0}, m); assert p["stop"] == 52                                # never lowered
    assert "期滿" in M.review(p | {"held": 10}, r, m)
    q = p | {"horizon": "medium"}
    assert M.review(q, r | {"close": 44.0}, m) == "跌破季線"
    assert "衰退" in M.review(p | {"horizon": "long"}, r | {"rev_yoy": -0.2}, m)


def test_backtest_runs_and_accounts_add_up(cfg):
    p, sec = panel(420)
    cfg["multi"] |= {"min_known": 0.3, "min_score": 40}
    r = B.multi_test(p, sec, cfg)
    assert r["trades"] > 5 and abs(sum(x["pnl"] for x in r["log"]) - (r["equity"].iloc[-1] - 100_000)) < 40_000
    assert (r["equity"] > 0).all() and r["exposure"] <= 1


# ---- engine ----

def pick(e, code, **kw):
    px = e.q[code]["price"] if code in e.q else e.quotes.px.get(code, 50)
    return {"code": code, "id": "L01", "why": "放量突破整理區", "horizon": "short", "score": 80.0, "known": 0.8, "close": px, "atr": px * 0.03, "limit": px, "stop": round(px * 0.95, 1),
            "target": round(px * 1.12, 1), "win": px * 0.115, "loss": px * 0.055, "rr": 2.1, "gap": 0.0, "name": U.NAMES[code], "cluster": U.CLUSTER_OF[code], "veto": None} | kw


@pytest.fixture
def multi(eng):  # noqa: F811
    e = eng
    e.poll()
    c = next(x for x in U.CODES if 15 < e.q[x]["price"] < 100)
    e.q[c]["prev"] = e.q[c]["price"]
    e.state["multi"] = {"asof": e.state["plan"]["asof"], "picks": [pick(e, c)], "shorts": [], "held": {}}
    e.state["plan"]["picks"] = []
    return e, c


def test_multi_account_buys_at_its_limit_and_stays_on_paper(multi, monkeypatch):
    e, c = multi
    class Live:
        live, label = True, "真"
        def execute(self, *a, **k): raise AssertionError("experiment reached the real broker")
        def reconcile(self, book): return {}
    e.broker = Live()
    with e.using("multi"):
        assert isinstance(e.desk, BK.PaperBroker) and e.key == "paper_ms"
        e.open_day()
        monkeypatch.setattr(e, "fresh", lambda code, kind: e.q[code] | {"prev": e.state["multi"]["picks"][0]["close"]})
        e.state["multi"]["picks"][0]["limit"] = e.q[c]["price"] * 0.98
        e.multi_entries(); assert not e.book["positions"]                                      # above the limit: wait
        e.state["multi"]["picks"][0]["limit"] = e.q[c]["price"] * 1.01
        e.multi_entries()
        p = e.book["positions"][c]
        assert p["horizon"] == "short" and p["kind"] == "multi" and p["shares"] * (p["entry"] - p["stop"]) < 700
        assert not e.state["books"]["paper"]["positions"]
    d = e.dashboard()
    assert d["multi"]["positions"][0]["code"] == c and d["multi"]["account"]["equity"] and not any(x["kind"] == "multi" for x in d["positions"])


@pytest.mark.parametrize("change", [{"veto": "處置股票"}, {"close": 1.0}, {"stop": 1e4}])
def test_multi_skips_what_no_longer_fits(multi, change):
    e, c = multi
    e.state["multi"]["picks"][0] |= {"limit": 1e5} | change
    with e.using("multi"):
        e.open_day(); e.multi_entries()
        assert not e.book["positions"]


def test_multi_exits(multi):
    e, c = multi
    with e.using("multi"):
        px = e.q[c]["price"]
        def hold(**kw):
            e.book["positions"][c] = {"code": c, "name": "x", "kind": "multi", "horizon": "short", "shares": 100, "entry": px, "cost": px * 100, "stop": px * 0.9, "initial_stop": px * 0.9, "held": 2, "exit": None,
                                      "atr": 1.0, "target": px * 1.2, "opened": "2026-12-21", "opened_at": "09:05:00", "why": ""} | kw
        why = lambda: (e.manage_exits("10:00"), e.book["trades"][0]["why"] if c not in e.book["positions"] else None)[1]
        hold(); assert why() is None
        hold(target=px * 0.99); assert why() == "達到目標價"
        hold(target=px * 0.99, horizon="medium"); assert why() is None
        hold(stop=px * 1.01); assert why() == "移動停利"
        hold(held=10); e.state["multi"]["held"] = {c: {"close": px, "atr": 1.0, "ma60": 1, "ma120": 1}}
        e.open_day(); assert "期滿" in e.book["positions"][c]["exit"]


def test_whole_market_scan_makes_the_list(scan):  # noqa: F811
    e = scan
    s = e.state["multi"]
    assert s["asof"] == e.state["plan"]["asof"] and {"picks", "shorts", "held"} <= set(s) and "長短線" in e.multi_text()
    x = e.dashboard()
    assert all(r["plan"]["target"] > r["plan"]["limit"] > r["plan"]["stop"] for r in x["scan"]["picks"] if r["plan"]) and any(r["plan"] for r in x["scan"]["picks"])


def test_watchlist_gets_prices_and_custom_shares(eng, monkeypatch):  # noqa: F811
    e, h = eng, make_hist()
    c = U.CODES[0]
    monkeypatch.setattr(feeds, "history", lambda codes, rng, deadline=None: {x: h[x] for x in codes if x in h})
    e.info["day_ok"] = {c: False}
    e.bot.queue = [f"/watch {c}", "/plan", f"/plan {c} 500", "/plan 2330 abc", f"/plan {U.CODES[1]}"]
    e.commands()
    allp, one, bad, other = e.bot.sent[-4:]
    assert all(w in allp for w in ("當沖做多", "短線", "中線", "長線", "停損", "目標")) and "放空" not in allp      # this one may not be sold first
    assert "500 股" in one and "用法" in bad and "當沖" not in other and "中線" in other
    r = e.dashboard()["watchlist"][0]
    assert {x["kind"] for x in r["plans"]} == {"day", "short", "medium", "long"} and all(x["loss"] < x["limit"] and "shares" in x for x in r["plans"]) and "lv" not in r


def test_stale_prices_are_announced(eng, hist):  # noqa: F811
    e = eng
    e.apply_history(hist)
    assert not any("還沒有" in t for t in e.bot.sent)
    e.apply_history({c: d.iloc[:-1] for c, d in hist.items()})
    assert any("還沒有 2026-12-23 的收盤價" in t for t in e.bot.sent)
