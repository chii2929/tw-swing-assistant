import json

import pytest

from nexus import feeds, info as I, store, universe as U
from nexus.telegram import Bot
from conftest import make_hist
from test_engine import eng  # noqa: F401


@pytest.fixture
def ready(eng, monkeypatch):
    monkeypatch.setattr(I, "institutional", lambda: {"2330": {"foreign": 5, "trust": 1, "dealer": -1, "total": 5}, "9999": {}})
    monkeypatch.setattr(I, "fundamentals", lambda closes: {"2330": {"pe": 20.0}})
    monkeypatch.setattr(I, "emerging", lambda: {"7000": dict(code="7000", name="興櫃甲", price=50, prev=40, open=None, high=51, low=39, volume=1, asks=[], bids=[], date="2026-12-24", ts=1, source="興櫃")})
    monkeypatch.setattr(feeds, "listing", lambda: {"6000": {"name": "上櫃乙", "industry": "30", "value": 1e8}})
    base = make_hist()["2330"]
    monkeypatch.setattr(feeds, "history", lambda codes, rng, deadline=None: {c: base for c in codes})
    return eng


def test_watchlist_is_shown_but_never_traded(ready):
    e = ready
    e.make_info()
    e.bot.queue = ["/watch 6000 7000,00685l abc"]; e.commands()
    assert e.state["watch"] == ["6000", "7000", "00685L"] and "看不懂的代號：ABC" in e.bot.sent[-1] and "上櫃乙" in e.bot.sent[-1]
    d = e.dashboard()
    assert [w["market"] for w in d["watchlist"]] == ["上市櫃", "興櫃", "ETF"] and d["quotes"]["7000"]["price"] == 50
    assert "7000" not in e.watch() and "6000" in e.watch() and store.read("k_7000", None)
    assert not {"6000", "7000"} & {p["code"] for p in e.state["plan"]["rank"]}
    assert d["graph"]["clusters"]["資訊服務"] == {"6000": "上櫃乙"}
    assert set(d["chips"]) == {"2330"} and json.dumps(d)
    e.bot.queue = ["/unwatch 6000 7000 00685L"]; e.commands()
    assert e.state["watch"] == [] and e.dashboard()["watchlist"] == []


def test_one_failing_source_keeps_old_data(ready, monkeypatch):
    e = ready
    e.make_info()
    def boom(*a): raise RuntimeError("x")
    monkeypatch.setattr(I, "institutional", boom)
    e.make_info()
    assert e.info["chips"]["2330"]["total"] == 5 and e.info["fundamentals"]


def test_display_links_do_not_change_the_strategy_network():
    assert not {(a, b) for a, b, *_ in I.LINKS} & {(a, b) for a, b, _ in U.EDGES}
    names = set(U.CLUSTER_OF) | {c for m in I.CLUSTERS.values() for c in m} | set(U.ANCHORS) | {U.INDEX}
    assert all(a in names and b in names for a, b, *_ in I.LINKS)


def test_command_arguments_survive(monkeypatch):
    b = Bot(); b.token, b.chat = "1:x", "7"
    monkeypatch.setattr(b, "_call", lambda *a, **k: {"result": [{"update_id": 1, "message": {"chat": {"id": 7}, "text": "/Watch@mybot 00685L 2330"}}]})
    assert b.commands(0) == (["/watch 00685L 2330"], 2)
