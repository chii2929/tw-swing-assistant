"""Cloud hands-free monitor for user's Private GitHub Gist sync file.

Runs inside GitHub Actions (even when the user's phone/PWA is completely closed!):
  1. Reads `tw-swing-assistant-sync.json` from the user's Private GitHub Gist (`GIST_SYNC_TOKEN`).
  2. Fetches real intraday OHLC quotes from Yahoo Finance (TWSE `.TW` / TPEX `.TWO`) with zero CORS issues.
  3. Automatically fills any PENDING next-day simulated orders whose limit price was reached,
     adjusting stop-loss & take-profit relative to actual fill price, and writes back to the Gist.
  4. Checks all active simulated positions for stop-loss breaches and sends instant Telegram alerts
     (strictly on Taiwan trading days only, never on weekends/holidays).
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

from .defense import floor_tw_tick, tw_tick_size
from .finmind_client import is_etf_code
from .run_daily import TW_TZ, is_tw_trading_day
from .telegram_bot import send_telegram_message
from .twse_alerts import fetch_official_tw_regulatory_alerts


DAY_TRADE_LOT_SIZE = 1000


def _cathay_fee(amount: float) -> int:
    """Cathay Securities 28% electronic fee, floored (無條件捨去), min NT$1."""
    if amount <= 0:
        return 0
    return max(1, int(amount * 0.001425 * 0.28))


def _sell_tax(amount: float, is_day_trade: bool = False, is_etf: bool = False) -> int:
    """Taiwan Securities Transaction Tax, floored (無條件捨去):
    ETF = 0.10%, Day-Trade Stock = 0.15%, Regular Swing Stock = 0.30%.
    """
    if amount <= 0:
        return 0
    rate = 0.001 if is_etf else (0.0015 if is_day_trade else 0.003)
    return int(amount * rate)

GIST_FILENAME = "tw-swing-assistant-sync.json"
GH_API = "https://api.github.com"


def _gh_headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token.strip()}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }


def _find_and_load_gist(token: str) -> tuple[str | None, dict[str, Any] | None]:
    r = httpx.get(f"{GH_API}/gists?per_page=100", headers=_gh_headers(token), timeout=15.0)
    r.raise_for_status()
    gists = r.json()
    matches = [
        g for g in gists if isinstance(g.get("files"), dict) and GIST_FILENAME in g["files"]
    ]
    matches.sort(key=lambda g: g.get("updated_at", ""), reverse=True)
    if not matches:
        return None, None
    gid = str(matches[0]["id"])
    detail = httpx.get(f"{GH_API}/gists/{gid}", headers=_gh_headers(token), timeout=15.0)
    detail.raise_for_status()
    file_obj = detail.json().get("files", {}).get(GIST_FILENAME) or {}
    content = str(file_obj.get("content") or "")
    if file_obj.get("truncated") and file_obj.get("raw_url"):
        raw = httpx.get(str(file_obj["raw_url"]), timeout=15.0)
        if raw.status_code == 200:
            content = raw.text
    if not content.strip():
        return gid, None
    return gid, json.loads(content)


def _save_gist(token: str, gist_id: str, payload: dict[str, Any]) -> None:
    payload["updatedAt"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    body = {
        "files": {
            GIST_FILENAME: {
                "content": json.dumps(payload, ensure_ascii=False, indent=2),
            }
        }
    }
    r = httpx.patch(
        f"{GH_API}/gists/{gist_id}",
        headers={**_gh_headers(token), "Content-Type": "application/json"},
        json=body,
        timeout=20.0,
    )
    r.raise_for_status()


def fetch_yahoo_intraday_ohlc(code: str) -> dict[str, Any] | None:
    """Fetch today's live intraday OHLC for a TWSE (.TW) or TPEX (.TWO) symbol."""
    clean = code.strip().upper()
    headers = {"User-Agent": "Mozilla/5.0"}
    for suffix in (".TW", ".TWO"):
        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{clean}{suffix}?interval=5m&range=1d"
        try:
            r = httpx.get(url, headers=headers, timeout=10.0)
            if r.status_code != 200:
                continue
            res = (r.json().get("chart", {}).get("result") or [None])[0]
            if not res:
                continue
            meta = res.get("meta") or {}
            quote = (res.get("indicators", {}).get("quote") or [{}])[0]
            ts_list = res.get("timestamp") or []
            raw_o = quote.get("open") or []
            raw_h = quote.get("high") or []
            raw_l = quote.get("low") or []
            raw_c = quote.get("close") or []
            bars_all: list[dict[str, Any]] = []
            for idx, raw_ts in enumerate(ts_list):
                c_val = raw_c[idx] if idx < len(raw_c) else None
                if c_val is None or c_val <= 0:
                    continue
                o_val = raw_o[idx] if idx < len(raw_o) and raw_o[idx] is not None and raw_o[idx] > 0 else c_val
                h_val = raw_h[idx] if idx < len(raw_h) and raw_h[idx] is not None and raw_h[idx] > 0 else max(o_val, c_val)
                l_val = raw_l[idx] if idx < len(raw_l) and raw_l[idx] is not None and raw_l[idx] > 0 else min(o_val, c_val)
                tw_ts = int(raw_ts) + 8 * 3600
                b_dt = datetime.fromtimestamp(int(raw_ts), tz=TW_TZ).strftime("%Y-%m-%d")
                bars_all.append({
                    "date": b_dt,
                    "ts": tw_ts,
                    "open": round(float(o_val), 2),
                    "high": round(float(max(h_val, o_val, c_val)), 2),
                    "low": round(float(min(l_val, o_val, c_val)), 2),
                    "close": round(float(c_val), 2),
                })

            if not bars_all:
                reg_px = meta.get("regularMarketPrice")
                if reg_px and reg_px > 0:
                    now_tw = datetime.now(TW_TZ)
                    tw_ts = int(now_tw.timestamp()) + 8 * 3600
                    bars_all = [{
                        "date": now_tw.strftime("%Y-%m-%d"),
                        "ts": tw_ts,
                        "open": round(float(reg_px), 2),
                        "high": round(float(reg_px), 2),
                        "low": round(float(reg_px), 2),
                        "close": round(float(reg_px), 2),
                    }]
                else:
                    continue

            bar_dt = bars_all[-1]["date"]
            day_bars = [b for b in bars_all if b["date"] == bar_dt]
            prev_close = float(
                meta.get("chartPreviousClose")
                or meta.get("previousClose")
                or day_bars[0]["open"]
            )
            return {
                "code": clean,
                "date": bar_dt,
                "open": day_bars[0]["open"],
                "high": max(b["high"] for b in day_bars),
                "low": min(b["low"] for b in day_bars),
                "close": day_bars[-1]["close"],
                "prev_close": round(prev_close, 2),
                "last_ts": day_bars[-1]["ts"],
                "bars_5m": day_bars,
            }
        except Exception:
            continue
    return None


def _ceil_tw_tick(price: float, is_etf: bool = False) -> float:
    if price <= 0:
        return 0.0
    tick = tw_tick_size(price, is_etf=is_etf)
    import math

    return round(math.ceil((price - 1e-9) / tick) * tick, 2)


def reconcile_and_alert_gist_data(
    data: dict[str, Any],
    quotes: dict[str, dict[str, Any]],
    today_tw: str,
    is_eod_close: bool = False,
    regulatory_alerts: dict[str, dict[str, Any]] | None = None,
) -> tuple[dict[str, Any], bool, list[str], list[str]]:
    """Pure reconciliation, stop-loss detection & Cloud AI Day-Trading on Gist JSON.

    Returns (updated_data, changed, fill_messages, stop_messages).
    """
    app_sim = data.get("appSim")
    if not isinstance(app_sim, dict):
        return data, False, [], []

    changed = False
    fill_msgs: list[str] = []
    stop_msgs: list[str] = []

    cash = float(app_sim.get("cash", 0))
    positions: list[dict[str, Any]] = list(app_sim.get("stockPositions") or [])
    pending: list[dict[str, Any]] = list(app_sim.get("pendingOrders") or [])
    logs: list[str] = list(app_sim.get("logs") or [])

    # 1. Reconcile PENDING orders
    next_pending: list[dict[str, Any]] = []
    for od in pending:
        if od.get("status") != "PENDING":
            next_pending.append(od)
            continue
        code = str(od.get("code", "")).strip().upper()
        target_dt = str(od.get("targetTradeDate", ""))
        q = quotes.get(code)
        if not q or not q.get("date") or q["date"] < target_dt:
            next_pending.append(od)
            continue

        side = str(od.get("side", "LONG"))
        limit_px = float(od.get("limitPrice", 0))
        bar_open = float(q["open"])
        bar_low = float(q["low"])
        bar_high = float(q["high"])

        fill_px: float | None = None
        if side == "LONG":
            if bar_open > 0 and bar_open <= limit_px:
                fill_px = bar_open
            elif bar_low > 0 and bar_low <= limit_px:
                fill_px = limit_px
        else:
            if bar_open > 0 and bar_open >= limit_px:
                fill_px = bar_open
            elif bar_high > 0 and bar_high >= limit_px:
                fill_px = limit_px

        if fill_px is None:
            next_pending.append(od)
            continue

        changed = True
        shares = int(od.get("shares", 0))
        reserved = float(od.get("reservedCash", 0))
        actual_cost = fill_px * shares + _cathay_fee(fill_px * shares)
        cash = round(cash + reserved - actual_cost)

        is_etf = is_etf_code(code)
        orig_stop = float(od.get("stopPrice", 0))
        risk_dist = max(tw_tick_size(fill_px, is_etf=is_etf), abs(limit_px - orig_stop))
        adj_stop = (
            _ceil_tw_tick(fill_px + risk_dist, is_etf=is_etf)
            if side == "SHORT"
            else floor_tw_tick(max(0.01, fill_px - risk_dist), is_etf=is_etf)
        )
        orig_tp = od.get("takeProfitPrice")
        adj_tp = (
            floor_tw_tick(max(0.01, fill_px * (float(orig_tp) / limit_px)), is_etf=is_etf)
            if orig_tp and limit_px > 0
            else orig_tp
        )

        in_lot = {
            "id": f"lot-{od.get('id')}",
            "date": q["date"],
            "action": "SHORT" if side == "SHORT" else "BUY",
            "price": round(fill_px, 2),
            "shares": shares,
            "fee": _cathay_fee(fill_px * shares),
            "note": od.get("note", ""),
        }
        od_mode = od.get("tradeMode", "SWING")
        existing_idx = next(
            (
                i
                for i, p in enumerate(positions)
                if str(p.get("code", "")).strip().upper() == code
                and str(p.get("trade_mode", "SWING")) == od_mode
                and str(p.get("side", "LONG")) == side
            ),
            None,
        )
        if existing_idx is not None:
            cur = positions[existing_idx]
            cur_sh = int(cur.get("shares", 0))
            cur_px = float(cur.get("entry_price", fill_px))
            cur_lots = list(cur.get("lots") or [])
            if not cur_lots:
                cur_lots.append(
                    {
                        "id": f"lot-{cur.get('id', code)}",
                        "date": cur.get("entry_date", q["date"]),
                        "action": "SHORT" if side == "SHORT" else "BUY",
                        "price": round(cur_px, 2),
                        "shares": cur_sh,
                        "fee": _cathay_fee(cur_px * cur_sh),
                        "note": cur.get("note", ""),
                    }
                )
            tot_sh = cur_sh + shares
            avg_px = round((cur_px * cur_sh + fill_px * shares) / tot_sh, 2) if tot_sh > 0 else round(fill_px, 2)
            cur["shares"] = tot_sh
            cur["initial_shares"] = int(cur.get("initial_shares", cur_sh)) + shares
            cur["entry_price"] = avg_px
            cur["lots"] = cur_lots + [in_lot]
            positions[existing_idx] = cur
        else:
            new_pos = {
                "id": f"pos-{od.get('id')}",
                "code": code,
                "name": od.get("name", code),
                "industry": od.get("industry", "台股"),
                "entry_date": q["date"],
                "entry_price": round(fill_px, 2),
                "shares": shares,
                "initial_shares": shares,
                "initial_stop": adj_stop,
                "current_stop": adj_stop,
                "take_profit": adj_tp,
                "highest_price": round(fill_px, 2),
                "lowest_price": round(fill_px, 2),
                "partial_exit_done": False,
                "breakeven_done": False,
                "session": "PRE_OPEN",
                "trade_mode": od_mode,
                "side": side,
                "note": od.get("note", ""),
                "lots": [in_lot],
            }
            positions.insert(0, new_pos)
        log_line = f"{q['date']} [雲端預約單自動成交] {code} {od.get('name', code)} {shares}股 @ {fill_px:.2f} (停損 {adj_stop:.2f})"
        logs.insert(0, log_line)
        fill_msgs.append(log_line)

        filled_od = dict(od)
        filled_od["status"] = "FILLED"
        filled_od["execPrice"] = round(fill_px, 2)
        filled_od["execTime"] = f"{q['date']} 雲端成交"
        next_pending.append(filled_od)

    # 2. Check stop-loss breaches on all active simulated positions (with daily dedup)
    alerted: list[str] = list(data.get("cloudStopAlerted") or [])
    alerted_set = set(alerted)
    for pos in positions:
        code = str(pos.get("code", "")).strip().upper()
        stop_px = float(pos.get("current_stop", 0))
        side = str(pos.get("side", "LONG"))
        q = quotes.get(code)
        if not q or stop_px <= 0:
            continue
        # On entry day itself, never use pre-entry morning high/low to trigger false stop alerts!
        entry_dt = str(pos.get("entry_date", ""))
        entry_ts = int(pos.get("entry_ts") or 0)
        bars_5m = q.get("bars_5m") or []
        if entry_dt == today_tw:
            post_bars = [b for b in bars_5m if int(b.get("ts") or 0) > entry_ts] if entry_ts > 0 else []
            if post_bars:
                extreme = (
                    max(float(b["high"]) for b in post_bars)
                    if side == "SHORT"
                    else min(float(b["low"]) for b in post_bars)
                )
            else:
                extreme = float(q["close"])
        else:
            extreme = max(float(q["close"]), float(q["high"])) if side == "SHORT" else min(float(q["close"]), float(q["low"]))
        breached = extreme >= stop_px if side == "SHORT" else extreme <= stop_px
        if not breached:
            continue
        dedup_key = f"{today_tw}:{code}:{side}:{stop_px:.2f}"
        if dedup_key in alerted_set:
            continue
        alerted_set.add(dedup_key)
        alerted.append(dedup_key)
        changed = True
        stop_msgs.append(
            f"🚨 雲端停損觸價警報｜{code} {pos.get('name', code)} ({pos.get('shares', 0)}股)\n"
            f"• 最新價：{q['close']:.2f}（盤中極值 {extreme:.2f}）\n"
            f"• 防守停損：{stop_px:.2f}\n"
            f"👉 已觸及停損線，請立即檢視處理！"
        )

    # 2b. Check official TWSE/TPEX Disposition, Pending Disposition & Attention alerts
    #     ONLY on stocks the user actually holds (real ledger), has simulated positions, or has pending orders
    #     (NEVER on pure watchlist / observation items!)
    if regulatory_alerts:
        tracked_map: dict[str, str] = {}
        for pos in positions:
            c = str(pos.get("code", "")).strip().upper()
            if c:
                tracked_map[c] = str(pos.get("name") or c)
        for od in next_pending:
            if od.get("status") == "PENDING":
                c = str(od.get("code", "")).strip().upper()
                if c and c not in tracked_map:
                    tracked_map[c] = str(od.get("name") or c)
        # Replay real ledger entries to find currently held real stocks/ETFs (net shares > 0)
        ledger_shares: dict[str, int] = {}
        ledger_names: dict[str, str] = {}
        for entry in data.get("ledger") or []:
            c = str(entry.get("code", "")).strip().upper()
            if not c:
                continue
            sh = int(entry.get("shares") or 0)
            side_l = str(entry.get("side") or "BUY").upper()
            ledger_shares[c] = ledger_shares.get(c, 0) + (sh if side_l == "BUY" else -sh)
            if entry.get("name"):
                ledger_names[c] = str(entry["name"])
        for c, net_sh in ledger_shares.items():
            if net_sh > 0 and c not in tracked_map:
                tracked_map[c] = ledger_names.get(c, c)

        for code, nm in tracked_map.items():
            reg = regulatory_alerts.get(code)
            if not reg:
                continue
            level = str(reg.get("level") or "ATTENTION")
            reg_dedup = f"reg:{today_tw}:{code}:{level}"
            if reg_dedup in alerted_set:
                continue
            alerted_set.add(reg_dedup)
            alerted.append(reg_dedup)
            changed = True
            period_line = f"• 處置期間：{reg['period']}\n" if reg.get("period") else ""
            stop_msgs.append(
                f"{reg.get('badge', '⚠️ 證交所／櫃買警示')}｜{code} {reg.get('name') or nm}\n"
                f"{period_line}"
                f"• 原因：{reg.get('reason', '達交易異常標準')}\n"
                f"• 提醒：{reg.get('measures', '請留意分盤交易與流動性風險')}"
            )

    # 3. Cloud AI Day-Trading Simulation (strictly 1,000-share lots per TWSE rules)
    ai_dt = data.get("aiDayTradeSim")
    if ai_dt is None:
        ai_dt = {
            "enabled": True,
            "initialCapital": 100000,
            "cash": 100000,
            "positions": [],
            "closedTrades": [],
            "logs": [],
        }
    if isinstance(ai_dt, dict) and ai_dt.get("enabled", True):
        dt_cash = float(ai_dt.get("cash", 0))
        dt_init_cap = float(ai_dt.get("initialCapital", 100000))
        dt_positions: list[dict[str, Any]] = list(ai_dt.get("positions") or [])
        dt_closed: list[dict[str, Any]] = list(ai_dt.get("closedTrades") or [])
        dt_logs: list[str] = list(ai_dt.get("logs") or [])
        dt_changed = False

        # 3a. Check exits (Stop-Loss / Take-Profit / EOD forced offset) strictly on POST-ENTRY 5m bars!
        remaining_dt: list[dict[str, Any]] = []
        for pos in dt_positions:
            code = str(pos.get("code", "")).strip().upper()
            side = str(pos.get("side", "LONG")).upper()
            q = quotes.get(code)
            px = float(q["close"]) if q else float(pos.get("entry_price", 0))
            stop_px = float(pos.get("current_stop", 0))
            tp_px = float(pos.get("take_profit") or 0)
            entry_ts = int(pos.get("entry_ts") or 0)
            bars_5m = (q.get("bars_5m") or []) if q else []

            hit_stop = False
            hit_tp = False
            exit_px = px

            if entry_ts > 0 and bars_5m:
                post_bars = sorted(
                    (b for b in bars_5m if int(b.get("ts") or 0) > entry_ts),
                    key=lambda b: int(b["ts"]),
                )
                for b in post_bars:
                    b_open = float(b["open"])
                    b_high = float(b["high"])
                    b_low = float(b["low"])
                    bar_stop = (
                        (stop_px > 0 and b_high >= stop_px)
                        if side == "SHORT"
                        else (stop_px > 0 and b_low <= stop_px)
                    )
                    bar_tp = (
                        (tp_px > 0 and b_low <= tp_px)
                        if side == "SHORT"
                        else (tp_px > 0 and b_high >= tp_px)
                    )
                    if bar_stop:
                        hit_stop = True
                        exit_px = max(b_open, stop_px) if side == "SHORT" else min(b_open, stop_px)
                        break
                    if bar_tp:
                        hit_tp = True
                        exit_px = min(b_open, tp_px) if side == "SHORT" else max(b_open, tp_px)
                        break
            elif q:
                # No entry_ts or no 5m bars: ONLY check current live price (NEVER pre-entry full-day high/low!)
                hit_stop = (
                    (stop_px > 0 and px >= stop_px)
                    if side == "SHORT"
                    else (stop_px > 0 and px <= stop_px)
                )
                hit_tp = (
                    (tp_px > 0 and px <= tp_px)
                    if side == "SHORT"
                    else (tp_px > 0 and px >= tp_px)
                )
                if hit_stop:
                    exit_px = px
                elif hit_tp:
                    exit_px = px

            if hit_stop or hit_tp or is_eod_close:
                if not hit_stop and not hit_tp:
                    exit_px = px
                reason = "AI_DT_STOP" if hit_stop else ("AI_DT_TP" if hit_tp else "AI_DT_EOD_OFFSET")
                shares = int(pos.get("shares", DAY_TRADE_LOT_SIZE))
                entry_px = float(pos.get("entry_price", exit_px))
                entry_amt = entry_px * shares
                exit_amt = exit_px * shares
                entry_fee = _cathay_fee(entry_amt)
                exit_fee = _cathay_fee(exit_amt)
                sell_amt = entry_amt if side == "SHORT" else exit_amt
                tax = _sell_tax(sell_amt, is_day_trade=True, is_etf=is_etf_code(code))
                gross = (entry_px - exit_px) * shares if side == "SHORT" else (exit_px - entry_px) * shares
                net_pnl = round(gross - entry_fee - exit_fee - tax)
                net_pct = round(net_pnl / (entry_amt + entry_fee), 4) if (entry_amt + entry_fee) > 0 else 0.0
                dt_cash = round(dt_cash + entry_amt + entry_fee + net_pnl)

                dt_closed.insert(
                    0,
                    {
                        "id": f"cl-{pos.get('id', code)}-{today_tw}",
                        "code": code,
                        "name": pos.get("name", code),
                        "industry": pos.get("industry", "台股"),
                        "entry_date": pos.get("entry_date", today_tw),
                        "exit_date": today_tw,
                        "entry_price": round(entry_px, 2),
                        "exit_price": round(exit_px, 2),
                        "shares": shares,
                        "hold_days": 0,
                        "exit_reason": reason,
                        "net_pnl": net_pnl,
                        "net_pct": net_pct,
                        "followed_stop": True,
                        "trade_mode": "DAY_TRADE",
                        "side": side,
                        "note": pos.get("note", "雲端AI盤中當沖"),
                    },
                )
                sign = "+" if net_pnl > 0 else ""
                side_lbl = "放空回補" if side == "SHORT" else "多單平倉"
                log_line = (
                    f"{today_tw} [雲端AI當沖{side_lbl} {reason}] {code} {pos.get('name', code)} "
                    f"{shares // DAY_TRADE_LOT_SIZE}張({shares}股) @ {exit_px:.2f} ({sign}NT${net_pnl:,})"
                )
                dt_logs.insert(0, log_line)
                dt_changed = True
            else:
                remaining_dt.append(pos)
        dt_positions = remaining_dt

        # 3b. Open new Cloud AI Day-Trade positions during intraday (max 2 concurrent, max 3/day,
        #     same-day stop cooldown, 2% daily loss cap, strictly 1,000-share lots, no shorting ETFs)
        skipped_expensive = 0
        opened_now = 0
        today_closed = [t for t in dt_closed if str(t.get("exit_date", "")) == today_tw]
        stopped_today = {
            str(t.get("code", "")).strip().upper()
            for t in today_closed
            if t.get("exit_reason") == "AI_DT_STOP"
        }
        today_realized_pnl = sum(float(t.get("net_pnl", 0)) for t in today_closed)
        hit_daily_loss_cap = dt_init_cap > 0 and today_realized_pnl <= -(dt_init_cap * 0.02)
        hit_max_trades = (len(today_closed) + len(dt_positions)) >= 3

        if not is_eod_close and not hit_daily_loss_cap and not hit_max_trades and len(dt_positions) < 2:
            held_dt_codes = {str(p.get("code", "")).strip().upper() for p in dt_positions}
            disp_codes = {
                c_k
                for c_k, r_v in (regulatory_alerts or {}).items()
                if r_v.get("level") == "DISPOSITION"
            }
            # Score intraday momentum candidates (LONG: +1.2%~+7.5% & close>open; SHORT: -1.2%~-7.5% & close<open, no ETFs)
            scored: list[tuple[float, str, str, dict[str, Any]]] = []
            for code, q in quotes.items():
                if code in held_dt_codes or code in disp_codes or code in stopped_today:
                    continue
                op = float(q.get("open", 0))
                cl = float(q.get("close", 0))
                prev_c = float(q.get("prev_close") or op or 0)
                if op <= 0 or cl <= 0 or prev_c <= 0:
                    continue
                day_ret = (cl - prev_c) / prev_c
                if 0.012 <= day_ret < 0.075 and cl > op:
                    scored.append((abs(day_ret), "LONG", code, q))
                elif -0.075 < day_ret <= -0.012 and cl < op and not is_etf_code(code):
                    scored.append((abs(day_ret), "SHORT", code, q))
            scored.sort(key=lambda x: x[0], reverse=True)

            for abs_ret, cand_side, code, q in scored:
                if len(dt_positions) >= 2 or (len(today_closed) + len(dt_positions)) >= 3:
                    break
                cl = float(q["close"])
                is_etf = is_etf_code(code)
                one_lot_cost = cl * DAY_TRADE_LOT_SIZE + _cathay_fee(cl * DAY_TRADE_LOT_SIZE)
                if dt_cash < one_lot_cost:
                    skipped_expensive += 1
                    continue
                # Risk-capped lot count (strictly multiples of 1,000 shares per TWSE rules)
                if cand_side == "SHORT":
                    stop_px = _ceil_tw_tick(cl * 1.02, is_etf=is_etf)
                    tp_px = floor_tw_tick(max(0.01, cl * 0.965), is_etf=is_etf)
                    if stop_px <= cl:
                        continue
                else:
                    stop_px = floor_tw_tick(max(0.01, cl * 0.98), is_etf=is_etf)
                    tp_px = floor_tw_tick(cl * 1.035, is_etf=is_etf)
                    if stop_px >= cl:
                        continue
                max_lots_cash = int(dt_cash // one_lot_cost)
                risk_budget = max(1500.0, dt_init_cap * 0.015)
                risk_per_lot = max(1.0, abs(cl - stop_px) * DAY_TRADE_LOT_SIZE)
                lots = max(1, min(max_lots_cash, int(risk_budget // risk_per_lot) or 1))
                qty = lots * DAY_TRADE_LOT_SIZE
                cost = round(cl * qty + _cathay_fee(cl * qty))
                if cost > dt_cash:
                    skipped_expensive += 1
                    continue
                dt_cash = round(dt_cash - cost)
                name = str(q.get("name") or code)
                signed_ret = -abs_ret if cand_side == "SHORT" else abs_ret
                side_tag = "放空" if cand_side == "SHORT" else "做多"
                entry_ts_val = int(q.get("last_ts") or (int(datetime.now(TW_TZ).timestamp()) + 8 * 3600))
                dt_positions.insert(
                    0,
                    {
                        "id": f"aidt-cloud-{today_tw}-{code}",
                        "code": code,
                        "name": name,
                        "industry": "盤中動能",
                        "entry_date": today_tw,
                        "entry_ts": entry_ts_val,
                        "entry_price": round(cl, 2),
                        "shares": qty,
                        "initial_shares": qty,
                        "initial_stop": stop_px,
                        "current_stop": stop_px,
                        "take_profit": tp_px,
                        "highest_price": round(cl, 2),
                        "lowest_price": round(cl, 2),
                        "partial_exit_done": False,
                        "breakeven_done": False,
                        "session": "INTRADAY",
                        "trade_mode": "DAY_TRADE",
                        "side": cand_side,
                        "note": f"雲端AI盤中當沖{side_tag} ({signed_ret * 100:+.1f}%)",
                    },
                )
                dt_logs.insert(
                    0,
                    f"{today_tw} [雲端AI當沖{side_tag}] {code} {name} {lots}張({qty}股) @ {cl:.2f} "
                    f"(含費 NT${cost:,} · 停損 {stop_px:.2f} · 目標 {tp_px:.2f})",
                )
                dt_changed = True
                opened_now += 1

            # Always record scan transparency if intraday scan ran with 0 new opens so user sees cloud AI is alive!
            if quotes and opened_now == 0 and not dt_changed:
                scan_tag = f"{today_tw} [雲端AI當沖掃描]"
                if not any(lg.startswith(scan_tag) for lg in dt_logs[:3]):
                    reason_txt = (
                        f"有 {skipped_expensive} 檔訊號但 1 張 (1,000股) 成本超過可用現金 NT${round(dt_cash):,}（零股不得當沖，可追加本金）"
                        if skipped_expensive > 0
                        else f"掃描 {len(quotes)} 檔暫無符合 ±1.2%~8.5% 順勢條件，空手觀望"
                    )
                    dt_logs.insert(0, f"{scan_tag} {reason_txt}")
                    dt_changed = True

        if dt_changed:
            changed = True
            ai_dt["cash"] = round(dt_cash)
            ai_dt["positions"] = dt_positions
            ai_dt["closedTrades"] = dt_closed[:60]
            ai_dt["logs"] = dt_logs[:30]
            ai_dt["lastScanAt"] = f"{today_tw} 雲端自動掃描"
            data["aiDayTradeSim"] = ai_dt

    if changed:
        app_sim["cash"] = round(cash)
        app_sim["stockPositions"] = positions
        app_sim["pendingOrders"] = next_pending
        app_sim["logs"] = logs[:40]
        data["appSim"] = app_sim
        data["cloudStopAlerted"] = alerted[-100:]

    return data, changed, fill_msgs, stop_msgs


def run_cloud_gist_monitor() -> None:
    now_tw = datetime.now(TW_TZ)
    if not is_tw_trading_day(now_tw):
        print(f"[GIST_MONITOR] Skipping non-trading day {now_tw.strftime('%Y-%m-%d')}")
        return

    gist_token = os.getenv("GIST_SYNC_TOKEN", "").strip()
    if not gist_token:
        print("[GIST_MONITOR] GIST_SYNC_TOKEN not set; skipping user Gist check.")
        return

    tg_token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.getenv("TELEGRAM_CHAT_ID", "").strip()

    gist_id, data = _find_and_load_gist(gist_token)
    if not gist_id or not data:
        print("[GIST_MONITOR] No sync Gist found yet.")
        return

    app_sim = data.get("appSim") or {}
    ai_dt = data.get("aiDayTradeSim") or {}
    codes: set[str] = set()
    code_names: dict[str, str] = {}
    for od in app_sim.get("pendingOrders") or []:
        if od.get("status") == "PENDING" and od.get("code"):
            c = str(od["code"]).strip().upper()
            codes.add(c)
            if od.get("name"):
                code_names[c] = str(od["name"])
    for pos in app_sim.get("stockPositions") or []:
        if pos.get("code"):
            c = str(pos["code"]).strip().upper()
            codes.add(c)
            if pos.get("name"):
                code_names[c] = str(pos["name"])
    for pos in ai_dt.get("positions") or []:
        if pos.get("code"):
            c = str(pos["code"]).strip().upper()
            codes.add(c)
            if pos.get("name"):
                code_names[c] = str(pos["name"])
    for w in data.get("watchlist") or []:
        if w.get("code"):
            c = str(w["code"]).strip().upper()
            codes.add(c)
            if w.get("name"):
                code_names[c] = str(w["name"])

    # Also include today's snapshot candidates & surge_radar for Cloud AI Day-Trading,
    # and keep snapshot charts as Layer-3 OHLC fallback in case Yahoo rate-limits GitHub Actions!
    snap_path = os.path.join(os.path.dirname(__file__), "..", "..", "frontend", "public", "snapshot.json")
    snap_charts: dict[str, list[dict[str, Any]]] = {}
    if os.path.exists(snap_path):
        try:
            with open(snap_path, "r", encoding="utf-8") as fh:
                snap_json = json.load(fh)
            snap_charts = snap_json.get("charts") or {}
            dash = snap_json.get("dashboard") or {}
            for item in (
                (dash.get("candidates") or [])
                + (dash.get("surge_radar") or [])
                + (dash.get("resilient_candidates") or [])
                + (dash.get("near_misses") or [])
            ):
                c = str(item.get("code") or "").strip().upper()
                if c:
                    codes.add(c)
                    if item.get("name"):
                        code_names[c] = str(item["name"])
            # Also add affordable liquid stocks from snapshot charts so 1-lot AI day-trading always has candidates!
            dt_cash_budget = float((ai_dt or {}).get("cash") or 100000)
            stock_dir = snap_json.get("stock_directory") or {}
            added_affordable = 0
            for c_k, c_bars in snap_charts.items():
                if added_affordable >= 12 or not c_bars or c_k in codes or c_k.startswith("00"):
                    continue
                last_c = float(c_bars[-1].get("close") or 0)
                if 8.0 <= last_c <= max(40.0, dt_cash_budget / DAY_TRADE_LOT_SIZE):
                    codes.add(c_k)
                    if c_k in stock_dir and isinstance(stock_dir[c_k], list) and stock_dir[c_k]:
                        code_names[c_k] = str(stock_dir[c_k][0])
                    added_affordable += 1
        except Exception:
            pass

    if not codes:
        print("[GIST_MONITOR] No pending orders, positions, or AI day-trade candidates to monitor.")
        return

    quotes: dict[str, dict[str, Any]] = {}

    # Layer 1: User's Cloudflare Worker live proxy (stored in Gist `intradayProxyUrl`) — zero Yahoo IP blocks!
    proxy_url = str(data.get("intradayProxyUrl") or "").strip().rstrip("/")
    if proxy_url:
        try:
            sorted_codes = sorted(codes)
            for i in range(0, len(sorted_codes), 15):
                batch = sorted_codes[i : i + 15]
                r = httpx.get(
                    f"{proxy_url}?codes={','.join(batch)}",
                    headers={"User-Agent": "Mozilla/5.0"},
                    timeout=12.0,
                )
                if r.status_code == 200:
                    items = (r.json().get("items") or {})
                    for c_key, it in items.items():
                        c_clean = str(c_key).strip().upper()
                        if it and float(it.get("close") or 0) > 0:
                            quotes[c_clean] = {
                                "code": c_clean,
                                "date": str(it.get("date") or now_tw.strftime("%Y-%m-%d")),
                                "open": round(float(it.get("open") or it["close"]), 2),
                                "high": round(float(it.get("high") or it["close"]), 2),
                                "low": round(float(it.get("low") or it["close"]), 2),
                                "close": round(float(it["close"]), 2),
                                "prev_close": round(float(it.get("prev_close") or it.get("open") or it["close"]), 2),
                            }
                            if c_clean in code_names:
                                quotes[c_clean]["name"] = code_names[c_clean]
        except Exception as exc:
            print(f"[GIST_MONITOR] Worker proxy fallback error: {exc}")

    # Layer 2: Direct Yahoo Finance intraday 5m OHLC for any remaining codes
    for c in sorted(codes):
        if c in quotes:
            continue
        q = fetch_yahoo_intraday_ohlc(c)
        if q:
            if c in code_names:
                q["name"] = code_names[c]
            quotes[c] = q

    # Layer 3: Fallback to freshly-generated snapshot.json FinMind daily/intraday OHLC bar
    for c in sorted(codes):
        if c in quotes:
            continue
        bars = snap_charts.get(c) or []
        if bars:
            last_b = bars[-1]
            prev_b = bars[-2] if len(bars) >= 2 else last_b
            if float(last_b.get("close") or 0) > 0:
                quotes[c] = {
                    "code": c,
                    "date": str(last_b.get("time") or now_tw.strftime("%Y-%m-%d")),
                    "open": round(float(last_b.get("open") or last_b["close"]), 2),
                    "high": round(float(last_b.get("high") or last_b["close"]), 2),
                    "low": round(float(last_b.get("low") or last_b["close"]), 2),
                    "close": round(float(last_b["close"]), 2),
                    "prev_close": round(float(prev_b.get("close") or last_b["close"]), 2),
                }
                if c in code_names:
                    quotes[c]["name"] = code_names[c]

    pending_cnt = sum(1 for o in (app_sim.get("pendingOrders") or []) if o.get("status") == "PENDING")
    print(
        f"[GIST_MONITOR] Loaded gist {gist_id}: pending={pending_cnt}, "
        f"monitored_codes={len(codes)}, fetched_quotes={len(quotes)}, proxy={'yes' if proxy_url else 'no'}"
    )

    today_tw = now_tw.strftime("%Y-%m-%d")
    run_stage = os.getenv("RUN_STAGE", "").strip().lower()
    is_eod_close = (
        run_stage == "final"
        or now_tw.hour > 13
        or (now_tw.hour == 13 and now_tw.minute >= 20)
    )
    reg_alerts = fetch_official_tw_regulatory_alerts(today_tw)
    updated, changed, fill_msgs, stop_msgs = reconcile_and_alert_gist_data(
        data, quotes, today_tw, is_eod_close=is_eod_close, regulatory_alerts=reg_alerts
    )

    if changed:
        _save_gist(gist_token, gist_id, updated)
        print(f"[GIST_MONITOR] Updated Gist {gist_id}: fills={len(fill_msgs)} stops={len(stop_msgs)}")

    if tg_token and tg_chat:
        if fill_msgs:
            send_telegram_message(
                tg_token,
                tg_chat,
                "✅ 雲端模擬預約單自動成交通知\n" + "\n".join(f"• {m}" for m in fill_msgs),
            )
        for sm in stop_msgs:
            send_telegram_message(tg_token, tg_chat, sm)


if __name__ == "__main__":
    run_cloud_gist_monitor()
