"""CLI: python -m nexus [auto|decide|serve|plan|report|research|status|test-telegram]"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from datetime import datetime, timedelta

from . import store
from .config import data_dir, load
from .market import hm, now

MAX_RUN = float(os.getenv("MAX_RUN_SECONDS", 5.4 * 3600))   # GitHub kills jobs at 6h
# A run that starts at 08:12 lasts until the close, so the session needs no handover while the market is open.
SESSION_FROM, SESSION_TO, REPORT_FROM, WAIT_FROM = "08:12", "13:32", "16:30", "21:00"


def decide(state: dict, t: datetime) -> tuple[str, str]:
    """Which phase is due now, whatever time the scheduler actually woke us. Returns (phase, trading day)."""
    done = lambda d, p: p in state.get("done", {}).get(d, [])
    day, clock = t.strftime("%Y-%m-%d"), hm(t)
    if t.weekday() < 5:
        if SESSION_FROM <= clock < SESSION_TO and not done(day, "session"):
            return "session", day
        if SESSION_TO <= clock < REPORT_FROM and not done(day, "close") and not done(day, "session"):
            return "close", day
    rd = t if clock >= REPORT_FROM else t - timedelta(days=1)
    rday = rd.strftime("%Y-%m-%d")
    if rd.weekday() < 5 and (clock >= REPORT_FROM or clock < SESSION_FROM or t.weekday() == 5) and not done(rday, "report"):
        return "report", rday
    # strategy review twice a week: Wednesday night and the weekend
    slot = "weekend" if t.weekday() >= 5 else "midweek" if rd.weekday() == 2 and (clock >= REPORT_FROM or clock < SESSION_FROM) else None
    week = f"{rd:%G-%V}-{slot or 'first'}"
    if (slot or not state.get("research")) and week not in state.get("done", {}).get("research", []):
        return "research", week
    if not state.get("plan"):
        return "bootstrap", day
    # GitHub may skip every tick for 7 hours (2026-12-29: no session at all), so stay up from the evening before a trading day
    nxt = t if clock < SESSION_FROM else t + timedelta(days=1)
    if (clock < SESSION_FROM or clock >= WAIT_FROM) and nxt.weekday() < 5 and f"{nxt:%Y-%m-%d}" not in state.get("holidays", {}) and not done(f"{nxt:%Y-%m-%d}", "session"):
        return "wait", day
    return "idle", day


def wait(e, publish, deadline: float) -> str:
    """Answer Telegram until the session is due, then let a fresh runner (with the latest code) take over."""
    tried = looked = 0.0
    while not SESSION_FROM <= hm(e.clock()) < WAIT_FROM and time.time() < deadline:
        before = json.dumps(e.state, sort_keys=True, default=str)
        if time.time() - tried > 1200 and not "07:30" < hm(e.clock()) < WAIT_FROM:
            tried = time.time()
            try:
                e.prepare_list()
            except Exception as ex:
                e.log("錯誤", f"當沖候選清單重試失敗（{type(ex).__name__}）")
        try:
            if e.refine_due() and time.time() - looked > 600:
                looked = time.time()        # also after a failure: no hammering
                e.refine()
        except Exception as ex:
            e.log("錯誤", f"夜間篩選失敗（{type(ex).__name__}），下次再試")
        e.commands()
        if json.dumps(e.state, sort_keys=True, default=str) != before:
            publish()
        time.sleep(30)
    return "handoff"


def git_publish() -> None:
    """Keep one commit per day on the state branch; that branch has no other writer."""
    d = str(data_dir())
    run = lambda *a, check=True: subprocess.run(["git", "-C", d, *a], check=check, capture_output=True, text=True)
    run("add", "-A")
    if run("diff", "--cached", "--quiet", check=False).returncode == 0:
        return
    msg = f"state {now():%Y-%m-%d}"
    same = run("log", "-1", "--format=%s", check=False).stdout.strip() == msg
    run("commit", "-q", "-m", msg, *(["--amend"] if same else []))
    r = run("push", "-q", "--force", "origin", "HEAD:nexus-state", check=False)
    if r.returncode:
        print("[發布失敗]", r.stderr.strip()[-300:], flush=True)


def run_phase(phase: str, day: str, deadline: float | None = None) -> str:
    deadline = deadline or time.time() + MAX_RUN
    from .engine import Engine
    e = Engine(load())

    def publish():
        e.save()
        if os.getenv("NEXUS_GIT") == "1":
            git_publish()

    result = "done"
    e.refresh_holidays()
    # a report belongs to its trading day even when it runs after midnight
    e.quiet = phase != "test-telegram" and not e.is_open(day if phase in ("session", "close", "report") else e.today)
    try:
        if e.broker_error:
            e.log("錯誤", f"🛑 {e.broker_error}，本次不會開新倉", True)
        if phase == "session":
            result = e.session(publish, deadline)
        elif phase == "close":
            e.close()
        elif phase == "report":
            e.report(day)
        elif phase == "research":
            e.research()
            e.mark("research", day)
            if not e.state["plan"]:
                e.make_plan()
        elif phase in ("plan", "bootstrap"):
            e.make_plan()
            e.make_scan()
            e.make_info()
        elif phase == "status":
            e.poll()
            print("ok" if store.on_public_host() else e.summary())
        elif phase == "wait":
            result = wait(e, publish, deadline)
        elif phase == "idle":
            pass                    # still answers Telegram commands below
        elif phase == "test-telegram":
            print("ok" if e.bot.send("✅ NEXUS-Swing 連線測試成功。輸入 /status 查看帳戶。") else "failed")
        if phase != "session":
            e.judge_export()
        e.commands()
        linger = time.time() + 240          # a short run asked for a confirmation: stay for the answer
        while phase not in ("session", "wait") and e.state.get("confirm") and time.time() < min(linger, deadline):
            time.sleep(5)
            e.commands()
    except Exception as ex:
        e.log("錯誤", f"⚠️ {phase} 執行失敗：{type(ex).__name__}: {ex}", True)
        result = "error"
    finally:
        publish()
    return result


def main() -> int:
    cmd = sys.argv[1] if len(sys.argv) > 1 else "auto"
    try:
        store.check()
        state = store.read("state", {})
    except store.LockedError as e:
        print(f"[停止] {e}")
        # ticks run every 30 minutes; remind by phone on manual starts and once each morning only
        if os.getenv("GITHUB_EVENT_NAME") != "schedule" or now().hour == 8:
            from .telegram import Bot
            Bot().send(f"🔒 NEXUS 未啟動：{e}\n請到 GitHub → Settings → Secrets and variables → Actions 設定。")
        return 0 if os.getenv("GITHUB_EVENT_NAME") == "schedule" else 1    # no failure mail every 30 minutes
    if cmd in ("auto", "decide"):
        if cmd == "decide":
            print(decide(state, now())[0])
            return 0
        deadline = time.time() + MAX_RUN    # shared by all phases of this run
        for _ in range(4):          # catch up on everything that is due, not just one phase per tick
            phase, day = decide(state, now())
            result = run_phase(phase, day, deadline)
            print(f"phase={phase} result={result}")
            if phase == "idle" or result != "done":
                break
            state = store.read("state", {})
        if out := os.getenv("GITHUB_OUTPUT"):
            with open(out, "a") as fh:
                fh.write(f"result={result}\n")
        return 1 if result == "error" else 0
    if cmd == "serve":      # always-on host (Docker / VPS): exact timing, app on :8050
        import threading
        from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
        from .config import ROOT

        class H(SimpleHTTPRequestHandler):
            def translate_path(self, path):
                p = path.split("?")[0]
                base = data_dir() if p.startswith("/data/") else ROOT / "app"
                name = os.path.basename(p) or "index.html"
                return str(base / (name if not name.startswith("state.") else "_"))

        srv = ThreadingHTTPServer(("0.0.0.0", int(os.getenv("PORT", 8050))), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        while True:
            state = store.read("state", {})
            phase, day = decide(state, now())
            ok = run_phase(phase, day) != "error"
            time.sleep(20 if ok else 600)
    return 0 if run_phase(cmd, now().strftime("%Y-%m-%d")) == "done" else 1


if __name__ == "__main__":
    raise SystemExit(main())
