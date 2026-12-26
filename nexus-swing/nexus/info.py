"""Per-stock facts for the app: official institutional flows, valuation, revenue, emerging-board prices, public company links.

Display only. Nothing here feeds scoring or trading; universe.EDGES remains the only network the strategy uses.
"""
from __future__ import annotations

from datetime import datetime

from . import feeds, universe as U
from .feeds import TPEX, TWSE, _num, _open_data
from .market import TW

# Clusters added to the galaxy beyond the traded universe.
CLUSTERS: dict[str, dict[str, str]] = {
    "資安": {"7765": "中華資安", "7974": "數聯資安", "6690": "安碁資訊", "7823": "奧義賽博-KY", "3029": "零壹", "6590": "普鴻", "7714": "創泓科技",
           "8272": "全景軟體", "2480": "敦陽科", "6865": "偉康科技", "6214": "精誠", "2471": "資通", "3564": "其陽"},
    "化合物半導體": {"3105": "穩懋", "8086": "宏捷科", "2455": "全新"},
    "機器人自動化": {"4576": "大銀微系統", "8234": "新漢", "4540": "全球傳動", "1597": "直得"},
    "生技新藥": {"4743": "合一", "4128": "中天", "4174": "浩鼎", "4147": "中裕", "4105": "東洋", "4162": "智擎", "2915": "潤泰全"},
    "電信集團": {"4904": "遠傳", "3045": "台灣大"},
    "電腦集團": {"2352": "佳世達", "2397": "友通", "3706": "神達", "2347": "聯強"},
    "指數ETF": {"0050": "元大台灣50", "00685L": "群益臺灣加權正2", "00686R": "群益臺灣加權反1"},
}

# (from, to, kind, note). Only links found in public sources; undisclosed customers are left out rather than guessed.
LINKS: list[tuple[str, str, str, str]] = [
    ("4904", "7974", "集團", "遠傳子公司"),
    ("2412", "7765", "集團", "中華電信集團"),
    ("2397", "3564", "集團", "友通為母公司"),
    ("2352", "2397", "集團", "佳世達集團"),
    ("3706", "2471", "集團", "同屬聯華神通集團"),
    ("2347", "2471", "集團", "同屬聯華神通集團"),
    ("2455", "3105", "供應", "砷化鎵磊晶"),
    ("3081", "3105", "供應", "磊晶"),
    ("3105", "8086", "同業", "砷化鎵代工"),
    ("2049", "4576", "集團", "上銀集團"),
    ("NVDA", "8234", "合作", "人形機器人 AI 模組"),
    ("4128", "4743", "集團", "中天為大股東"),
    ("2915", "4174", "集團", "潤泰集團投資"),
    ("4174", "4147", "集團", "同屬潤泰集團生技投資"),
    ("4105", "4162", "集團", "東洋曾為最大股東，現況請查公開資訊"),
    ("2603", "2618", "集團", "長榮集團"),
    ("^TWII", "00685L", "追蹤", "加權指數單日正向 2 倍"),
    ("^TWII", "00686R", "追蹤", "加權指數單日反向 1 倍"),
    ("2330", "0050", "成分", "主要成分股"),
]


def graph(watch: list[dict]) -> dict:
    """Extra clusters and links; watched stocks that belong nowhere yet are placed by category."""
    clusters = {k: dict(v) for k, v in CLUSTERS.items()}
    known = set(U.CLUSTER_OF) | {c for m in clusters.values() for c in m}
    for w in watch:
        if w["code"] not in known:
            clusters.setdefault(w["cats"][0] if w["cats"] else "其他", {})[w["code"]] = w["name"]
    return {"clusters": clusters, "links": [{"from": a, "to": b, "kind": k, "note": n} for a, b, k, n in LINKS]}


def _roc(s: str) -> str:
    return f"{int(s[:-4]) + 1911}-{s[-4:-2]}-{s[-2:]}"


def institutional() -> dict[str, dict[str, int]]:
    """Net buying in lots of 1,000 shares."""
    lots = lambda *v: dict(zip(("foreign", "trust", "dealer", "total"), (round(_num(x) / 1000) for x in v)))
    j = feeds.requests.get("https://www.twse.com.tw/rwd/zh/fund/T86", headers=feeds.UA, timeout=30, params={"response": "json", "selectType": "ALLBUT0999"}).json()
    at = {k: j["fields"].index(k) for k in ("外陸資買賣超股數(不含外資自營商)", "外資自營商買賣超股數", "投信買賣超股數", "自營商買賣超股數", "三大法人買賣超股數")}
    out = {}
    for r in j["data"]:
        a, b, c, d, e = (_num(r[i]) for i in at.values())
        out[r[0].strip()] = lots(a + b, c, d, e)
    for x in _open_data(TPEX + "tpex_3insti_daily_trading"):
        out[x["SecuritiesCompanyCode"]] = lots(x["ForeignInvestorsInclude MainlandAreaInvestors-Difference"], x["SecuritiesInvestmentTrustCompanies-Difference"],
                                               x["Dealers-Difference"], x["TotalDifference"])
    return out


def fundamentals(closes: dict[str, float]) -> dict[str, dict]:
    """P/E, P/B, latest monthly revenue growth. Trailing four-quarter EPS is close / P/E, as the exchanges define it."""
    out: dict[str, dict] = {}
    for url, code, pe, pb in ((TWSE + "exchangeReport/BWIBBU_ALL", "Code", "PEratio", "PBratio"),
                              (TPEX + "tpex_mainboard_peratio_analysis", "SecuritiesCompanyCode", "PriceEarningRatio", "PriceBookRatio")):
        for x in _open_data(url):
            e, c = _num(x[pe]) or None, closes.get(x[code])
            out[x[code]] = {"pe": e, "pb": _num(x[pb]) or None, "eps": round(c / e, 2) if c and e else None, "rev_yoy": None, "rev_month": None, "target": None}
    for url in (TWSE + "opendata/t187ap05_L", TPEX + "mopsfin_t187ap05_O", TPEX + "t187ap05_R"):
        for x in _open_data(url):
            f = out.setdefault(x["公司代號"], {"pe": None, "pb": None, "eps": None, "target": None})
            ym, had = x["資料年月"], _num(x["營業收入-去年當月營收"])
            f |= {"rev_yoy": round(_num(x["營業收入-去年同月增減(%)"]) / 100, 4) if had else None, "rev_month": f"{int(ym[:-2]) + 1911}-{ym[-2:]}"}
    return out


def emerging() -> dict[str, dict]:
    """Emerging-board quotes. No price limit there, and the reference is the previous average price."""
    out = {}
    for x in _open_data(TPEX + "tpex_esb_latest_statistics"):
        px, prev = _num(x["LatestPrice"]), _num(x["PreviousAveragePrice"])
        if not px or not prev:
            continue
        day, t = _roc(x["Date"]), x["Time"].zfill(6)
        lv = lambda p, q: [[_num(x[p]), int(_num(x[q]) // 1000)]] if _num(x[p]) else []
        out[x["SecuritiesCompanyCode"]] = {
            "code": x["SecuritiesCompanyCode"], "name": x["CompanyName"], "price": px, "prev": prev, "open": None, "high": _num(x["Highest"]), "low": _num(x["Lowest"]),
            "volume": int(_num(x["TransactionVolume"])), "asks": lv("SellingPrice", "SellingQuantity"), "bids": lv("BuyingPrice", "BuyingQuantity"), "limit_up": None, "limit_down": None,
            "date": day, "ts": datetime.strptime(day + t, "%Y-%m-%d%H%M%S").replace(tzinfo=TW).timestamp(), "source": "櫃買中心（興櫃，非即時）"}
    return out
