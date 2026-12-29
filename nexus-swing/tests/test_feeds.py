"""2026-12-28: an exchange outage mixed 20-minute-old Yahoo prices into live ones, faking a volume surge and a stop-out."""
import pytest

from nexus import feeds
from test_engine import eng  # noqa: F401


def q(price, volume, ts, traded=True, **k):
    return dict(code="1", name="1", price=price, prev=21, volume=volume, ts=ts, traded=traded, date="2026-12-24", source="MIS", asks=[], bids=[]) | k


@pytest.fixture
def quotes(monkeypatch):
    x = feeds.Quotes()
    x.now = None

    class Reply:
        status_code = 200
        def raise_for_status(self): pass
        def json(self): return {"msgArray": [{"ex": "tse"}]}

    def get(*a, **k):
        if x.now is None:
            raise OSError
        return Reply()
    monkeypatch.setattr(x.s, "get", get)
    monkeypatch.setattr(feeds, "parse_mis", lambda row: dict(x.now))
    monkeypatch.setattr(x, "yahoo", lambda cs: {"1": q(20.85, 3_000, -1000, source="Yahoo", delayed=True)})
    return x


def test_old_price_never_poses_as_live_after_an_outage(quotes):
    ask = lambda now: (setattr(quotes, "now", now), quotes.get(["1"])["1"])[1]
    assert ask(q(21.2, 9_000, 100))["price"] == 21.2
    assert ask(q(21.1, 9_100, 120, False))["price"] == 21.2             # normal: no print in one snapshot
    assert ask(None)["delayed"]
    r = ask(q(21.15, 9_100, 400, False))
    assert r["price"] == 21.2 and not r.get("delayed")                  # nothing traded meanwhile
    ask(None)
    r = ask(q(21.05, 9_900, 800, False))
    assert r["price"] == 21.05 and r["delayed"]                         # trades were missed: wait for a print
    assert ask(q(21.0, 9_900, 820, False))["delayed"]
    r = ask(q(21.05, 9_950, 840))
    assert r["price"] == 21.05 and not r.get("delayed")


def hold(e, c, stop):
    e.open_day()
    with e.using("daytrade"):
        e.open_day()
        e.book["positions"][c] = dict(code=c, name=c, kind="daytrade", shares=1000, entry=100, cost=1e5, stop=stop, initial_stop=stop, held=0, exit=None,
                                      atr=1, target=1e9, opened=e.today, opened_at="09:01:00", why="")
    return e.state["books"]["paper_dt"]["positions"]


def test_outage_neither_stops_out_nor_buys_nor_fakes_volume(eng, monkeypatch):  # noqa: F811
    e, real = eng, eng.quotes.get
    c = e.day_candidates()[0]
    px = e.quotes.px[c]
    e.quotes.vol[c] = 9_000_000
    e.clock.set("10:01")
    e.poll()
    pos, bars = hold(e, c, px * 0.98), [dict(b) for b in e.bars[c]]
    late = lambda codes, prio=(): {k: v | dict(price=v["price"] * 0.9, volume=3_000_000, ts=v["ts"] - 1200, delayed=True) for k, v in real(codes).items()}
    for broken in (late, lambda *a: {}):
        monkeypatch.setattr(e.quotes, "get", broken)
        e.clock.set("10:02")
        e.step()
        assert c in pos and e.q[c]["price"] == px and e.bars[c] == bars and e.fresh(c, "swing") is None and e.fresh(c, "daytrade") is None
        assert not e.state["books"]["paper"]["positions"]
    assert sum("報價中斷" in j["text"] for j in e.state["journal"]) == 1
    monkeypatch.setattr(e.quotes, "get", real)
    e.quotes.vol[c] += 1000
    e.clock.set("10:03"); e.poll()
    assert sum(b["v"] for b in e.bars[c]) == sum(b["v"] for b in bars) + 1000 and e.fresh(c, "daytrade")
    e.quotes.px[c] = px * 0.97
    e.step()
    assert c not in pos                                                 # a real stop still works


def test_time_exit_is_still_sent_on_a_late_price(eng, monkeypatch):  # noqa: F811
    e, c = eng, eng.day_candidates()[0]
    e.poll()
    hold(e, c, 1)
    asked = []
    monkeypatch.setattr(e, "sell", lambda code, why: asked.append(why) or True)
    monkeypatch.setattr(e.quotes, "get", lambda *a: {})
    e.clock.set("13:16"); e.poll()
    with e.using("daytrade"):
        e.manage_exits("13:16")
    assert asked == ["收盤前平倉"]


def test_blank_last_close_is_filled_from_the_same_reply():
    t = [1798419600, 1798506000]            # 2026-12-28 and 12-29, 09:00 Taiwan
    res = {"meta": {"gmtoffset": 28800, "regularMarketTime": 1798522205, "regularMarketPrice": 2140.0, "regularMarketDayHigh": 2155.0, "regularMarketDayLow": 2125.0, "regularMarketVolume": 9}, "timestamp": t,
           "indicators": {"quote": [{"open": [2100.0, 2150.0], "high": [2130.0, None], "low": [2090.0, None], "close": [2120.0, None], "volume": [5, 9]}], "adjclose": [{"adjclose": [2120.0, None]}]}}
    d = feeds.daily_frame(res)
    assert str(d.index[-1].date()) == "2026-12-29" and d["raw_close"].iloc[-1] == d["close"].iloc[-1] == 2140 and d["high"].iloc[-1] == 2155
    res["meta"]["regularMarketTime"] = t[0] + 9000
    assert len(feeds.daily_frame(res)) == 1            # a price from another day is not used
