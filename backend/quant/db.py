"""SQLite connection + migration (WAL, STRICT tables, FK on)."""
from __future__ import annotations

import sqlite3
from pathlib import Path

SCHEMA_PATH = Path(__file__).with_name("schema.sql")
SCHEMA_VERSION = 2
CORE_TABLES = [
    "stocks_master", "daily_candidates", "ai_reviews",
    "active_positions", "position_events_log", "closed_trades_history",
]


def connect(path: str = ":memory:") -> sqlite3.Connection:
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")  # in-memory silently stays 'memory'
    return conn


def migrate(conn: sqlite3.Connection) -> int:
    ver = conn.execute("PRAGMA user_version").fetchone()[0]
    if ver < SCHEMA_VERSION:
        conn.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
        conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        conn.commit()
    return SCHEMA_VERSION


if __name__ == "__main__":
    import sys
    c = connect(sys.argv[1] if len(sys.argv) > 1 else "stock.db")
    print("schema version", migrate(c))
