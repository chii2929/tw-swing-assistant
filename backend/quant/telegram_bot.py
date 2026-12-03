"""Telegram Bot push notification formatter & sender (08:30 order ticket + 18:30 EOD)."""
from __future__ import annotations

import httpx


def format_morning_order_ticket_message(snapshot: dict) -> str:
    """08:30 Pre-market concrete limit-order & share count notification."""
    meta = snapshot["meta"]
    dash = snapshot["dashboard"]
    gm = dash["global_market"]
    etf = snapshot.get("etf", {})
    fwd = snapshot.get("forward_live", {})
    def_info = fwd.get("defense", {})

    buy_cands = [c for c in dash.get("candidates", []) if c["verdict"] == "BUY"]
    lines = [
        f"⏰ 08:30 開盤前掛單小幫手（基準日 {meta['trade_date']}）",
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
            tp_txt = (
                f"\n    ▸ 短線停利參考：+20% ({c['tp20_price']:.2f}) / +30% ({c['tp30_price']:.2f})｜隔日漲停 {c['limit_up_price']:.2f}"
                if "tp20_price" in c
                else ""
            )
            lines.append(
                f"  🟢 {c['code']} {c['name']} ({c['industry']})\n"
                f"    ▸ 買進股數：{c['suggested_shares']} 股\n"
                f"    ▸ 限價單上限：{c['limit_buy_price']:.2f} 元（開盤超過此價放棄不追）\n"
                f"    ▸ 成交後停損：{c['stop_trigger_price']:.2f} 元（預估最大風險 NT${c['risk_amount']:.0f}）{tp_txt}"
            )

    surge_list = dash.get("surge_radar") or []
    if surge_list:
        bear_warn = "（⚠️大盤空頭期僅供極短線快進快出，嚴守停損）" if not dash["market"]["allow_new_entries"] else ""
        lines.append(f"\n🚀 短線爆量飆股雷達{bear_warn}：")
        for s in surge_list[:4]:
            lu_tag = "🔥準漲停 " if s.get("is_near_limit_up") else ""
            lines.append(
                f"  ⚡ {lu_tag}{s['code']} {s['name']} [{s['market']}·{s['industry']}] 收 {s['close']} ({s['day_ret']*100:+.1f}%｜量 {s['vol_ratio']}x)\n"
                f"    ▸ 不追高上限 {s['limit_buy_price']:.2f}｜停損 {s['stop_trigger_price']:.2f}｜+20%目標 {s['tp20_price']:.2f}｜+30%目標 {s['tp30_price']:.2f}"
            )

    if etf:
        e62 = etf["etf_006208"]
        e63 = etf["etf_00631l"]
        lines.append(
            f"\n🏦 ETF 核心池提示：\n"
            f"  • 006208 ({e62['price']})：{e62['signal_label']}\n"
            f"  • 00631L ({e63['price']})：{e63['signal_label']}"
        )

    lines.append(f"\nℹ️ {meta['disclaimer']}")
    return "\n".join(lines)


def format_daily_telegram_message(snapshot: dict, stage: str = "final") -> str:
    if stage == "morning":
        return format_morning_order_ticket_message(snapshot)

    meta = snapshot["meta"]
    dash = snapshot["dashboard"]
    mkt = dash["market"]
    gm = dash["global_market"]
    etf = snapshot.get("etf", {})
    fwd = snapshot.get("forward_live", {})
    fwd_stats = fwd.get("stats", {})

    stage_map = {
        "midday": "🕛 12:51 盤中尾盤決策",
        "pre": "15:41 價量初篩",
        "final": "18:26 盤後定稿",
    }
    stage_tag = stage_map.get(stage, "18:26 盤後定稿")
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
            tp_line = (
                f"｜+20%目標 {c['tp20_price']:.2f} / +30%目標 {c['tp30_price']:.2f}"
                if "tp20_price" in c
                else ""
            )
            lines.append(
                f"  {badge}｜{c['code']} {c['name']} ({c['industry']}){ex_note}\n"
                f"    明日限價上限 {c['limit_buy_price']:.2f}｜停損 {c['stop_trigger_price']:.2f}｜建議 {c['suggested_shares']} 股{tp_line}\n"
                f"    AI：{c['ai_summary']}"
            )
    if rejected_n > 0:
        lines.append(f"  🛡️ 已自動排雷隱藏 {rejected_n} 檔處置/利空股")

    surge_list = dash.get("surge_radar") or []
    if surge_list:
        bear_warn = "（⚠️大盤空頭保護期，短線嚴守停損不戀戰）" if mkt["bear"] else ""
        lines.append(f"\n🚀 短線爆量飆股雷達{bear_warn}：")
        for s in surge_list[:5]:
            lu_tag = "🔥準漲停 " if s.get("is_near_limit_up") else ""
            lines.append(
                f"  ⚡ {lu_tag}{s['code']} {s['name']} [{s['market']}·{s['industry']}] "
                f"收 {s['close']} ({s['day_ret']*100:+.1f}%｜量 {s['vol_ratio']}x)\n"
                f"    上限 {s['limit_buy_price']:.2f}｜停損 {s['stop_trigger_price']:.2f}｜"
                f"漲停價 {s['limit_up_price']:.2f}｜+20%停利 {s['tp20_price']:.2f}｜+30%停利 {s['tp30_price']:.2f}"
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
