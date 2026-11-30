"""Post-inception AI auto-managed virtual account (strictly out-of-sample, zero backtest leakage).

Key guarantee:
  - Starts on `inception_date` with `allocated_budget` cash, 0 positions, and 0 closed trades.
  - Past historical trades before `inception_date` are NEVER imported into win-rate stats.
  - Day T after close: places PENDING limit orders (`limit_price = floor_tw_tick(close + 0.5*ATR14)`)
    for AI-approved `BUY` candidates, scaled by current 3-tier `DefenseStatus`.
  - Day T+1 open: fills PENDING orders if `open <= limit_price` (else marks `SKIPPED_GAP`),
    then steps open positions at EOD via `step_position`.
"""
from __future__ import annotations

import math
import sqlite3
from dataclasses import asdict
from typing import Optional

from .config import Config
from .defense import DefenseStatus, analyze_failures, evaluate_defense_mode, floor_tw_tick
from .exit_machine import ClosedTrade, Position, bar_input_from_df, step_position
from .fees import broker_fee
from .stats import compute_trade_stats


def ensure_forward_account(
    conn: sqlite3.Connection,
    trade_date: str,
    default_budget: float,
) -> dict:
    row = conn.execute("SELECT * FROM forward_account WHERE id = 1").fetchone()
    if row is None:
        conn.execute(
            """INSERT INTO forward_account(id, inception_date, allocated_budget, cash, peak_equity, updated_at)
               VALUES (1, ?, ?, ?, ?, ?)""",
            (trade_date, default_budget, default_budget, default_budget, trade_date),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM forward_account WHERE id = 1").fetchone()
    return dict(row)


def reset_forward_account(
    conn: sqlite3.Connection,
    inception_date: str,
    allocated_budget: float,
) -> dict:
    conn.execute("DELETE FROM forward_positions")
    conn.execute("DELETE FROM forward_orders")
    conn.execute("DELETE FROM forward_trades")
    conn.execute("DELETE FROM forward_equity_log")
    conn.execute("DELETE FROM forward_account")
    conn.execute(
        """INSERT INTO forward_account(id, inception_date, allocated_budget, cash, peak_equity, updated_at)
           VALUES (1, ?, ?, ?, ?, ?)""",
        (inception_date, allocated_budget, allocated_budget, allocated_budget, inception_date),
    )
    conn.commit()
    return ensure_forward_account(conn, inception_date, allocated_budget)


def _load_forward_trades(conn: sqlite3.Connection) -> list[ClosedTrade]:
    rows = conn.execute("SELECT * FROM forward_trades ORDER BY id ASC").fetchall()
    return [
        ClosedTrade(
            code=r["code"], entry_date=r["entry_date"], exit_date=r["exit_date"],
            entry_price=r["entry_price"], exit_price=r["exit_price"], shares=r["shares"],
            gross_pnl=r["gross_pnl"], buy_fee=r["buy_fee"], sell_fee=r["sell_fee"],
            tax=r["tax"], net_pnl=r["net_pnl"], r_multiple=r["r_multiple"],
            hold_days=r["hold_days"], exit_reason=r["exit_reason"], is_simulated=True,
        )
        for r in rows
    ]


def _load_forward_positions(conn: sqlite3.Connection) -> list[tuple[Position, str, str]]:
    rows = conn.execute("SELECT * FROM forward_positions ORDER BY id ASC").fetchall()
    return [
        (
            Position(
                id=r["id"], code=r["code"], entry_date=r["entry_date"],
                entry_price=r["entry_price"], shares=r["shares"],
                initial_shares=r["initial_shares"], initial_stop=r["initial_stop"],
                current_stop=r["current_stop"], highest_price=r["highest_price"],
                partial_exit_done=bool(r["partial_exit_done"]),
                breakeven_done=bool(r["breakeven_done"]), is_simulated=True,
            ),
            r["name"],
            r["industry"],
        )
        for r in rows
    ]


def _size_for_forward(
    budget: float,
    cash: float,
    entry_ref: float,
    stop_price: float,
    defense: DefenseStatus,
    cfg: Config,
) -> int:
    if defense.risk_scale <= 0 or stop_price >= entry_ref:
        return 0
    risk_budget = budget * cfg.risk.max_risk_per_trade * defense.risk_scale
    pos_cap = budget * cfg.risk.max_position_pct
    by_risk = math.floor(risk_budget / (entry_ref - stop_price))
    by_cap = math.floor(pos_cap / entry_ref)
    shares = min(by_risk, by_cap)
    while shares > 0 and entry_ref * shares + broker_fee(entry_ref * shares, cfg.fees) > cash:
        shares -= 1
    return max(0, shares)


def step_forward_account(
    conn: sqlite3.Connection,
    trade_date: str,
    u,
    buy_candidates: list[dict],
    market_allows_entry: bool,
    cfg: Config,
    default_budget: Optional[float] = None,
) -> dict:
    """Idempotently advance forward live account on `trade_date` and queue tomorrow's orders."""
    swing_budget = float(
        default_budget
        if default_budget is not None
        else round(cfg.capital * cfg.etf.swing_pool_pct)
    )
    acct = ensure_forward_account(conn, trade_date, swing_budget)
    cash = float(acct["cash"])
    peak_eq = float(acct["peak_equity"])
    budget = float(acct["allocated_budget"])

    already_logged = conn.execute(
        "SELECT 1 FROM forward_equity_log WHERE trade_date = ?", (trade_date,)
    ).fetchone()

    # Only execute fills & EOD exits if trade_date > inception_date and not yet processed today
    if not already_logged and trade_date > acct["inception_date"]:
        # 1. Morning Open: process PENDING orders from prior days
        pend_rows = conn.execute(
            "SELECT * FROM forward_orders WHERE status = 'PENDING' AND signal_date < ? ORDER BY id ASC",
            (trade_date,),
        ).fetchall()
        cur_positions = _load_forward_positions(conn)
        held_codes = {p.code for p, _, _ in cur_positions}
        held_inds = [ind for _, _, ind in cur_positions]

        trades_so_far = _load_forward_trades(conn)
        cur_dd = max(0.0, (peak_eq - cash) / peak_eq) if peak_eq > 0 else 0.0
        defense_now = evaluate_defense_mode(trades_so_far, cur_dd, cfg)

        for od in pend_rows:
            code = od["code"]
            df = u.prices.get(code)
            if df is None or df.empty:
                continue
            open_px = float(df["open"].iloc[-1])
            if open_px > float(od["limit_price"]):
                conn.execute(
                    "UPDATE forward_orders SET status='SKIPPED_GAP', exec_date=?, exec_price=?, detail=? WHERE id=?",
                    (trade_date, open_px, f"開盤 {open_px:.2f} > 限價上限 {od['limit_price']:.2f} 放棄追價", od["id"]),
                )
                continue

            if (
                len(held_codes) >= defense_now.max_positions
                or code in held_codes
                or held_inds.count(od["industry"]) >= cfg.risk.max_per_industry
                or float(od["stop_price"]) >= open_px
            ):
                conn.execute(
                    "UPDATE forward_orders SET status='SKIPPED_RISK', exec_date=?, exec_price=?, detail=? WHERE id=?",
                    (trade_date, open_px, "持倉檔數或產業風控上限攔截", od["id"]),
                )
                continue

            shares = int(od["planned_shares"])
            while shares > 0 and open_px * shares + broker_fee(open_px * shares, cfg.fees) > cash:
                shares -= 1
            if shares <= 0:
                conn.execute(
                    "UPDATE forward_orders SET status='SKIPPED_RISK', exec_date=?, exec_price=?, detail=? WHERE id=?",
                    (trade_date, open_px, "可用實操現金不足", od["id"]),
                )
                continue

            cost = open_px * shares + broker_fee(open_px * shares, cfg.fees)
            cash -= cost
            stop_px = float(od["stop_price"])
            conn.execute(
                """INSERT INTO forward_positions(
                       code, name, industry, entry_date, entry_price, shares,
                       initial_shares, initial_stop, current_stop, highest_price)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (code, od["name"], od["industry"], trade_date, open_px, shares,
                 shares, stop_px, stop_px, open_px),
            )
            conn.execute(
                "UPDATE forward_orders SET status='FILLED', exec_date=?, exec_price=?, planned_shares=?, detail=? WHERE id=?",
                (trade_date, open_px, shares, f"開盤成交 {shares} 股 @ {open_px:.2f}", od["id"]),
            )
            held_codes.add(code)
            held_inds.append(od["industry"])

        # 2. EOD: step all active forward positions
        for pos, name, _ind in _load_forward_positions(conn):
            df = u.prices.get(pos.code)
            if df is None or df.empty:
                continue
            bar = bar_input_from_df(df, pos.entry_date, cfg)
            outcome = step_position(pos, bar, cfg)
            for tr in outcome.closed_trades:
                cash += tr.exit_price * tr.shares - tr.sell_fee - tr.tax
                conn.execute(
                    """INSERT INTO forward_trades(
                           code, name, entry_date, exit_date, entry_price, exit_price,
                           shares, gross_pnl, buy_fee, sell_fee, tax, net_pnl,
                           r_multiple, hold_days, exit_reason)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (tr.code, name, tr.entry_date, tr.exit_date, tr.entry_price,
                     tr.exit_price, tr.shares, tr.gross_pnl, tr.buy_fee, tr.sell_fee,
                     tr.tax, tr.net_pnl, tr.r_multiple, tr.hold_days, tr.exit_reason),
                )
            if outcome.position is None:
                conn.execute("DELETE FROM forward_positions WHERE id = ?", (pos.id,))
            else:
                up = outcome.position
                conn.execute(
                    """UPDATE forward_positions
                       SET shares=?, current_stop=?, highest_price=?,
                           partial_exit_done=?, breakeven_done=?
                       WHERE id=?""",
                    (up.shares, up.current_stop, up.highest_price,
                     int(up.partial_exit_done), int(up.breakeven_done), pos.id),
                )

    # 3. Compute current mark-to-market equity & drawdown
    cur_positions = _load_forward_positions(conn)
    mkt_val = sum(
        (float(u.prices[p.code]["close"].iloc[-1]) if p.code in u.prices else p.entry_price) * p.shares
        for p, _, _ in cur_positions
    )
    equity = cash + mkt_val
    peak_eq = max(peak_eq, equity)
    dd = (peak_eq - equity) / peak_eq if peak_eq > 0 else 0.0

    conn.execute(
        "UPDATE forward_account SET cash=?, peak_equity=?, updated_at=? WHERE id=1",
        (cash, peak_eq, trade_date),
    )
    conn.execute(
        """INSERT INTO forward_equity_log(trade_date, equity, cash, market_value, drawdown, open_positions)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(trade_date) DO UPDATE SET
               equity=excluded.equity, cash=excluded.cash, market_value=excluded.market_value,
               drawdown=excluded.drawdown, open_positions=excluded.open_positions""",
        (trade_date, round(equity, 0), round(cash, 0), round(mkt_val, 0), round(dd, 4), len(cur_positions)),
    )

    # 4. Evaluate post-inception defense mode & queue tomorrow's PENDING orders for BUY candidates
    fwd_trades = _load_forward_trades(conn)
    defense = evaluate_defense_mode(fwd_trades, dd, cfg)
    held_codes = {p.code for p, _, _ in cur_positions}
    held_inds = [ind for _, _, ind in cur_positions]

    if market_allows_entry and defense.max_positions > len(held_codes):
        sim_cash = cash
        slots = defense.max_positions - len(held_codes)
        for c in buy_candidates:
            if slots <= 0:
                break
            code = c["code"]
            ind = c["industry"]
            if code in held_codes or held_inds.count(ind) >= cfg.risk.max_per_industry:
                continue
            limit_px = floor_tw_tick(c["close"] + cfg.risk.gap_atr_multiple * c["atr14"])
            stop_px = floor_tw_tick(c["stop_price"])
            qty = _size_for_forward(budget, sim_cash, limit_px, stop_px, defense, cfg)
            if qty <= 0:
                continue
            sim_cash -= limit_px * qty + broker_fee(limit_px * qty, cfg.fees)
            slots -= 1
            held_inds.append(ind)
            conn.execute(
                """INSERT INTO forward_orders(
                       signal_date, code, name, industry, ref_close, limit_price,
                       stop_price, planned_shares, status, detail)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)
                   ON CONFLICT(signal_date, code) DO UPDATE SET
                       limit_price=excluded.limit_price, stop_price=excluded.stop_price,
                       planned_shares=excluded.planned_shares, detail=excluded.detail""",
                (trade_date, code, c["name"], ind, c["close"], limit_px, stop_px, qty,
                 f"明日開盤限價 <= {limit_px:.2f} 買進 {qty} 股（停損 {stop_px:.2f}）"),
            )

    conn.commit()
    return build_forward_payload(conn, u, cfg)


def build_forward_payload(conn: sqlite3.Connection, u, cfg: Config) -> dict:
    acct = conn.execute("SELECT * FROM forward_account WHERE id = 1").fetchone()
    if acct is None:
        return {}
    cur_positions = _load_forward_positions(conn)
    pos_list: list[dict] = []
    mkt_val = 0.0
    for p, name, ind in cur_positions:
        cur_px = float(u.prices[p.code]["close"].iloc[-1]) if u and p.code in u.prices else p.entry_price
        mkt_val += cur_px * p.shares
        pos_list.append({
            **asdict(p),
            "name": name,
            "industry": ind,
            "current_price": round(cur_px, 2),
            "unrealized_pnl": round((cur_px - p.entry_price) * p.shares, 0),
            "unrealized_pct": round(cur_px / p.entry_price - 1.0, 4),
        })

    cash = float(acct["cash"])
    budget = float(acct["allocated_budget"])
    peak_eq = float(acct["peak_equity"])
    equity = cash + mkt_val
    dd = max(0.0, (peak_eq - equity) / peak_eq) if peak_eq > 0 else 0.0

    fwd_trades = _load_forward_trades(conn)
    stats = compute_trade_stats(fwd_trades, cfg)
    defense = evaluate_defense_mode(fwd_trades, dd, cfg)
    attribution = analyze_failures(fwd_trades)

    orders = [
        dict(r)
        for r in conn.execute("SELECT * FROM forward_orders ORDER BY id DESC LIMIT 30").fetchall()
    ]
    eq_log = [
        dict(r)
        for r in conn.execute("SELECT * FROM forward_equity_log ORDER BY trade_date ASC").fetchall()
    ]

    return {
        "inception_date": acct["inception_date"],
        "allocated_budget": round(budget, 0),
        "cash": round(cash, 0),
        "market_value": round(mkt_val, 0),
        "equity": round(equity, 0),
        "total_return": round(equity / budget - 1.0, 4) if budget > 0 else 0.0,
        "drawdown": round(dd, 4),
        "defense": asdict(defense),
        "failure_attribution": asdict(attribution),
        "stats": asdict(stats),
        "active_positions": pos_list,
        "orders": orders,
        "closed_trades": [asdict(t) for t in reversed(fwd_trades)],
        "equity_curve": eq_log,
    }
