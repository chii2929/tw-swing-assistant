import numpy as np
import pandas as pd
import pytest

from nexus import broker as BK, feeds, news, strategy as S, themes
from test_engine import eng  # noqa: F401
from conftest import make_hist

CODES = [f"{9000 + i}" for i in range(150)]


@pytest.fixture
def scan(eng, monkeypatch):
    base = list(make_hist().values())
    hist = {c: base[2 + i % 100] * (1 + i / 1000) for i, c in enumerate(CODES)}
    monkeypatch.setattr(feeds, "listing", lambda: {c: {"name": f"公司{c}", "industry": ["24", "30", "22"][i % 3], "value": 1e9} for i, c in enumerate(CODES)})
    monkeypatch.setattr(feeds, "restricted", lambda today: {})
    monkeypatch.setattr(feeds, "history", lambda codes, rng, deadline=None: {c: hist[c] for c in codes if c in hist})
    e = eng
    e.cfg["risk"]["max_per_cluster"] = 3
    e.state["plan"]["picks"] = []
    assert e.make_scan()
    for r in e.state["scan"]["picks"]:
        e.quotes.px[r["code"]] = r["close"]
    return e


def test_scan_account_buys_monthly_quietly_and_separately(scan):
    e = scan
    e.step(); e.step()
    with e.using("scan"):
        pos = e.book["positions"]
        assert 1 <= len(pos) <= 8 and all(p["name"].startswith("公司") for p in pos.values())
        assert max(pd.Series([p["cluster"] for p in pos.values()]).value_counts()) <= 3
    assert not e.book["positions"] and e.book["cash"] == 100_000
    assert not any("送出委託" in m for m in e.bot.sent) and any("全市場買進" in m for m in e.bot.sent)
    e.close()
    with e.using("scan"):
        assert e.book["week"] == "2026-12" and e.book["equity"]


def test_scan_never_touches_a_real_broker(scan):
    class Live:
        live, label = True, "真"
        def execute(self, *a, **k): raise AssertionError("scan order reached the real broker")
        def reconcile(self, book): assert not book; return {}
    e = scan
    e.broker = Live()
    with e.using("scan"):
        assert isinstance(e.desk, BK.PaperBroker) and e.key == "paper_scan"
    e.mode = "live"
    with e.using("scan"):
        assert e.key == "paper_scan"
    e.mode = "paper"
    e.step(); e.step()
    with e.using("scan"):
        assert e.book["positions"]


def test_restricted_stock_is_skipped_and_missing_list_blocks(scan, monkeypatch):
    e, bad = scan, scan.state["scan"]["picks"][0]["code"]
    monkeypatch.setattr(feeds, "restricted", lambda today: {bad: "處置股票"})
    assert e.make_scan()
    e.step(); e.step()
    with e.using("scan"):
        assert e.book["positions"] and bad not in e.book["positions"]
    def fail(today): raise RuntimeError("x")
    monkeypatch.setattr(feeds, "restricted", fail)
    old = e.state["scan"]
    assert not e.make_scan() and e.state["scan"] is old


def test_stale_scan_cannot_buy_and_errors_do_not_stop_main_account(scan, monkeypatch):
    e = scan
    e.state["scan"]["asof"] = "2026-12-01"
    e.step(); e.step()
    with e.using("scan"):
        assert "未更新" in e.blocked() and not e.book["positions"]
    assert not e.blocked()
    orig = e.manage_exits
    def boom(t):
        if e.sleeve == "scan": raise KeyError("x")
        orig(t)
    monkeypatch.setattr(e, "manage_exits", boom)
    e.step()


def test_scan_factors_use_no_future_data(cfg):
    p = S.make_panel(make_hist())
    a, b = S.scan_factors(p, cfg["scan"]), S.scan_factors(p.upto(260), cfg["scan"])
    for k in ("score", "atr", "setup"):
        pd.testing.assert_frame_equal(a[k].iloc[:260], b[k])


def test_categories_and_heat():
    assert themes.cats_of("7765", "36")[0] == "資安" and themes.cats_of("5388", "27") == ["通信網路"]
    row = lambda c, cat, r: dict(code=c, name=c, cats=[cat], ret5=r, ret20=r, turnover=1e8, turnover5=1e8 * (1 + r))
    h = themes.heat([row(str(i), "熱", .2) for i in range(3)] + [row(str(i), "冷", -.1) for i in range(3, 6)] + [row("7", "單檔", .9)])
    assert [x["name"] for x in h] == ["熱", "冷"]


def test_restricted_dates(monkeypatch):
    data = {"punish": [{"Code": "1111", "DispositionPeriod": "115/12/21～115/12/28"}, {"Code": "2222", "DispositionPeriod": "115/12/01～115/12/10"}],
            "disposal": [{"SecuritiesCompanyCode": "3333", "DispositionPeriod": "1151224~1151231"}], "TWT85U": [{"Code": "4444"}], "cmode": [{"SecuritiesCompanyCode": "5555"}]}
    monkeypatch.setattr(feeds, "_open_data", lambda url: next(v for k, v in data.items() if k in url))
    assert set(feeds.restricted("2026-12-28")) == {"1111", "3333", "4444", "5555"}
