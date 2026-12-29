"""Autonomous engine: plan -> trade session -> close -> report -> weekly research."""
from __future__ import annotations

import re
import time
from contextlib import contextmanager
from datetime import datetime, timedelta

import pandas as pd

from . import ai, backtest as B, broker as BK, feeds, judge, news, store, strategy as S, sync, themes, universe as U
from . import info as I
from .market import add_business_days, fee, floor_tick, hm, now, tax
from .telegram import Bot

TAIEX = "t00"
KIND = {"swing": "波段", "daytrade": "當沖", "scan": "全市場"}     # scan last: its failures must not delay the others
SUFFIX = {"swing": "", "daytrade": "_dt"}
REGIME = {"bull": "多頭", "neutral": "震盪", "bear": "空頭"}


def new_book(cfg: dict, sleeve: str = "swing") -> dict:
    c = cfg["account"][{"daytrade": "daytrade_cash", "scan": "scan_cash"}.get(sleeve, "initial_cash")]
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
        return "paper_scan" if sleeve == "scan" else self.mode + SUFFIX[sleeve]

    @property
    def desk(self):
        """The full-market sleeve is an experiment and never reaches a real broker, whatever the mode."""
        return self.paper if self.sleeve == "scan" else self.broker

    @property
    def source(self) -> dict:
        return self.state.get("scan") or {} if self.sleeve == "scan" else self.state["plan"]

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

    def equity(self) -> float:
        return self.book["cash"] + sum(p["shares"] * self.price(c) for c, p in self.book["positions"].items())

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
        self._news = news.fetch()
        imp = news.impacts(self._news)
        inst = feeds.institutional()
        for p in self.state["plan"]["rank"]:
            p["news"], p["inst"] = imp.get(p["code"], 0), inst.get(p["code"])
        picks = [p for p in self.state["plan"]["rank"] if p["setup"]][:self.cfg["risk"]["positions"] * 2]
        self._news = (self._news + [n for n in news.fetch([p["name"] for p in picks]) if n["title"] not in {x["title"] for x in self._news}])[:80] if picks else self._news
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
        held = self.state["books"]["paper_scan"]["positions"]
        listed, bad = feeds.listing(), feeds.restricted(self.today)
        codes = [c for c, x in listed.items() if x["value"] >= sc["min_turnover"] * sc["prefilter"] or c in held]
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
        self.hist = {**hist, **self.hist}       # report() may have to settle from these closes
        self.write_charts(hist, [*held, *[r["code"] for r in picks]])
        self.log("掃描", f"全市場 {len(listed)} 檔，{len(rows)} 檔達成交門檻，{len(picks)} 檔入選")

    def scan_text(self) -> str:
        s = self.state.get("scan")
        if not s:
            return "尚未完成全市場掃描"
        out = [f"🔎 全市場掃描 {s['asof']}：{s['listed']} 檔中 {s['scored']} 檔成交量足夠", "", "🔥 近期熱門分類（依漲幅與資金流入排名）"]
        for h in s["hot"][:6]:
            out.append(f"・{h['name']}　近5日 {h['ret5']:+.1%}｜近20日 {h['ret20']:+.1%}｜量能 {h['flow']:.1f} 倍\n   {'、'.join(x['name'] + x['code'] for x in h['top'][:3])}")
        out += ["", "大類：" + "｜".join(f"{g['name']} {g['ret20']:+.1%}" for g in s["groups"]), "", "👀 觀察帳戶入選（模擬，規則未通過回測，不是買進建議）"]
        out += [f"{'⛔' if r['veto'] else '・'} {r['name']}({r['code']}) {r['cluster']}｜分數 {r['score']:g}" + (f"｜{r['veto']}" if r["veto"] else "")
                for r in s["picks"][:self.cfg["risk"]["positions"]]] or ["沒有股票符合條件"]
        return "\n".join(out)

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
            rank.append({"code": c, "name": U.NAMES[c], "cluster": U.CLUSTER_OF[c], "close": round(px, 2), "atr": round(atr, 3), "ma60": round(float(f["ma60"][c].iloc[-1]), 2),
                         "score": round(float(f["score"][c].iloc[-1]), 1), "setup": bool(setup[c].iloc[-1]),
                         "factors": {k: round(float(f[k][c].iloc[-1])) for k in st["weights"]},
                         "avg_volume": float(p.volume[c].iloc[-20:].mean()), "turnover": float(f["turnover"][c].iloc[-1]),
                         "limit": floor_tick(px + self.cfg["risk"]["gap_atr_multiple"] * atr), "stop": floor_tick(stop)})
        rank.sort(key=lambda x: -x["score"])
        self.state["plan"] = {"asof": str(p.index.index[-1].date()), "regime": reg.iloc[-1], "index": round(float(p.index.iloc[-1]), 2),
                              "index_ret": round(float(p.index.iloc[-1] / p.index.iloc[-2] - 1), 4), "rank": rank, "picks": [],
                              "anchors": {a: round(float(hist[a]["close"].iloc[-1] / hist[a]["close"].iloc[-2] - 1), 4) for a in U.ANCHORS if a in hist and len(hist[a]) > 1}}
        self.hist = hist
        rnd = lambda s: [round(float(x), 2) for x in s]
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
        return list(dict.fromkeys([TAIEX, U.BENCHMARK, *U.CODES, *[c for c in self.extra_codes() if c not in board]]))

    def extra_codes(self) -> list[str]:
        """Stocks outside the core universe that the app still needs prices and charts for."""
        return list(dict.fromkeys([*self.state["books"]["paper_scan"]["positions"], *[p["code"] for p in (self.state.get("scan") or {}).get("picks", [])],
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
                         "ret5": ret(5), "ret20": ret(20), "score": r.get("score"), "restricted": r.get("veto")})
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
        if late > len(codes) // 2 and self.clock().timestamp() - self._outage > 600:
            self._outage = self.clock().timestamp()
            self.log("風控", "即時報價中斷，恢復前不依價格買賣")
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
        codes = [c for c in self.day_candidates() if not (self.bars.get(c) and self.bars[c][0]["d"] == self.today)]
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
        self.announce("buy", code, f"📡 訊號觸發：{KIND[kind]}買進 {name}({code}) 現價 {q['price']:g}\n理由：{why}",
                      f"📤 送出委託：買進 {name}({code}) {n:,} 股，限價 {limit:g}，停損 {stop:g} [{self.desk.label}]")
        judge.ledger(self.state, self.key, b, self.today)
        sent = self.clock()
        n, px = self.desk.execute("buy", code, n, q, limit)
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
        self.log("買進", f"🔴 {KIND[kind]}買進 {name}({code})\n{n:,} 股 @ {px:g}，成本 NT${cost:,.0f}\n停損 {stop:g}"
                 + (f"｜目標 {target:.2f}" if target else "") + f"\n理由：{why}\n[{self.desk.label}｜{q['source']}]", True)
        return True

    def sell(self, code: str, why: str) -> bool:
        p, q = self.book["positions"][code], self.q[code]
        self.announce("sell", code, f"📡 訊號觸發：{KIND[p['kind']]}賣出 {p['name']}({code}) 現價 {q['price']:g}\n原因：{why}",
                      f"📤 送出委託：賣出 {p['name']}({code}) {p['shares']:,} 股 [{self.desk.label}]")
        sent = self.clock()
        n, px = self.desk.execute("sell", code, p["shares"], q)
        if not n:
            return False
        b, amt = self.book, n * px
        same_day = p["opened"] == self.today
        net = amt - fee(amt, self.cfg) - tax(amt, self.cfg, "daytrade" if same_day else "swing")
        cost = p["cost"] * n / p["shares"]
        pnl = net - cost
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
        self.log("賣出", f"{'🎉' if pnl > 0 else '🟢'} {KIND[p['kind']]}賣出 {p['name']}({code})\n{n:,} 股 @ {px:g}（進價 {p['entry']:g}）\n"
                 f"淨損益 NT${pnl:+,.0f}（{pnl / cost:+.2%}，已扣稅費）\n原因：{why}\n[{self.desk.label}｜{q['source']}]", True)
        return True

    def announce(self, side: str, code: str, signal: str, order: str) -> None:
        """Push signal and order once per side/code/day; retries of an unfilled order stay silent."""
        sent, key = self.book["day"].setdefault("sent", []), f"{side}{code}"
        if key not in sent:
            sent.append(key)
            loud = self.sleeve != "scan"        # the experiment only reports fills, to keep the chat readable
            self.log("訊號", signal, loud)
            self.log("委託", order, loud)

    def blocked(self) -> str | None:
        d = self.book["day"]
        scan = self.sleeve == "scan"
        stale = "全市場名單未更新" if scan and self.source.get("asof") != self.state["plan"].get("asof") else None
        return ((not scan and self.broker_error) or stale or ("已停機 /stop" if self.state["stopped"] else None) or ("使用者暫停" if self.state["paused"] else None)
                or (self.book["halt"] and f"回撤熔斷，剩 {self.book['halt']} 個交易日") or self.plan_error or (d.get("halted") and "單日虧損上限") or None)

    def day_candidates(self) -> list[str]:
        d = self.cfg["daytrade"]
        if not d["enabled"]:
            return []
        with self.using("daytrade"):
            lot = self.equity() * d["position_pct"] / 1000
        return [p["code"] for p in self.state["plan"].get("rank", []) if self.cfg["strategy"]["min_price"] <= p["close"] <= lot
                and p["turnover"] >= self.cfg["strategy"]["min_turnover"]][:25]

    @contextmanager
    def shield(self):
        """An error in the experimental sleeve must not interrupt the main accounts."""
        try:
            yield
        except Exception as e:
            if self.sleeve != "scan":
                raise
            msg = f"⚠️ 全市場帳戶例外 {type(e).__name__}: {str(e)[:120]}"
            if not any(j["text"] == msg and j["t"].startswith(self.today) for j in self.state["journal"]):
                self.log("錯誤", msg)

    # ---- one decision step ----
    def step(self) -> None:
        self.poll()
        t = hm(self.clock())
        if not any(q["date"] == self.today for q in self.q.values()):
            return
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
                if not d["halted"] and self.equity() < d["start"] * (1 - self.cfg["risk"]["daily_loss_halt"]):
                    d["halted"] = True
                    self.log("風控", f"🛑 {KIND[sleeve]}帳戶觸及單日虧損上限，今日停止開新倉（既有持倉照常停損）", True)
                self.manage_exits(t)
                if sleeve != "daytrade" and "09:01" <= t <= "10:30":
                    self.swing_entries()
                elif sleeve == "daytrade" and "09:15" <= t < "13:00":
                    self.day_entries()

    def open_day(self) -> None:
        b, plan, src = self.book, self.state["plan"], self.source
        for c, p in b["positions"].items():     # ex-dividend: rebase stops and credit the value
            q, last = self.q.get(c), b["last_close"].get(c)
            if q and q["date"] == self.today and last and b.get("last_close_date") == plan.get("asof") and 0.5 < q["prev"] / last < 0.9995:
                k = q["prev"] / last
                credit = p["shares"] * (last - q["prev"])
                b["cash"] += credit
                p["cost"] -= credit
                for key in ("entry", "stop", "initial_stop", "atr"):
                    p[key] = round(p[key] * k, 3)
                self.log("除權息", f"💰 {p['name']}({c}) 除權息參考價 {q['prev']:g}，入帳約 NT${credit:,.0f}，停損線同步調整", True)
        if self.sleeve != "daytrade" and not self.plan_error and src.get("asof") == plan["asof"]:
            rank = {r["code"]: r for r in src["rank"]}
            weekly = b["week"] != self.period()
            for c, p in b["positions"].items():
                if r := rank.get(c):
                    p["exit"] = p["exit"] or S.exit_reason(r["close"], r["ma60"], r["score"], plan["regime"], weekly, self.params)
        b["day"] = {"date": self.today, "start": self.prev_equity(), "halted": False, "dt": 0}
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
                if p["opened"] != self.today:
                    why = "當沖留倉補平"
                elif px <= p["stop"]:
                    why = "當沖停損"
                elif px >= p["target"]:
                    why = "當沖停利"
                elif t >= self.cfg["daytrade"]["flat_time"]:
                    why = "收盤前平倉"
            elif p["opened"] == self.today and p["shares"] % 1000:
                if px <= p["stop"] and not p["exit"]:      # odd lots cannot be day-traded in Taiwan
                    p["exit"] = "停損（零股不得當沖，次日出場）"
                    self.log("風控", f"⚠️ {p['name']}({c}) 跌破停損 {p['stop']:g}，零股依規定明日開盤出場", True)
            elif p["exit"]:
                why = p["exit"]
            elif px <= p["stop"]:
                why = "停損"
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

    def day_allowed(self) -> bool:
        """Real money never trades the intraday sleeve until its own backtest shows an edge."""
        r = (self.state["research"].get("daytrade") or {})
        return not self.broker.live or (r.get("avg_ret", 0) > 0 and r.get("t_stat", 0) >= 2)

    def day_entries(self) -> None:
        d, b = self.cfg["daytrade"], self.book
        if b["day"]["dt"] >= d["max_trades_per_day"] or not self.day_allowed():
            return
        meta = {p["code"]: p for p in self.state["plan"].get("rank", [])}
        slot = self.clock()
        cur = f"{slot.hour:02d}:{slot.minute // 5 * 5:02d}"
        for c in self.day_candidates():
            q = self.fresh(c, "daytrade")
            done = [x for x in self.bars.get(c, []) if x["d"] == self.today and x["t"] < cur]
            if not q or c in b["positions"] or b["stopped_out"].get(c) == self.today or not done or done[0]["t"] > "09:00":
                continue
            sig = S.orb_signal(done, q["prev"], meta[c]["avg_volume"], d)
            if not sig:
                continue
            lots = int(min(self.equity() * d["position_pct"], b["cash"] * 0.99) // (q["price"] * 1000))
            risk_lots = int(self.equity() * d["risk_per_trade"] // max(1e-9, (sig["entry"] - sig["stop"]) * 1000))
            n = min(lots, risk_lots)
            if n and self.buy(c, "daytrade", floor_tick(sig["stop"]), floor_tick(sig["entry"] * 1.005), "帶量突破後拉回均價線附近，止跌回升", meta[c]["atr"], n * 1000, sig["target"]):
                b["day"]["dt"] += 1
                return

    def day_watch(self) -> list[dict]:
        """What the intraday rules see right now, one row per candidate, so the app can show why nothing was bought."""
        with self.using("daytrade"):
            b = self.book
        d, now = self.cfg["daytrade"], hm(self.clock())
        meta, rows = {p["code"]: p for p in self.state["plan"].get("rank", [])}, []
        slot = self.clock()
        cur = f"{slot.hour:02d}:{slot.minute // 5 * 5:02d}"
        for c in self.day_candidates():
            q = self.q.get(c)
            done = [x for x in self.bars.get(c, []) if x["d"] == self.today and x["t"] < cur]
            s = S.orb_state(done, q["prev"], meta[c]["avg_volume"], d) if q else None
            status = ("持有中" if c in b["positions"] else "今日已停損" if b["stopped_out"].get(c) == self.today else "等待開盤資料" if not s else
                      "建立開盤區間" if not s["ready"] else "已過進場時間" if now > d["last_entry"] else "未突破" if not s["broke"] else
                      "突破但低於均價線" if s["broke"] == "below_vwap" else "突破但量不足" if s["broke"] == "low_volume" else
                      "突破，等待拉回" if s["entry_at"] is None else "突破成立，已拉回")
            rows.append({"code": c, "name": meta[c]["name"], "status": status, "need_pace": d["volume_pace"],
                         **({k: round(s[k], 2) for k in ("range_high", "range_low", "vwap", "pace")} | {"bar": s["t"]} if s else {})})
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
        eq = b["cash"] + sum(p["shares"] * b["last_close"].get(c, p["entry"]) for c, p in b["positions"].items())
        if b["day"].get("tried") and b["day"]["date"] == day:
            b["week"] = self.period()
        if S.update_fuse(b, eq, self.cfg["risk"]):
            self.log("風控", f"🛑 {KIND[self.sleeve]}帳戶回撤達 {self.cfg['risk']['dd_halt']:.0%}，熔斷停止買進 {b['halt']} 個交易日", True)
        b["equity"].append({"date": day, "equity": round(eq), "bench": bench})
        if rec := judge.ledger(self.state, self.key, b, day):
            rec["nav"].append([day, round(eq, 2), round(b["cash"], 2)])

    def summary(self) -> str:
        lines = []
        for sleeve in KIND:
            with self.using(sleeve):
                b, st = self.book, self.stats()
                prev = self.prev_equity()
                eq = self.equity()
                lines.append(f"【{KIND[sleeve]}{'觀察' if sleeve != 'swing' else ''}帳戶】NT${eq:,.0f}｜今日 {eq - prev:+,.0f}（{eq / prev - 1:+.2%}）｜累計 {eq / b['initial'] - 1:+.2%}")
                today = [t["pnl"] for t in b["trades"] if t["out"].startswith(self.today)]
                lines.append(f"　已平倉 {st['n']} 筆｜勝率 {st['win_rate']:.0%}｜獲利因子 {st['pf'] or '—'}" + (f"｜今日 {len(today)} 筆 {sum(today):+,}" if today else ""))
                for c, p in b["positions"].items():
                    px = self.price(c)
                    lines.append(f"　・{p['name']}({c}) {p['shares']:,}股 {p['entry']:g}→{px:g}（{px / p['entry'] - 1:+.1%}）停損 {p['stop']:g}" + (f"｜待出場：{p['exit']}" if p["exit"] else ""))
        return "\n".join(lines)

    def advice(self) -> str:
        p = self.state["plan"]
        cap = self.cfg["risk"]["exposure"][p["regime"]]
        out = [f"大盤{REGIME[p['regime']]}（加權 {p['index']:,.0f}，{p['index_ret']:+.2%}），建議持股上限 {cap:.0%}", "換股時點：每週第一個交易日 09:01–10:30；其他日子只做出場。"]
        if not cap:
            out.append("大盤偏空，建議空手。以下只是轉強觀察名單，現在不買。")
        if not p["picks"]:
            out.append("沒有股票通過趨勢與流動性條件，建議空手觀望。")
        for x in p["picks"][:self.cfg["risk"]["positions"]]:
            out.append(f"{'⛔' if x['veto'] else '✅' if cap else '👀'} {x['name']}({x['code']}) 分數 {x['score']}｜{x['cluster']}\n   "
                       + (f"否決：{x['veto']}" if x["veto"] else f"買進上限 {x['limit']:g}｜停損 {x['stop']:g}"))
        return "\n".join(out)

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

    def commands(self) -> None:
        self.sync_phone()
        # Update ids are per bot: keeping the old bot's offset would silently drop /stop sent to a new one.
        bot = getattr(self.bot, "id", "")
        if self.state.get("tg_bot", bot) != bot or ("tg_bot" not in self.state and self.state["tg_offset"]):
            self.state["tg_offset"] = 0
        self.state["tg_bot"] = bot
        cmds, self.state["tg_offset"] = self.bot.commands(self.state["tg_offset"])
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
                self.bot.send(f"🤖 {self.broker.label}{'（暫停中）' if self.state['paused'] else ''}｜{self.quotes.status}\n{self.summary()}")
            elif c == "/advice":
                self.bot.send("💡 投資建議\n" + self.advice() if self.state["plan"] else "尚無計畫")
            elif c in ("/watch", "/unwatch"):
                self.watch_command(args, c == "/watch")
            elif c in ("/scan", "/hot"):
                self.bot.send(self.scan_text())
            elif c == "/trades":
                ts = self.both("trades", KIND)[:10]
                self.bot.send("🧾 最近交易\n" + ("\n".join(f"{t['out'][5:16]} {t['name']} {KIND[t['kind']]} {t['pnl']:+,}（{t['ret']:+.2%}）" for t in ts) or "尚無已平倉交易"))
            else:
                self.bot.send("/status 帳戶　/advice 建議　/trades 紀錄　/scan 全市場與熱門分類\n/watch 代號… 加入追蹤　/unwatch 代號… 移除　/review AI 覆盤\n/pause 暫停買進（停損照常）\n/stop 完全停機（不送任何單）\n/flat 全部平倉並暫停\n/resume 恢復")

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
            self.bot.send(f"🌅 {day} 盤前計畫\n{self.advice()}\n\n以上為模型輸出，非投資顧問建議。")
            if not self.plan_error and (self.state.get("scan") or {}).get("asof") != self.state["plan"]["asof"] and hm(self.clock()) < "08:45":
                self.make_scan()
                self.make_info()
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
                    self.bot.send(f"⏱ {t} 盤中回報\n{self.summary()}")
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
            self.log("收盤", f"🔔 {self.today} 收盤結算\n{self.summary()}", True)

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
        self.bot.send(f"🌙 {day} 盤後報告與次日建議\n{self.advice()}\n\n帳戶\n{self.summary()}\n\n以上為模型輸出，非投資顧問建議。")
        if scanned:
            self.bot.send(self.scan_text())
        self.write_diary("review", day)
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

    def write_diary(self, kind: str, day: str) -> bool:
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
        self.log("日記", f"📔 {title}（{'AI' if text else '規則版'}）\n{body}", True)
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
        intra = {c: feeds.intraday_bars(r, False) for c, r in feeds._pool(U.CODES, lambda c: feeds.yahoo_chart(c, "60d", "5m")) if r}
        dt = B.day_trade_test(intra, hist, self.cfg)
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
        self.write_diary("strategy", self.today)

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
                pos += [{**p, "price": self.price(c), "pnl": round(p["shares"] * self.price(c) * (1 - self.cfg["fees"]["rate"] * self.cfg["fees"]["discount"]
                         - self.cfg["fees"]["tax_daytrade" if sleeve == "daytrade" else "tax_swing"]) - p["cost"])} for c, p in self.book["positions"].items()]
        with self.using("swing"):
            eq = self.equity()
        picks = [{**p, "shares": (n := S.size(eq, eq, p["close"], self.cfg)), "amount": round(n * p["close"])} for p in plan.get("picks", [])]
        need = {*U.CODES, *self.extra_codes()}
        board = {c: q for c, q in self.info.get("emerging", {}).items() if c in need}
        return {
            "chips": {c: {"institutional": x, "margin": self.info.get("margin", {}).get(c), "whale": self.info.get("whale", {}).get(c), "top_buy": [], "top_sell": []} for c, x in self.info.get("chips", {}).items() if c in need},
            "fundamentals": {c: x for c, x in self.info.get("fundamentals", {}).items() if c in need}, "info_at": self.info.get("at"),
            "daytrade_watch": self.day_watch(), "watchlist": self.state.get("watch_rows", []), "graph": I.graph(self.state.get("watch_rows", [])),
            "updated": self.clock().strftime("%Y-%m-%d %H:%M:%S"), "mode": self.mode, "broker": self.broker.label, "feed": self.quotes.status,
            "paused": self.state["paused"], "stopped": self.state["stopped"], "blocked": self.blocked(), "accounts": acc, "positions": [p for p in pos if p["kind"] != "scan"],
            "trades": self.both("trades")[:200], "fills": self.both("fills")[:200], "gate": self.gate(), "diary": self.state["diary"][:60], "ai_usage": self.state.get("ai_usage"),
            "plan": {**{k: v for k, v in plan.items() if k != "rank"}, "picks": picks}, "rank": [{k: v for k, v in r.items() if k not in ("avg_volume", "turnover")} for r in plan.get("rank", [])],
            "quotes": {c: {k: q.get(k) for k in ("name", "price", "prev", "open", "high", "low", "volume", "asks", "bids", "limit_up", "limit_down", "date", "ts", "source")} for c, q in (board | self.q | self.index_quotes()).items()},
            "index_night": (self.index_quotes().get("TXF") or {}).get("night"), "bot": self.state.get("bot_name"), "watch_at": self.state.get("watch_at", {}), "sync": {"at": self.state.get("sync_at"), "error": self.state.get("sync_error")},
            "scan": {**{k: v for k, v in (self.state.get("scan") or {}).items() if k != "rank"}, "account": acc.pop("scan"), "positions": [p for p in pos if p["kind"] == "scan"],
                     "trades": self.both("trades", ("scan",))[:200], "fills": self.both("fills", ("scan",))[:200]},
            "news": self._news, "journal": self.state["journal"][:200], "risk": self.cfg["risk"], "params": self.params,
        }
