"""Tests for whale holding (>=400 & >=1000 lots) zero-lookahead, A/B backtest, and sector taxonomy."""
from __future__ import annotations

import pandas as pd

from quant.config import load_config
from quant.db import connect, migrate
from quant.mock import make_backtest_universe
from quant.sector_taxonomy import build_sector_explorer
from quant.snapshot import build_snapshot
from quant.whale_backtest import build_whale_holding_frame, build_whale_radar, run_whale_ab_backtest


def test_whale_holding_zero_lookahead_and_both_tiers():
    dates = pd.bdate_range("2026-10-01", periods=15)
    # Friday 2026-10-02 TDCC report should NOT be visible on 2026-10-02; only from Monday 2026-10-05!
    raw = pd.DataFrame([
        {"date": "2026-10-02", "HoldingSharesLevel": "400,001-600,000", "percent": 10.0},
        {"date": "2026-10-02", "HoldingSharesLevel": "more than 1,000,001", "percent": 35.0},
        {"date": "2026-10-09", "HoldingSharesLevel": "400,001-600,000", "percent": 11.5},
        {"date": "2026-10-09", "HoldingSharesLevel": "more than 1,000,001", "percent": 36.0},
    ])
    frame = build_whale_holding_frame(raw, dates)

    # On 2026-10-02 itself, Friday's after-hours TDCC report is not yet published
    assert pd.isna(frame.loc[pd.Timestamp("2026-10-02"), "pct_400"])
    # On Monday 2026-10-05, it takes effect
    assert frame.loc[pd.Timestamp("2026-10-05"), "pct_400"] == 45.0
    assert frame.loc[pd.Timestamp("2026-10-05"), "pct_1000"] == 35.0

    # On Monday 2026-10-12, week-2 report takes effect with exact deltas
    assert frame.loc[pd.Timestamp("2026-10-12"), "pct_400"] == 47.5
    assert frame.loc[pd.Timestamp("2026-10-12"), "delta_1w_400"] == 2.5
    assert frame.loc[pd.Timestamp("2026-10-12"), "pct_1000"] == 36.0
    assert frame.loc[pd.Timestamp("2026-10-12"), "delta_1w_1000"] == 1.0
    assert frame.loc[pd.Timestamp("2026-10-12"), "consec_up_400"] == 1.0


def test_whale_ab_backtest_and_radar():
    cfg = load_config()
    u = make_backtest_universe(n=160, seed=7)
    ab = run_whale_ab_backtest(u, cfg)
    assert ab["verdict"] in ("IMPROVED", "MIXED", "NO_GAIN")
    assert "baseline" in ab and "hard_filter" in ab and "weighted_rank" in ab
    assert ab["baseline"]["total_trades"] >= 0

    radar = build_whale_radar(u, top_n=10)
    assert len(radar) > 0
    assert "whale_pct_400" in radar[0]
    assert "whale_pct_1000" in radar[0]


def test_sector_explorer_and_snapshot_export():
    cfg = load_config()
    u = make_backtest_universe(n=160, seed=7)
    # Simulate extra full-market OpenAPI quotes (zero FinMind quota)
    u.stock_directory["3029"] = ["零壹", "資訊服務業"]
    u.market_daily_quotes["3029"] = {
        "name": "零壹", "open": 120.0, "high": 126.0, "low": 119.5,
        "close": 125.5, "prev_close": 120.0, "day_ret": 0.0458,
        "volume": 2_500_000, "turnover": 310_000_000,
    }
    sec = build_sector_explorer(u, cfg)
    sector_ids = {s["id"] for s in sec["sectors"]}
    assert "theme_cyber" in sector_ids
    assert "theme_biotech" in sector_ids
    codes = {st["code"] for st in sec["stocks"]}
    assert "6690" in codes
    assert "3029" in codes
    assert "6446" in codes
    # Verify default sort order is strictly non-increasing buy_score
    scores = [st["buy_score"] for st in sec["stocks"]]
    assert scores == sorted(scores, reverse=True)

    conn = connect(":memory:")
    migrate(conn)
    snap = build_snapshot(conn, u, cfg)
    assert "odd_lot_prices" in snap and len(snap["odd_lot_prices"]) > 0
    assert "whale_radar" in snap and len(snap["whale_radar"]) > 0
    assert "whale_ab_report" in snap and snap["whale_ab_report"] is not None
    assert "sector_explorer" in snap and len(snap["sector_explorer"]["sectors"]) > 0
