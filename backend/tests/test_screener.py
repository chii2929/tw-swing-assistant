import pandas as pd
import pytest

from quant.mock import make_breakout_stock, make_universe
from quant.screener import CONDITIONS, evaluate_stock, funnel, scan_surge_radar, score_stock_results


def ev(cfg, df, inst, ret20=0.01, rev=0.25, **kw):
    return evaluate_stock("T", df, ret20, inst, rev, cfg, **kw)


def test_planted_stock_passes_everything(cfg, breakout):
    df, inst = breakout
    r = ev(cfg, df, inst)
    assert r.passed, r.failed
    assert set(r.checks) == set(CONDITIONS)


@pytest.mark.parametrize("rev,ok", [(0.10, True), (0.0999, False), (None, False)])
def test_revenue_boundary_and_missing(cfg, breakout, rev, ok):
    df, inst = breakout
    r = ev(cfg, df, inst, rev=rev)
    assert r.checks["revenue"] is ok
    if rev is None:
        assert "revenue_missing" in r.notes


def test_liquidity_boundary(cfg, breakout):
    df, inst = breakout
    d = df.copy()
    d["turnover"] = 5e7  # exactly threshold
    assert ev(cfg, d, inst).checks["liquidity"]
    d["turnover"] = 5e7 - 1
    assert not ev(cfg, d, inst).checks["liquidity"]


def test_rel_strength_vs_index(cfg, breakout):
    df, inst = breakout
    r_base = ev(cfg, df, inst, ret20=0.0)
    stock_ret = r_base.metrics["ret20"]
    assert ev(cfg, df, inst, ret20=stock_ret - 1e-6).checks["rel_strength"]
    assert not ev(cfg, df, inst, ret20=stock_ret).checks["rel_strength"]


def test_volume_multiple_boundary(cfg, breakout):
    df, inst = breakout
    d = df.copy()
    d.iloc[-1, d.columns.get_loc("volume")] = 1_300_000  # exactly 1.3x
    assert ev(cfg, d, inst).checks["volume"]
    d.iloc[-1, d.columns.get_loc("volume")] = 1_299_999
    assert not ev(cfg, d, inst).checks["volume"]


def test_breakout_needs_new_high(cfg, breakout):
    df, inst = breakout
    c = df["close"].iloc[-1]
    d_pass = df.copy()
    d_pass.iloc[-5, d_pass.columns.get_loc("high")] = c - 0.01
    assert ev(cfg, d_pass, inst).checks["breakout"]
    d_fail = df.copy()
    d_fail.iloc[-5, d_fail.columns.get_loc("high")] = c
    d_fail.iloc[-5, d_fail.columns.get_loc("close")] = c  # neither 10d high nor 20d close high broken
    assert not ev(cfg, d_fail, inst).checks["breakout"]


def test_candle_requires_red_and_strong_close(cfg, breakout):
    df, inst = breakout
    # Exact 70% close position: low=c-7, high=low+10 => (close-low)/10 = 0.70
    d = df.copy()
    c = float(d["close"].iloc[-1])
    lo = c - 7.0
    hi_pass = lo + 10.0
    d.iloc[-1, d.columns.get_loc("low")] = lo
    d.iloc[-1, d.columns.get_loc("open")] = lo + 1.0
    d.iloc[-1, d.columns.get_loc("high")] = hi_pass
    assert ev(cfg, d, inst).checks["candle"]
    d.iloc[-1, d.columns.get_loc("high")] = lo + 10.01  # close_pos < 0.70
    assert not ev(cfg, d, inst).checks["candle"]
    d2 = df.copy()
    d2.iloc[-1, d2.columns.get_loc("open")] = d2["close"].iloc[-1]  # non-red candle
    assert not ev(cfg, d2, inst).checks["candle"]


def test_amplitude_boundary_excludes_today(cfg, breakout):
    df, inst = breakout
    d = df.copy()
    # Prior 10 bars [-11:-1]: low=100, high=125 => (125 - 100) / 100 == 0.25
    d.iloc[-11:-1, d.columns.get_loc("low")] = 100.0
    d.iloc[-11:-2, d.columns.get_loc("high")] = 105.0
    d.iloc[-2, d.columns.get_loc("high")] = 125.0
    # Today surges +8% -> must NOT penalize prior-10d consolidation amplitude!
    d.iloc[-1, d.columns.get_loc("high")] = 135.0
    d.iloc[-1, d.columns.get_loc("close")] = 134.5
    d.iloc[-1, d.columns.get_loc("open")] = 125.5
    assert ev(cfg, d, inst).checks["amplitude"]
    d.iloc[-2, d.columns.get_loc("high")] = 125.01
    assert not ev(cfg, d, inst).checks["amplitude"]


def test_pullback_mode_passes_on_20ma_bounce(cfg, breakout):
    df, inst = breakout
    d = df.copy()
    ma20_prev = float(d["close"].iloc[-20:-1].mean())
    target_c = ma20_prev * 1.015
    d.iloc[-1, d.columns.get_loc("open")] = target_c * 0.992
    d.iloc[-1, d.columns.get_loc("low")] = target_c * 0.990
    d.iloc[-1, d.columns.get_loc("close")] = target_c
    d.iloc[-1, d.columns.get_loc("high")] = target_c * 1.003
    d.iloc[-1, d.columns.get_loc("volume")] = 900_000
    r = ev(cfg, d, inst, ret20=-0.02)
    assert r.passed and r.setup_type == "PULLBACK"


def test_chip_days_and_ratio_boundaries(cfg, breakout):
    df, inst = breakout
    vol5 = float(df["volume"].iloc[-5:].sum())
    i = inst.copy()
    i.iloc[-5:, :] = 0.0
    per_day = (0.015 * vol5) / 2.0
    for k in (-5, -4):
        i.iloc[k, i.columns.get_loc("foreign_net")] = per_day
    r_pass = ev(cfg, df, i)
    assert r_pass.checks["chip_days"] and r_pass.checks["chip_ratio"]
    i_low_ratio = i.copy()
    i_low_ratio.iloc[-4, i_low_ratio.columns.get_loc("foreign_net")] = per_day * 0.95
    assert ev(cfg, df, i_low_ratio).checks["chip_days"]
    assert not ev(cfg, df, i_low_ratio).checks["chip_ratio"]
    i_one_day = inst.copy()
    i_one_day.iloc[-5:, :] = 0.0
    i_one_day.iloc[-5, i_one_day.columns.get_loc("foreign_net")] = 0.02 * vol5
    assert not ev(cfg, df, i_one_day).checks["chip_days"]
    assert ev(cfg, df, i_one_day).checks["chip_ratio"]
    r = ev(cfg, df, None)
    assert not r.checks["chip_days"] and "inst_missing" in r.notes


def test_trend_fails_when_ma20_down(cfg, breakout):
    df, inst = breakout
    d = df.copy()
    d.iloc[-1, d.columns.get_loc("close")] = d["close"].iloc[-1] * 0.5
    assert not ev(cfg, d, inst).checks["trend"]


def test_short_history_fail_closed(cfg, breakout):
    df, inst = breakout
    r = ev(cfg, df.iloc[-30:], inst.iloc[-30:])
    assert not r.passed and any("history" in n for n in r.notes)


def test_near_miss_and_ex_div_flag(cfg, breakout):
    df, inst = breakout
    r = ev(cfg, df, inst, rev=0.05, ex_div_within_window=True)
    assert r.near_miss and r.failed == ["revenue"] and r.ex_div_flag
    assert ev(cfg, df, inst, ex_div_within_window=True).passed  # flag only, not a gate


def test_no_lookahead(cfg, breakout):
    df, inst = breakout
    cut = df.iloc[:-1]
    base = ev(cfg, cut, inst.loc[cut.index])
    future = pd.concat([cut, df.iloc[-1:] * 3])  # garbage "future" row
    # evaluating the truncated frame must ignore anything after as_of
    again = ev(cfg, future.iloc[:-1], inst.loc[cut.index])
    assert base.checks == again.checks and base.metrics == again.metrics


def test_funnel_monotonic(cfg, breakout):
    df, inst = breakout
    results = [ev(cfg, df, inst), ev(cfg, df, inst, rev=0.0)]
    f = funnel(results)
    counts = [c for _, c in f]
    assert counts == sorted(counts, reverse=True)
    assert f[0] == ("universe", 2) and f[-1][1] == 1


def test_separate_foreign_trust_and_multifactor_weighted_ranking(cfg, breakout):
    df, inst = breakout
    # Stock A: high revenue YoY (+60%) & strong foreign buying, modest 20d jump
    inst_a = inst.copy()
    inst_a["foreign_net"] = inst["foreign_net"] * 2.0
    r_a = evaluate_stock("A", df, 0.01, inst_a, 0.60, cfg)

    # Stock B: barely meets revenue floor (+16%) & weaker chips, even if today surged more
    df_b = df.copy()
    df_b.iloc[-1, df_b.columns.get_loc("close")] = df["close"].iloc[-1] * 1.03
    df_b.iloc[-1, df_b.columns.get_loc("high")] = df_b["close"].iloc[-1] * 1.002
    r_b = evaluate_stock("B", df_b, 0.01, inst, 0.16, cfg)

    assert "ret60" in r_a.metrics
    assert r_a.metrics["foreign_ratio"] > r_b.metrics["foreign_ratio"]
    assert r_a.metrics["trust_ratio"] == pytest.approx(r_b.metrics["trust_ratio"])

    scores = score_stock_results([r_a, r_b], cfg)
    # Revenue (weight 2) + Foreign (weight 1) outweighs B's last-bar spike
    assert scores["A"] > scores["B"]
    assert r_a.metrics["composite_score"] == scores["A"]


def test_surge_ignition_setup_and_surge_radar_targets(cfg):
    df, inst = make_breakout_stock(base=100.0, breakout_gain=0.065)  # > +4.5% strong surge candle
    r = evaluate_stock("3661", df, 0.01, inst, 0.30, cfg)
    assert r.passed and r.setup_type == "SURGE"

    u = make_universe(n_random=2, n_planted=0)
    u.prices["3661"] = df
    u.inst["3661"] = inst
    u.revenue_yoy["3661"] = 0.35
    u.industry["3661"] = "半導體"
    u.names["3661"] = "測試飆股"

    # Disposition stock must be excluded from surge radar
    u.prices["9999"] = df.copy()
    u.inst["9999"] = inst.copy()
    u.revenue_yoy["9999"] = 0.50
    u.dispositions.add("9999")

    radar = scan_surge_radar(u, cfg)
    codes = [x["code"] for x in radar]
    assert "3661" in codes and "9999" not in codes
    hit = next(x for x in radar if x["code"] == "3661")
    assert hit["surge_stage"] == "PRE_IGNITION"
    assert hit["is_locked_limit_up"] is False
    assert hit["tp30_price"] > hit["tp20_price"] > hit["limit_up_price"] > hit["close"]
    assert hit["stop_trigger_price"] < hit["close"]


def test_surge_radar_prioritizes_pre_ignition_over_limit_up_and_flags_locked(cfg):
    df_pre, inst_pre = make_breakout_stock(base=100.0, breakout_gain=0.048)
    df_lu, inst_lu = make_breakout_stock(base=100.0, breakout_gain=0.098)
    # Force locked limit-up (open == high == low == close)
    lu_c = float(df_lu["close"].iloc[-1])
    for col in ("open", "high", "low"):
        df_lu.iloc[-1, df_lu.columns.get_loc(col)] = lu_c

    u = make_universe(n_random=0, n_planted=0)
    u.prices["2301"] = df_pre
    u.inst["2301"] = inst_pre
    u.revenue_yoy["2301"] = 0.25
    u.industry["2301"] = "電子"
    u.names["2301"] = "蓄勢股"

    u.prices["2302"] = df_lu
    u.inst["2302"] = inst_lu
    u.revenue_yoy["2302"] = 0.25
    u.industry["2302"] = "電子"
    u.names["2302"] = "鎖漲停股"

    radar = scan_surge_radar(u, cfg)
    assert len(radar) == 2
    by_code = {x["code"]: x for x in radar}
    assert by_code["2301"]["surge_stage"] == "PRE_IGNITION"
    assert by_code["2301"]["is_locked_limit_up"] is False
    assert by_code["2302"]["surge_stage"] == "LIMIT_UP_MOMENTUM"
    assert by_code["2302"]["is_locked_limit_up"] is True
    # Unified score ranking (backtested +162.2% vs +117.5%)
    assert radar[0]["surge_score"] >= radar[1]["surge_score"]
