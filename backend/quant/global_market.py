"""Global / US overnight market environment assessment (advisory only, rule 22)."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Optional

from .config import Config

GlobalRegime = Literal["BULLISH", "NEUTRAL", "CAUTION", "INCOMPLETE"]


@dataclass(frozen=True)
class GlobalMarketInput:
    sp500_chg: Optional[float] = None
    nasdaq_chg: Optional[float] = None
    sox_chg: Optional[float] = None
    tsm_chg: Optional[float] = None
    vix_close: Optional[float] = None
    usdtwd_chg: Optional[float] = None
    us10y_yield: Optional[float] = None


@dataclass(frozen=True)
class GlobalMarketAssessment:
    score: int
    regime: GlobalRegime
    warnings: list[str]
    data_complete: bool
    snapshot: GlobalMarketInput
    advisory_only: bool = True


def assess_global_market(inp: GlobalMarketInput, cfg: Config) -> GlobalMarketAssessment:
    gm = cfg.global_market
    core = (inp.sp500_chg, inp.nasdaq_chg, inp.sox_chg, inp.tsm_chg, inp.vix_close)
    if all(v is None for v in core):
        return GlobalMarketAssessment(
            score=50,
            regime="INCOMPLETE",
            warnings=["國際盤資料缺失，請留意外部市場波動"],
            data_complete=False,
            snapshot=inp,
        )

    data_complete = all(v is not None for v in core)
    score = 50
    warnings: list[str] = []
    if not data_complete:
        warnings.append("部分國際盤指標缺漏（資料不完整）")

    if inp.sp500_chg is not None:
        if inp.sp500_chg > 0.005:
            score += 8
        elif inp.sp500_chg < -0.01:
            score -= 10

    if inp.nasdaq_chg is not None:
        if inp.nasdaq_chg > 0.005:
            score += 8
        elif inp.nasdaq_chg < -0.01:
            score -= 10

    if inp.sox_chg is not None:
        if inp.sox_chg > 0.01:
            score += 12
        elif inp.sox_chg <= gm.sox_drop_warn:
            score -= 18
            warnings.append(f"費半指數重挫 ({inp.sox_chg:.2%})，電子權值與半導體恐承壓")

    if inp.tsm_chg is not None:
        if inp.tsm_chg > 0.01:
            score += 10
        elif inp.tsm_chg <= gm.tsm_drop_warn:
            score -= 15
            warnings.append(f"台積電 ADR 下跌 ({inp.tsm_chg:.2%})，留意台股開盤跳空壓力")

    if inp.vix_close is not None:
        if inp.vix_close >= gm.vix_danger_level:
            score -= 20
            warnings.append(f"VIX 恐慌指數飆高 ({inp.vix_close:.1f})，國際避險情緒升溫")
        elif inp.vix_close >= gm.vix_warn_level:
            score -= 10
            warnings.append(f"VIX 指數偏高 ({inp.vix_close:.1f})，短線波動放大")
        elif inp.vix_close < 18.0:
            score += 8

    if inp.usdtwd_chg is not None and inp.usdtwd_chg > 0.004:
        score -= 5
        warnings.append(f"美元兌台幣走升 ({inp.usdtwd_chg:.2%})，留意熱錢匯出壓力")

    score = max(0, min(100, score))
    if score >= gm.bull_score_min:
        regime: GlobalRegime = "BULLISH"
    elif score <= gm.bear_score_max:
        regime = "CAUTION"
    else:
        regime = "NEUTRAL"

    return GlobalMarketAssessment(
        score=score,
        regime=regime,
        warnings=warnings,
        data_complete=data_complete,
        snapshot=inp,
    )


def make_mock_global_market(scenario: str = "normal") -> GlobalMarketInput:
    presets = {
        "bull": GlobalMarketInput(0.011, 0.014, 0.022, 0.018, 14.8, -0.002, 4.15),
        "normal": GlobalMarketInput(0.003, 0.004, 0.006, 0.005, 17.5, 0.0005, 4.25),
        "selloff": GlobalMarketInput(-0.018, -0.024, -0.038, -0.032, 33.5, 0.006, 4.55),
        "missing": GlobalMarketInput(),
    }
    return presets.get(scenario, presets["normal"])
