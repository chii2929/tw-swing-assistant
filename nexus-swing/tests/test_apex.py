import sys
import types
from concurrent.futures import Future

import numpy as np
import pandas as pd
import pytest

from nexus import apex as A, backtest as B, feeds, trader
from nexus.broker import PaperBroker
from test_engine import eng  # noqa: F401
from test_sync import phone  # noqa: F401
from test_info import ready  # noqa: F401
from conftest import make_hist

COST = {"fee": 0.0004, "tax": 0.0015, "slip": 1}
LV = {"close": 50.0, "prev_high": 53.0, "prev_low": 48.5, "hi5": 53.0, "lo5": 48.0, "hi20": 53.0, "lo20": 47.0, "atr": 2.0, "avg_volume": 5e6}
CTX = {"regime": "bull", "index_ret": 0.002, "sector_ret": 0.005, "sector_up": 0.8}


def bars(rows, day="2026-12-24"):
    return [{"d": day, "t": f"{9 + i // 12:02d}:{i % 12 * 5:02d}", "o": o, "h": h, "l": l, "c": c, "v": v} for i, (o, h, l, c, v) in enumerate(rows)]


RETEST = [(50, 50.3, 49.9, 50.2, 5e5), (50.2, 50.4, 50.1, 50.3, 4e5), (50.3, 50.5, 50.2, 50.4, 4e5), (50.4, 50.95, 50.4, 50.9, 1.2e6), (50.6, 50.7, 50.45, 50.68, 3e5)]


def test_breakout_is_bought_only_on_the_retest(cfg):
    d = cfg["daytrade"]
    x = A.series(bars(RETEST))
    ids = lambda k, ctx=CTX: [s["id"] for s in A.evaluate(x, k, LV, d, COST, ctx)]
    assert "L01" not in ids(3) and "L01" in ids(4)                     # never on the breakout bar itself
    assert not ids(4, CTX | {"regime": "bear"}) and not ids(4, CTX | {"regime": "unknown"})
    s = next(s for s in A.evaluate(x, 4, LV, d, COST, CTX) if s["id"] == "L01")
    assert s["stop"] < 50.45 < s["entry"] < s["target"] <= 53 and s["rr"] < (s["target"] - s["entry"]) / s["risk"]


def test_short_is_the_mirror_of_long(cfg):
    m = [(100 - o, 100 - l, 100 - h, 100 - c, v) for o, h, l, c, v in RETEST]
    lv = LV | {"prev_high": 51.5, "prev_low": 47.0, "hi5": 52.0, "lo5": 47.0, "hi20": 53.0, "lo20": 47.0}
    ctx = {"regime": "bear", "index_ret": -0.002, "sector_ret": -0.005, "sector_up": 0.2}
    ev = lambda short: A.evaluate(A.series(bars(m)), 4, lv, cfg["daytrade"], COST, ctx, short)
    s = next(s for s in ev(True) if s["id"] == "S04")
    assert s["side"] == -1 and s["target"] < s["entry"] < s["stop"] and not ev(False)


def test_signals_use_no_later_bars(cfg):
    rng = np.random.default_rng(3)
    p = 50 * np.exp(np.cumsum(rng.normal(0, .004, 54)))
    b = bars([(a, max(a, c) * 1.002, min(a, c) * .998, c, 3e5) for a, c in zip(np.r_[50, p[:-1]], p)])
    full = A.series(b)
    for k in range(3, 54):
        for reg in ("range", "bull", "bear"):
            assert A.evaluate(full, k, LV, cfg["daytrade"], COST, CTX | {"regime": reg}) == A.evaluate(A.series(b[:k + 1]), k, LV, cfg["daytrade"], COST, CTX | {"regime": reg})
    h = {c: v for c, v in make_hist().items() if c.isdigit()}
    cut = {c: v.iloc[:-5] for c, v in h.items()}
    junk = {c: pd.concat([v.iloc[:-5], v.iloc[-5:] * 9]) for c, v in h.items()}
    assert A.prescreen(cut, {}, cfg["daytrade"], 1000) == A.prescreen(junk, {}, cfg["daytrade"], 1000, -6)


def test_size_follows_the_owners_daily_limit(cfg):
    d, s = cfg["daytrade"], {"risk": 0.3, "cost": 0.1, "entry": 30.0}          # one lot can lose 400
    size = lambda limit, dd=0.0, pnl=0.0, open_=0.0, cash=1e6: A.size(s, limit, d, dd, pnl, open_, cash)
    assert [size(x) for x in (900, 1000, 1600, 3200)] == [0, 1, 1, 2]         # a single lot may stretch to 41.7% of the limit, no further
    assert size(3200, pnl=-2900) == 0 and size(3200, open_=2600) == 0 and size(3200, dd=0.05) == 1 and size(3200, dd=0.08) == 0
    assert size(3200, cash=40_000) == 1


def test_trailing_never_loosens_and_dead_trades_time_out(cfg):
    d = cfg["daytrade"]
    x = A.series(bars([(50, 50.2, 49.9, 50.1, 1), (50.1, 51, 50, 50.9, 1), (50.9, 52, 50.8, 51.9, 1), (51.9, 51.9, 50.9, 51, 1)]))
    p = {"side": 1, "entry": 50.0, "stop": 49.5, "risk": 0.5, "trail": True}
    seen = []
    for k in range(4):
        assert A.on_bar(p, x, k, 0, d) is None
        seen.append(p["stop"])
    assert seen == sorted(seen) and seen[-1] > 49.5
    flat = A.series(bars([(50, 50.1, 49.9, 50.05, 1), (50.05, 50.1, 49.8, 49.85, 1)]))
    assert A.on_bar({"side": 1, "entry": 50.0, "stop": 49, "risk": 1.0, "trail": False}, flat, 1, 0, d) == "時間停損"


def test_backtest_trade_pays_costs_and_takes_the_stop_first(cfg):
    s = {"side": 1, "entry": 50.0, "stop": 49.0, "target": 52.0, "risk": 1.0, "trend": 0}
    rows = [(50, 50, 50, 50, 1), (50, 50.1, 49.9, 50, 1), (50, 53, 48, 52, 1), (52, 52, 52, 52, 1)]
    r = B.apex_trade(s, A.series(bars(rows)), 0, cfg["daytrade"], COST)
    assert r["why"] == "停損" and r["entry"] == 50.1 and r["exit"] < 49 and r["net"] < (r["exit"] - r["entry"]) / r["entry"]
    assert B.apex_trade(s, A.series(bars([rows[0], (50.6, 51, 50, 51, 1), rows[2]])), 0, cfg["daytrade"], COST) is None       # already ran away


def test_backtest_runs_on_real_shapes(cfg):
    daily = make_hist()
    days = [str(d.date()) for d in daily["0050"].index[-3:]]
    rng, intra = np.random.default_rng(0), {}
    for c in list(daily)[1:60]:
        intra[c] = []
        for d in days:
            p = daily[c]["raw_close"].iloc[-4] * np.exp(np.cumsum(rng.normal(0, .003, 54)))
            intra[c] += bars([(a, max(a, k) * 1.001, min(a, k) * .999, k, 1e5) for a, k in zip(np.r_[p[0], p[:-1]], p)], d)
    r = B.apex_test(intra, daily, cfg)
    assert r["days"] == 3 and {"trades", "win_rate", "avg_ret", "t_stat", "profit_factor", "log"} <= set(r)


# ---- engine ----

@pytest.fixture
def day(eng):  # noqa: F811
    e = eng
    e.state["plan"]["picks"] = []
    e.open_day(); e.poll()
    with e.using("daytrade"):
        e.open_day()
        yield e


def setup(e, side=1, **kw):
    c = e.day_candidates()[0]
    px = e.quotes.px[c] = 30.0
    e.poll()
    return dict(code=c, name="甲", id="L01" if side > 0 else "S04", side=side, entry=px, stop=px - side * .3, target=px + side * 1.2, risk=.3, cost=.1, rr=2.5, score=85, parts={}, trend=0,
                atr5=.2, pace=2.0, bar="09:30", sector_ret=.01) | kw


@pytest.mark.parametrize("side", [1, -1])
def test_both_directions_account_for_every_dollar(day, side):
    e = day
    e.set_day_loss(3000)
    s, b = setup(e, side), e.book
    assert e.day_open(s, "test")
    p = b["positions"][s["code"]]
    assert p["shares"] % 1000 == 0 and p["side"] == side and e.equity() < 100_000
    win = 30 + side * 1.3
    e.quotes.px[s["code"]] = win; e.clock.set("09:40"); e.poll(); e.manage_exits("09:40")
    t = b["trades"][0]
    assert t["why"] == "當沖停利" and not b["positions"] and t["pnl"] > 0
    assert b["cash"] - 100_000 == pytest.approx(t["pnl"], abs=1) and e.equity() == b["cash"]
    trades = e.state["judge"]["books"]["paper_dt"]["trades"]
    assert [x[2] for x in trades] == (["buy", "sell"] if side > 0 else ["sell", "buy"])
    assert not e.day_open(s, "again")                                   # one trade per stock and day
    assert e.dashboard()["trades"][0]["pnl"] == t["pnl"]


def test_short_stops_out_when_price_rises_and_is_flat_by_close(day):
    e = day
    e.set_day_loss(3000)
    s = setup(e, -1)
    assert e.day_open(s, "x")
    e.quotes.px[s["code"]] = 30.4; e.clock.set("09:41"); e.poll(); e.manage_exits("09:41")
    assert e.book["trades"][0]["why"] == "當沖停損" and e.book["trades"][0]["pnl"] < 0
    s = setup(e, -1, code=e.day_candidates()[1]); e.quotes.px[s["code"]] = 30.0; e.poll()
    e.state["apex"]["sector"][s["code"]] = "另一類"
    assert e.day_open(s, "x")
    e.clock.set("13:15"); e.poll(); e.manage_exits("13:15")
    assert e.book["trades"][0]["why"] == "收盤前平倉" and not e.book["positions"]


def test_daily_limit_closes_everything_and_stops(day):
    e = day
    e.set_day_loss(1000)
    s = setup(e)
    assert e.day_open(s, "x")
    e.book["positions"][s["code"]]["stop"] = 1                          # even with the stop gone, the day's limit holds
    e.quotes.px[s["code"]] = 28.5; e.clock.set("09:45"); e.poll()
    e.q[s["code"]]["delayed"] = True; e.day_guard(); assert not e.book["day"]["halted"]
    e.poll(); e.day_guard(); e.manage_exits("09:45")
    assert e.book["trades"][0]["why"] == "單日停損上限" and e.book["day"]["halted"] and e.blocked()
    assert not e.day_open(setup(e, code=e.day_candidates()[1]), "x")


def test_three_losses_in_a_row_pause_new_trades(day):
    e = day
    for _ in range(3):
        e.streak(-1)
    assert e.book["day"]["rest"] == "09:17" and not e.day_open(setup(e), "x")
    e.clock.set("09:18"); e.poll(); e.set_day_loss(3000)
    assert e.day_open(setup(e), "x")


def test_a_real_broker_never_shorts(day, monkeypatch):
    e = day
    e.set_day_loss(3000)
    sent = []
    monkeypatch.setattr(e, "broker", types.SimpleNamespace(live=True, label="真實", execute=lambda *a, **k: sent.append(a) or (0, 0.0)))
    e.state["research"]["daytrade"] = {"avg_ret": 1, "t_stat": 9}
    assert not e.day_open(setup(e, -1), "x") and not sent
    monkeypatch.setenv("ANTHROPIC_API_KEY", "k"); monkeypatch.setenv("CLAUDE_MODEL", "m")
    assert not e.claude_runs()                                          # and never asks a language model
    e.mode = "live"; assert not e.claude_runs()


def test_loss_limit_from_telegram_and_app_newest_wins(phone):  # noqa: F811
    e = phone
    assert e.day_risk()["auto"] and e.day_risk()["limit"] == 1200
    e.bot.queue = ["/risk 3,000"]; e.commands()
    assert e.day_risk() | {"auto": False, "limit": 3000, "per_trade": 750} == e.day_risk() and "3,000" in e.bot.sent[-1]
    e.bot.queue = ["/risk 90000", "/risk 5"]; e.commands(); assert e.day_risk()["limit"] == 3000
    now = e.clock().timestamp() * 1000
    e.edit({}, settings={"day_loss": {"amount": 5000, "at": now - 9e6}}); assert e.day_risk()["limit"] == 3000        # older than the Telegram change
    e.edit({}, settings={"day_loss": {"amount": 5000, "at": now + 1000}}); assert e.day_risk()["limit"] == 5000
    for bad in ({"amount": "9000", "at": now + 2000}, {"amount": 99_000, "at": now + 2000}, {"amount": True, "at": now + 3000}, {"amount": 9000, "at": now + 9e9}, 7):
        e.edit({}, settings={"day_loss": bad}); assert e.day_risk()["limit"] == 5000
    e.clock.set("09:20"); e.bot.queue = ["/risk auto"]; e.commands(); assert e.day_risk()["auto"]


def test_evening_list_needs_eligibility_and_skips_restricted(eng, monkeypatch):  # noqa: F811
    e, h = eng, {c: v for c, v in make_hist().items() if c.isdigit() and c != "0050"}
    listed = {c: {"name": c, "industry": str(i % 5)} for i, c in enumerate(h)}
    codes = list(h)
    e.cfg["daytrade"] |= {"min_turnover": 1, "min_watch_score": 0, "min_atr_pct": 0}
    monkeypatch.setattr(feeds, "day_tradable", lambda: {c: i % 2 == 0 for i, c in enumerate(codes[:60])})
    e.make_apex(h, listed, {codes[0]: "處置"})
    got = e.state["apex"]["list"]
    assert got and set(got) <= set(codes[1:60]) and all(r["short_ok"] == (codes.index(c) % 2 == 0) for c, r in got.items()) and all(r["close"] <= 90 for r in got.values())
    e.state["plan"]["asof"] = "2099-01-01"; assert not e.day_candidates()               # an old list never trades
    monkeypatch.setattr(feeds, "day_tradable", lambda: 1 / 0)
    e.make_apex(h, listed, {}); assert not e.day_candidates()


# ---- Claude as the paper trader ----

class Now:
    """Runs the question at once; `answer` is what Claude replies."""
    def __init__(self, answer): self.answer, self.asked = answer, []
    def submit(self, fn, data, timeout):
        self.asked.append(data)
        f = Future()
        try: f.set_result((self.answer(data), 10))
        except Exception as ex: f.set_exception(ex)
        return f


@pytest.fixture
def pilot(eng, monkeypatch):  # noqa: F811
    monkeypatch.setenv("ANTHROPIC_API_KEY", "k"); monkeypatch.setenv("CLAUDE_MODEL", "m")
    e = eng
    e.state["plan"]["picks"] = []
    e.set_day_loss(3000); e.open_day(); e.poll()
    with e.using("daytrade"):
        e.open_day()
        yield e


def reply(enter=(), exit_=()):
    return {"market_view": "偏多", "confidence": "low", "enter": [dict(code=c, setup=s, reason="量價配合") for c, s in enter], "exit": [dict(code=c, reason="理由消失") for c in exit_]}


def test_claude_chooses_and_the_program_sizes(pilot, monkeypatch):
    e, s = pilot, setup(pilot)
    c = s["code"]
    assert e.book["day"]["claude"] and e.rule() == 5
    monkeypatch.setattr(e, "day_setups", lambda cur: [s])
    e.trader.pool = Now(lambda d: reply([(c, "L01"), ("9999", "L01")]))
    e.clock.set("09:30"); e.poll(); e.day_step("09:30"); assert not e.book["positions"]
    e.clock.set("09:31"); e.poll(); e.day_step("09:31")
    p = e.book["positions"]
    assert list(p) == [c] and p[c]["stop"] == 29.7 and "Claude" in p[c]["why"] and e.state["claude"]["calls"] == 1
    assert e.trader.pool.asked[0]["候選"][0]["code"] == c
    monkeypatch.setattr(e, "day_setups", lambda cur: [])
    e.trader.pool.answer = lambda d: reply(exit_=[c])
    e.clock.set("09:45"); e.poll(); e.day_step("09:45"); e.clock.set("09:46"); e.poll(); e.day_step("09:46"); e.manage_exits("09:46")
    assert not p and e.book["trades"][0]["why"].startswith("Claude 提早出場")


def test_no_answer_wrong_answer_or_late_answer_opens_nothing(pilot, monkeypatch):
    e, s = pilot, setup(pilot)
    monkeypatch.setattr(e, "day_setups", lambda cur: [s])
    for i, answer in enumerate((lambda d: 1 / 0, lambda d: reply([(s["code"], "S01")]), lambda d: reply(), lambda d: reply([(s["code"], "L01")]))):
        e.trader.pool = Now(answer)
        m = 20 + 5 * i
        e.clock.set(f"09:{m}"); e.poll(); e.day_step(f"09:{m}")
        e.clock.set(f"09:{m + (3 if i == 3 else 1)}"); e.poll(); e.day_step("x")              # the last one is right but too late
        assert not e.book["positions"]
    monkeypatch.delenv("ANTHROPIC_API_KEY")
    e.clock.set("09:50"); e.poll(); e.day_step("09:50"); assert not e.trader.job and not e.book["positions"]
    e.state["claude_day"] = True; e.clock.set("09:02", "2026-12-25"); e.open_day()
    assert e.book["day"]["claude"]                                      # its record never falls back to the fixed rules


def test_daily_call_cap(pilot, monkeypatch):
    e, s = pilot, setup(pilot)
    monkeypatch.setattr(e, "day_setups", lambda cur: [s])
    e.cfg["claude"]["max_calls_per_day"] = 2
    e.trader.pool = Now(lambda d: reply())
    for m in range(20, 50, 5):
        e.clock.set(f"09:{m}"); e.poll(); e.day_step(f"09:{m}")
    assert len(e.trader.pool.asked) == 2


def test_without_a_key_the_fixed_rules_need_80(day, monkeypatch):
    e = day
    e.set_day_loss(3000)
    s = setup(e, score=79)
    monkeypatch.setattr(e, "day_setups", lambda cur: [s])
    e.clock.set("09:30"); e.poll(); e.day_step("09:30"); assert not e.book["positions"] and e.rule() == 4
    s["score"] = 80
    e.day_step("09:30"); assert not e.book["positions"]                 # once per bar
    e.clock.set("09:35"); e.poll(); e.day_step("09:35"); assert e.book["positions"]


def test_refused_setups_are_scored_too(day):
    e = day
    s = setup(e)
    e.bars[s["code"]] = bars([(30, 30, 30, 30, 1)] * 7 + [(30, 31.5, 30, 31.4, 1)] * 5)
    e.state["choices"] = [{"day": e.today, "code": s["code"], "took": False, "s": s}]
    e.score_choices()
    assert e.state["choices"][0]["ret"] > 0.02 and "放棄的：1 筆" in e.state["journal"][0]["text"]


def test_request_to_claude(monkeypatch):
    got = {}
    class Client:
        def __init__(self, **k): self.messages = types.SimpleNamespace(parse=self.parse)
        def parse(self, **k):
            got.update(k)
            return types.SimpleNamespace(stop_reason=got.get("stop", "end_turn"), parsed_output=k["output_format"](**reply([("1", "L01")])), usage=types.SimpleNamespace(input_tokens=3, output_tokens=4))
    monkeypatch.setitem(sys.modules, "anthropic", types.SimpleNamespace(Anthropic=Client))
    monkeypatch.setenv("CLAUDE_MODEL", "m")
    out, n = trader.ask({"候選": []}, 60)
    assert n == 7 and out["enter"][0]["code"] == "1" and got["model"] == "m" and "temperature" not in got
    got["stop"] = "refusal"
    with pytest.raises(RuntimeError):
        trader.ask({}, 60)


def test_paper_broker_is_what_the_fixture_uses(eng):  # noqa: F811
    assert isinstance(eng.broker, PaperBroker)


def test_morning_rebuilds_a_missing_candidate_list(eng, monkeypatch):  # noqa: F811
    """The first morning after an upgrade has last night's scan but no APEX list yet."""
    e, asof, made = eng, eng.state["plan"]["asof"], []
    e.state["scan"], e.state["apex"] = {"asof": asof}, None
    monkeypatch.setattr(e, "make_plan", lambda premarket=False: None)
    monkeypatch.setattr(e, "make_scan", lambda: made.append(1))
    monkeypatch.setattr(e, "make_info", lambda: None)
    e.clock.set("08:12")
    assert e.session(lambda: None, 0) == "handoff" and made


@pytest.mark.parametrize("side", [1, -1])
def test_reference_plan_keeps_its_promises(cfg, side):
    d = cfg["daytrade"]
    for close, atr in ((12.3, .6), (30.0, 1.2), (88.0, 4.0)):
        lv = {"close": close, "prev_high": close * 1.02, "prev_low": close * .985, "hi5": close * 1.05, "lo5": close * .95, "hi20": close * 1.08, "lo20": close * .9, "atr": atr}
        r = A.reference(lv, side, d, COST)
        assert r and side * (r["target"] - r["limit"]) > 0 < side * (r["limit"] - r["stop"]) <= close * .021 + .1
        assert side * (r["limit"] - close) <= 0 and r["rr"] >= 1.8                              # never worse than the close; rounding to a tick costs a little
        assert r["win"] < side * (r["target"] - r["limit"]) * 1000 and r["loss"] > side * (r["limit"] - r["stop"]) * 1000


def test_list_is_sent_and_shown(eng):  # noqa: F811
    e = eng
    e.bot.queue = ["/day"]; e.commands()
    text, rows = e.bot.sent[-1], e.dashboard()["daytrade_watch"]
    assert all(r["name"] in text and r["plan"] and r["plan"][0]["side"] == 1 for r in rows) and "停利" in text and "不是預掛單" in text and "做多" in text
    c = rows[0]["code"]
    lv = e.state["apex"]["list"][c]
    lv["side"] = -1; assert [r["side"] for r in e.day_plan(c)] == [-1] and "放空" in e.day_list_text()
    assert [r["side"] for r in e.day_plan(c, both=True)] == [1, -1]
    lv["short_ok"] = False; assert [r["side"] for r in e.day_plan(c, both=True)] == [1]


def test_waiting_engine_retries_a_failed_list(eng, monkeypatch):  # noqa: F811
    from nexus import __main__ as M
    e, good, tries = eng, eng.state["apex"], []
    e.state["apex"] = None
    monkeypatch.setattr(e, "make_plan", lambda: None)
    monkeypatch.setattr(e, "make_scan", lambda: tries.append(1) or len(tries) > 1 and e.state.update(apex=good, multi={"asof": good["asof"], "picks": [], "shorts": [], "held": {}}))
    monkeypatch.setattr(e, "make_info", lambda: None)
    now = [0.0]
    monkeypatch.setattr(M.time, "time", lambda: 1e6 + now[0])
    monkeypatch.setattr(M.time, "sleep", lambda s: now.__setitem__(0, now[0] + 300))
    e.clock.set("23:00")
    M.wait(e, lambda: None, 1e6 + 6000)
    assert len(tries) == 2 and sum("當沖初篩" in t for t in e.bot.sent) == 1 and any("長短線" in t for t in e.bot.sent)


def test_list_without_odds_is_redone_and_never_resent_when_that_fails(eng, monkeypatch):  # noqa: F811
    e = eng
    e.state["multi"] = {"asof": e.state["apex"]["asof"], "picks": [], "shorts": [], "held": {}}
    for f in ("make_plan", "make_scan", "make_info"):
        monkeypatch.setattr(e, f, lambda: None)
    e.clock.set("23:00")
    e.state["apex"]["v"] = 1
    assert e.lists_ready() and not e.prepare_list() and not e.bot.sent                         # the new scan failed
    monkeypatch.setattr(e, "make_scan", lambda: e.replay_plans({}))
    monkeypatch.setattr(feeds, "yahoo_chart", lambda *a: None)
    assert e.prepare_list() and e.bot.sent and not e.prepare_list()


def test_exchange_sites_are_asked_again(monkeypatch):
    import requests
    codes, slept = [525, 522, 200], []
    def get(*a, **k):
        r = requests.Response(); r.status_code = codes.pop(0); r._content = b"[1]"; return r
    monkeypatch.setattr(feeds.requests, "get", get); monkeypatch.setattr(feeds.time, "sleep", slept.append)
    assert feeds._open_data("x") == [1] and len(slept) == 2
    codes[:] = [404]
    with pytest.raises(requests.HTTPError):
        feeds._open_data("x")
    codes[:] = [525] * 4
    with pytest.raises(requests.HTTPError):
        feeds._open_data("x")
