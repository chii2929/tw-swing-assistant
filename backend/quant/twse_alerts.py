"""Official TWSE & TPEX Disposition (處置股), Pending Disposition (即將處置),
and Attention (注意股) live regulatory alert fetcher.

Uses official free Taiwan Stock Exchange (TWSE) & Taipei Exchange (TPEX) OpenAPI endpoints:
  - TWSE Disposition: https://openapi.twse.com.tw/v1/announcement/punish
  - TWSE Attention:   https://openapi.twse.com.tw/v1/announcement/notice
  - TPEX Disposition: https://www.tpex.org.tw/openapi/v1/tpex_disposal_information
  - TPEX Attention:   https://www.tpex.org.tw/openapi/v1/tpex_trading_warning_information
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

TW_TZ = timezone(timedelta(hours=8))

TWSE_PUNISH_URL = "https://openapi.twse.com.tw/v1/announcement/punish"
TWSE_NOTICE_URL = "https://openapi.twse.com.tw/v1/announcement/notice"
TPEX_DISPOSAL_URL = "https://www.tpex.org.tw/openapi/v1/tpex_disposal_information"
TPEX_WARNING_URL = "https://www.tpex.org.tw/openapi/v1/tpex_trading_warning_information"


def parse_roc_date(raw: str) -> str:
    """Convert ROC date like '1151214' or '115/12/14' into ISO '2026-12-14'. Returns '' if invalid."""
    s = (raw or "").strip()
    if not s:
        return ""
    m = re.match(r"^(\d{2,3})[/-]?(\d{2})[/-]?(\d{2})$", s)
    if not m:
        return ""
    yr = int(m.group(1)) + 1911
    mo = int(m.group(2))
    dy = int(m.group(3))
    if not (1 <= mo <= 12 and 1 <= dy <= 31):
        return ""
    return f"{yr:04d}-{mo:02d}-{dy:02d}"


def parse_roc_period(raw: str) -> tuple[str, str]:
    """Parse ROC period like '115/12/10～115/12/16' or '1151215~1151221' -> (start_iso, end_iso)."""
    s = (raw or "").strip()
    if not s:
        return "", ""
    parts = re.split(r"[~～\-－至]+", s)
    if len(parts) < 2:
        d = parse_roc_date(parts[0])
        return d, d
    return parse_roc_date(parts[0]), parse_roc_date(parts[1])


def _extract_interval_hint(detail: str) -> str:
    if not detail:
        return "分盤人工撮合交易"
    if "二十分鐘" in detail or "20分鐘" in detail:
        return "每 20 分鐘分盤撮合（第二次處置・全額交割）"
    if "五分鐘" in detail or "5分鐘" in detail:
        return "每 5 分鐘分盤撮合（第一次處置・預收款券）"
    if "二分鐘" in detail or "2分鐘" in detail:
        return "每 2 分鐘分盤撮合（預收款券）"
    return "分盤人工撮合交易（預收款券）"


def parse_twse_tpex_alerts(
    twse_punish: list[dict[str, Any]],
    twse_notice: list[dict[str, Any]],
    tpex_disposal: list[dict[str, Any]],
    tpex_warning: list[dict[str, Any]],
    today_tw: str,
) -> dict[str, dict[str, Any]]:
    """Normalize official TWSE/TPEX OpenAPI payloads into a unified code -> alert map.

    Priority: DISPOSITION > PENDING_DISPOSITION > ATTENTION.
    """
    alerts: dict[str, dict[str, Any]] = {}

    def _put(code: str, item: dict[str, Any]) -> None:
        rank = {"ATTENTION": 1, "PENDING_DISPOSITION": 2, "DISPOSITION": 3}
        prev = alerts.get(code)
        if prev is None or rank.get(item["level"], 0) > rank.get(prev["level"], 0):
            alerts[code] = item

    # 1. TWSE 上市處置股
    for row in twse_punish or []:
        code = str(row.get("Code") or "").strip().upper()
        if not code:
            continue
        start_dt, end_dt = parse_roc_period(str(row.get("DispositionPeriod") or ""))
        if end_dt and end_dt < today_tw:
            continue
        is_pending = bool(start_dt and start_dt > today_tw)
        level = "PENDING_DISPOSITION" if is_pending else "DISPOSITION"
        measures = str(row.get("DispositionMeasures") or "").strip() or _extract_interval_hint(
            str(row.get("Detail") or "")
        )
        period_txt = f"{start_dt} ~ {end_dt}" if start_dt and end_dt else str(row.get("DispositionPeriod") or "")
        _put(
            code,
            {
                "code": code,
                "name": str(row.get("Name") or code).strip(),
                "market": "TWSE",
                "level": level,
                "badge": (
                    f"⛔ 即將處置（{start_dt[5:]} 起分盤交易）"
                    if is_pending
                    else "🚨 處置股（分盤交易・禁止當沖）"
                ),
                "period": period_txt,
                "reason": str(row.get("ReasonsOfDisposition") or "達證交所處置標準").strip(),
                "measures": measures,
                "attention_count": int(str(row.get("NumberOfAnnouncement") or "0") or 0),
                "announced_date": parse_roc_date(str(row.get("Date") or "")) or today_tw,
            },
        )

    # 2. TPEX 上櫃處置股
    for row in tpex_disposal or []:
        code = str(row.get("SecuritiesCompanyCode") or "").strip().upper()
        if not code:
            continue
        start_dt, end_dt = parse_roc_period(str(row.get("DispositionPeriod") or ""))
        if end_dt and end_dt < today_tw:
            continue
        is_pending = bool(start_dt and start_dt > today_tw)
        level = "PENDING_DISPOSITION" if is_pending else "DISPOSITION"
        detail = str(row.get("DisposalCondition") or "")
        measures = _extract_interval_hint(detail)
        period_txt = f"{start_dt} ~ {end_dt}" if start_dt and end_dt else str(row.get("DispositionPeriod") or "")
        _put(
            code,
            {
                "code": code,
                "name": str(row.get("CompanyName") or code).strip(),
                "market": "TPEX",
                "level": level,
                "badge": (
                    f"⛔ 即將處置（{start_dt[5:]} 起分盤交易）"
                    if is_pending
                    else "🚨 處置股（分盤交易・禁止當沖）"
                ),
                "period": period_txt,
                "reason": str(row.get("DispositionReasons") or "達櫃買中心處置標準").strip(),
                "measures": measures,
                "attention_count": 3,
                "announced_date": parse_roc_date(str(row.get("Date") or "")) or today_tw,
            },
        )

    # 3. TWSE 上市注意股
    for row in twse_notice or []:
        code = str(row.get("Code") or "").strip().upper()
        if not code:
            continue
        cnt_raw = re.sub(r"\D", "", str(row.get("NumberOfAnnouncement") or "1"))
        cnt = int(cnt_raw) if cnt_raw else 1
        info = str(row.get("TradingInfoForAttention") or "達證交所注意交易資訊標準").strip()
        near_disp = cnt >= 2 or "連續" in info
        level = "PENDING_DISPOSITION" if near_disp else "ATTENTION"
        _put(
            code,
            {
                "code": code,
                "name": str(row.get("Name") or code).strip(),
                "market": "TWSE",
                "level": level,
                "badge": (
                    f"⛔ 注意股（已累{cnt}次・再達標即處置！）"
                    if near_disp
                    else "⚠️ 注意股（證交所交易異常警示）"
                ),
                "period": "",
                "reason": info[:140],
                "measures": "連續 3 日或 5 日內達 3 次注意將進入處置分盤交易，請防流動性收縮",
                "attention_count": cnt,
                "announced_date": parse_roc_date(str(row.get("Date") or "")) or today_tw,
            },
        )

    # 4. TPEX 上櫃注意股
    for row in tpex_warning or []:
        code = str(row.get("SecuritiesCompanyCode") or "").strip().upper()
        if not code:
            continue
        info = str(row.get("TradingInformation") or "達櫃買中心注意交易資訊標準").strip()
        near_disp = "連續" in info or "第二次" in info or "第2次" in info
        level = "PENDING_DISPOSITION" if near_disp else "ATTENTION"
        _put(
            code,
            {
                "code": code,
                "name": str(row.get("CompanyName") or code).strip(),
                "market": "TPEX",
                "level": level,
                "badge": (
                    "⛔ 注意股（連續達標・小心即將處置！）"
                    if near_disp
                    else "⚠️ 注意股（櫃買中心交易異常警示）"
                ),
                "period": "",
                "reason": info[:140],
                "measures": "連續 3 日達注意標準將進入處置分盤交易，請防波動與流動性風險",
                "attention_count": 2 if near_disp else 1,
                "announced_date": parse_roc_date(str(row.get("Date") or "")) or today_tw,
            },
        )

    return alerts


def fetch_official_tw_regulatory_alerts(
    today_tw: str | None = None,
    timeout: float = 7.0,
) -> dict[str, dict[str, Any]]:
    """Fetch live official TWSE & TPEX disposition + attention lists (no API key needed)."""
    today = today_tw or datetime.now(TW_TZ).strftime("%Y-%m-%d")

    def _get_json(client: httpx.Client, url: str) -> list[dict[str, Any]]:
        try:
            r = client.get(url)
            if r.status_code != 200:
                return []
            data = r.json()
            return data if isinstance(data, list) else []
        except Exception:
            return []

    headers = {"User-Agent": "Mozilla/5.0", "Accept": "application/json"}
    with httpx.Client(timeout=timeout, headers=headers, follow_redirects=True) as client:
        twse_punish = _get_json(client, TWSE_PUNISH_URL)
        twse_notice = _get_json(client, TWSE_NOTICE_URL)
        tpex_disposal = _get_json(client, TPEX_DISPOSAL_URL)
        tpex_warning = _get_json(client, TPEX_WARNING_URL)

    return parse_twse_tpex_alerts(
        twse_punish=twse_punish,
        twse_notice=twse_notice,
        tpex_disposal=tpex_disposal,
        tpex_warning=tpex_warning,
        today_tw=today,
    )
