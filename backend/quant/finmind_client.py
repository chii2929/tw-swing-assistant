"""FinMind v4 REST + Yahoo global market client (free-tier compatible, rules 1-5)."""
from __future__ import annotations

import re
import time
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Optional

import httpx
import pandas as pd

from .config import Config
from .global_market import GlobalMarketInput
from .indicators import adjust_prices, atr

FINMIND_URL = "https://api.finmindtrade.com/api/v4/data"
TWSE_OPEN_URL = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL"
TPEX_OPEN_URL = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes"
EQUITY_CODE_RE = re.compile(r"^\d{4}$")
INVERSE_CODE_RE = re.compile(r"^\d{4,5}R$", re.IGNORECASE)


def is_etf_code(code: str) -> bool:
    c = str(code).strip().upper()
    return c.startswith("00")


def is_inverse_etf(code: str, name: str = "") -> bool:
    c = str(code).strip().upper()
    return bool(INVERSE_CODE_RE.match(c)) or ("反1" in name) or ("反一" in name)

# Curated TW50 + Mid100 + high-turnover swing universe (fits comfortably within FinMind free 600 req/hr)
PRIORITY_SWING_CODES = [
    "2330", "2317", "2454", "2308", "2382", "2303", "3711", "2881", "2882", "2891",
    "3231", "2357", "2345", "3017", "3661", "3037", "2379", "3034", "2408", "2327",
    "6669", "2376", "2356", "2301", "2395", "3008", "3443", "3533", "6415", "5269",
    "2603", "2609", "2615", "2618", "2610", "1519", "1513", "1503", "1504", "1605",
    "2002", "1101", "1301", "1303", "2912", "1216", "2207", "2105", "9910", "9921",
    "4938", "4958", "6239", "6285", "3044", "2368", "2383", "6274", "8046", "3189",
    "2449", "3702", "2347", "2324", "2353", "2409", "3481", "6176", "8069", "3529",
    "6446", "6472", "1795", "4743", "6505", "2886", "2884", "2885", "2892", "5880",
    "6690", "3029", "6214", "2453",
]


@dataclass
class LiveUniverse:
    prices: dict[str, pd.DataFrame]
    inst: dict[str, pd.DataFrame]
    revenue_yoy: dict[str, float]
    industry: dict[str, str]
    names: dict[str, str]
    index: pd.DataFrame
    revenue_yoy_series: dict[str, pd.Series] = field(default_factory=dict)
    market_type: dict[str, str] = field(default_factory=dict)
    stock_directory: dict[str, list[str]] = field(default_factory=dict)
    etf_prices: dict[str, float] = field(default_factory=lambda: {"006208": 114.55, "00631L": 238.40})
    dispositions: set[str] = field(default_factory=set)
    ex_div_soon: set[str] = field(default_factory=set)
    news_scenarios: dict[str, str] = field(default_factory=dict)
    global_market: GlobalMarketInput = field(default_factory=GlobalMarketInput)
    whale_holdings: dict[str, pd.DataFrame] = field(default_factory=dict)
    odd_lot_prices: dict[str, dict] = field(default_factory=dict)
    market_daily_quotes: dict[str, dict] = field(default_factory=dict)


def finmind_get(
    dataset: str,
    start_date: str = "",
    end_date: str = "",
    data_id: str = "",
    token: str = "",
    client: Optional[httpx.Client] = None,
) -> pd.DataFrame:
    params: dict[str, str] = {"dataset": dataset}
    if start_date:
        params["start_date"] = start_date
    if end_date:
        params["end_date"] = end_date
    if data_id:
        params["data_id"] = data_id
    headers = {"Authorization": f"Bearer {token}"} if token else {}

    own = client is None
    http = client or httpx.Client(timeout=30.0)
    try:
        for attempt in range(1, 4):
            try:
                resp = http.get(FINMIND_URL, params=params, headers=headers)
                if resp.status_code in (402, 429):
                    return pd.DataFrame()
                if resp.status_code >= 500 and attempt < 3:
                    time.sleep(1.5 * attempt)
                    continue
                resp.raise_for_status()
                payload = resp.json()
                rows = payload.get("data") or []
                return pd.DataFrame(rows)
            except (httpx.TimeoutException, httpx.TransportError):
                if attempt < 3:
                    time.sleep(1.5 * attempt)
                    continue
                return pd.DataFrame()
        return pd.DataFrame()
    finally:
        if own:
            http.close()


def compute_announced_revenue_yoy(rev_df: pd.DataFrame, as_of: str) -> Optional[float]:
    """Compute latest monthly revenue YoY strictly respecting announcement date (rule 3).

    In Taiwan, month (Y, M) revenue is legally announced by the 10th of month M+1.
    Records whose announcement cutoff is > as_of are ignored to prevent lookahead.
    """
    if rev_df is None or rev_df.empty:
        return None
    as_of_dt = date.fromisoformat(as_of)
    df = rev_df.copy()

    # Build effective announcement date per row
    eff_dates: list[date] = []
    for _, r in df.iterrows():
        yr = int(r["revenue_year"])
        mo = int(r["revenue_month"])
        if mo == 12:
            ann = date(yr + 1, 1, 10)
        else:
            ann = date(yr, mo + 1, 10)
        eff_dates.append(ann)
    df["ann_date"] = eff_dates
    visible = df[df["ann_date"] <= as_of_dt].sort_values(["revenue_year", "revenue_month"])
    if visible.empty:
        return None

    latest = visible.iloc[-1]
    if "revenue_year_on_year" in visible.columns and pd.notna(latest.get("revenue_year_on_year")):
        return float(latest["revenue_year_on_year"]) / 100.0

    yr, mo = int(latest["revenue_year"]), int(latest["revenue_month"])
    prev = visible[(visible["revenue_year"] == yr - 1) & (visible["revenue_month"] == mo)]
    if prev.empty or float(prev.iloc[-1]["revenue"]) <= 0:
        return None
    return float(latest["revenue"]) / float(prev.iloc[-1]["revenue"]) - 1.0


def build_announced_revenue_series(rev_df: pd.DataFrame, index: pd.DatetimeIndex) -> pd.Series:
    """Build daily point-in-time revenue YoY series aligned to `index` (rule 3, zero lookahead).

    Month (Y, M) revenue takes effect on the 10th of month M+1 (or Y+1 Jan 10 for Dec).
    """
    out = pd.Series(float("nan"), index=index, dtype=float)
    if rev_df is None or rev_df.empty or index.empty:
        return out

    df = rev_df.sort_values(["revenue_year", "revenue_month"]).copy()
    rev_lookup = {
        (int(r["revenue_year"]), int(r["revenue_month"])): float(r["revenue"])
        for _, r in df.iterrows()
        if pd.notna(r.get("revenue"))
    }
    has_yoy_col = "revenue_year_on_year" in df.columns
    events: dict[pd.Timestamp, float] = {}
    for _, r in df.iterrows():
        yr = int(r["revenue_year"])
        mo = int(r["revenue_month"])
        ann_dt = pd.Timestamp(date(yr + 1, 1, 10) if mo == 12 else date(yr, mo + 1, 10))
        yoy_val: Optional[float] = None
        if has_yoy_col and pd.notna(r.get("revenue_year_on_year")):
            yoy_val = float(r["revenue_year_on_year"]) / 100.0
        else:
            prev_rev = rev_lookup.get((yr - 1, mo))
            cur_rev = rev_lookup.get((yr, mo))
            if prev_rev is not None and prev_rev > 0 and cur_rev is not None:
                yoy_val = cur_rev / prev_rev - 1.0
        if yoy_val is not None:
            events[ann_dt] = yoy_val

    if not events:
        return out
    step = pd.Series(events).sort_index()
    combined = step.reindex(index.union(step.index).sort_values()).ffill()
    return combined.reindex(index)


def parse_price_frame(raw_df: pd.DataFrame, div_df: Optional[pd.DataFrame] = None) -> pd.DataFrame:
    if raw_df is None or raw_df.empty:
        return pd.DataFrame()
    d = raw_df.copy()
    d["date"] = pd.to_datetime(d["date"])
    d = d.sort_values("date").drop_duplicates("date").set_index("date")
    out = pd.DataFrame({
        "open": d["open"].astype(float),
        "high": d["max"].astype(float),
        "low": d["min"].astype(float),
        "close": d["close"].astype(float),
        "volume": d["Trading_Volume"].astype(float),
        "turnover": d["Trading_money"].astype(float),
    }, index=d.index)

    actions = None
    if div_df is not None and not div_df.empty:
        actions = pd.DataFrame({
            "ex_date": div_df["date"],
            "cash_div": div_df.get("CashEarningsDistribution", 0.0),
            "stock_div": div_df.get("StockEarningsDistribution", 0.0),
        })
    adj = adjust_prices(out, actions)

    # Backward-adjust unrecorded ETF/stock splits or reverse-splits (e.g. 00632R 1:7, 00631L 22:1)
    # strictly within visible df.index (zero lookahead). Taiwan daily limit is +-10%, so an overnight
    # jump >= 1.8x or <= 0.55x on adjusted price is an unrecorded split/reverse-split discontinuity.
    if len(adj) >= 2:
        prev_close = adj["close"].shift(1)
        valid_prev = prev_close > 0
        ratios = (adj["open"] / prev_close).where(valid_prev)
        jump_dates = adj.index[(ratios >= 1.8) | (ratios <= 0.55)]
        if len(jump_dates) > 0:
            split_factor = pd.Series(1.0, index=adj.index)
            for j_dt in sorted(jump_dates, reverse=True):
                prev_mask = adj.index < j_dt
                if not prev_mask.any():
                    continue
                prev_c = float(adj.loc[prev_mask, "close"].iloc[-1])
                if prev_c <= 0:
                    continue
                r_val = float(adj.loc[j_dt, "open"]) / prev_c
                if r_val <= 0:
                    continue
                # Snap near-integer split/reverse-split ratios (e.g. 7.04 -> 7.0, 1/22.5 -> 1/22)
                if r_val >= 1.8:
                    clean_r = round(r_val) if abs(r_val - round(r_val)) / r_val < 0.08 else r_val
                else:
                    inv = 1.0 / r_val
                    clean_r = (1.0 / round(inv)) if abs(inv - round(inv)) / inv < 0.08 else r_val
                split_factor.loc[prev_mask] *= clean_r
            for col in ("open", "high", "low", "close"):
                adj[col] = adj[col] * split_factor
            adj["volume"] = adj["volume"] / split_factor
    return adj


def parse_institutional_frame(inst_df: pd.DataFrame, index: pd.DatetimeIndex) -> pd.DataFrame:
    out = pd.DataFrame({"foreign_net": 0.0, "trust_net": 0.0}, index=index)
    if inst_df is None or inst_df.empty:
        return out
    d = inst_df.copy()
    d["date"] = pd.to_datetime(d["date"])
    d["net"] = d["buy"].astype(float) - d["sell"].astype(float)
    f_mask = d["name"].astype(str).str.contains("Foreign_Investor", na=False)
    t_mask = d["name"].astype(str).str.contains("Investment_Trust", na=False)
    f_ser = d[f_mask].groupby("date")["net"].sum()
    t_ser = d[t_mask].groupby("date")["net"].sum()
    out["foreign_net"] = out.index.map(f_ser).fillna(0.0)
    out["trust_net"] = out.index.map(t_ser).fillna(0.0)
    return out


def fetch_yahoo_global_market(timeout: float = 8.0) -> GlobalMarketInput:
    """Lightweight Yahoo chart quote fetcher for US indices, SOX, TSM ADR, VIX, USDTWD."""
    symbols = {
        "sp500": "^GSPC",
        "nasdaq": "^IXIC",
        "sox": "^SOX",
        "tsm": "TSM",
        "vix": "^VIX",
        "usdtwd": "TWD=X",
    }
    vals: dict[str, Optional[float]] = {k: None for k in symbols}
    headers = {"User-Agent": "Mozilla/5.0"}
    try:
        with httpx.Client(timeout=timeout, headers=headers) as client:
            for key, sym in symbols.items():
                url = f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}?interval=1d&range=5d"
                r = client.get(url)
                if r.status_code != 200:
                    continue
                res = (r.json().get("chart", {}).get("result") or [None])[0]
                if not res:
                    continue
                closes = [
                    c for c in (res.get("indicators", {}).get("quote", [{}])[0].get("close") or [])
                    if c is not None
                ]
                if key == "vix" and closes:
                    vals["vix"] = float(closes[-1])
                elif len(closes) >= 2 and closes[-2] > 0:
                    vals[key] = float(closes[-1]) / float(closes[-2]) - 1.0
    except Exception:
        pass

    return GlobalMarketInput(
        sp500_chg=vals["sp500"],
        nasdaq_chg=vals["nasdaq"],
        sox_chg=vals["sox"],
        tsm_chg=vals["tsm"],
        vix_close=vals["vix"],
        usdtwd_chg=vals["usdtwd"],
    )


def _parse_open_float(val: object) -> float:
    if val is None:
        return 0.0
    s = str(val).replace(",", "").replace("+", "").strip()
    if not s or s in ("--", "---", "X", "N/A"):
        return 0.0
    try:
        return float(s)
    except Exception:
        return 0.0


def fetch_twse_tpex_audition_codes(
    by_id: pd.DataFrame,
    disp_codes: set[str],
    cfg: Config,
    limit: int,
) -> list[str]:
    """Two-stage full-market audition across 1,800+ TWSE & TPEX common stocks (0 FinMind quota).

    1. Reserves up to `surge_fast_track_slots` for today's explosive red surge stocks (>= +4.5%).
    2. Fills remaining slots up to `limit` with highest-turnover TWSE + TPEX liquid leaders.
    3. Gracefully falls back to `PRIORITY_SWING_CODES` if official open APIs are unreachable.
    """
    surge_rows: list[tuple[int, float, str]] = []
    liquid_rows: list[tuple[float, str]] = []
    min_px = cfg.liquidity.min_price
    min_turn = cfg.liquidity.min_avg_turnover * 0.8

    def _consider(code: str, o: float, h: float, lo: float, c: float, chg: float, turn: float) -> None:
        if not EQUITY_CODE_RE.match(code) or code in disp_codes or code not in by_id.index:
            return
        row_info = by_id.loc[code]
        if isinstance(row_info, pd.DataFrame):
            row_info = row_info.iloc[0]
        mtype = str(row_info.get("type", "twse")).lower()
        if mtype not in ("twse", "tpex"):
            return
        if c < min_px or turn < min_turn:
            return
        prev_c = c - chg
        day_ret = (chg / prev_c) if prev_c > 0 else (c / o - 1.0 if o > 0 else 0.0)
        cp = (c - lo) / (h - lo) if h > lo else (1.0 if day_ret >= cfg.surge.locked_limit_up_ret else 0.0)
        if c > o and day_ret >= cfg.surge.min_day_ret and cp >= cfg.surge.min_close_pos and turn >= cfg.liquidity.min_avg_turnover:
            # Prioritize actionable pre-ignition stocks (below pre_ignition_max_ret) before already-limit-up stocks
            prio = 1 if day_ret < cfg.surge.pre_ignition_max_ret else 0
            surge_rows.append((prio, turn, code))
        liquid_rows.append((turn, code))

    headers = {"User-Agent": "Mozilla/5.0"}
    with httpx.Client(timeout=12.0, headers=headers, follow_redirects=True) as http:
        try:
            r_tw = http.get(TWSE_OPEN_URL)
            if r_tw.status_code == 200:
                for it in r_tw.json() or []:
                    _consider(
                        str(it.get("Code", "")).strip(),
                        _parse_open_float(it.get("OpeningPrice")),
                        _parse_open_float(it.get("HighestPrice")),
                        _parse_open_float(it.get("LowestPrice")),
                        _parse_open_float(it.get("ClosingPrice")),
                        _parse_open_float(it.get("Change")),
                        _parse_open_float(it.get("TradeValue")),
                    )
        except Exception:
            pass

        try:
            r_tp = http.get(TPEX_OPEN_URL)
            if r_tp.status_code == 200:
                for it in r_tp.json() or []:
                    _consider(
                        str(it.get("SecuritiesCompanyCode", "")).strip(),
                        _parse_open_float(it.get("Open")),
                        _parse_open_float(it.get("High")),
                        _parse_open_float(it.get("Low")),
                        _parse_open_float(it.get("Close")),
                        _parse_open_float(it.get("Change")),
                        _parse_open_float(it.get("TransactionAmount") or it.get("TradingAmount")),
                    )
        except Exception:
            pass

    surge_rows.sort(key=lambda x: (-x[0], -x[1], x[2]))
    liquid_rows.sort(key=lambda x: (-x[0], x[1]))

    selected: list[str] = []
    seen: set[str] = set()
    for _, _, code in surge_rows[: cfg.liquidity.surge_fast_track_slots]:
        if code not in seen:
            selected.append(code)
            seen.add(code)

    for _, code in liquid_rows:
        if len(selected) >= limit:
            break
        if code not in seen:
            selected.append(code)
            seen.add(code)

    for fb in PRIORITY_SWING_CODES:
        if len(selected) >= limit:
            break
        if fb in by_id.index and fb not in seen and fb not in disp_codes:
            selected.append(fb)
            seen.add(fb)

    return selected[:limit]


def _safe_float(raw) -> float:
    if raw is None:
        return 0.0
    s = str(raw).replace(",", "").replace("+", "").strip()
    if not s or s in ("-", "--", "---", "N/A", "X0.00"):
        return 0.0
    try:
        return float(s)
    except ValueError:
        return 0.0


def fetch_all_market_daily_quotes(client: Optional[httpx.Client] = None) -> dict[str, dict]:
    """Fetch ALL TWSE + TPEX 4-digit stocks' latest daily OHLCV in just 2 free official OpenAPI calls."""
    quotes: dict[str, dict] = {}
    own = client is None
    http = client or httpx.Client(timeout=25.0)
    try:
        # 1. TWSE listed stocks (STOCK_DAY_ALL)
        try:
            r = http.get(TWSE_OPEN_URL)
            if r.status_code == 200:
                for row in r.json() or []:
                    code = str(row.get("Code", "")).strip().upper()
                    if not EQUITY_CODE_RE.match(code):
                        continue
                    c = _safe_float(row.get("ClosingPrice"))
                    if c <= 0:
                        continue
                    chg = _safe_float(row.get("Change"))
                    prev_c = c - chg if (c - chg) > 0 else c
                    o = _safe_float(row.get("OpeningPrice")) or c
                    h = _safe_float(row.get("HighestPrice")) or max(o, c)
                    lo = _safe_float(row.get("LowestPrice")) or min(o, c)
                    vol = int(_safe_float(row.get("TradeVolume")))
                    val = _safe_float(row.get("TradeValue")) or (c * vol)
                    if vol <= 0:
                        continue
                    quotes[code] = {
                        "name": str(row.get("Name", code)).strip(),
                        "open": round(o, 2),
                        "high": round(h, 2),
                        "low": round(lo, 2),
                        "close": round(c, 2),
                        "prev_close": round(prev_c, 2),
                        "day_ret": round((c / prev_c - 1.0) if prev_c > 0 else 0.0, 4),
                        "volume": vol,
                        "turnover": round(val, 0),
                    }
        except Exception:
            pass

        # 2. TPEX OTC stocks (tpex_mainboard_daily_close_quotes)
        try:
            r2 = http.get(TPEX_OPEN_URL)
            if r2.status_code == 200:
                for row in r2.json() or []:
                    code = str(row.get("SecuritiesCompanyCode", "")).strip().upper()
                    if not EQUITY_CODE_RE.match(code) or code in quotes:
                        continue
                    c = _safe_float(row.get("Close"))
                    if c <= 0:
                        continue
                    chg = _safe_float(row.get("Change"))
                    prev_c = c - chg if (c - chg) > 0 else c
                    o = _safe_float(row.get("Open")) or c
                    h = _safe_float(row.get("High")) or max(o, c)
                    lo = _safe_float(row.get("Low")) or min(o, c)
                    vol = int(_safe_float(row.get("TradingShares")))
                    val = _safe_float(row.get("TransactionAmount")) or (c * vol)
                    if vol <= 0:
                        continue
                    quotes[code] = {
                        "name": str(row.get("CompanyName", code)).strip(),
                        "open": round(o, 2),
                        "high": round(h, 2),
                        "low": round(lo, 2),
                        "close": round(c, 2),
                        "prev_close": round(prev_c, 2),
                        "day_ret": round((c / prev_c - 1.0) if prev_c > 0 else 0.0, 4),
                        "volume": vol,
                        "turnover": round(val, 0),
                    }
        except Exception:
            pass
    finally:
        if own:
            http.close()
    return quotes


def fetch_live_universe(
    cfg: Config,
    token: str = "",
    as_of: Optional[str] = None,
    codes_limit: Optional[int] = None,
    include_intraday: bool = False,
    must_include_codes: Optional[list[str]] = None,
) -> LiveUniverse:
    """Fetch Taiwan market universe (TWSE + TPEX 2-stage audition) + optional Yahoo live bar."""
    eff_limit = codes_limit if codes_limit is not None else cfg.liquidity.dynamic_pool_size
    end_dt = date.fromisoformat(as_of) if as_of else datetime.now().date()
    lookback_days = max(160, cfg.evaluation.backtest_lookback_days)
    start_dt = end_dt - timedelta(days=lookback_days)
    rev_start = (end_dt - timedelta(days=lookback_days + 400)).isoformat()
    s_str, e_str = start_dt.isoformat(), end_dt.isoformat()

    with httpx.Client(timeout=25.0) as client:
        info_df = finmind_get("TaiwanStockInfo", token=token, client=client)
        # Build full TWSE/TPEX stock & ETF lookup directory: code -> [name, industry]
        directory: dict[str, list[str]] = {}
        if not info_df.empty:
            for _, ir in info_df.drop_duplicates("stock_id").iterrows():
                cid = str(ir.get("stock_id", "")).strip()
                if cid and len(cid) <= 6:
                    directory[cid] = [
                        str(ir.get("stock_name", cid)).strip(),
                        str(ir.get("industry_category", "台股")).strip(),
                    ]
        taiex_raw = finmind_get("TaiwanStockPrice", s_str, e_str, "TAIEX", token=token, client=client)
        index_df = parse_price_frame(taiex_raw)
        if index_df.empty:
            raise RuntimeError("無法取得 TAIEX 大盤歷史資料")

        trade_date = str(index_df.index[-1].date())
        etf_px = {"006208": 114.55, "00631L": 238.40}
        for etf_code in ("006208", "00631L"):
            try:
                etf_raw = finmind_get("TaiwanStockPrice", (end_dt - timedelta(days=15)).isoformat(), e_str, etf_code, token=token, client=client)
                if not etf_raw.empty:
                    etf_px[etf_code] = float(etf_raw.iloc[-1]["close"])
            except Exception:
                pass

        # Disposition securities active on trade_date
        disp_codes: set[str] = set()
        try:
            disp_df = finmind_get(
                "TaiwanStockDispositionSecuritiesPeriod",
                start_date=(end_dt - timedelta(days=30)).isoformat(),
                end_date=e_str,
                token=token,
                client=client,
            )
            if not disp_df.empty and "stock_id" in disp_df.columns:
                disp_codes = set(disp_df["stock_id"].astype(str).unique())
        except Exception:
            pass

        dedup_info = info_df.drop_duplicates("stock_id")
        all_info_by_id = dedup_info.set_index(dedup_info["stock_id"].astype(str))
        eq_df = info_df[info_df["stock_id"].astype(str).str.match(EQUITY_CODE_RE)].drop_duplicates("stock_id")
        if "type" in eq_df.columns:
            eq_df = eq_df[eq_df["type"].astype(str).str.lower().isin(["twse", "tpex"])]
        by_id = eq_df.set_index(eq_df["stock_id"].astype(str))
        must_set = {str(c).strip().upper() for c in (must_include_codes or []) if str(c).strip()}
        ordered_codes: list[str] = [
            str(c).strip().upper()
            for c in (must_include_codes or [])
            if str(c).strip().upper() in all_info_by_id.index
        ]
        for ac in fetch_twse_tpex_audition_codes(by_id, disp_codes, cfg, eff_limit):
            if ac not in ordered_codes:
                ordered_codes.append(ac)
        for extra in by_id.index:
            if len(ordered_codes) >= eff_limit + len(must_set):
                break
            if extra not in ordered_codes:
                ordered_codes.append(extra)
        ordered_codes = ordered_codes[: eff_limit + len(must_set)]

        prices: dict[str, pd.DataFrame] = {}
        inst: dict[str, pd.DataFrame] = {}
        rev_yoy: dict[str, float] = {}
        rev_yoy_series: dict[str, pd.Series] = {}
        industry: dict[str, str] = {}
        names: dict[str, str] = {}
        market_types: dict[str, str] = {}

        for code in ordered_codes:
            is_must = code in must_set
            lookup_table = by_id if code in by_id.index else all_info_by_id
            row = lookup_table.loc[code]
            if isinstance(row, pd.DataFrame):
                row = row.iloc[0]
            names[code] = str(row.get("stock_name", code))
            industry[code] = str(row.get("industry_category", "未分類"))
            market_types[code] = str(row.get("type", "twse")).lower()
            px_raw = finmind_get("TaiwanStockPrice", s_str, e_str, code, token=token, client=client)
            if px_raw.empty or (not is_must and len(px_raw) < 62):
                continue

            div_raw = finmind_get("TaiwanStockDividend", rev_start, e_str, code, token=token, client=client)
            px_df = parse_price_frame(px_raw, div_raw)
            if px_df.empty:
                continue
            prices[code] = px_df

            inst_raw = finmind_get(
                "TaiwanStockInstitutionalInvestorsBuySell",
                s_str, e_str, code, token=token, client=client,
            )
            inst[code] = parse_institutional_frame(inst_raw, px_df.index)

            rev_raw = finmind_get("TaiwanStockMonthRevenue", rev_start, e_str, code, token=token, client=client)
            rev_yoy_series[code] = build_announced_revenue_series(rev_raw, px_df.index)
            yoy = compute_announced_revenue_yoy(rev_raw, trade_date)
            if yoy is not None:
                rev_yoy[code] = yoy

    u = LiveUniverse(
        prices=prices,
        inst=inst,
        revenue_yoy=rev_yoy,
        revenue_yoy_series=rev_yoy_series,
        market_type=market_types,
        industry=industry,
        names=names,
        index=index_df,
        stock_directory=directory,
        etf_prices=etf_px,
        dispositions=disp_codes,
        global_market=fetch_yahoo_global_market(),
        market_daily_quotes=fetch_all_market_daily_quotes(),
    )
    # Fetch weekly TDCC big-shareholder holdings (>=400 & >=1000 lots) & EOD odd-lot prices
    # for top liquid stocks (capped to respect FinMind free-tier rate limits).
    try:
        from .whale_backtest import build_whale_holding_frame

        whale_start = (date.today() - timedelta(days=400)).isoformat()
        odd_start = (date.today() - timedelta(days=10)).isoformat()
        top_codes = list(u.prices.keys())[:35]
        with httpx.Client(timeout=20.0) as extra_http:
            for c in top_codes:
                df_c = u.prices[c]
                raw_w = finmind_get(
                    "TaiwanStockHoldingSharesPer",
                    start_date=whale_start,
                    data_id=c,
                    token=token,
                    client=extra_http,
                )
                if not raw_w.empty:
                    u.whale_holdings[c] = build_whale_holding_frame(raw_w, df_c.index)
                raw_odd = finmind_get(
                    "TaiwanStockPriceOdd",
                    start_date=odd_start,
                    data_id=c,
                    token=token,
                    client=extra_http,
                )
                if not raw_odd.empty and "close" in raw_odd.columns:
                    last_odd = raw_odd.sort_values("date").iloc[-1]
                    odd_px = float(last_odd.get("close") or 0)
                    if odd_px > 0:
                        u.odd_lot_prices[c] = {
                            "price": round(odd_px, 2),
                            "bid": round(odd_px, 2),
                            "ask": round(odd_px, 2),
                            "volume": int(last_odd.get("Trading_Volume") or 0),
                            "time": str(last_odd.get("date") or ""),
                            "source": "FINMIND_ODD_EOD",
                        }
    except Exception:
        pass
    if include_intraday:
        overlay_intraday_yahoo_bars(u)
    return u


def _fetch_yahoo_bar(client: httpx.Client, symbol: str) -> Optional[tuple[pd.Timestamp, dict]]:
    try:
        r = client.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?interval=1d&range=2d")
        if r.status_code != 200:
            return None
        res = (r.json().get("chart", {}).get("result") or [None])[0]
        if not res:
            return None
        ts_list = res.get("timestamp") or []
        q = (res.get("indicators", {}).get("quote") or [{}])[0]
        if not ts_list or not q.get("close"):
            return None
        dt = pd.Timestamp(datetime.utcfromtimestamp(ts_list[-1]).date())
        c = q["close"][-1]
        o = q["open"][-1] or c
        h = q["high"][-1] or c
        lo = q["low"][-1] or c
        v = q["volume"][-1] or 0
        if c is None:
            return None
        return dt, {
            "open": float(o), "high": float(h), "low": float(lo),
            "close": float(c), "volume": float(v), "turnover": float(c) * float(v),
        }
    except Exception:
        return None


def _fetch_yahoo_intraday_symbol(
    client: httpx.Client,
    symbol: str,
) -> list[dict]:
    try:
        r = client.get(
            f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?interval=5m&range=2d"
        )
        if r.status_code != 200:
            return []
        res = (r.json().get("chart", {}).get("result") or [None])[0]
        if not res:
            return []
        ts_list = res.get("timestamp") or []
        q = (res.get("indicators", {}).get("quote") or [{}])[0]
        opens = q.get("open") or []
        highs = q.get("high") or []
        lows = q.get("low") or []
        closes = q.get("close") or []
        vols = q.get("volume") or []
        if not ts_list or not closes:
            return []

        rows: list[tuple[str, int, str, float, float, float, float, int]] = []
        tw_offset = 8 * 3600
        for idx, ts in enumerate(ts_list):
            c = closes[idx] if idx < len(closes) else None
            if c is None:
                continue
            o = opens[idx] if idx < len(opens) and opens[idx] is not None else c
            h = highs[idx] if idx < len(highs) and highs[idx] is not None else c
            lo = lows[idx] if idx < len(lows) and lows[idx] is not None else c
            v = vols[idx] if idx < len(vols) and vols[idx] is not None else 0
            tw_dt = datetime.utcfromtimestamp(int(ts) + tw_offset)
            day_str = tw_dt.strftime("%Y-%m-%d")
            hhmm = tw_dt.strftime("%H:%M")
            rows.append((
                day_str,
                int(ts) + tw_offset,
                hhmm,
                round(float(o), 2),
                round(float(h), 2),
                round(float(lo), 2),
                round(float(c), 2),
                int(v or 0),
            ))
        if not rows:
            return []

        latest_day = rows[-1][0]
        day_rows = [r for r in rows if r[0] == latest_day]
        bars: list[dict] = []
        cum_pv = 0.0
        cum_v = 0
        recent_closes: list[float] = []
        for d_str, tw_ts, hhmm, o, h, lo, c, v in day_rows:
            recent_closes.append(c)
            typ = (h + lo + c) / 3.0
            if v > 0:
                cum_pv += typ * v
                cum_v += v
            vwap = round(cum_pv / cum_v, 2) if cum_v > 0 else c
            ma5 = round(sum(recent_closes[-5:]) / len(recent_closes[-5:]), 2)
            ma12 = round(sum(recent_closes[-12:]) / len(recent_closes[-12:]), 2)
            bars.append({
                "date": d_str,
                "ts": tw_ts,
                "label": hhmm,
                "open": o,
                "high": h,
                "low": lo,
                "close": c,
                "volume": v,
                "vwap": vwap,
                "ma5": ma5,
                "ma12": ma12,
            })
        return bars
    except Exception:
        return []


def fetch_yahoo_intraday_5m(
    code: str,
    market_type: str = "twse",
    timeout: float = 6.0,
    client: Optional[httpx.Client] = None,
) -> list[dict]:
    """Fetch latest Taiwan trading day's 5-minute K-bars (with VWAP & short MAs) from Yahoo."""
    clean = str(code).strip().upper()
    if not clean:
        return []
    syms = (
        [f"{clean}.TWO", f"{clean}.TW"]
        if str(market_type).lower() == "tpex"
        else [f"{clean}.TW", f"{clean}.TWO"]
    )
    own = client is None
    http = client or httpx.Client(timeout=timeout, headers={"User-Agent": "Mozilla/5.0"})
    try:
        for sym in syms:
            bars = _fetch_yahoo_intraday_symbol(http, sym)
            if bars:
                return bars
        return []
    finally:
        if own:
            http.close()


def overlay_intraday_yahoo_bars(u: LiveUniverse) -> None:
    """Overlay real-time / midday (12:51 TW) bars from Yahoo Finance onto universe frames."""
    headers = {"User-Agent": "Mozilla/5.0"}
    with httpx.Client(timeout=8.0, headers=headers) as client:
        twii = _fetch_yahoo_bar(client, "^TWII")
        if twii is not None:
            dt_idx, bar = twii
            row_df = pd.DataFrame([bar], index=[dt_idx])
            row_df["raw_open"], row_df["raw_high"], row_df["raw_low"], row_df["raw_close"] = (
                bar["open"], bar["high"], bar["low"], bar["close"]
            )
            u.index = pd.concat([u.index[u.index.index != dt_idx], row_df]).sort_index()

        for etf_c in ("006208", "00631L"):
            eb = _fetch_yahoo_bar(client, f"{etf_c}.TW")
            if eb is not None:
                u.etf_prices[etf_c] = eb[1]["close"]

        # Dynamic intraday volume projection based on Taiwan trading clock (09:00~13:30 = 270 mins)
        now_tw_mins = ((datetime.utcnow().hour + 8) % 24) * 60 + datetime.utcnow().minute - 540
        elapsed = max(45.0, min(270.0, float(now_tw_mins))) if 10 <= now_tw_mins <= 280 else 230.0
        vol_proj = 270.0 / elapsed
        for code, df in list(u.prices.items()):
            mtype = u.market_type.get(code, "")
            if mtype == "tpex":
                yb = _fetch_yahoo_bar(client, f"{code}.TWO") or _fetch_yahoo_bar(client, f"{code}.TW")
            else:
                yb = _fetch_yahoo_bar(client, f"{code}.TW") or _fetch_yahoo_bar(client, f"{code}.TWO")
            if yb is None:
                continue
            dt_b, b = yb
            b_scaled = {
                **b,
                "volume": b["volume"] * vol_proj,
                "turnover": b["turnover"] * vol_proj,
                "raw_open": b["open"], "raw_high": b["high"],
                "raw_low": b["low"], "raw_close": b["close"],
            }
            new_row = pd.DataFrame([b_scaled], index=[dt_b])
            u.prices[code] = pd.concat([df[df.index != dt_b], new_row]).sort_index()
            if code in u.inst and dt_b not in u.inst[code].index:
                inst_row = pd.DataFrame([{"foreign_net": 0.0, "trust_net": 0.0}], index=[dt_b])
                u.inst[code] = pd.concat([u.inst[code], inst_row]).sort_index()
