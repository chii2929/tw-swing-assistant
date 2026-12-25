"""Fields the app relies on (documented in AGENTS.md). Changing one needs both sides to agree."""
from nexus.engine import Engine

TOP = {"updated", "mode", "broker", "feed", "paused", "stopped", "blocked", "accounts", "positions", "trades", "fills", "plan", "rank", "quotes",
       "news", "journal", "diary", "gate", "risk", "params", "ai_usage"}
ACCOUNT = {"equity", "initial", "cash", "unsettled", "exposure", "drawdown", "today", "stats", "curve"}


def test_dashboard_fields(cfg):
    d = Engine(cfg).dashboard()
    assert TOP <= set(d)
    for a in ("swing", "daytrade"):
        assert ACCOUNT <= set(d["accounts"][a]) and {"n", "win_rate", "pnl", "pf"} <= set(d["accounts"][a]["stats"])


def test_offline_shell_lists_every_app_file():
    from pathlib import Path
    app = Path(__file__).parent.parent / "app"
    sw = (app / "sw.js").read_text(encoding="utf-8")
    skip = {"sw.js", "icon-192.png", "icon-512.png", "fonts/LICENSE.txt"}
    assert [f for f in (p.relative_to(app).as_posix() for p in app.rglob("*") if p.is_file()) if f not in skip and f'"{f}"' not in sw] == []
