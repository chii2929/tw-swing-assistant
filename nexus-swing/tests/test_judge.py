import csv
import io
import json
from datetime import datetime

import pyrage

from nexus import judge
from nexus.market import TW
from test_engine import eng  # noqa: F401


def rows(b): return list(csv.DictReader(io.StringIO(b.decode())))


def test_ledger_matches_the_spec(eng, cfg, monkeypatch, tmp_path):
    e, picks = eng, eng.state["plan"]["picks"]
    c = picks[0]["code"]
    e.open_day(); e.poll()
    e.swing_entries()
    bought = [f for f in e.book["fills"]]
    assert bought and e.sell(c, "test")
    e.close_day("2026-12-24", {}, None)
    assert judge.files(e.state, cfg) == {}                      # one day only: no end date after the start yet
    e.clock.set("14:00", "2026-12-25"); e.close_day("2026-12-25", {}, None)
    f = judge.files(e.state, cfg)
    meta, tr, nav = json.loads(f["nexus-swing/meta.json"]), rows(f["nexus-swing/trades.csv"]), rows(f["nexus-swing/nav.csv"])
    assert (meta["start_date"], meta["end_date"], meta["initial_capital"]) == ("2026-12-24", "2026-12-25", 100000)
    assert [t["side"] for t in tr] == ["buy"] * len(bought) + ["sell"] and tr == sorted(tr, key=lambda t: t["timestamp"])
    assert tr[0]["timestamp"] == "2026-12-24T09:02:00+08:00" and tr[0]["code"] == bought[-1]["code"]
    assert [n["date"] for n in nav] == ["2026-12-24", "2026-12-25"] and float(nav[-1]["cash"]) == round(e.book["cash"], 2)

    me = pyrage.x25519.Identity.generate()
    monkeypatch.setitem(cfg["judge"], "recipient", str(me.to_public()))
    assert judge.export(e.state, cfg) == 0                      # not configured on this host: nothing is written
    monkeypatch.setenv("JUDGE_DIR", str(tmp_path / "out"))
    assert judge.export(e.state, cfg) == len(f)
    on_disk = [p for p in (tmp_path / "out").rglob("*") if p.is_file()]
    assert all(p.suffix == ".age" for p in on_disk)
    assert pyrage.decrypt((tmp_path / "out/nexus-swing/trades.csv.age").read_bytes(), [me]) == f["nexus-swing/trades.csv"]


def test_ledger_never_starts_midway_and_skips_other_accounts():
    fresh = {"positions": {}, "fills": [], "cash": 5, "initial": 5}
    assert judge.ledger({}, "paper", fresh | {"cash": 4}, "d") is None
    assert judge.ledger({}, "live", fresh, "d") is None and judge.ledger({}, "live_dt", fresh, "d") is None
    assert all(judge.ledger({}, k, fresh, "d")["start"] == "d" for k in ("paper", "paper_scan", "paper_dt"))


def test_due_once_between_friday_report_and_saturday_noon():
    at = lambda s: datetime.fromisoformat(s).replace(tzinfo=TW)
    done = {"done": {"2027-01-08": ["report"]}}
    assert judge.due({}, at("2027-01-08T18:00")) is None and judge.due(done, at("2027-01-07T18:00")) is None
    week = judge.due(done, at("2027-01-08T18:00"))
    assert week and judge.due({}, at("2027-01-09T11:00")) == week and judge.due({}, at("2027-01-09T12:00")) is None
    assert judge.due({"done": {"judge": [week]}}, at("2027-01-09T11:00")) is None


def test_the_real_recipient_key_is_valid(cfg):
    assert pyrage.encrypt(b"x", [pyrage.x25519.Recipient.from_str(cfg["judge"]["recipient"])])


def test_no_round_trip_inside_one_minute(eng):
    e = eng
    c = next(iter(e.quotes.px))
    e.open_day(); e.poll()
    with e.using("daytrade"):
        e.open_day()
        e.book["positions"][c] = dict(code=c, name=c, kind="daytrade", shares=1000, entry=10, cost=10000, stop=1e9, initial_stop=1e9, held=0, exit=None, atr=1,
                                      target=None, opened=e.today, opened_at="09:02:10", why="")
        e.manage_exits("09:02")
        assert c in e.book["positions"]
        e.clock.set("09:03"); e.manage_exits("09:03")
        assert c not in e.book["positions"]


def test_new_day_trade_rule_closes_the_old_record_and_opens_a_new_one(cfg):
    old = {"start": "2026-12-28", "initial": 100000, "trades": [["2026-12-28T10:01:00+08:00", "1", "buy", 1000, 21.25]], "nav": [["2026-12-28", 99000, 99000], ["2026-12-29", 98000, 98000]]}
    state = {"judge": {"books": {"paper_dt": old}}}
    book = {"positions": {"1": {}}, "fills": [1], "cash": 98000.123, "initial": 100000}
    assert judge.ledger(state, "paper_dt", book, "2026-12-30", 2) is old               # never while a position is open
    new = judge.ledger(state, "paper_dt", book | {"positions": {}}, "2026-12-30", 2)
    assert new["trades"] == [] and new["initial"] == 98000.12 and new["start"] == "2026-12-30"
    assert judge.ledger(state, "paper_dt", book | {"positions": {}}, "2026-12-31", 2) is new
    new["nav"] += [["2026-12-30", 98000.12, 98000.12], ["2026-12-31", 98000.12, 98000.12]]
    claude = judge.ledger(state, "paper_dt", book | {"positions": {}}, "2027-01-04", 3)
    claude["nav"] += [["2027-01-04", 98000.12, 98000.12], ["2027-01-05", 98000.12, 98000.12]]
    f = judge.files(state, cfg)
    assert {p.split("/")[0] for p in f} == {"nexus-daytrade", "nexus-daytrade-2", "nexus-daytrade-3"}
    assert len(rows(f["nexus-daytrade/trades.csv"])) == 1 and rows(f["nexus-daytrade-2/trades.csv"]) == []
    assert json.loads(f["nexus-daytrade/meta.json"])["end_date"] == "2026-12-29" and json.loads(f["nexus-daytrade-2/meta.json"])["initial_capital"] == 98000.12
