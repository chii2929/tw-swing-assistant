"""Telegram Bot push notification formatter & sender (08:30 order ticket + 18:30 EOD)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import httpx

TW_TZ = timezone(timedelta(hours=8))


def _now_tw_hhmm(now_tw: datetime | None = None) -> str:
    dt = now_tw.astimezone(TW_TZ) if now_tw is not None else datetime.now(TW_TZ)
    return dt.strftime("%H:%M")


def format_morning_order_ticket_message(snapshot: dict, now_tw: datetime | None = None) -> str:
    """08:30 Pre-market concrete limit-order & share count notification."""
    meta = snapshot["meta"]
    dash = snapshot["dashboard"]
    gm = dash["global_market"]
    etf = snapshot.get("etf", {})
    fwd = snapshot.get("forward_live", {})
    def_info = fwd.get("defense", {})
    hhmm = _now_tw_hhmm(now_tw)

    buy_cands = [c for c in dash.get("candidates", []) if c["verdict"] == "BUY"]
    lines = [
        f"⏰ {hhmm} 開盤前掛單小幫手（基準日 {meta['trade_date']}）",
        f"• 實操防禦檔位：{def_info.get('label', '🟢 正常標準檔位')}",
        f"• 隔夜美股環境：{gm['score']} 分 ({gm['regime']})",
    ]
    for w in gm.get("warnings", [])[:2]:
        lines.append(f"  ⚠️ {w}")

    if not dash["market"]["allow_new_entries"]:
        lines.append("\n🔴 台股處於空頭保護期，今日暫停個股新買進掛單。")
    elif not buy_cands:
        lines.append("\n📭 今日無 AI 通過之 BUY 買進標的，個股波段維持空手/續抱既有部位。")
    else:
        lines.append("\n🧾 今日盤中零股建議掛單明細（直接照單設限價，不追高）：")
        for c in buy_cands:
            cost_txt = f"（投入約 NT${c['position_cost']:,.0f}）" if "position_cost" in c else ""
            pnl_txt = (
                f"\n    ▸ 預估扣稅費實賺：漲停({c['limit_up_price']:.2f}) +NT${c['est_lu_net_pnl']:,.0f}｜"
                f"+20%({c['tp20_price']:.2f}) +NT${c['est_tp20_net_pnl']:,.0f}｜"
                f"+30%({c['tp30_price']:.2f}) +NT${c['est_tp30_net_pnl']:,.0f}"
                if "est_tp20_net_pnl" in c
                else ""
            )
            lines.append(
                f"  🟢 {c['code']} {c['name']} ({c['industry']})\n"
                f"    ▸ 限價單上限（建議掛單價）：<= {c['limit_buy_price']:.2f} 元 × {c['suggested_shares']} 股{cost_txt}\n"
                f"    ▸ 成交後停損：{c['stop_trigger_price']:.2f} 元（萬一停損最多賠 -NT${c['risk_amount']:,.0f}）{pnl_txt}"
            )

    surge_list = dash.get("surge_radar") or []
    if surge_list:
        bear_warn = "（⚠️大盤空頭期僅供短線快進快出，嚴守停損）" if not dash["market"]["allow_new_entries"] else ""
        lines.append(f"\n🚀 短線爆量飆股雷達{bear_warn}：")
        for s in surge_list[:4]:
            if s.get("surge_stage") == "PRE_IGNITION":
                lu_tag = "🚀起漲卡位 "
            elif s.get("is_locked_limit_up"):
                lu_tag = "🔒鎖漲停(隔日限價) "
            elif s.get("is_near_limit_up"):
                lu_tag = "🔥漲停延續 "
            else:
                lu_tag = ""
            cost_s = f"（約 NT${s['est_cost']:,.0f}）" if "est_cost" in s else ""
            pnl_s = (
                f"\n    ▸ 扣稅費預估淨賺：漲停({s['limit_up_price']:.2f}) +NT${s['est_lu_net_pnl']:,.0f}｜"
                f"+20%({s['tp20_price']:.2f}) +NT${s['est_tp20_net_pnl']:,.0f}｜"
                f"+30%({s['tp30_price']:.2f}) +NT${s['est_tp30_net_pnl']:,.0f}"
                if "est_tp20_net_pnl" in s
                else ""
            )
            lines.append(
                f"  ⚡ {lu_tag}{s['code']} {s['name']} [{s['market']}·{s['industry']}] 收 {s['close']} ({s['day_ret']*100:+.1f}%｜量 {s['vol_ratio']}x)\n"
                f"    ▸ 建議掛單價 <= {s['limit_buy_price']:.2f} 元 × {s['suggested_shares']} 股{cost_s}｜停損 {s['stop_trigger_price']:.2f} ({s.get('est_stop_net_pnl', 0):+,.0f}){pnl_s}"
            )

    wl_updates = snapshot.get("watchlist_updates") or []
    if wl_updates:
        lines.append("\n👀 我的自選觀察每日更新（含建議股數）：")
        for w in wl_updates[:8]:
            lines.append(
                f"  • {w['code']} {w['name']} 收 {w['close']:.2f} ({w['day_ret']*100:+.1f}%)｜{w['verdict_badge']}\n"
                f"    ▸ 限價 <= {w['limit_buy_price']:.2f} × {w['suggested_shares']} 股（約 NT${w['est_cost']:,}）｜停損 {w['stop_trigger_price']:.2f}"
            )

    if etf:
        e62 = etf["etf_006208"]
        e63 = etf["etf_00631l"]
        lines.append(
            f"\n🏦 ETF 核心池配置（總預算 NT${etf.get('total_capital', 40000):,.0f}）：\n"
            f"  • 006208 ({e62['price']})：{e62['signal_label']}（目標 {e62['target_weight']*100:.0f}% ≈ {e62['rebalance_delta_shares']:+d} 股）\n"
            f"  • 00631L ({e63['price']})：{e63['signal_label']}（目標 {e63['target_weight']*100:.0f}% ≈ {e63['rebalance_delta_shares']:+d} 股）"
        )

    lines.append(f"\nℹ️ {meta['disclaimer']}")
    return "\n".join(lines)


def format_daily_telegram_message(
    snapshot: dict, stage: str = "final", now_tw: datetime | None = None
) -> str:
    if stage == "morning":
        return format_morning_order_ticket_message(snapshot, now_tw=now_tw)

    meta = snapshot["meta"]
    dash = snapshot["dashboard"]
    mkt = dash["market"]
    gm = dash["global_market"]
    etf = snapshot.get("etf", {})
    fwd = snapshot.get("forward_live", {})
    fwd_stats = fwd.get("stats", {})

    dt_tw = now_tw.astimezone(TW_TZ) if now_tw is not None else datetime.now(TW_TZ)
    hhmm = dt_tw.strftime("%H:%M")
    midday_label = (
        f"🕛 {hhmm} 盤中尾盤決策"
        if (dt_tw.hour * 60 + dt_tw.minute) >= 12 * 60 + 20
        else f"📈 {hhmm} 盤中即時更新"
    )
    stage_map = {
        "midday": midday_label,
        "pre": f"{hhmm} 價量初篩",
        "final": f"{hhmm} 盤後定稿",
    }
    stage_tag = stage_map.get(stage, f"{hhmm} 盤後定稿")
    mkt_badge = "🔴 空頭保護（暫停新進場）" if mkt["bear"] else "🟢 多頭可進場"
    gm_icon = {"BULLISH": "🟢", "NEUTRAL": "🟡", "CAUTION": "🔴", "INCOMPLETE": "⚪"}.get(gm["regime"], "⚪")

    lines = [
        f"📊 AI 波段投資助理｜{meta['trade_date']} ({stage_tag})",
        f"• 台股大盤：{mkt['close']:.1f} (60MA {mkt['ma60']:.1f}) → {mkt_badge}",
        f"• 國際盤環境：{gm_icon} {gm['score']} 分 ({gm['regime']})",
    ]
    for w in gm.get("warnings", [])[:2]:
        lines.append(f"  ⚠️ {w}")

    cands = dash.get("candidates", [])
    resilient = dash.get("resilient_candidates", [])
    rejected_n = len(dash.get("rejected_candidates", []))
    if not cands:
        if resilient:
            lines.append("\n🛡️ 大盤空頭保護中（暫停新倉），但以下標的逆勢通過十關供觀察：")
            for rc in resilient[:5]:
                lines.append(
                    f"  👀 {rc['code']} {rc['name']} ({rc['industry']})｜收盤 {rc['close']}｜20日 {rc['ret20']*100:+.1f}% ({rc['setup_type']})"
                )
        else:
            lines.append("\n今日無推薦買進或觀察標的。")
    else:
        lines.append("\n🎯 今日推薦與觀察清單（已自動隱藏排雷剔除股）：")
        v_icon = {"BUY": "🟢 BUY 推薦掛單", "WATCH": "🟡 WATCH 僅觀察"}
        for c in cands[:6]:
            badge = v_icon.get(c["verdict"], c["verdict"])
            ex_note = " [⚠️3日內除權息]" if c.get("ex_div_flag") else ""
            pnl_line = (
                f"\n    預估扣稅實賺：漲停 +NT${c['est_lu_net_pnl']:,.0f}｜+20%({c['tp20_price']:.2f}) +NT${c['est_tp20_net_pnl']:,.0f}｜+30%({c['tp30_price']:.2f}) +NT${c['est_tp30_net_pnl']:,.0f}"
                if "est_tp20_net_pnl" in c
                else ""
            )
            lines.append(
                f"  {badge}｜{c['code']} {c['name']} ({c['industry']}){ex_note}\n"
                f"    掛單價 <= {c['limit_buy_price']:.2f} × {c['suggested_shares']} 股（約 NT${c.get('position_cost', 0):,.0f}）｜停損 {c['stop_trigger_price']:.2f} (-NT${c.get('risk_amount', 0):,.0f}){pnl_line}\n"
                f"    AI：{c['ai_summary']}"
            )
    if rejected_n > 0:
        lines.append(f"  🛡️ 已自動排雷隱藏 {rejected_n} 檔處置/利空股")

    surge_list = dash.get("surge_radar") or []
    if surge_list:
        bear_warn = "（⚠️大盤空頭保護期，短線嚴守停損不戀戰）" if mkt["bear"] else ""
        lines.append(f"\n🚀 短線爆量飆股雷達{bear_warn}：")
        for s in surge_list[:5]:
            if s.get("surge_stage") == "PRE_IGNITION":
                lu_tag = "🚀起漲卡位 "
            elif s.get("is_locked_limit_up"):
                lu_tag = "🔒鎖漲停(隔日限價) "
            elif s.get("is_near_limit_up"):
                lu_tag = "🔥漲停延續 "
            else:
                lu_tag = ""
            pnl_s = (
                f"\n    預估實賺：漲停({s['limit_up_price']:.2f}) +NT${s['est_lu_net_pnl']:,.0f}｜"
                f"+20%({s['tp20_price']:.2f}) +NT${s['est_tp20_net_pnl']:,.0f}｜"
                f"+30%({s['tp30_price']:.2f}) +NT${s['est_tp30_net_pnl']:,.0f}"
                if "est_tp20_net_pnl" in s
                else ""
            )
            lines.append(
                f"  ⚡ {lu_tag}{s['code']} {s['name']} [{s['market']}·{s['industry']}] "
                f"收 {s['close']} ({s['day_ret']*100:+.1f}%｜量 {s['vol_ratio']}x)\n"
                f"    掛單價 <= {s['limit_buy_price']:.2f} × {s['suggested_shares']} 股（約 NT${s.get('est_cost', 0):,.0f}）｜"
                f"停損 {s['stop_trigger_price']:.2f} ({s.get('est_stop_net_pnl', 0):+,.0f}){pnl_s}"
            )

    wl_updates = snapshot.get("watchlist_updates") or []
    if wl_updates:
        lines.append("\n👀 我的自選觀察更新（含建議股數）：")
        for w in wl_updates[:8]:
            lines.append(
                f"  • {w['code']} {w['name']} 收 {w['close']:.2f} ({w['day_ret']*100:+.1f}%)｜{w['verdict_badge']}\n"
                f"    限價 <= {w['limit_buy_price']:.2f} × {w['suggested_shares']} 股（約 NT${w['est_cost']:,}）｜停損 {w['stop_trigger_price']:.2f}"
            )

    if etf:
        lines.append(
            f"\n🏦 ETF 訊號：006208 {etf['etf_006208']['signal_label']}｜00631L {etf['etf_00631l']['signal_label']}"
        )
    if fwd:
        lines.append(
            f"🤖 AI 實操帳戶（{fwd['inception_date']} 起算）：權益 NT${fwd['equity']:,.0f}｜"
            f"已平倉 {fwd_stats.get('total_trades', 0)} 筆 (勝率 {fwd_stats.get('win_rate', 0)*100:.0f}%)"
        )

    lines.append(f"\nℹ️ {meta['disclaimer']}")
    return "\n".join(lines)


def send_telegram_message(
    bot_token: str,
    chat_id: str,
    text: str,
    timeout: float = 10.0,
) -> bool:
    if not bot_token or not chat_id:
        return False
    url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
    try:
        resp = httpx.post(
            url,
            json={"chat_id": chat_id, "text": text, "disable_web_page_preview": True},
            timeout=timeout,
        )
        return resp.status_code == 200 and bool(resp.json().get("ok"))
    except Exception:
        return False
