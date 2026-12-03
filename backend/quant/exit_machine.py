"""Dynamic exit state machine + SQLite persistence (rules 16, 19, 20).

Same-day priority order:
  1. STOP_LOSS (low <= current_stop; gap-down fills at min(open, current_stop))
  2. TIME_STOP (hold_days >= 7 and close return < 3%)
  3. PARTIAL_EXIT (once only: 10% <= close return <= 20% and close < 10MA -> sell half)
  4. Stop-upward adjustments:
       - 1R breakeven: close - entry >= 1R -> entry * 1.005
       - >20% wave trail: max(close, highest) / entry - 1 > 20% -> max(5MA, highest * 0.93)
     Hard invariant: current_stop NEVER decreases.
"""
from __future__ import annotations

import sqlite3
from dataclasses import dataclass, replace
from typing import Optional

import pandas as pd

from .config import Config
from .fees import broker_fee, sell_tax
from .indicators import sma


@dataclass(frozen=True)
class Position:
    code: str
    entry_date: str
    entry_price: float
    shares: int
    initial_shares: int
    initial_stop: float
    current_stop: float
    highest_price: float
    partial_exit_done: bool = False
    breakeven_done: bool = False
    is_simulated: bool = True
    note: str = ""
    id: Optional[int] = None


@dataclass(frozen=True)
class BarInput:
    date: str
    open: float
    high: float
    low: float
    close: float
    ma5: Optional[float]
    ma10: Optional[float]
    hold_days: int


@dataclass(frozen=True)
class PositionEvent:
    event_date: str
    event_type: str
    price: Optional[float] = None
    shares: Optional[int] = None
    stop_before: Optional[float] = None
    stop_after: Optional[float] = None
    detail: str = ""


@dataclass(frozen=True)
class ClosedTrade:
    code: str
    entry_date: str
    exit_date: str
    entry_price: float
    exit_price: float
    shares: int
    gross_pnl: float
    buy_fee: int
    sell_fee: int
    tax: int
    net_pnl: float
    r_multiple: Optional[float]
    hold_days: int
    exit_reason: str
    is_simulated: bool = True


@dataclass(frozen=True)
class StepOutcome:
    position: Optional[Position]
    events: list[PositionEvent]
    closed_trades: list[ClosedTrade]


def _build_closed_trade(
    pos: Position,
    exit_date: str,
    exit_price: float,
    closed_shares: int,
    hold_days: int,
    reason: str,
    is_final: bool,
    cfg: Config,
) -> ClosedTrade:
    total_buy_fee = broker_fee(pos.entry_price * pos.initial_shares, cfg.fees)
    prior_closed = pos.initial_shares - pos.shares
    if is_final:
        prior_alloc = round(total_buy_fee * prior_closed / pos.initial_shares) if prior_closed > 0 else 0
        bf = total_buy_fee - prior_alloc
    else:
        bf = round(total_buy_fee * closed_shares / pos.initial_shares)

    sell_amt = exit_price * closed_shares
    sf = broker_fee(sell_amt, cfg.fees)
    tx = sell_tax(sell_amt, cfg.fees)
    gross = (exit_price - pos.entry_price) * closed_shares
    net = gross - bf - sf - tx
    risk_unit = pos.entry_price - pos.initial_stop
    r_mult = (net / (risk_unit * closed_shares)) if risk_unit > 0 else None
    return ClosedTrade(
        code=pos.code,
        entry_date=pos.entry_date,
        exit_date=exit_date,
        entry_price=pos.entry_price,
        exit_price=exit_price,
        shares=closed_shares,
        gross_pnl=gross,
        buy_fee=bf,
        sell_fee=sf,
        tax=tx,
        net_pnl=net,
        r_multiple=r_mult,
        hold_days=hold_days,
        exit_reason=reason,
        is_simulated=pos.is_simulated,
    )


def step_position(pos: Position, bar: BarInput, cfg: Config) -> StepOutcome:
    ex = cfg.exit
    events: list[PositionEvent] = []
    closed: list[ClosedTrade] = []

    # 1. Stop-loss has highest priority
    if bar.low <= pos.current_stop:
        fill = min(bar.open, pos.current_stop)
        tr = _build_closed_trade(pos, bar.date, fill, pos.shares, bar.hold_days, "STOP_LOSS", True, cfg)
        closed.append(tr)
        events.append(PositionEvent(
            bar.date, "STOP_LOSS", price=fill, shares=pos.shares,
            stop_before=pos.current_stop, stop_after=pos.current_stop,
            detail=f"low={bar.low:.2f}<=stop={pos.current_stop:.2f}",
        ))
        return StepOutcome(None, events, closed)

    # 1b. Optional resting limit Take-Profit target (when cfg.exit.take_profit_pct > 0)
    if ex.take_profit_pct > 0 and bar.high >= pos.entry_price * (1.0 + ex.take_profit_pct):
        tp_target = round(pos.entry_price * (1.0 + ex.take_profit_pct), 2)
        tp_fill = max(bar.open, tp_target)
        tr = _build_closed_trade(pos, bar.date, tp_fill, pos.shares, bar.hold_days, "TAKE_PROFIT", True, cfg)
        closed.append(tr)
        events.append(PositionEvent(
            bar.date, "TAKE_PROFIT", price=tp_fill, shares=pos.shares,
            stop_before=pos.current_stop, stop_after=pos.current_stop,
            detail=f"high={bar.high:.2f}>=target={tp_target:.2f}",
        ))
        return StepOutcome(None, events, closed)

    # 2. Time stop
    profit_pct = bar.close / pos.entry_price - 1.0
    if bar.hold_days >= ex.time_stop_days and profit_pct < ex.time_stop_min_profit:
        tr = _build_closed_trade(pos, bar.date, bar.close, pos.shares, bar.hold_days, "TIME_STOP", True, cfg)
        closed.append(tr)
        events.append(PositionEvent(
            bar.date, "TIME_STOP", price=bar.close, shares=pos.shares,
            stop_before=pos.current_stop, stop_after=pos.current_stop,
            detail=f"hold_days={bar.hold_days},profit={profit_pct:.2%}",
        ))
        return StepOutcome(None, events, closed)

    cur = pos
    # 3. Partial exit (once only, 10%~20% profit & close < 10MA)
    if (
        not cur.partial_exit_done
        and ex.reduce_profit_min <= profit_pct <= ex.reduce_profit_max
        and bar.ma10 is not None
        and not pd.isna(bar.ma10)
        and bar.close < bar.ma10
    ):
        sell_shares = cur.shares // 2
        if sell_shares > 0:
            tr = _build_closed_trade(cur, bar.date, bar.close, sell_shares, bar.hold_days,
                                     "PARTIAL_EXIT", False, cfg)
            closed.append(tr)
            events.append(PositionEvent(
                bar.date, "PARTIAL_EXIT", price=bar.close, shares=sell_shares,
                stop_before=cur.current_stop, stop_after=cur.current_stop,
                detail=f"close={bar.close:.2f}<ma10={bar.ma10:.2f}",
            ))
            cur = replace(cur, shares=cur.shares - sell_shares, partial_exit_done=True)

    # 4. Stop-upward adjustments (never downward - rule 16)
    new_high = max(cur.highest_price, bar.high)
    cand_stop = cur.current_stop
    stop_event: Optional[str] = None
    be_done = cur.breakeven_done

    risk_unit = cur.entry_price - cur.initial_stop
    if risk_unit > 0 and (bar.close - cur.entry_price) >= ex.breakeven_r * risk_unit:
        be_done = True
        be_stop = cur.entry_price * ex.breakeven_buffer
        if be_stop > cand_stop:
            cand_stop = be_stop
            stop_event = "BREAKEVEN_STOP"

    peak_profit = max(bar.close, new_high) / cur.entry_price - 1.0
    if peak_profit > ex.reduce_profit_max:
        trail_opts = [new_high * ex.trail_high_pct]
        if bar.ma5 is not None and not pd.isna(bar.ma5):
            trail_opts.append(float(bar.ma5))
        trail_stop = max(trail_opts)
        if trail_stop > cand_stop:
            cand_stop = trail_stop
            stop_event = "TRAIL_STOP"

    final_stop = max(cur.current_stop, cand_stop)
    if final_stop > cur.current_stop and stop_event is not None:
        events.append(PositionEvent(
            bar.date, stop_event, price=bar.close, shares=cur.shares,
            stop_before=cur.current_stop, stop_after=final_stop,
            detail=f"high={new_high:.2f}",
        ))

    cur = replace(cur, current_stop=final_stop, highest_price=new_high, breakeven_done=be_done)
    return StepOutcome(cur, events, closed)


def bar_input_from_df(df: pd.DataFrame, entry_date: str, cfg: Config) -> BarInput:
    """Build BarInput for df's last row (as_of) using adjusted prices."""
    win = max(cfg.exit.trail_ma, cfg.exit.reduce_ma) + 1
    tail = df.iloc[-win:]
    ma5_s = sma(tail["close"], cfg.exit.trail_ma)
    ma10_s = sma(tail["close"], cfg.exit.reduce_ma)
    last = tail.iloc[-1]
    dt_str = str(df.index[-1].date()) if hasattr(df.index[-1], "date") else str(df.index[-1])
    hold_days = int((df.index > pd.Timestamp(entry_date)).sum())
    m5 = None if pd.isna(ma5_s.iloc[-1]) else float(ma5_s.iloc[-1])
    m10 = None if pd.isna(ma10_s.iloc[-1]) else float(ma10_s.iloc[-1])
    return BarInput(
        date=dt_str,
        open=float(last["open"]),
        high=float(last["high"]),
        low=float(last["low"]),
        close=float(last["close"]),
        ma5=m5,
        ma10=m10,
        hold_days=hold_days,
    )


def open_position_db(conn: sqlite3.Connection, pos: Position) -> Position:
    cur = conn.execute(
        """INSERT INTO active_positions(
               code, entry_date, entry_price, shares, initial_shares,
               initial_stop, current_stop, highest_price,
               partial_exit_done, breakeven_done, is_simulated, note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (pos.code, pos.entry_date, pos.entry_price, pos.shares, pos.initial_shares,
         pos.initial_stop, pos.current_stop, pos.highest_price,
         int(pos.partial_exit_done), int(pos.breakeven_done), int(pos.is_simulated), pos.note),
    )
    pos_id = int(cur.lastrowid)
    conn.execute(
        """INSERT INTO position_events_log(
               position_id, code, event_date, event_type, price, shares,
               stop_before, stop_after, detail)
           VALUES (?, ?, ?, 'ENTRY', ?, ?, ?, ?, ?)""",
        (pos_id, pos.code, pos.entry_date, pos.entry_price, pos.shares,
         pos.initial_stop, pos.current_stop, pos.note),
    )
    conn.commit()
    return replace(pos, id=pos_id)


def load_active_positions(conn: sqlite3.Connection) -> list[Position]:
    rows = conn.execute("SELECT * FROM active_positions ORDER BY id").fetchall()
    return [
        Position(
            id=r["id"], code=r["code"], entry_date=r["entry_date"],
            entry_price=r["entry_price"], shares=r["shares"],
            initial_shares=r["initial_shares"], initial_stop=r["initial_stop"],
            current_stop=r["current_stop"], highest_price=r["highest_price"],
            partial_exit_done=bool(r["partial_exit_done"]),
            breakeven_done=bool(r["breakeven_done"]),
            is_simulated=bool(r["is_simulated"]), note=r["note"],
        )
        for r in rows
    ]


def apply_step_db(conn: sqlite3.Connection, pos: Position, outcome: StepOutcome) -> None:
    if pos.id is None:
        raise ValueError("Position must have a database id")
    for ev in outcome.events:
        conn.execute(
            """INSERT INTO position_events_log(
                   position_id, code, event_date, event_type, price, shares,
                   stop_before, stop_after, detail)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (pos.id, pos.code, ev.event_date, ev.event_type, ev.price, ev.shares,
             ev.stop_before, ev.stop_after, ev.detail),
        )
    for tr in outcome.closed_trades:
        conn.execute(
            """INSERT INTO closed_trades_history(
                   code, entry_date, exit_date, entry_price, exit_price, shares,
                   gross_pnl, buy_fee, sell_fee, tax, net_pnl, r_multiple,
                   hold_days, exit_reason, is_simulated)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (tr.code, tr.entry_date, tr.exit_date, tr.entry_price, tr.exit_price,
             tr.shares, tr.gross_pnl, tr.buy_fee, tr.sell_fee, tr.tax, tr.net_pnl,
             tr.r_multiple, tr.hold_days, tr.exit_reason, int(tr.is_simulated)),
        )
    if outcome.position is None:
        conn.execute("DELETE FROM active_positions WHERE id = ?", (pos.id,))
    else:
        u = outcome.position
        conn.execute(
            """UPDATE active_positions
               SET shares = ?, current_stop = ?, highest_price = ?,
                   partial_exit_done = ?, breakeven_done = ?
               WHERE id = ?""",
            (u.shares, u.current_stop, u.highest_price,
             int(u.partial_exit_done), int(u.breakeven_done), pos.id),
        )
    conn.commit()
