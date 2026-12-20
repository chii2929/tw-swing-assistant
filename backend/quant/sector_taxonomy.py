"""Taiwan full-market (1,800+ TWSE/TPEX) industry & hot-theme taxonomy with buy-recommendation ranking."""
from __future__ import annotations

import pandas as pd

from .config import Config
from .indicators import atr, sma

# Curated Taiwan hot themes covering key concepts (資安, 生技, AI, 半導體, 重電, 機器人, 軍工, 航運, 矽光子, 金融)
THEME_DEFINITIONS: list[tuple[str, str, set[str]]] = [
    (
        "theme_cyber",
        "🛡️ 資安概念",
        {
            "6690", "2453", "3029", "6214", "6112", "2471", "3147", "5203",
            "6590", "6752", "6140", "2468", "6221", "3570", "6689", "5212",
            "2480", "5410", "6183", "6532",
        },
    ),
    (
        "theme_biotech",
        "🧬 生技醫療",
        {
            "6446", "6472", "1795", "4743", "4147", "4123", "1760", "6547",
            "4728", "4105", "4162", "4174", "6491", "1783", "1707", "4104",
            "4126", "4133", "6657", "4736",
        },
    ),
    (
        "theme_ai_server",
        "🤖 AI 伺服器/散熱",
        {
            "2382", "3231", "6669", "2317", "2376", "2356", "3017", "3324",
            "2308", "2301", "2383", "2368", "3653", "2421", "6230", "3533",
            "2059", "8210", "3013", "6117",
        },
    ),
    (
        "theme_semi",
        "💎 半導體/IC設計",
        {
            "2330", "2454", "2303", "3711", "3661", "3443", "3529", "5269",
            "2379", "3034", "2449", "6239", "6415", "2408", "2344", "3035",
            "3583", "3131", "6187", "6640", "3680",
        },
    ),
    (
        "theme_power",
        "⚡ 重電/綠能",
        {
            "1519", "1513", "1503", "1504", "1605", "1608", "1609", "1618",
            "6806", "9958", "3708", "1514", "1506",
        },
    ),
    (
        "theme_robot",
        "🦾 機器人/自動化",
        {
            "2359", "2049", "1590", "2395", "6188", "8374", "4576", "4562",
            "6215", "2365", "2374", "3019",
        },
    ),
    (
        "theme_defense",
        "✈️ 軍工/航太",
        {
            "2634", "8033", "2630", "5222", "4541", "3004", "2208", "6829",
            "2645", "1584",
        },
    ),
    (
        "theme_shipping",
        "🚢 航運/航空",
        {"2603", "2609", "2615", "2618", "2610", "2606", "2637", "2605", "5608"},
    ),
    (
        "theme_cpo_net",
        "🔌 矽光子/網通",
        {
            "2345", "6285", "3081", "4979", "3163", "3363", "6442", "5388",
            "3450", "4908", "3234", "2419", "3596",
        },
    ),
    (
        "theme_finance",
        "🏦 金融保險",
        {
            "2881", "2882", "2891", "2886", "2884", "2885", "2892", "5880",
            "2880", "2883", "2887", "2890", "2801", "2834",
        },
    ),
]


def get_stock_themes(code: str, industry: str = "") -> list[str]:
    c = str(code).strip().upper()
    themes: list[str] = []
    for tid, _label, members in THEME_DEFINITIONS:
        if c in members:
            themes.append(tid)
    if "生技" in industry and "theme_biotech" not in themes:
        themes.append("theme_biotech")
    if ("資服" in industry or "資訊服務" in industry) and "theme_cyber" not in themes:
        themes.append("theme_cyber")
    if "半導體" in industry and "theme_semi" not in themes:
        themes.append("theme_semi")
    if "航運" in industry and "theme_shipping" not in themes:
        themes.append("theme_shipping")
    if "金融" in industry and "theme_finance" not in themes:
        themes.append("theme_finance")
    if "通信網路" in industry and "theme_cpo_net" not in themes:
        themes.append("theme_cpo_net")
    return themes


def build_sector_explorer(u, cfg: Config) -> dict:
    """Build full-market SectorExplorerPayload sorted by `buy_score` (purchase recommendation priority)."""
    whale_map: dict[str, pd.DataFrame] = getattr(u, "whale_holdings", None) or {}
    names = getattr(u, "names", {}) or {}
    directory = getattr(u, "stock_directory", {}) or {}
    dispositions: set[str] = getattr(u, "dispositions", set()) or set()
    market_quotes: dict[str, dict] = getattr(u, "market_daily_quotes", None) or {}

    stocks: list[dict] = []
    seen_codes: set[str] = set()

    # 1. Deep-scanned universe stocks (full 60d+ K-line, MA20/60, ATR, inst chips & whale data)
    for code, df in u.prices.items():
        if df is None or len(df) < 10:
            continue
        c = str(code).strip().upper()
        seen_codes.add(c)
        dir_info = directory.get(c)
        name = names.get(c) or (dir_info[0] if dir_info else c)
        ind = u.industry.get(c) or (dir_info[1] if dir_info else "台股")
        themes = get_stock_themes(c, ind)

        close = float(df["close"].iloc[-1])
        open_px = float(df["open"].iloc[-1])
        high_px = float(df["high"].iloc[-1])
        low_px = float(df["low"].iloc[-1])
        prev_c = float(df["close"].iloc[-2]) if len(df) >= 2 else close
        day_ret = (close / prev_c - 1.0) if prev_c > 0 else 0.0
        vol = int(df["volume"].iloc[-1])
        avg_v5 = float(df["volume"].iloc[-6:-1].mean()) if len(df) >= 6 else float(vol)
        vol_ratio = round(vol / avg_v5, 2) if avg_v5 > 0 else 1.0

        ma20_s = sma(df["close"], 20)
        ma60_s = sma(df["close"], 60)
        ma20_v = None if ma20_s.empty or pd.isna(ma20_s.iloc[-1]) else round(float(ma20_s.iloc[-1]), 2)
        ma60_v = None if ma60_s.empty or pd.isna(ma60_s.iloc[-1]) else round(float(ma60_s.iloc[-1]), 2)
        atr_s = atr(df, cfg.risk.atr_window)
        atr14_v = (
            round(float(atr_s.iloc[-1]), 2)
            if not atr_s.empty and pd.notna(atr_s.iloc[-1])
            else round(close * 0.03, 2)
        )

        inst_df = u.inst.get(code)
        inst_net_5d = 0
        if inst_df is not None and not inst_df.empty:
            tail_i = inst_df.iloc[-5:]
            inst_net_5d = int((tail_i["foreign_net"] + tail_i["trust_net"]).sum())

        whale_delta_1w = None
        w_df = whale_map.get(code)
        if w_df is not None and not w_df.empty and pd.notna(w_df["delta_1w_400"].iloc[-1]):
            whale_delta_1w = round(float(w_df["delta_1w_400"].iloc[-1]), 2)

        above20 = ma20_v is not None and close > ma20_v
        above60 = ma60_v is not None and close > ma60_v
        bull_align = above20 and (ma60_v is None or ma20_v >= ma60_v)
        close_pos = (close - low_px) / (high_px - low_px) if high_px > low_px else 0.5
        is_disp = c in dispositions

        # Unified Buy Recommendation Score (0..100)
        score = 42.0
        if bull_align:
            score += 24.0
        elif above20:
            score += 12.0
        elif not above60:
            score -= 22.0
        if 0.01 <= day_ret <= 0.075:
            score += 12.0
        elif day_ret >= 0.088:
            score -= 14.0  # Near limit-up: do not chase
        elif day_ret <= -0.03:
            score -= 10.0
        if vol_ratio >= 1.3 and close > open_px:
            score += 8.0
        if close_pos >= 0.65 and close > open_px:
            score += 5.0
        if inst_net_5d > 0:
            score += 9.0
        elif inst_net_5d < 0:
            score -= 5.0
        if whale_delta_1w is not None:
            if whale_delta_1w >= 0.3:
                score += 8.0
            elif whale_delta_1w > 0:
                score += 4.0
            elif whale_delta_1w <= -0.5:
                score -= 6.0
        if is_disp:
            score = min(score, 15.0)
        buy_score = int(max(0, min(100, round(score))))

        if is_disp:
            bias = "NEUTRAL"
            best_action = "⛔ 處置股·建議觀望"
            reason = "目前處於處置分盤交易期間，量化規則強制排雷迴避。"
        elif bull_align:
            bias = "BULLISH"
            if day_ret >= 0.085:
                best_action = "⏸️ 強勢近漲停·勿追"
                reason = "多頭排列但單日漲幅近漲停，等拉回再布局。"
            elif vol_ratio >= 1.3 and day_ret >= 0.015:
                best_action = "📈 推薦波段做多（帶量轉強）"
                reason = f"站穩月線且量比 {vol_ratio:.1f}x{'、法人連買' if inst_net_5d > 0 else ''}，具續攻動能。"
            else:
                best_action = "📈 波段偏多布局"
                reason = "多頭均線排列，可依月線支撐限價觀察。"
        elif ma20_v is not None and close < ma20_v and (not above60):
            bias = "BEARISH"
            best_action = "🔻 偏空防守 / 短空"
            reason = "股價位於月線與季線下方，弱勢格局勿輕易接刀。"
        else:
            bias = "NEUTRAL"
            best_action = "🟡 區間震盪觀望"
            reason = "均線糾結方向未明，靜待帶量突破或跌破表態。"

        stocks.append({
            "code": c,
            "name": name,
            "industry": ind,
            "themes": themes,
            "close": round(close, 2),
            "day_ret": round(day_ret, 4),
            "volume": vol,
            "vol_ratio": vol_ratio,
            "inst_net_5d": inst_net_5d,
            "whale_delta_1w": whale_delta_1w,
            "ma20": ma20_v,
            "ma60": ma60_v,
            "atr14": atr14_v,
            "bias": bias,
            "best_action": best_action,
            "reason": reason,
            "buy_score": buy_score,
            "has_full_history": True,
        })

    # 2. Remaining full-market TWSE + TPEX stocks from free official OpenAPI (zero FinMind quota!)
    for code, q in market_quotes.items():
        c = str(code).strip().upper()
        if c in seen_codes:
            continue
        close = float(q.get("close") or 0)
        vol = int(q.get("volume") or 0)
        if close <= 0 or vol <= 0:
            continue
        dir_info = directory.get(c)
        name = str(q.get("name") or (dir_info[0] if dir_info else c)).strip()
        ind = dir_info[1] if dir_info else "其他"
        themes = get_stock_themes(c, ind)

        open_px = float(q.get("open") or close)
        high_px = float(q.get("high") or max(open_px, close))
        low_px = float(q.get("low") or min(open_px, close))
        day_ret = float(q.get("day_ret") or 0.0)
        turnover = float(q.get("turnover") or (close * vol))
        close_pos = (close - low_px) / (high_px - low_px) if high_px > low_px else 0.5
        is_red = close > open_px
        is_disp = c in dispositions

        # Full-market quick buy recommendation score (capped below deep-confirmed leaders unless very strong)
        score = 35.0
        if turnover >= 50_000_000:
            score += 12.0
        elif turnover >= 15_000_000:
            score += 6.0
        elif turnover < 3_000_000:
            score -= 12.0  # Illiquid penalty

        if 0.015 <= day_ret <= 0.075 and is_red:
            score += 18.0
        elif 0.0 < day_ret < 0.015 and is_red:
            score += 8.0
        elif day_ret >= 0.088:
            score -= 8.0  # Near limit-up, caution chasing
        elif day_ret <= -0.025:
            score -= 16.0
        elif day_ret < 0:
            score -= 6.0

        if close_pos >= 0.70 and is_red:
            score += 8.0
        elif close_pos <= 0.30 and not is_red:
            score -= 8.0

        if is_disp:
            score = min(score, 15.0)
        buy_score = int(max(0, min(84, round(score))))

        if is_disp:
            bias = "NEUTRAL"
            best_action = "⛔ 處置股·建議觀望"
            reason = "處置分盤交易期間，建議迴避。"
        elif day_ret >= 0.088:
            bias = "BULLISH"
            best_action = "⏸️ 強勢近漲停·勿追"
            reason = "當日強攻逼近漲停，建議點「展開K線」確認均線後等拉回。"
        elif day_ret >= 0.015 and is_red and close_pos >= 0.6:
            bias = "BULLISH"
            best_action = "📈 盤面轉強·可展開K線確認"
            reason = f"收實體紅K（+{day_ret*100:.1f}%）、成交值 {turnover/1e8:.2f}億，建議展開K線確認突破。"
        elif day_ret <= -0.025 and not is_red:
            bias = "BEARISH"
            best_action = "🔻 短線轉弱·偏空觀察"
            reason = f"當日收黑下跌 {day_ret*100:.1f}%，短線賣壓較重。"
        else:
            bias = "NEUTRAL"
            best_action = "🟡 區間觀察"
            reason = "全市場即時報價收錄，可點「展開K線」按需載入60日均線診斷。"

        stocks.append({
            "code": c,
            "name": name,
            "industry": ind,
            "themes": themes,
            "close": round(close, 2),
            "day_ret": round(day_ret, 4),
            "volume": vol,
            "vol_ratio": 1.0,
            "inst_net_5d": 0,
            "whale_delta_1w": None,
            "ma20": None,
            "ma60": None,
            "atr14": round(max(0.5, close * 0.03), 2),
            "bias": bias,
            "best_action": best_action,
            "reason": reason,
            "buy_score": buy_score,
            "has_full_history": False,
        })

    # Build sector summaries (Themes first, then official industries)
    sectors: list[dict] = []
    for tid, label, _members in THEME_DEFINITIONS:
        members = [s for s in stocks if tid in s["themes"]]
        if not members:
            continue
        sectors.append({
            "id": tid,
            "label": label,
            "kind": "THEME",
            "count": len(members),
            "avg_ret": round(sum(m["day_ret"] for m in members) / len(members), 4),
            "bullish_count": sum(1 for m in members if m["bias"] == "BULLISH"),
            "bearish_count": sum(1 for m in members if m["bias"] == "BEARISH"),
        })

    ind_groups: dict[str, list[dict]] = {}
    for s in stocks:
        ind_groups.setdefault(s["industry"], []).append(s)
    for ind_name, members in sorted(ind_groups.items(), key=lambda kv: len(kv[1]), reverse=True):
        if len(members) < 1:
            continue
        sectors.append({
            "id": f"ind_{ind_name}",
            "label": ind_name,
            "kind": "INDUSTRY",
            "count": len(members),
            "avg_ret": round(sum(m["day_ret"] for m in members) / len(members), 4),
            "bullish_count": sum(1 for m in members if m["bias"] == "BULLISH"),
            "bearish_count": sum(1 for m in members if m["bias"] == "BEARISH"),
        })

    # Default sort strictly by Buy Recommendation Score (highest first), tie-break by day_ret
    stocks.sort(key=lambda s: (s["buy_score"], s["day_ret"]), reverse=True)
    return {"sectors": sectors, "stocks": stocks}
