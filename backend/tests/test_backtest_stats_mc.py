from copy import deepcopy

import pandas as pd
import pytest

from quant.backtest import EquityPoint, run_backtest
from quant.exit_machine import ClosedTrade
from quant.health import evaluate_health
from quant.mock import make_backtest_universe, make_index, make_wave_stock, MockUniverse
from quant.montecarlo import run_monte_carlo
from quant.stats import compute_curve_stats, compute_trade_stats


def test_backtest_multi_wave_and_exact_cash_conservation(cfg):
    u = make_backtest_universe(n=160)
    bt = run_backtest(u, cfg)
    assert len(bt.closed_trades) >= 4
    reasons = {t.exit_reason for t in bt.closed_trades}
    assert "STOP_LOSS" in reasons
    assert ("TRAIL_STOP" in {ev.event_type for _, ev in bt.events}) or ("TIME_STOP" in reasons)

    # When flat at end, final_equity MUST equal initial_capital + sum(net_pnl) to the cent
    if not bt.open_positions:
        expected_eq = bt.initial_capital + sum(t.net_pnl for t in bt.closed_trades)
        assert bt.final_equity == pytest.approx(expected_eq, abs=1e-6)


def test_backtest_skips_excessive_opening_gap(cfg):
    n = 100
    df, inst = make_wave_stock(n, signal_idx=80, post_returns=[0.05], base=100.0)
    # Force day 81 open to gap +5% above day 80 close (> 0.5 * ATR14)
    df.iloc[81, df.columns.get_loc("open")] = df["close"].iloc[80] * 1.05
    df.iloc[81, df.columns.get_loc("high")] = df["open"].iloc[81] * 1.01
    u = MockUniverse(
        prices={"3999": df},
        inst={"3999": inst},
        revenue_yoy={"3999": 0.30},
        industry={"3999": "半導體"},
        index=make_index(n=n),
    )
    bt = run_backtest(u, cfg)
    assert len(bt.skipped_gaps) == 1
    assert bt.skipped_gaps[0]["code"] == "3999"
    assert bt.closed_trades == []
    assert bt.open_positions == []


def test_backtest_zero_lookahead_random_truncation(cfg):
    u_full = make_backtest_universe(n=160)
    bt_full = run_backtest(u_full, cfg)

    cut = 122
    u_trunc = deepcopy(u_full)
    u_trunc.index = u_full.index.iloc[:cut]
    u_trunc.prices = {k: v.iloc[:cut] for k, v in u_full.prices.items()}
    u_trunc.inst = {k: v.iloc[:cut] for k, v in u_full.inst.items()}

    bt_trunc = run_backtest(u_trunc, cfg)
    n_pts = len(bt_trunc.equity_curve)
    assert n_pts > 30
    assert [p.equity for p in bt_trunc.equity_curve] == pytest.approx(
        [p.equity for p in bt_full.equity_curve[:n_pts]]
    )
    last_trunc_date = bt_trunc.equity_curve[-1].date
    trades_full_until_cut = [t for t in bt_full.closed_trades if t.exit_date <= last_trunc_date]
    assert bt_trunc.closed_trades == trades_full_until_cut


def test_stats_montecarlo_and_health_lights(cfg):
    trades = [
        ClosedTrade("A", "2026-01-01", "2026-01-05", 100, 120, 100, 2000, 20, 20, 36, 1924, 3.8, 4, "STOP_LOSS"),
        ClosedTrade("B", "2026-01-06", "2026-01-10", 100, 95, 100, -500, 20, 20, 29, -569, -1.1, 4, "STOP_LOSS"),
        ClosedTrade("C", "2026-01-12", "2026-01-18", 100, 115, 100, 1500, 20, 20, 35, 1425, 2.8, 5, "STOP_LOSS"),
    ]
    ts = compute_trade_stats(trades, cfg)
    assert ts.total_trades == 3
    assert (ts.wins, ts.losses) == (2, 1)
    assert ts.win_rate == pytest.approx(2 / 3)
    assert ts.profit_factor == pytest.approx((1924 + 1425) / 569)
    assert ts.total_net_pnl == pytest.approx(1924 - 569 + 1425)

    # Deterministic Monte Carlo (fixed seed)
    mc1 = run_monte_carlo(trades, cfg, seed=42, n_sims=1000)
    mc2 = run_monte_carlo(trades, cfg, seed=42, n_sims=1000)
    assert mc1.equity_p50 == mc2.equity_p50
    assert mc1.equity_p05 <= mc1.equity_p50 <= mc1.equity_p95
    assert 0.0 <= mc1.mdd_p50 <= mc1.mdd_p95 <= 1.0

    # Healthy curve -> GREEN overall
    curve = [
        EquityPoint(f"2026-02-{i+1:02d}", 100_000 + i * 400, 100_000 + i * 400, 0.0, 0.0, 0)
        for i in range(30)
    ]
    cs = compute_curve_stats(100_000, curve, cfg)
    assert cs.sharpe > cfg.evaluation.sharpe_green
    assert cs.max_drawdown == 0.0
    hl = evaluate_health(cs, ts, mc1, cfg)
    assert hl.overall == "GREEN"
    assert all(item.light == "GREEN" for item in hl.lights)

    # Empty sample -> GRAY
    empty_hl = evaluate_health(
        compute_curve_stats(100_000, [], cfg),
        compute_trade_stats([], cfg),
        run_monte_carlo([], cfg),
        cfg,
    )
    assert empty_hl.overall == "GRAY"


def test_backtest_respects_point_in_time_revenue_series_no_lookahead(cfg):
    n = 100
    df, inst = make_wave_stock(n, signal_idx=80, post_returns=[0.05, 0.04], base=100.0)
    sig_dt = df.index[80]

    # Case 1: Latest end-of-period revenue_yoy is +40%, BUT on signal_idx=80 announced YoY was only +5% (<15%)
    rev_ser_blocked = pd.Series(0.05, index=df.index)
    rev_ser_blocked.loc[df.index > sig_dt] = 0.40  # future announcement after signal_idx!
    u_blocked = MockUniverse(
        prices={"3888": df},
        inst={"3888": inst},
        revenue_yoy={"3888": 0.40},
        industry={"3888": "半導體"},
        index=make_index(n=n),
    )
    u_blocked.revenue_yoy_series = {"3888": rev_ser_blocked}
    bt_blocked = run_backtest(u_blocked, cfg)
    assert bt_blocked.closed_trades == [] and bt_blocked.open_positions == []

    # Case 2: Announced YoY on signal_idx=80 was already +25% (>=15%) -> enters cleanly on day 81
    rev_ser_allowed = pd.Series(0.25, index=df.index)
    u_allowed = MockUniverse(
        prices={"3888": df},
        inst={"3888": inst},
        revenue_yoy={"3888": 0.25},
        industry={"3888": "半導體"},
        index=make_index(n=n),
    )
    u_allowed.revenue_yoy_series = {"3888": rev_ser_allowed}
    bt_allowed = run_backtest(u_allowed, cfg)
    assert len(bt_allowed.closed_trades) >= 1 or len(bt_allowed.open_positions) == 1
