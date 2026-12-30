"""Fields the app relies on (documented in AGENTS.md). Changing one needs both sides to agree."""
from nexus.engine import Engine

TOP = {"updated", "mode", "broker", "feed", "paused", "stopped", "blocked", "accounts", "positions", "trades", "fills", "plan", "rank", "quotes",
       "news", "journal", "diary", "gate", "risk", "params", "ai_usage", "scan", "chips", "fundamentals", "info_at", "watchlist", "graph", "daytrade_watch", "day_pick", "health", "next", "index_night", "bot", "watch_at", "sync", "day_risk", "multi"}
ACCOUNT = {"equity", "initial", "cash", "unsettled", "exposure", "drawdown", "today", "stats", "curve"}


def test_dashboard_fields(cfg):
    d = Engine(cfg).dashboard()
    assert TOP <= set(d)
    for a in ("swing", "daytrade"):
        assert ACCOUNT <= set(d["accounts"][a]) and {"n", "win_rate", "pnl", "pf"} <= set(d["accounts"][a]["stats"])


def test_scan_sleeve_stays_out_of_main_lists(cfg):
    e = Engine(cfg)
    e.state["books"]["paper_scan"]["trades"] = [{"code": "9999", "name": "x", "kind": "scan", "out": "2026-12-24 09:05:00", "pnl": 1, "ret": 0.1}]
    d = e.dashboard()
    assert set(d["accounts"]) == {"swing", "daytrade"} and not d["trades"]      # the app has no label for kind "scan" there
    assert {"account", "positions", "trades", "fills"} <= set(d["scan"]) and ACCOUNT <= set(d["scan"]["account"]) and len(d["scan"]["trades"]) == 1


def test_offline_shell_lists_every_app_file():
    from pathlib import Path
    app = Path(__file__).parent.parent / "app"
    sw = (app / "sw.js").read_text(encoding="utf-8")
    skip = {"sw.js", "icon-192.png", "icon-512.png", "fonts/LICENSE.txt"}
    assert [f for f in (p.relative_to(app).as_posix() for p in app.rglob("*") if p.is_file()) if f not in skip and f'"{f}"' not in sw] == []
