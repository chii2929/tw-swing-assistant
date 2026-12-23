"""Typed config loaded from config.yaml. No magic numbers elsewhere."""
from __future__ import annotations

from pathlib import Path

import yaml
from pydantic import BaseModel


class MarketFilterCfg(BaseModel):
    ma_window: int


class LiquidityCfg(BaseModel):
    turnover_window: int
    min_avg_turnover: float
    min_revenue_yoy: float
    exdiv_lookahead_days: int
    min_price: float = 20.0
    min_atr_pct: float = 0.012
    dynamic_pool_size: int = 105
    surge_fast_track_slots: int = 25


class TrendCfg(BaseModel):
    ma_short: int
    ma_long: int
    return_window: int
    mid_return_window: int = 60
    amplitude_window: int
    max_amplitude: float


class ChipCfg(BaseModel):
    window: int
    min_buy_days: int
    min_net_buy_ratio: float


class BreakoutCfg(BaseModel):
    high_window: int
    close_high_window: int = 20
    volume_window: int
    volume_multiple: float
    min_close_position: float
    enable_pullback: bool = True
    pullback_max_dist_ma20: float = 0.035
    pullback_min_close_position: float = 0.55
    pullback_min_volume_multiple: float = 0.60


class SurgeCfg(BaseModel):
    min_day_ret: float = 0.025
    pre_ignition_max_ret: float = 0.075
    locked_limit_up_ret: float = 0.090
    min_vol_ratio: float = 1.4
    min_close_pos: float = 0.72
    min_inst_ratio: float = 0.01
    max_items: int = 8
    pre_ignition_slots: int = 4


class ScoringCfg(BaseModel):
    weight_revenue: float = 2.0
    weight_ret60: float = 1.0
    weight_foreign: float = 1.0
    weight_trust: float = 1.0


class RiskCfg(BaseModel):
    max_risk_per_trade: float
    max_position_pct: float
    max_positions: int
    max_per_industry: int
    atr_window: int
    atr_stop_multiple: float
    gap_atr_multiple: float
    max_stop_pct: float = 0.08


class ExitCfg(BaseModel):
    breakeven_r: float
    breakeven_buffer: float
    reduce_profit_min: float
    reduce_profit_max: float
    reduce_ma: int
    trail_ma: int
    trail_high_pct: float
    time_stop_days: int
    time_stop_min_profit: float
    take_profit_pct: float = 0.0
    surge_tp_short_pct: float = 0.20
    surge_tp_wave_pct: float = 0.30


class FeesCfg(BaseModel):
    rate: float
    discount: float
    min_fee: int
    sell_tax: float


class AICfg(BaseModel):
    model: str
    fallback_models: list[str] = ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.7-flash"]
    news_lookback_days: int
    max_news_items: int
    max_retries: int


class GlobalMarketCfg(BaseModel):
    vix_warn_level: float
    vix_danger_level: float
    sox_drop_warn: float
    tsm_drop_warn: float
    bull_score_min: int
    bear_score_max: int


class EvaluationCfg(BaseModel):
    trading_days_per_year: int
    backtest_lookback_days: int = 1100
    risk_free_rate: float
    mc_simulations: int
    mc_seed: int
    recent_trades_window: int
    sharpe_green: float
    sharpe_yellow: float
    pf_green: float
    pf_yellow: float
    mdd_green: float
    mdd_yellow: float
    mc_mdd95_green: float
    mc_mdd95_yellow: float
    recent_winrate_yellow: float
    slippage_bps: float = 20.0
    limit_lock_pct: float = 0.095
    walk_forward_segments: int = 4
    etf_2x_annual_drag: float = 0.015


class ETFCfg(BaseModel):
    core_pool_pct: float
    swing_pool_pct: float
    weight_006208: float
    weight_00631l: float
    max_weight_00631l: float
    bear_cap_00631l: float
    bear_core_weight: float = 0.25
    bear_tranche_count: int = 3
    bear_tranche_gap_days: int = 5
    default_monthly_budget: int
    dip_drawdown_006208: float
    overheat_bias_ma60: float
    overheat_rsi14: float
    oversold_rsi14: float


class DefenseCfg(BaseModel):
    consec_losses_half_risk: int
    dd_half_risk: float
    dd_circuit_breaker: float
    defensive_risk_scale: float
    defensive_max_positions: int
    recovery_window: int
    recovery_win_rate: float


class ForwardCfg(BaseModel):
    initial_budget: int = 40000
    reset_inception_date: str = "2026-12-03"
    defer_etf_on_date: str = "2026-12-03"
    enable_surge_in_bear: bool = True
    bear_surge_max_positions: int = 2
    bear_surge_risk_scale: float = 0.75


class Config(BaseModel):
    capital: int
    market_filter: MarketFilterCfg
    liquidity: LiquidityCfg
    trend: TrendCfg
    chip: ChipCfg
    breakout: BreakoutCfg
    surge: SurgeCfg = SurgeCfg()
    scoring: ScoringCfg = ScoringCfg()
    risk: RiskCfg
    exit: ExitCfg
    fees: FeesCfg
    ai: AICfg
    global_market: GlobalMarketCfg
    evaluation: EvaluationCfg
    etf: ETFCfg
    defense: DefenseCfg
    forward: ForwardCfg = ForwardCfg()
    watchlist: list[str] = []


DEFAULT_PATH = Path(__file__).resolve().parent.parent / "config.yaml"


def load_config(path: str | Path | None = None) -> Config:
    with open(path or DEFAULT_PATH, encoding="utf-8") as f:
        return Config(**yaml.safe_load(f))
