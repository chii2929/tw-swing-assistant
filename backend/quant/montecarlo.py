"""Monte Carlo bootstrap simulation over closed trade sequences (rule 26)."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .config import Config
from .exit_machine import ClosedTrade


@dataclass(frozen=True)
class MonteCarloResult:
    simulations: int
    horizon_trades: int
    seed: int
    initial_capital: float
    equity_p05: float
    equity_p50: float
    equity_p95: float
    mdd_p50: float
    mdd_p95: float
    prob_profit: float
    sample_paths: list[list[float]]


def run_monte_carlo(
    trades: list[ClosedTrade],
    cfg: Config,
    seed: int | None = None,
    n_sims: int | None = None,
    horizon: int | None = None,
) -> MonteCarloResult:
    sims = n_sims if n_sims is not None else cfg.evaluation.mc_simulations
    used_seed = seed if seed is not None else cfg.evaluation.mc_seed
    cap = float(cfg.capital)

    if not trades:
        return MonteCarloResult(
            simulations=sims, horizon_trades=0, seed=used_seed, initial_capital=cap,
            equity_p05=cap, equity_p50=cap, equity_p95=cap,
            mdd_p50=0.0, mdd_p95=0.0, prob_profit=0.0, sample_paths=[[cap]],
        )

    pnls = np.array([t.net_pnl for t in trades], dtype=float)
    h = horizon if horizon is not None else len(pnls)
    rng = np.random.default_rng(used_seed)

    # Resample trade sequence with replacement: shape (sims, h)
    idx = rng.integers(0, len(pnls), size=(sims, h))
    sampled = pnls[idx]

    paths = np.empty((sims, h + 1), dtype=float)
    paths[:, 0] = cap
    paths[:, 1:] = cap + np.cumsum(sampled, axis=1)

    finals = paths[:, -1]
    peaks = np.maximum.accumulate(paths, axis=1)
    dds = (peaks - paths) / np.maximum(peaks, 1.0)
    max_dds = np.max(dds, axis=1)

    sample_n = min(25, sims)
    sample_paths = [[round(float(x), 1) for x in paths[k]] for k in range(sample_n)]

    return MonteCarloResult(
        simulations=sims,
        horizon_trades=h,
        seed=used_seed,
        initial_capital=cap,
        equity_p05=float(np.percentile(finals, 5)),
        equity_p50=float(np.percentile(finals, 50)),
        equity_p95=float(np.percentile(finals, 95)),
        mdd_p50=float(np.percentile(max_dds, 50)),
        mdd_p95=float(np.percentile(max_dds, 95)),
        prob_profit=float(np.mean(finals > cap)),
        sample_paths=sample_paths,
    )
