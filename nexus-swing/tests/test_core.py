import types

import numpy as np
import pandas as pd
import pytest

from nexus import backtest as B, broker as BK, feeds, market as M, news, strategy as S, universe as U
from conftest import make_hist

ORB = dict(opening_range_min=15, last_entry="11:30", max_gap=.04, volume_pace=1.5, pullback_touch=.002, max_above_vwap=.007, max_stop_pct=.02, reward_r=2.0)


def test_ticks_and_costs(cfg):
    assert [M.tick(p) for p in (9.99, 10, 50, 100, 500, 1000)] == [0.01, 0.05, 0.1, 0.5, 1.0, 5.0]
    assert M.floor_tick(100.4) == 100.0 and M.ceil_tick(100.1) == 100.5 and M.floor_tick(52.3) == 52.3
    # 100,000 * 0.1425% * 0.28 = 39.9 -> 39
    assert M.fee(100_000, cfg) == 39
    assert M.tax(100_000, cfg) == 300 and M.tax(100_000, cfg, "daytrade") == 150 and M.tax(100_000, cfg, etf=True) == 100


def test_universe_consistent():
    assert len(U.CODES) == len(set(U.CODES)) == sum(map(len, U.CLUSTERS.values()))
    for a, b, _ in U.EDGES:
        assert b in U.CLUSTER_OF and (a in U.CLUSTER_OF or a in U.ANCHORS)


def test_no_lookahead(hist, cfg):
    p, w = S.make_panel(hist), cfg["strategy"]["weights"]
    full, k = S.factors(p, w), 200
    cut = S.factors(p.upto(k), w)
    for name in ("score", "atr", "network"):
        a, b = full[name].iloc[k - 1], cut[name].iloc[k - 1]
        assert np.allclose(a[b.index], b, equal_nan=True), name
    assert (S.setups(p, full, cfg["strategy"]).iloc[k - 1] == S.setups(p.upto(k), cut, cfg["strategy"]).iloc[k - 1]).all()


def test_exit_rules(cfg):
    q = {"keep_score": 40}
    assert S.exit_reason(100, 90, 80, "bull", True, q) is None
    assert S.exit_reason(100, 90, 39, "bull", True, q) == "輪動汰弱" and S.exit_reason(100, 90, 39, "bull", False, q) is None
    assert S.exit_reason(89, 90, 99, "bull", False, q) == "跌破季線" and "轉空" in S.exit_reason(100, 90, 99, "bear", False, q)
    assert S.rebalance_day("2026-12-28", "2026-12-24") and not S.rebalance_day("2026-12-24", "2026-12-23")


def test_size_and_fuse(cfg):
    assert S.size(100_000, 100_000, 100, cfg) == 125 and S.size(100_000, 5_000, 100, cfg) == 49 and S.size(100_000, 2_000, 100, cfg) == 0
    b, r = {"peak": 100, "halt": 0}, {"dd_halt": .2, "halt_days": 2}
    assert not S.update_fuse(b, 81, r) and S.update_fuse(b, 80, r) and b["halt"] == 2
    S.update_fuse(b, 85, r); S.update_fuse(b, 84, r)
    assert b == {"peak": 84, "halt": 0}


def test_mis_parsing_and_paper_fills(cfg):
    row = dict(c="2330", n="台積電", y="1000", z="-", a="1010_1015_", f="5_6_", b="1005_1000_", g="3_4_", v="1,234", d="20261224",
               t="09:30:00", tlong="1798075800000", u="1100", w="900", o="1001", h="1012", l="999")
    q = feeds.parse_mis(row)
    assert q["price"] == 1007.5 and q["volume"] == 1_234_000 and q["date"] == "2026-12-24" and not q["traded"]
    b = BK.PaperBroker(1)
    assert b.execute("buy", "2330", 10, q) == (10, 1015.0) and b.execute("sell", "2330", 10, q) == (10, 1000.0)
    assert b.execute("buy", "2330", 10, q, limit=1010) == (0, 0.0)
    assert b.execute("buy", "2330", 10, q | {"asks": []}) == (0, 0.0)       # locked limit-up
    assert b.execute("sell", "2330", 10, q | {"bids": []}) == (0, 0.0)      # locked limit-down
    assert feeds.parse_mis(dict(c="2330", n="", y="0")) is None


def test_backtest_accounts_for_every_dollar(hist, cfg):
    d = B.Prepared(S.make_panel(hist), cfg)
    e, tr = B.simulate(d, cfg, dict(keep_score=60, atr_stop=3), 65, 300)
    assert tr and e.iloc[-1] - 100_000 == pytest.approx(sum(t["pnl"] for t in tr), abs=len(tr))


def test_random_walk_has_no_edge(cfg):
    """Pure noise must lose money after costs; a profit here would mean look-ahead."""
    rets = []
    for seed in range(6):
        d = B.Prepared(S.make_panel(make_hist(500, drift=0.0, seed=seed)), cfg)
        rets.append(B.simulate(d, cfg, cfg["strategy"]["params"], 65, 500)[0].iloc[-1] / 1e5 - 1)
    assert np.mean(rets) < 0.03


def _day(breakout=True):
    bars = [dict(t=f"09:{m:02d}", o=30, h=30.2, l=29.9, c=30.1, v=2e6) for m in (0, 5, 10, 15)]
    return bars + [dict(t="09:20", o=30.1, h=30.6, l=30.1, c=30.55 if breakout else 30.1, v=3e6)]


def test_orb_buys_the_pullback_not_the_breakout():
    sig = lambda bars, prev=30.0, av=1e7: S.orb_signal(bars, prev, av, ORB)
    high = dict(t="09:25", o=30.55, h=30.9, l=30.5, c=30.85, v=1e6)
    dip = dict(t="09:30", o=30.18, h=30.3, l=30.15, c=30.28, v=1e6)
    assert sig(_day()) is None and sig([*_day(), high]) is None                        # never at the high
    s = sig([*_day(), high, dip])
    assert s and s["stop"] < 30.15 and s["stop"] < s["entry"] == 30.28 < s["target"]
    assert s["target"] - s["entry"] == pytest.approx(2 * (s["entry"] - s["stop"]))
    assert sig([*_day(), high, dip, dip | dict(t="09:35")]) is None                    # one entry per breakout
    assert sig([*_day(), high, dip | dict(o=30.3, c=30.25)]) is None                   # still falling
    assert sig([*_day(), high, dip | dict(c=30.8, h=30.8)]) is None                    # already far above the average price
    assert sig([*_day(False), dip]) is None and sig([*_day(), high, dip], av=1e9) is None and sig([*_day(), high, dip], prev=28.0) is None
    assert sig([*_day(), high, dip | dict(t="11:35")]) is None


def test_news():
    assert news.score_text("台積電營收創高 外資調升") > 0 > news.score_text("公司遭搜索 涉內線交易")
    imp = news.impacts([{"codes": ["2330"], "score": 2, "title": ""}])
    assert imp["2330"] == 2 and 0 < imp["3711"] < 2


class FakeSJ:
    """Records orders; fills `fill` of the requested quantity."""
    class constant:
        Action = types.SimpleNamespace(Buy="Buy", Sell="Sell")
        StockPriceType = types.SimpleNamespace(LMT="LMT")
        OrderType = types.SimpleNamespace(ROD="ROD")
        StockOrderLot = types.SimpleNamespace(Common="Common", IntradayOdd="IntradayOdd")
        Unit = types.SimpleNamespace(Share="Share")

    def __init__(self, fill=1.0):
        self.fill, self.orders, self.cancelled, self.stock_account = fill, [], 0, "acc"
        self.Contracts = types.SimpleNamespace(Stocks={"2330": "2330"})

    def login(self, *a): pass
    def Order(self, **k): return k
    def update_status(self, *a): pass
    def cancel_order(self, t): self.cancelled += 1
    def list_positions(self, *a, **k): return [types.SimpleNamespace(code="2330", quantity=500)]

    def place_order(self, c, o):
        self.orders.append(o)
        n = int(o["quantity"] * self.fill)
        return types.SimpleNamespace(status=types.SimpleNamespace(deals=[types.SimpleNamespace(quantity=n, price=o["price"])] if n else []))


def test_shioaji_adapter(monkeypatch, cfg):
    monkeypatch.setenv("SHIOAJI_API_KEY", "k"); monkeypatch.setenv("SHIOAJI_SECRET_KEY", "s")
    q = dict(price=100.0, limit_up=110, limit_down=90)
    api = FakeSJ()
    b = BK.ShioajiBroker(True, api=api, sdk=FakeSJ, wait=.01)
    assert b.execute("buy", "2330", 2300, q)[0] == 2300
    assert [(o["quantity"], o["order_lot"]) for o in api.orders] == [(2, "Common"), (300, "IntradayOdd")]
    api = FakeSJ(.5)
    b = BK.ShioajiBroker(True, api=api, sdk=FakeSJ, wait=.01)
    assert b.execute("sell", "2330", 2000, q)[0] == 1000 and api.cancelled == 1
    assert b.reconcile({"2330": 1000}) == {"2330": (1000, 500)} and b.reconcile({"2330": 500}) == {}


def test_live_needs_every_lock(monkeypatch, cfg):
    monkeypatch.setenv("TRADING_MODE", "live")
    assert not BK.make(cfg, True).live
    monkeypatch.setenv("LIVE_TRADING_CONFIRMED", "true")
    assert not BK.make(cfg, False).live


def test_llm_is_unreachable_from_trading_code():
    from pathlib import Path
    src = {f.stem: f.read_text(encoding="utf-8") for f in (Path(__file__).parent.parent / "nexus").glob("*.py")}
    assert [k for k, v in src.items() if "generativelanguage" in v] == ["ai"]
    body = src["engine"]
    assert body.count("ai.write(") == 1 and body.count("self.write_diary(") == 3 and body.count("ai.premarket_veto(") == 1


def test_llm_daily_cap(cfg, monkeypatch):
    from nexus import ai
    calls = []
    monkeypatch.setenv("GEMINI_API_KEY", "k")
    monkeypatch.setattr(ai.requests, "post", lambda *a, **k: calls.append(1) or types.SimpleNamespace(status_code=200, json=lambda: {
        "candidates": [{"content": {"parts": [{"text": "ok"}]}}], "usageMetadata": {"totalTokenCount": 10}}))
    st = {}
    got = [ai.write("review", {}, st, cfg, "2026-12-24") for _ in range(7)]
    assert got == ["ok"] * 5 + [None] * 2 and len(calls) == 5 and st["ai_usage"]["tokens_total"] == 50
    assert ai.write("review", {}, st, cfg, "2026-12-25") == "ok"


def test_veto_only_touches_candidates(cfg, monkeypatch):
    from nexus import ai
    picks = [{"code": "2330", "name": "台積電"}]
    monkeypatch.setattr(ai, "_call", lambda *a, **k: '{"2330":"風險","2317":"x"}')
    assert ai.premarket_veto(picks, [], {}, cfg, "d") == {"2330": "風險"}
    monkeypatch.setattr(ai, "_call", lambda *a, **k: "not json")
    assert ai.premarket_veto(picks, [], {}, cfg, "d") is None
    assert ai.premarket_veto([], [], {}, cfg, "d") == {}


def test_published_app_matches_source():
    from pathlib import Path
    src = Path(__file__).parent.parent / "app"
    pub = src.parent.parent / "frontend" / "public" / "nexus"
    if pub.exists():
        files = lambda d: {str(f.relative_to(d)): f.read_bytes() for f in d.rglob("*") if f.is_file()}
        assert files(src) == files(pub)
