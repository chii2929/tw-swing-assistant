import sqlite3

import pytest

from quant.db import CORE_TABLES, connect, migrate
from quant.mock import make_universe
from quant.pipeline import run_screen, save_screen_output
from quant.sizing import Held, gap_ok, initial_stop, plan_entry


def test_initial_stop_golden(cfg):
    assert initial_stop(100, 2, 98, 97, cfg) == 97  # max(96, min(98,97)=97)
    assert initial_stop(100, 1, 98, 97, cfg) == 98  # max(98, 97)


def test_gap_rule(cfg):
    assert gap_ok(100, 101, 2, cfg)       # limit 101
    assert not gap_ok(100, 101.01, 2, cfg)


@pytest.mark.parametrize("entry,stop,shares", [
    (100, 95, 300),   # risk 300 == cap 300
    (100, 98, 300),   # capped by 30% position
    (100, 90, 150),   # capped by 1.5% risk
])
def test_sizing_golden(cfg, entry, stop, shares):
    p = plan_entry("A", "x", entry, stop, [], None, cfg)
    assert p.approved and p.shares == shares
    assert p.risk_amount <= cfg.capital * cfg.risk.max_risk_per_trade


def test_constraints(cfg):
    assert plan_entry("A", "x", 100, 100, [], None, cfg).reason == "invalid_stop"
    four = [Held(str(i), f"s{i}", 1000) for i in range(4)]
    assert plan_entry("Z", "new", 100, 95, four, None, cfg).reason == "max_positions"
    two = [Held("1", "x", 1000), Held("2", "x", 1000)]
    assert plan_entry("Z", "x", 100, 95, two, None, cfg).reason == "max_per_industry"
    assert plan_entry("1", "y", 100, 95, two, None, cfg).reason == "already_held"


def test_cash_limits_size(cfg):
    p = plan_entry("A", "x", 100, 95, [], 10_000, cfg)
    assert p.approved and p.cost <= 10_000 and p.shares < 300
    assert plan_entry("A", "x", 100, 95, [], 50, cfg).reason == "insufficient_size"


def test_db_schema_strict():
    conn = connect()
    assert migrate(conn) == 2
    names = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert set(CORE_TABLES) <= names
    with pytest.raises(sqlite3.IntegrityError):  # STRICT: text into INTEGER column
        conn.execute("INSERT INTO stocks_master(code,name,industry,is_disposition,updated_at)"
                     " VALUES('1','a','b','abc','t')")


def test_db_wal_on_file(tmp_path):
    conn = connect(str(tmp_path / "t.db"))
    assert conn.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
    migrate(conn)


def test_db_stop_cannot_move_down():
    conn = connect()
    migrate(conn)
    conn.execute("INSERT INTO stocks_master VALUES('1','a','b','TWSE',0,NULL,'t')")
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("INSERT INTO active_positions(code,entry_date,entry_price,shares,"
                     "initial_shares,initial_stop,current_stop,highest_price)"
                     " VALUES('1','d',100,10,10,95,90,100)")


def test_pipeline_end_to_end_and_db_idempotent(cfg):
    u = make_universe()
    out = run_screen(u, cfg)
    codes = {r.code for r, _ in out.candidates}
    assert {"3000", "3001", "3002"} <= codes
    assert all(p.approved for r, p in out.candidates if r.code in {"3000", "3001", "3002"})
    assert out.funnel[0] == ("universe", 33)

    conn = connect()
    migrate(conn)
    save_screen_output(conn, u, out, cfg)
    save_screen_output(conn, u, out, cfg)  # idempotent re-run
    n_master = conn.execute("SELECT COUNT(*) FROM stocks_master").fetchone()[0]
    n_cands = conn.execute("SELECT COUNT(*) FROM daily_candidates WHERE is_near_miss=0").fetchone()[0]
    assert n_master == 33
    assert n_cands == len(out.candidates)


def test_pipeline_bear_market_blocks_entries(cfg):
    u = make_universe()
    idx = u.index.copy()
    idx["close"] = [20000 - 40 * i for i in range(len(idx))]
    u.index = idx
    out = run_screen(u, cfg)
    assert out.market.bear and out.candidates == []
