"""Four-light strategy health evaluation."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from .config import Config
from .montecarlo import MonteCarloResult
from .stats import CurveStats, TradeStats

Light = Literal["GREEN", "YELLOW", "RED", "GRAY"]


@dataclass(frozen=True)
class HealthItem:
    key: str
    label: str
    light: Light
    value: float
    detail: str


@dataclass(frozen=True)
class StrategyHealth:
    overall: Light
    lights: list[HealthItem]


def evaluate_health(
    curve_stats: CurveStats,
    trade_stats: TradeStats,
    mc: MonteCarloResult,
    cfg: Config,
) -> StrategyHealth:
    ev = cfg.evaluation
    if trade_stats.total_trades == 0 or curve_stats.trading_days == 0:
        empty = [
            HealthItem("sharpe", "風險調整報酬 (Sharpe)", "GRAY", 0.0, "尚無足夠交易樣本"),
            HealthItem("profit_factor", "獲利結構 (Profit Factor)", "GRAY", 0.0, "尚無足夠交易樣本"),
            HealthItem("mdd", "下檔回撤控制 (MDD)", "GRAY", 0.0, "尚無足夠交易樣本"),
            HealthItem("tail_momentum", "尾端風險與近期動能", "GRAY", 0.0, "尚無足夠交易樣本"),
        ]
        return StrategyHealth(overall="GRAY", lights=empty)

    # 1. Sharpe light
    sh = curve_stats.sharpe
    sh_light: Light = "GREEN" if sh >= ev.sharpe_green else ("YELLOW" if sh >= ev.sharpe_yellow else "RED")

    # 2. Profit factor light
    pf = trade_stats.profit_factor
    pf_light: Light = "GREEN" if pf >= ev.pf_green else ("YELLOW" if pf >= ev.pf_yellow else "RED")

    # 3. MDD light (smaller is better)
    mdd = curve_stats.max_drawdown
    mdd_light: Light = "GREEN" if mdd <= ev.mdd_green else ("YELLOW" if mdd <= ev.mdd_yellow else "RED")

    # 4. Monte Carlo 95%ile MDD + recent win-rate momentum
    mdd95 = mc.mdd_p95
    rwr = trade_stats.recent_win_rate
    if mdd95 <= ev.mc_mdd95_green and rwr >= ev.recent_winrate_yellow:
        tm_light: Light = "GREEN"
    elif mdd95 <= ev.mc_mdd95_yellow and rwr >= ev.recent_winrate_yellow * 0.67:
        tm_light = "YELLOW"
    else:
        tm_light = "RED"

    lights = [
        HealthItem("sharpe", "風險調整報酬 (Sharpe)", sh_light, round(sh, 2), f"Sharpe = {sh:.2f}"),
        HealthItem("profit_factor", "獲利結構 (Profit Factor)", pf_light, round(pf, 2), f"PF = {pf:.2f}"),
        HealthItem("mdd", "下檔回撤控制 (MDD)", mdd_light, round(mdd, 4), f"MDD = {mdd:.1%}"),
        HealthItem(
            "tail_momentum", "尾端風險與近期動能", tm_light, round(mdd95, 4),
            f"MC 95% MDD = {mdd95:.1%} | 近 {ev.recent_trades_window} 筆勝率 = {rwr:.0%}",
        ),
    ]

    reds = sum(1 for x in lights if x.light == "RED")
    yellows = sum(1 for x in lights if x.light == "YELLOW")
    if reds >= 2:
        overall: Light = "RED"
    elif reds == 1 or yellows >= 2:
        overall = "YELLOW"
    else:
        overall = "GREEN"

    return StrategyHealth(overall=overall, lights=lights)
