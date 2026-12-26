import base64

import pytest

from nexus import store, sync
from test_engine import eng  # noqa: F401
from test_info import ready  # noqa: F401


@pytest.fixture
def phone(ready, monkeypatch):
    monkeypatch.setenv("NEXUS_PASSPHRASE", "correct horse battery")
    monkeypatch.setenv("GIST_SYNC_TOKEN", "t")
    ready.gist = None

    def get(url, params=None, timeout=0, headers=None):
        body = [] if ready.gist is None else [{"id": "g1", "updated_at": "2026-12-26T00:00:00Z", "files": {sync.FILE: {}}}]
        if url.endswith("g1"):
            body = {"files": {sync.FILE: {"content": base64.b64encode(ready.gist).decode()}}}
        return type("R", (), {"status_code": ready.status, "json": lambda s: body})()
    ready.status = 200
    monkeypatch.setattr(sync.requests, "get", get)

    def edit(watch, **more):
        ready.gist = store.seal({"kind": sync.KIND, "v": 1, "at": 1, "watch": watch, **more})
        ready._synced = 0
        ready.commands()
    ready.edit, ready.ms = edit, int(ready.clock().timestamp() * 1000)
    return ready


def test_app_edits_reach_the_engine_and_newest_wins(phone):
    e = phone
    e.edit({"6000": {"on": True, "at": e.ms}, "00685L": {"on": True, "at": e.ms}, "bad;code": {"on": True, "at": e.ms}, "2330": "x"})
    assert e.state["watch"] == ["6000", "00685L"] and [w["code"] for w in e.dashboard()["watchlist"]] == ["6000", "00685L"]
    e.clock.set("09:10"); e.bot.queue = ["/unwatch 6000"]; e.commands()
    e.edit({"6000": {"on": True, "at": e.ms}, "00685L": {"on": True, "at": e.ms}})             # an old phone copy must not undo Telegram
    assert e.state["watch"] == ["00685L"]
    e.edit({"6000": {"on": True, "at": e.ms + 600_000}}); assert e.state["watch"] == ["00685L", "6000"]
    e.edit({"6000": {"on": False, "at": e.ms + 9e12}}); assert "6000" in e.state["watch"]      # a clock far in the future is ignored


def test_sync_cannot_trade_or_change_anything_else(phone):
    e = phone
    e.state["paused"] = True
    before = {k: v for k, v in e.state.items() if k not in ("watch", "watch_at", "watch_rows", "sync_at", "charts")}
    e.edit({}, paused=False, params={"atr_stop": 99}, commands=["/resume"], settings={"fugle": "SECRET"})
    assert {k: v for k, v in e.state.items() if k in before} == before and "SECRET" not in str(e.dashboard()) + str(e.state)


def test_forged_or_failed_sync_is_ignored_and_reported_once(phone):
    e = phone
    e.edit({"6000": {"on": True, "at": e.ms}})
    n = len(e.bot.sent)
    for blob in (b"NX1" + b"0" * 60, store.seal({"watch": {}})):
        e.gist = blob
        for _ in range(2):
            e._synced = 0; e.commands()
    assert e.state["watch"] == ["6000"] and len(e.bot.sent) == n + 2
    e.status = 401; e._synced = 0; e.commands()
    assert "GIST_SYNC_TOKEN" in e.dashboard()["sync"]["error"]


def test_no_token_means_no_request(ready, monkeypatch):
    monkeypatch.delenv("GIST_SYNC_TOKEN", raising=False)
    ready.commands()
    assert ready.dashboard()["sync"] == {"at": None, "error": None}
