from datetime import timedelta

import pytest

from nexus.telegram import MENU, Bot, Command
from test_engine import eng  # noqa: F401


def say(e, text, ago=0):
    c = Command(text); c.at = e.clock().timestamp() - ago
    e.bot.sent.clear(); e.bot.queue = [c]; e.commands()
    return e.bot.sent


def bought(e):
    e.step(); e.step()
    return next(iter(e.book["positions"]))


@pytest.mark.parametrize("cmd", ["/stop", "/flat"])
def test_dangerous_commands_wait_for_a_confirmation(eng, cmd):  # noqa: F811
    e = eng
    bought(e)
    n = len(e.book["positions"])
    assert "/confirm" in say(e, cmd)[-1] and not e.state["stopped"] and not e.state["paused"] and len(e.book["positions"]) == n
    e.clock.t += timedelta(minutes=11)
    assert "沒有執行" in say(e, "/confirm")[-1] and not e.state["stopped"] and not e.state["paused"]
    say(e, cmd); say(e, "/pause"); assert "沒有執行" in say(e, "/confirm")[-1] and not e.state["stopped"]      # a milder choice withdraws it
    say(e, "/resume"); say(e, cmd); say(e, "/confirm")
    assert e.state["stopped" if cmd == "/stop" else "paused"] and "confirm" not in e.state
    assert "沒有執行" in say(e, "/confirm")[-1]


def test_a_confirmation_counts_from_when_it_was_sent(eng):  # noqa: F811
    say(eng, "/stop")
    eng.clock.t += timedelta(minutes=30)
    say(eng, "/confirm", ago=25 * 60)                 # sent in time, read late
    assert eng.state["stopped"]


def test_late_commands_are_acknowledged(eng):  # noqa: F811
    assert "📨" in say(eng, "/pause", ago=1800)[0] and eng.state["paused"]
    assert not any("📨" in m for m in say(eng, "/resume", ago=20))


def test_unfilled_order_is_reported_once_and_only_if_it_stays_open(eng, monkeypatch):  # noqa: F811
    e = eng
    c = bought(e)
    p = e.book["positions"][c]
    e.clock.set("09:02", "2026-12-25"); e.quotes.px[c] = p["stop"] * 0.99
    real = type(e.desk).execute
    monkeypatch.setattr(type(e.desk), "execute", lambda *a, **k: (0, 0.0))
    e.bot.sent.clear(); e.step(); e.step()
    assert c in e.book["positions"] and not any("還沒成交" in m for m in e.bot.sent)
    for _ in range(3):
        e.clock.t += timedelta(seconds=61); e.quotes.px[c] = p["stop"] * 0.99; e.step()
    assert sum("還沒成交" in m and c in m for m in e.bot.sent) == 1
    monkeypatch.setattr(type(e.desk), "execute", real)
    e.step()
    done = [m for m in e.bot.sent if c in m and "❌ 賠" in m]
    assert c not in e.book["positions"] and len(done) == 1 and "🟢" not in done[0]


def test_status_is_one_line_per_holding(eng):  # noqa: F811
    e = eng
    c = bought(e)
    text = say(e, "/status")[-1]
    row = [x for x in text.split("\n") if c in x]
    assert len(row) == 1 and "停損" in row[0] and text.count("<b>【") == 4 and "\n\n<b>【當沖】" in text


def test_health_and_next_event(eng, monkeypatch):  # noqa: F811
    e = eng
    c = bought(e)
    assert e.dashboard()["health"]["quotes"] == "ok" and e.dashboard()["next"]["what"] == "當沖全部平倉"
    monkeypatch.setattr(e.quotes, "get", lambda *a: {})
    for _ in range(12):
        e.clock.t += timedelta(seconds=20); e.poll()
    h = e.health()
    assert h["quotes"] == "down" and c in h["blind"] and h["reason"] and h["open"]
    e.clock.set("20:00", "2026-12-25")                 # Friday evening: next is Monday
    assert e.health()["quotes"] == "idle" and e.next_event() == {"at": "2026-12-28 08:12", "what": "當沖名單定案"}


def test_short_run_stays_for_the_answer(eng, monkeypatch):  # noqa: F811
    from nexus import __main__ as M, engine as E
    e = eng
    monkeypatch.setattr(E, "Engine", lambda cfg: e)
    monkeypatch.setattr(e, "refresh_holidays", lambda: None)
    monkeypatch.setattr(M.time, "sleep", lambda s: e.bot.queue.append("/confirm"))
    e.bot.queue = ["/stop"]
    assert M.run_phase("idle", e.today) == "done" and e.state["stopped"]


def test_menu_is_set_once_and_commands_carry_their_time(eng, monkeypatch):  # noqa: F811
    eng.commands(); eng.commands()
    assert eng.bot.menus == 1 and all(k.islower() and len(v) <= 256 for k, v in MENU.items())
    b = Bot(); b.token = b.chat = "1"
    monkeypatch.setattr(b, "_call", lambda m, **k: {"ok": True, "result": [{"update_id": 5, "message": {"chat": {"id": 1}, "date": 99, "text": "/Stop@x now"}}]})
    (c,), off = b.commands(0)
    assert c == "/stop now" and c.at == 99 and off == 6 and b.menu()
