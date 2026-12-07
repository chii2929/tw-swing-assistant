"""Daily scheduled runner (supports 08:30 morning ticket, 15:45 pre-run & 18:30 final)."""
from __future__ import annotations

import argparse
import json
import os
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx

from .ai_reviewer import make_gemini_callable
from .config import load_config
from .db import connect, migrate
from .finmind_client import fetch_live_universe, fetch_yahoo_global_market
from .forward_account import restore_forward_from_snapshot
from .global_market import assess_global_market
from .mock import make_backtest_universe
from .news import fetch_google_news
from .pipeline import run_daily_job
from .snapshot import build_snapshot
from .telegram_bot import format_daily_telegram_message, send_telegram_message

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
DEFAULT_DB = ROOT_DIR / "backend" / "data" / "stock.db"
DEFAULT_OUT = ROOT_DIR / "frontend" / "public" / "snapshot.json"


def _load_dotenv_if_present() -> None:
    env_file = ROOT_DIR / ".env"
    if not env_file.exists():
        return
    for raw in env_file.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k, v = k.strip(), v.strip().strip('"').strip("'")
        if k and v and not os.getenv(k):
            os.environ[k] = v


TW_TZ = timezone(timedelta(hours=8))


def is_stage_within_tw_window(stage: str, now_tw: datetime | None = None) -> tuple[bool, str]:
    """Check whether current Taiwan time matches the scheduled stage window.

    Prevents delayed GitHub Actions cron runs (sometimes 2-9 hrs late) from sending
    'morning pre-open' in the afternoon or 'midday intraday' late at night.
    """
    dt = now_tw.astimezone(TW_TZ) if now_tw is not None else datetime.now(TW_TZ)
    mins = dt.hour * 60 + dt.minute
    hhmm = dt.strftime("%H:%M")

    if stage == "morning":
        # Valid Taiwan 07:30 ~ 09:15
        if 7 * 60 + 30 <= mins <= 9 * 60 + 15:
            return True, f"TW {hhmm} within morning window (07:30-09:15)"
        return False, f"TW {hhmm} outside morning window (07:30-09:15)"
    if stage == "midday":
        # Valid Taiwan 09:00 ~ 13:35
        if 9 * 60 <= mins <= 13 * 60 + 35:
            return True, f"TW {hhmm} within midday window (09:00-13:35)"
        return False, f"TW {hhmm} outside midday window (09:00-13:35)"
    if stage == "final":
        # Valid Taiwan 15:00 ~ 23:59
        if mins >= 15 * 60:
            return True, f"TW {hhmm} within final EOD window (15:00-23:59)"
        return False, f"TW {hhmm} outside final EOD window (15:00-23:59)"
    return True, f"TW {hhmm} allowed for stage={stage}"


def execute_daily(
    mode: str = "auto",
    stage: str = "final",
    db_path: str | Path = DEFAULT_DB,
    out_path: str | Path = DEFAULT_OUT,
    notify: bool | None = None,
    prev_snapshot_url: str = "",
    respect_window: bool = False,
) -> dict:
    _load_dotenv_if_present()
    cfg = load_config()
    finmind_token = os.getenv("FINMIND_TOKEN", "").strip()
    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    tg_token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.getenv("TELEGRAM_CHAT_ID", "").strip()
    out_file = Path(out_path)

    window_ok, window_reason = is_stage_within_tw_window(stage)
    if respect_window and not window_ok:
        print(f"[SKIPPED_STALE_CRON] stage={stage} | {window_reason}")
        if out_file.exists():
            return json.loads(out_file.read_text(encoding="utf-8"))
        return {"meta": {"trade_date": "", "stage": stage, "skipped": True}, "dashboard": {"candidates": [], "rejected_candidates": []}}

    use_live = mode == "live" or (mode == "auto" and bool(finmind_token))

    # Morning 08:23 pre-market push: fetch latest live deployed snapshot + refresh overnight US market
    if stage == "morning":
        snapshot = None
        if prev_snapshot_url:
            try:
                r_prev = httpx.get(prev_snapshot_url, follow_redirects=True, timeout=15.0)
                if r_prev.status_code == 200:
                    cand_snap = r_prev.json()
                    if not use_live or cand_snap.get("meta", {}).get("mode") == "LIVE":
                        snapshot = cand_snap
            except Exception:
                snapshot = None
        if snapshot is None and out_file.exists() and not use_live:
            snapshot = json.loads(out_file.read_text(encoding="utf-8"))
        if snapshot is not None:
            if use_live:
                gm_live = assess_global_market(fetch_yahoo_global_market(), cfg)
                snapshot["dashboard"]["global_market"] = asdict(gm_live)
            snapshot["meta"]["stage"] = "morning"
            out_file.parent.mkdir(parents=True, exist_ok=True)
            out_file.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2), encoding="utf-8")
            should_notify = notify if notify is not None else True
            if should_notify and tg_token and tg_chat:
                msg = format_daily_telegram_message(snapshot, stage="morning")
                send_telegram_message(tg_token, tg_chat, msg)
            return snapshot

    db_file = Path(db_path)
    db_file.parent.mkdir(parents=True, exist_ok=True)
    conn = connect(str(db_file))
    migrate(conn)

    # Restore persistent AI forward account state BEFORE fetching universe so
    # existing PENDING orders and open positions are ALWAYS fetched for fills/exits!
    if prev_snapshot_url:
        try:
            r_prev = httpx.get(prev_snapshot_url, follow_redirects=True, timeout=12.0)
            if r_prev.status_code == 200:
                prev_data = r_prev.json()
                if prev_data.get("meta", {}).get("mode") == ("LIVE" if use_live else "MOCK"):
                    restore_forward_from_snapshot(
                        conn,
                        prev_data.get("forward_live") or {},
                        min_inception_date=cfg.forward.reset_inception_date,
                        expected_budget=float(cfg.forward.initial_budget),
                    )
        except Exception:
            pass

    must_rows = conn.execute(
        """SELECT DISTINCT code FROM forward_orders WHERE status = 'PENDING'
           UNION
           SELECT DISTINCT code FROM forward_positions"""
    ).fetchall()
    env_watchlist_raw = os.getenv("WATCHLIST_CODES", "").strip()
    env_watchlist = [
        c.strip().upper()
        for c in env_watchlist_raw.replace("，", ",").replace(" ", ",").split(",")
        if c.strip()
    ]
    watchlist_codes: list[str] = []
    for c in [*(cfg.watchlist or []), *env_watchlist]:
        cc = str(c).strip().upper()
        if cc and cc not in watchlist_codes:
            watchlist_codes.append(cc)

    must_include_codes = list(
        dict.fromkeys([str(r["code"]) for r in must_rows if r["code"]] + watchlist_codes)
    )

    if use_live:
        u = fetch_live_universe(
            cfg,
            token=finmind_token,
            include_intraday=(stage == "midday"),
            must_include_codes=must_include_codes,
        )
    else:
        u = make_backtest_universe()

    llm = (
        make_gemini_callable(gemini_key, cfg.ai.model, fallback_models=cfg.ai.fallback_models)
        if (use_live and gemini_key)
        else None
    )
    news_fn = (
        (lambda code, name, as_of: fetch_google_news(f"{code} {name} 台股", as_of, cfg))
        if use_live
        else None
    )

    job = run_daily_job(conn, u, cfg, llm=llm, news_fetcher=news_fn)
    snapshot = build_snapshot(
        conn, u, cfg, job=job, stage=stage, watchlist_codes=watchlist_codes
    )
    snapshot["meta"]["mode"] = "LIVE" if use_live else "MOCK"
    snapshot["meta"]["stage"] = stage

    out_file.parent.mkdir(parents=True, exist_ok=True)
    out_file.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2), encoding="utf-8")

    should_notify = notify if notify is not None else (stage in ("morning", "midday", "final"))
    if should_notify and tg_token and tg_chat:
        msg = format_daily_telegram_message(snapshot, stage=stage)
        send_telegram_message(tg_token, tg_chat, msg)

    conn.close()
    return snapshot


def main() -> None:
    parser = argparse.ArgumentParser(description="Run AI swing assistant daily pipeline")
    parser.add_argument("--mode", choices=["auto", "mock", "live"], default="auto")
    parser.add_argument("--stage", choices=["morning", "midday", "pre", "final"], default="final")
    parser.add_argument("--db", default=str(DEFAULT_DB))
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    parser.add_argument("--prev-url", default="")
    parser.add_argument("--notify", action="store_true", help="Force Telegram notification")
    parser.add_argument(
        "--respect-window",
        action="store_true",
        help="Skip stale delayed cron runs outside their valid Taiwan time window",
    )
    args = parser.parse_args()

    snap = execute_daily(
        mode=args.mode,
        stage=args.stage,
        db_path=args.db,
        out_path=args.out,
        notify=True if args.notify else None,
        prev_snapshot_url=args.prev_url,
        respect_window=args.respect_window,
    )
    print(
        f"[{snap['meta'].get('mode', 'MOCK')}:{args.stage}] date={snap['meta']['trade_date']} "
        f"actionable={len(snap['dashboard']['candidates'])} "
        f"rejected={len(snap['dashboard']['rejected_candidates'])} -> {args.out}"
    )


if __name__ == "__main__":
    main()
