"""Autonomous engine: plan -> trade session -> close -> report -> weekly research."""
from __future__ import annotations

import re
import time
from html import escape
from contextlib import contextmanager
from datetime import datetime, timedelta

import pandas as pd

from . import ai, apex as A, backtest as B, broker as BK, feeds, judge, multi as M, news, pick, replay as R, store, strategy as S, sync, themes, trader, universe as U
from . import info as I
from .market import add_business_days, ceil_tick, fee, floor_tick, hm, now, tax
from .telegram import MENU, Bot, Rich

TAIEX = "t00"
KIND = {"swing": "波段", "daytrade": "當沖", "scan": "全市場", "multi": "長短線"}     # experiments last: their failures must not delay the others
LATE, CONFIRM = 120, 600              # seconds: a command this old was sent while no engine was running; how long a confirmation stays valid
ASK = {"/stop": "🛑 要完全停機嗎？\n停機後不再送出任何委託，停損也不會執行。只想停止買進請改用 /pause。",
       "/flat": "🛑 要全部平倉嗎？\n會賣出四個帳戶的所有持股，並暫停買進。現在不能賣的，排到下次開盤。"}
PAPER = {"scan": "paper_scan", "multi": "paper_ms"}                    # never reach a real broker, whatever the mode
SUFFIX = {"swing": "", "daytrade": "_dt"}
REGIME = {"bull": "多頭", "neutral": "震盪", "bear": "空頭"}


def new_book(cfg: dict, sleeve: str = "swing") -> dict:
    c = cfg["account"][{"daytrade": "daytrade_cash", "scan": "scan_cash", "multi": "multi_cash"}.get(sleeve, "initial_cash")]
    return {"initial": c, "cash": c, "peak": c, "halt": 0, "week": None, "positions": {}, "trades": [], "fills": [],
            "equity": [], "settle": [], "last_close": {}, "day": {}, "stopped_out": {}}


class Engine:
    def __init__(self, cfg: dict, quotes=None, bot=None, broker=None, clock=now) -> None:
        self.cfg, self.clock = cfg, clock
        self.quotes, self.bot = quotes or feeds.Quotes(), bot or Bot()
        self.state = store.read("state", {}) or {
            "books": {}, "plan": {}, "done": {}, "journal": [], "diary": [], "paused": False, "stopped": False, "tg_offset": 0, "params": None, "research": {}}
        self.info: dict = store.read("info", {})
        self._synced = 0.0
        self.bars: dict[str, list[dict]] = store.read("intraday", {})
        self.q: dict[str, dict] = {}
        self._cum: dict[str, int] = {}
        self._outage = 0.0
        self._gaps: list[tuple[float, float]] = []      # (time, seconds without live quotes) over the last ten minutes
        self._polled = self._warned = 0.0
        self._down = False
        self._blind: list[str] = []
        self._since: dict[str, float] = {}              # holding -> since when it has had no live price
        self._told: set[str] = set()                    # holdings already named in this outage's warnings
        self._menu = False
        self.trader = trader.Desk()
        self._bar_done = ""
        self._news: list[dict] = store.read("dashboard", {}).get("news", [])
        self.broker_error = self.plan_error = None
        self.paper = BK.PaperBroker(cfg["daytrade"]["slippage_ticks"])
        self.sleeve, self.quiet = "swing", False
        gate = self.gate()["passed"]
        try:
            self.broker = broker or BK.make(cfg, gate)
        except Exception as e:      # never fall back to paper while real money was requested
            self.broker, self.broker_error = BK.PaperBroker(), f"券商登入失敗 {type(e).__name__}"
        self.mode = "live" if self.broker.live else "sandbox" if isinstance(self.broker, BK.ShioajiBroker) else "paper"
        if self.broker_error:
            self.mode = "live"
        for s in KIND:
            with self.using(s):
                self.state["books"].setdefault(self.key, new_book(cfg, s))

    # ---- helpers ----
    @contextmanager
    def using(self, sleeve: str):
        """Each sleeve is a separate account; everything below reads self.book."""
        old, self.sleeve = self.sleeve, sleeve
        try:
            yield
        finally:
            self.sleeve = old

    @property
    def key(self) -> str:
        return self.book_key(self.sleeve)

    def book_key(self, sleeve: str) -> str:
        return PAPER.get(sleeve) or self.mode + SUFFIX[sleeve]

    @property
    def desk(self):
        """The full-market and multi-horizon sleeves are experiments and never reach a real broker, whatever the mode."""
        return self.paper if self.sleeve in PAPER else self.broker

    @property
    def source(self) -> dict:
        return self.state.get(self.sleeve) or {} if self.sleeve in PAPER else self.state["plan"]

    @property
    def book(self) -> dict:
        return self.state["books"][self.key]

    def both(self, field: str, sleeves=tuple(SUFFIX)) -> list:
        out = [x for s in sleeves for x in self.state["books"][self.book_key(s)][field]]
        return sorted(out, key=lambda x: x.get("out") or x.get("t"), reverse=True)

    @property
    def params(self) -> dict:
        if self.sleeve == "scan":
            return self.cfg["scan"]["params"]
        return self.state.get("params") or self.cfg["strategy"]["params"]

    @property
    def today(self) -> str:
        return self.clock().strftime("%Y-%m-%d")

    def log(self, kind: str, text: str, notify: bool = False) -> None:
        self.state["journal"].insert(0, {"t": self.clock().strftime("%Y-%m-%d %H:%M:%S"), "kind": kind, "text": text})
        del self.state["journal"][500:]
        # Actions logs of a public repo are public: print the event type only.
        print(f"[{kind}]" + ("" if store.on_public_host() else f" {text}"), flush=True)
        if notify and self.quiet:           # market closed: keep it for the next trading morning
            self.state.setdefault("held", []).append(text)
            del self.state["held"][:-10]
        elif notify:
            self.bot.send(text)

    def is_open(self, day: str) -> bool:
        return datetime.fromisoformat(day).weekday() < 5 and day not in self.state.get("holidays", {})

    def refresh_holidays(self) -> None:
        """Once a day is plenty. On failure the known list stays, and session() still detects a closed market by its quotes."""
        if self.state.get("holidays_at") == self.today:
            return
        try:
            self.state["holidays"] = {d: n for d, n in (self.state.get("holidays", {}) | feeds.holidays()).items() if d >= f"{self.clock().year - 1}"}
            self.state["holidays_at"] = self.today
        except Exception as e:
            self.log("錯誤", f"休市日曆更新失敗（{type(e).__name__}），沿用舊資料")

    def closed(self, day: str) -> bool:
        if self.is_open(day):
            return False
        self.log("休市", f"{day} 休市，不執行也不通知")
        self.mark(day, "premarket", "session", "close", "report")
        return True

    def is_done(self, day: str, phase: str) -> bool:
        return phase in self.state["done"].get(day, [])

    def mark(self, day: str, *phases: str) -> None:
        d = self.state["done"].setdefault(day, [])
        d += [p for p in phases if p not in d]
        for k in sorted(self.state["done"])[:-15]:
            del self.state["done"][k]

    def price(self, code: str) -> float:
        q = self.q.get(code)
        return q["price"] if q else self.book["last_close"].get(code) or self.book["positions"].get(code, {}).get("entry", 0)

    @staticmethod
    def worth(p: dict, price: float) -> float:
        """A short sold first keeps its sale value as collateral, so it gains when the price falls."""
        return p["shares"] * (price if p.get("side", 1) > 0 else 2 * p["entry"] - price)

    def equity(self) -> float:
        return self.book["cash"] + sum(self.worth(p, self.price(c)) for c, p in self.book["positions"].items())

    def drawdown(self) -> float:
        return max(0.0, 1 - self.equity() / self.book["peak"])

    def save(self) -> None:
        store.write("state", self.state)
        store.write("intraday", self.bars)
        store.write("dashboard", self.dashboard())

    # ---- planning ----
    def make_plan(self, premarket: bool = False) -> None:
        hist = feeds.history([U.INDEX, U.BENCHMARK, *U.CODES, *U.ANCHORS], "5y")
        self.apply_history(hist)
        news.know(x[0] for x in self.info.get("listed", {}).values())
        self._news = news.fetch()
        imp = news.impacts(self._news)
        inst = feeds.institutional()
        for p in self.state["plan"]["rank"]:
            p["news"], p["inst"] = imp.get(p["code"], 0), inst.get(p["code"])
        picks = [p for p in self.state["plan"]["rank"] if p["setup"]][:self.cfg["risk"]["positions"] * 2]
        if picks:
            seen = {x["title"] for x in self._news}
            self._news = sorted((self._news + [n for n in news.fetch([p["name"] for p in picks]) if n["title"] not in seen])[:80], key=lambda n: -n["ts"])
        for p in picks:
            why = "負面新聞擴散分數過低" if p["news"] <= -2 else None
            if s := news.severe(self._news, p["code"]):
                why = f"重大利空: {s[:40]}"
            p["veto"] = why
        note = ""
        if premarket:
            veto = ai.premarket_veto(picks, self._news, self.state, self.cfg, self.today)
            note = "；AI 審查未執行，僅套用規則否決" if veto is None else ""
            for p in picks:
                p["veto"] = p["veto"] or (f"AI：{veto[p['code']]}" if veto and p["code"] in veto else None)
        self.state["plan"] |= {"picks": picks, "impacts": dict(sorted(imp.items(), key=lambda x: -abs(x[1]))[:30]),
                               "made": self.clock().strftime("%Y-%m-%d %H:%M")}
        self.log("計畫", f"更新選股：大盤{REGIME[self.state['plan']['regime']]}，{len(picks)} 檔通過，{sum(bool(p['veto']) for p in picks)} 檔遭否決{note}")

    def cut(self) -> pd.Timestamp:
        """During the session Yahoo already shows today's unfinished bar; never plan on it."""
        t = self.clock()
        return pd.Timestamp(t.date()) + timedelta(days=int(t.hour * 60 + t.minute >= 13 * 60 + 40))

    def make_scan(self) -> bool:
        """Screen every listed and OTC stock. Optional: any failure keeps the old list, which then cannot buy."""
        sc = self.cfg["scan"]
        if not sc["enabled"] or not self.state["plan"]:
            return False
        try:
            self._scan(sc, time.time() + sc["budget_seconds"])
            return True
        except Exception as e:
            self.log("錯誤", f"⚠️ 全市場掃描失敗（{type(e).__name__}: {str(e)[:120]}），主帳戶不受影響")
            return False

    def _scan(self, sc: dict, deadline: float) -> None:
        held, own = self.state["books"]["paper_scan"]["positions"], self.state["books"]["paper_ms"]["positions"]
        listed, bad = feeds.listing(), feeds.restricted(self.today)
        news.know(x["name"] for x in listed.values())
        codes = [c for c, x in listed.items() if x["value"] >= sc["min_turnover"] * sc["prefilter"] or c in held or c in own]
        hist = feeds.history(codes, "1y", deadline)
        if len(hist) < len(codes) * 0.9:
            raise RuntimeError(f"歷史行情只取得 {len(hist)}/{len(codes)} 檔")
        cut = self.cut()
        hist = {c: d[d.index < cut] for c, d in hist.items()}
        p = S.make_panel({**hist, U.INDEX: self.hist[U.INDEX]}, codes)
        f, asof = S.scan_factors(p, sc), str(p.index.index[-1].date())
        last = {k: v.iloc[-1] for k, v in f.items()}
        c, v = p.close, p.close * p.volume
        ret5, ret20, t5 = c.iloc[-1] / c.iloc[-6] - 1, c.iloc[-1] / c.iloc[-21] - 1, v.iloc[-5:].mean()
        rows = []
        for x in c.columns:
            if not (last["ok"][x] or x in held) or pd.isna(last["atr"][x]) or pd.isna(last["ma60"][x]) or pd.isna(ret20[x]) or pd.isna(ret5[x]):
                continue
            px, atr, info = float(c[x].iloc[-1]), float(last["atr"][x]), listed[x]
            cats = themes.cats_of(x, info["industry"])
            rows.append({"code": x, "name": info["name"], "cluster": cats[0], "cats": cats, "group": themes.GROUP_OF.get(info["industry"], "傳產其他"),
                         "close": round(px, 2), "atr": round(atr, 3), "ma60": round(float(last["ma60"][x]), 2), "score": round(float(last["score"][x] if last["score"][x] == last["score"][x] else 0), 1),
                         "setup": bool(last["setup"][x]), "ret5": round(float(ret5[x]), 4), "ret20": round(float(ret20[x]), 4),
                         "turnover": float(last["turnover"][x]), "turnover5": float(t5[x]), "veto": bad.get(x),
                         "limit": floor_tick(px + self.cfg["risk"]["gap_atr_multiple"] * atr), "stop": floor_tick(px - sc["params"]["atr_stop"] * atr)})
        if len(rows) < 100:
            raise RuntimeError(f"只有 {len(rows)} 檔可評分")
        rows.sort(key=lambda r: -r["score"])
        picks = [r for r in rows if r["setup"]][:self.cfg["risk"]["positions"] * 2]
        items = news.fetch([r["name"] for r in picks], 1000) if picks else []
        for r in picks:
            if s := news.severe_name(items, r["name"]):
                r["veto"] = r["veto"] or f"重大利空: {s[:40]}"
        self.state["scan"] = {"asof": asof, "made": self.clock().strftime("%Y-%m-%d %H:%M"), "listed": len(listed), "scored": len(rows), "picks": picks,
                              "rank": [r for r in rows if r["code"] in held], "hot": [h for i, h in enumerate(themes.heat(rows)) if i < 12 or h["name"] == "資安"], "groups": themes.heat(rows, "group")}
        store.write("scan", {"asof": asof, "rows": rows})
        self.make_apex(hist, listed, bad)
        self.make_multi(p, listed, bad)
        self.hist = {**hist, **self.hist}       # report() may have to settle from these closes
        self.write_charts(hist, [*held, *own, *[r["code"] for r in picks], *[r["code"] for r in (self.state.get("multi") or {}).get("picks", [])]])
        self.log("掃描", f"全市場 {len(listed)} 檔，{len(rows)} 檔達成交門檻，{len(picks)} 檔入選")

    def scan_text(self) -> str:
        s = self.state.get("scan")
        if not s:
            return "尚未完成全市場掃描"
        out = [f"🔎 <b>全市場掃描</b>（{s['asof'][5:]} 收盤）", "", "🔥 <b>熱門分類</b>（近 5 日）"]
        for h in s["hot"][:5]:
            out.append(f"{escape(h['name'])} {h['ret5']:+.1%}：{'、'.join(escape(x['name']) for x in h['top'][:3])}")
        with self.using("scan"):
            eq = self.equity()
        good = [r for r in s["picks"] if not r["veto"]][:self.cfg["risk"]["positions"]]
        out += ["", "👀 <b>觀察帳戶入選</b>（模擬，不是建議）"]
        for i, r in enumerate(good, 1):
            x = self.fixed_card(r, S.size(eq, eq, r["limit"], self.cfg))
            out += ["", f"<b>{i}. {escape(r['name'])} {r['code']}</b>　{escape(r['cluster'])}", *([self.card_text(x)] if x else [])]
        return Rich("\n".join(out + ([] if good else ["沒有股票符合條件"])))

    def apply_history(self, hist: dict[str, pd.DataFrame]) -> None:
        st = self.cfg["strategy"]
        if U.INDEX not in hist or sum(c in hist for c in U.CODES) < len(U.CODES) * 0.6:
            raise RuntimeError("歷史行情不足，保留前一次計畫")
        cut = self.cut()
        hist = {c: (d[d.index < cut] if c not in U.ANCHORS else d) for c, d in hist.items()}
        full, hist = hist, {c: d.iloc[-250:] for c, d in hist.items()}      # factors keep using one year
        p = S.make_panel(hist)
        f, setup, reg = S.factors(p, st["weights"]), S.setups(p, S.factors(p, st["weights"]), st), S.regime(p.index)
        rank = []
        for c in p.close.columns:
            if pd.isna(f["score"][c].iloc[-1]) or pd.isna(p.close[c].iloc[-1]):
                continue
            px, atr = float(p.close[c].iloc[-1]), float(f["atr"][c].iloc[-1])
            stop = S.initial_stop(px, atr, self.params)
            rank.append({"code": c, "name": U.NAMES[c], "cluster": U.CLUSTER_OF[c], "industry": U.SHOWN_AS.get(c, U.CLUSTER_OF[c]), "close": round(px, 2), "atr": round(atr, 3), "ma60": round(float(f["ma60"][c].iloc[-1]), 2),
                         "score": round(float(f["score"][c].iloc[-1]), 1), "setup": bool(setup[c].iloc[-1]),
                         "factors": {k: round(float(f[k][c].iloc[-1])) for k in st["weights"]},
                         "avg_volume": float(p.volume[c].iloc[-20:].mean()), "turnover": float(f["turnover"][c].iloc[-1]),
                         "limit": floor_tick(px + self.cfg["risk"]["gap_atr_multiple"] * atr), "stop": floor_tick(stop)})
        rank.sort(key=lambda x: -x["score"])
        self.state["plan"] = {"asof": str(p.index.index[-1].date()), "regime": reg.iloc[-1], "index": round(float(p.index.iloc[-1]), 2),
                              "index_ret": round(float(p.index.iloc[-1] / p.index.iloc[-2] - 1), 4), "rank": rank, "picks": [],
                              "anchors": {a: round(float(hist[a]["close"].iloc[-1] / hist[a]["close"].iloc[-2] - 1), 4) for a in U.ANCHORS if a in hist and len(hist[a]) > 1}}
        day = self.cut() - timedelta(days=1)
        while not self.is_open(str(day.date())):
            day -= timedelta(days=1)
        if self.state["plan"]["asof"] < str(day.date()):
            self.log("錯誤", f"⚠️ 行情來源還沒有 {day.date()} 的收盤價，名單與價位仍是 {self.state['plan']['asof']} 的", True)
        self.hist = hist
        self.write_charts(full)

    def write_charts(self, hist: dict[str, pd.DataFrame], extra: list[str] | None = None) -> None:
        """Chart data: ~5 years per stock in k_<code>, rewritten monthly (or after a split), plus a small daily tail.

        Encrypted files do not delta-compress in git, so rewriting all history every day would bloat the branch.
        """
        rnd = lambda s: [round(float(x), 2) for x in s]
        pack = lambda d: {"d": [str(x.date()) for x in d.index], "o": rnd(d["raw_open"]), "h": rnd(d["raw_high"]), "l": rnd(d["raw_low"]),
                          "c": rnd(d["raw_close"]), "v": [int(v) if v == v else 0 for v in d["volume"]]}
        # the callers (plan, full-market scan, watchlist) each refresh their own stocks and keep the others' tails
        base = [*U.CODES, U.BENCHMARK]
        have, old_tail = self.state.setdefault("charts", {}), store.read("daily", {})
        codes = base if extra is None else [c for c in dict.fromkeys(extra) if c not in base]
        seen = {c: v for c, v in old_tail.items() if c in {*base, *self.extra_codes(), "TWII", "TXF"}}
        for c in codes:
            if c not in hist or hist[c].empty:
                continue
            d, old = hist[c].dropna(subset=["raw_close"]), have.get(c)
            same = d["raw_close"][d.index == pd.Timestamp(old["d"])] if old else []
            if not old or old["m"] != self.today[:7] or not len(same) or abs(float(same.iloc[0]) / old["c"] - 1) > 0.01:
                store.write(f"k_{c}", pack(d))
                have[c] = {"m": self.today[:7], "d": str(d.index[-1].date()), "c": float(d["raw_close"].iloc[-1])}
            seen[c] = pack(d.iloc[-40:])
        store.write("daily", seen)

    # ---- market data ----
    def watch(self) -> list[str]:
        board = self.info.get("emerging", {})       # not on the MIS feed
        return list(dict.fromkeys([TAIEX, U.BENCHMARK, *U.CODES, *self.day_candidates(), *[c for c in self.extra_codes() if c not in board]]))

    def extra_codes(self) -> list[str]:
        """Stocks outside the core universe that the app still needs prices and charts for."""
        return list(dict.fromkeys([*[c for k in PAPER for c in [*self.state["books"][PAPER[k]]["positions"], *[p["code"] for p in (self.state.get(k) or {}).get("picks", [])]]],
                                   *self.state.get("watch", [])]))

    # ---- owner's watchlist and per-stock facts (display only, never traded because of it) ----
    def make_info(self) -> None:
        """Each source is independent: one failing keeps yesterday's data for that part only."""
        def part(key: str, fn):
            try:
                self.info[key] = fn()
            except Exception as e:
                self.log("錯誤", f"個股資料「{key}」更新失敗（{type(e).__name__}），沿用前次")
        part("chips", I.institutional)
        part("margin", I.margin)
        part("whale", lambda: I.whale(self.info.get("whale")))
        part("emerging", I.emerging)
        part("listed", lambda: {c: [x["name"], x["industry"]] for c, x in feeds.listing().items()})
        closes = {c: float(d["raw_close"].iloc[-1]) for c, d in getattr(self, "hist", {}).items() if len(d)}
        part("fundamentals", lambda: I.fundamentals(closes))
        part("futures", lambda: I.futures(self.info.get("futures")))
        try:
            names = I.directory(self.info.get("listed", {})) | {c: [q["name"], "興櫃", q["price"], round(q["price"] / q["prev"] - 1, 4)] for c, q in self.info.get("emerging", {}).items()}
            store.write("names", names)
        except Exception as e:
            self.log("錯誤", f"搜尋名單更新失敗（{type(e).__name__}），沿用前次")
        self.index_charts()
        if self.bot.ready and not self.state.get("bot_name"):
            self.state["bot_name"] = self.bot.username()
        self.info["at"] = self.clock().strftime("%Y-%m-%d %H:%M")
        self.refresh_watch()
        store.write("info", self.info)

    def index_charts(self) -> None:
        """The cash index and the front-month futures get charts like any stock."""
        out = {}
        if U.INDEX in getattr(self, "hist", {}):
            out["TWII"] = self.hist[U.INDEX]
        if fut := self.info.get("futures"):
            f = pd.DataFrame(fut).set_index(pd.to_datetime([r["d"] for r in fut]))
            out["TXF"] = pd.DataFrame({"raw_open": f["o"], "raw_high": f["h"], "raw_low": f["l"], "raw_close": f["c"], "volume": f["v"]})
        if out:
            self.write_charts(out, list(out))

    def index_quotes(self) -> dict[str, dict]:
        out = {}
        if q := self.q.get(TAIEX):
            out["TWII"] = q | {"name": "加權指數", "limit_up": None, "limit_down": None}
        if fut := self.info.get("futures"):
            r = fut[-1]
            prev = r.get("prev") or (fut[-2]["c"] if len(fut) > 1 else r["o"])
            out["TXF"] = {"name": f"台指期 {r['m']}", "price": r["c"], "prev": prev, "open": r["o"], "high": r["h"], "low": r["l"], "volume": r["v"], "asks": [], "bids": [],
                          "limit_up": None, "limit_down": None, "date": r["d"], "ts": None, "night": r.get("night"), "source": "期交所（每日收盤，非即時）"}
        return out

    def refresh_watch(self) -> None:
        codes = self.state.get("watch", [])
        if not codes:
            self.state["watch_rows"] = []
            return
        hist, cut = feeds.history(codes, "5y"), self.cut()
        hist = {c: d for c, x in hist.items() if len(d := x[x.index < cut])}
        self.write_charts(hist, list(hist))
        quotes = self.quotes.get([c for c in codes if c not in self.info.get("emerging", {})])
        ranked = {r["code"]: r for r in store.read("scan", {}).get("rows", [])}
        rows = []
        for c in codes:
            name, ind = self.info.get("listed", {}).get(c, [None, ""])
            em = self.info.get("emerging", {}).get(c)
            d = hist.get(c)
            ret = lambda n: round(float(d["close"].iloc[-1] / d["close"].iloc[-1 - n] - 1), 4) if d is not None and len(d) > n else None
            r = ranked.get(c, {})
            etf = c.startswith("00")
            rows.append({"code": c, "name": name or (em or quotes.get(c) or {}).get("name", c), "market": "ETF" if etf else "興櫃" if em else "上市櫃",
                         "cats": ["指數ETF"] if etf else r.get("cats") or list(dict.fromkeys([*[k for k, m in I.CLUSTERS.items() if c in m], *themes.cats_of(c, ind)])),
                         "ret5": ret(5), "ret20": ret(20), "score": r.get("score"), "restricted": r.get("veto"), "lv": self.levels(d)})
        self.state["watch_rows"] = rows

    def watch_command(self, args: list[str], add: bool) -> None:
        codes = list(dict.fromkeys(a.upper() for a in " ".join(args).replace(",", " ").replace("、", " ").split()))
        if any(not re.fullmatch(r"\d{4,6}[A-Z]?", c) for c in codes):      # names work too, when they match exactly one stock
            by_name = {v[0].upper(): c for c, v in store.read("names", {}).items()}
            codes = list(dict.fromkeys(by_name.get(c, c) for c in codes))
        good = [c for c in codes if re.fullmatch(r"\d{4,6}[A-Z]?", c)]
        cur = self.state.setdefault("watch", [])
        self.state["watch"] = [*cur, *[c for c in good if c not in cur]][:60] if add else [c for c in cur if c not in good]
        self.state.setdefault("watch_at", {}).update({c: {"on": add, "at": int(self.clock().timestamp() * 1000)} for c in good})
        if good:
            try:
                self.refresh_watch()
            except Exception as e:
                self.log("錯誤", f"追蹤清單資料更新失敗（{type(e).__name__}），下次盤後重試")
        rows = {r["code"]: r for r in self.state.get("watch_rows", [])}
        bad = [c for c in codes if c not in good]
        pc = lambda v: "—" if v is None else f"{v:+.1%}"
        self.bot.send(f"👁 追蹤清單（{len(self.state['watch'])} 檔，只顯示，不會因此買賣）\n"
                      + ("\n".join(f"・{rows[c]['name']}({c}) {rows[c]['market']}｜近5日 {pc(rows[c]['ret5'])}｜近20日 {pc(rows[c]['ret20'])}" + (f"｜{rows[c]['restricted']}" if rows[c]["restricted"] else "")
                                   if c in rows else f"・{c}（尚無資料）" for c in self.state["watch"]) or "目前是空的。用法：/watch 2330 鴻海")
                      + (f"\n看不懂的代號：{'、'.join(bad)}" if bad else ""))

    def feed_reason(self) -> str:
        codes = self.watch()
        late = sum(bool(self.q.get(c, {"delayed": True}).get("delayed")) for c in codes)
        why = "；".join(getattr(self.quotes, "errors", [])) or f"{late}/{len(codes)} 檔沒有可用的即時價"
        return why + ("" if getattr(self.quotes, "fugle_key", "") else "；富果備援未設定")

    def watch_feed(self, bad: bool) -> None:
        """Tell the owner once when live quotes were missing for three of the last ten minutes, and again only if more holdings lose theirs."""
        now, t = self.clock().timestamp(), hm(self.clock())
        held = list(dict.fromkeys(c for s in KIND for c in self.state["books"][self.book_key(s)]["positions"]))
        blind = [c for c in held if self.q.get(c, {"delayed": True}).get("delayed")]      # exactly the prices manage_exits refuses
        self._blind = blind
        self._since = {c: self._since.get(c, now) for c in blind}
        gap, self._polled = min(now - self._polled, 60) if self._polled else 0, now
        if not "09:00" <= t <= "13:30":
            return
        self._gaps = [g for g in self._gaps if now - g[0] <= 600] + ([(now, gap)] if bad or blind else [])
        lost = [c for c in blind if now - self._since[c] >= 180 and c not in self._told]
        if lost or not self._down and sum(g[1] for g in self._gaps) >= 180 and (bad or blind) and now - self._warned > 1800:
            self._warned, self._down, self._told = now, True, self._told | set(blind)
            names = "、".join(self.q[c]["name"] if c in self.q else c for c in blind[:5]) + (f" 等 {len(blind)} 檔" if len(blind) > 5 else "")
            print(f"[報價中斷] {self.feed_reason()}", flush=True)       # sources and error codes only, nothing about trades
            self.log("風控", f"⚠️ 即時報價不穩，最近 10 分鐘有 {sum(g[1] for g in self._gaps) / 60:.0f} 分鐘抓不到\n原因：{self.feed_reason()}\n"
                     + (f"持股 {names} 沒有即時價，停損暫時不會執行\n" if blind else "持股都有即時價，停損照常\n" if held else "")
                     + "不會用舊價格買賣；恢復時再通知", True)
        elif self._down and not (bad or blind) and not self._gaps:       # ten clean minutes, so a feed that comes and goes stays one event
            self._down, self._told = False, set()
            self.log("風控", "✅ 即時報價已恢復，停損與買賣照常", True)

    def health(self) -> dict:
        """For the app's warning bar: are live prices arriving, and which holdings have none (their stops cannot fire)."""
        on = "09:00" <= hm(self.clock()) <= "13:30" and self.is_open(self.today) and self._polled > 0
        missing = sum(g[1] for g in self._gaps)
        failing = bool(self._gaps) and self._gaps[-1][0] >= self._polled - 60       # not merely some gaps nine minutes ago
        return {"open": self.is_open(self.today), "quotes": "idle" if not on else "down" if failing and missing >= 180 else "unstable" if failing and missing >= 60 or self._blind else "ok",
                "missing": round(missing), "blind": self._blind if on else [], "reason": self.feed_reason() if on and (failing or self._blind) else None}

    def next_event(self) -> dict | None:
        """The next thing the owner may want to be around for."""
        t = self.clock()
        for i in range(12):
            day = (t + timedelta(days=i)).strftime("%Y-%m-%d")
            for at, what in (("08:12", "當沖名單定案"), ("09:00", "開盤"), ("13:15", "當沖全部平倉"), ("13:30", "收盤"), ("16:30", "盤後報告")):
                if self.is_open(day) and (i or at > hm(t)):
                    return {"at": f"{day} {at}", "what": what}
        return None

    def poll(self) -> None:
        prio = [*[c for s in KIND for c in self.state["books"][self.book_key(s)]["positions"]], *[p["code"] for p in self.state["plan"].get("picks", [])], *self.day_candidates()]
        codes = self.watch()
        new = self.quotes.get(codes, list(dict.fromkeys(prio)))
        for c in codes:
            q, old = new.get(c), self.q.get(c)
            if old and (not q or q.get("delayed") and old["date"] == q["date"] and old["ts"] >= q["ts"]):
                q = old | {"delayed": True, "asks": [], "bids": []}     # keep the newer price for valuation, never trade on it
            if q:
                self.q[c] = q
        late = sum(bool(self.q[c].get("delayed")) for c in codes if c in self.q)
        if late > len(codes) // 2:
            if self.clock().timestamp() - self._outage > 600:       # once per outage, not once every ten minutes
                self.log("風控", f"即時報價中斷，恢復前不依價格買賣（{self.feed_reason()}）")
            self._outage = self.clock().timestamp()
        self.watch_feed(late > len(codes) // 2)
        for c, q in self.q.items():
            if q["date"] != self.today or q["volume"] <= 0 or q.get("delayed"):
                continue
            t = datetime.fromtimestamp(q["ts"], self.clock().tzinfo)
            slot = f"{t.hour:02d}:{t.minute // 5 * 5:02d}"
            bars = self.bars.setdefault(c, [])
            if bars and bars[0]["d"] != self.today:
                bars.clear()
            dv = max(0, q["volume"] - self._cum.get(c, q["volume"] if bars else 0))
            self._cum[c] = max(q["volume"], self._cum.get(c, 0) if bars else 0)
            px = q["price"]
            if bars and slot <= bars[-1]["t"]:
                b = bars[-1]
                b["h"], b["l"], b["c"], b["v"] = max(b["h"], px), min(b["l"], px), px, b["v"] + dv
            else:
                bars.append({"d": self.today, "t": slot, "o": q["open"] if not bars and slot == "09:00" and q["open"] else px, "h": px, "l": px, "c": px, "v": dv})

    def seed_bars(self) -> None:
        """Backfill today's earlier 5m bars when a session starts late."""
        codes = [c for c in [U.BENCHMARK, *self.day_candidates()] if not (self.bars.get(c) and self.bars[c][0]["d"] == self.today)]
        for c, res in feeds._pool(codes, lambda c: feeds.yahoo_chart(c, "1d", "5m")):
            bars = feeds.intraday_bars(res) if res else []
            if bars and bars[0]["d"] == self.today:
                self.bars[c] = bars
                self._cum[c] = sum(b["v"] for b in bars)

    def fresh(self, code: str, kind: str) -> dict | None:
        q = self.q.get(code)
        if not q or q["date"] != self.today or q["volume"] <= 0 or q.get("delayed"):
            return None
        age = self.clock().timestamp() - q["ts"]
        return q if age <= self.cfg["feeds"]["max_age_daytrade" if kind == "daytrade" else "max_age_swing"] else None

    # ---- orders ----
    def name(self, code: str) -> str:
        pos = self.book["positions"].get(code)
        return U.NAMES.get(code) or (pos or next((r for r in self.source.get("picks", []) if r["code"] == code), {})).get("name", code)

    def _fill(self, side: str, code: str, n: int, px: float, kind: str, why: str, name: str, sent: datetime) -> None:
        for x in (f"{side}{code}", f"{'short' if side == 'sell' else 'cover'}{code}"):
            (self.book["day"].get("waiting") or {}).pop(x, None)
        if (rec := self.state.get("judge", {}).get("books", {}).get(self.key)) is not None:
            rec["trades"].append([sent.strftime("%Y-%m-%dT%H:%M:%S+08:00"), code, side, n, round(px, 4)])
        self.book["fills"].insert(0, {"t": self.clock().strftime("%Y-%m-%d %H:%M:%S"), "side": side, "code": code, "name": name,
                                      "shares": n, "price": round(px, 2), "kind": kind, "why": why, "source": self.q[code]["source"]})
        del self.book["fills"][400:]

    def buy(self, code: str, kind: str, stop: float, limit: float, why: str, atr: float, n: int, target: float | None = None) -> bool:
        q, b, name = self.fresh(code, kind), self.book, self.name(code)
        if not q or self.blocked():
            return False
        if not n or n * q["price"] * 1.005 > b["cash"]:
            return False
        self.announce("buy", code, f"{KIND[kind]}買進 {name}({code}) {n:,} 股，限價 {limit:g}", why)
        judge.ledger(self.state, self.key, b, self.today, self.rule())
        sent = self.clock()
        want, (n, px) = n, self.desk.execute("buy", code, n, q, limit)
        if not n:
            return False
        amt = n * px
        cost = amt + fee(amt, self.cfg)
        b["cash"] -= cost
        b["settle"].append({"due": add_business_days(self.clock(), 2), "amount": -round(cost), "code": code})
        b["positions"][code] = {"code": code, "name": name, "kind": kind, "shares": n, "entry": round(px, 3), "cost": cost, "stop": stop,
                                "initial_stop": stop, "held": 0, "exit": None, "atr": atr, "target": target,
                                "opened": self.today, "opened_at": self.clock().strftime("%H:%M:%S"), "why": why}
        self._fill("buy", code, n, px, kind, why, name, sent)
        self.log("買進", f"🔴 {KIND[kind]}買進 {name}({code})\n{self.lots(n, want)} @ {px:g}，成本 {cost:,.0f} 元\n停損 {stop:g}"
                 + (f"　停利 {target:g}" if target else "") + f"\n理由：{why}\n[{self.desk.label}]", True)
        return True

    def sell(self, code: str, why: str) -> bool:
        p, q = self.book["positions"][code], self.q[code]
        if p.get("side", 1) < 0:
            return self.cover(code, why)
        self.announce("sell", code, f"{KIND[p['kind']]}賣出 {p['name']}({code}) {p['shares']:,} 股", why)
        sent = self.clock()
        want, (n, px) = p["shares"], self.desk.execute("sell", code, p["shares"], q)
        if not n:
            return False
        b, amt = self.book, n * px
        same_day = p["opened"] == self.today
        net = amt - fee(amt, self.cfg) - tax(amt, self.cfg, "daytrade" if same_day else "swing")
        cost = p["cost"] * n / p["shares"]
        pnl = net - cost
        self.streak(pnl)
        b["cash"] += net
        b["settle"].append({"due": add_business_days(self.clock(), 2), "amount": round(net), "code": code})
        if n == p["shares"]:
            del b["positions"][code]
        else:
            p["shares"] -= n
            p["cost"] -= cost
        b["stopped_out"][code] = self.today
        b["trades"].insert(0, {"code": code, "name": p["name"], "kind": p["kind"], "shares": n, "entry": p["entry"], "exit": round(px, 2),
                               "in": f"{p['opened']} {p['opened_at']}", "out": self.clock().strftime("%Y-%m-%d %H:%M:%S"),
                               "pnl": round(pnl), "ret": round(pnl / cost, 4), "held": p["held"], "why": why})
        self._fill("sell", code, n, px, p["kind"], why, p["name"], sent)
        self.log("賣出", f"{self.verdict(pnl, cost)}\n{KIND[p['kind']]}賣出 {p['name']}({code})\n{self.lots(n, want)} @ {px:g}（買進 {p['entry']:g}）\n原因：{why}\n[{self.desk.label}]", True)
        return True

    @staticmethod
    def lots(n: int, want: int) -> str:
        return f"{n:,} 股" + (f"（委託 {want:,}，部分成交）" if n < want else "")

    @staticmethod
    def verdict(pnl: float, cost: float) -> str:
        return f"{'✅ 賺' if pnl > 0 else '❌ 賠'} {abs(pnl):,.0f} 元（{pnl / cost:+.2%}，已扣稅費）"

    def announce(self, side: str, code: str, order: str, why: str) -> None:
        """Journal an order once per side/code/day. The owner hears about the fill, or about an order that stays unfilled."""
        day, key = self.book["day"], f"{side}{code}"
        if key not in (sent := day.setdefault("sent", [])):
            sent.append(key)
            self.log("委託", f"{order}\n理由：{why} [{self.desk.label}]")
            if self.sleeve not in PAPER or side in ("sell", "cover"):      # an experiment's missed entry is not worth a message
                day.setdefault("waiting", {})[key] = [self.clock().timestamp(), order]

    def unfilled(self) -> None:
        """One message for each order that has not filled within a minute, whether or not it is still being retried."""
        wait = self.book["day"].get("waiting") or {}
        for key, (at, order) in list(wait.items()):
            if self.clock().timestamp() - at >= 60:
                del wait[key]
                out = key.startswith(("sell", "cover"))
                self.log("委託", f"⏳ 還沒成交：{order}\n" + ("可能跌停、漲停鎖住或沒有報價，系統會繼續重試" if out else "價格不在限價內，符合條件時才會再試"), True)

    def blocked(self) -> str | None:
        d = self.book["day"]
        scan = self.sleeve in PAPER
        stale = f"{KIND[self.sleeve]}名單未更新" if scan and self.source.get("asof") != self.state["plan"].get("asof") else None
        return ((not scan and self.broker_error) or stale or ("已停機 /stop" if self.state["stopped"] else None) or ("使用者暫停" if self.state["paused"] else None)
                or (self.book["halt"] and f"回撤熔斷，剩 {self.book['halt']} 個交易日") or self.plan_error or (d.get("halted") and "單日虧損上限") or None)

    def day_candidates(self) -> list[str]:
        dt = self.state.get("apex") or {}
        final = (dt.get("pick") or {}).get("final")
        return list(dt["pick"]["codes"] if final else dt.get("list", {})) if self.cfg["daytrade"]["enabled"] and dt.get("asof") == self.state["plan"].get("asof") else []

    @contextmanager
    def shield(self):
        """An error in the experimental sleeve must not interrupt the main accounts."""
        try:
            yield
        except Exception as e:
            if self.sleeve not in PAPER:
                raise
            msg = f"⚠️ {KIND[self.sleeve]}帳戶例外 {type(e).__name__}: {str(e)[:120]}"
            if not any(j["text"] == msg and j["t"].startswith(self.today) for j in self.state["journal"]):
                self.log("錯誤", msg)

    # ---- one decision step ----
    def step(self) -> None:
        self.poll()
        t = hm(self.clock())
        if not any(q["date"] == self.today for q in self.q.values()):
            return
        for sleeve in KIND:
            with self.using(sleeve), self.shield():
                self.unfilled()
        fresh_day = self.book["day"].get("date") != self.today
        for sleeve in KIND:
            with self.using(sleeve), self.shield():
                if self.book["day"].get("date") != self.today:
                    self.open_day()
        if fresh_day or self.state["stopped"]:
            return
        for sleeve in KIND:
            with self.using(sleeve), self.shield():
                d = self.book["day"]
                if sleeve != "daytrade" and not d["halted"] and self.equity() < d["start"] * (1 - self.cfg["risk"]["daily_loss_halt"]):
                    d["halted"] = True
                    self.log("風控", f"🛑 {KIND[sleeve]}帳戶觸及單日虧損上限，今日停止開新倉（既有持倉照常停損）", True)
                if sleeve == "daytrade":
                    self.day_guard()
                self.manage_exits(t)
                if sleeve == "multi":
                    if "09:01" <= t <= "13:20":
                        self.multi_entries()
                elif sleeve != "daytrade" and "09:01" <= t <= "10:30":
                    self.swing_entries()
                elif sleeve == "daytrade" and "09:15" <= t < "13:30":
                    self.day_step(t)

    def open_day(self) -> None:
        b, plan, src = self.book, self.state["plan"], self.source
        for c, p in b["positions"].items():     # ex-dividend: rebase stops and credit the value
            q, last = self.q.get(c), b["last_close"].get(c)
            if q and q["date"] == self.today and last and b.get("last_close_date") == plan.get("asof") and 0.5 < q["prev"] / last < 0.9995:
                k = q["prev"] / last
                credit = p["shares"] * (last - q["prev"])
                b["cash"] += credit
                p["cost"] -= credit
                for key in ("entry", "stop", "initial_stop", "atr", "target", "high"):
                    if p.get(key):
                        p[key] = round(p[key] * k, 3)
                self.log("除權息", f"💰 {p['name']}({c}) 除權息參考價 {q['prev']:g}，入帳約 NT${credit:,.0f}，停損線同步調整", True)
        if self.sleeve == "multi":
            for c, p in b["positions"].items():
                r = src.get("held", {}).get(c)
                if r and src.get("asof") == plan["asof"] and p.get("reviewed") != src["asof"]:
                    p["reviewed"] = src["asof"]
                    p["exit"] = M.review(p, r, self.cfg["multi"]) or p["exit"]
        elif self.sleeve != "daytrade" and not self.plan_error and src.get("asof") == plan["asof"]:
            rank = {r["code"]: r for r in src["rank"]}
            weekly = b["week"] != self.period()
            for c, p in b["positions"].items():
                if r := rank.get(c):
                    p["exit"] = p["exit"] or S.exit_reason(r["close"], r["ma60"], r["score"], plan["regime"], weekly, self.params)
        b["day"] = {"date": self.today, "start": self.prev_equity(), "halted": False, "dt": 0}
        if self.sleeve == "daytrade":
            b["day"]["claude"] = self.claude_runs() or bool(self.state.get("claude_day"))    # once Claude has traded, its record never mixes with the fixed rules
            if b["day"]["claude"] and not self.claude_runs():
                self.log("錯誤", "⚠️ Claude 金鑰或模型設定失效，當沖今天不開新倉", True)
        b["settle"] = [s for s in b["settle"] if s["due"] > self.today]
        if self.desk.live:
            diff = self.broker.reconcile({c: p["shares"] for c, p in b["positions"].items()})
            if diff:
                self.broker_error = "帳務不符"
                self.log("風控", f"🛑 券商庫存與系統紀錄不符，停止開新倉，請人工確認：{diff}", True)
        if self.sleeve == "swing":
            self.log("開盤", f"📈 {self.today} 開盤，開始自動巡檢（{self.broker.label}）｜權益 NT${self.equity():,.0f}｜大盤{REGIME[plan['regime']]}", True)

    def manage_exits(self, t: str) -> None:
        for c, p in list(self.book["positions"].items()):
            q = self.q.get(c)
            if not q or q["date"] != self.today or q["volume"] <= 0:
                continue
            px, why = q["price"], None
            if q.get("delayed"):
                px = float("nan")       # every price test fails; exits due by time or plan still go out
            if p["kind"] == "daytrade":
                why = "當沖留倉補平" if p["opened"] != self.today else p["exit"] or A.manage({"side": 1, "trail": False} | p, px, t, self.cfg["daytrade"])
            elif p["opened"] == self.today and p["shares"] % 1000:
                if px <= p["stop"] and not p["exit"]:      # odd lots cannot be day-traded in Taiwan
                    p["exit"] = "停損（零股不得當沖，次日出場）"
                    self.log("風控", f"⚠️ {p['name']}({c}) 跌破停損 {p['stop']:g}，零股依規定明日開盤出場", True)
            elif p["exit"]:
                why = p["exit"]
            elif px <= p["stop"]:
                why = "停損" if p["stop"] <= p["initial_stop"] else "移動停利"
            elif p["kind"] == "multi" and p["horizon"] == "short" and px >= p["target"]:
                why = "達到目標價"
            if why and not self.desk.live and f"{p['opened']} {p['opened_at'][:5]}" == f"{self.today} {t}":
                continue            # the referee cannot price a round trip inside one minute; the next look is 20 s away
            if why and not self.sell(c, why):
                self.log("風控", f"{p['name']}({c}) {why} 未成交（可能跌停鎖死），持續重試") if not p.get("retry") else None
                p["retry"] = True

    def period(self) -> str:
        """Rotation period: ISO week for the main account, calendar month for the full-market one."""
        return self.clock().strftime("%Y-%m" if self.sleeve == "scan" else "%G-%V")

    def swing_entries(self) -> None:
        b, r = self.book, self.cfg["risk"]
        slots = round(r["positions"] * r["exposure"][self.state["plan"].get("regime", "bear")])
        if b["week"] == self.period() or self.blocked():
            return
        b["day"]["tried"] = True
        if any(p["exit"] for p in b["positions"].values()):
            return                                      # sell first, then use the cash
        for p in self.source.get("picks", []):
            c = p["code"]
            if len(b["positions"]) >= slots:
                return
            if p.get("veto") or c in b["positions"] or b["stopped_out"].get(c) == self.today:
                continue
            if sum((x.get("cluster") or U.CLUSTER_OF.get(y)) == p["cluster"] for y, x in b["positions"].items()) >= r["max_per_cluster"]:
                continue
            q = self.fresh(c, "swing")
            if not q or q["price"] >= q["prev"] * 1.095 or q["price"] > p["limit"]:
                continue
            stop, n = floor_tick(S.initial_stop(q["price"], p["atr"], self.params)), S.size(self.equity(), b["cash"], q["price"], self.cfg)
            if self.sleeve == "scan":
                if self.buy(c, "scan", stop, p["limit"], f"月輪動，{p['cluster']}，半年動能與低波動分數 {p['score']:g}", p["atr"], n):
                    b["positions"][c]["cluster"] = p["cluster"]
                continue
            top = max(p["factors"], key=p["factors"].get)
            label = dict(technical="技術", strength="相對強弱", network="聯絡網領先", flow="量能", stability="穩定度")[top]
            self.buy(c, "swing", stop, p["limit"],
                     f"週輪動，綜合分 {p['score']}，{label}因子最強", p["atr"], n)

    def multi_entries(self) -> None:
        """APEX swing: a day order at the planned limit. Anything not filled today is judged again tonight."""
        b, m = self.book, self.cfg["multi"]
        if not m["enabled"] or self.blocked():
            return
        cap = m["exposure"][self.state["plan"].get("regime", "bear")]
        for r in self.source.get("picks", []):
            c = r["code"]
            if len(b["positions"]) >= m["positions"]:
                return
            if r.get("veto") or c in b["positions"] or b["stopped_out"].get(c) == self.today or sum(x.get("cluster") == r["cluster"] for x in b["positions"].values()) >= m["max_per_cluster"]:
                continue
            q = self.fresh(c, "swing")
            if not q or not r["stop"] < q["price"] <= r["limit"] or not 0.9995 < q["prev"] / r["close"] < 1.0005:       # ex-dividend: the plan's prices no longer fit
                continue
            eq = self.equity()
            n = M.size(r, r["horizon"], eq, b["cash"], eq * cap - sum(self.worth(p, self.price(x)) for x, p in b["positions"].items()), m)
            risk = sum(max(0, self.price(x) - p["stop"]) * p["shares"] for x, p in b["positions"].items())
            if not n or risk + n * r["loss"] > eq * m["max_open_risk"]:
                continue
            if self.buy(c, "multi", r["stop"], r["limit"], f"{M.HORIZON[r['horizon']]}｜{r['why']}，評分 {r['score']:g}", r["atr"], n, r["target"]):
                b["positions"][c] |= {"cluster": r["cluster"], "horizon": r["horizon"], "id": r["id"]}

    def day_allowed(self) -> bool:
        """Real money never trades the intraday sleeve until its own backtest shows an edge."""
        r = (self.state["research"].get("daytrade") or {})
        return not self.broker.live or (r.get("avg_ret", 0) > 0 and r.get("t_stat", 0) >= 2)

    # ---- day trade: APEX rules on completed 5m bars, Claude choosing among them on paper (see APEX.md) ----
    def make_apex(self, hist: dict, listed: dict, bad: dict) -> None:
        """Tomorrow's candidates from the whole market. A failure leaves the old list, which then cannot trade."""
        d = self.cfg["daytrade"]
        try:
            may = self.info["day_ok"] = feeds.day_tradable()
            with self.using("daytrade"):
                top = self.equity() * d["position_pct"] / 1000
            ok = {c: h for c, h in hist.items() if c in may and c not in bad}
            sector = {c: listed[c]["industry"] for c in listed}
            rows = A.prescreen(ok, sector, d, top)
            total = len(rows)
            rows = pick.first(rows, may, d["first_pick"])
            for c, r in rows.items():
                r["corr"], r["beta"] = pick.link(hist[c]["close"], self.hist[U.INDEX]["close"])
            self.state["apex"] = {"asof": self.state["plan"]["asof"], "sector": {c: sector[c] for c in {*U.CODES, *rows} if c in sector},
                                  "list": {c: r | {"name": listed[c]["name"], "short_ok": may[c]} for c, r in rows.items()}}
            self.log("當沖", f"隔日初篩 {len(rows)} 檔（全市場 {len(ok)} 檔、{total} 檔合格）")
            self.replay_plans(hist)
        except Exception as e:
            self.log("錯誤", f"當沖候選名單更新失敗（{type(e).__name__}），明日不開當沖倉")

    def swing_costs(self) -> dict:
        f = self.cfg["fees"]
        return {"fee": f["rate"] * f["discount"], "tax": f["tax_swing"], "tax_etf": f["tax_etf"], "slip": self.cfg["daytrade"]["slippage_ticks"]}

    def make_multi(self, p, listed: dict, bad: dict) -> None:
        """APEX swing candidates with limit, stop and target. A failure leaves the old list, which then cannot trade."""
        m = self.cfg["multi"]
        if not m["enabled"]:
            return
        try:
            get = lambda part, c, k: (self.info.get(part, {}).get(c) or {}).get(k)
            facts = {c: {"pe": get("fundamentals", c, "pe"), "pb": get("fundamentals", c, "pb"), "rev_yoy": get("fundamentals", c, "rev_yoy"), "net": get("chips", c, "total"),
                         "whale": get("whale", c, "diff_1000"), "margin": get("margin", c, "change")} for c in p.close.columns}
            f = M.features(p, {c: x["industry"] for c, x in listed.items()}, facts, S.regime(p.index))
            picks, shorts = M.screen(f, m, self.swing_costs())
            items = news.fetch([listed[r["code"]]["name"] for r in picks], 1000) if picks else []
            for r in [*picks, *shorts]:
                x = listed[r["code"]]
                r |= {"name": x["name"], "cluster": themes.cats_of(r["code"], x["industry"])[0], "veto": bad.get(r["code"])}
            for r in picks:
                if s := news.severe_name(items, r["name"]):
                    r["veto"] = r["veto"] or f"重大利空: {s[:40]}"
            row = lambda c: {k: float(f[k][c].iloc[-1]) for k in ("close", "atr", "ma60", "ma120")} | {"rev_yoy": facts[c]["rev_yoy"]}
            self.state["multi"] = {"asof": str(p.index.index[-1].date()), "made": self.clock().strftime("%Y-%m-%d %H:%M"), "picks": picks, "shorts": shorts,
                                   "held": {c: r for c in self.state["books"]["paper_ms"]["positions"] if c in p.close.columns and (r := row(c))["close"] > 0}}
            self.log("長短線", f"候選 {len(picks)} 檔，空方觀察 {len(shorts)} 檔")
        except Exception as e:
            self.log("錯誤", f"長短線名單更新失敗（{type(e).__name__}: {str(e)[:80]}），明日不開新倉")

    # ---- price cards: limit, stop, target and what they mean in money ----
    def card(self, r: dict | None, kind: str, equity: float | None = None) -> dict | None:
        """One plan per share, plus the number of shares the simulated account would use."""
        if not r:
            return None
        d = self.cfg["daytrade"]
        with self.using("daytrade" if kind == "day" else "multi"):
            eq = equity or self.equity()
            if kind != "day":
                return r | {"kind": kind, "side": 1, "shares": M.size(r, kind, eq, eq, eq, self.cfg["multi"]), "over": False}
            lot, L = r["loss"], self.day_limit()
            n = min(int(L * d["risk_share"] / lot), int(eq * d["position_pct"] / (r["limit"] * 1000))) or int(lot <= L * d["max_share"] and r["limit"] * 1000 <= eq * d["position_pct"])
            return r | {"kind": kind, "win": r["win"] / 1000, "loss": lot / 1000, "shares": max(n, 1) * 1000, "over": not n}

    def price_cards(self, code: str, lv: dict | None) -> list[dict]:
        """Day, short, medium and long plans from stored levels."""
        if not lv:
            return []
        etf, may = code.startswith("00"), self.info.get("day_ok", {})
        day = [self.card(A.reference(lv["day"], s, self.cfg["daytrade"], self.day_costs()), "day") for s in (1, -1) if lv.get("day") and code in may and (s > 0 or may[code])]
        return [x for x in [*day, *[self.card(M.plan(lv["swing"], h, self.cfg["multi"], self.swing_costs(), etf), h) for h in M.HORIZON if lv.get("swing")]] if x]

    @staticmethod
    def card_text(r: dict, n: int | None = None) -> str:
        """Two short lines that fit a phone. Telegram HTML."""
        odd = bool(n and n % 1000 and r.get("kind") == "day")
        n = n or r["shares"]
        name = ("當沖" + ("做多" if r["side"] > 0 else "放空")) if r.get("kind") == "day" else M.HORIZON.get(r.get("kind"), "")
        verb = "空" if r["side"] < 0 else "買"
        return (f"{name + '　' if name else ''}{verb} <b>{r['limit']:g}</b>　停損 {r['stop']:g}　停利 {r['target']:g}\n"
                + (f"{n:,} 股　賺 {r['win'] * n:,.0f}／賠 {r['loss'] * n:,.0f}" if n else "資金太小，系統不會買") + ("\n⚠️ 超過單筆上限，系統不買" if r.get("over") else "") + ("\n⚠️ 當沖只能買賣整張" if odd else ""))

    def fixed_card(self, r: dict, shares: int) -> dict | None:
        """For accounts whose own rules set limit and stop. They do not sell at the target."""
        x = M.fixed(r["limit"], r["stop"], self.swing_costs())
        return x and x | {"side": 1, "shares": shares}

    def multi_text(self) -> str:
        s = self.state.get("multi")
        if not s:
            return "📐 長短線名單還沒做出來"
        with self.using("multi"):
            eq = self.equity()
        good, bad = [r for r in s["picks"] if not r["veto"]], [r for r in s["picks"] if r["veto"]]
        out = [f"📐 <b>長短線掛單</b>（{s['asof'][5:]} 收盤）"]
        for i, r in enumerate(good[:6], 1):
            out += ["", f"<b>{i}. {escape(r['name'])} {r['code']}</b>", self.card_text(self.card(r, r["horizon"], eq))]
        if not good:
            out += ["", "沒有股票通過條件，保留現金。"]
        if len(good) > 6:
            out += ["", f"另有 {len(good) - 6} 檔，請看 App「長短線」"]
        if bad:
            out += ["", "⛔ 不買：" + "、".join(escape(r["name"]) for r in bad[:6])]
        return Rich("\n".join(out + ["", "模擬用，回測輸給 0050。"]))

    def plan_text(self, args: list[str]) -> str:
        """/plan: the whole watchlist. /plan 2330 500: one stock, for that many shares."""
        rows, n = {r["code"]: r for r in self.state.get("watch_rows", [])}, None
        if args:
            names = store.read("names", {})
            c = args[0].upper()
            c = c if re.fullmatch(r"\d{4,6}[A-Z]?", c) else next((k for k, v in names.items() if v[0].upper() == c), "")
            if not c or len(args) > 1 and not (args[1].isdigit() and 0 < int(args[1]) <= 10_000_000):
                return "用法：/plan 看整份追蹤清單，/plan 2330 看一檔，/plan 2330 500 用 500 股換算"
            n = int(args[1]) if len(args) > 1 else None
            if c not in rows:
                try:
                    h = {k: d[d.index < self.cut()] for k, d in feeds.history([c], "2y").items()}
                    rows[c] = {"code": c, "name": names.get(c, [U.NAMES.get(c, c)])[0], "lv": self.levels(h[c])}
                except Exception:
                    return f"{c} 暫時查不到歷史股價"
            rows = {c: rows[c]}
        if not rows:
            return "追蹤清單是空的。用法：/watch 2330，或 /plan 2330 直接查一檔"
        out = [f"💰 <b>{'追蹤清單' if not args else ''}參考價位</b>（{'自訂股數' if n else '系統股數'}）"]
        for r in rows.values():
            cards = self.price_cards(r["code"], r.get("lv"))
            out += ["", f"<b>━ {escape(r['name'])} {r['code']}</b>" + (f"　收 {r['lv']['close']:g}" if r.get("lv") else ""), *([self.card_text(x, n) for x in cards] or ["資料不足，無法計算"])]
        return Rich("\n".join(out + ["", "已扣稅費與滑價。依支撐壓力計算，不是買賣建議。"]))

    @staticmethod
    def levels(d: pd.DataFrame | None) -> dict | None:
        if d is None or not len(d):
            return None
        sw, day = M.levels_of(d), A.day_levels(d.dropna(subset=["raw_close"]))
        clean = lambda x: x and {k: round(v, 4) for k, v in x.items() if v == v}
        return {"close": round(sw["close"], 2), "swing": clean(sw), "day": clean(day)} if sw else None

    def replay_plans(self, hist: dict) -> None:
        """Odds for each reference plan. Shown only: no order depends on them, and a missing answer costs nothing."""
        rows, d, end = self.state["apex"]["list"], self.cfg["daytrade"], time.time() + 90
        self.state["apex"]["v"] = 2                 # a list made by an older version is redone once
        last = str((self.cut() - timedelta(days=1)).date())
        for c, res in feeds._pool(list(rows), lambda c: feeds.yahoo_chart(c, "60d", "5m"), deadline=end):
            try:
                day = hist[c].dropna(subset=["raw_close"])
                names, rel = R.sessions([b for b in feeds.intraday_bars(res, False) if b["d"] <= last], day["raw_close"])
                out = {}
                for r in self.day_plan(c, both=True):
                    make = lambda past, s=r["side"]: (q := A.day_levels(past)) and (p := A.reference(q, s, d, self.day_costs())) and p | {"win": p["win"] / 1000}
                    if x := R.odds(rel, r | {"win": r["win"] / 1000}, rows[c]["close"]):
                        out[str(r["side"])] = x | {"days": len(names), "past": R.history(names, rel, day, make)}
                rows[c]["odds"] = out
            except Exception as e:
                print(f"[回放] {type(e).__name__}", flush=True)

    def day_plan(self, code: str, both: bool = False) -> list[dict]:
        """Reference limit, stop and target for the direction chosen for this stock."""
        lv, d = self.state["apex"]["list"][code], self.cfg["daytrade"]
        sides = [1, -1][:1 + lv["short_ok"]] if both else [lv.get("side", 1)]
        return [r | ({"odds": o} if (o := lv.get("odds", {}).get(str(s))) else {}) for s in sides if (r := A.reference(lv, s, d, self.day_costs()))]

    def refine(self, final: bool = False) -> bool:
        """One look at overnight markets and news. The last one, before the open, fixes the day's list and directions."""
        apex, d = self.state.get("apex") or {}, self.cfg["daytrade"]
        if not d["enabled"] or not apex.get("list") or apex.get("asof") != self.state["plan"].get("asof") or (apex.get("pick") or {}).get("final"):
            return False
        rows, asof = apex["list"], apex["asof"]
        w, n = pick.world(asof), pick.headlines([r["name"] for r in rows.values()], asof)
        print(f"[當沖篩選] 新聞查詢成功 {n['ok']} 次，行情 {len(w)} 項", flush=True)      # counts only: this log is public
        got = {c: pick.judge(r, c, r["name"], w, n, d["min_watch_score"]) for c, r in rows.items()}
        best = [c for c in sorted(got, key=lambda c: -got[c]["total"]) if got[c]["ok"]][:d["final_pick"]]
        for c, g in got.items():
            rows[c] |= {k: g[k] for k in ("side", "total", "why", "news")}
        old = apex.get("pick") or {}
        apex["pick"] = {"at": self.clock().strftime("%m-%d %H:%M"), "ts": self.clock().timestamp(), "final": final, "codes": best, "market": w, "news_ok": n["ok"] > 0,
                        "dropped": [{"code": c, "name": rows[c]["name"], "why": got[c]["why"] if not got[c]["ok"] else "分數較低"} for c in rows if c not in best],
                        "us_news": [t for k in ("大盤", "費半", "輝達") for t in n["us"][k] if pick.tone([t])][:4],
                        "rounds": (old.get("rounds", []) + [{"at": self.clock().strftime("%H:%M"), "codes": best}])[-12:]}
        self.log("當沖", f"{'定案' if final else '夜間篩選'}：{len(rows)} 檔留下 {len(best)} 檔")
        return True

    def keep_last_round(self) -> None:
        """The closing look failed: fix what the previous one found, or the best of the evening list."""
        apex = self.state.get("apex") or {}
        if apex.get("list"):
            p = apex.get("pick") or {"market": {}, "news_ok": False, "dropped": [], "us_news": [], "rounds": [], "codes": list(apex["list"])[:self.cfg["daytrade"]["final_pick"]]}
            apex["pick"] = p | {"at": self.clock().strftime("%m-%d %H:%M"), "ts": self.clock().timestamp(), "final": True}

    def refine_due(self) -> bool:
        p = (self.state.get("apex") or {}).get("pick") or {}
        return not p.get("final") and self.clock().timestamp() - p.get("ts", 0) >= self.cfg["daytrade"]["pick_minutes"] * 60

    def day_list_text(self) -> str:
        codes = self.day_candidates()
        apex = self.state.get("apex") or {}
        p = apex.get("pick") or {}
        if not codes:
            return "🎯 今天沒有適合當沖的股票，不交易" if p.get("final") and apex.get("asof") == self.state["plan"].get("asof") else "🎯 當沖候選清單還沒做出來，系統會自動重試"
        with self.using("daytrade"):
            most = self.day_limit() * self.cfg["daytrade"]["max_share"]
        out = [f"🎯 <b>當沖定案 {len(codes)} 檔</b>（{p['at']}）" if p.get("final") else f"🎯 <b>當沖初篩 {len(codes)} 檔</b>（開盤前最多留 {self.cfg['daytrade']['final_pick']} 檔）"]
        if p.get("market"):
            out.append("　".join(f"{k} {v:+.1%}" for k, v in p["market"].items() if k in ("台指夜盤", "那指期", "費半", "台積電ADR")))
        over = False
        for i, c in enumerate(codes, 1):
            lv = apex["list"][c]
            up = lv.get("side", 1) > 0
            out += ["", f"{'🔴' if up else '🟢'} <b>{i}. {escape(lv['name'])} {c}　{'做多' if up else '放空'}</b>"]
            for r in self.day_plan(c):
                big = r["loss"] > most
                over |= big
                out += [f"{'買' if up else '空'} <b>{r['limit']:g}</b>　停損 {r['stop']:g}　停利 {r['target']:g}", f"一張 賺 {r['win']:,}／賠 {r['loss']:,}{'　⚠️' if big else ''}"]
                if (o := r.get("odds")) and o["filled"]:
                    out.append(f"🎲 停利 {o['target']:.0%}・停損 {o['stop']:.0%}・平均 {o['avg'] * 1000:+,.0f}")
            if lv.get("why"):
                out.append("└ " + escape(lv["why"]))
        if p.get("final") and p["dropped"]:
            out += ["", "剔除：" + "、".join(escape(x["name"]) for x in p["dropped"])]
        if p and not p["news_ok"]:
            out += ["", "⚠️ 新聞抓取失敗，這次只看行情"]
        out += ["", "等" + "盤中走勢確認才進場，屆時會重算停損停利；不是預掛單。"]
        if over:
            out.append(f"⚠️ 停損超過單筆上限 {most:,.0f} 元，系統可能買不起。調整：/risk 3000")
        return Rich("\n".join(out))

    def prepare_list(self) -> bool:
        """Evening before a trading day: redo the screens when they failed earlier. True when new lists were made."""
        done = lambda: self.lists_ready() and (not self.cfg["daytrade"]["enabled"] or self.state["apex"].get("v") == 2)
        if done():
            return False
        self.make_plan()
        self.make_scan()
        if not done():
            return False
        self.make_info()
        if not self.quiet:
            self.send_lists()
        return True

    def lists_ready(self) -> bool:
        asof = self.state["plan"].get("asof")
        return bool(asof) and all((self.state.get(k) or {}).get("asof") == asof for k, part in (("apex", "daytrade"), ("multi", "multi")) if self.cfg[part]["enabled"])

    def day_brief(self) -> str:
        """The evening shortlist in two lines."""
        codes, rows = self.day_candidates(), (self.state.get("apex") or {}).get("list", {})
        if not codes:
            return "🎯 當沖初篩還沒做出來，系統會自動重試"
        names = lambda s: "、".join(f"{escape(rows[c]['name'])} {c}" for c in codes if rows[c].get("side", 1) == s) or "無"
        return f"🎯 <b>當沖初篩 {len(codes)} 檔</b>\n🔴 做多：{names(1)}\n🟢 放空：{names(-1)}\n夜間持續看新聞與美股，8:30 前最多留 {self.cfg['daytrade']['final_pick']} 檔"

    def other_brief(self) -> str:
        """What the other accounts would buy, names only."""
        p, out = self.state["plan"], []
        if self.cfg["risk"]["exposure"][p["regime"]] and (x := [r for r in p["picks"] if not r["veto"]][:self.cfg["risk"]["positions"]]):
            out.append("波段：" + "、".join(escape(r["name"]) for r in x))
        else:
            out.append(f"波段：大盤{REGIME[p['regime']]}，不買")
        m = self.state.get("multi") or {}
        if self.cfg["multi"]["enabled"] and m.get("asof") == p.get("asof"):
            out.append("長短線：" + ("、".join(escape(r["name"]) for r in m["picks"] if not r["veto"]) or "不買"))
        return "\n".join(out)

    def accounts_brief(self) -> str:
        out = []
        for sleeve in KIND:
            with self.using(sleeve):
                eq = self.equity()
                out.append(f"{KIND[sleeve]} {eq:,.0f}（今日 {eq - self.prev_equity():+,.0f}）" + (f"・持股 {len(self.book['positions'])}" if self.book["positions"] else ""))
        return "\n".join(out)

    def send_lists(self) -> None:
        """A list that had to be made again during the night."""
        self.bot.send(Rich("\n\n".join([self.day_brief(), "📐 <b>其他帳戶</b>\n" + self.other_brief(), "細節：/day　/multi　/plan"])))

    def day_limit(self) -> float:
        """The most the day-trade account may lose today, in NT$: the owner's amount, else a share of the opening equity."""
        return float(self.state.get("day_loss") or self.book["day"].get("start", self.book["initial"]) * self.cfg["daytrade"]["max_daily_loss"])

    def set_day_loss(self, amount: int | None, at: float | None = None) -> str:
        """Owner's setting, from Telegram or the app; the newest wins. None returns to the automatic amount."""
        with self.using("daytrade"):
            top = int(self.book["initial"] * self.cfg["daytrade"]["max_user_loss"])
        if amount is not None and not self.cfg["daytrade"]["min_user_loss"] <= amount <= top:
            return f"金額要在 {self.cfg['daytrade']['min_user_loss']:,} 到 {top:,} 元之間，設定沒有變更"
        self.state["day_loss"], self.state["day_loss_at"] = amount, at or self.clock().timestamp() * 1000
        text = self.day_risk_text()
        self.log("設定", text, True)
        return ""

    def day_risk(self) -> dict:
        d = self.cfg["daytrade"]
        with self.using("daytrade"):
            return {"limit": round(self.day_limit()), "auto": not self.state.get("day_loss"), "min": d["min_user_loss"], "max": int(self.book["initial"] * d["max_user_loss"]),
                    "per_trade": round(self.day_limit() * d["risk_share"]), "today": round(self.day_pnl()), "halted": bool(self.book["day"].get("halted")),
                    "decider": "Claude" if self.book["day"].get("claude", self.claude_runs()) else "固定規則"}

    def day_risk_text(self) -> str:
        with self.using("daytrade"):
            L, d = self.day_limit(), self.cfg["daytrade"]
        return (f"🎚 當沖單日停損上限 NT${L:,.0f}（{'你設定的金額' if self.state.get('day_loss') else '自動：權益的 ' + format(d['max_daily_loss'], '.1%')}）\n"
                f"每筆約冒 NT${L * d['risk_share']:,.0f}，最多 NT${L * d['max_share']:,.0f}；今日虧損達上限就全部平倉並停止。\n遇到跳空或沒有成交時，實際虧損仍可能超過上限。")

    def exit_cost(self, p: dict, px: float) -> float:
        amt = p["shares"] * px
        return fee(amt, self.cfg) + (tax(amt, self.cfg, "daytrade") if p.get("side", 1) > 0 else 0)

    def day_pnl(self) -> float:
        """Realised plus open result today, after what leaving would still cost."""
        b = self.book
        return self.equity() - b["day"].get("start", b["initial"]) - sum(self.exit_cost(p, self.price(c)) for c, p in b["positions"].items())

    def day_guard(self) -> None:
        d, b = self.book["day"], self.book
        if any(self.q.get(c, {"delayed": True}).get("delayed") for c in b["positions"]) and not d["halted"]:
            return                              # an old price must not flatten the account
        if not d["halted"] and self.day_pnl() <= -self.day_limit():
            d["halted"] = True
            self.log("風控", f"🛑 當沖今日虧損已達上限 NT${self.day_limit():,.0f}，全部平倉並停止交易", True)
        if d["halted"]:
            for p in b["positions"].values():
                p["exit"] = p["exit"] or "單日停損上限"

    def day_step(self, t: str) -> None:
        d, b, slot = self.cfg["daytrade"], self.book, self.clock()
        self.take_answer(t)
        cur = f"{slot.hour:02d}:{slot.minute // 5 * 5:02d}"
        if self._bar_done == cur:
            return
        self._bar_done = cur                    # once per completed bar
        for c, p in b["positions"].items():
            x, k = self.day_series(c, cur)
            slot0 = f"{p['opened_at'][:3]}{int(p['opened_at'][3:5]) // 5 * 5:02d}"
            since = next((i for i, s in enumerate(x["t"]) if s >= slot0), k + 1) if x else 0
            if x and not p["exit"] and p.get("risk") and k >= since:
                p["exit"] = A.on_bar(p, x, k, since, d)
        if not d["first_entry"] <= t < d["last_entry"] or self.blocked() or not self.day_allowed():
            found = []
        else:
            found = self.day_setups(cur)
        if b["day"].get("claude"):
            self.consult([s for s in found if s["score"] >= self.cfg["claude"]["min_score"]], cur, t)
        else:
            for s in found:
                if s["score"] >= d["min_score"]:
                    self.day_open(s, f"{s['id']} {A.NAMES[s['id']]}，分數 {s['score']}，淨盈虧比 {s['rr']}")

    def day_series(self, code: str, cur: str) -> tuple[dict | None, int]:
        done = [x for x in self.bars.get(code, []) if x["d"] == self.today and x["t"] < cur]
        return (A.series(done), len(done) - 1) if done and done[0]["t"] == "09:00" else (None, -1)

    def day_context(self, cur: str) -> dict:
        """Index, breadth and sector state from what is being watched right now."""
        ret = {c: q["price"] / q["prev"] - 1 for c, q in self.q.items() if q["date"] == self.today and q["volume"] > 0 and q["prev"] and not q.get("delayed")}
        core = [ret[c] > 0 for c in U.CODES if c in ret]
        ix, k = self.day_series(U.BENCHMARK, cur)
        ok = ix is not None and len(core) >= len(U.CODES) // 2 and U.BENCHMARK in ret
        breadth = sum(core) / len(core) if core else None
        return {"regime": A.market(ix, k, breadth) if ok else "unknown", "index_ret": ret.get(U.BENCHMARK, 0.0), "breadth": breadth, "ret": ret}

    def day_setups(self, cur: str) -> list[dict]:
        """Confirmed setups that pass every hard check except the score, best first."""
        d, b, apex = self.cfg["daytrade"], self.book, self.state["apex"] if self.day_candidates() else {"list": {}, "sector": {}}
        ctx, out, sec = self.day_context(cur), [], apex["sector"]
        costs = self.day_costs()
        busy = {sec.get(c) for c in b["positions"]}
        for c in self.day_candidates():
            lv = apex["list"][c]
            q = self.fresh(c, "daytrade")
            x, k = self.day_series(c, cur)
            if not q or not x or k < 3 or c in b["positions"] or b["stopped_out"].get(c) == self.today or sec.get(c) in busy or abs(q["prev"] / lv["close"] - 1) > 0.001:
                continue                        # the last test skips ex-dividend days, whose levels no longer fit
            m = [ctx["ret"][y] for y, s in sec.items() if s == sec.get(c) and y != c and y in ctx["ret"]]
            one = {"regime": ctx["regime"], "index_ret": ctx["index_ret"], "sector_ret": sum(m) / len(m) if len(m) >= 3 else None, "sector_up": sum(r > 0 for r in m) / len(m) if len(m) >= 3 else None}
            for s in A.evaluate(x, k, lv, d, costs, one, lv["short_ok"] and not self.desk.live):
                if s["rr"] >= d["min_rr"] and s["side"] == lv.get("side", s["side"]):      # one direction per stock, fixed before the open
                    out.append(s | {"code": c, "name": lv["name"], "bar": cur, "sector_ret": one["sector_ret"]})
                    break
        return sorted(out, key=lambda s: (-s["score"], -s["rr"]))

    def day_open(self, s: dict, why: str) -> bool:
        """Final checks on the live price, then size from the day's loss limit and trade."""
        d, b, c, side = self.cfg["daytrade"], self.book, s["code"], s["side"]
        q, day = self.fresh(c, "daytrade"), b["day"]
        sec = self.state["apex"]["sector"]
        if (not q or self.blocked() or day["halted"] or c in b["positions"] or b["stopped_out"].get(c) == self.today or len(b["positions"]) >= d["max_positions"]
                or day["dt"] >= d["max_trades_per_day"] or day.get("rest", "") > hm(self.clock()) or hm(self.clock()) >= d["last_entry"] or sec.get(c) in {sec.get(x) for x in b["positions"]}):
            return False
        limit = ceil_tick(s["entry"] * 0.995) if side < 0 else floor_tick(s["entry"] * 1.005)
        if side * (q["price"] - limit) > 0 or side * (q["price"] - s["stop"]) <= 0 or (side < 0 and self.desk.live):
            return False
        n = A.size(s, self.day_limit(), d, 0.0 if self.state.get("day_loss") else self.drawdown(), self.day_pnl(), self.open_risk(), b["cash"])
        if not n:
            self.log("當沖", f"{s['name']}({c}) 訊號成立，但一張的可能虧損超過分配額度，略過")
            return False
        extra = {k: s[k] for k in ("side", "target", "risk", "id", "score", "rr")} | {"trail": s["trend"] >= d["trail_trend"]}
        stop = floor_tick(s["stop"]) if side > 0 else ceil_tick(s["stop"])
        done = self.buy(c, "daytrade", stop, limit, why, s["atr5"], n * 1000, s["target"]) if side > 0 else self.short(c, s["name"], stop, limit, why, s["atr5"], n * 1000, s["target"])
        if done:
            b["positions"][c] |= extra
            day["dt"] += 1
        return done

    def streak(self, pnl: float) -> None:
        """Three losing day trades in a row: no new ones for 15 minutes."""
        day, d = self.book["day"], self.cfg["daytrade"]
        if self.sleeve != "daytrade":
            return
        day["lost"] = day.get("lost", 0) + 1 if pnl <= 0 else 0
        if day["lost"] >= d["loss_streak"]:
            day["lost"], day["rest"] = 0, hm(self.clock() + timedelta(minutes=d["rest_minutes"]))
            self.log("風控", f"⏸ 當沖連續虧損 {d['loss_streak']} 筆，暫停開新倉到 {day['rest']}", True)

    def open_risk(self) -> float:
        return sum(max(0.0, p.get("side", 1) * (self.price(c) - p["stop"])) * p["shares"] + self.exit_cost(p, self.price(c)) for c, p in self.book["positions"].items())

    def short(self, code: str, name: str, stop: float, limit: float, why: str, atr: float, n: int, target: float) -> bool:
        """Sell first, buy back today. Paper only: real short selling needs its own order type and is not implemented."""
        q, b = self.fresh(code, "daytrade"), self.book
        if not q or self.desk.live or not isinstance(self.desk, BK.PaperBroker) or n * q["price"] * 1.005 > b["cash"]:
            return False
        self.announce("short", code, f"當沖放空 {name}({code}) {n:,} 股，最低 {limit:g}", why)
        judge.ledger(self.state, self.key, b, self.today, self.rule())
        sent = self.clock()
        n, px = self.desk.execute("sell", code, n, q, limit)
        if not n:
            return False
        amt = n * px
        cost = amt + fee(amt, self.cfg) + tax(amt, self.cfg, "daytrade")
        b["cash"] -= cost
        b["positions"][code] = {"code": code, "name": f"{name}（空）", "kind": "daytrade", "shares": n, "entry": round(px, 3), "cost": cost, "stop": stop, "initial_stop": stop, "held": 0,
                                "exit": None, "atr": atr, "target": target, "opened": self.today, "opened_at": self.clock().strftime("%H:%M:%S"), "why": why, "side": -1}
        self._fill("sell", code, n, px, "daytrade", why, f"{name}（空）", sent)
        self.log("放空", f"🟢 當沖放空 {name}({code})\n{n:,} 股 @ {px:g}，占用 {cost:,.0f} 元\n停損 {stop:g}　停利 {target:g}\n理由：{why}\n[{self.desk.label}]", True)
        return True

    def cover(self, code: str, why: str) -> bool:
        b, q = self.book, self.q[code]
        p = b["positions"][code]
        self.announce("cover", code, f"當沖回補 {p['name']}({code}) {p['shares']:,} 股", why)
        sent = self.clock()
        n, px = self.desk.execute("buy", code, p["shares"], q)
        if n != p["shares"]:
            return False
        back = 2 * n * p["entry"] - n * px - fee(n * px, self.cfg)
        pnl = back - p["cost"]
        self.streak(pnl)
        b["cash"] += back
        b["settle"].append({"due": add_business_days(self.clock(), 2), "amount": round(pnl), "code": code})
        del b["positions"][code]
        b["stopped_out"][code] = self.today
        b["trades"].insert(0, {"code": code, "name": p["name"], "kind": "daytrade", "shares": n, "entry": p["entry"], "exit": round(px, 2), "in": f"{p['opened']} {p['opened_at']}",
                               "out": self.clock().strftime("%Y-%m-%d %H:%M:%S"), "pnl": round(pnl), "ret": round(pnl / p["cost"], 4), "held": p["held"], "why": why, "side": -1})
        self._fill("buy", code, n, px, "daytrade", why, p["name"], sent)
        self.log("回補", f"{self.verdict(pnl, p['cost'])}\n當沖回補 {p['name']}({code})\n{n:,} 股 @ {px:g}（放空 {p['entry']:g}）\n原因：{why}\n[{self.desk.label}]", True)
        return True

    # ---- Claude as the paper day trader ----
    def claude_runs(self) -> bool:
        """Paper only, whatever is configured: a real broker never waits for or obeys a language model."""
        return self.cfg["claude"]["enabled"] and self.mode == "paper" and isinstance(self.broker, BK.PaperBroker) and trader.ready()

    def rule(self) -> int:
        """Version of the rules behind this account's record: 4 = APEX rules on the pre-open shortlist, 5 = Claude choosing among those setups."""
        return 1 if self.sleeve != "daytrade" else 5 if self.book["day"].get("claude") else 4

    def consult(self, found: list[dict], cur: str, t: str) -> None:
        a, b = self.cfg["claude"], self.book
        use = self.state.setdefault("claude", {"date": self.today, "calls": 0, "tokens_total": 0})
        if use["date"] != self.today:
            use |= {"date": self.today, "calls": 0}
        review = [c for c, p in b["positions"].items() if not p["exit"]] if cur[3:] in ("00", "15", "30", "45") else []
        if not self.claude_runs() or not (found or review) or use["calls"] >= a["max_calls_per_day"] or t >= self.cfg["daytrade"]["flat_time"]:
            return
        found = found[:a["max_candidates"]]
        ctx, L = self.day_context(cur), self.day_limit()
        tail = lambda c: [[x["t"], x["o"], x["h"], x["l"], x["c"], round(x["v"] / 1000)] for x in self.bars.get(c, []) if x["d"] == self.today and x["t"] < cur][-a["bars"]:]
        heads = lambda c: [n["title"] for n in self._news if c in n["codes"]][:4]
        r = lambda v: None if v is None else round(v, 4)
        near = ("prev_high", "prev_low", "hi5", "lo5", "hi20", "lo20", "atr", "rvol", "lists", "sector")
        apex = self.state["apex"]["list"]
        data = {"時間": t, "大盤": {"狀態": ctx["regime"], "0050漲跌": r(ctx["index_ret"]), "上漲家數比": r(ctx["breadth"]), "日線": self.state["plan"].get("regime")},
                "帳戶": {"權益": round(self.equity()), "今日損益": round(self.day_pnl()), "單日停損上限": round(L), "今日已進場": b["day"]["dt"], "還能持有檔數": self.cfg["daytrade"]["max_positions"] - len(b["positions"])},
                "候選": [{"code": s["code"], "name": s["name"], "setup": s["id"], "型態": A.NAMES[s["id"]], "方向": "做多" if s["side"] > 0 else "放空", "現價": self.price(s["code"]), "昨收": apex[s["code"]]["close"],
                         "停損": s["stop"], "目標": s["target"], "淨盈虧比": s["rr"], "分數": s["score"], "分項": s["parts"], "量能倍數": s["pace"], "族群漲跌": r(s["sector_ret"]), "日線": {k: apex[s["code"]][k] for k in near if k in apex[s["code"]]},
                         "5分K(時,開,高,低,收,張)": tail(s["code"]), "新聞": heads(s["code"])} for s in found],
                "持倉": [{"code": c, "name": b["positions"][c]["name"], "方向": "做多" if b["positions"][c].get("side", 1) > 0 else "放空", "進場": b["positions"][c]["entry"], "時間": b["positions"][c]["opened_at"], "現價": self.price(c),
                         "停損": b["positions"][c]["stop"], "目標": b["positions"][c]["target"], "進場理由": b["positions"][c]["why"], "5分K(時,開,高,低,收,張)": tail(c)} for c in review]}
        if self.trader.submit(data, {"found": {s["code"]: s for s in found}, "review": review, "day": self.today, "at": self.clock().timestamp()}, a["timeout"]):
            use["calls"] += 1

    def take_answer(self, t: str) -> None:
        got = self.trader.result()
        if not got:
            return
        ctx, answer, tokens, err = got
        use = self.state.setdefault("claude", {"date": self.today, "calls": 0, "tokens_total": 0})
        use["tokens_total"] += tokens
        if err or not self.claude_runs():
            self.log("AI操盤", f"這次沒有取得決策（{err or '已停用'}），不開新倉；停損照常")
            return
        self.state["claude_day"] = True
        if ctx["day"] != self.today or self.clock().timestamp() - ctx["at"] > self.cfg["claude"]["max_age"]:
            self.log("AI操盤", "決策太晚回來，行情已變，略過")
            return
        for x in answer["exit"]:
            p = self.book["positions"].get(x["code"])
            if p and x["code"] in ctx["review"] and not p["exit"]:
                p["exit"] = f"Claude 提早出場：{x['reason'][:60]}"
        took = []
        for x in answer["enter"]:
            s = ctx["found"].get(x["code"])
            if s and s["id"] == x["setup"] and self.day_open(s, f"Claude：{x['reason'][:60]}（{s['id']} {A.NAMES[s['id']]}，盈虧比 {s['rr']}）"):
                took.append(s["name"])
        picks = self.state.setdefault("choices", [])
        picks += [{"day": self.today, "code": c, "took": s["name"] in took, "s": {k: s[k] for k in ("id", "side", "entry", "stop", "target", "risk", "cost", "trend", "bar")}} for c, s in ctx["found"].items()]
        self.log("AI操盤", f"🧠 看了 {len(ctx['found'])} 檔候選，進場 {'、'.join(took) or '無'}｜{answer['market_view'][:80]}")

    def score_choices(self) -> None:
        """After the close: what the fixed rules would have made of each setup Claude took or refused."""
        costs = self.day_costs()
        for ch in self.state.get("choices", []):
            if "ret" in ch or ch["day"] != self.today:
                continue
            x, k = self.day_series(ch["code"], "99")
            at = next((i for i in range(k, -1, -1) if x["t"][i] < ch["s"]["bar"]), None) if x else None
            r = B.apex_trade(ch["s"], x, at, self.cfg["daytrade"], costs) if at is not None and at < k else None
            ch["ret"] = r and round(r["net"], 5)
        done = [c for c in self.state.get("choices", []) if c.get("ret") is not None]
        self.state["choices"] = self.state.get("choices", [])[-1000:]
        if any(c["day"] == self.today for c in done):
            avg = lambda f: (lambda v: f"{len(v)} 筆，平均 {sum(v) / len(v):+.2%}" if v else "0 筆")([c["ret"] for c in done if c["took"] == f])
            self.log("AI操盤", f"🧠 累計檢驗（同樣用固定出場規則計算）\nClaude 選的：{avg(True)}\nClaude 放棄的：{avg(False)}", True)

    def day_costs(self) -> dict:
        f = self.cfg["fees"]
        return {"fee": f["rate"] * f["discount"], "tax": f["tax_daytrade"], "slip": self.cfg["daytrade"]["slippage_ticks"]}

    def day_watch(self) -> list[dict]:
        """What the intraday rules see right now, one row per candidate, so the app can show why nothing was traded."""
        with self.using("daytrade"):
            b = self.book
        slot, rows = self.clock(), []
        cur, d = f"{slot.hour:02d}:{slot.minute // 5 * 5:02d}", self.cfg["daytrade"]
        with self.using("daytrade"):
            live = "09:15" <= hm(slot) < d["last_entry"] and b["day"].get("date") == self.today
            hits = {s["code"]: s for s in self.day_setups(cur)} if live and self.day_candidates() else {}
        for c in self.day_candidates():
            lv = self.state["apex"]["list"][c]
            x, k = self.day_series(c, cur)
            s = hits.get(c)
            status = ("持有中" if c in b["positions"] else "今日已出場" if b["stopped_out"].get(c) == self.today else "等待開盤資料" if not x else "建立開盤區間" if k < 3 else
                      "已過進場時間" if hm(slot) >= d["last_entry"] else f"型態成立：{A.NAMES[s['id']]}（{s['score']} 分）" if s else "觀察：" + ("做多" if lv.get("side", 1) > 0 else "放空"))
            row = {"code": c, "name": lv["name"], "status": status, "need_pace": 1.5, "short_ok": lv["short_ok"], "close": lv["close"], "plan": self.day_plan(c), "side": lv.get("side", 1), "why": lv.get("why", ""), "news": lv.get("news", [])}
            if x:
                pace = x["v"].sum() / (lv["avg_volume"] * min(1.0, 0.15 + 0.85 * (k + 1) / 54))
                row |= {"bar": x["t"][-1], "range_high": round(float(x["h"][:3].max()), 2), "range_low": round(float(x["l"][:3].min()), 2), "vwap": round(float(x["vw"][-1]), 2), "pace": round(float(pace), 2)}
            rows.append(row)
        return rows

    # ---- phases ----
    def close_day(self, day: str, bars: dict[str, float], bench: float | None) -> None:
        b = self.book
        if b["equity"] and b["equity"][-1]["date"] >= day:
            return
        for c, p in b["positions"].items():
            p["held"] += 1
            if c in bars:
                b["last_close"][c] = bars[c]
        b["last_close"] = {c: v for c, v in b["last_close"].items() if c in b["positions"]}
        b["last_close_date"] = day
        eq = b["cash"] + sum(self.worth(p, b["last_close"].get(c, p["entry"])) for c, p in b["positions"].items())
        if b["day"].get("tried") and b["day"]["date"] == day:
            b["week"] = self.period()
        if S.update_fuse(b, eq, self.cfg["risk"]):
            self.log("風控", f"🛑 {KIND[self.sleeve]}帳戶回撤達 {self.cfg['risk']['dd_halt']:.0%}，熔斷停止買進 {b['halt']} 個交易日", True)
        b["equity"].append({"date": day, "equity": round(eq), "bench": bench})
        if rec := judge.ledger(self.state, self.key, b, day, self.rule()):
            rec["nav"].append([day, round(eq, 2), round(b["cash"], 2)])

    def summary(self) -> str:
        """One short paragraph per account, one line per holding."""
        out = []
        for sleeve in KIND:
            with self.using(sleeve):
                b, st, eq = self.book, self.stats(), self.equity()
                today = [t["pnl"] for t in b["trades"] if t["out"].startswith(self.today)]
                lines = [f"【{KIND[sleeve]}】{eq:,.0f} 元　今日 {eq - self.prev_equity():+,.0f}",
                         f"累計 {eq / b['initial'] - 1:+.2%}" + (f"　平倉 {st['n']} 筆　勝率 {st['win_rate']:.0%}" if st["n"] else "　還沒有平倉") + (f"　今日 {len(today)} 筆 {sum(today):+,}" if today else "")]
                for c, p in b["positions"].items():
                    px = self.price(c)
                    lines.append(f"・{p['name']} {c}　{p['shares']:,}股　{p['entry']:g}→{px:g}（{p.get('side', 1) * (px / p['entry'] - 1):+.1%}）　停損 {p['stop']:g}" + ("　待出場" if p["exit"] else ""))
                out.append("\n".join(lines))
        return "\n\n".join(out)

    def status_text(self) -> str:
        head = "🛑 已停機，停損也不會執行" if self.state["stopped"] else "⏸ 暫停買進，停損照常" if self.state["paused"] else "🤖 運作中"
        return Rich(f"{head}（{self.broker.label}）\n報價：{escape(self.quotes.status)}\n\n" + re.sub(r"【(.+?)】", r"<b>【\1】</b>", escape(self.summary())))

    def advice(self) -> str:
        p = self.state["plan"]
        cap = self.cfg["risk"]["exposure"][p["regime"]]
        with self.using("swing"):
            eq = self.equity()
        out = [f"大盤{REGIME[p['regime']]}　加權 {p['index']:,.0f}（{p['index_ret']:+.2%}）"]
        picks = p["picks"][:self.cfg["risk"]["positions"]]
        good = [x for x in picks if not x["veto"]]
        if not good:
            out.append("沒有股票通過條件，空手觀望。")
        elif not cap:
            out += ["<b>建議空手，今天不買。</b>", "轉強觀察：" + "、".join(f"{escape(x['name'])} {x['code']}" for x in good)]
        else:
            out.append(f"持股上限 {cap:.0%}，每週第一個交易日 09:01–10:30 換股")
            for i, x in enumerate(good, 1):
                y = self.fixed_card(x, S.size(eq, eq, x["limit"], self.cfg))
                out += ["", f"<b>{i}. {escape(x['name'])} {x['code']}</b>　{escape(x['cluster'])}", self.card_text(y) if y else f"買 <b>{x['limit']:g}</b>　停損 {x['stop']:g}"]
        if bad := [x for x in picks if x["veto"]]:
            out += ["", "⛔ 不買：" + "、".join(f"{escape(x['name'])}（{escape(x['veto'][:18])}）" for x in bad)]
        return Rich("\n".join(out))

    def stats(self) -> dict:
        ts = self.book["trades"]
        w, l = [t["pnl"] for t in ts if t["pnl"] > 0], [t["pnl"] for t in ts if t["pnl"] <= 0]
        return {"n": len(ts), "win_rate": len(w) / len(ts) if ts else 0, "pnl": sum(w) + sum(l), "pf": round(sum(w) / -sum(l), 2) if sum(l) else None}

    def gate(self) -> dict:
        """Always judged on the swing paper account plus out-of-sample evidence."""
        g, b = self.cfg["go_live"], self.state["books"].get("paper") or new_book(self.cfg)
        eq = pd.Series([b["initial"]] + [e["equity"] for e in b["equity"]], dtype=float)
        mdd = float((1 - eq / eq.cummax()).max())
        r = self.state["research"].get("swing") or {}
        oos, bm = r.get("oos") or {}, r.get("benchmark_0050") or {}
        checks = [
            ("模擬交易天數", f"{len(b['equity'])} / {g['min_days']}", len(b["equity"]) >= g["min_days"]),
            ("已平倉筆數", f"{len(b['trades'])} / {g['min_trades']}", len(b["trades"]) >= g["min_trades"]),
            ("模擬最大回撤", f"{mdd:.1%} / {g['max_drawdown']:.0%}", mdd <= g["max_drawdown"]),
            ("樣本外獲利因子", f"{oos.get('profit_factor') or '—'} / {g['min_backtest_pf']}", (oos.get("profit_factor") or 0) >= g["min_backtest_pf"]),
        ]
        if g["backtest_beats_0050"]:
            checks.append(("樣本外 Sharpe 高於 0050", f"{oos.get('sharpe', '—')} / {bm.get('sharpe', '—')}", bool(oos) and oos["sharpe"] > bm.get("sharpe", 9)))
        return {"checks": [{"label": a, "value": v, "ok": bool(o)} for a, v, o in checks], "passed": all(o for _, _, o in checks)}

    def sync_phone(self) -> None:
        """Watchlist edits made in the app. The newest change per stock wins, whether it came from a phone or Telegram."""
        if time.time() - self._synced < 60:
            return
        self._synced = time.time()
        try:
            got = sync.pull()
            self.state.pop("sync_error", None)
        except Exception as e:
            why = str(e) if isinstance(e, sync.SyncError) else type(e).__name__
            if self.state.get("sync_error") != why and isinstance(e, sync.SyncError):      # say it once, not every minute
                self.log("錯誤", f"⚠️ 手機同步失敗：{why}", True)
            self.state["sync_error"] = why
            return
        if not got:
            return
        self.state["sync_at"] = got.get("at")
        self.sync_risk(got)
        seen, now_ms, changed = self.state.setdefault("watch_at", {}), self.clock().timestamp() * 1000, False
        for c, x in (got.get("watch") or {}).items():
            if not (re.fullmatch(r"\d{4,6}[A-Z]?", str(c)) and isinstance(x, dict) and isinstance(x.get("at"), (int, float))):
                continue
            if not seen.get(c, {"at": 0})["at"] < x["at"] <= now_ms + 300_000:
                continue
            on, cur = bool(x.get("on")), self.state.setdefault("watch", [])
            seen[c] = {"on": on, "at": int(x["at"])}
            if on != (c in cur):
                changed = True
                self.state["watch"] = [*cur, c][:60] if on else [k for k in cur if k != c]
        if changed:
            try:
                self.refresh_watch()
            except Exception as e:
                self.log("錯誤", f"追蹤清單資料更新失敗（{type(e).__name__}），下次盤後重試")

    def sync_risk(self, got: dict) -> None:
        """The one trading setting the app may change: the day-trade loss limit, inside fixed bounds."""
        x = (got.get("settings") or {}).get("day_loss") if isinstance(got.get("settings"), dict) else None
        if not isinstance(x, dict) or not isinstance(x.get("at"), (int, float)) or not self.state.get("day_loss_at", 0) < x["at"] <= self.clock().timestamp() * 1000 + 300_000:
            return
        v = x.get("amount")
        if v is None or (isinstance(v, int) and not isinstance(v, bool)):
            if err := self.set_day_loss(v, x["at"]):
                self.state["day_loss_at"] = x["at"]
                self.log("設定", f"⚠️ App 的當沖停損金額沒有套用：{err}", True)

    def commands(self) -> None:
        self.sync_phone()
        # Update ids are per bot: keeping the old bot's offset would silently drop /stop sent to a new one.
        bot = getattr(self.bot, "id", "")
        if self.state.get("tg_bot", bot) != bot or ("tg_bot" not in self.state and self.state["tg_offset"]):
            self.state["tg_offset"] = 0
        self.state["tg_bot"] = bot
        if self.state.get("menu") != (want := f"{bot}:{','.join(MENU)}") and not self._menu:
            self._menu = True               # one try per run
            if self.bot.menu():
                self.state["menu"] = want
        cmds, self.state["tg_offset"] = self.bot.commands(self.state["tg_offset"])
        late = [a for c in cmds if (a := getattr(c, "at", None)) and self.clock().timestamp() - a > LATE]
        if late:                            # nobody was listening when it was sent (see README, "Telegram")
            self.bot.send(f"📨 收到你 {datetime.fromtimestamp(min(late), self.clock().tzinfo):%m-%d %H:%M} 傳的指令。剛才引擎沒在線上或正在忙，現在處理。")
        if cmds and self.quiet:             # the owner asked, so answer even on a holiday
            self.quiet = False
            try:
                self._run_commands(cmds)
            finally:
                self.quiet = True
        else:
            self._run_commands(cmds)

    def _run_commands(self, cmds: list[str]) -> None:
        for line in cmds:
            c, *args = line.split()
            if c == "/start" and args and args[0].partition("_")[0] in ("watch", "unwatch"):      # button in the app: t.me/<bot>?start=watch_2330
                c, *args = ["/" + args[0].partition("_")[0], *args[0].split("_")[1:]]
            if c in ASK:
                n = sum(len(self.state["books"][self.book_key(s)]["positions"]) for s in KIND)
                self.state["confirm"] = {"cmd": c, "until": self.clock().timestamp() + CONFIRM}
                self.bot.send(f"{ASK[c]}\n目前持股 {n} 檔。\n\n確定要執行請在 10 分鐘內點 /confirm\n不要就不用理會")
                continue
            if c == "/confirm":
                ask = self.state.pop("confirm", None)
                if not ask or (getattr(line, "at", None) or self.clock().timestamp()) > ask["until"]:
                    self.bot.send("沒有等待確認的指令，或已超過 10 分鐘，沒有執行任何動作。")
                    continue
                c = ask["cmd"]
            if c in ("/pause", "/resume"):
                self.state.pop("confirm", None)
            if c == "/pause":
                self.state["paused"] = True
                self.log("指令", "⏸ 已暫停開新倉（停損與平倉照常）。/resume 恢復", True)
            elif c == "/resume":
                self.state["paused"] = self.state["stopped"] = False
                self.log("指令", "▶️ 已恢復自動交易", True)
            elif c == "/stop":
                self.state["stopped"] = True
                n = sum(len(self.state["books"][self.book_key(s)]["positions"]) for s in KIND)
                self.log("指令", "🛑 已停機：不再送出任何委託，直到 /resume。" + (f"\n⚠️ 仍有 {n} 檔持倉，停機期間『不會』自動停損。要先出清請傳 /flat" if n else ""), True)
            elif c == "/review":
                if not self.write_diary("review", self.today):
                    self.bot.send("今日 AI 額度已用完或未設定金鑰，以上為規則版摘要")
            elif c == "/flat":
                self.state["paused"] = True
                for sleeve in KIND:
                    with self.using(sleeve):
                        for x, p in list(self.book["positions"].items()):
                            q = self.q.get(x)
                            sellable = q and q["date"] == self.today and "09:00" <= hm(self.clock()) < "13:25" and not (p["opened"] == self.today and p["shares"] % 1000)
                            if not sellable or not self.sell(x, "緊急煞車"):
                                p["exit"] = p["exit"] or "緊急煞車"
                self.log("指令", "🛑 緊急煞車：已平倉或排入下次開盤平倉，並暫停開新倉", True)
            elif c in ("/status", "/start"):
                self.bot.send(self.status_text())
            elif c == "/risk":
                a = (args or ["?"])[0].replace(",", "")
                if a in ("auto", "自動") or re.fullmatch(r"\d{1,7}", a):
                    if err := self.set_day_loss(int(a) if a.isdigit() else None):
                        self.bot.send(err)
                else:
                    self.bot.send(self.day_risk_text() + "\n\n要改請傳 /risk 3000，恢復自動請傳 /risk auto")
            elif c == "/day":
                self.bot.send(self.day_list_text())
            elif c == "/plan":
                self.bot.send(self.plan_text(args))
            elif c == "/multi":
                self.bot.send(self.multi_text())
            elif c == "/advice":
                self.bot.send(Rich("💡 <b>波段建議</b>\n" + self.advice()) if self.state["plan"] else "尚無計畫")
            elif c in ("/watch", "/unwatch"):
                self.watch_command(args, c == "/watch")
            elif c in ("/scan", "/hot"):
                self.bot.send(self.scan_text())
            elif c == "/trades":
                ts = self.both("trades", KIND)[:10]
                self.bot.send("🧾 最近交易\n" + ("\n".join(f"{t['out'][5:16]} {t['name']} {KIND[t['kind']]} {t['pnl']:+,}（{t['ret']:+.2%}）" for t in ts) or "尚無已平倉交易"))
            else:
                self.bot.send("/status 帳戶　/advice 建議　/trades 紀錄　/scan 全市場與熱門分類\n/watch 代號… 加入追蹤　/unwatch 代號… 移除　/review AI 覆盤\n/day 當沖名單與價位\n/multi 長短線候選與價位\n/plan 追蹤清單價位（/plan 2330 500 用 500 股換算）\n/risk 金額 設定當沖單日最多虧多少\n/pause 暫停買進（停損照常）\n/stop 完全停機，連停損都停（要確認）\n/flat 全部平倉並暫停（要確認）\n/resume 恢復")

    def session(self, publish, deadline: float) -> str:
        """Run until the close. Returns 'handoff' when the host's time limit is near."""
        day = self.today
        if self.closed(day):
            return "holiday"
        if held := self.state.pop("held", None):
            self.bot.send("📬 休市期間的紀錄\n\n" + "\n\n".join(held))
        if not self.is_done(day, "premarket") or not self.state["plan"]:
            try:
                self.make_plan(premarket=True)
                self.mark(day, "premarket")
            except Exception as e:                      # stops must still run without a fresh plan
                if not self.state["plan"]:
                    raise
                self.plan_error = "今日選股計畫更新失敗"
                self.log("錯誤", f"⚠️ {self.plan_error}（{type(e).__name__}），今日只執行停損，不買進", True)
            if not self.plan_error and any((self.state.get(k) or {}).get("asof") != self.state["plan"]["asof"] for k in ("scan", "apex", "multi")) and hm(self.clock()) < "08:45":
                self.make_scan()
                self.make_info()
        if not ((self.state.get("apex") or {}).get("pick") or {}).get("final"):
            try:
                self.refine(final=True)
            except Exception as e:                      # the evening list, or the last overnight round, still stands
                self.log("錯誤", f"⚠️ 當沖定案失敗（{type(e).__name__}），沿用前一輪名單", True)
                self.keep_last_round()
        if not self.is_done(day, "brief"):
            self.mark(day, "brief")
            self.bot.send(Rich(f"🌅 <b>{day[5:]} 盤前</b>\n\n{self.day_list_text()}\n\n📐 <b>其他帳戶今天要買</b>\n{self.other_brief()}\n價位：/advice　/multi　/plan"))
        publish()
        while hm(self.clock()) < "08:59":
            if time.time() > deadline:
                return "handoff"
            self.commands()
            time.sleep(30)
        self.seed_bars()
        last_pub, warned, sent = 0.0, False, set()
        while (t := hm(self.clock())) < "13:32":
            began = time.time()
            if began > deadline:
                return "handoff"
            try:
                self.step()
            except Exception as e:
                msg = f"⚠️ 巡檢例外 {type(e).__name__}: {str(e)[:200]}"
                self.log("錯誤", msg, msg not in sent)
                sent.add(msg)
            dates = {q["date"] for q in self.q.values()}
            if t >= "09:10" and self.today not in dates:
                if dates:
                    self.log("休市", f"📴 {day} 無今日行情，判定休市")
                    self.mark(day, "session", "close", "report")
                    return "holiday"
                if not warned:
                    warned = True
                    self.log("錯誤", "⚠️ 所有報價來源皆失敗，無法監控停損，系統持續重試", True)
            for st in self.cfg["telegram"]["status_times"]:
                if t == st and st not in sent:
                    sent.add(st)
                    self.bot.send(Rich(f"⏱ <b>{t} 盤中</b>\n{self.accounts_brief()}\n持股明細：/status"))
            self.commands()
            if time.time() - last_pub >= self.cfg["feeds"]["publish_seconds"]:
                publish()
                last_pub = time.time()
            time.sleep(max(1, self.cfg["feeds"]["poll_seconds"] - (time.time() - began)))
        self.mark(day, "session")
        self.close()
        return "done"

    def close(self) -> None:
        self.poll()
        q = {c: x for c, x in self.q.items() if x["date"] == self.today}
        if len(q) > len(U.CODES) // 2:
            self.settle(self.today, {c: x["price"] for c, x in q.items()})
            self.mark(self.today, "close")
            self.score_choices()
            self.log("收盤", f"🔔 {self.today} 收盤結算\n\n{self.summary()}\n\n到晚上 9 點前引擎會休息，這段時間傳的指令可能要等半小時以上才會回。", True)

    def settle(self, day: str, closes: dict[str, float]) -> None:
        for sleeve in KIND:
            with self.using(sleeve):
                self.close_day(day, closes, closes.get(U.BENCHMARK))

    def report(self, day: str) -> None:
        if self.closed(day):
            return
        self.make_plan()
        scanned = self.make_scan()
        self.make_info()
        if self.state["plan"]["asof"] >= day and not (self.book["equity"] and self.book["equity"][-1]["date"] >= day):
            # the session host died before the close: settle from official daily bars instead
            self.settle(day, {c: float(d["raw_close"].iloc[-1]) for c, d in self.hist.items() if str(d.index[-1].date()) == day})
        self.mark(day, "report")
        p = self.state["plan"]
        self.bot.send(Rich("\n\n".join([f"🌙 <b>{day[5:]} 盤後</b>\n大盤{REGIME[p['regime']]}　加權 {p['index']:,.0f}（{p['index_ret']:+.2%}）", "💼 <b>帳戶</b>（模擬）\n" + self.accounts_brief(),
                                         self.day_brief() if scanned else "⚠️ 全市場掃描失敗，晚點自動重試", "📐 <b>其他帳戶下一個交易日</b>\n" + self.other_brief(), "細節：/day　/multi　/advice　/scan　/plan　/status\n檢討日記請看 App"])))
        self.write_diary("review", day, notify=False)
        if datetime.fromisoformat(day).weekday() == 4:
            self.weekly()

    def judge_export(self) -> None:
        """Hand the record to the referee once a week. A failure must not touch trading."""
        week = judge.due(self.state, self.clock())
        if not week:
            return
        try:
            if judge.export(self.state, self.cfg):
                self.mark("judge", week)
                self.log("裁判", "⚖️ 本週交易紀錄已加密匯出")
        except Exception as ex:
            self.log("錯誤", f"⚠️ 裁判紀錄匯出失敗：{type(ex).__name__}", True)

    def write_diary(self, kind: str, day: str, notify: bool = True) -> bool:
        """Append a diary entry: LLM text when available, otherwise the rule-based summary."""
        data = {"日期": day, "帳戶": self.summary(), "最近交易": self.both("trades")[:12], "大盤": self.state["plan"].get("regime"),
                "候選": [{k: p[k] for k in ("name", "score", "factors", "veto")} for p in self.state["plan"].get("picks", [])[:5]], "參數": self.params}
        if kind == "strategy":
            data["回測"] = self.state["research"]
        else:
            data["新聞"] = [n["title"] for n in self._news if n["codes"]][:12]
        text = ai.write(kind, data, self.state, self.cfg, self.today)
        title = {"review": "盤後覆盤", "strategy": "策略檢討"}[kind]
        body = text or self.summary()
        self.state["diary"].insert(0, {"date": day, "kind": title, "ai": bool(text), "text": body})
        del self.state["diary"][120:]
        self.log("日記", f"📔 {title}（{'AI' if text else '規則版'}）\n{body}", notify)
        return bool(text)

    def weekly(self) -> None:
        g = self.gate()
        lines = [f"{'✅' if c['ok'] else '❌'} {c['label']}：{c['value']}" for c in g["checks"]]
        self.log("週報", "📊 每週檢討與實盤門檻\n" + "\n".join(lines) + ("\n\n全部通過，可考慮小額實盤。" if g["passed"] else "\n\n尚未達標，維持模擬。"), True)

    def research(self) -> None:
        """Twice-weekly walk-forward: refresh evidence and re-select parameters by rule."""
        hist = feeds.history([U.INDEX, U.BENCHMARK, *U.CODES, *U.ANCHORS], self.cfg["feeds"]["history_range"])
        p = S.make_panel(hist)
        wf = B.walk_forward(p, self.cfg, hist[U.BENCHMARK]["close"] if U.BENCHMARK in hist else None)
        intra = {c: feeds.intraday_bars(r, False) for c, r in feeds._pool([U.BENCHMARK, *U.CODES], lambda c: feeds.yahoo_chart(c, "60d", "5m")) if r}
        dt = B.apex_test(intra, hist, self.cfg)
        old, self.state["params"] = self.params, wf["params"]
        looked = 1                          # the day-trade test, plus every grid combination, all count as tries
        for v in self.cfg["strategy"]["grid"].values():
            looked *= len(v)
        J = self.state.setdefault("judge", {})
        J["trials"] = J.get("trials", 0) + looked + 1
        self.state["research"] = {"swing": {k: wf[k] for k in ("oos", "benchmark_0050", "equal_weight_universe", "period")},
                                  "daytrade": {k: v for k, v in dt.items() if k != "log"}, "at": self.clock().strftime("%Y-%m-%d %H:%M")}
        store.write("backtest", {"swing": wf, "daytrade": dt, "at": self.state["research"]["at"]})
        o, b0 = wf["oos"], wf["benchmark_0050"]
        self.log("研究", f"🧪 策略檢討回測（樣本外 {wf['period'][0]}～{wf['period'][1]}）\n波段：年化 {o['cagr']:.1%}｜Sharpe {o['sharpe']}｜回撤 {o['max_drawdown']:.1%}｜勝率 {o['win_rate']:.0%}\n"
                 f"0050：年化 {b0['cagr']:.1%}｜Sharpe {b0['sharpe']}｜回撤 {b0['max_drawdown']:.1%}\n當沖（{dt['days']} 日）：{dt['trades']} 筆｜每筆淨利 {dt['avg_ret']:+.2%}｜t={dt['t_stat']}\n"
                 f"參數 {'沿用' if old == wf['params'] else '更新為'} {wf['params']}", True)
        self.write_diary("strategy", self.today, notify=False)

    # ---- output for the app ----
    def prev_equity(self) -> float:
        """Previous close: overnight gaps must count toward today's result and the daily loss halt."""
        closed = [e for e in self.book["equity"] if e["date"] < self.today]
        return closed[-1]["equity"] if closed else self.book["initial"]

    def account(self) -> dict:
        b, eq = self.book, self.equity()
        return {"equity": round(eq), "initial": b["initial"], "cash": round(b["cash"]), "unsettled": sum(s["amount"] for s in b["settle"] if s["due"] > self.today),
                "exposure": round(1 - b["cash"] / eq, 4) if eq else 0, "drawdown": round(self.drawdown(), 4), "stats": self.stats(), "curve": b["equity"][-250:],
                "today": round(eq - self.prev_equity())}

    def dashboard(self) -> dict:
        plan, acc, pos = self.state["plan"], {}, []
        for sleeve in KIND:
            with self.using(sleeve):
                acc[sleeve] = self.account()
                pos += [{**p, "price": self.price(c), "pnl": round(self.worth(p, self.price(c)) - p["cost"] - (self.exit_cost(p, self.price(c)) if sleeve == "daytrade" else
                         p["shares"] * self.price(c) * (self.cfg["fees"]["rate"] * self.cfg["fees"]["discount"] + self.cfg["fees"]["tax_swing"])))} for c, p in self.book["positions"].items()]
        with self.using("swing"):
            eq = self.equity()
        picks = [{**p, "shares": (n := S.size(eq, eq, p["close"], self.cfg)), "amount": round(n * p["close"]), "plan": self.fixed_card(p, n)} for p in plan.get("picks", [])]
        sc, ms = self.state.get("scan") or {}, self.state.get("multi") or {}
        with self.using("scan"):
            seq = self.equity()
        lab = {k: {"account": acc.pop(k), "positions": [p for p in pos if p["kind"] == k], "trades": self.both("trades", (k,))[:200], "fills": self.both("fills", (k,))[:200]} for k in PAPER}
        watch = [{**{k: v for k, v in r.items() if k != "lv"}, "close": (r.get("lv") or {}).get("close"), "plans": self.price_cards(r["code"], r.get("lv"))} for r in self.state.get("watch_rows", [])]
        need = {*U.CODES, *self.extra_codes()}
        board = {c: q for c, q in self.info.get("emerging", {}).items() if c in need}
        return {
            "chips": {c: {"institutional": x, "margin": self.info.get("margin", {}).get(c), "whale": self.info.get("whale", {}).get(c), "top_buy": [], "top_sell": []} for c, x in self.info.get("chips", {}).items() if c in need},
            "fundamentals": {c: x for c, x in self.info.get("fundamentals", {}).items() if c in need}, "info_at": self.info.get("at"),
            "daytrade_watch": self.day_watch(), "day_pick": {k: v for k, v in ((self.state.get("apex") or {}).get("pick") or {}).items() if k != "ts"}, "watchlist": watch, "graph": I.graph(self.state.get("watch_rows", [])),
            "updated": self.clock().strftime("%Y-%m-%d %H:%M:%S"), "mode": self.mode, "broker": self.broker.label, "feed": self.quotes.status, "health": self.health(), "next": self.next_event(),
            "paused": self.state["paused"], "stopped": self.state["stopped"], "blocked": self.blocked(), "accounts": acc, "positions": [p for p in pos if p["kind"] not in PAPER],
            "trades": self.both("trades")[:200], "fills": self.both("fills")[:200], "gate": self.gate(), "diary": self.state["diary"][:60], "ai_usage": self.state.get("ai_usage"),
            "plan": {**{k: v for k, v in plan.items() if k != "rank"}, "picks": picks}, "rank": [{k: v for k, v in r.items() if k not in ("avg_volume", "turnover")} for r in plan.get("rank", [])],
            "quotes": {c: {k: q.get(k) for k in ("name", "price", "prev", "open", "high", "low", "volume", "asks", "bids", "limit_up", "limit_down", "date", "ts", "source")} for c, q in (board | self.q | self.index_quotes()).items()},
            "index_night": (self.index_quotes().get("TXF") or {}).get("night"), "bot": self.state.get("bot_name"), "watch_at": self.state.get("watch_at", {}), "sync": {"at": self.state.get("sync_at"), "error": self.state.get("sync_error")},
            "scan": {**{k: v for k, v in sc.items() if k != "rank"}, **lab["scan"], "picks": [{**r, "plan": self.fixed_card(r, S.size(seq, seq, r["limit"], self.cfg))} for r in sc.get("picks", [])]},
            "multi": {**{k: v for k, v in ms.items() if k != "held"}, **lab["multi"], "picks": [{**r, "plan": self.card({k: r[k] for k in ("limit", "stop", "target", "win", "loss", "rr", "gap")}, r["horizon"])} for r in ms.get("picks", [])]},
            "day_risk": self.day_risk(), "news": self._news, "journal": self.state["journal"][:200], "risk": self.cfg["risk"], "params": self.params,
        }
