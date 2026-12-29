import json

import pytest

from nexus import feeds, info as I, store, universe as U
from nexus.telegram import Bot
from conftest import make_hist
from test_engine import eng  # noqa: F401


@pytest.fixture
def ready(eng, monkeypatch):
    monkeypatch.setattr(I, "institutional", lambda: {"2330": {"foreign": 5, "trust": 1, "dealer": -1, "total": 5}, "9999": {}})
    monkeypatch.setattr(I, "margin", lambda: {"2330": {"balance": 9, "change": 1, "short_balance": 2, "short_change": 0}})
    monkeypatch.setattr(I, "whale", lambda old: {"2330": {"date": "20261225", "pct_400": .8, "pct_1000": .7, "diff_1000": None}})
    monkeypatch.setattr(I, "directory", lambda listed: {"6000": ["上櫃乙", "資訊服務", 50, .01], "2330": ["台積電", "晶圓代工", 100, 0]})
    row = lambda d, c: {"d": d, "m": "202701", "o": 1, "h": 3, "l": 1, "c": c, "v": 5, "prev": 2, "night": 2.5}
    monkeypatch.setattr(I, "futures", lambda old: [row("2026-12-23", 2), row("2026-12-24", 3)])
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
    assert d["chips"]["2330"]["margin"]["change"] == 1 and d["chips"]["2330"]["whale"]["pct_1000"] == .7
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
    names = set(U.CLUSTER_OF) | {c for m in I.CLUSTERS.values() for c in m} | set(U.ANCHORS)
    assert all(a in names and b in names for a, b, *_ in I.LINKS)


def test_command_arguments_survive(monkeypatch):
    b = Bot(); b.token, b.chat = "1:x", "7"
    monkeypatch.setattr(b, "_call", lambda *a, **k: {"result": [{"update_id": 1, "message": {"chat": {"id": 7}, "text": "/Watch@mybot 00685L 2330"}}]})
    assert b.commands(0) == (["/watch 00685L 2330"], 2)


def test_weekly_whale_share_and_change(monkeypatch):
    head = "資料日期,證券代號,持股分級,人數,股數,占集保庫存數比例%\n"
    def reply(day, big):
        rows = "".join(f"{day},{1000 + i}  ,{l},1,1,{p}\n" for i in range(600) for l, p in ((11, 9), (12, 2.5), (15, big), (16, 0), (17, 100)))
        return type("R", (), {"content": ("\ufeff" + head + rows).encode(), "raise_for_status": lambda s: None})()
    monkeypatch.setattr(feeds.requests, "get", lambda *a, **k: reply("20261218", 40))
    a = I.whale({})
    assert a["1000"] == {"date": "20261218", "pct_400": .425, "pct_1000": .4, "diff_1000": None}
    monkeypatch.setattr(feeds.requests, "get", lambda *a, **k: reply("20261225", 41.5))
    b = I.whale(a)
    assert b["1000"]["diff_1000"] == .015 and I.whale(b)["1000"]["diff_1000"] == .015      # same week read twice


def test_daytrade_watch_explains_each_candidate(eng):
    e = eng
    c = e.day_candidates()[0]
    meta = next(p for p in e.state["plan"]["rank"] if p["code"] == c)
    e.clock.set("09:30")
    bar = lambda t, hi, cl, v: {"d": e.today, "t": t, "o": 100, "h": hi, "l": 99, "c": cl, "v": v}
    e.q[c] = {"code": c, "prev": 100, "price": 100, "date": e.today}
    first = [bar(t, 101, 100, 10) for t in ("09:00", "09:05", "09:10")]
    row = lambda: next(r for r in e.day_watch() if r["code"] == c)
    e.bars[c] = []; assert row()["status"] == "等待開盤資料"
    e.bars[c] = first[:2]; assert row()["status"] == "建立開盤區間"
    e.bars[c] = [*first, bar("09:15", 101, 100.5, 10)]; assert row()["status"] == "未突破" and row()["range_high"] == 101
    e.bars[c] = [*first, bar("09:15", 103, 102, 10)]; assert row()["status"] == "突破但量不足"
    e.bars[c] = [*first, bar("09:15", 103, 102.9, meta["avg_volume"])]; assert row()["status"] == "突破，等待拉回"
    e.clock.set("12:00"); assert row()["status"] == "已過進場時間"


def test_add_by_name_or_app_button(ready):
    e = ready
    e.make_info()
    e.bot.queue = ["/watch 上櫃乙 興櫃甲 沒這家"]; e.commands()
    assert e.state["watch"] == ["6000", "7000"] and "沒這家" in e.bot.sent[-1]
    e.bot.queue = ["/start unwatch_6000"]; e.commands()
    assert e.state["watch"] == ["7000"]
    e.bot.queue = ["/start watch_6000_00685L"]; e.commands()
    assert e.state["watch"] == ["7000", "6000", "00685L"]
    n = len(e.bot.sent); e.bot.queue = ["/start"]; e.commands()
    assert len(e.bot.sent) == n + 1 and len(e.state["watch"]) == 3


def test_index_and_futures_are_shown_but_not_polled_or_traded(ready):
    e = ready
    e.make_info(); e.poll()
    d = e.dashboard()
    assert d["quotes"]["TWII"]["name"] == "加權指數" and d["quotes"]["TXF"]["price"] == 3 and d["quotes"]["TXF"]["prev"] == 2 and d["index_night"] == 2.5
    assert store.read("k_TXF", None)["c"] == [2, 3] and store.read("k_TWII", None) and {"TXF", "TWII"} <= set(store.read("daily", {}))
    assert not {"TXF", "TWII"} & set(e.watch()) and d["bot"] == "my_bot"
    e.make_plan()
    assert "TXF" in store.read("daily", {})


def test_fugle_is_only_a_backup(monkeypatch):
    q = feeds.Quotes()
    q.fugle_key, asked = "k", []
    row = lambda c: {"code": c, "source": "x", "date": "2026-12-24", "volume": 1, "price": 1}
    monkeypatch.setattr(q, "fugle", lambda cs: asked.append(cs) or {c: row(c) for c in cs})
    monkeypatch.setattr(q, "mis", lambda cs: {c: row(c) for c in cs})
    assert set(q.get(["1", "2"], ["1"])) == {"1", "2"} and asked == []
    monkeypatch.setattr(q, "mis", lambda cs: {"2": row("2")})
    assert set(q.get(["1", "2"], ["1"])) == {"1", "2"} and asked == [["1"]]
