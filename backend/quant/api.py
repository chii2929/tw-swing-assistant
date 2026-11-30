"""FastAPI server for local Web/PWA + interactive paper-trading simulation."""
from __future__ import annotations

import sqlite3
from typing import Optional

import pandas as pd
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from .config import Config, load_config
from .db import SCHEMA_VERSION, migrate
from .exit_machine import (
    Position,
    PositionEvent,
    StepOutcome,
    _build_closed_trade,
    apply_step_db,
    load_active_positions,
    open_position_db,
)
from .mock import make_backtest_universe
from .sizing import Held, initial_stop, plan_entry
from .snapshot import (
    DISCLAIMER,
    build_paper_journal_payload,
    build_positions_payload,
    build_snapshot,
)


class PaperBuyRequest(BaseModel):
    code: str
    entry_price: float = Field(gt=0)
    stop_price: Optional[float] = Field(default=None, gt=0)
    shares: Optional[int] = Field(default=None, gt=0)
    entry_date: Optional[str] = None
    industry: str = "未分類"
    name: Optional[str] = None
    note: str = ""


class PaperCloseRequest(BaseModel):
    exit_price: float = Field(gt=0)
    exit_date: Optional[str] = None
    hold_days: Optional[int] = Field(default=None, ge=0)
    reason: str = "MANUAL_EXIT"
    note: str = ""


def create_app(
    db_path: str = ":memory:",
    universe=None,
    cfg: Config | None = None,
) -> FastAPI:
    app_cfg = cfg or load_config()
    u = universe if universe is not None else make_backtest_universe()

    conn = sqlite3.connect(db_path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    migrate(conn)

    # Seed initial daily run + snapshot cache
    cached_snapshot = build_snapshot(conn, u, app_cfg)

    app = FastAPI(title="AI 台股私人波段投資助理 API", version="1.0.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.state.conn = conn
    app.state.universe = u
    app.state.cfg = app_cfg
    app.state.snapshot = cached_snapshot

    @app.get("/api/health")
    def get_health():
        n_active = conn.execute("SELECT COUNT(*) FROM active_positions").fetchone()[0]
        return {
            "status": "ok",
            "schema_version": SCHEMA_VERSION,
            "trade_date": app.state.snapshot["meta"]["trade_date"],
            "generated_at": app.state.snapshot["meta"]["generated_at"],
            "active_positions": n_active,
            "disclaimer": DISCLAIMER,
        }

    @app.get("/api/snapshot")
    def get_snapshot():
        app.state.snapshot["positions"] = build_positions_payload(conn, u)
        app.state.snapshot["paper_journal"] = build_paper_journal_payload(conn, app_cfg)
        return app.state.snapshot

    @app.get("/api/dashboard")
    def get_dashboard():
        return app.state.snapshot["dashboard"]

    @app.get("/api/positions")
    def get_positions():
        return build_positions_payload(conn, u)

    @app.get("/api/evaluation")
    def get_evaluation():
        return app.state.snapshot["evaluation"]

    @app.get("/api/etf")
    def get_etf(
        existing_cash: Optional[float] = None,
        monthly_budget: Optional[float] = None,
        held_006208: int = 0,
        held_00631l: int = 0,
    ):
        from dataclasses import asdict
        from .etf_allocator import compute_etf_plan
        etf_px = getattr(u, "etf_prices", None) or {"006208": 114.55, "00631L": 238.40}
        plan = compute_etf_plan(
            u.index,
            price_006208=float(etf_px.get("006208", 114.55)),
            price_00631l=float(etf_px.get("00631L", 238.40)),
            cfg=app_cfg,
            existing_cash_budget=existing_cash,
            monthly_budget=monthly_budget,
            held_006208_shares=held_006208,
            held_00631l_shares=held_00631l,
        )
        return asdict(plan)

    @app.get("/api/forward")
    def get_forward():
        from .forward_account import build_forward_payload
        return build_forward_payload(conn, u, app_cfg)

    @app.get("/api/paper/summary")
    def get_paper_summary():
        return {
            "positions": build_positions_payload(conn, u),
            "journal": build_paper_journal_payload(conn, app_cfg),
        }

    @app.post("/api/paper/buy")
    def post_paper_buy(req: PaperBuyRequest):
        trade_date = req.entry_date or app.state.snapshot["meta"]["trade_date"]
        row = conn.execute("SELECT name, industry, is_disposition FROM stocks_master WHERE code=?",
                           (req.code,)).fetchone()
        if row and row["is_disposition"]:
            raise HTTPException(status_code=400, detail="處置股禁止新建倉 (REJECT)")

        ind = row["industry"] if row else req.industry
        name = row["name"] if row else (req.name or req.code)
        conn.execute(
            """INSERT INTO stocks_master(code, name, industry, updated_at)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(code) DO NOTHING""",
            (req.code, name, ind, trade_date),
        )

        # Compute stop from stock series if omitted
        stop = req.stop_price
        if stop is None:
            df = u.prices.get(req.code)
            if df is None or len(df) < 20:
                stop = round(req.entry_price * 0.95, 2)
            else:
                from .indicators import atr, sma
                a14 = float(atr(df, app_cfg.risk.atr_window).iloc[-1])
                m20 = float(sma(df["close"], app_cfg.trend.ma_short).iloc[-1])
                lo = float(df["low"].iloc[-1])
                stop = initial_stop(req.entry_price, a14, lo, m20, app_cfg)

        if stop >= req.entry_price:
            raise HTTPException(status_code=400, detail="停損價必須低於進場價")

        active = load_active_positions(conn)
        held = [
            Held(
                code=p.code,
                industry=(conn.execute("SELECT industry FROM stocks_master WHERE code=?",
                                       (p.code,)).fetchone() or {"industry": "未分類"})["industry"],
                market_value=p.entry_price * p.shares,
            )
            for p in active
        ]
        plan = plan_entry(req.code, ind, req.entry_price, stop, held, None, app_cfg)
        if req.shares is None:
            if not plan.approved:
                raise HTTPException(status_code=400, detail=f"風控攔截：{plan.reason}")
            shares = plan.shares
        else:
            if len(held) >= app_cfg.risk.max_positions:
                raise HTTPException(status_code=400, detail="風控攔截：max_positions")
            if any(h.code == req.code for h in held):
                raise HTTPException(status_code=400, detail="風控攔截：already_held")
            shares = req.shares

        pos = open_position_db(conn, Position(
            code=req.code,
            entry_date=trade_date,
            entry_price=req.entry_price,
            shares=shares,
            initial_shares=shares,
            initial_stop=stop,
            current_stop=stop,
            highest_price=req.entry_price,
            is_simulated=True,
            note=req.note,
        ))
        return {
            "position": build_positions_payload(conn, u)["active"],
            "created_id": pos.id,
        }

    @app.post("/api/paper/close/{position_id}")
    def post_paper_close(position_id: int, req: PaperCloseRequest):
        active = {p.id: p for p in load_active_positions(conn)}
        pos = active.get(position_id)
        if pos is None:
            raise HTTPException(status_code=404, detail="找不到該筆持倉")

        exit_date = req.exit_date or app.state.snapshot["meta"]["trade_date"]
        if req.hold_days is not None:
            h_days = req.hold_days
        else:
            df = u.prices.get(pos.code)
            h_days = int((df.index > pd.Timestamp(pos.entry_date)).sum()) if df is not None else 1

        tr = _build_closed_trade(
            pos, exit_date=exit_date, exit_price=req.exit_price,
            closed_shares=pos.shares, hold_days=h_days,
            reason=req.reason, is_final=True, cfg=app_cfg,
        )
        ev = PositionEvent(
            event_date=exit_date, event_type=req.reason, price=req.exit_price,
            shares=pos.shares, stop_before=pos.current_stop, stop_after=pos.current_stop,
            detail=req.note,
        )
        apply_step_db(conn, pos, StepOutcome(position=None, events=[ev], closed_trades=[tr]))
        return build_paper_journal_payload(conn, app_cfg)

    return app


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(create_app(), host="127.0.0.1", port=8000)
