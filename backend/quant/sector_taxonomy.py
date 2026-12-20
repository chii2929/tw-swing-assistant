"""Taiwan stock industry & hot-theme taxonomy + sector explorer payload builder."""
from __future__ import annotations

import pandas as pd

from .config import Config
from .indicators import atr, sma

# Curated Taiwan hot themes so users can filter by themes like 資安, 生技醫療, AI伺服器, 重電, etc.
THEME_DEFINITIONS: list[tuple[str, str, set[str]]] = [
    ("theme_cyber", "🛡️ 資安概念", {"6690", "2453", "3029", "6214", "6112", "2471", "3147", "5203", "6590", "6752"}),
    ("theme_biotech", "🧬 生技醫療", {"6446", "6472", "1795", "4743", "4147", "4123", "1760", "6547", "4728", "4105"}),
    ("theme_ai_server", "🤖 AI 伺服器/散熱", {"2382", "3231", "6669", "2317", "2376", "2356", "3017", "3324", "2308", "2301", "2383", "2368"}),
    ("theme_semi", "💎 半導體/IC設計", {"2330", "2454", "2303", "3711", "3661", "3443", "3529", "5269", "2379", "3034", "2449", "6239", "6415"}),
    ("theme_power", "⚡ 重電/綠能", {"1519", "1513", "1503", "1504", "1605", "6806", "9958", "3708"}),
    ("theme_shipping", "🚢 航運/航空", {"2603", "2609", "2615", "2618", "2610", "2606"}),
    ("theme_cpo_net", "🔌 矽光子/網通", {"2345", "6285", "3081", "4979", "3163", "3363", "6442", "5388"}),
    ("theme_finance", "🏦 金融保險", {"2881", "2882", "2891", "2886", "2884", "2885", "2892", "5880"}),
]


def get_stock_themes(code: str, industry: str = "") -> list[str]:
    c = str(code).strip().upper()
    themes: list[str] = []
    for tid, _label, members in THEME_DEFINITIONS:
        if c in members:
            themes.append(tid)
    if "生技" in industry and "theme_biotech" not in themes:
        themes.append("theme_biotech")
    if "資服" in industry or "資訊服務" in industry:
        if "theme_cyber" not in themes:
            themes.append("theme_cyber")
    if "半導體" in industry and "theme_semi" not in themes:
        themes.append("theme_semi")
    if "航運" in industry and "theme_shipping" not in themes:
        themes.append("theme_shipping")
    if "金融" in industry and "theme_finance" not in themes:
        themes.append("theme_finance")
    return themes


def build_sector_explorer(u, cfg: Config) -> dict:
    """Build SectorExplorerPayload with per-stock return, volume, whale delta, and bull/bear bias."""
    whale_map: dict[str, pd.DataFrame] = getattr(u, "whale_holdings", None) or {}
    names = getattr(u, "names", {}) or {}
    directory = getattr(u, "stock_directory", {}) or {}

    stocks: list[dict] = []
    for code, df in u.prices.items():
        if df is None or len(df) < 10:
            continue
        c = str(code).strip().upper()
        dir_info = directory.get(c)
        name = names.get(c) or (dir_info[0] if dir_info else c)
        ind = u.industry.get(c) or (dir_info[1] if dir_info else "台股")
        themes = get_stock_themes(c, ind)

        close = float(df["close"].iloc[-1])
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
        atr14_v = round(float(atr_s.iloc[-1]), 2) if not atr_s.empty and pd.notna(atr_s.iloc[-1]) else round(close * 0.03, 2)

        inst_df = u.inst.get(code)
        inst_net_5d = 0
        if inst_df is not None and not inst_df.empty:
            tail_i = inst_df.iloc[-5:]
            inst_net_5d = int((tail_i["foreign_net"] + tail_i["trust_net"]).sum())

        whale_delta_1w = None
        w_df = whale_map.get(code)
        if w_df is not None and not w_df.empty and pd.notna(w_df["delta_1w_400"].iloc[-1]):
            whale_delta_1w = round(float(w_df["delta_1w_400"].iloc[-1]), 2)

        # Intuitive directional bias & best action
        above20 = ma20_v is not None and close > ma20_v
        above60 = ma60_v is not None and close > ma60_v
        if above20 and (ma60_v is None or ma20_v >= ma60_v):
            bias = "BULLISH"
            if day_ret >= 0.085:
                best_action = "⏸️ 強勢近漲停·勿追"
                reason = "多頭排列但單日漲幅近漲停，等拉回再布局。"
            elif vol_ratio >= 1.3 and day_ret >= 0.015:
                best_action = "📈 波段做多 / 帶量轉強"
                reason = f"站穩月線且量比 {vol_ratio:.1f}x，具波段續攻動能。"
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

    stocks.sort(key=lambda s: (s["bias"] == "BULLISH", s["day_ret"]), reverse=True)
    return {"sectors": sectors, "stocks": stocks}
