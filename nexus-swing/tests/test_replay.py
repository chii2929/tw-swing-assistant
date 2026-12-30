import numpy as np
import pandas as pd
import pytest

from nexus import feeds, replay as R
from nexus.telegram import Bot
from test_engine import DAY, eng  # noqa: F401

PLAN = {"side": 1, "limit": 99, "stop": 97, "target": 103, "win": 3.5}        # fees 0.5 a share
SHORT = {"side": -1, "limit": 101, "stop": 103, "target": 97, "win": 3.5}


def day(*bars, last=100.0):
    rows = [list(b) for b in bars]
    c = rows[-1][3] if rows else last
    return np.array(rows + [[c] * 4] * (len(R.SLOTS) - len(rows)), float)


def one(plan, *bars):
    r = R.play(day(*bars)[None], plan)
    return int(r["how"][0]), float(r["net"][0])


def flip(b): return (200 - b[0], 200 - b[2], 200 - b[1], 200 - b[3])


@pytest.mark.parametrize("bars,want", [
    ([(100, 101, 99.5, 100)], (0, None)),                                       # never touched
    ([(100, 100, 98.5, 100), (100, 103, 100, 103)], (1, 3.5)),
    ([(100, 104, 98.5, 100)], (3, 0.5)),                                        # the high may have come before the fill
    ([(100, 100, 98.5, 99), (99, 104, 96, 100)], (2, -2.5)),                    # touches both: stop
    ([(100, 100, 98.5, 99), (95, 96, 95, 95)], (2, -4.5)),                      # gaps through the stop
    ([(98, 98.5, 98, 98.5), (98.5, 103, 98.5, 103)], (1, 4.5)),                 # opens below the limit: better fill
    ([(96, 100, 96, 100)], (0, None)),                                          # opens beyond the stop: no trade
    ([(100, 100, 96, 99)], (2, -2.5)),                                          # fill and stop in one bar
])
def test_a_resting_order_long_and_short(bars, want):
    for plan, b in ((PLAN, bars), (SHORT, [flip(x) for x in bars])):
        how, net = one(plan, *b)
        assert how == want[0] and (want[1] is None and net != net or net == pytest.approx(want[1]))


def fake(days=30, seed=1, start="2026-10-01"):
    rng, close, bars, closes = np.random.default_rng(seed), 100.0, [], {}
    for d in pd.bdate_range(start, periods=days + 1):
        for i, t in enumerate(R.SLOTS):
            o, c = close, close * (1 + rng.normal(0, .003))
            bars.append({"d": str(d.date()), "t": t, "o": o, "h": max(o, c) * 1.001, "l": min(o, c) * .999, "c": c, "v": 1})
            close = c
        closes[d] = close
    return bars, pd.Series(closes)


def test_sessions_rebuild_the_real_prices():
    bars, closes = fake()
    names, rel = R.sessions(bars, closes)
    assert len(names) == 30 and rel.shape == (30, 51, 4)                        # the first day has no close before it
    p = R.paths(rel[:1], closes.iloc[0])[0]
    assert np.allclose(p[:, 3], [b["c"] for b in bars[51:102]])
    thin = [b for b in bars if b["d"] != names[0] or b["t"] != "10:00"]
    assert (R.sessions(thin, closes)[1][0][R.SLOTS.index("10:00")] == 1).all()  # silent five minutes: unchanged


def test_odds_add_up_repeat_and_need_enough_days():
    bars, closes = fake()
    rel = R.sessions(bars, closes)[1]
    a = R.odds(rel, PLAN, 100, 3000)
    assert a == R.odds(rel, PLAN, 100, 3000) and a["target"] + a["stop"] + a["time"] == pytest.approx(1, abs=.001) and 0 < a["fill"] < 1
    assert -1.2 < a["avg"] < 0                                                  # a random walk loses about its costs
    assert R.odds(rel[:19], PLAN, 100) is None


def test_history_only_sees_the_days_before(monkeypatch):
    bars, closes = fake()
    names, rel = R.sessions(bars, closes)
    seen = []
    R.history(names, rel, pd.DataFrame({"raw_close": closes}), lambda past: seen.append(str(past.index[-1].date())))
    assert all(s < n for s, n in zip(seen, names)) and len(seen) == 30


def test_list_shows_odds_and_survives_without_them(eng, monkeypatch):  # noqa: F811
    e, bars = eng, fake(start=str(pd.Timestamp(DAY) - pd.Timedelta(days=60))[:10])
    c = e.day_candidates()[0]
    lv = e.state["apex"]["list"][c]
    k = lv["close"] / 100
    daily = pd.DataFrame({x: bars[1] * k for x in ("raw_open", "raw_high", "raw_low", "raw_close")})
    monkeypatch.setattr(feeds, "yahoo_chart", lambda code, *a: code if code == c else None)
    monkeypatch.setattr(feeds, "intraday_bars", lambda res, last=True: [b | {x: b[x] * k for x in "ohlc"} for b in bars[0]] if res else 1 / 0)
    before = [{x: r[x] for x in ("limit", "stop", "target")} for r in e.day_plan(c)]
    e.replay_plans({x: daily for x in e.day_candidates()})
    after = e.day_plan(c)
    assert before == [{x: r[x] for x in ("limit", "stop", "target")} for r in after]
    assert after[0]["odds"]["n"] == 10_000 and "past" in after[0]["odds"]
    text = e.day_list_text()
    assert text.count("平均每張") == 1 and "不划算" in text and all(e.state["apex"]["list"][x]["name"] in text for x in e.day_candidates())
    assert "odds" not in e.day_plan(e.day_candidates()[1])[0]


def test_long_messages_break_between_lines():
    b = Bot.__new__(Bot)
    text = "\n".join(f"{i} " + "x" * 90 for i in range(100))
    parts = b.parts(text)
    assert "\n".join(parts) == text and max(map(len, parts)) <= 4000 and len(b.parts("y" * 9000)) == 3
