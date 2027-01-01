"""Market data. Real-time chain: TWSE MIS (official, ~5s) -> Fugle (key, backup) -> Yahoo (delayed).

Every quote carries its exchange timestamp so callers can refuse stale data.
"""
from __future__ import annotations

import os
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

import pandas as pd
import requests

from .market import TW

UA = {"User-Agent": "Mozilla/5.0"}


def _num(x) -> float:
    try:
        return float(str(x).replace(",", ""))
    except (TypeError, ValueError):
        return 0.0


def _levels(px, qty) -> list[list[float]]:
    out = [[_num(a), int(_num(b))] for a, b in zip(str(px or "").split("_"), str(qty or "").split("_"))]
    return [x for x in out if x[0] > 0]


def parse_mis(row: dict) -> dict | None:
    prev = _num(row.get("y"))
    if not row.get("n") or prev <= 0:
        return None
    asks, bids = _levels(row.get("a"), row.get("f")), _levels(row.get("b"), row.get("g"))
    last = _num(row.get("z"))
    price = last or ((asks[0][0] + bids[0][0]) / 2 if asks and bids else (bids or asks or [[0]])[0][0])
    ts = _num(row.get("tlong")) / 1000
    d = str(row.get("d") or "")
    return {"code": row["c"], "name": row["n"], "price": price or prev, "traded": last > 0, "prev": prev,
            "open": _num(row.get("o")), "high": _num(row.get("h")), "low": _num(row.get("l")),
            "volume": int(_num(row.get("v")) * 1000), "asks": asks, "bids": bids,
            "limit_up": _num(row.get("u")), "limit_down": _num(row.get("w")),
            "date": f"{d[:4]}-{d[4:6]}-{d[6:8]}", "ts": ts, "source": "TWSE MIS"}


MIS_SECONDS = 15    # one round of exchange quotes may take this long before the backup is asked


class FeedError(Exception):
    pass


GAP = 90        # seconds without a real-time quote after which the last trade price is no longer trusted


WIDE = 0.03     # a wider bid-ask spread says too little about the price


def book_price(q: dict, last: float) -> float | None:
    """The last trade moved only as far as the live best bid and ask prove it has moved; None when the book cannot tell."""
    bid, ask = (q[k][0][0] if q[k] else 0 for k in ("bids", "asks"))
    if bid and ask:
        return min(max(last, bid), ask) if 0 <= ask - bid <= bid * WIDE else None
    if bid and q.get("limit_up") and bid >= q["limit_up"] or ask and q.get("limit_down") and ask <= q["limit_down"]:
        return bid or ask       # locked at the daily limit
    return None


class Quotes:
    """`delayed` marks a price that must never open or close a position: Yahoo's (about 20 minutes old), or unknown after an outage."""
    def __init__(self) -> None:
        self.s = requests.Session()
        self.s.headers.update(UA | {"Referer": "https://mis.twse.com.tw/stock/fibest.jsp"})
        self.market: dict[str, str] = {}      # code -> tse/otc, learned from the first answer
        self.last: dict[str, dict] = {}
        self.fugle_key = os.getenv("FUGLE_API_KEY", "").strip()
        self.status = "尚未連線"
        self.errors: list[str] = []           # why the last round was incomplete

    def _mis_batch(self, codes: list[str]) -> dict[str, dict]:
        out = {}
        ch = "|".join(f"{m}_{c}.tw" for c in codes for m in ([self.market[c]] if c in self.market else ("tse", "otc")))
        r = self.s.get("https://mis.twse.com.tw/stock/api/getStockInfo.jsp", timeout=6,
                       params={"ex_ch": ch, "json": 1, "delay": 0, "_": int(time.time() * 1000)})
        if r.status_code != 200:
            raise FeedError(f"HTTP {r.status_code}")
        for row in r.json().get("msgArray") or []:
            if q := parse_mis(row):
                self.market[q["code"]] = row.get("ex") or "tse"
                old = self.last.get(q["code"])
                if not q["traded"] and old and old["date"] == q["date"] and old["volume"]:
                    now = book_price(q, old["price"])
                    if q["volume"] == old["volume"] or now is None and q["ts"] - old["ts"] <= GAP:
                        q["price"] = old["price"]   # no print in this snapshot: keep last trade
                    elif now is not None:
                        q["price"] = now            # traded since, print not shown: the live order book says where it is
                    else:
                        q["delayed"] = True         # trades were missed and the book says nothing: wait for the next print
                out[q["code"]] = q
        return out

    def mis(self, codes: list[str]) -> dict[str, dict]:
        """Every batch stands alone: a failed one is asked once more, and never discards the answers of the others."""
        out, why, end = {}, {}, time.time() + MIS_SECONDS
        todo = [codes[i:i + 25] for i in range(0, len(codes), 25)]
        total = len(todo)
        for again in (False, True):
            failed = []
            for i, batch in enumerate(todo):
                if time.time() > end or again and i == 1 and len(failed) == 1 and total == len(todo):
                    failed += todo[i:]              # out of time, or the whole site is down: leave the rest to the backup
                    break
                try:
                    out |= self._mis_batch(batch)
                except Exception as e:
                    failed.append(batch)
                    why[str(e) if isinstance(e, FeedError) else type(e).__name__] = 1
            todo = failed
            if not todo or again or time.time() > end:
                break
            time.sleep(1)
        if todo:
            self.errors.append(f"證交所 {len(todo)}/{total} 批失敗：{'、'.join(why) or '逾時'}")
        return out

    def fugle(self, codes: list[str]) -> dict[str, dict]:
        """Fugle free tier is 60 req/min, so it is only used for the short priority list."""
        out, bad, end = {}, set(), time.time() + 12
        for c in codes[:12]:
            if time.time() > end:
                bad.add("逾時")
                break
            r = self.s.get(f"https://api.fugle.tw/marketdata/v1.0/stock/intraday/quote/{c}",
                           headers={"X-API-KEY": self.fugle_key}, timeout=6)
            if r.status_code != 200:
                bad.add(f"HTTP {r.status_code}")
                if r.status_code in (401, 403, 429):    # bad key or quota used up: more requests cannot help
                    break
                continue
            j = r.json()
            lv = lambda k: [[_num(x["price"]), int(x["size"])] for x in j.get(k) or [] if _num(x.get("price")) > 0]
            prev = _num(j.get("referencePrice") or j.get("previousClose"))
            out[c] = {"code": c, "name": j.get("name", c), "price": _num(j.get("lastPrice")) or prev, "traded": True,
                      "prev": prev, "open": _num(j.get("openPrice")), "high": _num(j.get("highPrice")),
                      "low": _num(j.get("lowPrice")), "volume": int(_num((j.get("total") or {}).get("tradeVolume")) * 1000),
                      "asks": lv("asks"), "bids": lv("bids"), "limit_up": round(prev * 1.1, 2), "limit_down": round(prev * 0.9, 2),
                      "date": j.get("date", ""), "ts": _num(j.get("lastUpdated")) / 1e6, "source": "Fugle"}
        if bad:
            self.errors.append(f"富果：{'、'.join(sorted(bad))}")
        return out

    def yahoo(self, codes: list[str]) -> dict[str, dict]:
        out = {}
        for c, res in _pool(codes, lambda c: yahoo_chart(c, "1d", "5m")):
            if not res:
                continue
            bars = intraday_bars(res)
            m = res["meta"]
            prev = _num(m.get("chartPreviousClose") or m.get("previousClose"))
            px, ts = _num(m.get("regularMarketPrice")), _num(m.get("regularMarketTime"))
            if px and prev and bars:
                out[c] = {"code": c, "name": c, "price": px, "traded": True, "prev": prev, "open": bars[0]["o"],
                          "high": max(b["h"] for b in bars), "low": min(b["l"] for b in bars),
                          "volume": sum(b["v"] for b in bars), "asks": [], "bids": [],
                          "limit_up": round(prev * 1.1, 2), "limit_down": round(prev * 0.9, 2),
                          "date": datetime.fromtimestamp(ts, TW).strftime("%Y-%m-%d"), "ts": ts, "source": "Yahoo(延遲)", "delayed": True}
        return out

    def get(self, codes: list[str], priority: list[str] = ()) -> dict[str, dict]:
        self.errors = []
        known = set(codes)
        out = self.mis(list(dict.fromkeys([*[c for c in priority if c in known], *codes])))     # holdings go first
        # The Fugle key is shared with the owner's other app (60 requests a minute in all), so it is only a backup here.
        lack = [c for c in priority if c not in out or out[c].get("delayed")]
        if self.fugle_key and lack:
            try:
                out |= {c: q for c, q in self.fugle(lack).items() if c not in out or q["ts"] >= out[c]["ts"] - GAP}
            except Exception as e:
                self.errors.append(f"富果：{type(e).__name__}")
        rest = [c for c in codes if c not in out]
        if len(rest) > len(codes) // 2:
            out |= self.yahoo(rest)
        self.last |= {c: q for c, q in out.items() if not q.get("delayed")}
        src = sorted({q["source"] for q in out.values()})
        self.status = " + ".join(src) if src else "全部來源失敗"
        if self.errors:
            self.status += f"（{'；'.join(self.errors)}）"
        return out


def _pool(items, fn, workers: int = 6, deadline: float | None = None):
    def safe(x):
        if deadline and time.time() > deadline:
            return x, None
        try:
            return x, fn(x)
        except Exception:
            return x, None
    with ThreadPoolExecutor(workers) as ex:
        return list(ex.map(safe, items))


_suffix: dict[str, str] = {}


def yahoo_chart(code: str, rng: str, interval: str) -> dict | None:
    tw = code[0].isdigit()
    tries = [_suffix[code]] if code in _suffix else [".TW", ".TWO"] if tw else [""]
    for suf in tries:
        for attempt in range(3):
            r = requests.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{code}{suf}", headers=UA, timeout=20,
                             params={"range": rng, "interval": interval, "events": "div,split"})
            if r.status_code == 429:
                time.sleep(3 * (attempt + 1))
                continue
            break
        if r.status_code != 200:
            continue
        res = (r.json()["chart"].get("result") or [None])[0]
        if res and res.get("timestamp"):
            _suffix[code] = suf
            return res
    return None


def intraday_bars(res: dict, last_day_only: bool = True) -> list[dict]:
    q = res["indicators"]["quote"][0]
    out = []
    for t, o, h, l, c, v in zip(res["timestamp"], q["open"], q["high"], q["low"], q["close"], q["volume"]):
        if None in (o, h, l, c):
            continue
        dt = datetime.fromtimestamp(t, TW)
        out.append({"d": dt.strftime("%Y-%m-%d"), "t": dt.strftime("%H:%M"), "o": round(o, 2), "h": round(h, 2),
                    "l": round(l, 2), "c": round(c, 2), "v": int(v or 0)})
    return [b for b in out if b["d"] == out[-1]["d"]] if out and last_day_only else out


def daily_frame(res: dict) -> pd.DataFrame:
    """Dividend-adjusted OHLCV plus raw_* columns, indexed by local trading date."""
    q = res["indicators"]["quote"][0]
    off = res["meta"].get("gmtoffset", 28800)
    df = pd.DataFrame({k: q[k] for k in ("open", "high", "low", "close", "volume")}, dtype=float)
    df.index = pd.to_datetime([t + off for t in res["timestamp"]], unit="s").normalize()
    m = res["meta"]             # around midnight Yahoo blanks the last close for a while; the same reply still carries it here
    if len(df) and pd.isna(df["close"].iloc[-1]) and m.get("regularMarketPrice") and pd.Timestamp(m.get("regularMarketTime", 0) + off, unit="s").normalize() == df.index[-1]:
        px = float(m["regularMarketPrice"])
        df.iloc[-1] = [df["open"].iloc[-1], m.get("regularMarketDayHigh") or px, m.get("regularMarketDayLow") or px, px, m.get("regularMarketVolume") or df["volume"].iloc[-1]]
    adj = (res["indicators"].get("adjclose") or [{}])[0].get("adjclose")
    df["adj"] = pd.Series(adj, index=df.index, dtype=float) if adj else df["close"]
    df = df[(df["close"] > 0) & (df["open"] > 0)]
    df = df[~df.index.duplicated(keep="last")]
    k = (df["adj"] / df["close"]).fillna(1.0)
    for c in ("open", "high", "low", "close"):
        df[f"raw_{c}"] = df[c]
        df[c] = df[c] * k
    return df.drop(columns="adj")


def history(codes: list[str], rng: str, deadline: float | None = None) -> dict[str, pd.DataFrame]:
    out = {}
    for c, res in _pool(codes, lambda c: yahoo_chart(c, rng, "1d"), deadline=deadline):
        if res:
            out[c] = daily_frame(res)
    return out


def institutional() -> dict[str, int]:
    """Latest TWSE three-institution net buy (shares). Informational; empty on failure."""
    try:
        j = requests.get("https://www.twse.com.tw/rwd/zh/fund/T86", headers=UA, timeout=20,
                         params={"response": "json", "selectType": "ALLBUT0999"}).json()
        k = j["fields"].index("三大法人買賣超股數")
        return {r[0].strip(): int(_num(r[k])) for r in j["data"]}
    except Exception:
        return {}


TWSE, TPEX = "https://openapi.twse.com.tw/v1/", "https://www.tpex.org.tw/openapi/v1/"


def _json(url: str, **params):
    """The exchanges' sites drop connections or answer 5xx now and then (TPEx, evening of 2026-12-29), so ask up to four times."""
    for wait in (3, 10, 25, None):
        try:
            r = requests.get(url, params=params, headers=UA, timeout=40)
            r.raise_for_status()
            return r.json()
        except (requests.RequestException, ValueError) as e:
            code = getattr(getattr(e, "response", None), "status_code", 500)
            if wait is None or 400 <= code < 500 and code != 429:
                raise
            time.sleep(wait)


def _open_data(url: str) -> list[dict]:
    return _json(url)


def listing() -> dict[str, dict]:
    """Every listed (TWSE) and OTC (TPEx) common stock: name, official industry code, last day's traded value."""
    out = {}
    for ref, day, c, n, i, qc, amt, suf in (
            ("opendata/t187ap03_L", "exchangeReport/STOCK_DAY_ALL", "公司代號", "公司簡稱", "產業別", "Code", "TradeValue", ".TW"),
            ("mopsfin_t187ap03_O", "tpex_mainboard_quotes", "SecuritiesCompanyCode", "CompanyAbbreviation", "SecuritiesIndustryCode",
             "SecuritiesCompanyCode", "TransactionAmount", ".TWO")):
        base = TWSE if suf == ".TW" else TPEX
        value = {x[qc]: _num(x[amt]) for x in _open_data(base + day)}
        rows = {x[c]: {"name": x[n].strip().rstrip("*"), "industry": x[i], "value": value[x[c]]} for x in _open_data(base + ref)
                if len(x[c]) == 4 and x[c] in value}
        if len(rows) < 500:
            raise RuntimeError("上市櫃清單不完整")
        _suffix.update({k: suf for k in rows})
        out |= rows
    return out


def restricted(today: str) -> dict[str, str]:
    """Stocks under disposition or altered trading. Raises on failure: without this list nothing new may be bought."""
    roc = lambda s: f"{int(s[:-4]) + 1911}-{s[-4:-2]}-{s[-2:]}"
    out = {}
    for url, code, sep in ((TWSE + "announcement/punish", "Code", "～"), (TPEX + "tpex_disposal_information", "SecuritiesCompanyCode", "~")):
        for x in _open_data(url):
            span = [roc(d.replace("/", "").strip()) for d in x["DispositionPeriod"].split(sep) if d.strip()]
            if span and span[-1] >= today:
                out[x[code]] = "處置股票"
    out |= {x["Code"]: "變更交易方法" for x in _open_data(TWSE + "exchangeReport/TWT85U")}
    return out | {x["SecuritiesCompanyCode"]: "變更交易方法" for x in _open_data(TPEX + "tpex_cmode")}


def day_tradable() -> dict[str, bool]:
    """{code: may be sold first}. Stocks missing from the exchanges' lists cannot be day-traded at all."""
    out = {x["Code"]: not x["Suspension"].strip() for x in _open_data(TWSE + "exchangeReport/TWTB4U")}
    otc = {x[0]: not x[2].strip() for x in _json("https://www.tpex.org.tw/www/zh-tw/intraday/list", response="json")["tables"][0]["data"]}
    if len(out) < 300 or len(otc) < 200:
        raise RuntimeError("當沖標的清單不完整")
    return out | otc


def holidays() -> dict[str, str]:
    """Weekday market closures announced by TWSE. The list also names first/last trading days, which are open."""
    out = {}
    for x in _open_data(TWSE + "holidaySchedule/holidaySchedule"):
        d, name = x["Date"], x["Name"]
        if "無交易" in name or "交易日" not in name:
            out[f"{int(d[:-4]) + 1911}-{d[-4:-2]}-{d[-2:]}"] = name
    return out
