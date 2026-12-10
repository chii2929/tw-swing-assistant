import pandas as pd
import pytest

from quant.finmind_client import (
    build_announced_revenue_series,
    compute_announced_revenue_yoy,
    parse_institutional_frame,
    parse_price_frame,
)
from quant.run_daily import execute_daily
from quant.telegram_bot import format_daily_telegram_message


def test_revenue_announcement_cutoff_prevents_lookahead():
    rev_df = pd.DataFrame([
        {"revenue_year": 2025, "revenue_month": 9, "revenue": 100_000_000},
        {"revenue_year": 2025, "revenue_month": 10, "revenue": 100_000_000},
        {"revenue_year": 2026, "revenue_month": 9, "revenue": 120_000_000},   # +20%, announced 2026-10-10
        {"revenue_year": 2026, "revenue_month": 10, "revenue": 150_000_000},  # +50%, announced 2026-11-10
    ])
    # On 2026-11-05, Oct revenue is NOT yet announced -> must see Sep (+20%), NOT Oct (+50%)!
    assert compute_announced_revenue_yoy(rev_df, "2026-11-05") == pytest.approx(0.20)
    # On 2026-11-10, Oct revenue becomes visible -> +50%
    assert compute_announced_revenue_yoy(rev_df, "2026-11-10") == pytest.approx(0.50)

    idx = pd.to_datetime(["2026-10-09", "2026-11-05", "2026-11-10", "2026-11-20"])
    ser = build_announced_revenue_series(rev_df, idx)
    assert pd.isna(ser.loc["2026-10-09"])
    assert ser.loc["2026-11-05"] == pytest.approx(0.20)
    assert ser.loc["2026-11-10"] == pytest.approx(0.50)
    assert ser.loc["2026-11-20"] == pytest.approx(0.50)


def test_finmind_price_and_inst_parsers():
    raw_px = pd.DataFrame([
        {"date": "2026-11-26", "open": 100, "max": 102, "min": 99, "close": 100,
         "Trading_Volume": 1_000_000, "Trading_money": 100_000_000},
        {"date": "2026-11-27", "open": 95, "max": 97, "min": 94, "close": 96,
         "Trading_Volume": 1_200_000, "Trading_money": 115_000_000},
    ])
    raw_div = pd.DataFrame([
        {"date": "2026-11-27", "CashEarningsDistribution": 5.0, "StockEarningsDistribution": 0.0},
    ])
    px = parse_price_frame(raw_px, raw_div)
    assert px["close"].iloc[0] == pytest.approx(95.0)
    assert px["raw_close"].iloc[0] == pytest.approx(100.0)

    raw_inst = pd.DataFrame([
        {"date": "2026-11-27", "name": "Foreign_Investor", "buy": 50_000, "sell": 10_000},
        {"date": "2026-11-27", "name": "Investment_Trust", "buy": 20_000, "sell": 5_000},
    ])
    inst = parse_institutional_frame(raw_inst, px.index)
    assert inst.loc["2026-11-27", "foreign_net"] == 40_000
    assert inst.loc["2026-11-27", "trust_net"] == 15_000


def test_run_daily_cli_and_telegram_formatter(tmp_path):
    from datetime import datetime, timedelta, timezone

    tw = timezone(timedelta(hours=8))
    db_file = tmp_path / "stock.db"
    out_file = tmp_path / "snapshot.json"
    snap = execute_daily(mode="mock", stage="final", db_path=db_file, out_path=out_file, notify=False)
    assert out_file.exists()
    assert snap["meta"]["mode"] == "MOCK"
    assert snap["meta"]["stage"] == "final"

    msg = format_daily_telegram_message(
        snap, stage="final", now_tw=datetime(2026, 12, 10, 18, 26, tzinfo=tw)
    )
    assert "18:26 盤後定稿" in msg
    assert "晶創光電" in msg
    assert "🟢 BUY" in msg
    assert "宏達電控" not in msg  # REJECT hidden from push!
    assert "已自動排雷隱藏 1 檔" in msg

    midday_msg = format_daily_telegram_message(
        snap, stage="midday", now_tw=datetime(2026, 12, 10, 12, 51, tzinfo=tw)
    )
    assert "12:51 盤中尾盤決策" in midday_msg

    morning_msg = format_daily_telegram_message(
        snap, stage="morning", now_tw=datetime(2026, 12, 10, 8, 30, tzinfo=tw)
    )
    assert "08:30 開盤前掛單小幫手" in morning_msg
    assert "限價單上限" in morning_msg
    assert "006208" in morning_msg and "00631L" in morning_msg
