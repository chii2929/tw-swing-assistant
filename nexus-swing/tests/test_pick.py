from datetime import datetime

import numpy as np
import pandas as pd
import pytest

from nexus import news, pick
from nexus.market import TW
from nexus.telegram import Bot, Rich
from test_engine import DAY, eng  # noqa: F401

LV = dict(close=100.0, atr=3.0, long=70.0, short=60.0, short_ok=True, corr=0.6, beta=1.2, sector="24")
NONE = {"stock": {"甲": []}, "us": {k: [] for k in pick.US_NEWS}, "ok": 1}


def said(stock=(), us=(), topic="費半"):
    return {"stock": {"甲": list(stock)}, "us": NONE["us"] | {topic: list(us)}, "ok": 1}


def j(lv=LV, w=None, n=NONE, need=63): return pick.judge(lv, "1", "甲", w or {}, n, need)


def test_one_direction_follows_the_market_only_when_linked():
    assert j()["side"] == 1 and j()["total"] == 70 and j()["ok"]
    down = j(w={"台指夜盤": -0.02})
    assert down["side"] == -1 and down["ok"] and "有利空方" in down["why"]
    alone = j(LV | {"corr": 0.1}, {"台指夜盤": -0.02})
    assert alone["side"] == 1 and alone["total"] == 70 and "跟大盤無關" in alone["why"]
    assert j(LV | {"corr": -0.6, "beta": -1.2}, {"台指夜盤": -0.02})["side"] == 1            # moves against the market
    assert not j(LV | {"short_ok": False}, {"台指夜盤": -0.02})["ok"]                         # may not be sold first: drop, never flip
    assert j(w={"那指期": -0.02})["total"] < j(w={"台指夜盤": -0.01, "那指期": 0.05})["total"] + 1e-9   # futures of this market come first


def test_us_moves_and_headlines_count_for_the_matching_industry():
    assert j(w={"費半": 0.03})["total"] > 70 and "美股費半 +3.0%" in j(w={"費半": 0.03})["why"]
    assert j(LV | {"sector": "02"}, {"費半": 0.03})["total"] == 70
    assert j(n=said(us=["費半重挫 晶片股遭拋售"]))["total"] == 68 and "美國消息偏空" in j(n=said(us=["費半重挫"]))["why"]
    assert j(LV | {"sector": "02"}, n=said(us=["費半重挫"]))["total"] == 70
    assert j(LV | {"sector": "02"}, n=said(us=["聯準會意外降息"], topic="大盤"))["total"] == 72


def test_own_news_severe_news_and_price_echoes():
    assert j(n=said(["甲接單暢旺 上修財測"]))["total"] > 70
    assert j(n=said(["盤中速報 - 甲股價拉至漲停 買超"]))["total"] == 70
    bad = j(n=said(["甲董事長涉內線交易遭搜索"]))
    assert bad["side"] == -1 and "重大利空" in bad["why"] and not j(LV | {"short_ok": False}, n=said(["甲涉掏空"]))["ok"]


def test_points_are_bounded():
    r = j(w={"台指夜盤": 0.5, "費半": 0.9}, n=said(["甲 大單 接單 急單"] * 9, ["費半大漲"] * 9))
    assert r["total"] <= 70 + 15 + 10 + 12 + 6


def test_first_list_is_ten_in_the_stronger_direction():
    rows = {str(i): {"long": 60 + i, "short": 90 - i} for i in range(30)}
    out = pick.first(rows, {c: c != "0" for c in rows}, 10)
    assert len(out) == 10 and list(out)[0] in ("1", "29") and out["29"]["side"] == 1 and out["1"]["side"] == -1 and "0" not in out


def test_link_reads_correlation_and_beta():
    rng = np.random.default_rng(1)
    m = pd.Series(np.cumprod(1 + rng.normal(0, .01, 80)))
    s = (1 + 2 * m.pct_change().fillna(0)).cumprod()
    c, b = pick.link(s, m)
    assert c > .99 and b == pytest.approx(2, abs=.02) and pick.link(s[:20], m[:20]) == (0.0, 0.0)


def test_only_events_after_the_close_count(monkeypatch):
    at = lambda h, d=30: datetime(2026, 12, d, h, 0, tzinfo=TW)
    monkeypatch.setattr(news, "search", lambda q: [("甲 盤後接單", at(18), ""), ("甲 早上接單", at(9), ""), ("乙接單", at(18), ""), ("甲 不明時間", None, "")])
    n = pick.headlines(["甲"], "2026-12-30")
    assert n["stock"]["甲"] == ["甲 盤後接單"] and n["ok"] > 5
    bars = lambda *x: {"timestamp": [int(at(h, d).timestamp()) for d, h, _ in x], "indicators": {"quote": [{"close": [c for *_, c in x]}]}}
    data = {"NQ=F": bars((30, 10, 100), (30, 22, 102)), "SOXX": bars((30, 4, 50))}          # the US cash market has not opened yet
    monkeypatch.setattr(pick.requests, "get", lambda url, **k: type("R", (), {"json": lambda s: {"chart": {"result": [data.get(url.rsplit("/", 1)[1], {"indicators": {"quote": [{}]}})]}}})())
    row = lambda sym, d, t, last: {"SymbolID": sym, "CDate": d, "CTime": t, "CLastPrice": last, "CRefPrice": "100", "CTotalVolume": "5"}
    monkeypatch.setattr(pick.requests, "post", lambda *a, **k: type("R", (), {"json": lambda s: {"RtData": {"QuoteList": quotes}}})())
    quotes = [row("TXF-P", "20261230", "", ""), row("TXFA7-M", "20261231", "045900", "98")]
    assert pick.world("2026-12-30") == {"那指期": 0.02, "台指夜盤": -0.02}
    quotes = [row("TXFA7-M", "20261230", "045900", "98")]                                   # last night's session is old news
    assert pick.world("2026-12-30") == {"那指期": 0.02}


def test_night_rounds_then_a_final_six_with_plans(eng, monkeypatch):  # noqa: F811
    e = eng
    rows = e.state["apex"]["list"]
    base = next(iter(rows.values()))
    e.state["apex"]["list"] = rows = {f"9{i:03d}": base | {"name": f"股<{i}>", "long": 70.0 + i} for i in range(10)}
    monkeypatch.setattr(pick, "world", lambda asof: {"台指夜盤": 0.01})
    monkeypatch.setattr(pick, "headlines", lambda names, asof: {"stock": {n: ["股<9>涉掏空"] if n == "股<9>" else [] for n in names}, "us": NONE["us"], "ok": 3})
    e.clock.set("22:00")
    assert e.refine_due() and e.refine() and not e.refine_due() and len(e.day_candidates()) == 10
    e.clock.set("23:31"); assert e.refine_due()
    e.clock.set("08:15", "2026-12-25"); assert e.refine(final=True) and not e.refine() and not e.refine_due()
    assert e.day_candidates() == [f"9{i:03d}" for i in (8, 7, 6, 5, 4, 3)]
    text = e.day_list_text()
    assert "定案 6 檔" in text and text.count("停損") >= 6 and "股&lt;8&gt;" in text and "股<" not in text and isinstance(text, Rich) and len(text) < 1800
    d = e.dashboard()
    assert len(d["daytrade_watch"]) == 6 and d["day_pick"]["final"] and len(d["day_pick"]["rounds"]) == 2 and all(r["why"] and len(r["plan"]) == 1 for r in d["daytrade_watch"])


def test_failed_final_look_keeps_the_last_round(eng, monkeypatch):  # noqa: F811
    e = eng
    monkeypatch.setattr(pick, "world", lambda asof: 1 / 0)
    monkeypatch.setattr(e, "make_plan", lambda premarket=False: None)
    monkeypatch.setattr(e, "make_scan", lambda: None)
    monkeypatch.setattr(e, "make_info", lambda: None)
    e.clock.set("08:12")
    assert e.session(lambda: None, 0) == "handoff" and e.session(lambda: None, 0) == "handoff"
    assert e.state["apex"]["pick"]["final"] and len(e.day_candidates()) == 5 and sum("盤前" in t for t in e.bot.sent) == 1


def test_only_the_chosen_direction_is_traded(eng, monkeypatch):  # noqa: F811
    from nexus import apex as A
    e, c = eng, eng.day_candidates()[0]
    monkeypatch.setattr(e, "day_context", lambda cur: {"ret": {}, "regime": "range", "index_ret": 0, "breadth": .5})
    monkeypatch.setattr(e, "fresh", lambda x, k: {"prev": e.state["apex"]["list"][x]["close"]} if x == c else None)
    monkeypatch.setattr(e, "day_series", lambda x, cur: ({"c": [1]}, 5))
    monkeypatch.setattr(A, "evaluate", lambda *a: [{"side": -1, "rr": 3, "score": 90}, {"side": 1, "rr": 3, "score": 85}])
    with e.using("daytrade"):
        assert [s["side"] for s in e.day_setups("10:00")] == [1]
        e.state["apex"]["list"][c]["side"] = -1
        assert [s["side"] for s in e.day_setups("10:00")] == [-1]


def test_broken_markup_still_arrives_as_plain_text(monkeypatch):
    b = Bot(); b.token = b.chat = "1"
    got = []
    monkeypatch.setattr(b, "_call", lambda m, **k: got.append(k) or {"ok": "parse_mode" not in k})
    assert b.send(Rich("<b>甲&amp;乙</b> 5")) and got[-1]["text"] == "甲&乙 5" and got[0]["parse_mode"] == "HTML"
    got.clear(); b.send("a<b"); assert got[0]["text"] == "a<b" and "parse_mode" not in got[0]


def test_evening_message_is_short(eng, monkeypatch):  # noqa: F811
    e = eng
    for f in ("make_plan", "make_info", "write_diary"):
        monkeypatch.setattr(e, f, lambda *a, **k: None)
    monkeypatch.setattr(e, "make_scan", lambda: True)
    e.clock.set("18:45"); e.report(DAY)
    text = e.bot.sent[-1]
    assert len([t for t in e.bot.sent if "盤後" in t]) == 1 and len(text) < 900 and "當沖初篩" in text and "/day" in text
