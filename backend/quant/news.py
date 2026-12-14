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
            NewsItem(f"{name}({code}) 本業出貨暢旺 單月營收年增雙位數創同期高", as_of, "Yahoo股市"),
            NewsItem(f"法人連買 {name} 產能利用率維持高檔", as_of, "富聯網 Money-Link"),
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


def fetch_yahoo_tw_rss(
    code: str,
    as_of: str,
    lookback_days: int = 7,
    max_items: int = 5,
    timeout: float = 4.5,
) -> list[NewsItem]:
    """Fetch Yahoo奇摩股市新聞 RSS for a TWSE (.TW) or TPEX (.TWO) stock."""
    clean = code.strip().upper()
    for suffix in (".TW", ".TWO"):
        url = f"https://tw.stock.yahoo.com/rss?s={urllib.parse.quote(clean + suffix)}"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                xml_text = resp.read().decode("utf-8", errors="replace")
            parsed = parse_google_news_rss(
                xml_text, as_of=as_of, lookback_days=lookback_days, max_items=max_items
            )
            if parsed:
                return [
                    NewsItem(
                        title=it.title,
                        published_at=it.published_at,
                        source=it.source or "Yahoo股市",
                        link=it.link,
                    )
                    for it in parsed
                ]
        except Exception:
            continue
    return []


def fetch_multi_source_stock_news(
    code: str,
    name: str,
    as_of: str,
    cfg: Config,
    timeout: float = 4.5,
) -> list[NewsItem]:
    """Aggregate recent Taiwan stock news from Yahoo奇摩股市, 富聯網 Money-Link, & Google News TW.

    Strictly respects [as_of - lookback_days, as_of] with zero lookahead.
    """
    clean_code = code.strip().upper()
    clean_name = (name or "").strip()
    lookback = max(7, cfg.ai.news_lookback_days)
    max_items = max(5, cfg.ai.max_news_items)

    collected: list[NewsItem] = []

    # 1. Direct Yahoo奇摩股市 RSS
    collected.extend(
        fetch_yahoo_tw_rss(clean_code, as_of=as_of, lookback_days=lookback, max_items=4, timeout=timeout)
    )

    # 2. Google News TW specifically prioritizing Yahoo股市 & 富聯網 (money-link.com.tw)
    base_kw = f"{clean_code} {clean_name}".strip() if clean_name and clean_name != clean_code else clean_code
    ml_query = f'{base_kw} (site:money-link.com.tw OR site:tw.stock.yahoo.com)'
    ml_items = fetch_google_news(ml_query, as_of=as_of, cfg=cfg, timeout=timeout)
    for it in ml_items:
        src = it.source
        if "money-link" in (it.link or "").lower() or "富聯網" in src:
            src = "富聯網 Money-Link"
        elif "yahoo" in (it.link or "").lower() or "yahoo" in src.lower():
            src = "Yahoo股市"
        collected.append(NewsItem(it.title, it.published_at, src, it.link))

    # 3. Broad Taiwan financial news fallback if < 3 items found
    if len(collected) < 3:
        broad_items = fetch_google_news(f"{base_kw} 台股", as_of=as_of, cfg=cfg, timeout=timeout)
        collected.extend(broad_items)

    # Deduplicate by normalized title prefix & sort newest first
    seen: set[str] = set()
    unique: list[NewsItem] = []
    for it in sorted(collected, key=lambda x: x.published_at, reverse=True):
        norm = "".join(ch for ch in it.title.lower() if ch.isalnum())[:28]
        if not norm or norm in seen:
            continue
        seen.add(norm)
        unique.append(it)
        if len(unique) >= max_items:
            break
    return unique


_BULL_RULES: list[tuple[str, tuple[str, ...]]] = [
    ("營收成長創高", ("營收創", "營收年增", "營收月增", "營收雙增", "營收攀", "營收衝", "創同期高", "創歷史高")),
    ("獲利與毛利優於預期", ("獲利創", "獲利增", "eps", "毛利率攀", "三率三升", "轉虧為盈", "財報亮眼", "大賺")),
    ("接單／漲價／擴產動能", ("大單", "接單", "訂單滿", "漲價", "缺貨", "擴產", "出貨暢旺", "產能滿載", "拉貨", "ai伺服器", "先進封裝")),
    ("法人買盤與股利題材", ("法人連買", "外資連買", "投信連買", "外資喊買", "調升目標價", "庫藏股", "高殖利率", "配息")),
]

_BEAR_RULES: list[tuple[str, tuple[str, ...]]] = [
    ("處置／注意股交易受限", ("處置股", "分盤交易", "人工撮合", "列注意股", "警示股")),
    ("法說保守或下修展望", ("法說會釋保守", "下修", "砍單", "掉單", "庫存調整", "展望保守", "需求疲軟", "不如預期")),
    ("營收或獲利衰退", ("營收年減", "營收衰退", "獲利減", "轉虧", "虧損", "毛利率降", "匯損")),
    ("一次性業外／稀釋風險", ("一次性", "處分廠房", "處分土地", "業外收益", "現增", "增資稀釋", "大股東申讓", "訴訟", "掏空")),
]


def _classify_headline(title: str) -> tuple[str, list[str], list[str]]:
    low = title.lower()
    bull_hits = [label for label, kws in _BULL_RULES if any(k in low for k in kws)]
    bear_hits = [label for label, kws in _BEAR_RULES if any(k in low for k in kws)]
    if bear_hits and not bull_hits:
        return "BEARISH", bull_hits, bear_hits
    if bull_hits and not bear_hits:
        return "BULLISH", bull_hits, bear_hits
    if bull_hits and bear_hits:
        return "MIXED", bull_hits, bear_hits
    return "NEUTRAL", bull_hits, bear_hits


def _summarize_with_gemini_plain(
    code: str,
    name: str,
    items: list[NewsItem],
    api_key: str,
    model: str = "gemini-2.5-flash",
) -> str | None:
    """Optional concise plain-language summary via Gemini (fails closed to deterministic engine)."""
    if not api_key or not items:
        return None
    try:
        from google import genai
        from google.genai import types

        lines = "\n".join(f"- [{it.published_at}] ({it.source or '財經'}) {it.title}" for it in items[:5])
        prompt = (
            f"你是台股白話新聞解讀助手。請根據以下 {name}({code}) 近 7 日真實新聞標題：\n{lines}\n\n"
            "請用「2句繁體中文白話（80字以內）」直接告訴一般投資人：\n"
            "1. 發生了什麼事？\n"
            "2. 這對股價可能往哪個方向影響（偏多/偏空/震盪），以及操作上要注意什麼？\n"
            "禁止編造新聞沒提到的數字，禁止使用艱深術語。"
        )
        client = genai.Client(
            api_key=api_key,
            http_options=types.HttpOptions(
                timeout=12_000,
                retry_options=types.HttpRetryOptions(attempts=1),
            ),
        )
        resp = client.models.generate_content(
            model=model,
            contents=prompt,
            config=types.GenerateContentConfig(temperature=0.2, max_output_tokens=160),
        )
        txt = (resp.text or "").strip().replace("\n", " ")
        return txt[:180] if len(txt) >= 12 else None
    except Exception:
        return None


def summarize_stock_news(
    code: str,
    name: str,
    items: list[NewsItem],
    gemini_api_key: str = "",
    model: str = "gemini-2.5-flash",
) -> dict:
    """Build a plain-language news digest with stock-price direction guidance."""
    clean_code = code.strip().upper()
    display_name = name or clean_code
    yahoo_url = f"https://tw.stock.yahoo.com/quote/{clean_code}.TW/news"
    moneylink_url = f"https://ww2.money-link.com.tw/RealtimeNews/NewsList.aspx?keyword={urllib.parse.quote(clean_code)}"

    if not items:
        return {
            "code": clean_code,
            "name": display_name,
            "direction": "NEUTRAL",
            "direction_label": "📰 近期無重大新聞（回歸量價）",
            "plain_summary": f"{display_name}({clean_code}) 近 7 日在 Yahoo股市與富聯網暫無重大突發新聞，股價主要受大盤與技術面量價牽動，依原訂停損與限價紀律操作即可。",
            "sources": [],
            "yahoo_url": yahoo_url,
            "moneylink_url": moneylink_url,
            "items": [],
        }

    bull_tags: list[str] = []
    bear_tags: list[str] = []
    out_items: list[dict] = []
    sources: list[str] = []
    for it in items[:5]:
        sent, b_hits, r_hits = _classify_headline(it.title)
        for t in b_hits:
            if t not in bull_tags:
                bull_tags.append(t)
        for t in r_hits:
            if t not in bear_tags:
                bear_tags.append(t)
        src = it.source or "台股財經"
        if src not in sources:
            sources.append(src)
        out_items.append(
            {
                "title": it.title,
                "published_at": it.published_at,
                "source": src,
                "link": it.link,
                "sentiment": sent,
            }
        )

    if bear_tags and not bull_tags:
        direction = "BEARISH"
        direction_label = "📉 偏空風險（小心賣壓回檔）"
        det_summary = (
            f"近期新聞出現「{'、'.join(bear_tags[:2])}」（{ '／'.join(sources[:2]) } 等 {len(out_items)} 則），"
            "屬於偏空雜音，容易引發短線獲利了結或回檔壓力；切勿盲目接刀，務必嚴守停損價。"
        )
    elif bull_tags and not bear_tags:
        direction = "BULLISH"
        direction_label = "📈 偏多催化（有利股價走強）"
        det_summary = (
            f"近期新聞聚焦「{'、'.join(bull_tags[:2])}」（{ '／'.join(sources[:2]) } 等 {len(out_items)} 則），"
            "屬於基本面或題材偏多催化，短線有利買盤延續推升股價；但若開高過猛仍須防追高利多出盡。"
        )
    elif bull_tags and bear_tags:
        direction = "MIXED"
        direction_label = "⚖️ 多空交錯（留意盤中震盪）"
        det_summary = (
            f"消息面同時有「{bull_tags[0]}」利多與「{bear_tags[0]}」隱憂，"
            "容易造成股價盤中上下洗刷震盪；建議以限價分批、不追高並盯緊支撐停損。"
        )
    else:
        direction = "NEUTRAL"
        direction_label = "📰 中性消息（回歸量價技術面）"
        top_title = out_items[0]["title"][:34]
        det_summary = (
            f"最新報導為「{top_title}…」等 {len(out_items)} 則一般資訊，未見明顯重大利多或利空，"
            "對股價方向影響偏中性，建議直接看均線趨勢與成交量決定進出。"
        )

    ai_summary = _summarize_with_gemini_plain(clean_code, display_name, items, gemini_api_key, model=model)
    return {
        "code": clean_code,
        "name": display_name,
        "direction": direction,
        "direction_label": direction_label,
        "plain_summary": ai_summary or det_summary,
        "sources": sources[:4],
        "yahoo_url": yahoo_url,
        "moneylink_url": moneylink_url,
        "items": out_items[:4],
    }
