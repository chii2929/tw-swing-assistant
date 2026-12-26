"""Per-stock facts for the app: official institutional flows, valuation, revenue, emerging-board prices, public company links.

Display only. Nothing here feeds scoring or trading; universe.EDGES remains the only network the strategy uses.
"""
from __future__ import annotations

import csv
import io
import time
from datetime import datetime

from . import feeds, themes, universe as U
from .feeds import TPEX, TWSE, _num, _open_data
from .market import TW

# Clusters added to the galaxy beyond the traded universe.
CLUSTERS: dict[str, dict[str, str]] = {
    "資安": {"7765": "中華資安", "7974": "數聯資安", "6690": "安碁資訊", "7823": "奧義賽博-KY", "3029": "零壹", "6590": "普鴻", "7714": "創泓科技",
           "8272": "全景軟體", "2480": "敦陽科", "6865": "偉康科技", "6214": "精誠", "2471": "資通", "3564": "其陽"},
    "化合物半導體": {"3105": "穩懋", "8086": "宏捷科", "2455": "全新"},
    "機器人自動化": {"4576": "大銀微系統", "8234": "新漢", "4540": "全球傳動", "1597": "直得"},
    # the pharma chain, upstream to downstream
    "原料藥": {"1789": "神隆", "4746": "台耀", "1762": "中化生", "4119": "旭富"},
    "新藥研發": {"6446": "藥華藥", "4743": "合一", "4128": "中天", "4174": "浩鼎", "4147": "中裕", "4162": "智擎", "6838": "台新藥", "6535": "順藥", "6945": "圓祥生技",
             "6550": "北極星藥業-KY", "6919": "康霈", "2915": "潤泰全"},
    "生技代工": {"6472": "保瑞", "6541": "泰福-KY", "4726": "永昕", "6589": "台康生技", "4123": "晟德"},
    "製藥": {"4105": "東洋", "1795": "美時", "3705": "永信", "1720": "生達", "3716": "中化控股", "4114": "健喬", "1752": "南光"},
    "醫藥通路": {"6469": "大樹", "4175": "杏一", "8403": "盛弘"},
    "電信集團": {"4904": "遠傳", "3045": "台灣大"},
    "電腦集團": {"2352": "佳世達", "2397": "友通", "3706": "神達", "2347": "聯強"},
    "大盤期指": {"TWII": "加權指數", "TXF": "台指期近月", "0050": "元大台灣50", "00685L": "群益臺灣加權正2", "00686R": "群益臺灣加權反1"},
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
    ("4746", "6838", "集團", "台耀為母公司"),
    ("1216", "1789", "集團", "統一集團為最大股東"),
    ("3716", "1762", "集團", "中化控股集團"),
    ("4123", "4726", "集團", "晟德轉投資"),
    ("4123", "6535", "集團", "晟德子公司"),
    ("6472", "6541", "集團", "保瑞為最大法人股東"),
    ("6945", "4174", "合作", "雙特異抗體 ADC 共同開發"),
    ("TWII", "TXF", "標的", "台指期的標的指數"),
    ("TWII", "00685L", "追蹤", "加權指數單日正向 2 倍"),
    ("TWII", "00686R", "追蹤", "加權指數單日反向 1 倍"),
    ("2330", "TWII", "成分", "權值最大的成分股"),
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
    for i, path in enumerate(("rwd/zh/fund/T86", "fund/T86") * 3):      # the site sometimes answers with a security page for a while
        time.sleep(min(i, 1) * 8)
        try:
            j = feeds.requests.get("https://www.twse.com.tw/" + path, headers=feeds.UA, timeout=30, params={"response": "json", "selectType": "ALLBUT0999"}).json()
            break
        except ValueError:
            continue
    else:
        raise RuntimeError("證交所法人資料暫時無法讀取")
    at = {k: j["fields"].index(k) for k in ("外陸資買賣超股數(不含外資自營商)", "外資自營商買賣超股數", "投信買賣超股數", "自營商買賣超股數", "三大法人買賣超股數")}
    out = {}
    for r in j["data"]:
        a, b, c, d, e = (_num(r[i]) for i in at.values())
        out[r[0].strip()] = lots(a + b, c, d, e)
    for x in _open_data(TPEX + "tpex_3insti_daily_trading"):
        out[x["SecuritiesCompanyCode"]] = lots(x["ForeignInvestorsInclude MainlandAreaInvestors-Difference"], x["SecuritiesInvestmentTrustCompanies-Difference"],
                                               x["Dealers-Difference"], x["TotalDifference"])
    return out


def directory(listed: dict[str, list]) -> dict[str, list]:
    """Everything that can be searched: code -> [name, category, close, day change]. Stocks, ETFs and the emerging board."""
    out: dict[str, list] = {}
    for url, code, name, close, diff in ((TWSE + "exchangeReport/STOCK_DAY_ALL", "Code", "Name", "ClosingPrice", "Change"),
                                         (TPEX + "tpex_mainboard_quotes", "SecuritiesCompanyCode", "CompanyName", "Close", "Change")):
        for x in _open_data(url):
            c, px, ch = x[code].strip(), _num(x[close]), _num(x[diff])
            etf = c.startswith("00")
            if not etf and c not in listed:          # warrants, preferred shares and the like
                continue
            n, ind = (x[name].strip(), "ETF") if etf else listed[c]
            out[c] = [n, "ETF" if etf else themes.cats_of(c, ind)[0], px or None, round(ch / (px - ch), 4) if px and px != ch else None]
    if len(out) < 1500:
        raise RuntimeError("全市場名單不完整")
    return out


def futures(old: list[dict] | None = None) -> list[dict]:
    """Front-month TAIEX futures, one row per trading day. `night` is the close of the night session that ended that morning. Not adjusted at rollover."""
    rows = {r["d"]: r for r in old or []}
    if len(rows) < 200:                              # history once; the official open data only carries the latest day
        try:
            r = feeds.requests.get("https://api.finmindtrade.com/api/v4/data", headers=feeds.UA, timeout=60,
                                   params={"dataset": "TaiwanFuturesDaily", "data_id": "TX", "start_date": f"{datetime.now(TW).year - 3}-01-01"}).json()
            best: dict[str, dict] = {}
            for x in r.get("data") or []:
                if x["trading_session"] == "position" and len(str(x["contract_date"])) == 6 and x["close"] > 0 and x["volume"] > best.get(x["date"], {"volume": 0})["volume"]:
                    best[x["date"]] = x
            rows = {d: {"d": d, "m": str(x["contract_date"]), "o": x["open"], "h": x["max"], "l": x["min"], "c": x["close"], "v": x["volume"], "night": None} for d, x in best.items()} | rows
        except Exception:
            pass
    day = [x for x in _open_data("https://openapi.taifex.com.tw/v1/DailyMarketReportFut") if x["Contract"] == "TX" and len(x["ContractMonth(Week)"].strip()) == 6]
    front = max((x for x in day if x["TradingSession"] == "一般" and _num(x["Last"])), key=lambda x: _num(x["Volume"]))
    m, d = front["ContractMonth(Week)"].strip(), front["Date"]
    night = next((_num(x["Last"]) or None for x in day if x["TradingSession"] == "盤後" and x["ContractMonth(Week)"].strip() == m), None)
    d = f"{d[:4]}-{d[4:6]}-{d[6:]}"
    rows[d] = {"d": d, "m": m, "o": _num(front["Open"]), "h": _num(front["High"]), "l": _num(front["Low"]), "c": _num(front["Last"]), "v": int(_num(front["Volume"])),
               "prev": _num(front["Last"]) - _num(front["Change"]), "night": night}
    return [rows[k] for k in sorted(rows)]


def margin() -> dict[str, dict[str, int]]:
    """Margin and short balances in lots, with the change from the previous day."""
    out = {}
    for url, code, keys in ((TWSE + "exchangeReport/MI_MARGN", "股票代號", ("融資今日餘額", "融資前日餘額", "融券今日餘額", "融券前日餘額")),
                            (TPEX + "tpex_mainboard_margin_balance", "SecuritiesCompanyCode",
                             ("MarginPurchaseBalance", "MarginPurchaseBalancePreviousDay", "ShortSaleBalance", "ShortSaleBalancePreviousDay"))):
        for x in _open_data(url):
            m, m0, s, s0 = (int(_num(x[k])) for k in keys)
            out[x[code].strip()] = {"balance": m, "change": m - m0, "short_balance": s, "short_change": s - s0}
    return out


def whale(old: dict[str, dict] | None = None) -> dict[str, dict]:
    """Weekly share of stock held by accounts above 400 and 1,000 lots (central depository). `diff_1000` is against the week before."""
    r = feeds.requests.get("https://opendata.tdcc.com.tw/getOD.ashx", headers=feeds.UA, timeout=60, params={"id": "1-5"})
    r.raise_for_status()
    out: dict[str, dict] = {}
    for x in csv.DictReader(io.StringIO(r.content.decode("utf-8-sig"))):
        lvl, code = int(x["持股分級"]), x["證券代號"].strip()
        if 12 <= lvl <= 15:                          # 15 = more than 1,000 lots; 16 and 17 are adjustments and the total
            w = out.setdefault(code, {"date": x["資料日期"].strip(), "pct_400": 0.0, "pct_1000": 0.0, "diff_1000": None})
            pct = _num(x["占集保庫存數比例%"]) / 100
            w["pct_400"] = round(w["pct_400"] + pct, 4)
            if lvl == 15:
                w["pct_1000"] = round(pct, 4)
    if len(out) < 500:
        raise RuntimeError("集保股權分散資料不完整")
    for c, w in out.items():
        if o := (old or {}).get(c):
            w["diff_1000"] = o["diff_1000"] if o["date"] == w["date"] else round(w["pct_1000"] - o["pct_1000"], 4)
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
