import pandas as pd
import pytest

from quant.fees import broker_fee, round_trip_pnl, sell_tax
from quant.indicators import adjust_prices, atr, close_position, prior_avg_volume, prior_high


def test_fee_golden(cfg):
    assert broker_fee(100_000, cfg.fees) == 40  # 100000 * 0.001425 * 0.28 = 39.9 -> 40
    assert broker_fee(110_000, cfg.fees) == 44  # 110000 * 0.001425 * 0.28 = 43.89 -> 44
    assert sell_tax(110_000, cfg.fees) == 330


def test_min_fee_applies(cfg):
    assert broker_fee(1_000, cfg.fees) == 1     # 1000 * 0.001425 * 0.28 = 0.399 -> min_fee 1
    assert broker_fee(10_000, cfg.fees) == 4    # 10000 * 0.000399 = 3.99 -> 4 (no NT$20 min fee!)
    assert broker_fee(30_000, cfg.fees) == 12   # 30000 * 0.000399 = 11.97 -> 12


def test_round_trip_golden(cfg):
    p = round_trip_pnl(100, 110, 1000, cfg.fees)
    assert (p.gross, p.buy_fee, p.sell_fee, p.tax) == (10_000, 40, 44, 330)
    assert p.net == 9_586


def test_atr_constant_range():
    df = pd.DataFrame({"high": [102.0] * 30, "low": [100.0] * 30, "close": [101.0] * 30})
    assert atr(df, 14).iloc[-1] == pytest.approx(2.0)
    assert pd.isna(atr(df, 14).iloc[12])


def test_prior_windows_exclude_today():
    df = pd.DataFrame({"high": [1, 2, 3, 100], "volume": [10, 20, 30, 999]})
    assert prior_high(df, 3).iloc[-1] == 3
    assert prior_avg_volume(df, 3).iloc[-1] == 20


def test_close_position_flat_bar_is_nan():
    df = pd.DataFrame({"high": [10.0], "low": [10.0], "close": [10.0]})
    assert pd.isna(close_position(df).iloc[0])


def test_adjust_prices_cash_and_no_future_leak():
    idx = pd.to_datetime(["2026-06-01", "2026-06-02", "2026-06-03"])
    df = pd.DataFrame(
        {"open": [100.0, 95.0, 96.0], "high": [100.0, 95.0, 96.0],
         "low": [100.0, 95.0, 96.0], "close": [100.0, 95.0, 96.0]},
        index=idx,
    )
    actions = pd.DataFrame([
        {"ex_date": "2026-06-02", "cash_div": 5.0, "stock_div": 0.0},
        {"ex_date": "2026-06-10", "cash_div": 10.0, "stock_div": 0.0},  # future action ignored
    ])
    adj = adjust_prices(df, actions)
    assert adj["close"].iloc[0] == pytest.approx(95.0)
    assert adj["raw_close"].iloc[0] == pytest.approx(100.0)
    assert adj["close"].iloc[1] == pytest.approx(95.0)
    # Truncated before ex_date => untouched (no lookahead)
    adj_before = adjust_prices(df.iloc[:1], actions)
    assert adj_before["close"].iloc[0] == pytest.approx(100.0)

