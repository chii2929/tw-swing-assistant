import json

from quant.ai_reviewer import review_candidate
from quant.db import connect, migrate
from quant.exit_machine import Position, open_position_db
from quant.global_market import GlobalMarketInput, assess_global_market, make_mock_global_market
from quant.mock import make_universe
from quant.news import make_mock_news, parse_google_news_rss
from quant.pipeline import run_daily_job

SAMPLE_RSS = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <item>
    <title>瑞昱法說會釋佳音 網通晶片出貨升溫</title>
    <link>https://example.com/1</link>
    <pubDate>Sun, 29 Nov 2026 08:00:00 GMT</pubDate>
    <source>經濟日報</source>
  </item>
  <item>
    <title>未來新聞不得洩漏</title>
    <link>https://example.com/future</link>
    <pubDate>Wed, 02 Dec 2026 08:00:00 GMT</pubDate>
    <source>未來報</source>
  </item>
  <item>
    <title>一個月前的舊聞應被過濾</title>
    <link>https://example.com/old</link>
    <pubDate>Thu, 01 Oct 2026 08:00:00 GMT</pubDate>
    <source>舊聞報</source>
  </item>
</channel></rss>"""


def test_rss_parser_filters_future_and_stale():
    items = parse_google_news_rss(SAMPLE_RSS, as_of="2026-11-30", lookback_days=7)
    assert len(items) == 1
    assert "瑞昱" in items[0].title


def test_disposition_hard_override_ignores_bullish_llm(cfg):
    # Malicious / hallucinating LLM claims BUY on a disposition stock -> backend forces REJECT
    bullish_stub = lambda _prompt: json.dumps({
        "verdict": "BUY",
        "revenue_inflation_risk": False,
        "one_off_gain_risk": False,
        "bearish_event_risk": False,
        "summary": "模型誤判為買進",
    })
    rec = review_candidate(
        "2026-11-30", "3002", "測試股", 0.30, is_disposition=True,
        news_items=[], cfg=cfg, llm=bullish_stub,
    )
    assert rec.verdict == "REJECT"
    assert rec.is_disposition is True
    assert "處置股強制排雷" in rec.summary


def test_llm_retry_then_succeed_and_fallback_on_exhaustion(cfg):
    calls = {"n": 0}

    def flaky_llm(_prompt: str) -> str:
        calls["n"] += 1
        if calls["n"] == 1:
            return "NOT VALID JSON {"
        return json.dumps({
            "verdict": "BUY",
            "revenue_inflation_risk": False,
            "one_off_gain_risk": False,
            "bearish_event_risk": False,
            "summary": "重試成功",
        })

    r_ok = review_candidate("2026-11-30", "3000", "測試", 0.20, False, [], cfg, llm=flaky_llm)
    assert r_ok.verdict == "BUY" and calls["n"] == 2

    broken_llm = lambda _prompt: '{"verdict": "INVALID_ENUM"}'
    r_fb = review_candidate("2026-11-30", "3000", "測試", 0.20, False, [], cfg, llm=broken_llm)
    assert r_fb.verdict == "WATCH"
    assert "AI 審查失敗" in r_fb.summary
    assert r_fb.model.endswith(":fallback")


def test_ai_never_upgrades_non_passed_or_flagged_risk(cfg):
    bullish_with_flag = lambda _p: json.dumps({
        "verdict": "BUY",
        "revenue_inflation_risk": False,
        "one_off_gain_risk": True,
        "bearish_event_risk": False,
        "summary": "有業外收益但模型誤給BUY",
    })
    r1 = review_candidate("2026-11-30", "3001", "測試", 0.25, False, [], cfg, llm=bullish_with_flag)
    assert r1.verdict == "WATCH"

    clean_llm = lambda _p: json.dumps({
        "verdict": "BUY",
        "revenue_inflation_risk": False,
        "one_off_gain_risk": False,
        "bearish_event_risk": False,
        "summary": "正常",
    })
    r2 = review_candidate("2026-11-30", "3001", "測試", 0.25, False, [], cfg,
                          llm=clean_llm, quant_passed=False)
    assert r2.verdict == "WATCH"


def test_global_market_regimes_and_incomplete_data(cfg):
    bull = assess_global_market(make_mock_global_market("bull"), cfg)
    assert bull.regime == "BULLISH" and bull.score >= cfg.global_market.bull_score_min
    assert bull.data_complete and bull.advisory_only

    sell = assess_global_market(make_mock_global_market("selloff"), cfg)
    assert sell.regime == "CAUTION" and sell.score <= cfg.global_market.bear_score_max
    assert len(sell.warnings) >= 3

    inc = assess_global_market(GlobalMarketInput(), cfg)
    assert inc.regime == "INCOMPLETE" and not inc.data_complete


def test_daily_job_end_to_end(cfg):
    u = make_universe()
    u.news_scenarios["3001"] = "one_off_gain"
    u.news_scenarios["2000"] = "bearish_call"
    u.dispositions.add("3002")
    u.global_market = make_mock_global_market("selloff")  # advisory only, must not block TAIEX bull

    conn = connect()
    migrate(conn)
    # Seed a held position in 2000 whose stop is above today's low so it stops out during daily job
    last_low = float(u.prices["2000"]["low"].iloc[-1])
    conn.execute("INSERT INTO stocks_master VALUES('2000','Mock-2000','半導體','TWSE',0,NULL,'2026-11-20')")
    open_position_db(conn, Position(
        code="2000", entry_date="2026-11-20", entry_price=last_low + 10.0,
        shares=100, initial_shares=100, initial_stop=last_low + 2.0,
        current_stop=last_low + 2.0, highest_price=last_low + 10.0,
    ))

    job = run_daily_job(conn, u, cfg)
    assert job.global_market.regime == "CAUTION"
    assert len(job.position_updates) == 1
    assert job.position_updates[0][1].position is None  # stopped out

    assert job.ai_reviews["3000"].verdict == "BUY"
    assert job.ai_reviews["3001"].verdict == "WATCH"
    assert job.ai_reviews["3002"].verdict == "REJECT"

    # Re-running same trade_date is idempotent (position won't double-step, reviews upsert)
    job2 = run_daily_job(conn, u, cfg)
    assert job2.position_updates == []
    n_reviews = conn.execute("SELECT COUNT(*) FROM ai_reviews").fetchone()[0]
    assert n_reviews == len(job.screen.candidates)
