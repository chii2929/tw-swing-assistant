"""Unit tests for zero-lookahead Blind Benchmark & Dual-Pool simulation engine."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from quant.blind_benchmark import (
    is_limit_down_locked,
    is_limit_up_locked,
    run_blind_benchmark,
)
from quant.mock import make_backtest_universe


def _truncate_universe(u, cutoff_dt):
    return SimpleNamespace(
        prices={c: df.loc[:cutoff_dt].copy() for c, df in u.prices.items()},
        inst={c: df.loc[:cutoff_dt].copy() for c, df in u.inst.items()},
        revenue_yoy=dict(u.revenue_yoy),
        industry=dict(u.industry),
        index=u.index.loc[:cutoff_dt].copy(),
        dispositions=set(getattr(u, "dispositions", set()) or set()),
    )


def test_limit_lock_helpers():
    assert is_limit_up_locked(110.0, 110.0, 110.0, 100.0, 0.095) is True
    assert is_limit_up_locked(110.0, 110.0, 108.0, 100.0, 0.095) is False
    assert is_limit_up_locked(105.0, 105.0, 105.0, 100.0, 0.095) is False

    assert is_limit_down_locked(90.0, 90.0, 90.0, 100.0, 0.095) is True
    assert is_limit_down_locked(92.0, 90.0, 90.0, 100.0, 0.095) is False
    assert is_limit_down_locked(95.0, 95.0, 95.0, 100.0, 0.095) is False


def test_blind_benchmark_zero_lookahead_truncation_invariance(cfg):
    """Truncating the universe at T must produce IDENTICAL curve points up to T (rule 2)."""
    u = make_backtest_universe()
    full_res = run_blind_benchmark(u, cfg)
    assert full_res["trading_days"] > 40
    assert len(full_res["walk_forward_segments"]) >= 2

    # Pick a cutoff date well inside the active curve
    mid_idx = len(u.index) - 25
    cutoff_dt = u.index.index[mid_idx]
    u_trunc = _truncate_universe(u, cutoff_dt)
    trunc_res = run_blind_benchmark(u_trunc, cfg)

    n = len(trunc_res["curve"])
    assert n > 10
    for i in range(n):
        a = full_res["curve"][i]
        b = trunc_res["curve"][i]
        assert a["date"] == b["date"]
        assert a["benchmark_equity"] == pytest.approx(b["benchmark_equity"], abs=1e-6)
        assert a["swing_equity"] == pytest.approx(b["swing_equity"], abs=1e-6)
        assert a["dual_pool_equity"] == pytest.approx(b["dual_pool_equity"], abs=1e-6)


def test_blind_benchmark_slippage_reduces_return(cfg):
    u = make_backtest_universe()
    cfg_zero = cfg.model_copy(
        update={"evaluation": cfg.evaluation.model_copy(update={"slippage_bps": 0.0})}
    )
    cfg_high = cfg.model_copy(
        update={"evaluation": cfg.evaluation.model_copy(update={"slippage_bps": 50.0})}
    )
    res_zero = run_blind_benchmark(u, cfg_zero)
    res_high = run_blind_benchmark(u, cfg_high)

    assert res_high["benchmark"]["final_equity"] < res_zero["benchmark"]["final_equity"]
    assert res_high["dual_pool_blind"]["final_equity"] <= res_zero["dual_pool_blind"]["final_equity"]
    assert res_high["swing_blind"]["final_equity"] <= res_zero["swing_blind"]["final_equity"]
