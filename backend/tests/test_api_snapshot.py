import json

import pytest
from fastapi import HTTPException
from fastapi.routing import APIRoute

from quant.api import PaperBuyRequest, PaperCloseRequest, StopLossNotifyRequest, create_app
from quant.db import connect, migrate
from quant.mock import make_backtest_universe
from quant.snapshot import build_snapshot, export_snapshot_file
from quant.telegram_bot import format_daily_telegram_message, format_morning_order_ticket_message


def _route_map(app):
    return {
        (method, r.path): r.endpoint
        for r in app.routes
        if isinstance(r, APIRoute)
        for method in r.methods
    }


def test_api_contract_and_paper_trading_winrate(cfg):
    app = create_app(cfg=cfg)
    routes = _route_map(app)

    # Verify full HTTP route contract registered on FastAPI
    expected = {
        ("GET", "/api/health"),
        ("GET", "/api/snapshot"),
        ("GET", "/api/dashboard"),
        ("GET", "/api/positions"),
        ("GET", "/api/evaluation"),
        ("GET", "/api/paper/summary"),
        ("POST", "/api/paper/buy"),
        ("POST", "/api/paper/close/{position_id}"),
    }
    assert expected <= set(routes.keys())

    # 1. Health endpoint
    h = routes[("GET", "/api/health")]()
    assert h["status"] == "ok"
    assert "不構成任何投資建議" in h["disclaimer"]

    # 2. Dashboard endpoint: REJECT is separated out of main candidates!
    dash = routes[("GET", "/api/dashboard")]()
    by_code = {c["code"]: c for c in dash["candidates"]}
    rej_by_code = {c["code"]: c for c in dash["rejected_candidates"]}
    assert by_code["3000"]["verdict"] == "BUY"
    assert by_code["3001"]["verdict"] == "WATCH"
    assert "3002" not in by_code
    assert rej_by_code["3002"]["verdict"] == "REJECT"

    # 3. Evaluation endpoint (auto backtest + 1000x MC + 4 lights)
    ev = routes[("GET", "/api/evaluation")]()
    assert ev["monte_carlo"]["simulations"] == 1000
    assert len(ev["health"]["lights"]) == 4
    assert ev["trade_stats"]["total_trades"] >= 4

    # 4. Paper trading: disposition stock must be blocked (HTTP 400)
    with pytest.raises(HTTPException) as exc:
        routes[("POST", "/api/paper/buy")](PaperBuyRequest(code="3002", entry_price=150.0))
    assert exc.value.status_code == 400

    # 5. Paper trading: 1 winning trade + 1 losing trade -> verify 50% win rate & net PnL
    b1 = routes[("POST", "/api/paper/buy")](
        PaperBuyRequest(code="3000", entry_price=100.0, stop_price=95.0, shares=200, note="突破買進")
    )
    pos_id_1 = b1["created_id"]
    routes[("POST", "/api/paper/close/{position_id}")](
        pos_id_1, PaperCloseRequest(exit_price=115.0, hold_days=5, note="波段停利")
    )

    b2 = routes[("POST", "/api/paper/buy")](
        PaperBuyRequest(code="3001", entry_price=100.0, stop_price=95.0, shares=200, note="測試進場")
    )
    pos_id_2 = b2["created_id"]
    routes[("POST", "/api/paper/close/{position_id}")](
        pos_id_2, PaperCloseRequest(exit_price=95.0, hold_days=2, reason="STOP_LOSS", note="觸及停損")
    )

    summary = routes[("GET", "/api/paper/summary")]()
    assert summary["positions"]["active"] == []
    st = summary["journal"]["stats"]
    assert st["total_trades"] == 2
    assert st["wins"] == 1 and st["losses"] == 1
    assert st["win_rate"] == pytest.approx(0.5)
    assert st["total_net_pnl"] > 0


def test_export_snapshot_json_file(tmp_path, cfg):
    conn = connect()
    migrate(conn)
    u = make_backtest_universe()
    out_file = export_snapshot_file(tmp_path / "snapshot.json", conn, u, cfg)
    data = json.loads(out_file.read_text(encoding="utf-8"))
    assert {"meta", "dashboard", "etf", "forward_live", "positions", "evaluation", "paper_journal", "charts"} <= set(data.keys())
    assert "TAIEX" in data["charts"]
    assert "3000" in data["charts"]


def test_watchlist_updates_and_telegram_push(cfg):
    conn = connect()
    migrate(conn)
    u = make_backtest_universe()
    snap = build_snapshot(conn, u, cfg, watchlist_codes=["3000", "3001"])
    wl = snap["watchlist_updates"]
    assert len(wl) == 2
    assert {w["code"] for w in wl} == {"3000", "3001"}
    for w in wl:
        assert w["suggested_shares"] >= 1
        assert w["limit_buy_price"] > w["stop_trigger_price"]
        assert w["code"] in snap["charts"]

    morning_msg = format_morning_order_ticket_message(snap)
    daily_msg = format_daily_telegram_message(snap, stage="final")
    assert "我的自選觀察每日更新" in morning_msg
    assert "3000" in morning_msg
    assert "我的自選觀察更新" in daily_msg
    assert "3001" in daily_msg


def test_intraday_and_stop_loss_notify_endpoints(cfg, monkeypatch):
    app = create_app(cfg=cfg)
    routes = _route_map(app)
    assert ("GET", "/api/intraday") in routes
    assert ("POST", "/api/notify/stop-loss") in routes

    # Mock Yahoo 5m fetcher so unit test is offline & deterministic
    monkeypatch.setattr(
        "quant.finmind_client.fetch_yahoo_intraday_5m",
        lambda code, market_type="twse", client=None: [
            {
                "date": "2026-12-10",
                "ts": 1796883900,
                "label": "09:05",
                "open": 100.0,
                "high": 103.5,
                "low": 99.5,
                "close": 103.0,
                "volume": 125000,
                "vwap": 101.8,
                "ma5": 103.0,
                "ma12": 103.0,
            }
        ],
    )
    res_intra = routes[("GET", "/api/intraday")](codes="3000")
    assert "3000" in res_intra["items"]
    assert res_intra["items"]["3000"]["close"] == 103.0
    assert len(res_intra["items"]["3000"]["bars_5m"]) == 1

    # Mock Telegram sender for stop-loss alert verification
    sent_msgs: list[str] = []
    monkeypatch.setattr(
        "quant.telegram_bot.send_telegram_message",
        lambda tok, cid, txt: sent_msgs.append(txt) or True,
    )
    res_alert = routes[("POST", "/api/notify/stop-loss")](
        StopLossNotifyRequest(
            code="3000",
            name="晶創光電",
            current_price=94.5,
            intraday_low=94.0,
            stop_price=95.0,
            shares=100,
            trade_mode="DAY_TRADE",
            side="LONG",
            bot_token="mock_tok",
            chat_id="mock_cid",
        )
    )
    assert res_alert["sent"] is True
    assert len(sent_msgs) == 1
    assert "停損觸價警報" in sent_msgs[0] and "現股當沖" in sent_msgs[0]
