"""Post-inception AI auto-managed virtual account (100% autonomous ETF + Stock execution).

What the AI bot does automatically without human clicks:
  1. Initializes with NT$100,000 (`cfg.capital`) on `inception_date` (zero past backtest leakage).
  2. Automatically allocates & rebalances `006208` and `00631L` whenever target weights shift by >= 4%
     (initial build, bear reduce, high-point profit lock, or dip accumulation), paying real fees & 0.1% tax.
  3. Automatically executes individual stock trades across BOTH daily windows:
       - Morning open: fills prior day's PENDING limit orders if `open <= limit_price` (else `SKIPPED_GAP`).
       - Midday (12:51): auto-stops out any breached position & auto-buys midday `BUY` signals.
       - EOD (18:26): steps open positions via `step_position` and queues tomorrow's PENDING limit orders.
  4. Supports `restore_forward_from_snapshot` so stateless GitHub Actions runners preserve AI's exact
     portfolio, cash, orders, trades, and ledger across days via the published Pages `snapshot.json`.
"""
from __future__ import annotations

import math
import sqlite3
from dataclasses import asdict
from typing import Optional

from .config import Config
from .defense import DefenseStatus, analyze_failures, evaluate_defense_mode, floor_tw_tick
from .etf_allocator import ETFAllocationPlan
from .exit_machine import ClosedTrade, Position, bar_input_from_df, step_position
from .fees import broker_fee
from .stats import compute_trade_stats

ETF_SELL_TAX = 0.001


def _etf_sell_tax(amount: float) -> int:
    return int(math.floor(amount * ETF_SELL_TAX + 0.5)) if amount > 0 else 0


def ensure_forward_account(
    conn: sqlite3.Connection,
    trade_date: str,
    default_budget: float,
) -> dict:
    row = conn.execute("SELECT * FROM forward_account WHERE id = 1").fetchone()
    if row is None:
        conn.execute(
            """INSERT INTO forward_account(id, inception_date, allocated_budget, cash, peak_equity, updated_at)
               VALUES (1, ?, ?, ?, ?, ?)""",
            (trade_date, default_budget, default_budget, default_budget, trade_date),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM forward_account WHERE id = 1").fetchone()
    return dict(row)


def restore_forward_from_snapshot(
    conn: sqlite3.Connection,
    prev_fwd: dict,
    min_inception_date: str = "",
    expected_budget: Optional[float] = None,
) -> None:
    """Seed SQLite tables from previously deployed `snapshot['forward_live']` on stateless CI."""
    if not prev_fwd or not prev_fwd.get("inception_date"):
        return
    existing = conn.execute("SELECT 1 FROM forward_account WHERE id = 1").fetchone()
    if existing:
        return

    inc = str(prev_fwd["inception_date"])
    bud = float(prev_fwd.get("allocated_budget", 100000))
    if min_inception_date and inc < min_inception_date:
        return
    if expected_budget is not None and abs(bud - expected_budget) > 1.0:
        return
    cash = float(prev_fwd.get("cash", bud))
    peak = float(max(bud, prev_fwd.get("peak_equity", prev_fwd.get("equity", bud))))
    upd = str(prev_fwd.get("updated_at", inc))

    conn.execute(
        """INSERT INTO forward_account(id, inception_date, allocated_budget, cash, peak_equity, updated_at)
           VALUES (1, ?, ?, ?, ?, ?)""",
        (inc, bud, cash, peak, upd),
    )
    for eh in prev_fwd.get("etf_holdings", []):
        if int(eh.get("shares", 0)) > 0:
            conn.execute(
                "INSERT INTO forward_etf_holdings(code, name, shares, avg_price, updated_at) VALUES (?, ?, ?, ?, ?)",
                (eh["code"], eh["name"], int(eh["shares"]), float(eh["avg_price"]), upd),
            )
    for p in prev_fwd.get("active_positions", []):
        conn.execute(
            """INSERT INTO forward_positions(
                   code, name, industry, entry_date, entry_price, shares,
                   initial_shares, initial_stop, current_stop, highest_price,
                   partial_exit_done, breakeven_done)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                p["code"], p.get("name", p["code"]), p.get("industry", "未分類"),
                p["entry_date"], float(p["entry_price"]), int(p["shares"]),
                int(p.get("initial_shares", p["shares"])), float(p["initial_stop"]),
                float(p["current_stop"]), float(p.get("highest_price", p["entry_price"])),
                int(bool(p.get("partial_exit_done", False))),
                int(bool(p.get("breakeven_done", False))),
            ),
        )
    for od in reversed(prev_fwd.get("orders", [])):
        conn.execute(
            """INSERT OR IGNORE INTO forward_orders(
                   signal_date, code, name, industry, ref_close, limit_price,
                   stop_price, planned_shares, status, exec_date, exec_price, detail)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                od["signal_date"], od["code"], od.get("name", od["code"]),
                od.get("industry", "未分類"), float(od["ref_close"]), float(od["limit_price"]),
                float(od["stop_price"]), int(od["planned_shares"]), od["status"],
                od.get("exec_date"), od.get("exec_price"), od.get("detail", ""),
            ),
        )
    for tr in reversed(prev_fwd.get("closed_trades", [])):
        conn.execute(
            """INSERT INTO forward_trades(
                   code, name, entry_date, exit_date, entry_price, exit_price,
                   shares, gross_pnl, buy_fee, sell_fee, tax, net_pnl,
                   r_multiple, hold_days, exit_reason)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                tr["code"], tr.get("name", tr["code"]), tr["entry_date"], tr["exit_date"],
                float(tr["entry_price"]), float(tr["exit_price"]), int(tr["shares"]),
                float(tr["gross_pnl"]), int(tr["buy_fee"]), int(tr["sell_fee"]),
                int(tr["tax"]), float(tr["net_pnl"]), tr.get("r_multiple"),
                int(tr["hold_days"]), tr["exit_reason"],
            ),
        )
    for eq in prev_fwd.get("equity_curve", []):
        conn.execute(
            """INSERT OR IGNORE INTO forward_equity_log(
                   trade_date, equity, cash, market_value, drawdown, open_positions)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (
                eq["trade_date"], float(eq["equity"]), float(eq["cash"]),
                float(eq["market_value"]), float(eq["drawdown"]), int(eq.get("open_positions", 0)),
            ),
        )
    for lg in reversed(prev_fwd.get("ledger_logs", [])):
        conn.execute(
            """INSERT INTO forward_ledger_log(
                   exec_date, session, action, code, name, shares, price, fee_tax, detail)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                lg["exec_date"], lg["session"], lg["action"], lg["code"],
                lg["name"], int(lg["shares"]), float(lg["price"]),
                int(lg["fee_tax"]), lg.get("detail", ""),
            ),
        )
    conn.commit()


def _load_forward_trades(conn: sqlite3.Connection) -> list[ClosedTrade]:
    rows = conn.execute("SELECT * FROM forward_trades ORDER BY id ASC").fetchall()
    return [
        ClosedTrade(
            code=r["code"], entry_date=r["entry_date"], exit_date=r["exit_date"],
            entry_price=r["entry_price"], exit_price=r["exit_price"], shares=r["shares"],
            gross_pnl=r["gross_pnl"], buy_fee=r["buy_fee"], sell_fee=r["sell_fee"],
            tax=r["tax"], net_pnl=r["net_pnl"], r_multiple=r["r_multiple"],
            hold_days=r["hold_days"], exit_reason=r["exit_reason"], is_simulated=True,
        )
        for r in rows
    ]


def _load_forward_positions(conn: sqlite3.Connection) -> list[tuple[Position, str, str]]:
    rows = conn.execute("SELECT * FROM forward_positions ORDER BY id ASC").fetchall()
    return [
        (
            Position(
                id=r["id"], code=r["code"], entry_date=r["entry_date"],
                entry_price=r["entry_price"], shares=r["shares"],
                initial_shares=r["initial_shares"], initial_stop=r["initial_stop"],
                current_stop=r["current_stop"], highest_price=r["highest_price"],
                partial_exit_done=bool(r["partial_exit_done"]),
                breakeven_done=bool(r["breakeven_done"]), is_simulated=True,
            ),
            r["name"],
            r["industry"],
        )
        for r in rows
    ]


def _load_etf_holdings(conn: sqlite3.Connection) -> dict[str, dict]:
    rows = conn.execute("SELECT * FROM forward_etf_holdings").fetchall()
    return {r["code"]: dict(r) for r in rows if r["shares"] > 0}


def _log_bot_action(
    conn: sqlite3.Connection,
    exec_date: str,
    session: str,
    action: str,
    code: str,
    name: str,
    shares: int,
    price: float,
    fee_tax: int,
    detail: str,
) -> None:
    conn.execute(
        """INSERT INTO forward_ledger_log(exec_date, session, action, code, name, shares, price, fee_tax, detail)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (exec_date, session, action, code, name, shares, round(price, 2), fee_tax, detail),
    )


def _auto_rebalance_etfs(
    conn: sqlite3.Connection,
    trade_date: str,
    session_label: str,
    cash: float,
    stock_mkt_val: float,
    etf_plan: ETFAllocationPlan,
    cfg: Config,
) -> float:
    """AI autonomously buys/trims 006208 & 00631L when initial or weight drift >= 4%."""
    already_etf_today = conn.execute(
        "SELECT 1 FROM forward_ledger_log WHERE exec_date=? AND code IN ('006208','00631L')",
        (trade_date,),
    ).fetchone()
    if already_etf_today:
        return cash

    holdings = _load_etf_holdings(conn)
    px_map = {
        "006208": etf_plan.etf_006208.price,
        "00631L": etf_plan.etf_00631l.price,
    }
    etf_val = sum(h["shares"] * px_map.get(c, h["avg_price"]) for c, h in holdings.items())
    total_eq = max(1.0, cash + stock_mkt_val + etf_val)

    targets = [
        ("00631L", "元大台灣50正2", etf_plan.etf_00631l.target_weight, etf_plan.etf_00631l.signal_label),
        ("006208", "富邦台50", etf_plan.etf_006208.target_weight, etf_plan.etf_006208.signal_label),
    ]

    # 1. Execute trims/sells first so freed cash is available
    for code, name, tw, sig_lbl in targets:
        px = px_map[code]
        if px <= 0:
            continue
        cur = holdings.get(code, {"shares": 0, "avg_price": 0.0})
        cur_sh = int(cur["shares"])
        cur_w = (cur_sh * px) / total_eq
        if cur_sh > 0 and (cur_w - tw) >= 0.04:
            target_sh = math.floor((total_eq * tw) / px)
            sell_sh = cur_sh - target_sh
            if sell_sh > 0:
                amt = sell_sh * px
                fee = broker_fee(amt, cfg.fees)
                tax = _etf_sell_tax(amt)
                cash += amt - fee - tax
                rem = cur_sh - sell_sh
                if rem <= 0:
                    conn.execute("DELETE FROM forward_etf_holdings WHERE code=?", (code,))
                else:
                    conn.execute(
                        "UPDATE forward_etf_holdings SET shares=?, updated_at=? WHERE code=?",
                        (rem, trade_date, code),
                    )
                _log_bot_action(
                    conn, trade_date, session_label, "ETF_SELL", code, name,
                    sell_sh, px, fee + tax, f"AI 依建議 ({sig_lbl}) 自動減碼至 {tw*100:.0f}%",
                )
                holdings = _load_etf_holdings(conn)

    # 2. Execute buys if weight is >= 4% below target (phased in bear markets per Plan A!)
    tranches = max(1, cfg.etf.bear_tranche_count)
    gap_days = max(1, cfg.etf.bear_tranche_gap_days)
    last_buy_row = conn.execute(
        "SELECT exec_date FROM forward_ledger_log WHERE action='ETF_BUY' AND code='006208' ORDER BY id DESC LIMIT 1"
    ).fetchone()
    days_since_last_etf_buy = 999
    if last_buy_row and last_buy_row["exec_date"]:
        try:
            from datetime import date as _date
            d_prev = _date.fromisoformat(str(last_buy_row["exec_date"])[:10])
            d_cur = _date.fromisoformat(str(trade_date)[:10])
            days_since_last_etf_buy = max(0, (d_cur - d_prev).days)
        except Exception:
            days_since_last_etf_buy = 999

    for code, name, tw, sig_lbl in reversed(targets):
        px = px_map[code]
        if px <= 0 or tw <= 0:
            continue
        cur = holdings.get(code, {"shares": 0, "avg_price": 0.0})
        cur_sh = int(cur["shares"])
        cur_avg = float(cur["avg_price"])
        cur_w = (cur_sh * px) / total_eq
        if (tw - cur_w) >= 0.04:
            if etf_plan.is_bear_protection and code == "006208":
                if cur_sh > 0 and days_since_last_etf_buy < gap_days:
                    continue
                # Cap each bear-market buy to at most 1/tranches of target weight
                step_w = min(tw, cur_w + tw / tranches)
                target_sh = math.floor((total_eq * step_w) / px)
            else:
                target_sh = math.floor((total_eq * tw) / px)
            buy_sh = target_sh - cur_sh
            while buy_sh > 0 and buy_sh * px + broker_fee(buy_sh * px, cfg.fees) > cash:
                buy_sh -= 1
            if buy_sh > 0:
                fee = broker_fee(buy_sh * px, cfg.fees)
                cash -= buy_sh * px + fee
                new_tot = cur_sh + buy_sh
                new_avg = (cur_avg * cur_sh + px * buy_sh) / new_tot
                conn.execute(
                    """INSERT INTO forward_etf_holdings(code, name, shares, avg_price, updated_at)
                       VALUES (?, ?, ?, ?, ?)
                       ON CONFLICT(code) DO UPDATE SET
                           shares=excluded.shares, avg_price=excluded.avg_price, updated_at=excluded.updated_at""",
                    (code, name, new_tot, new_avg, trade_date),
                )
                _log_bot_action(
                    conn, trade_date, session_label, "ETF_BUY", code, name,
                    buy_sh, px, fee, f"AI 依建議 ({sig_lbl}) 自動買入配置 {tw*100:.0f}%",
                )
                holdings = _load_etf_holdings(conn)

    return cash


def _size_for_forward(
    total_budget: float,
    swing_budget: float,
    cash: float,
    entry_ref: float,
    stop_price: float,
    defense: DefenseStatus,
    cfg: Config,
    extra_risk_scale: float = 1.0,
) -> int:
    eff_scale = defense.risk_scale * extra_risk_scale
    if eff_scale <= 0 or entry_ref <= 0 or stop_price >= entry_ref:
        return 0
    # Reject entries with overly wide stop distance (e.g. >8%) that bleed high-volatility small caps
    stop_dist_pct = (entry_ref - stop_price) / entry_ref
    if cfg.risk.max_stop_pct > 0 and stop_dist_pct > cfg.risk.max_stop_pct:
        return 0
    risk_budget = max(swing_budget, total_budget) * cfg.risk.max_risk_per_trade * eff_scale
    pos_cap = max(swing_budget * 0.45, total_budget * cfg.risk.max_position_pct)
    by_risk = math.floor(risk_budget / (entry_ref - stop_price))
    by_cap = math.floor(pos_cap / entry_ref)
    shares = min(by_risk, by_cap)
    while shares > 0 and entry_ref * shares + broker_fee(entry_ref * shares, cfg.fees) > cash:
        shares -= 1
    return max(0, shares)


def step_forward_account(
    conn: sqlite3.Connection,
    trade_date: str,
    u,
    buy_candidates: list[dict],
    market_allows_entry: bool,
    cfg: Config,
    default_budget: Optional[float] = None,
    etf_plan: Optional[ETFAllocationPlan] = None,
    stage: str = "final",
    surge_candidates: Optional[list[dict]] = None,
) -> dict:
    """Autonomously manage ETF + Swing/Surge Stock virtual portfolio across morning / midday / final."""
    total_budget = float(default_budget if default_budget is not None else cfg.forward.initial_budget)
    acct = ensure_forward_account(conn, trade_date, total_budget)
    cash = float(acct["cash"])
    peak_eq = float(acct["peak_equity"])
    budget = float(acct["allocated_budget"])

    session_tag = "12:51盤中" if stage == "midday" else "盤後/開盤"

    # Swing sub-budget follows AI's swing pool ratio (or 100% if no etf_plan passed in unit test)
    swing_ratio = (
        max(0.2, 1.0 - etf_plan.etf_006208.target_weight - etf_plan.etf_00631l.target_weight)
        if etf_plan is not None
        else 1.0
    )
    swing_budget = budget * swing_ratio

    already_logged = conn.execute(
        "SELECT 1 FROM forward_equity_log WHERE trade_date = ?", (trade_date,)
    ).fetchone()

    # Step 1 & 2: Morning fills + EOD/Midday position exits on new trading dates
    if trade_date > acct["inception_date"]:
        pend_rows = conn.execute(
            "SELECT * FROM forward_orders WHERE status = 'PENDING' AND signal_date < ? ORDER BY id ASC",
            (trade_date,),
        ).fetchall()
        cur_positions = _load_forward_positions(conn)
        held_codes = {p.code for p, _, _ in cur_positions}
        held_inds = [ind for _, _, ind in cur_positions]

        trades_so_far = _load_forward_trades(conn)
        # Bug fix: compute true mark-to-market equity (cash + stocks + ETFs), NOT cash alone!
        # Using cash alone falsely triggered CIRCUIT_BREAKER (max_positions=0) whenever ETFs > 15%.
        etf_px_cur = getattr(u, "etf_prices", None) or {}
        etf_val_cur = sum(
            h["shares"] * float(etf_px_cur.get(c, h["avg_price"]))
            for c, h in _load_etf_holdings(conn).items()
        )
        stock_val_cur = sum(
            (float(u.prices[p.code]["close"].iloc[-1]) if p.code in u.prices else p.entry_price) * p.shares
            for p, _, _ in cur_positions
        )
        eq_now = cash + stock_val_cur + etf_val_cur
        cur_dd = max(0.0, (peak_eq - eq_now) / peak_eq) if peak_eq > 0 else 0.0
        defense_now = evaluate_defense_mode(trades_so_far, cur_dd, cfg)

        for od in pend_rows:
            code = od["code"]
            df = u.prices.get(code)
            if df is None or df.empty:
                continue
            open_px = float(df["open"].iloc[-1])
            if open_px > float(od["limit_price"]):
                conn.execute(
                    "UPDATE forward_orders SET status='SKIPPED_GAP', exec_date=?, exec_price=?, detail=? WHERE id=?",
                    (trade_date, open_px, f"開盤 {open_px:.2f} > 限價上限 {od['limit_price']:.2f} 放棄追價", od["id"]),
                )
                continue

            if (
                len(held_codes) >= defense_now.max_positions
                or code in held_codes
                or held_inds.count(od["industry"]) >= cfg.risk.max_per_industry
                or float(od["stop_price"]) >= open_px
            ):
                conn.execute(
                    "UPDATE forward_orders SET status='SKIPPED_RISK', exec_date=?, exec_price=?, detail=? WHERE id=?",
                    (trade_date, open_px, "持倉檔數或產業風控上限攔截", od["id"]),
                )
                continue

            shares = int(od["planned_shares"])
            while shares > 0 and open_px * shares + broker_fee(open_px * shares, cfg.fees) > cash:
                shares -= 1
            if shares <= 0:
                conn.execute(
                    "UPDATE forward_orders SET status='SKIPPED_RISK', exec_date=?, exec_price=?, detail=? WHERE id=?",
                    (trade_date, open_px, "可用現金不足", od["id"]),
                )
                continue

            fee = broker_fee(open_px * shares, cfg.fees)
            cash -= open_px * shares + fee
            stop_px = float(od["stop_price"])
            conn.execute(
                """INSERT INTO forward_positions(
                       code, name, industry, entry_date, entry_price, shares,
                       initial_shares, initial_stop, current_stop, highest_price)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (code, od["name"], od["industry"], trade_date, open_px, shares,
                 shares, stop_px, stop_px, open_px),
            )
            conn.execute(
                "UPDATE forward_orders SET status='FILLED', exec_date=?, exec_price=?, planned_shares=?, detail=? WHERE id=?",
                (trade_date, open_px, shares, f"開盤自動成交 {shares} 股 @ {open_px:.2f}", od["id"]),
            )
            _log_bot_action(
                conn, trade_date, "09:00開盤", "STOCK_BUY", code, od["name"],
                shares, open_px, fee, f"依盤前限價單自動買進（停損 {stop_px:.2f}）",
            )
            held_codes.add(code)
            held_inds.append(od["industry"])

        # Step open stock positions (stop-loss / time-stop / partial / trail)
        for pos, name, _ind in _load_forward_positions(conn):
            if already_logged and not (stage == "final" and pos.entry_date < trade_date):
                continue
            df = u.prices.get(pos.code)
            if df is None or df.empty:
                continue
            bar = bar_input_from_df(df, pos.entry_date, cfg)
            outcome = step_position(pos, bar, cfg)
            for tr in outcome.closed_trades:
                cash += tr.exit_price * tr.shares - tr.sell_fee - tr.tax
                conn.execute(
                    """INSERT INTO forward_trades(
                           code, name, entry_date, exit_date, entry_price, exit_price,
                           shares, gross_pnl, buy_fee, sell_fee, tax, net_pnl,
                           r_multiple, hold_days, exit_reason)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (tr.code, name, tr.entry_date, tr.exit_date, tr.entry_price,
                     tr.exit_price, tr.shares, tr.gross_pnl, tr.buy_fee, tr.sell_fee,
                     tr.tax, tr.net_pnl, tr.r_multiple, tr.hold_days, tr.exit_reason),
                )
                _log_bot_action(
                    conn, trade_date, session_tag, "STOCK_SELL", tr.code, name,
                    tr.shares, tr.exit_price, tr.sell_fee + tr.tax,
                    f"AI 自動執行 {tr.exit_reason}（淨損益 NT${tr.net_pnl:+,.0f}）",
                )
            if outcome.position is None:
                conn.execute("DELETE FROM forward_positions WHERE id = ?", (pos.id,))
            else:
                up = outcome.position
                conn.execute(
                    """UPDATE forward_positions
                       SET shares=?, current_stop=?, highest_price=?,
                           partial_exit_done=?, breakeven_done=?
                       WHERE id=?""",
                    (up.shares, up.current_stop, up.highest_price,
                     int(up.partial_exit_done), int(up.breakeven_done), pos.id),
                )

    # Step 3: Autonomous ETF allocation / rebalancing
    # When defer_etf_on_date matches tonight's reset date, wait until tomorrow morning open to buy ETFs!
    defer_etf_today = (default_budget is None) and (trade_date == cfg.forward.defer_etf_on_date)
    cur_positions = _load_forward_positions(conn)
    stock_mkt_val = sum(
        (float(u.prices[p.code]["close"].iloc[-1]) if p.code in u.prices else p.entry_price) * p.shares
        for p, _, _ in cur_positions
    )
    if etf_plan is not None and not defer_etf_today:
        cash = _auto_rebalance_etfs(
            conn, trade_date, session_tag, cash, stock_mkt_val, etf_plan, cfg
        )

    # Step 4: Midday immediate execution OR EOD queue tomorrow's PENDING orders (including Surge Radar!)
    etf_holdings = _load_etf_holdings(conn)
    etf_px_map = getattr(u, "etf_prices", None) or {}
    etf_mkt_val = sum(
        h["shares"] * float(etf_px_map.get(c, h["avg_price"]))
        for c, h in etf_holdings.items()
    )
    equity = cash + stock_mkt_val + etf_mkt_val
    peak_eq = max(peak_eq, equity)
    dd = (peak_eq - equity) / peak_eq if peak_eq > 0 else 0.0

    fwd_trades = _load_forward_trades(conn)
    defense = evaluate_defense_mode(fwd_trades, dd, cfg)
    held_codes = {p.code for p, _, _ in cur_positions}
    held_inds = [ind for _, _, ind in cur_positions]

    # Merge AI BUY candidates + Surge Radar candidates
    combined_cands: list[dict] = list(buy_candidates)
    seen_cands = {c["code"] for c in combined_cands}
    for sc in (surge_candidates or []):
        if sc["code"] not in seen_cands:
            combined_cands.append({
                "code": sc["code"],
                "name": sc["name"],
                "industry": sc["industry"],
                "close": sc["close"],
                "atr14": sc["atr14"],
                "stop_price": sc["stop_trigger_price"],
                "is_surge": True,
                "day_ret": sc.get("day_ret", 0.0),
                "is_locked_limit_up": bool(sc.get("is_locked_limit_up", False)),
                "surge_stage": sc.get("surge_stage", "PRE_IGNITION"),
            })
            seen_cands.add(sc["code"])

    can_enter_stocks = market_allows_entry or (cfg.forward.enable_surge_in_bear and bool(surge_candidates))
    eff_max_pos = (
        defense.max_positions
        if market_allows_entry
        else min(defense.max_positions, cfg.forward.bear_surge_max_positions)
    )
    extra_scale = 1.0 if market_allows_entry else cfg.forward.bear_surge_risk_scale

    if can_enter_stocks and eff_max_pos > len(held_codes) and combined_cands:
        slots = eff_max_pos - len(held_codes)
        # Reserve planned ETF cash if ETFs are deferred until tomorrow morning open
        reserved_etf_cash = (
            budget * (etf_plan.etf_006208.target_weight + etf_plan.etf_00631l.target_weight)
            if (defer_etf_today and etf_plan is not None and not etf_holdings)
            else 0.0
        )
        if stage == "midday":
            for c in combined_cands:
                if slots <= 0:
                    break
                code, ind = c["code"], c["industry"]
                if code in held_codes or held_inds.count(ind) >= cfg.risk.max_per_industry:
                    continue
                # Cannot buy a stock that is already locked at limit-up intraday (zero ask liquidity)
                if c.get("is_locked_limit_up") or float(c.get("day_ret", 0.0)) >= cfg.surge.locked_limit_up_ret:
                    continue
                px_now = float(c["close"])
                stop_px = floor_tw_tick(c["stop_price"])
                avail_stock_cash = max(0.0, cash - reserved_etf_cash)
                qty = _size_for_forward(
                    budget, swing_budget, avail_stock_cash, px_now, stop_px, defense, cfg, extra_scale
                )
                if qty <= 0:
                    continue
                fee = broker_fee(px_now * qty, cfg.fees)
                cash -= px_now * qty + fee
                slots -= 1
                held_codes.add(code)
                held_inds.append(ind)
                conn.execute(
                    """INSERT INTO forward_positions(
                           code, name, industry, entry_date, entry_price, shares,
                           initial_shares, initial_stop, current_stop, highest_price)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (code, c["name"], ind, trade_date, px_now, qty, qty, stop_px, stop_px, px_now),
                )
                conn.execute(
                    """INSERT INTO forward_orders(
                           signal_date, code, name, industry, ref_close, limit_price,
                           stop_price, planned_shares, status, exec_date, exec_price, detail)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'FILLED', ?, ?, ?)
                       ON CONFLICT(signal_date, code) DO NOTHING""",
                    (trade_date, code, c["name"], ind, px_now, px_now, stop_px, qty,
                     trade_date, px_now, f"盤中自動成交 {qty} 股 @ {px_now:.2f}"),
                )
                _log_bot_action(
                    conn, trade_date, "12:51盤中", "STOCK_BUY", code, c["name"],
                    qty, px_now, fee, f"盤中飆股/突破訊號自動買進（停損 {stop_px:.2f}）",
                )
        else:
            # Post-market: queue tomorrow morning's PENDING limit orders
            sim_cash = max(0.0, cash - reserved_etf_cash)
            for c in combined_cands:
                if slots <= 0:
                    break
                code, ind = c["code"], c["industry"]
                if code in held_codes or held_inds.count(ind) >= cfg.risk.max_per_industry:
                    continue
                limit_px = floor_tw_tick(c["close"] + cfg.risk.gap_atr_multiple * c["atr14"])
                stop_px = floor_tw_tick(c["stop_price"])
                qty = _size_for_forward(
                    budget, swing_budget, sim_cash, limit_px, stop_px, defense, cfg, extra_scale
                )
                if qty <= 0:
                    continue
                sim_cash -= limit_px * qty + broker_fee(limit_px * qty, cfg.fees)
                slots -= 1
                held_inds.append(ind)
                tag_str = "短線飆股" if c.get("is_surge") else "量化選股"
                conn.execute(
                    """INSERT INTO forward_orders(
                           signal_date, code, name, industry, ref_close, limit_price,
                           stop_price, planned_shares, status, detail)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)
                       ON CONFLICT(signal_date, code) DO UPDATE SET
                           limit_price=excluded.limit_price, stop_price=excluded.stop_price,
                           planned_shares=excluded.planned_shares, detail=excluded.detail""",
                    (trade_date, code, c["name"], ind, c["close"], limit_px, stop_px, qty,
                     f"[{tag_str}] 明日開盤限價 <= {limit_px:.2f} 自動買進 {qty} 股（停損 {stop_px:.2f}）"),
                )

    # Recompute final mark-to-market after any midday buys
    cur_positions = _load_forward_positions(conn)
    stock_mkt_val = sum(
        (float(u.prices[p.code]["close"].iloc[-1]) if p.code in u.prices else p.entry_price) * p.shares
        for p, _, _ in cur_positions
    )
    equity = cash + stock_mkt_val + etf_mkt_val
    peak_eq = max(peak_eq, equity)
    dd = (peak_eq - equity) / peak_eq if peak_eq > 0 else 0.0

    conn.execute(
        "UPDATE forward_account SET cash=?, peak_equity=?, updated_at=? WHERE id=1",
        (cash, peak_eq, trade_date),
    )
    conn.execute(
        """INSERT INTO forward_equity_log(trade_date, equity, cash, market_value, drawdown, open_positions)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(trade_date) DO UPDATE SET
               equity=excluded.equity, cash=excluded.cash, market_value=excluded.market_value,
               drawdown=excluded.drawdown, open_positions=excluded.open_positions""",
        (trade_date, round(equity, 0), round(cash, 0), round(stock_mkt_val + etf_mkt_val, 0),
         round(dd, 4), len(cur_positions)),
    )
    conn.commit()
    return build_forward_payload(conn, u, cfg)


def build_forward_payload(conn: sqlite3.Connection, u, cfg: Config) -> dict:
    acct = conn.execute("SELECT * FROM forward_account WHERE id = 1").fetchone()
    if acct is None:
        return {}
    cur_positions = _load_forward_positions(conn)
    pos_list: list[dict] = []
    stock_val = 0.0
    for p, name, ind in cur_positions:
        cur_px = float(u.prices[p.code]["close"].iloc[-1]) if u and p.code in u.prices else p.entry_price
        stock_val += cur_px * p.shares
        pos_list.append({
            **asdict(p),
            "name": name,
            "industry": ind,
            "current_price": round(cur_px, 2),
            "unrealized_pnl": round((cur_px - p.entry_price) * p.shares, 0),
            "unrealized_pct": round(cur_px / p.entry_price - 1.0, 4),
        })

    etf_px_map = getattr(u, "etf_prices", None) or {}
    etf_rows = _load_etf_holdings(conn)
    etf_list: list[dict] = []
    etf_val = 0.0
    for code, r in sorted(etf_rows.items()):
        cur_px = float(etf_px_map.get(code, r["avg_price"]))
        mv = cur_px * r["shares"]
        etf_val += mv
        unr = (cur_px - r["avg_price"]) * r["shares"]
        etf_list.append({
            "code": code,
            "name": r["name"],
            "shares": int(r["shares"]),
            "avg_price": round(float(r["avg_price"]), 2),
            "current_price": round(cur_px, 2),
            "market_value": round(mv, 0),
            "unrealized_pnl": round(unr, 0),
            "unrealized_pct": round(cur_px / r["avg_price"] - 1.0, 4) if r["avg_price"] > 0 else 0.0,
        })

    cash = float(acct["cash"])
    budget = float(acct["allocated_budget"])
    peak_eq = float(acct["peak_equity"])
    mkt_val = stock_val + etf_val
    equity = cash + mkt_val
    dd = max(0.0, (peak_eq - equity) / peak_eq) if peak_eq > 0 else 0.0

    fwd_trades = _load_forward_trades(conn)
    stats = compute_trade_stats(fwd_trades, cfg)
    defense = evaluate_defense_mode(fwd_trades, dd, cfg)
    attribution = analyze_failures(fwd_trades)

    orders = [
        dict(r)
        for r in conn.execute("SELECT * FROM forward_orders ORDER BY id DESC LIMIT 30").fetchall()
    ]
    eq_log = [
        dict(r)
        for r in conn.execute("SELECT * FROM forward_equity_log ORDER BY trade_date ASC").fetchall()
    ]
    ledger_logs = [
        dict(r)
        for r in conn.execute("SELECT * FROM forward_ledger_log ORDER BY id DESC LIMIT 40").fetchall()
    ]

    benchmark_info = {}
    idx_df = getattr(u, "index", None) if u is not None else None
    if idx_df is not None and not idx_df.empty and "close" in idx_df.columns:
        try:
            inc_dt = str(acct["inception_date"])
            idx_dates = [str(d)[:10] for d in idx_df.index]
            start_pos = next((i for i, d in enumerate(idx_dates) if d >= inc_dt), 0)
            t_start = float(idx_df["close"].iloc[start_pos])
            t_end = float(idx_df["close"].iloc[-1])
            if t_start > 0:
                t_ret = t_end / t_start - 1.0
                ai_ret = (equity / budget - 1.0) if budget > 0 else 0.0
                benchmark_info = {
                    "taiex_start": round(t_start, 2),
                    "taiex_end": round(t_end, 2),
                    "taiex_return": round(t_ret, 4),
                    "alpha_vs_taiex": round(ai_ret - t_ret, 4),
                }
        except Exception:
            benchmark_info = {}

    return {
        "inception_date": acct["inception_date"],
        "updated_at": acct["updated_at"],
        "allocated_budget": round(budget, 0),
        "peak_equity": round(peak_eq, 0),
        "cash": round(cash, 0),
        "etf_market_value": round(etf_val, 0),
        "stock_market_value": round(stock_val, 0),
        "market_value": round(mkt_val, 0),
        "equity": round(equity, 0),
        "total_return": round(equity / budget - 1.0, 4) if budget > 0 else 0.0,
        "drawdown": round(dd, 4),
        "defense": asdict(defense),
        "failure_attribution": asdict(attribution),
        "stats": asdict(stats),
        "etf_holdings": etf_list,
        "active_positions": pos_list,
        "orders": orders,
        "closed_trades": [asdict(t) for t in reversed(fwd_trades)],
        "equity_curve": eq_log,
        "ledger_logs": ledger_logs,
        "benchmark": benchmark_info,
    }
