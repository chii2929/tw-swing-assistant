"""Performance & win/loss statistics for backtests and simulated paper portfolios."""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from .backtest import EquityPoint
from .config import Config
from .exit_machine import ClosedTrade


@dataclass(frozen=True)
class TradeStats:
    total_trades: int
    wins: int
    losses: int
    win_rate: float
    gross_profit: float
    gross_loss: float
    profit_factor: float
    avg_win: float
    avg_loss: float
    payoff_ratio: float
    expectancy_ntd: float
    avg_r: float
    total_net_pnl: float
    total_fees_and_tax: int
    recent_win_rate: float


@dataclass(frozen=True)
class CurveStats:
    initial_capital: float
    final_equity: float
    total_return: float
    cagr: float
    max_drawdown: float
    sharpe: float
    sortino: float
    trading_days: int


def compute_trade_stats(trades: list[ClosedTrade], cfg: Config) -> TradeStats:
    n = len(trades)
    if n == 0:
        return TradeStats(0, 0, 0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0, 0.0)

    pnls = [t.net_pnl for t in trades]
    win_pnls = [p for p in pnls if p > 0]
    loss_pnls = [p for p in pnls if p <= 0]
    wins = len(win_pnls)
    losses = n - wins
    win_rate = wins / n

    gross_profit = float(sum(win_pnls))
    gross_loss = float(abs(sum(p for p in loss_pnls if p < 0)))
    if gross_loss > 0:
        pf = gross_profit / gross_loss
    else:
        pf = 99.0 if gross_profit > 0 else 0.0

    avg_win = float(np.mean(win_pnls)) if win_pnls else 0.0
    avg_loss = float(abs(np.mean(loss_pnls))) if loss_pnls else 0.0
    payoff = (avg_win / avg_loss) if avg_loss > 0 else (99.0 if avg_win > 0 else 0.0)
    expectancy = float(np.mean(pnls))

    r_vals = [t.r_multiple for t in trades if t.r_multiple is not None]
    avg_r = float(np.mean(r_vals)) if r_vals else 0.0

    fees_tax = int(sum(t.buy_fee + t.sell_fee + t.tax for t in trades))
    rw = cfg.evaluation.recent_trades_window
    recent = pnls[-rw:]
    recent_wr = sum(1 for p in recent if p > 0) / len(recent)

    return TradeStats(
        total_trades=n,
        wins=wins,
        losses=losses,
        win_rate=win_rate,
        gross_profit=gross_profit,
        gross_loss=gross_loss,
        profit_factor=pf,
        avg_win=avg_win,
        avg_loss=avg_loss,
        payoff_ratio=payoff,
        expectancy_ntd=expectancy,
        avg_r=avg_r,
        total_net_pnl=float(sum(pnls)),
        total_fees_and_tax=fees_tax,
        recent_win_rate=recent_wr,
    )


def compute_curve_stats(
    initial_capital: float,
    curve: list[EquityPoint],
    cfg: Config,
) -> CurveStats:
    n = len(curve)
    if n == 0 or initial_capital <= 0:
        return CurveStats(initial_capital, initial_capital, 0.0, 0.0, 0.0, 0.0, 0.0, 0)

    eqs = np.array([initial_capital] + [p.equity for p in curve], dtype=float)
    final_eq = float(eqs[-1])
    total_ret = final_eq / initial_capital - 1.0
    ann = cfg.evaluation.trading_days_per_year
    cagr = (final_eq / initial_capital) ** (ann / n) - 1.0 if final_eq > 0 else -1.0

    peaks = np.maximum.accumulate(eqs)
    dds = (peaks - eqs) / np.maximum(peaks, 1e-9)
    mdd = float(np.max(dds))

    rets = eqs[1:] / eqs[:-1] - 1.0
    rf_daily = cfg.evaluation.risk_free_rate / ann
    excess = rets - rf_daily
    mean_ex = float(np.mean(excess))
    std_ex = float(np.std(excess, ddof=1)) if len(excess) > 1 else 0.0
    sharpe = (mean_ex / std_ex) * math.sqrt(ann) if std_ex > 1e-12 else 0.0

    downside = np.minimum(0.0, excess)
    down_dev = float(math.sqrt(np.mean(downside ** 2)))
    sortino = (mean_ex / down_dev) * math.sqrt(ann) if down_dev > 1e-12 else (
        99.0 if mean_ex > 0 else 0.0
    )

    return CurveStats(
        initial_capital=initial_capital,
        final_equity=final_eq,
        total_return=total_ret,
        cagr=cagr,
        max_drawdown=mdd,
        sharpe=sharpe,
        sortino=sortino,
        trading_days=n,
    )
