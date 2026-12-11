"""Stock screener. Evaluates the LAST row of the given frames (as_of = last date).

Supports dual-mode entry triggers (rule 12):
  - BREAKOUT: close > prior 10d high (or prior 20d close high), vol >= 1.3x 5d avg, red candle >= 70%
  - PULLBACK: confirmed uptrend pulled back within 3.5% above 20MA with red support-bounce candle
Callers must truncate frames to as_of (rule 2). Missing data => condition fails (rule 5).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

import pandas as pd

from .config import Config
from .indicators import (
    amplitude,
    atr,
    close_position,
    pct_return,
    prior_avg_volume,
    prior_close_high,
    prior_high,
    sma,
)

CONDITIONS = [
    "liquidity", "revenue", "trend", "rel_strength", "amplitude",
    "chip_days", "chip_ratio", "breakout", "volume", "candle",
]


@dataclass
class StockResult:
    code: str
    checks: dict[str, bool]
    metrics: dict[str, float]
    notes: list[str] = field(default_factory=list)
    ex_div_flag: bool = False
    setup_type: str = "NONE"

    @property
    def passed(self) -> bool:
        return all(self.checks.values())

    @property
    def failed(self) -> list[str]:
        return [k for k, v in self.checks.items() if not v]

    @property
    def near_miss(self) -> bool:
        return len(self.failed) == 1


def _num(x) -> Optional[float]:
    return None if x is None or pd.isna(x) else float(x)


def evaluate_stock(
    code: str,
    df: pd.DataFrame,
    index_ret20: float,
    inst: Optional[pd.DataFrame],
    revenue_yoy: Optional[float],
    cfg: Config,
    ex_div_within_window: bool = False,
) -> StockResult:
    """df cols: open high low close volume turnover. inst cols: foreign_net trust_net (shares)."""
    checks = {c: False for c in CONDITIONS}
    m: dict[str, float] = {}
    notes: list[str] = []
    need = max(
        cfg.trend.ma_long + 1,
        cfg.trend.mid_return_window + 1,
        cfg.liquidity.turnover_window,
        cfg.breakout.close_high_window + 1,
        cfg.trend.amplitude_window + 1,
        cfg.risk.atr_window + 1,
    )
    if len(df) < need:
        notes.append(f"history<{need}")
        return StockResult(code, checks, m, notes, ex_div_within_window)

    t, lq, bo, ch = cfg.trend, cfg.liquidity, cfg.breakout, cfg.chip
    tail_df = df.iloc[-need:]
    last = tail_df.iloc[-1]
    ma_s, ma_l = sma(tail_df["close"], t.ma_short), sma(tail_df["close"], t.ma_long)

    # 1. liquidity
    avg_turn = _num(tail_df["turnover"].rolling(lq.turnover_window).mean().iloc[-1])
    m["avg_turnover_20"] = avg_turn if avg_turn is not None else float("nan")
    checks["liquidity"] = avg_turn is not None and avg_turn >= lq.min_avg_turnover

    # 2. revenue
    if revenue_yoy is None:
        notes.append("revenue_missing")
    else:
        m["revenue_yoy"] = revenue_yoy
        checks["revenue"] = revenue_yoy >= lq.min_revenue_yoy

    # 3. trend
    c, s, l = float(last["close"]), _num(ma_s.iloc[-1]), _num(ma_l.iloc[-1])
    s_prev = _num(ma_s.iloc[-2])
    m.update(close=c, ma20=s or float("nan"), ma60=l or float("nan"))
    checks["trend"] = None not in (s, l, s_prev) and c > s > l and s > s_prev

    # 4. relative strength + medium-term (60d) momentum for multi-factor ranking
    ret = _num(pct_return(tail_df["close"], t.return_window).iloc[-1])
    ret_mid = _num(pct_return(tail_df["close"], t.mid_return_window).iloc[-1])
    m["ret20"] = ret if ret is not None else float("nan")
    m["ret60"] = ret_mid if ret_mid is not None else float("nan")
    checks["rel_strength"] = ret is not None and ret > index_ret20

    # 5. prior-10d consolidation amplitude (excludes today's breakout bar)
    amp = _num(amplitude(tail_df, t.amplitude_window).iloc[-1])
    m["amp10"] = amp if amp is not None else float("nan")
    checks["amplitude"] = amp is not None and amp <= t.max_amplitude

    # 6 & 7. institutional chips (combined hard gate + separate foreign/trust metrics for scoring)
    if inst is None or len(inst) < ch.window:
        notes.append("inst_missing")
    else:
        tail = inst.iloc[-ch.window:]
        f_net = tail["foreign_net"]
        t_net = tail["trust_net"]
        net = f_net + t_net
        vol = tail_df["volume"].iloc[-ch.window:].sum()
        days = int((net > 0).sum())
        f_days = int((f_net > 0).sum())
        t_days = int((t_net > 0).sum())
        ratio = float(net.sum() / vol) if vol > 0 else float("nan")
        f_ratio = float(f_net.sum() / vol) if vol > 0 else float("nan")
        t_ratio = float(t_net.sum() / vol) if vol > 0 else float("nan")
        vol_today = float(last["volume"])
        inst_today = float(net.iloc[-1] / vol_today) if vol_today > 0 else 0.0
        m["chip_buy_days"], m["chip_ratio"] = days, ratio
        m["foreign_buy_days"], m["trust_buy_days"] = f_days, t_days
        m["foreign_ratio"], m["trust_ratio"] = f_ratio, t_ratio
        m["inst_today_ratio"] = inst_today
        checks["chip_days"] = days >= ch.min_buy_days
        checks["chip_ratio"] = (not pd.isna(ratio)) and ratio >= ch.min_net_buy_ratio

    # 8, 9, 10. Mode A (Breakout / Surge Ignition) vs Mode B (Pullback to 20MA support)
    prev_c = float(tail_df["close"].iloc[-2])
    day_ret = (c / prev_c - 1.0) if prev_c > 0 else 0.0
    m["day_ret"] = day_ret

    ph = _num(prior_high(tail_df, bo.high_window).iloc[-1])
    pch20 = _num(prior_close_high(tail_df, bo.close_high_window).iloc[-1])
    m["prior_high"] = ph if ph is not None else float("nan")
    m["prior_close_high20"] = pch20 if pch20 is not None else float("nan")

    pv = _num(prior_avg_volume(tail_df, bo.volume_window).iloc[-1])
    vol_now = float(last["volume"])
    vol_r = vol_now / pv if pv else float("nan")
    m["vol_ratio"] = vol_r

    cp = _num(close_position(tail_df).iloc[-1])
    m["close_pos"] = cp if cp is not None else float("nan")
    is_red = c > float(last["open"])

    bo_price_ok = (ph is not None and c > ph) or (pch20 is not None and c > pch20)
    bo_vol_ok = pv is not None and pv > 0 and vol_now >= bo.volume_multiple * pv
    bo_candle_ok = is_red and cp is not None and cp >= bo.min_close_position

    dist_ma20 = (c - s) / s if (s is not None and s > 0) else 999.0
    m["dist_ma20"] = dist_ma20
    pullback_ok = (
        bo.enable_pullback
        and checks["trend"]
        and 0.0 < dist_ma20 <= bo.pullback_max_dist_ma20
        and is_red
        and cp is not None
        and cp >= bo.pullback_min_close_position
        and pv is not None
        and pv > 0
        and vol_now >= bo.pullback_min_volume_multiple * pv
    )

    setup = "NONE"
    if bo_price_ok and bo_vol_ok and bo_candle_ok:
        checks["breakout"] = True
        checks["volume"] = True
        checks["candle"] = True
        if day_ret >= 0.045 and (not pd.isna(vol_r)) and vol_r >= 1.8 and cp is not None and cp >= 0.80:
            setup = "SURGE"
        else:
            setup = "BREAKOUT"
    elif pullback_ok:
        checks["breakout"] = True
        checks["volume"] = True
        checks["candle"] = True
        setup = "PULLBACK"
    else:
        checks["breakout"] = bo_price_ok
        checks["volume"] = bo_vol_ok
        checks["candle"] = bo_candle_ok

    a = _num(atr(df, cfg.risk.atr_window).iloc[-1])
    m["atr14"] = a if a is not None else float("nan")
    m["low"] = float(last["low"])
    return StockResult(code, checks, m, notes, ex_div_within_window, setup_type=setup)


def score_stock_results(results: list[StockResult], cfg: Config) -> dict[str, float]:
    """Compute cross-sectional multi-factor score (0~100) across evaluated stocks.

    Factors (all higher-is-better percentile ranks):
      - revenue_yoy   (weight: cfg.scoring.weight_revenue)
      - ret60         (weight: cfg.scoring.weight_ret60)
      - foreign_ratio (weight: cfg.scoring.weight_foreign)
      - trust_ratio   (weight: cfg.scoring.weight_trust)
    Mutates `r.metrics["composite_score"]` in place and returns `{code: score}`.
    """
    if not results:
        return {}
    sc = cfg.scoring
    weights = [
        ("revenue_yoy", sc.weight_revenue),
        ("ret60", sc.weight_ret60),
        ("foreign_ratio", sc.weight_foreign),
        ("trust_ratio", sc.weight_trust),
    ]
    total_w = sum(w for _, w in weights if w > 0)
    if total_w <= 0:
        return {r.code: 0.0 for r in results}

    rows = {
        r.code: {k: r.metrics.get(k, float("nan")) for k, _ in weights}
        for r in results
    }
    frame = pd.DataFrame.from_dict(rows, orient="index")
    pct_frame = pd.DataFrame(0.0, index=frame.index, columns=frame.columns)
    for col, w in weights:
        if w <= 0:
            continue
        valid = frame[col].dropna()
        if not valid.empty:
            pct_frame.loc[valid.index, col] = valid.rank(pct=True)

    scores: dict[str, float] = {}
    for r in results:
        val = sum(w * float(pct_frame.at[r.code, col]) for col, w in weights if w > 0)
        score_100 = round((val / total_w) * 100.0, 4)
        r.metrics["composite_score"] = score_100
        scores[r.code] = score_100
    return scores


def funnel(results: list[StockResult]) -> list[tuple[str, int]]:
    """Sequential gate counts: how many survive each condition in CONDITIONS order."""
    out = [("universe", len(results))]
    alive = results
    for cond in CONDITIONS:
        alive = [r for r in alive if r.checks[cond]]
        out.append((cond, len(alive)))
    return out


def scan_surge_radar(u, cfg: Config, max_items: int | None = None) -> list[dict]:
    """Scan TWSE+TPEX universe for short-term explosive surge stocks (雙軌：漲停前蓄勢起漲 + 強勢漲停延續).

    Dual-stage design (backed by 665-day historical event study & backtest):
      - PRE_IGNITION (`min_day_ret <= day_ret < pre_ignition_max_ret`, default 2.5%~7.5%):
        Captures high-volume breakout ignitions BEFORE hitting limit-up so intraday/open entries
        are actually fillable. Ranked by multi-factor pre-ignition score (sweet-spot return +
        volume expansion + institutional chips + 20d momentum + revenue YoY), NOT raw `day_ret`.
        Reserved up to `cfg.surge.pre_ignition_slots` slots first so already-limit-up stocks
        never crowd out actionable pre-ignition setups.
      - LIMIT_UP_MOMENTUM (`day_ret >= pre_ignition_max_ret`):
        Tracks Day-1 strong momentum / limit-up breakouts for next-day open limit-order tracking
        (`open <= close + 0.5*ATR14`), while explicitly flagging `is_locked_limit_up` so midday
        execution never falsely fills unbuyable locked-up stocks.
    """
    import math
    from .defense import floor_tw_tick
    from .fees import broker_fee, round_trip_pnl
    from .sizing import initial_stop

    sg = cfg.surge
    eff_max = max_items if max_items is not None else sg.max_items
    dispositions: set[str] = getattr(u, "dispositions", set()) or set()
    names: dict[str, str] = getattr(u, "names", {}) or {}
    mtypes: dict[str, str] = getattr(u, "market_type", {}) or {}
    ref_cap = float(cfg.forward.initial_budget)
    pre_items: list[dict] = []
    lu_items: list[dict] = []

    for code, df in u.prices.items():
        if code in dispositions or len(df) < 25:
            continue
        tail_df = df.iloc[-25:]
        last = tail_df.iloc[-1]
        c = float(last["close"])
        prev_c = float(tail_df["close"].iloc[-2])
        if c < cfg.liquidity.min_price or prev_c <= 0:
            continue
        day_ret = c / prev_c - 1.0
        if day_ret < sg.min_day_ret:
            continue

        avg_turn = float(tail_df["turnover"].iloc[-cfg.liquidity.turnover_window:].mean())
        if avg_turn < cfg.liquidity.min_avg_turnover and float(last["turnover"]) < cfg.liquidity.min_avg_turnover * 1.5:
            continue

        ma20_s = sma(tail_df["close"], 20)
        ma20_now = _num(ma20_s.iloc[-1])
        ma20_prev = _num(ma20_s.iloc[-2])
        if ma20_now is None or ma20_prev is None or c <= ma20_now or ma20_now < ma20_prev:
            continue

        hi, lo, op = float(last["high"]), float(last["low"]), float(last["open"])
        is_locked_lu = day_ret >= sg.locked_limit_up_ret and (hi - lo) <= 1e-9
        cp = 1.0 if is_locked_lu else ((c - lo) / (hi - lo) if hi > lo else 0.0)
        if (not is_locked_lu and c <= op) or cp < sg.min_close_pos:
            continue

        pv = _num(prior_avg_volume(tail_df, cfg.breakout.volume_window).iloc[-1])
        vol_now = float(last["volume"])
        vol_r = (vol_now / pv) if (pv and pv > 0) else 0.0
        if vol_r < sg.min_vol_ratio:
            continue

        ph10 = _num(prior_high(tail_df, cfg.breakout.high_window).iloc[-1])
        pch20 = _num(prior_close_high(tail_df, cfg.breakout.close_high_window).iloc[-1])
        if not ((ph10 is not None and c > ph10) or (pch20 is not None and c > pch20)):
            continue

        inst_df = u.inst.get(code)
        inst1_ratio = 0.0
        chip5_ratio = 0.0
        if inst_df is not None and len(inst_df) >= 5:
            itail = inst_df.iloc[-5:]
            net5 = itail["foreign_net"] + itail["trust_net"]
            v5 = float(tail_df["volume"].iloc[-5:].sum())
            chip5_ratio = float(net5.sum() / v5) if v5 > 0 else 0.0
            inst1_ratio = float(net5.iloc[-1] / vol_now) if vol_now > 0 else 0.0
        if inst1_ratio < sg.min_inst_ratio and chip5_ratio < sg.min_inst_ratio:
            continue

        rev_yoy = u.revenue_yoy.get(code)
        if rev_yoy is not None and rev_yoy < 0.0:
            continue

        atr_val = _num(atr(df, cfg.risk.atr_window).iloc[-1])
        if atr_val is None or atr_val <= 0:
            continue

        raw_stop = initial_stop(c, atr_val, lo, ma20_now, cfg)
        stop_trig = floor_tw_tick(raw_stop)
        if stop_trig >= c:
            stop_trig = floor_tw_tick(c * 0.94)
        limit_buy = floor_tw_tick(c + cfg.risk.gap_atr_multiple * atr_val)
        lu_px = floor_tw_tick(c * 1.10)
        tp20_px = floor_tw_tick(c * (1.0 + cfg.exit.surge_tp_short_pct))
        tp30_px = floor_tw_tick(c * (1.0 + cfg.exit.surge_tp_wave_pct))

        risk_per_sh = max(0.5, limit_buy - stop_trig)
        by_risk = math.floor((ref_cap * cfg.risk.max_risk_per_trade) / risk_per_sh)
        by_cap = math.floor((ref_cap * cfg.risk.max_position_pct) / limit_buy)
        sug_sh = max(1, min(by_risk, by_cap))
        est_cost = round(limit_buy * sug_sh + broker_fee(limit_buy * sug_sh, cfg.fees))
        est_stop_loss = round(round_trip_pnl(limit_buy, stop_trig, sug_sh, cfg.fees).net)
        est_lu_net = round(round_trip_pnl(limit_buy, lu_px, sug_sh, cfg.fees).net)
        est_tp20_net = round(round_trip_pnl(limit_buy, tp20_px, sug_sh, cfg.fees).net)
        est_tp30_net = round(round_trip_pnl(limit_buy, tp30_px, sug_sh, cfg.fees).net)

        ret20 = _num(pct_return(tail_df["close"], cfg.trend.return_window).iloc[-1]) or 0.0
        rev_bonus = min(max(rev_yoy, 0.0), 1.0) * 30.0 if rev_yoy is not None else 0.0
        is_pre_ignition = day_ret < sg.pre_ignition_max_ret
        stage_tag = "PRE_IGNITION" if is_pre_ignition else "LIMIT_UP_MOMENTUM"

        if is_pre_ignition:
            # Sweet-spot pre-limit-up score (peaks around +4.8%, rewards chips + 20d momentum + revenue)
            sweet_ret = max(0.0, 1.0 - abs(day_ret - 0.048) / 0.035) * 20.0
            surge_score = (
                sweet_ret
                + min(vol_r, 4.0) * 6.0
                + max(inst1_ratio, chip5_ratio) * 250.0
                + min(max(ret20, 0.0), 0.30) * 80.0
                + rev_bonus
            )
        else:
            surge_score = (
                min(day_ret, 0.10) * 200.0
                + min(vol_r, 5.0) * 6.0
                + max(inst1_ratio, chip5_ratio) * 250.0
                + min(max(ret20, 0.0), 0.30) * 60.0
                + rev_bonus
            )

        rec = {
            "code": code,
            "name": names.get(code, code),
            "industry": u.industry.get(code, "台股"),
            "market": "上櫃" if mtypes.get(code) == "tpex" else "上市",
            "close": round(c, 2),
            "day_ret": round(day_ret, 4),
            "vol_ratio": round(vol_r, 2),
            "close_pos": round(cp, 2),
            "inst_today_ratio": round(inst1_ratio, 4),
            "chip_ratio_5d": round(chip5_ratio, 4),
            "revenue_yoy": round(rev_yoy, 4) if rev_yoy is not None else None,
            "atr14": round(atr_val, 2),
            "limit_buy_price": limit_buy,
            "stop_trigger_price": stop_trig,
            "limit_up_price": lu_px,
            "tp20_price": tp20_px,
            "tp30_price": tp30_px,
            "suggested_shares": sug_sh,
            "est_cost": est_cost,
            "est_stop_net_pnl": est_stop_loss,
            "est_lu_net_pnl": est_lu_net,
            "est_tp20_net_pnl": est_tp20_net,
            "est_tp30_net_pnl": est_tp30_net,
            "surge_score": round(surge_score, 1),
            "surge_stage": stage_tag,
            "is_near_limit_up": day_ret >= 0.085,
            "is_locked_limit_up": is_locked_lu,
        }
        if is_pre_ignition:
            pre_items.append(rec)
        else:
            lu_items.append(rec)

    pre_items.sort(key=lambda x: (-x["surge_score"], x["code"]))
    lu_items.sort(key=lambda x: (-x["surge_score"], x["code"]))

    # Guarantee slot inclusion for both PRE_IGNITION and LIMIT_UP_MOMENTUM, then rank by
    # unified surge_score descending (backtest: +162.2% / Sharpe 2.37 / MDD 13.3% vs +117.5%!).
    pre_cap = min(sg.pre_ignition_slots, eff_max)
    picked = pre_items[:pre_cap]
    rem = eff_max - len(picked)
    if rem > 0:
        picked.extend(lu_items[:rem])
    rem2 = eff_max - len(picked)
    if rem2 > 0:
        picked.extend(pre_items[pre_cap : pre_cap + rem2])
    picked.sort(key=lambda x: (-x["surge_score"], x["code"]))
    return picked[:eff_max]
