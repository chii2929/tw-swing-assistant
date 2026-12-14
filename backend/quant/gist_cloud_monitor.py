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


def _cathay_fee(amount: float) -> int:
    if amount <= 0:
        return 0
    return max(1, int(amount * 0.001425 * 0.28 + 0.5))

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
            opens = [x for x in (quote.get("open") or []) if x is not None and x > 0]
            highs = [x for x in (quote.get("high") or []) if x is not None and x > 0]
            lows = [x for x in (quote.get("low") or []) if x is not None and x > 0]
            closes = [x for x in (quote.get("close") or []) if x is not None and x > 0]
            if not closes:
                reg_px = meta.get("regularMarketPrice")
                if reg_px and reg_px > 0:
                    closes = [float(reg_px)]
                else:
                    continue
            bar_dt = (
                datetime.fromtimestamp(ts_list[-1], tz=TW_TZ).strftime("%Y-%m-%d")
                if ts_list
                else datetime.now(TW_TZ).strftime("%Y-%m-%d")
            )
            return {
                "code": clean,
                "date": bar_dt,
                "open": round(float(opens[0] if opens else closes[0]), 2),
                "high": round(float(max(highs) if highs else max(closes)), 2),
                "low": round(float(min(lows) if lows else min(closes)), 2),
                "close": round(float(closes[-1]), 2),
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
) -> tuple[dict[str, Any], bool, list[str], list[str]]:
    """Pure reconciliation & stop-loss detection on Gist JSON (easy to unit test!).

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
            "trade_mode": od.get("tradeMode", "SWING"),
            "side": side,
            "note": od.get("note", ""),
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
    codes: set[str] = set()
    for od in app_sim.get("pendingOrders") or []:
        if od.get("status") == "PENDING" and od.get("code"):
            codes.add(str(od["code"]).strip().upper())
    for pos in app_sim.get("stockPositions") or []:
        if pos.get("code"):
            codes.add(str(pos["code"]).strip().upper())

    if not codes:
        print("[GIST_MONITOR] No pending orders or active simulated positions to monitor.")
        return

    quotes: dict[str, dict[str, Any]] = {}
    for c in sorted(codes):
        q = fetch_yahoo_intraday_ohlc(c)
        if q:
            quotes[c] = q

    today_tw = now_tw.strftime("%Y-%m-%d")
    updated, changed, fill_msgs, stop_msgs = reconcile_and_alert_gist_data(data, quotes, today_tw)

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
