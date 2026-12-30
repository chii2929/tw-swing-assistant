"""Day-trade shortlist: ten stocks the evening before, one direction each, at most six by 08:30.

Every round starts again from the evening scores and adds what happened after Taiwan's close: index futures, US
markets, and headlines about the stock or its US counterpart. Fixed keyword rules, no language model. Tested on 120
days this narrowing did not raise the average return (APEX.md): it is for focus, not an edge.
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta

import numpy as np
import pandas as pd
import requests

from . import feeds, news, themes
from .market import TW

WORLD = {"那指期": "NQ=F", "費半": "SOXX", "台積電ADR": "TSM", "輝達": "NVDA", "生技": "XBI", "軟體": "IGV", "資安": "CIBR", "工業": "XLI", "金融": "XLF"}
# official Taiwan industry code -> the US market it usually follows
US_OF = {"24": "費半", "25": "輝達", "28": "輝達", "31": "那指期", "26": "那指期", "27": "那指期", "29": "那指期", "22": "生技", "30": "軟體", "36": "軟體", "05": "工業", "17": "金融"}
US_NEWS = {"大盤": ("美股 when:1d", "聯準會 when:1d", "美國 關稅 when:1d"), "費半": ("費半 半導體 when:1d", "美國 晶片 when:1d"), "輝達": ("輝達 when:1d",),
           "生技": ("FDA 新藥 when:1d",), "資安": ("美國 資安 when:1d",), "軟體": ("微軟 AI when:1d",)}
UP = "大漲 收漲 走高 飆 創高 新高 反彈 優於預期 上修 調升 降息 核准 批准 通過 豁免 放寬".split()
DOWN = "大跌 重挫 收跌 走低 崩 拋售 暴跌 制裁 升息 禁令 管制 加徵 不如預期 下修 調降 駁回 裁員 調查".split()
ECHO = re.compile("盤中速報|焦點股|熱門股|漲停|跌停|股價|注意股|處置|同學會|目標價位")      # repeats the price move, says nothing new
CLOSE = timedelta(hours=13, minutes=30)


def closed_at(asof: str) -> datetime:
    """When the prices behind the list were made. Only later events are news."""
    return datetime.fromisoformat(asof).replace(tzinfo=TW) + CLOSE


def link(stock: pd.Series, index: pd.Series, n: int = 60) -> tuple[float, float]:
    """Correlation and beta of daily returns against the index."""
    x = pd.concat([stock.pct_change(), index.pct_change()], axis=1, join="inner").dropna().tail(n)
    if len(x) < 40 or not x.iloc[:, 1].std() or not x.iloc[:, 0].std():
        return 0.0, 0.0
    c = float(np.corrcoef(x.iloc[:, 0], x.iloc[:, 1])[0, 1])
    return round(c, 2), round(c * float(x.iloc[:, 0].std() / x.iloc[:, 1].std()), 2)


def world(asof: str) -> dict[str, float]:
    """Moves since Taiwan's close. A market that has not traded since is left out instead of repeating an old move."""
    ref, out = closed_at(asof).timestamp(), {}
    for name, res in feeds._pool(list(WORLD), lambda k: requests.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{WORLD[k]}", headers=feeds.UA, timeout=15,
                                                                     params={"range": "5d", "interval": "30m"}).json()["chart"]["result"][0]):
        bars = [(t, c) for t, c in zip(res.get("timestamp") or [], res["indicators"]["quote"][0].get("close") or []) if c] if res else []
        old, new = [c for t, c in bars if t < ref], [c for t, c in bars if t >= ref]
        if old and new:
            out[name] = round(new[-1] / old[-1] - 1, 4)
    try:
        q = requests.post("https://mis.taifex.com.tw/futures/api/getQuoteList", headers=feeds.UA, timeout=15,
                          json={"MarketType": "1", "SymbolType": "F", "KindID": "1", "CID": "TXF", "ExpireMonth": "", "RowSize": "全部", "PageNo": "", "SortColumn": "", "AscDesc": "A"}).json()["RtData"]["QuoteList"]
        day = datetime.fromisoformat(asof)
        today, tomorrow = ((day + timedelta(days=i)).strftime("%Y%m%d") for i in (0, 1))      # the night session runs 15:00-05:00
        fresh = lambda x: x["CDate"] == today and x["CTime"] >= "150000" or x["CDate"] == tomorrow and x["CTime"] <= "050100"
        rows = [x for x in q if x["SymbolID"].endswith("-M") and fresh(x) and feeds._num(x["CLastPrice"]) and feeds._num(x["CRefPrice"])]
        if rows:
            x = max(rows, key=lambda r: feeds._num(r["CTotalVolume"]))
            out["台指夜盤"] = round(feeds._num(x["CLastPrice"]) / feeds._num(x["CRefPrice"]) - 1, 4)
    except Exception:
        pass
    return out


def headlines(names: list[str], asof: str) -> dict:
    """{"stock": {name: [titles]}, "us": {topic: [titles]}} published after Taiwan's close."""
    ref = closed_at(asof)
    jobs = [("stock", n, f"{n} when:1d") for n in names] + [("us", k, q) for k, qs in US_NEWS.items() for q in qs]
    out: dict = {"stock": {n: [] for n in names}, "us": {k: [] for k in US_NEWS}, "ok": 0}
    for (kind, key, _), got in feeds._pool(jobs, lambda j: news.search(j[2])):
        if got is None:
            continue
        out["ok"] += 1
        for title, at, _url in got:
            if at and at >= ref and title not in out[kind][key] and (kind == "us" or key.split("-")[0].strip("*") in title):
                out[kind][key].append(title)
    return out


def tone(titles: list[str]) -> int:
    return max(-3, min(3, sum(any(w in t for w in UP) - any(w in t for w in DOWN) for t in titles)))


def judge(lv: dict, code: str, name: str, w: dict, n: dict, need: float) -> dict:
    """Score both directions with tonight's facts and keep one. `why` lists what moved the score."""
    m = w.get("台指夜盤", 0.5 * w.get("那指期", 0.0))
    room = lv["atr"] / lv["close"]                          # a normal day's range, so that points compare across stocks
    cap = lambda x, most: max(-most, min(most, x))
    linked = abs(lv.get("corr", 0)) >= 0.3
    topic = "資安" if code in themes.THEMES["資安"] else US_OF.get(lv.get("sector", ""), "")
    titles = [t for t in n["stock"].get(name, []) if not ECHO.search(t)]
    bad = next((t for t in n["stock"].get(name, []) if any(x in t for x in news.SEVERE)), None)
    own, us = cap(sum(news.score_text(t) for t in titles), 3), cap(tone(n["us"].get(topic, [])) + tone(n["us"].get("大盤", [])), 3)
    pts = {"market": cap(lv.get("beta", 0) * m / room * 60, 15) if linked else 0.0, "us": cap(0.3 * w.get(topic, 0.0) / room * 60, 10), "news": 4.0 * own, "us_news": 2.0 * us}
    push = sum(pts.values())
    both = {1: -1.0 if bad else lv["long"] + push, -1: lv["short"] - push if lv["short_ok"] else -1.0}
    side = max(both, key=both.get)
    say = lambda x, up, down: up if x > 0 else down
    why = [("跟大盤" + say(lv["corr"], "同向", "反向")) if linked else "跟大盤無關"]
    if linked and abs(pts["market"]) >= 1:
        why.append("夜盤" + say(pts["market"], "有利多方", "有利空方"))
    if abs(pts["us"]) >= 1:
        why.append(f"美股{topic} {w[topic]:+.1%}")
    if own:
        why.append("個股新聞" + say(own, "偏多", "偏空"))
    if us:
        why.append("美國消息" + say(us, "偏多", "偏空"))
    if bad:
        why.append("重大利空")
    return {"side": side, "total": round(both[side], 1), "why": "、".join(why), "ok": both[side] >= need, "news": ([bad] if bad else []) + [t for t in titles if t != bad and news.score_text(t)][:2]}


def first(rows: dict[str, dict], short_ok: dict[str, bool], size: int) -> dict[str, dict]:
    """The evening list: the best `size` stocks, each in its stronger direction."""
    out = {}
    for c, r in rows.items():
        s = {1: r["long"], -1: r["short"] if short_ok[c] else -1.0}
        side = max(s, key=s.get)
        out[c] = r | {"side": side, "total": s[side]}
    return dict(sorted(out.items(), key=lambda x: -x[1]["total"])[:size])
