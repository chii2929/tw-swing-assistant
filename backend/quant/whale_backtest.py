"""Big Shareholder (集保大戶 >=400張 & >=1,000張) tracking & zero-lookahead A/B backtest."""
from __future__ import annotations

from dataclasses import asdict
from typing import Optional

import numpy as np
import pandas as pd

from .backtest import run_backtest
from .config import Config
from .exit_machine import ClosedTrade, Position, bar_input_from_df, step_position
from .indicators import atr, sma
from .market_filter import market_state
from .screener import evaluate_stock, score_stock_results
from .sizing import Held, gap_ok, initial_stop, plan_entry
from .stats import compute_curve_stats, compute_trade_stats

LEVELS_400_PLUS = {
    "400,001-600,000",
    "600,001-800,000",
    "800,001-1,000,000",
    "more than 1,000,001",
}
LEVELS_1000_PLUS = {"more than 1,000,001"}


def build_whale_holding_frame(
    raw_df: pd.DataFrame,
    index: pd.DatetimeIndex,
) -> pd.DataFrame:
    """Build point-in-time daily whale holding frame (>=400 & >=1000 lots) aligned to `index`.

    Strictly enforces zero lookahead (Quant Rules #2 & #3):
    TDCC weekly data dated Friday D becomes visible starting the NEXT calendar day (D + 1d),
    so on trading day T only publications strictly before T are visible.
    """
    cols = [
        "pct_400", "delta_1w_400", "delta_4w_400", "consec_up_400",
        "pct_1000", "delta_1w_1000", "delta_4w_1000", "consec_up_1000",
    ]
    empty = pd.DataFrame(float("nan"), index=index, columns=cols)
    if raw_df is None or raw_df.empty or index.empty:
        return empty
    if "date" not in raw_df.columns or "HoldingSharesLevel" not in raw_df.columns:
        return empty

    df = raw_df.copy()
    df["date"] = pd.to_datetime(df["date"])
    df["percent"] = pd.to_numeric(df["percent"], errors="coerce").fillna(0.0)
    df["level"] = df["HoldingSharesLevel"].astype(str).str.strip()

    w400 = df[df["level"].isin(LEVELS_400_PLUS)].groupby("date")["percent"].sum().sort_index()
    w1000 = df[df["level"].isin(LEVELS_1000_PLUS)].groupby("date")["percent"].sum().sort_index()
    all_dates = w400.index.union(w1000.index).sort_values()
    if all_dates.empty:
        return empty

    weekly = pd.DataFrame(index=all_dates)
    weekly["pct_400"] = w400.reindex(all_dates).fillna(0.0)
    weekly["pct_1000"] = w1000.reindex(all_dates).fillna(0.0)

    for tag in ("400", "1000"):
        s = weekly[f"pct_{tag}"]
        d1 = s.diff(1)
        d4 = s.diff(4)
        consec = []
        streak = 0
        for val in d1:
            if pd.notna(val) and val > 0:
                streak += 1
            else:
                streak = 0
            consec.append(float(streak))
        weekly[f"delta_1w_{tag}"] = d1
        weekly[f"delta_4w_{tag}"] = d4
        weekly[f"consec_up_{tag}"] = consec

    # Effective date = publication date + 1 day (so Friday TDCC report takes effect Monday)
    weekly.index = weekly.index + pd.Timedelta(days=1)
    combined_idx = index.union(weekly.index).sort_values()
    aligned = weekly.reindex(combined_idx).ffill().reindex(index)
    return aligned[cols]


def make_synthetic_whale_frame(
    df: pd.DataFrame,
    inst: Optional[pd.DataFrame],
    seed: int,
) -> pd.DataFrame:
    """Deterministic weekly whale series correlated with medium-term trend & inst flow for offline mock/CI."""
    rng = np.random.default_rng(seed)
    index = df.index
    if index.empty:
        return build_whale_holding_frame(pd.DataFrame(), index)

    # Sample weekly points (every 5 business days)
    weekly_dates = index[::5]
    n_w = len(weekly_dates)
    base_400 = float(rng.uniform(32.0, 62.0))
    base_1000 = base_400 * float(rng.uniform(0.55, 0.78))

    pct_400 = [base_400]
    pct_1000 = [base_1000]
    for k in range(1, n_w):
        dt = weekly_dates[k]
        prev_dt = weekly_dates[k - 1]
        ret = float(df.loc[dt, "close"] / df.loc[prev_dt, "close"] - 1.0) if df.loc[prev_dt, "close"] > 0 else 0.0
        inst_bias = 0.0
        if inst is not None and dt in inst.index:
            sub = inst.loc[prev_dt:dt]
            net = float((sub["foreign_net"] + sub["trust_net"]).sum())
            vol = float(df.loc[prev_dt:dt, "volume"].sum())
            if vol > 0:
                inst_bias = np.clip(net / vol * 8.0, -0.6, 0.8)
        step400 = float(np.clip(ret * 6.0 + inst_bias + rng.normal(0.0, 0.35), -1.8, 2.0))
        step1000 = float(np.clip(step400 * 0.72 + rng.normal(0.0, 0.22), -1.5, 1.7))
        pct_400.append(float(np.clip(pct_400[-1] + step400, 5.0, 88.0)))
        pct_1000.append(float(np.clip(pct_1000[-1] + step1000, 2.0, min(pct_400[-1], 80.0))))

    weekly = pd.DataFrame(
        {"pct_400": pct_400, "pct_1000": pct_1000},
        index=weekly_dates,
    )
    for tag in ("400", "1000"):
        s = weekly[f"pct_{tag}"]
        d1 = s.diff(1)
        d4 = s.diff(4)
        streak = 0
        consec = []
        for val in d1:
            if pd.notna(val) and val > 0:
                streak += 1
            else:
                streak = 0
            consec.append(float(streak))
        weekly[f"delta_1w_{tag}"] = d1
        weekly[f"delta_4w_{tag}"] = d4
        weekly[f"consec_up_{tag}"] = consec

    weekly.index = weekly.index + pd.Timedelta(days=1)
    combined = index.union(weekly.index).sort_values()
    return weekly.reindex(combined).ffill().reindex(index)


def _run_whale_variant_backtest(
    u,
    cfg: Config,
    mode: str,
    tier: str = "400",
    start_idx: Optional[int] = None,
) -> dict:
    """Run point-in-time backtest with whale holding filter or ranking boost."""
    whale_map: dict[str, pd.DataFrame] = getattr(u, "whale_holdings", None) or {}
    dates = u.index.index
    warmup = max(
        cfg.trend.ma_long + 1,
        cfg.trend.mid_return_window + 1,
        cfg.market_filter.ma_window + 1,
        cfg.liquidity.turnover_window,
        cfg.breakout.high_window + 1,
        cfg.risk.atr_window + 1,
    )
    first_i = max(warmup - 1, start_idx or 0)
    dispositions: set[str] = getattr(u, "dispositions", set()) or set()

    cash = float(cfg.capital)
    peak_eq = cash
    positions: dict[str, Position] = {}
    pending: list[tuple[str, str, float, float, float, float]] = []
    closed_trades: list[ClosedTrade] = []
    curve_eq: list[float] = []
    curve_dates: list[str] = []

    delta_col = f"delta_1w_{tier}"

    for i in range(first_i, len(dates)):
        dt = dates[i]
        dt_str = str(dt.date()) if hasattr(dt, "date") else str(dt)

        for code, sig_date, prev_close, atr14_val, stop_px, _score in pending:
            full_df = u.prices.get(code)
            if full_df is None:
                continue
            df_t = full_df.loc[:dt]
            if df_t.empty or df_t.index[-1] != dt:
                continue
            open_px = float(df_t["open"].iloc[-1])
            if not gap_ok(prev_close, open_px, atr14_val, cfg):
                continue
            held = [
                Held(
                    code=c,
                    industry=u.industry.get(c, "未分類"),
                    market_value=float(u.prices[c].loc[:dt, "open"].iloc[-1]) * p.shares,
                )
                for c, p in positions.items()
            ]
            plan = plan_entry(code, u.industry.get(code, "未分類"), open_px, stop_px, held, cash, cfg)
            if not plan.approved:
                continue
            cash -= plan.cost
            positions[code] = Position(
                code=code, entry_date=dt_str, entry_price=open_px,
                shares=plan.shares, initial_shares=plan.shares,
                initial_stop=stop_px, current_stop=stop_px,
                highest_price=open_px, is_simulated=True,
            )
        pending = []

        for code in list(positions.keys()):
            pos = positions[code]
            df_t = u.prices[code].loc[:dt]
            if df_t.empty or df_t.index[-1] != dt:
                continue
            bar = bar_input_from_df(df_t, pos.entry_date, cfg)
            outcome = step_position(pos, bar, cfg)
            for tr in outcome.closed_trades:
                closed_trades.append(tr)
                cash += tr.exit_price * tr.shares - tr.sell_fee - tr.tax
            if outcome.position is None or outcome.position.shares <= 0:
                del positions[code]
            else:
                positions[code] = outcome.position

        mv = sum(
            float(u.prices[c].loc[:dt, "close"].iloc[-1]) * p.shares
            for c, p in positions.items()
            if not u.prices[c].loc[:dt].empty
        )
        eq = cash + mv
        peak_eq = max(peak_eq, eq)
        curve_eq.append(eq)
        curve_dates.append(dt_str)

        if i == len(dates) - 1:
            break
        mkt = market_state(u.index.loc[:dt], cfg)
        if not mkt.allow_new_entries:
            continue

        passed = []
        for code, full_df in u.prices.items():
            if code in positions or code in dispositions:
                continue
            df_t = full_df.loc[:dt]
            if df_t.empty or df_t.index[-1] != dt:
                continue
            inst_full = u.inst.get(code)
            inst_t = inst_full.loc[:dt] if inst_full is not None else None
            series_map = getattr(u, "revenue_yoy_series", None)
            if series_map and code in series_map:
                s_rev = series_map[code].loc[:dt]
                rev_val = None if s_rev.empty or pd.isna(s_rev.iloc[-1]) else float(s_rev.iloc[-1])
            else:
                rev_val = u.revenue_yoy.get(code)
            res = evaluate_stock(code, df_t, mkt.ret20, inst_t, rev_val, cfg)
            if not res.passed:
                continue

            # Point-in-time whale lookup (strictly <= dt)
            w_df = whale_map.get(code)
            w_delta = None
            if w_df is not None and not w_df.empty:
                w_sub = w_df.loc[:dt]
                if not w_sub.empty and pd.notna(w_sub[delta_col].iloc[-1]):
                    w_delta = float(w_sub[delta_col].iloc[-1])

            if mode == "hard_filter":
                if w_delta is None or w_delta <= 0.0:
                    continue
            passed.append((res, w_delta))

        scores = score_stock_results([r for r, _ in passed], cfg)
        ranked = []
        for res, w_delta in passed:
            base_s = scores.get(res.code, 0.0)
            if mode == "weighted_rank" and w_delta is not None:
                base_s += float(np.clip(w_delta, -1.5, 2.0)) * 0.45
            ranked.append((base_s, res))
        ranked.sort(key=lambda x: x[0], reverse=True)

        for sc, res in ranked:
            df_t = u.prices[res.code].loc[:dt]
            atr14_val = float(atr(df_t, cfg.risk.atr_window).iloc[-1])
            close_t = float(df_t["close"].iloc[-1])
            low_t = float(df_t["low"].iloc[-1])
            ma20_t = float(res.metrics["ma20"])
            stop_px = initial_stop(close_t, atr14_val, low_t, ma20_t, cfg)
            pending.append((res.code, dt_str, close_t, atr14_val, stop_px, sc))

    # Build lightweight EquityPoint-like objects for compute_curve_stats
    from .backtest import EquityPoint

    eq_pts = []
    pk = float(cfg.capital)
    for d_s, e_v in zip(curve_dates, curve_eq):
        pk = max(pk, e_v)
        dd = (pk - e_v) / pk if pk > 0 else 0.0
        eq_pts.append(EquityPoint(d_s, e_v, 0.0, 0.0, dd, 0))

    c_stats = compute_curve_stats(float(cfg.capital), eq_pts, cfg)
    t_stats = compute_trade_stats(closed_trades, cfg)
    return {
        "total_return": round(c_stats.total_return, 4),
        "cagr": round(c_stats.cagr, 4),
        "max_drawdown": round(c_stats.max_drawdown, 4),
        "sharpe": round(c_stats.sharpe, 2),
        "win_rate": round(t_stats.win_rate, 4),
        "profit_factor": round(t_stats.profit_factor, 2),
        "total_trades": t_stats.total_trades,
        "avg_r": round(t_stats.avg_r, 2),
        "final_equity": round(c_stats.final_equity, 0),
    }


def run_whale_ab_backtest(u, cfg: Config, data_source: str = "TDCC集保股權分散表") -> dict:
    """Compare Baseline vs >=400張 Hard Filter vs Weighted Rank (and >=1000張 reference)."""
    bt_base = run_backtest(u, cfg)
    c_base = compute_curve_stats(float(cfg.capital), bt_base.equity_curve, cfg)
    t_base = compute_trade_stats(bt_base.closed_trades, cfg)
    baseline = {
        "label": "原策略 (無大戶條件)",
        "total_return": round(c_base.total_return, 4),
        "cagr": round(c_base.cagr, 4),
        "max_drawdown": round(c_base.max_drawdown, 4),
        "sharpe": round(c_base.sharpe, 2),
        "win_rate": round(t_base.win_rate, 4),
        "profit_factor": round(t_base.profit_factor, 2),
        "total_trades": t_base.total_trades,
        "avg_r": round(t_base.avg_r, 2),
        "final_equity": round(c_base.final_equity, 0),
    }

    hard_400 = {
        "label": "+大戶(≥400張)週增硬門檻",
        **_run_whale_variant_backtest(u, cfg, mode="hard_filter", tier="400"),
    }
    weighted_400 = {
        "label": "+大戶(≥400張)增持加權排序",
        **_run_whale_variant_backtest(u, cfg, mode="weighted_rank", tier="400"),
    }
    hard_1000 = _run_whale_variant_backtest(u, cfg, mode="hard_filter", tier="1000")

    best_ret = max(hard_400["total_return"], weighted_400["total_return"])
    best_sh = max(hard_400["sharpe"], weighted_400["sharpe"])
    if best_ret > baseline["total_return"] + 0.01 and best_sh >= baseline["sharpe"]:
        verdict = "IMPROVED"
        summary = (
            f"大戶增持條件在回測中具正向增益：≥400張硬過濾報酬 {hard_400['total_return']*100:+.1f}%（Sharpe {hard_400['sharpe']}）、"
            f"加權排序報酬 {weighted_400['total_return']*100:+.1f}%，對照原策略 {baseline['total_return']*100:+.1f}%；"
            f"另對照 ≥1,000張硬過濾報酬為 {hard_1000['total_return']*100:+.1f}%（{hard_1000['total_trades']}筆）。"
        )
    elif best_sh > baseline["sharpe"] or hard_400["max_drawdown"] < baseline["max_drawdown"] - 0.01:
        verdict = "MIXED"
        summary = (
            f"加入大戶條件後風險調整報酬/回撤有改善（原MDD {baseline['max_drawdown']*100:.1f}% vs ≥400張 {hard_400['max_drawdown']*100:.1f}%），"
            f"但交易機會由 {baseline['total_trades']} 筆縮減至 {hard_400['total_trades']} 筆；建議採用「加權排序」而非硬刪除。"
            f"（≥1,000張對照報酬 {hard_1000['total_return']*100:+.1f}%）"
        )
    else:
        verdict = "NO_GAIN"
        summary = (
            f"在此回測區間內，加入大戶硬過濾報酬 {hard_400['total_return']*100:+.1f}% 未超越原策略 {baseline['total_return']*100:+.1f}%，"
            f"建議先作為「大戶增持追蹤榜」輔助觀察，不強制卡死原選股漏斗。（≥1,000張對照 {hard_1000['total_return']*100:+.1f}%）"
        )

    as_of = str(u.index.index[-1].date()) if not u.index.empty else ""
    return {
        "as_of": as_of,
        "tier_label": "≥400張主力 & ≥1,000張大戶雙軌對照",
        "baseline": baseline,
        "hard_filter": hard_400,
        "weighted_rank": weighted_400,
        "verdict": verdict,
        "summary": summary,
        "data_source": data_source,
    }


def build_whale_radar(u, top_n: int = 20) -> list[dict]:
    """Return stocks ranked by latest weekly big-shareholder (>=400 & >=1000 lots) increase."""
    whale_map: dict[str, pd.DataFrame] = getattr(u, "whale_holdings", None) or {}
    items: list[dict] = []
    for code, w_df in whale_map.items():
        if w_df is None or w_df.empty:
            continue
        df = u.prices.get(code)
        if df is None or len(df) < 6:
            continue
        last_w = w_df.iloc[-1]
        d1_400 = float(last_w["delta_1w_400"]) if pd.notna(last_w.get("delta_1w_400")) else 0.0
        d4_400 = float(last_w["delta_4w_400"]) if pd.notna(last_w.get("delta_4w_400")) else 0.0
        pct_400 = float(last_w["pct_400"]) if pd.notna(last_w.get("pct_400")) else 0.0
        pct_1000 = float(last_w["pct_1000"]) if pd.notna(last_w.get("pct_1000")) else 0.0
        d1_1000 = float(last_w["delta_1w_1000"]) if pd.notna(last_w.get("delta_1w_1000")) else 0.0
        consec = int(last_w["consec_up_400"]) if pd.notna(last_w.get("consec_up_400")) else 0
        if d1_400 <= 0 and d1_1000 <= 0:
            continue

        close = float(df["close"].iloc[-1])
        prev_c = float(df["close"].iloc[-2]) if len(df) >= 2 else close
        day_ret = (close / prev_c - 1.0) if prev_c > 0 else 0.0
        vol = int(df["volume"].iloc[-1])
        avg_v5 = float(df["volume"].iloc[-6:-1].mean()) if len(df) >= 6 else float(vol)
        vol_ratio = round(vol / avg_v5, 2) if avg_v5 > 0 else 1.0
        ma20_s = sma(df["close"], 20)
        ma20_v = None if ma20_s.empty or pd.isna(ma20_s.iloc[-1]) else round(float(ma20_s.iloc[-1]), 2)
        names = getattr(u, "names", {}) or {}
        dir_entry = (getattr(u, "stock_directory", {}) or {}).get(code)
        name = names.get(code) or (dir_entry[0] if dir_entry else code)
        ind = u.industry.get(code) or (dir_entry[1] if dir_entry else "台股")

        items.append({
            "code": code,
            "name": name,
            "industry": ind,
            "close": round(close, 2),
            "day_ret": round(day_ret, 4),
            "whale_pct_400": round(pct_400, 2),
            "whale_delta_1w": round(d1_400, 2),
            "whale_delta_4w": round(d4_400, 2),
            "whale_pct_1000": round(pct_1000, 2),
            "whale_delta_1w_1000": round(d1_1000, 2),
            "consec_up_weeks": consec,
            "latest_date": str(df.index[-1].date()),
            "ma20": ma20_v,
            "volume": vol,
            "vol_ratio": vol_ratio,
        })

    items.sort(key=lambda x: (x["consec_up_weeks"] >= 2, x["whale_delta_1w"], x["whale_delta_1w_1000"]), reverse=True)
    return items[:top_n]
