import pytest

from quant.db import connect, migrate
from quant.exit_machine import (
    BarInput,
    Position,
    apply_step_db,
    load_active_positions,
    open_position_db,
    step_position,
)
from quant.fees import broker_fee


def _pos(shares=200, entry=100.0, stop=95.0, **kw) -> Position:
    base = dict(
        code="2330",
        entry_date="2026-11-01",
        entry_price=entry,
        shares=shares,
        initial_shares=shares,
        initial_stop=stop,
        current_stop=stop,
        highest_price=entry,
    )
    base.update(kw)
    return Position(**base)


@pytest.mark.parametrize(
    "bar,expected_event,expected_closed,expected_stop",
    [
        # Normal hold: +2% day 3 -> no exit, stop stays 95
        (BarInput("2026-11-04", 101, 103, 100.5, 102, 100, 99, 3), None, 0, 95.0),
        # 1R breakeven: entry=100, stop=95 => 1R=5 => close=105 -> stop=101.0 (1.01 buffer covers fees+tax)
        (BarInput("2026-11-05", 103, 105.5, 102.5, 105, 102, 100, 4), "BREAKEVEN_STOP", 0, 101.0),
        # >30% wave trail: close=135, high=140, ma5=125 => max(125, 140*0.93=130.2) = 130.2
        (BarInput("2026-11-10", 131, 140, 130, 135, 125, 118, 6), "TRAIL_STOP", 0, 130.2),
        # >30% wave trail where 5MA wins: high=132 (132*0.93=122.76), ma5=126 -> 126.0
        (BarInput("2026-11-10", 130, 132, 129, 131, 126, 118, 6), "TRAIL_STOP", 0, 126.0),
        # Time stop: day 7, profit +2.9% (< 3%) -> full exit
        (BarInput("2026-11-12", 102, 103, 101.5, 102.9, 102, 101, 7), "TIME_STOP", 200, None),
        # Day 7 with exact +3.0% profit -> NO time stop
        (BarInput("2026-11-12", 102, 103.5, 101.5, 103.0, 102, 101, 7), None, 0, 95.0),
        # Stop-loss normal touch: open=97, low=94.8 <= 95 -> fills at 95.0
        (BarInput("2026-11-03", 97, 97.5, 94.8, 95.2, 98, 99, 2), "STOP_LOSS", 200, None),
    ],
)
def test_state_machine_table(cfg, bar, expected_event, expected_closed, expected_stop):
    out = step_position(_pos(), bar, cfg)
    if expected_stop is None:
        assert out.position is None
        assert len(out.closed_trades) == 1
        assert out.closed_trades[0].shares == expected_closed
        assert out.events[0].event_type == expected_event
    else:
        assert out.position is not None
        assert out.position.current_stop == pytest.approx(expected_stop)
        if expected_event:
            assert any(e.event_type == expected_event for e in out.events)
        else:
            assert out.events == []


def test_gap_down_stop_fills_at_open(cfg):
    bar = BarInput("2026-11-03", open=92.0, high=93.0, low=91.0, close=91.5, ma5=98, ma10=99, hold_days=2)
    out = step_position(_pos(stop=95.0), bar, cfg)
    assert out.position is None
    assert out.closed_trades[0].exit_price == pytest.approx(92.0)
    assert out.closed_trades[0].exit_reason == "STOP_LOSS"


def test_same_day_priority_stop_beats_time_stop(cfg):
    # Day 8, close=+1% (would trigger TIME_STOP), AND low=94.5 <= 95 (STOP_LOSS)
    bar = BarInput("2026-11-15", open=98.0, high=101.5, low=94.5, close=101.0, ma5=100, ma10=100, hold_days=8)
    out = step_position(_pos(stop=95.0), bar, cfg)
    assert out.position is None
    assert out.closed_trades[0].exit_reason == "STOP_LOSS"


def test_partial_exit_once_and_odd_lot_fee_conservation(cfg):
    # 155 odd-lot shares @ 100 -> initial buy fee = round(15500 * 0.001425 * 0.28 = 6.18) = 6
    p0 = _pos(shares=155, entry=100.0, stop=95.0)
    # Profit +14% (114.0), below ma10=115.0 -> sell 77 shares, keep 78, ALSO >1R so stop -> 101.0
    b1 = BarInput("2026-11-06", 115, 116, 113.5, 114.0, ma5=114.5, ma10=115.0, hold_days=4)
    o1 = step_position(p0, b1, cfg)
    assert o1.position is not None
    assert o1.position.shares == 78
    assert o1.position.partial_exit_done is True
    assert o1.position.current_stop == pytest.approx(101.0)
    assert [e.event_type for e in o1.events] == ["PARTIAL_EXIT", "BREAKEVEN_STOP"]

    # Next day still +12% and below ma10 -> MUST NOT partial-exit a second time
    b2 = BarInput("2026-11-07", 113, 113.5, 111.5, 112.0, ma5=113.5, ma10=114.5, hold_days=5)
    o2 = step_position(o1.position, b2, cfg)
    assert o2.position is not None and o2.position.shares == 78
    assert o2.closed_trades == []

    # Final stop-out -> total buy_fee across both closed trades equals single initial buy_fee (6)
    b3 = BarInput("2026-11-08", 101, 101.5, 100.0, 100.2, ma5=110, ma10=112, hold_days=6)
    o3 = step_position(o2.position, b3, cfg)
    assert o3.position is None
    total_bf = o1.closed_trades[0].buy_fee + o3.closed_trades[0].buy_fee
    assert total_bf == broker_fee(100.0 * 155, cfg.fees) == 6


def test_stop_never_moves_down(cfg):
    p = _pos(current_stop=118.0, highest_price=125.0, breakeven_done=True)
    # 5MA drops to 112 and highest*0.93 = 116.25 -> both < 118 -> current_stop MUST stay 118.0
    bar = BarInput("2026-11-11", 120, 121, 118.5, 119.0, ma5=112.0, ma10=115.0, hold_days=6)
    out = step_position(p, bar, cfg)
    assert out.position is not None
    assert out.position.current_stop == pytest.approx(118.0)
    assert out.events == []


def test_db_lifecycle_preserves_events_after_close(cfg):
    conn = connect()
    migrate(conn)
    conn.execute("INSERT INTO stocks_master VALUES('2330','台積電','半導體','TWSE',0,NULL,'2026-11-01')")
    pos = open_position_db(conn, _pos(shares=100))
    assert len(load_active_positions(conn)) == 1

    # Partial exit
    o1 = step_position(pos, BarInput("2026-11-05", 115, 116, 113, 114, 114.5, 115, 4), cfg)
    apply_step_db(conn, pos, o1)
    active = load_active_positions(conn)
    assert len(active) == 1 and active[0].shares == 50

    # Stop loss full exit -> deleted from active_positions, events & closed_trades preserved
    o2 = step_position(active[0], BarInput("2026-11-06", 101, 101, 99, 99.5, 110, 112, 5), cfg)
    apply_step_db(conn, active[0], o2)
    assert load_active_positions(conn) == []

    ev_types = [r["event_type"] for r in conn.execute(
        "SELECT event_type FROM position_events_log WHERE position_id=? ORDER BY id", (pos.id,)
    )]
    assert ev_types == ["ENTRY", "PARTIAL_EXIT", "BREAKEVEN_STOP", "STOP_LOSS"]
    trades = conn.execute("SELECT exit_reason, shares FROM closed_trades_history ORDER BY id").fetchall()
    assert [(t["exit_reason"], t["shares"]) for t in trades] == [("PARTIAL_EXIT", 50), ("STOP_LOSS", 50)]


def test_widened_partial_exit_boundaries_8_to_30_pct(cfg):
    # +7.9% below 10MA -> below 8% floor, no partial exit
    o_low = step_position(
        _pos(shares=100, entry=100.0, stop=95.0),
        BarInput("2026-11-05", 108.5, 109.0, 107.5, 107.9, ma5=108.5, ma10=108.5, hold_days=3),
        cfg,
    )
    assert o_low.closed_trades == []
    assert o_low.position is not None and o_low.position.shares == 100

    # +8.0% below 10MA -> exact lower boundary triggers PARTIAL_EXIT
    o_min = step_position(
        _pos(shares=100, entry=100.0, stop=95.0),
        BarInput("2026-11-05", 108.5, 109.0, 107.5, 108.0, ma5=108.5, ma10=108.5, hold_days=3),
        cfg,
    )
    assert len(o_min.closed_trades) == 1 and o_min.closed_trades[0].exit_reason == "PARTIAL_EXIT"
    assert o_min.position is not None and o_min.position.shares == 50

    # +28.0% below 10MA -> inside widened 8%~30% window, triggers PARTIAL_EXIT
    o_high = step_position(
        _pos(shares=100, entry=100.0, stop=95.0),
        BarInput("2026-11-05", 129.0, 129.5, 127.5, 128.0, ma5=129.0, ma10=129.0, hold_days=5),
        cfg,
    )
    assert len(o_high.closed_trades) == 1 and o_high.closed_trades[0].exit_reason == "PARTIAL_EXIT"


def test_optional_take_profit_target_fills_cleanly(cfg):
    cfg_tp = cfg.model_copy(deep=True)
    cfg_tp.exit.take_profit_pct = 0.25  # +25% short-term profit target
    out = step_position(
        _pos(shares=100, entry=100.0, stop=95.0),
        BarInput("2026-11-05", 122.0, 126.5, 121.0, 124.0, ma5=118.0, ma10=115.0, hold_days=3),
        cfg_tp,
    )
    assert out.position is None
    assert len(out.closed_trades) == 1
    assert out.closed_trades[0].exit_reason == "TAKE_PROFIT"
    assert out.closed_trades[0].exit_price == pytest.approx(125.0)
