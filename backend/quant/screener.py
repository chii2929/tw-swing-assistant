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
        m["chip_buy_days"], m["chip_ratio"] = days, ratio
        m["foreign_buy_days"], m["trust_buy_days"] = f_days, t_days
        m["foreign_ratio"], m["trust_ratio"] = f_ratio, t_ratio
        checks["chip_days"] = days >= ch.min_buy_days
        checks["chip_ratio"] = (not pd.isna(ratio)) and ratio >= ch.min_net_buy_ratio

    # 8, 9, 10. Mode A (Breakout) vs Mode B (Pullback to 20MA support)
    ph = _num(prior_high(tail_df, bo.high_window).iloc[-1])
    pch20 = _num(prior_close_high(tail_df, bo.close_high_window).iloc[-1])
    m["prior_high"] = ph if ph is not None else float("nan")
    m["prior_close_high20"] = pch20 if pch20 is not None else float("nan")

    pv = _num(prior_avg_volume(tail_df, bo.volume_window).iloc[-1])
    vol_now = float(last["volume"])
    m["vol_ratio"] = vol_now / pv if pv else float("nan")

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
