from datetime import datetime, timedelta

import pytest

from nexus import engine as E, feeds, news, universe as U
from nexus.__main__ import decide
from nexus.market import TW, hm
from conftest import make_hist

DAY = "2026-12-24"


class Clock:
    def __init__(self, t="09:02"): self.set(t)
    def set(self, t, day=DAY): self.t = datetime.fromisoformat(f"{day}T{t}:00").replace(tzinfo=TW)
    def __call__(self): return self.t


class FakeQuotes:
    status = "fake"
    def __init__(self, clock): self.clock, self.px, self.prev, self.vol, self.age, self.date = clock, {}, {}, {}, 0, None
    def get(self, codes, prio=()):
        out = {}
        for c in codes:
            if c in self.px:
                p, y = self.px[c], self.prev.get(c, self.px[c])
                out[c] = dict(code=c, name=c, price=p, traded=True, prev=y, open=p, high=p, low=p, volume=self.vol.get(c, 1_000_000),
                              asks=[[p, 50]], bids=[[p, 50]], limit_up=round(y * 1.1, 2), limit_down=round(y * .9, 2),
                              date=self.date or self.clock().strftime("%Y-%m-%d"), ts=self.clock().timestamp() - self.age, source="fake")
        return out


class FakeBot:
    ready = True
    def __init__(self): self.sent, self.queue = [], []
    def username(self): return "my_bot"
    def send(self, t): self.sent.append(t); return True
    def commands(self, o): q, self.queue = self.queue, []; return q, o


@pytest.fixture
def eng(cfg, monkeypatch):
    monkeypatch.setattr(news, "fetch", lambda *a, **k: [])
    monkeypatch.setattr(feeds, "institutional", dict)
    monkeypatch.setattr(feeds, "history", lambda codes, rng: make_hist())
    monkeypatch.setattr(feeds, "yahoo_chart", lambda *a: None)
    clock = Clock()
    e = E.Engine(cfg, quotes=FakeQuotes(clock), bot=FakeBot(), clock=clock)
    e.make_plan()
    pl = e.state["plan"]
    pl["regime"] = "bull"
    for r in pl["rank"]:
        e.quotes.px[r["code"]] = r["close"]
    e.quotes.px |= {"t00": 20000, "0050": 100}
    pl["picks"] = [r | {"veto": None} for r in pl["rank"][:3]]
    return e


def test_buy_stop_and_accounting(eng):
    e, c = eng, eng.state["plan"]["picks"][0]["code"]
    e.step(); assert e.book["day"]["date"] == DAY and not e.book["positions"]
    e.step()
    pos = e.book["positions"]
    assert len(pos) == 3 and c in pos and e.book["cash"] > 0
    assert e.equity() == pytest.approx(100_000, rel=0.01)
    n = pos[c]["shares"]
    e.quotes.px[c] = pos[c]["stop"] * 0.99
    e.step()
    if n % 1000:                                # odd lots must wait for the next day
        assert c in e.book["positions"] and "零股" in e.book["positions"][c]["exit"]
        e.clock.set("09:02", "2026-12-25"); e.step(); e.step()
    assert c not in e.book["positions"]
    t = e.book["trades"][0]
    assert t["code"] == c and t["pnl"] < 0 and any("停損" in m for m in e.bot.sent)
    realised = sum(x["pnl"] for x in e.book["trades"])
    held = sum(p["cost"] for p in e.book["positions"].values())
    assert e.book["cash"] + held == pytest.approx(100_000 + realised, abs=3)


def test_no_entry_when_stale_vetoed_bear_paused_or_chasing(eng):
    e = eng
    e.step()
    e.quotes.age = 5000; e.step(); assert not e.book["positions"]
    e.quotes.age = 0; e.state["paused"] = True; e.step(); assert not e.book["positions"]
    e.state["paused"] = False; e.state["plan"]["regime"] = "bear"; e.step(); assert not e.book["positions"]
    e.state["plan"]["regime"] = "bull"
    for p in e.state["plan"]["picks"]: p["veto"] = "x"
    e.step(); assert not e.book["positions"]
    for p in e.state["plan"]["picks"]:
        p["veto"] = None; e.quotes.prev[p["code"]] = p["close"]; e.quotes.px[p["code"]] = p["limit"] * 1.02
    e.step(); assert not e.book["positions"]


def test_daily_loss_halts_new_entries(eng):
    e = eng
    e.step(); e.book["day"]["start"] = 110_000; e.step()
    assert e.book["day"]["halted"] and not e.book["positions"] and e.blocked()


def test_day_trade_opens_and_is_flat_by_close(eng):
    e = eng
    e.state["plan"]["picks"] = []
    dt = e.state["books"]["paper_dt"]
    c = min(e.day_candidates(), key=lambda x: e.quotes.px[x])
    meta = next(r for r in e.state["plan"]["rank"] if r["code"] == c)
    base = e.quotes.prev[c] = round(meta["close"], 1)
    meta["avg_volume"] = 1e7
    e.clock.set("09:00"); e.quotes.px[c] = base; e.quotes.vol[c] = 1_000_000; e.step()
    for m, k in ((5, 1.001), (10, 1.001), (15, 1.001), (20, 1.012), (25, 1.0015), (29, 1.005)):
        e.clock.set(f"09:{m:02d}"); e.quotes.vol[c] += 3_000_000
        e.quotes.px[c] = round(base * k, 2); e.step()
        assert not dt["positions"]                                      # the breakout itself is not bought
    e.clock.set("09:30"); e.step()
    p = dt["positions"][c]
    assert not e.book["positions"] and p["kind"] == "daytrade" and p["shares"] % 1000 == 0
    e.clock.set("13:15"); e.step()
    assert c not in dt["positions"] and dt["trades"][0]["why"] == "收盤前平倉" and e.book["cash"] == 100_000


def test_ex_dividend_does_not_trigger_stop(eng):
    e, b = eng, eng.book
    c = "2330"
    b["positions"][c] = dict(code=c, name="台積電", kind="swing", shares=100, entry=100, cost=10_000, stop=96, initial_stop=96, 
                             held=3, exit=None, atr=2, target=None, opened="2026-12-20", opened_at="", why="")
    b["cash"], b["last_close"], b["last_close_date"] = 90_000, {c: 100}, e.state["plan"]["asof"]
    e.state["plan"]["picks"] = []
    e.quotes.px[c], e.quotes.prev[c] = 95, 95
    e.step(); e.step()
    assert c in b["positions"] and b["positions"][c]["stop"] == pytest.approx(91.2) and b["cash"] == 90_500
    assert e.equity() == pytest.approx(100_000)


def test_commands_close_and_dashboard(eng):
    e = eng
    e.step(); e.step()
    e.bot.queue = ["/status", "/pause", "/advice", "/trades", "/help"]; e.commands()
    assert e.state["paused"] and len(e.bot.sent) >= 5
    e.clock.set("13:32"); e.close(); e.close()
    assert len(e.book["equity"]) == 1 and e.is_done(DAY, "close")
    e.bot.queue = ["/flat"]; e.commands()
    assert all(p["exit"] == "緊急煞車" for p in e.book["positions"].values())
    e.save()
    d = e.dashboard()
    assert d["accounts"]["swing"]["equity"] and d["accounts"]["daytrade"]["equity"] == 100_000 and not d["gate"]["passed"]
    assert E.Engine(e.cfg, quotes=e.quotes, bot=e.bot, clock=e.clock).book["cash"] == e.book["cash"]


def test_failed_live_login_never_falls_back_to_paper_trading(cfg, monkeypatch):
    monkeypatch.setattr(E.BK, "make", lambda *a: (_ for _ in ()).throw(RuntimeError("x")))
    e = E.Engine(cfg, quotes=FakeQuotes(Clock()), bot=FakeBot(), clock=Clock())
    assert e.mode == "live" and e.blocked()


def test_scheduler_survives_any_delay():
    at = lambda s: datetime.fromisoformat(s).replace(tzinfo=TW)
    ok = {"plan": {"x": 1}, "research": {"x": 1}, "done": {}}
    assert decide(ok, at("2026-12-24T08:12"))[0] == "session"
    assert decide(ok, at("2026-12-24T11:47"))[0] == "session"
    assert decide(ok, at("2026-12-24T14:00"))[0] == "close"
    assert decide(ok, at("2026-12-24T18:00")) == ("report", "2026-12-24")
    assert decide(ok, at("2026-12-25T01:30")) == ("report", "2026-12-24")
    assert decide(ok, at("2026-12-26T02:00")) == ("report", "2026-12-25")
    fin = ok | {"done": {"2026-12-25": ["report"], "2026-12-24": ["session", "close", "report"]}}
    assert decide(fin, at("2026-12-26T09:00"))[0] == "research"
    assert decide(fin, at("2026-12-24T12:00"))[0] == "idle"
    assert decide({}, at("2026-12-24T20:00"))[0] == "report"
    assert decide(fin, at("2026-12-23T19:00"))[0] == "report"
    wed = ok | {"done": {"2026-12-23": ["report"]}}
    assert decide(wed, at("2026-12-23T19:00")) == ("research", "2026-52-midweek")
    assert decide(wed, at("2026-12-24T02:00")) == ("research", "2026-52-midweek")


def test_engine_waits_for_the_open_instead_of_relying_on_the_scheduler():
    at = lambda s: datetime.fromisoformat(s).replace(tzinfo=TW)
    s = {"plan": {"x": 1}, "research": {"x": 1}, "holidays": {"2027-01-01": "元旦"},
         "done": {"2026-12-28": ["session", "close", "report"], "2026-12-31": ["report"], "2027-01-01": ["report"], "2027-01-04": ["report"],
                  "research": ["2026-53-weekend", "2026-53-midweek"]}}
    for t in ("2026-12-28T21:05", "2026-12-28T23:50", "2026-12-29T00:56", "2026-12-29T03:57", "2026-12-29T08:11", "2027-01-03T22:00"):
        assert decide(s, at(t))[0] == "wait", t
    assert decide(s, at("2026-12-29T08:12"))[0] == "session"
    for t in ("2026-12-28T20:30", "2026-12-31T22:00", "2027-01-01T03:00", "2027-01-01T22:00"):
        assert decide(s, at(t))[0] == "idle", t
    late = s | {"done": {}}
    assert decide(late, at("2026-12-29T00:56")) == ("report", "2026-12-28")       # unfinished work comes first


def test_wait_answers_commands_then_hands_over(eng, monkeypatch):
    from nexus import __main__ as M
    monkeypatch.setattr(M.time, "sleep", lambda s: setattr(eng.clock, "t", eng.clock.t + timedelta(minutes=1)))
    saved, eng.bot.queue = [], ["/pause"]
    eng.clock.set("07:50")
    assert M.wait(eng, lambda: saved.append(1), 9e18) == "handoff" and hm(eng.clock()) == "08:12"
    assert eng.state["paused"] and 1 <= len(saved) <= 2 and not eng.book["positions"]
    eng.clock.set("22:00")
    assert M.wait(eng, lambda: None, 0) == "handoff" and hm(eng.clock()) == "22:00"


def test_stop_sends_no_orders_until_resume(eng):
    e = eng
    e.step(); e.step()
    c = next(iter(e.book["positions"]))
    kinds = [m[0] for m in e.bot.sent]
    assert kinds.index("📡") < kinds.index("📤") < kinds.index("🔴")      # signal, order, fill
    e.bot.queue = ["/stop"]; e.commands()
    assert "不會" in e.bot.sent[-1]
    e.clock.set("09:02", "2026-12-25"); e.quotes.px[c] = e.book["positions"][c]["stop"] * 0.99
    n = len(e.book["fills"])
    e.step(); e.step(); assert len(e.book["fills"]) == n and e.blocked()
    e.bot.queue = ["/resume"]; e.commands(); e.step()
    assert c not in e.book["positions"]


def test_llm_used_once_premarket_and_never_intraday(eng, monkeypatch):
    calls, veto = [], []
    monkeypatch.setattr(E.ai, "premarket_veto", lambda *a: veto.append(hm(eng.clock())) or {})
    monkeypatch.setattr(E.ai, "write", lambda *a: calls.append(1))
    monkeypatch.setattr(E.time, "sleep", lambda s: setattr(eng.clock, "t", eng.clock.t + timedelta(minutes=2)))
    eng.clock.set("08:30")
    assert eng.session(lambda: None, 9e18) == "done" and not calls and veto == ["08:30"]
    assert eng.book["equity"][-1]["date"] == DAY and eng.is_done(DAY, "close")
    eng.clock.set("18:00"); eng.report(DAY)
    assert len(calls) == 1 and eng.state["diary"][0]["kind"] == "盤後覆盤" and not eng.state["diary"][0]["ai"]


def test_holiday_and_handoff(eng, monkeypatch):
    monkeypatch.setattr(E.time, "sleep", lambda s: setattr(eng.clock, "t", eng.clock.t + timedelta(minutes=2)))
    eng.clock.set("08:50"); eng.quotes.date = "2026-12-23"
    assert eng.session(lambda: None, 0) == "handoff"
    assert eng.session(lambda: None, 9e18) == "holiday" and eng.is_done(DAY, "report") and not eng.book["positions"]


def test_weekly_rotation(eng):
    e = eng
    e.step(); e.step(); held = set(e.book["positions"]); assert len(held) == 3
    e.clock.set("13:32"); e.close(); assert e.book["week"] == e.period()
    e.state["plan"]["picks"] = [r | {"veto": None} for r in e.state["plan"]["rank"][3:8]]
    e.clock.set("09:05", "2026-12-25"); e.step(); e.step(); assert set(e.book["positions"]) == held   # same week: no buys
    weak = sorted(held)[0]
    for r in e.state["plan"]["rank"]:
        r["ma60"] = r["close"] * .9
        r["score"] = 10 if r["code"] == weak else 90
    e.clock.set("09:05", "2026-12-28"); e.step(); e.step(); e.step()
    assert weak not in e.book["positions"] and len(e.book["positions"]) > 2 and e.book["trades"][0]["why"] == "輪動汰弱"


def test_stops_still_run_when_planning_fails(eng, monkeypatch):
    e = eng
    monkeypatch.setattr(e, "make_plan", lambda **k: (_ for _ in ()).throw(RuntimeError("no data")))
    monkeypatch.setattr(E.time, "sleep", lambda s: setattr(e.clock, "t", e.clock.t + timedelta(minutes=2)))
    e.clock.set("08:55")
    assert e.session(lambda: None, 9e18) == "done" and not e.book["positions"] and e.book["equity"]


def test_overnight_gap_counts_toward_today(cfg):
    from nexus.engine import Engine
    e = Engine(cfg)
    with e.using("swing"):
        b = e.book
        b["equity"] = [{"date": "2000-01-03", "equity": 100_000, "bench": None}]
        b["cash"] = 95_000                      # opened 5% lower than yesterday's close
        assert e.prev_equity() == 100_000 and e.account()["today"] == -5_000


def test_charts_keep_full_history_and_rewrite_after_split(cfg):
    import numpy as np
    import pandas as pd
    from nexus import store
    from nexus.engine import Engine
    e = Engine(cfg)
    px = np.linspace(50, 60, 700)
    d = pd.DataFrame({k: px for k in ("raw_open", "raw_high", "raw_low", "raw_close")} | {"volume": 1000.0}, index=pd.bdate_range("2020-01-01", periods=700))
    e.write_charts({"2330": d.iloc[:-1]})
    assert len(store.read("k_2330", None)["d"]) == 699 and len(store.read("daily", None)["2330"]["d"]) == 40
    e.write_charts({"2330": d})                 # same month: only the daily tail moves
    assert len(store.read("k_2330", None)["d"]) == 699 and store.read("daily", None)["2330"]["d"][-1] == str(d.index[-1].date())
    half = d.copy(); half[["raw_open", "raw_high", "raw_low", "raw_close"]] /= 2
    e.write_charts({"2330": half})
    assert store.read("k_2330", None)["c"][0] == 25


def test_new_bot_starts_from_its_own_messages(eng):
    e = eng
    seen = []
    e.bot.commands = lambda o: (seen.append(o) or [], 900)
    e.bot.id = "111"; e.commands(); e.commands()
    e.bot.id = "222"; e.commands()
    assert seen[-2:] == [900, 0]


def test_no_telegram_when_market_is_closed(eng):
    e = eng
    e.state["holidays"] = {"2026-12-25": "行憲紀念日"}
    e.clock.set("05:10", "2026-12-25"); e.bot.sent.clear()
    assert e.session(lambda: None, 0) == "holiday" and e.is_done("2026-12-25", "report")
    e.report("2026-12-25")
    e.quiet = not e.is_open(e.today)
    e.log("研究", "週末回測結果", True)
    assert e.quiet and not e.bot.sent and e.state["held"] == ["週末回測結果"]
    e.bot.queue = ["/pause"]; e.commands()                      # commands are still answered
    assert len(e.bot.sent) == 1 and e.quiet and e.state["paused"]
    assert not e.is_open("2026-12-26") and e.is_open("2026-12-28")


def test_held_messages_arrive_on_the_next_trading_day(eng):
    e = eng
    e.state["held"] = ["週末回測結果"]; e.bot.sent.clear(); e.clock.set("05:10", "2026-12-28")
    e.mark("2026-12-28", "premarket")
    assert e.session(lambda: None, 0) == "handoff"
    assert "週末回測結果" in e.bot.sent[0] and "held" not in e.state


def test_holiday_calendar_keeps_trading_days_open(monkeypatch):
    rows = [("1160101", "中華民國開國紀念日"), ("1160104", "國曆新年開始交易日"), ("1160201", "農曆春節前最後交易日"), ("1160202", "市場無交易，僅辦理結算交割作業。")]
    monkeypatch.setattr(feeds, "_open_data", lambda url: [{"Date": d, "Name": n} for d, n in rows])
    assert set(feeds.holidays()) == {"2027-01-01", "2027-02-02"}
