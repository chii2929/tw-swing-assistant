"""Core-Satellite ETF allocator & timing advisor for 006208 + 00631L (正二)."""
from __future__ import annotations

import math
from dataclasses import dataclass

import pandas as pd

from .config import Config
from .indicators import sma


def rsi(series: pd.Series, window: int = 14) -> pd.Series:
    delta = series.diff()
    gain = delta.clip(lower=0.0).ewm(alpha=1 / window, adjust=False, min_periods=window).mean()
    loss = (-delta.clip(upper=0.0)).ewm(alpha=1 / window, adjust=False, min_periods=window).mean()
    rs = gain / loss.where(loss > 1e-12, 1e-12)
    return 100.0 - (100.0 / (1.0 + rs))


@dataclass(frozen=True)
class ETFActionAdvice:
    code: str
    name: str
    price: float
    signal: str
    signal_label: str
    target_weight: float
    current_shares: int
    current_value: float
    current_weight: float
    rebalance_delta_shares: int
    monthly_buy_shares: int
    monthly_alloc_ntd: int
    reason: str
    dip_buy_price: float = 0.0
    ma60_ref_price: float = 0.0
    overheat_sell_price: float = 0.0
    taiex_dip_level: float = 0.0
    taiex_overheat_level: float = 0.0


@dataclass(frozen=True)
class ETFAllocationPlan:
    total_capital: float
    monthly_budget: float
    swing_pool_target_ntd: int
    etf_pool_target_ntd: int
    monthly_to_swing_ntd: int
    taiex_close: float
    taiex_ma20: float
    taiex_ma60: float
    bias_ma60: float
    rsi14: float
    drawdown_60d: float
    is_bear_protection: bool
    regime_summary: str
    etf_006208: ETFActionAdvice
    etf_00631l: ETFActionAdvice


def compute_etf_plan(
    index_df: pd.DataFrame,
    price_006208: float,
    price_00631l: float,
    cfg: Config,
    existing_cash_budget: float | None = None,
    monthly_budget: float | None = None,
    held_006208_shares: int = 0,
    held_00631l_shares: int = 0,
) -> ETFAllocationPlan:
    ec = cfg.etf
    cash_budget = float(existing_cash_budget if existing_cash_budget is not None else cfg.capital)
    m_budget = float(monthly_budget if monthly_budget is not None else ec.default_monthly_budget)

    val_6208 = held_006208_shares * price_006208
    val_631l = held_00631l_shares * price_00631l
    total_cap = max(1.0, cash_budget + val_6208 + val_631l)

    close = float(index_df["close"].iloc[-1])
    ma20_s = sma(index_df["close"], 20)
    ma60_s = sma(index_df["close"], 60)
    ma20 = float(ma20_s.iloc[-1])
    ma60 = float(ma60_s.iloc[-1])
    ma60_prev = float(ma60_s.iloc[-2])
    is_bear = close < ma60 and ma60 < ma60_prev

    bias60 = close / ma60 - 1.0 if ma60 > 0 else 0.0
    rsi_val = float(rsi(index_df["close"], 14).iloc[-1])
    if pd.isna(rsi_val):
        rsi_val = 50.0
    hi60 = float(index_df["high"].iloc[-60:].max())
    dd60 = (hi60 - close) / hi60 if hi60 > 0 else 0.0

    # Dynamic target weights based on market regime
    w_6208 = ec.weight_006208  # 35%
    w_631l = ec.weight_00631l  # 15%
    cur_w_631l = val_631l / total_cap

    is_overheated = bias60 >= ec.overheat_bias_ma60 or rsi_val >= ec.overheat_rsi14
    is_dip = dd60 >= ec.dip_drawdown_006208
    is_oversold = rsi_val <= ec.oversold_rsi14

    if is_bear:
        w_631l = ec.bear_cap_00631l  # cap at 5% to avoid 2x volatility decay
        # Plan A: do NOT catch falling knives with 40% lump-sum in bear markets;
        # phase into core 006208 across tranches and only step up when reclaiming 20MA or deeply oversold
        reclaim_or_oversold = (close >= ma20) or is_oversold
        if reclaim_or_oversold:
            w_6208 = ec.bear_core_weight
            regime_txt = (
                f"空頭保護期（分批方案A·轉強/超賣）：正二嚴控 <=5%，"
                f"006208 依分 {ec.bear_tranche_count} 批上限承接至 {w_6208*100:.0f}%，其餘保現金"
            )
        else:
            w_6208 = round(ec.bear_core_weight / max(1, ec.bear_tranche_count), 3)
            regime_txt = (
                f"空頭保護期（分批方案A·未站回月線）：正二嚴控 <=5%，"
                f"006208 僅維持首筆底倉 {w_6208*100:.0f}% 不接刀，待站回 20MA 或 RSI<={ec.oversold_rsi14:.0f} 再分批加碼"
            )
    elif is_overheated:
        w_631l = 0.10  # trim 00631L from 15% down to 10% to lock profits
        regime_txt = f"大盤高檔過熱（季線乖離 {bias60:+.1%} / RSI {rsi_val:.1f}）：建議正二逢高減碼鎖利"
    elif is_dip or is_oversold:
        w_6208 = 0.40
        regime_txt = f"大盤回檔修正（近60日回檔 -{dd60:.1%}）：啟動 006208 逢低加碼時機"
    else:
        regime_txt = "多頭穩健期：維持 35% 006208 + 15% 00631L + 50% 個股波段標準雙池配置"

    w_swing = max(0.0, 1.0 - w_6208 - w_631l)

    # Monthly budget split (default 50% ETF pool / 50% swing pool, tilted in bear/overheat)
    if is_bear:
        m_6208_ratio, m_631l_ratio = 0.60, 0.00
    elif is_overheated:
        m_6208_ratio, m_631l_ratio = 0.35, 0.00
    elif is_dip or is_oversold:
        m_6208_ratio, m_631l_ratio = 0.45, 0.20
    else:
        m_6208_ratio, m_631l_ratio = w_6208, w_631l

    m_ntd_6208 = int(round(m_budget * m_6208_ratio))
    m_ntd_631l = int(round(m_budget * m_631l_ratio))
    m_ntd_swing = max(0, int(round(m_budget)) - m_ntd_6208 - m_ntd_631l)

    m_shares_6208 = math.floor(m_ntd_6208 / price_006208) if price_006208 > 0 else 0
    m_shares_631l = math.floor(m_ntd_631l / price_00631l) if price_00631l > 0 else 0

    # 006208 signal & rebalance delta
    if is_dip:
        sig_6208 = ("BUY_VALUE_DIP", "🟢 逢低加碼買點", f"大盤自高點回檔 {dd60:.1%}，適合分批低接累積 006208 底倉")
    elif is_overheated:
        sig_6208 = ("HOLD_DCA", "🟡 維持定額不追高", "指數正乖離偏大，僅執行基礎定期買入，不額外單筆追價")
    else:
        sig_6208 = ("BUY_DCA", "🟢 定期定額配置", "趨勢平穩，按月穩健累積市值型核心部位")

    target_val_6208 = total_cap * w_6208
    delta_6208 = int(round((target_val_6208 - val_6208) / price_006208)) if price_006208 > 0 else 0

    # 00631L signal & high-trim / buy logic
    target_val_631l = total_cap * w_631l
    raw_delta_631l = int(round((target_val_631l - val_631l) / price_00631l)) if price_00631l > 0 else 0

    if is_bear:
        sig_631l = (
            "BEAR_REDUCE",
            "🔴 空頭減碼避險",
            "大盤跌破下彎 60MA，正二具雙倍跌幅與盤整耗損，建議減碼至 5% 以下",
        )
    elif is_overheated or cur_w_631l > ec.max_weight_00631l:
        # Ensure we suggest trimming at least 20% of held shares if overheated & holding
        if held_00631l_shares > 0 and raw_delta_631l >= 0:
            raw_delta_631l = -max(1, math.floor(held_00631l_shares * 0.25))
        sig_631l = (
            "SELL_HIGH_LOCK",
            "🟠 高點減碼鎖利",
            f"季線正乖離 {bias60:+.1%} / 佔比 {cur_w_631l:.1%} 偏高，建議逢高減碼正二鎖住獲利！",
        )
    elif is_oversold:
        sig_631l = (
            "BUY_OVERSOLD",
            "🟢 恐慌急跌低接",
            f"RSI14 降至 {rsi_val:.1f} 極度超賣區，可分批低接正二博取反彈",
        )
    elif close > ma20 > ma60:
        sig_631l = (
            "BUY_TREND",
            "🟢 順勢持有/配置",
            "大盤站穩 20MA > 60MA 多頭排列且未過熱，可維持 15% 正二動能配置",
        )
    else:
        sig_631l = (
            "HOLD_WAIT",
            "⚪ 觀望不加碼",
            "盤勢震盪整理中，暫不新買正二以免承受橫盤波動耗損",
        )

    from .defense import floor_tw_tick

    taiex_dip_lvl = round(hi60 * (1.0 - ec.dip_drawdown_006208), 0)
    taiex_overheat_lvl = round(ma60 * (1.0 + ec.overheat_bias_ma60), 0)
    dip_rel = (taiex_dip_lvl / close - 1.0) if close > 0 else -ec.dip_drawdown_006208
    ma60_rel = (ma60 / close - 1.0) if close > 0 else 0.0
    over_rel = (taiex_overheat_lvl / close - 1.0) if close > 0 else ec.overheat_bias_ma60

    dip_px_6208 = floor_tw_tick(max(0.01, price_006208 * (1.0 + dip_rel)), is_etf=True)
    ma60_px_6208 = floor_tw_tick(max(0.01, price_006208 * (1.0 + ma60_rel)), is_etf=True)
    over_px_6208 = floor_tw_tick(max(0.01, price_006208 * (1.0 + over_rel)), is_etf=True)

    # 00631L has 2x daily beta to TAIEX
    dip_px_631l = floor_tw_tick(max(0.01, price_00631l * max(0.3, 1.0 + 2.0 * dip_rel)), is_etf=True)
    ma60_px_631l = floor_tw_tick(max(0.01, price_00631l * max(0.3, 1.0 + 2.0 * ma60_rel)), is_etf=True)
    over_px_631l = floor_tw_tick(max(0.01, price_00631l * max(0.3, 1.0 + 2.0 * over_rel)), is_etf=True)

    adv_6208 = ETFActionAdvice(
        code="006208",
        name="富邦台50",
        price=round(price_006208, 2),
        signal=sig_6208[0],
        signal_label=sig_6208[1],
        target_weight=round(w_6208, 3),
        current_shares=held_006208_shares,
        current_value=round(val_6208, 0),
        current_weight=round(val_6208 / total_cap, 4),
        rebalance_delta_shares=delta_6208,
        monthly_buy_shares=m_shares_6208,
        monthly_alloc_ntd=m_ntd_6208,
        reason=sig_6208[2],
        dip_buy_price=dip_px_6208,
        ma60_ref_price=ma60_px_6208,
        overheat_sell_price=over_px_6208,
        taiex_dip_level=taiex_dip_lvl,
        taiex_overheat_level=taiex_overheat_lvl,
    )

    adv_631l = ETFActionAdvice(
        code="00631L",
        name="元大台灣50正2",
        price=round(price_00631l, 2),
        signal=sig_631l[0],
        signal_label=sig_631l[1],
        target_weight=round(w_631l, 3),
        current_shares=held_00631l_shares,
        current_value=round(val_631l, 0),
        current_weight=round(val_631l / total_cap, 4),
        rebalance_delta_shares=raw_delta_631l,
        monthly_buy_shares=m_shares_631l,
        monthly_alloc_ntd=m_ntd_631l,
        reason=sig_631l[2],
        dip_buy_price=dip_px_631l,
        ma60_ref_price=ma60_px_631l,
        overheat_sell_price=over_px_631l,
        taiex_dip_level=taiex_dip_lvl,
        taiex_overheat_level=taiex_overheat_lvl,
    )

    return ETFAllocationPlan(
        total_capital=round(total_cap, 0),
        monthly_budget=round(m_budget, 0),
        swing_pool_target_ntd=int(round(total_cap * w_swing)),
        etf_pool_target_ntd=int(round(total_cap * (w_6208 + w_631l))),
        monthly_to_swing_ntd=m_ntd_swing,
        taiex_close=round(close, 1),
        taiex_ma20=round(ma20, 1),
        taiex_ma60=round(ma60, 1),
        bias_ma60=round(bias60, 4),
        rsi14=round(rsi_val, 1),
        drawdown_60d=round(dd60, 4),
        is_bear_protection=is_bear,
        regime_summary=regime_txt,
        etf_006208=adv_6208,
        etf_00631l=adv_631l,
    )
