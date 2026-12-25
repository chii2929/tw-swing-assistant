"""News: Google News RSS -> Taiwan finance lexicon -> supply-chain propagation. Rules only, no LLM."""
from __future__ import annotations

import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime

import requests

from . import universe as U
from .market import TW

GOOD = "營收創高 創新高 大單 接單 急單 調升 上修 優於預期 擴產 漲價 獲利成長 年增 買超 得標 供不應求 認證通過 目標價上調 利多".split()
BAD = "衰退 下修 調降 虧損 砍單 違約 跌停 裁員 訴訟 遭罰 停工 賣超 年減 不如預期 庫存 跌價 減產 制裁 關稅 掏空 內線 利空 處置".split()
SEVERE = "掏空 內線 違約交割 下市 重整 跳票 停工 搜索 財報不實".split()


def score_text(text: str) -> int:
    return max(-3, min(3, sum(w in text for w in GOOD) - sum(w in text for w in BAD) - 2 * sum(w in text for w in SEVERE)))


def fetch(names: list[str] | None = None, limit: int = 60) -> list[dict]:
    queries = ["台股 when:1d", "半導體 供應鏈 when:1d"] + [f"{n} 股 when:3d" for n in names or []]
    items, seen = [], set()
    for q in queries:
        try:
            r = requests.get("https://news.google.com/rss/search", timeout=12,
                             params={"q": q, "hl": "zh-TW", "gl": "TW", "ceid": "TW:zh-Hant"})
            r.raise_for_status()
            nodes = ET.fromstring(r.content).iter("item")
        except Exception:
            continue
        for n in list(nodes)[:20]:
            title = n.findtext("title") or ""
            if title in seen:
                continue
            seen.add(title)
            codes = [c for c, nm in U.NAMES.items() if nm.split("-")[0].strip("*") in title]
            try:
                t = parsedate_to_datetime(n.findtext("pubDate")).astimezone(TW).strftime("%m/%d %H:%M")
            except Exception:
                t = ""
            items.append({"time": t, "title": title, "url": n.findtext("link") or "", "codes": codes, "score": score_text(title)})
    items.sort(key=lambda x: x["time"], reverse=True)
    return items[:limit]


def impacts(items: list[dict]) -> dict[str, float]:
    direct: dict[str, float] = {}
    for it in items:
        for c in it["codes"]:
            direct[c] = direct.get(c, 0) + it["score"]
    direct = {c: max(-5, min(5, v)) for c, v in direct.items() if v}
    return {c: round(v, 2) for c, v in U.propagate(direct).items() if abs(v) >= 0.2}


def severe_name(items: list[dict], name: str) -> str | None:
    """Same check for stocks outside the hand-picked universe, matched by name."""
    nm = name.split("-")[0].strip("*")
    return next((i["title"] for i in items if nm in i["title"] and any(w in i["title"] for w in SEVERE)), None)


def severe(items: list[dict], code: str) -> str | None:
    return next((i["title"] for i in items if code in i["codes"] and any(w in i["title"] for w in SEVERE)), None)
