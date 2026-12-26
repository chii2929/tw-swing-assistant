"""Categories for the full-market scan: official industry first, then hand-kept hot themes.

There is no official "cyber security" industry, so THEMES is edited by hand; heat() is measured from prices.
"""
from __future__ import annotations

import pandas as pd

from . import universe as U

INDUSTRY = {
    "01": "水泥", "02": "食品", "03": "塑膠", "04": "紡織", "05": "電機機械", "06": "電器電纜", "08": "玻璃陶瓷", "09": "造紙", "10": "鋼鐵",
    "11": "橡膠", "12": "汽車", "14": "營建", "15": "航運", "16": "觀光餐旅", "17": "金融保險", "18": "貿易百貨", "20": "其他", "21": "化學",
    "22": "生技醫療", "23": "油電燃氣", "24": "半導體", "25": "電腦週邊", "26": "光電", "27": "通信網路", "28": "電子零組件", "29": "電子通路",
    "30": "資訊服務", "31": "其他電子", "32": "文化創意", "33": "農業科技", "35": "綠能環保", "36": "數位雲端", "37": "運動休閒", "38": "居家生活", "91": "存託憑證"}
_GROUPS = {"電子": "24 25 26 27 28 29 31", "軟體資訊": "30 36", "金融": "17", "生技醫療": "22"}
GROUP_OF = {i: g for g, v in _GROUPS.items() for i in v.split()}

THEMES = {k: v.split() for k, v in {
    "資安": "7765 6690 7823 3029 6590 7714 8272 2480 6865 6214 2471",
    "AI軟體雲端": "6689 6997 6925 6811 6752 7547 6902",
    "矽光子CPO": "3081 4979 3363 6442 3163 6451 3450 2455 4977 3234 7717",
    "先進封裝設備": "3131 3583 6187 6640 7734 8027 7751 3680 3413 7769",
    "探針測試": "6223 6515 6510 6683 7828 2449 3264",
    "機器人": "2049 1590 2359 4576 4540 1597 4571 4585 2464 4583 8374",
    "軍工無人機": "2634 8033 2645 4541 5284 3004 8383 6753 3491 6829",
    "重電電網": "1519 1513 1503 1504 1605 1609 2371",
}.items()}


def cats_of(code: str, industry: str) -> list[str]:
    """Most specific first. The first one is the category used for the concentration limit."""
    out = [t for t, codes in THEMES.items() if code in codes]
    if (c := U.CLUSTER_OF.get(code)) and c not in ("傳產內需", "機器人軍工"):      # split into finer themes above
        out.append(c)
    return list(dict.fromkeys(out + [INDUSTRY.get(industry, "其他")]))


def heat(rows: list[dict], key: str = "cats", least: int = 3) -> list[dict]:
    """Rank categories by median 5/20-day return and by money flowing in (5-day vs 60-day turnover)."""
    g: dict[str, list[dict]] = {}
    for r in rows:
        for c in [r[key]] if isinstance(r[key], str) else r[key]:
            g.setdefault(c, []).append(r)
    med = lambda m, k: float(pd.Series([x[k] for x in m], dtype=float).median())
    out = [{"name": c, "n": len(m), "ret5": round(med(m, "ret5"), 4), "ret20": round(med(m, "ret20"), 4),
            "flow": round(sum(x["turnover5"] for x in m) / max(1.0, sum(x["turnover"] for x in m)), 2),
            "top": [{"code": x["code"], "name": x["name"], "ret20": x["ret20"]} for x in sorted(m, key=lambda x: -x["ret20"])[:5]]}
           for c, m in g.items() if len(m) >= least]
    if out:
        d = pd.DataFrame(out)[["ret5", "ret20", "flow"]].rank(pct=True).mean(axis=1)
        for x, h in zip(out, d):
            x["heat"] = round(float(h) * 100)
    return sorted(out, key=lambda x: -x["heat"])
