-- SQLite STRICT schema. Applied by quant/db.py (PRAGMA user_version tracks version).

CREATE TABLE IF NOT EXISTS stocks_master (
    code            TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    industry        TEXT NOT NULL,
    market          TEXT NOT NULL DEFAULT 'TWSE',
    is_disposition  INTEGER NOT NULL DEFAULT 0 CHECK (is_disposition IN (0,1)),
    disposition_end TEXT,
    updated_at      TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS daily_candidates (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    trade_date       TEXT NOT NULL,
    code             TEXT NOT NULL REFERENCES stocks_master(code),
    close            REAL NOT NULL,
    atr14            REAL NOT NULL,
    stop_price       REAL NOT NULL,
    suggested_shares INTEGER NOT NULL,
    risk_amount      REAL NOT NULL,
    ex_div_flag      INTEGER NOT NULL DEFAULT 0 CHECK (ex_div_flag IN (0,1)),
    is_near_miss     INTEGER NOT NULL DEFAULT 0 CHECK (is_near_miss IN (0,1)),
    failed_checks    TEXT NOT NULL DEFAULT '[]',
    metrics_json     TEXT NOT NULL DEFAULT '{}',
    UNIQUE (trade_date, code)
) STRICT;

CREATE TABLE IF NOT EXISTS ai_reviews (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    trade_date            TEXT NOT NULL,
    code                  TEXT NOT NULL REFERENCES stocks_master(code),
    verdict               TEXT NOT NULL CHECK (verdict IN ('BUY','WATCH','REJECT')),
    is_disposition        INTEGER NOT NULL DEFAULT 0 CHECK (is_disposition IN (0,1)),
    revenue_inflation_risk INTEGER NOT NULL DEFAULT 0 CHECK (revenue_inflation_risk IN (0,1)),
    one_off_gain_risk     INTEGER NOT NULL DEFAULT 0 CHECK (one_off_gain_risk IN (0,1)),
    bearish_event_risk    INTEGER NOT NULL DEFAULT 0 CHECK (bearish_event_risk IN (0,1)),
    summary               TEXT NOT NULL DEFAULT '',
    raw_json              TEXT NOT NULL DEFAULT '{}',
    model                 TEXT NOT NULL DEFAULT '',
    created_at            TEXT NOT NULL,
    UNIQUE (trade_date, code)
) STRICT;

CREATE TABLE IF NOT EXISTS active_positions (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    code              TEXT NOT NULL REFERENCES stocks_master(code),
    entry_date        TEXT NOT NULL,
    entry_price       REAL NOT NULL,
    shares            INTEGER NOT NULL CHECK (shares > 0),
    initial_shares    INTEGER NOT NULL CHECK (initial_shares > 0),
    initial_stop      REAL NOT NULL,
    current_stop      REAL NOT NULL,
    highest_price     REAL NOT NULL,
    partial_exit_done INTEGER NOT NULL DEFAULT 0 CHECK (partial_exit_done IN (0,1)),
    breakeven_done    INTEGER NOT NULL DEFAULT 0 CHECK (breakeven_done IN (0,1)),
    is_simulated      INTEGER NOT NULL DEFAULT 1 CHECK (is_simulated IN (0,1)),
    note              TEXT NOT NULL DEFAULT '',
    CHECK (current_stop >= initial_stop)
) STRICT;

CREATE TABLE IF NOT EXISTS position_events_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    position_id INTEGER NOT NULL,
    code        TEXT NOT NULL DEFAULT '',
    event_date  TEXT NOT NULL,
    event_type  TEXT NOT NULL,
    price       REAL,
    shares      INTEGER,
    stop_before REAL,
    stop_after  REAL,
    detail      TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE TABLE IF NOT EXISTS closed_trades_history (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    code         TEXT NOT NULL,
    entry_date   TEXT NOT NULL,
    exit_date    TEXT NOT NULL,
    entry_price  REAL NOT NULL,
    exit_price   REAL NOT NULL,
    shares       INTEGER NOT NULL,
    gross_pnl    REAL NOT NULL,
    buy_fee      INTEGER NOT NULL,
    sell_fee     INTEGER NOT NULL,
    tax          INTEGER NOT NULL,
    net_pnl      REAL NOT NULL,
    r_multiple   REAL,
    hold_days    INTEGER NOT NULL,
    exit_reason  TEXT NOT NULL,
    is_simulated INTEGER NOT NULL DEFAULT 1 CHECK (is_simulated IN (0,1))
) STRICT;

CREATE INDEX IF NOT EXISTS idx_candidates_date ON daily_candidates(trade_date);
CREATE INDEX IF NOT EXISTS idx_events_pos ON position_events_log(position_id);

-- Forward Live Paper Account (strictly post-inception, zero historical lookahead)
CREATE TABLE IF NOT EXISTS forward_account (
    id               INTEGER PRIMARY KEY CHECK (id = 1),
    inception_date   TEXT NOT NULL,
    allocated_budget REAL NOT NULL,
    cash             REAL NOT NULL,
    peak_equity      REAL NOT NULL,
    updated_at       TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS forward_positions (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    code              TEXT NOT NULL,
    name              TEXT NOT NULL DEFAULT '',
    industry          TEXT NOT NULL DEFAULT '未分類',
    entry_date        TEXT NOT NULL,
    entry_price       REAL NOT NULL,
    shares            INTEGER NOT NULL CHECK (shares > 0),
    initial_shares    INTEGER NOT NULL CHECK (initial_shares > 0),
    initial_stop      REAL NOT NULL,
    current_stop      REAL NOT NULL,
    highest_price     REAL NOT NULL,
    partial_exit_done INTEGER NOT NULL DEFAULT 0 CHECK (partial_exit_done IN (0,1)),
    breakeven_done    INTEGER NOT NULL DEFAULT 0 CHECK (breakeven_done IN (0,1)),
    CHECK (current_stop >= initial_stop)
) STRICT;

CREATE TABLE IF NOT EXISTS forward_orders (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    signal_date    TEXT NOT NULL,
    code           TEXT NOT NULL,
    name           TEXT NOT NULL DEFAULT '',
    industry       TEXT NOT NULL DEFAULT '未分類',
    ref_close      REAL NOT NULL,
    limit_price    REAL NOT NULL,
    stop_price     REAL NOT NULL,
    planned_shares INTEGER NOT NULL,
    status         TEXT NOT NULL CHECK (status IN ('PENDING','FILLED','SKIPPED_GAP','SKIPPED_RISK','CANCELLED')),
    exec_date      TEXT,
    exec_price     REAL,
    detail         TEXT NOT NULL DEFAULT '',
    UNIQUE (signal_date, code)
) STRICT;

CREATE TABLE IF NOT EXISTS forward_trades (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    entry_date  TEXT NOT NULL,
    exit_date   TEXT NOT NULL,
    entry_price REAL NOT NULL,
    exit_price  REAL NOT NULL,
    shares      INTEGER NOT NULL,
    gross_pnl   REAL NOT NULL,
    buy_fee     INTEGER NOT NULL,
    sell_fee    INTEGER NOT NULL,
    tax         INTEGER NOT NULL,
    net_pnl     REAL NOT NULL,
    r_multiple  REAL,
    hold_days   INTEGER NOT NULL,
    exit_reason TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS forward_equity_log (
    trade_date     TEXT PRIMARY KEY,
    equity         REAL NOT NULL,
    cash           REAL NOT NULL,
    market_value   REAL NOT NULL,
    drawdown       REAL NOT NULL,
    open_positions INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS forward_etf_holdings (
    code       TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    shares     INTEGER NOT NULL CHECK (shares >= 0),
    avg_price  REAL NOT NULL,
    updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS forward_ledger_log (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    exec_date TEXT NOT NULL,
    session   TEXT NOT NULL,
    action    TEXT NOT NULL,
    code      TEXT NOT NULL,
    name      TEXT NOT NULL,
    shares    INTEGER NOT NULL,
    price     REAL NOT NULL,
    fee_tax   INTEGER NOT NULL,
    detail    TEXT NOT NULL DEFAULT ''
) STRICT;

