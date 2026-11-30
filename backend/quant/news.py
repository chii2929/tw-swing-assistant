"""Stock news search (Google News RSS parser + deterministic mock, rule 2)."""
from __future__ import annotations

import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

from .config import Config


@dataclass(frozen=True)
class NewsItem:
    title: str
    published_at: str
    source: str = ""
    link: str = ""


def parse_google_news_rss(
    xml_text: str,
    as_of: str,
    lookback_days: int = 7,
    max_items: int = 8,
) -> list[NewsItem]:
    """Parse RSS XML and filter strictly within [as_of - lookback_days, as_of] (no lookahead)."""
    end_dt = datetime.fromisoformat(as_of).replace(
        hour=23, minute=59, second=59, tzinfo=timezone.utc
    )
    start_dt = end_dt - timedelta(days=lookback_days)

    root = ET.fromstring(xml_text)
    out: list[NewsItem] = []
    for item in root.findall("./channel/item"):
        title = (item.findtext("title") or "").strip()
        pub_raw = (item.findtext("pubDate") or "").strip()
        link = (item.findtext("link") or "").strip()
        source = (item.findtext("source") or "").strip()
        if not title or not pub_raw:
            continue
        try:
            dt = parsedate_to_datetime(pub_raw)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            dt_utc = dt.astimezone(timezone.utc)
        except Exception:
            continue
        if not (start_dt <= dt_utc <= end_dt):
            continue
        out.append(NewsItem(title=title, published_at=dt_utc.date().isoformat(),
                            source=source, link=link))
        if len(out) >= max_items:
            break
    return out


def fetch_google_news(query: str, as_of: str, cfg: Config, timeout: float = 5.0) -> list[NewsItem]:
    """Fetch Google News RSS for Taiwan market; returns [] on network/parse failure."""
    q = urllib.parse.quote(query)
    url = f"https://news.google.com/rss/search?q={q}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            xml_text = resp.read().decode("utf-8", errors="replace")
        return parse_google_news_rss(
            xml_text, as_of=as_of,
            lookback_days=cfg.ai.news_lookback_days,
            max_items=cfg.ai.max_news_items,
        )
    except Exception:
        return []


def make_mock_news(code: str, name: str, as_of: str, scenario: str = "clean") -> list[NewsItem]:
    """Deterministic news fixtures for offline M1-M3 pipeline and testing."""
    templates = {
        "clean": [
            NewsItem(f"{name}({code}) 本業出貨暢旺 單月營收年增雙位數創同期高", as_of, "經濟日報"),
            NewsItem(f"法人連買 {name} 產能利用率維持高檔", as_of, "工商時報"),
        ],
        "one_off_gain": [
            NewsItem(f"{name}({code}) 處分廠房土地認列一次性業外收益 推升單月營收暴衝", as_of, "工商時報"),
        ],
        "bearish_call": [
            NewsItem(f"{name}({code}) 法說會釋保守展望 客戶庫存調整下修本季毛利率", as_of, "經濟日報"),
        ],
        "disposition": [
            NewsItem(f"證交所公告 {name}({code}) 列入處置股 改採人工撮合分盤交易", as_of, "中央社"),
        ],
    }
    return list(templates.get(scenario, templates["clean"]))
