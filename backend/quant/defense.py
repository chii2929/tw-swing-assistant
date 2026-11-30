"""TWSE tick-size order ticket helper + 3-tier drawdown defense & failure attribution."""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal

from .config import Config
from .exit_machine import ClosedTrade

DefenseMode = Literal["NORMAL", "DEFENSIVE_HALF", "CIRCUIT_BREAKER"]


def tw_tick_size(price: float, is_etf: bool = False) -> float:
    if is_etf:
        return 0.01 if price < 50.0 else 0.05
    if price < 10.0:
        return 0.01
    if price < 50.0:
        return 0.05
    if price < 100.0:
        return 0.1
    if price < 500.0:
        return 0.5
    if price < 1000.0:
        return 1.0
    return 5.0


def floor_tw_tick(price: float, is_etf: bool = False) -> float:
    """Round DOWN to nearest valid TWSE tick so limit orders are never rejected or over-chased."""
    if price <= 0:
        return 0.0
    tick = tw_tick_size(price, is_etf=is_etf)
    steps = math.floor((price + 1e-9) / tick)
    return round(steps * tick, 2)


@dataclass(frozen=True)
class DefenseStatus:
    mode: DefenseMode
    label: str
    risk_scale: float
    effective_risk_pct: float
    max_positions: int
    consecutive_losses: int
    current_drawdown: float
    reason: str


def evaluate_defense_mode(
    forward_trades: list[ClosedTrade],
    current_drawdown: float,
    cfg: Config,
) -> DefenseStatus:
    """Evaluate dynamic position scaling strictly from post-inception forward trades."""
    dc = cfg.defense
    base_risk = cfg.risk.max_risk_per_trade

    consec_losses = 0
    for tr in reversed(forward_trades):
        if tr.net_pnl <= 0:
            consec_losses += 1
        else:
            break

    if current_drawdown >= dc.dd_circuit_breaker:
        return DefenseStatus(
            mode="CIRCUIT_BREAKER",
            label="🔴 熔斷暫停新倉",
            risk_scale=0.0,
            effective_risk_pct=0.0,
            max_positions=0,
            consecutive_losses=consec_losses,
            current_drawdown=round(current_drawdown, 4),
            reason=f"實操帳戶回撤達 {current_drawdown:.1%} (>= {dc.dd_circuit_breaker:.0%})，啟動熔斷保護本金，暫停個股新買進。",
        )

    if consec_losses >= dc.consec_losses_half_risk or current_drawdown >= dc.dd_half_risk:
        scale = dc.defensive_risk_scale
        return DefenseStatus(
            mode="DEFENSIVE_HALF",
            label="🟡 防守降檔（風險減半）",
            risk_scale=scale,
            effective_risk_pct=round(base_risk * scale, 4),
            max_positions=dc.defensive_max_positions,
            consecutive_losses=consec_losses,
            current_drawdown=round(current_drawdown, 4),
            reason=(
                f"偵測到連續虧損 {consec_losses} 筆 / 實操回撤 {current_drawdown:.1%}，"
                f"單筆風險自動由 {base_risk:.2%} 縮減為 {base_risk * scale:.2%}，持倉上限降為 {dc.defensive_max_positions} 檔。"
            ),
        )

    return DefenseStatus(
        mode="NORMAL",
        label="🟢 正常標準檔位",
        risk_scale=1.0,
        effective_risk_pct=base_risk,
        max_positions=cfg.risk.max_positions,
        consecutive_losses=consec_losses,
        current_drawdown=round(current_drawdown, 4),
        reason="實操風控狀態正常，維持單筆 1.5% 最大風險與 4 檔上限。",
    )


@dataclass(frozen=True)
class FailureAttribution:
    total_losses: int
    false_breakout_count: int
    time_stop_count: int
    wave_reversal_count: int
    dominant_issue: str
    adjustment_advice: list[str]


def analyze_failures(trades: list[ClosedTrade]) -> FailureAttribution:
    losses = [t for t in trades if t.net_pnl <= 0]
    if not losses:
        return FailureAttribution(
            total_losses=0,
            false_breakout_count=0,
            time_stop_count=0,
            wave_reversal_count=0,
            dominant_issue="尚無虧損樣本",
            adjustment_advice=["目前無停損紀錄，維持既有 config.yaml 參數即可，切勿頻繁改參數避免過度擬合。"],
        )

    fb = sum(1 for t in losses if t.exit_reason == "STOP_LOSS" and t.hold_days <= 2)
    ts = sum(1 for t in losses if t.exit_reason == "TIME_STOP")
    wr = len(losses) - fb - ts
    n = len(losses)

    advice: list[str] = []
    if n >= 2 and fb / n >= 0.5:
        dom = "突破隔日假突破偏多"
        advice.append("近半數以上虧損於買進 2 日內觸及停損（假突破）：可評估將 config.yaml 中 breakout.volume_multiple 由 1.5 調高至 1.8，或將 trend.max_amplitude 由 12% 縮緊至 10%。")
        advice.append("請確認隔日開盤掛單嚴守「最高限價單上限」，絕不市價追高。")
    elif n >= 2 and ts / n >= 0.5:
        dom = "買進後動能停滯（時間停損偏多）"
        advice.append("多數虧損來自滿 7 日漲幅未達 3%：代表盤勢偏輪動無延續性，建議提高 chip.min_net_buy_ratio 至 4% 只挑法人重倉鎖碼股。")
    elif n >= 2 and wr / n >= 0.5:
        dom = "波段中途拉回跌破停損"
        advice.append("進場初期有獲利但隨後回吐破線：可觀察是否受美股/費半波動影響，於獲利達 0.8R~1R 時確實執行上移保本停損。")
    else:
        dom = "正常策略耗損分佈"
        advice.append("停損型態分散屬波段策略正常摩擦成本，無須修改策略參數，由單筆 1.5% 風控與連敗自動減半機制保護即可。")

    return FailureAttribution(
        total_losses=n,
        false_breakout_count=fb,
        time_stop_count=ts,
        wave_reversal_count=wr,
        dominant_issue=dom,
        adjustment_advice=advice,
    )
