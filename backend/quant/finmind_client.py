"""FinMind v4 REST + Yahoo global market client (free-tier compatible, rules 1-5)."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Optional

import httpx
import pandas as pd

from .config import Config
from .global_market import GlobalMarketInput
from .indicators import adjust_prices

FINMIND_URL = "https://api.finmindtrade.com/api/v4/data"
EQUITY_CODE_RE = re.compile(r"^\d{4}$")


@dataclass
class LiveUniverse:
    prices: dict[str, pd.DataFrame]
    inst: dict[str, pd.DataFrame]
    revenue_yoy: dict[str, float]
    industry: dict[str, str]
    names: dict[str, str]
    index: pd.DataFrame
    etf_prices: dict[str, float] = field(default_factory=lambda: {"006208": 114.55, "00631L": 238.40})
    dispositions: set[str] = field(default_factory=set)
    ex_div_soon: set[str] = field(default_factory=set)
    news_scenarios: dict[str, str] = field(default_factory=dict)
    global_market: GlobalMarketInput = field(default_factory=GlobalMarketInput)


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
    http = client or httpx.Client(timeout=25.0)
    try:
        resp = http.get(FINMIND_URL, params=params, headers=headers)
        resp.raise_for_status()
        payload = resp.json()
        rows = payload.get("data") or []
        return pd.DataFrame(rows)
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
    return adjust_prices(out, actions)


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


def fetch_live_universe(
    cfg: Config,
    token: str = "",
    as_of: Optional[str] = None,
    codes_limit: int = 80,
) -> LiveUniverse:
    """Fetch Taiwan market universe from FinMind + Yahoo overnight macro."""
    end_dt = date.fromisoformat(as_of) if as_of else datetime.now().date()
    start_dt = end_dt - timedelta(days=160)
    rev_start = (end_dt - timedelta(days=430)).isoformat()
    s_str, e_str = start_dt.isoformat(), end_dt.isoformat()

    with httpx.Client(timeout=25.0) as client:
        info_df = finmind_get("TaiwanStockInfo", token=token, client=client)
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

        eq_df = info_df[info_df["stock_id"].astype(str).str.match(EQUITY_CODE_RE)].drop_duplicates("stock_id")
        selected = eq_df.head(codes_limit)

        prices: dict[str, pd.DataFrame] = {}
        inst: dict[str, pd.DataFrame] = {}
        rev_yoy: dict[str, float] = {}
        industry: dict[str, str] = {}
        names: dict[str, str] = {}

        for _, row in selected.iterrows():
            code = str(row["stock_id"])
            names[code] = str(row.get("stock_name", code))
            industry[code] = str(row.get("industry_category", "未分類"))
            px_raw = finmind_get("TaiwanStockPrice", s_str, e_str, code, token=token, client=client)
            if px_raw.empty:
                continue
            div_raw = finmind_get("TaiwanStockDividend", rev_start, e_str, code, token=token, client=client)
            px_df = parse_price_frame(px_raw, div_raw)
            if px_df.empty:
                continue
            prices[code] = px_df

            inst_raw = finmind_get(
                "TaiwanStockInstitutionalInvestorsBuySell",
                (end_dt - timedelta(days=20)).isoformat(), e_str, code, token=token, client=client,
            )
            inst[code] = parse_institutional_frame(inst_raw, px_df.index)

            rev_raw = finmind_get("TaiwanStockMonthRevenue", rev_start, e_str, code, token=token, client=client)
            yoy = compute_announced_revenue_yoy(rev_raw, trade_date)
            if yoy is not None:
                rev_yoy[code] = yoy

    return LiveUniverse(
        prices=prices,
        inst=inst,
        revenue_yoy=rev_yoy,
        industry=industry,
        names=names,
        index=index_df,
        etf_prices=etf_px,
        dispositions=disp_codes,
        global_market=fetch_yahoo_global_market(),
    )
