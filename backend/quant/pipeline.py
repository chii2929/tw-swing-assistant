"""Daily screening + exit tracking + AI/news + global market pipeline."""
from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass
from typing import Callable

from .ai_reviewer import AIReviewRecord, LLMCallable, review_candidate, save_ai_review
from .config import Config, load_config
from .exit_machine import (Position, StepOutcome, apply_step_db, bar_input_from_df,
                           load_active_positions, step_position)
from .global_market import GlobalMarketAssessment, GlobalMarketInput, assess_global_market
from .market_filter import MarketState, market_state
from .news import NewsItem, make_mock_news
from .screener import StockResult, evaluate_stock, funnel, score_stock_results
from .sizing import EntryPlan, Held, initial_stop, plan_entry


@dataclass
class ScreenOutput:
    trade_date: str
    market: MarketState
    candidates: list[tuple[StockResult, EntryPlan]]
    near_misses: list[StockResult]
    funnel: list[tuple[str, int]]
    bear_resilient: list[StockResult] | None = None


@dataclass
class DailyJobOutput:
    trade_date: str
    market: MarketState
    global_market: GlobalMarketAssessment
    position_updates: list[tuple[Position, StepOutcome]]
    screen: ScreenOutput
    ai_reviews: dict[str, AIReviewRecord]


def run_screen(u, cfg: Config, held: list[Held] | None = None,
               ex_div: set[str] | None = None) -> ScreenOutput:
    held = held or []
    ex_div = ex_div or set()
    ms = market_state(u.index, cfg)
    trade_date = str(u.index.index[-1].date())
    results = []
    for code, df in u.prices.items():
        results.append(evaluate_stock(
            code, df, ms.ret20, u.inst.get(code), u.revenue_yoy.get(code), cfg,
            ex_div_within_window=code in ex_div))
    score_stock_results(results, cfg)
    cands = []
    passed_all = sorted(
        [x for x in results if x.passed],
        key=lambda x: (-x.metrics.get("composite_score", 0.0), x.code),
    )
    if ms.allow_new_entries:
        for r in passed_all:
            stop = initial_stop(r.metrics["close"], r.metrics["atr14"], r.metrics["low"],
                                r.metrics["ma20"], cfg)
            plan = plan_entry(r.code, u.industry.get(r.code, "?"), r.metrics["close"], stop,
                              held, None, cfg)
            cands.append((r, plan))
    resilient = passed_all if not ms.allow_new_entries else []
    return ScreenOutput(trade_date, ms, cands, [r for r in results if r.near_miss],
                        funnel(results), bear_resilient=resilient)


def save_screen_output(conn: sqlite3.Connection, u, out: ScreenOutput, cfg: Config) -> None:
    """Idempotently persist stocks_master + daily_candidates (passed & near-miss)."""
    now = out.trade_date
    dispositions = getattr(u, "dispositions", set()) or set()
    names = getattr(u, "names", {}) or {}
    for code in u.prices:
        is_disp = int(code in dispositions)
        conn.execute(
            """INSERT INTO stocks_master(code, name, industry, is_disposition, updated_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(code) DO UPDATE SET
                   name=excluded.name,
                   industry=excluded.industry,
                   is_disposition=excluded.is_disposition,
                   updated_at=excluded.updated_at""",
            (code, names.get(code, f"Mock-{code}"), u.industry.get(code, "未分類"), is_disp, now),
        )
    for r, plan in out.candidates:
        conn.execute(
            """INSERT INTO daily_candidates(
                   trade_date, code, close, atr14, stop_price, suggested_shares,
                   risk_amount, ex_div_flag, is_near_miss, failed_checks, metrics_json)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, '[]', ?)
               ON CONFLICT(trade_date, code) DO UPDATE SET
                   close=excluded.close, atr14=excluded.atr14, stop_price=excluded.stop_price,
                   suggested_shares=excluded.suggested_shares, risk_amount=excluded.risk_amount,
                   ex_div_flag=excluded.ex_div_flag, is_near_miss=0, failed_checks='[]',
                   metrics_json=excluded.metrics_json""",
            (now, r.code, r.metrics["close"], r.metrics["atr14"], plan.stop or initial_stop(
                r.metrics["close"], r.metrics["atr14"], r.metrics["low"], r.metrics["ma20"], cfg),
             plan.shares, plan.risk_amount, int(r.ex_div_flag), json.dumps(r.metrics)),
        )
    for r in out.near_misses:
        stop = initial_stop(r.metrics["close"], r.metrics["atr14"], r.metrics["low"],
                            r.metrics["ma20"], cfg)
        conn.execute(
            """INSERT INTO daily_candidates(
                   trade_date, code, close, atr14, stop_price, suggested_shares,
                   risk_amount, ex_div_flag, is_near_miss, failed_checks, metrics_json)
               VALUES (?, ?, ?, ?, ?, 0, 0.0, ?, 1, ?, ?)
               ON CONFLICT(trade_date, code) DO UPDATE SET
                   close=excluded.close, atr14=excluded.atr14, stop_price=excluded.stop_price,
                   ex_div_flag=excluded.ex_div_flag, is_near_miss=1,
                   failed_checks=excluded.failed_checks, metrics_json=excluded.metrics_json""",
            (now, r.code, r.metrics["close"], r.metrics["atr14"], stop,
             int(r.ex_div_flag), json.dumps(r.failed), json.dumps(r.metrics)),
        )
    conn.commit()


NewsFetcher = Callable[[str, str, str], list[NewsItem]]


def run_daily_job(
    conn: sqlite3.Connection,
    u,
    cfg: Config,
    ex_div: set[str] | None = None,
    llm: LLMCallable | None = None,
    news_fetcher: NewsFetcher | None = None,
) -> DailyJobOutput:
    """Full M2 post-market pipeline:
    1. Step active positions via exit state machine (log events & closed trades).
    2. Assess TAIEX market filter + advisory global market score.
    3. Screen universe using updated held positions & save candidates.
    4. Run news + Gemini Structured Output review on candidates (disposition -> REJECT).
    """
    trade_date = str(u.index.index[-1].date())
    dispositions: set[str] = getattr(u, "dispositions", set()) or set()
    scenarios: dict[str, str] = getattr(u, "news_scenarios", {}) or {}
    names: dict[str, str] = getattr(u, "names", {}) or {}
    gm_inp: GlobalMarketInput = getattr(u, "global_market", None) or GlobalMarketInput()

    for code in u.prices:
        conn.execute(
            """INSERT INTO stocks_master(code, name, industry, is_disposition, updated_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(code) DO UPDATE SET
                   name=excluded.name,
                   industry=excluded.industry,
                   is_disposition=excluded.is_disposition,
                   updated_at=excluded.updated_at""",
            (code, names.get(code, f"Mock-{code}"), u.industry.get(code, "未分類"),
             int(code in dispositions), trade_date),
        )
    conn.commit()

    # 1. Exit state machine on active positions (idempotent per trade_date)
    pos_updates: list[tuple[Position, StepOutcome]] = []
    for pos in load_active_positions(conn):
        df = u.prices.get(pos.code)
        if df is None or df.empty:
            continue
        already = conn.execute(
            "SELECT 1 FROM position_events_log WHERE position_id=? AND event_date=? AND event_type!='ENTRY'",
            (pos.id, trade_date),
        ).fetchone()
        if already or trade_date <= pos.entry_date:
            continue
        bar = bar_input_from_df(df, pos.entry_date, cfg)
        outcome = step_position(pos, bar, cfg)
        apply_step_db(conn, pos, outcome)
        pos_updates.append((pos, outcome))

    remaining = load_active_positions(conn)
    held = [
        Held(
            code=p.code,
            industry=u.industry.get(p.code, "未分類"),
            market_value=float(u.prices[p.code]["close"].iloc[-1]) * p.shares
            if p.code in u.prices else p.entry_price * p.shares,
        )
        for p in remaining
    ]

    # 2. Global market assessment (advisory) + 3. Stock screening
    gm = assess_global_market(gm_inp, cfg)
    screen_out = run_screen(u, cfg, held=held, ex_div=ex_div)
    save_screen_output(conn, u, screen_out, cfg)

    # 4. News + AI review for passed candidates
    def _default_news(code: str, name: str, as_of: str) -> list[NewsItem]:
        sc = scenarios.get(code, "disposition" if code in dispositions else "clean")
        return make_mock_news(code, name, as_of, scenario=sc)

    fetch_fn = news_fetcher or _default_news
    reviews: dict[str, AIReviewRecord] = {}
    for r, _ in screen_out.candidates:
        name = names.get(r.code, f"Mock-{r.code}")
        news_items = fetch_fn(r.code, name, trade_date)
        rec = review_candidate(
            trade_date=trade_date,
            code=r.code,
            name=name,
            revenue_yoy=u.revenue_yoy.get(r.code),
            is_disposition=(r.code in dispositions),
            news_items=news_items,
            cfg=cfg,
            llm=llm,
            quant_passed=True,
        )
        save_ai_review(conn, rec)
        reviews[r.code] = rec

    return DailyJobOutput(
        trade_date=trade_date,
        market=screen_out.market,
        global_market=gm,
        position_updates=pos_updates,
        screen=screen_out,
        ai_reviews=reviews,
    )


if __name__ == "__main__":
    from .db import connect, migrate
    from .mock import make_universe

    cfg = load_config()
    u = make_universe()
    u.news_scenarios["3001"] = "one_off_gain"
    u.dispositions.add("3002")
    conn = connect()
    migrate(conn)
    job = run_daily_job(conn, u, cfg)
    print(f"=== Trade Date: {job.trade_date} | Bear={job.market.bear} (TAIEX={job.market.close:.1f}) ===")
    print(f"Global Market: score={job.global_market.score} regime={job.global_market.regime} warnings={job.global_market.warnings}")
    print("Funnel:", " -> ".join(f"{k}:{v}" for k, v in job.screen.funnel))
    for r, p in job.screen.candidates:
        rev = job.ai_reviews[r.code]
        print(
            f"  [{rev.verdict:6s}] {r.code} ({u.industry[r.code]}) close={r.metrics['close']:.2f} "
            f"stop={p.stop:.2f} shares={p.shares} | {rev.summary}"
        )

