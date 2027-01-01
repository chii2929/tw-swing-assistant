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


class Site:
    """The exchange: `bad(batch, nth request)` decides which requests fail."""
    def __init__(self, bad): self.bad, self.asked = bad, []
    def get(self, url, params=None, **k):
        codes = list(dict.fromkeys(x.split("_")[1][:-3] for x in params["ex_ch"].split("|")))
        self.asked.append(codes)
        rows = [{"c": c, "n": c, "y": "10", "z": "11", "v": "5", "tlong": "1000", "d": "20261230", "ex": "tse"} for c in codes]
        return type("R", (), {"status_code": 502 if self.bad(codes, len(self.asked)) else 200, "json": lambda s: {"msgArray": rows}})()


def exchange(monkeypatch, bad):
    x = feeds.Quotes()
    site = Site(bad)
    monkeypatch.setattr(x.s, "get", site.get)
    monkeypatch.setattr(feeds.time, "sleep", lambda s: None)
    monkeypatch.setattr(x, "yahoo", lambda cs: {})
    return x, site


CODES = [str(1000 + i) for i in range(110)]


def test_one_failed_batch_is_asked_again_alone(monkeypatch):
    x, site = exchange(monkeypatch, lambda codes, n: n == 2)
    assert len(x.get(CODES)) == 110 and not x.errors
    assert len(site.asked) == 6 and site.asked[5] == site.asked[1]


def test_a_batch_that_stays_down_keeps_the_others(monkeypatch):
    x, site = exchange(monkeypatch, lambda codes, n: "1000" in codes)
    out = x.get(CODES)
    assert len(out) == 85 and "1000" not in out and "1/5" in x.errors[0] and "502" in x.status


def test_dead_exchange_is_not_hammered_and_the_backup_covers_holdings(monkeypatch):
    x, site = exchange(monkeypatch, lambda codes, n: True)
    x.fugle_key, asked = "k", []
    monkeypatch.setattr(x, "fugle", lambda cs: asked.extend(cs) or {c: q(1, 1, 1, code=c, source="Fugle") for c in cs[:12]})
    out = x.get(CODES, ["1099"])
    assert asked == ["1099"] and list(out) == ["1099"] and len(site.asked) == 6 and site.asked[0][0] == "1099"
    assert "5/5" in x.errors[0]


def test_slow_exchange_stops_at_the_time_limit(monkeypatch):
    now = [0.0]
    x, site = exchange(monkeypatch, lambda codes, n: now.__setitem__(0, now[0] + 6) or True)
    monkeypatch.setattr(feeds.time, "time", lambda: now[0])
    x.get(CODES)
    assert len(site.asked) == 3 and "5/5" in x.errors[0]


def test_wrong_fugle_key_is_reported_once(monkeypatch):
    x = feeds.Quotes()
    n = []
    monkeypatch.setattr(x.s, "get", lambda *a, **k: n.append(1) or type("R", (), {"status_code": 401})())
    assert x.fugle(["1", "2"]) == {} and len(n) == 1 and x.errors == ["富果：HTTP 401"]


def run_feed(e, minutes, broken, monkeypatch, start):
    real = type(e.quotes).get
    for i in range(minutes * 3):
        monkeypatch.setattr(e.quotes, "get", (lambda *a: {}) if broken(i) else (lambda *a: real(e.quotes, *a)))
        s = start * 60 + i * 20
        e.clock.t = e.clock.t.replace(hour=s // 3600, minute=s // 60 % 60, second=s % 60)
        e.poll()


@pytest.mark.parametrize("broken", [lambda i: True, lambda i: i % 2 == 0], ids=["down", "flapping"])
def test_long_outage_reaches_telegram_once_and_so_does_the_recovery(eng, monkeypatch, broken):  # noqa: F811
    e = eng
    e.poll()
    hold(e, e.day_candidates()[0], 1)
    e.bot.sent.clear()
    run_feed(e, 12, broken, monkeypatch, 600)
    warn = [m for m in e.bot.sent if "報價不穩" in m]
    assert len(warn) == 1 and "停損暫時不會執行" in warn[0] and "富果備援未設定" in warn[0]
    run_feed(e, 9, lambda i: False, monkeypatch, 612)
    assert not any("已恢復" in m for m in e.bot.sent)                   # not before ten clean minutes
    run_feed(e, 3, lambda i: False, monkeypatch, 621)
    assert sum("已恢復" in m for m in e.bot.sent) == 1


def test_an_outage_all_day_is_reported_once_and_logged_once(eng, monkeypatch):  # noqa: F811
    e = eng
    e.poll(); hold(e, e.day_candidates()[0], 1); e.bot.sent.clear()
    run_feed(e, 90, lambda i: True, monkeypatch, 600)
    assert sum("報價不穩" in m for m in e.bot.sent) == 1
    assert sum(j["text"].startswith("即時報價中斷") for j in e.state["journal"]) == 1


def test_a_second_holding_that_goes_blind_is_named(eng, monkeypatch):  # noqa: F811
    e, real = eng, eng.quotes.get
    e.poll()
    a, b = e.day_candidates()[:2]
    hold(e, a, 1); hold(e, b, 1)
    e.bot.sent.clear()
    def minutes(start, n, dark):
        monkeypatch.setattr(e.quotes, "get", lambda *x: {c: v | ({"delayed": True, "ts": v["ts"] + 1} if c in dark else {}) for c, v in real(*x).items()})
        for i in range(n * 3):
            s = start * 60 + i * 20
            e.clock.t = e.clock.t.replace(hour=s // 3600, minute=s // 60 % 60, second=s % 60)
            e.poll()
    minutes(600, 10, {a})
    warn = lambda: [m for m in e.bot.sent if "報價不穩" in m]
    assert len(warn()) == 1 and e.q[a]["name"] in warn()[0] and "停損照常" not in warn()[0] and e.health()["blind"] == [a]
    minutes(610, 10, {a, b})
    assert len(warn()) == 2 and e.q[b]["name"] in warn()[1]


def book(bid, ask, **k):
    return dict(bids=[[bid, 5]] if bid else [], asks=[[ask, 5]] if ask else []) | k


def test_the_order_book_ends_an_outage_without_waiting_for_a_print(quotes):
    """2026-12-31: one gap left most stocks marked old for the whole session, because the exchange rarely shows a last trade."""
    ask = lambda now: (setattr(quotes, "now", now), quotes.get(["1"])["1"])[1]
    ask(q(21.2, 9_000, 100)); ask(None)
    for i, (b, a, px) in enumerate([(21.15, 21.25, 21.2), (21.0, 21.05, 21.05), (21.3, 21.35, 21.3)]):
        r = ask(q(0, 9_900 + i, 400 + i * 200, False, **book(b, a)))
        assert r["price"] == px and not r.get("delayed")
    ask(None)
    assert ask(q(21.9, 11_000, 1200, False, **book(20.5, 23)))["delayed"]                                  # too wide to trust
    assert ask(q(21.9, 11_000, 1220, False, **book(20.5, 0), limit_up=23))["delayed"]
    assert ask(q(19, 11_500, 1240, False, **book(0, 19), limit_down=19))["price"] == 19                    # locked limit-down


def test_a_falling_stock_without_prints_still_reaches_its_stop(quotes):
    ask = lambda now: (setattr(quotes, "now", now), quotes.get(["1"])["1"])[1]
    ask(q(21.2, 9_000, 100))
    for i in range(1, 6):
        r = ask(q(0, 9_000 + i * 10, 100 + i * 20, False, **book(21.2 - i * .2, 21.25 - i * .2)))
    assert r["price"] == pytest.approx(20.25)                           # used to stay at 21.2 for as long as no print was shown


def test_fugle_is_asked_for_holdings_whose_price_is_old(quotes, monkeypatch):
    quotes.fugle_key, asked = "k", []
    monkeypatch.setattr(quotes, "fugle", lambda cs: asked.extend(cs) or {"1": q(20.9, 9_900, 395, source="Fugle")})
    quotes.now = q(21.2, 9_000, 100); quotes.get(["1"], ["1"])
    assert not asked
    quotes.now = q(21.05, 9_900, 400, False)
    r = quotes.get(["1"], ["1"])["1"]
    assert asked == ["1"] and r["price"] == 20.9 and not r.get("delayed")
    quotes.now = q(21.05, 10_900, 900, False)
    assert quotes.get(["1"], ["1"])["1"]["delayed"]                     # Fugle's own answer is older than that: refused


def test_a_short_gap_stays_quiet(eng, monkeypatch):  # noqa: F811
    eng.poll()
    eng.bot.sent.clear()
    run_feed(eng, 2, lambda i: True, monkeypatch, 600)
    run_feed(eng, 12, lambda i: False, monkeypatch, 602)
    assert not eng.bot.sent
