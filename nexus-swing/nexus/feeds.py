"""Market data. Real-time chain: Fugle (key) -> TWSE MIS (official, ~5s) -> Yahoo (delayed).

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


class Quotes:
    def __init__(self) -> None:
        self.s = requests.Session()
        self.s.headers.update(UA | {"Referer": "https://mis.twse.com.tw/stock/fibest.jsp"})
        self.market: dict[str, str] = {}      # code -> tse/otc, learned from the first answer
        self.last: dict[str, dict] = {}
        self.fugle_key = os.getenv("FUGLE_API_KEY", "").strip()
        self.status = "尚未連線"

    def mis(self, codes: list[str]) -> dict[str, dict]:
        out = {}
        for i in range(0, len(codes), 25):
            ch = "|".join(f"{m}_{c}.tw" for c in codes[i:i + 25] for m in ([self.market[c]] if c in self.market else ("tse", "otc")))
            for attempt in range(3):          # MIS answers an occasional 502
                r = self.s.get("https://mis.twse.com.tw/stock/api/getStockInfo.jsp", timeout=10,
                               params={"ex_ch": ch, "json": 1, "delay": 0, "_": int(time.time() * 1000)})
                if r.status_code < 500:
                    break
                time.sleep(1 + attempt)
            r.raise_for_status()
            for row in r.json().get("msgArray") or []:
                if q := parse_mis(row):
                    self.market[q["code"]] = row.get("ex") or "tse"
                    old = self.last.get(q["code"])
                    if not q["traded"] and old and old["date"] == q["date"] and old["volume"]:
                        q["price"] = old["price"]   # no print in this snapshot: keep last trade
                    out[q["code"]] = q
        return out

    def fugle(self, codes: list[str]) -> dict[str, dict]:
        """Fugle free tier is 60 req/min, so it is only used for the short priority list."""
        out = {}
        for c in codes[:12]:
            r = self.s.get(f"https://api.fugle.tw/marketdata/v1.0/stock/intraday/quote/{c}",
                           headers={"X-API-KEY": self.fugle_key}, timeout=8)
            if r.status_code != 200:
                continue
            j = r.json()
            lv = lambda k: [[_num(x["price"]), int(x["size"])] for x in j.get(k) or [] if _num(x.get("price")) > 0]
            prev = _num(j.get("referencePrice") or j.get("previousClose"))
            out[c] = {"code": c, "name": j.get("name", c), "price": _num(j.get("lastPrice")) or prev, "traded": True,
                      "prev": prev, "open": _num(j.get("openPrice")), "high": _num(j.get("highPrice")),
                      "low": _num(j.get("lowPrice")), "volume": int(_num((j.get("total") or {}).get("tradeVolume")) * 1000),
                      "asks": lv("asks"), "bids": lv("bids"), "limit_up": round(prev * 1.1, 2), "limit_down": round(prev * 0.9, 2),
                      "date": j.get("date", ""), "ts": _num(j.get("lastUpdated")) / 1e6, "source": "Fugle"}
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
                          "date": datetime.fromtimestamp(ts, TW).strftime("%Y-%m-%d"), "ts": ts, "source": "Yahoo(延遲)"}
        return out

    def get(self, codes: list[str], priority: list[str] = ()) -> dict[str, dict]:
        out: dict[str, dict] = {}
        errors = []
        if self.fugle_key and priority:
            try:
                out |= self.fugle(list(priority))
            except Exception as e:
                errors.append(f"Fugle {type(e).__name__}")
        rest = [c for c in codes if c not in out]
        try:
            out |= self.mis(rest)
        except Exception as e:
            errors.append(f"MIS {type(e).__name__}")
        rest = [c for c in codes if c not in out]
        if len(rest) > len(codes) // 2:
            out |= self.yahoo(rest)
        self.last |= out
        src = sorted({q["source"] for q in out.values()})
        self.status = " + ".join(src) if src else "全部來源失敗"
        if errors:
            self.status += f"（{'、'.join(errors)}）"
        return out


def _pool(items, fn, workers: int = 6):
    def safe(x):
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
    adj = (res["indicators"].get("adjclose") or [{}])[0].get("adjclose")
    df["adj"] = pd.Series(adj, index=df.index, dtype=float) if adj else df["close"]
    df = df[(df["close"] > 0) & (df["open"] > 0)]
    df = df[~df.index.duplicated(keep="last")]
    k = (df["adj"] / df["close"]).fillna(1.0)
    for c in ("open", "high", "low", "close"):
        df[f"raw_{c}"] = df[c]
        df[c] = df[c] * k
    return df.drop(columns="adj")


def history(codes: list[str], rng: str) -> dict[str, pd.DataFrame]:
    out = {}
    for c, res in _pool(codes, lambda c: yahoo_chart(c, rng, "1d")):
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
