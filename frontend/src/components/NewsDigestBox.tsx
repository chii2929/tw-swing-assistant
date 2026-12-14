import React, { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, ExternalLink, Newspaper } from "lucide-react";
import { RegulatoryAlert, StockNewsDigest } from "../types";

interface Props {
  code: string;
  name?: string;
  digest?: StockNewsDigest;
  regulatoryAlert?: RegulatoryAlert;
  compact?: boolean;
}

export function NewsDigestBox({ code, name, digest, regulatoryAlert, compact = false }: Props) {
  const [expanded, setExpanded] = useState(false);
  const clean = code.trim().toUpperCase();
  const yahooUrl = digest?.yahoo_url || `https://tw.stock.yahoo.com/quote/${clean}.TW/news`;
  const moneylinkUrl =
    digest?.moneylink_url ||
    `https://ww2.money-link.com.tw/RealtimeNews/NewsList.aspx?keyword=${encodeURIComponent(clean)}`;

  const dir = digest?.direction ?? "NEUTRAL";
  const badgeCls =
    dir === "BULLISH"
      ? "border-red-500/40 bg-red-500/15 text-red-300"
      : dir === "BEARISH"
      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
      : dir === "MIXED"
      ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
      : "border-slate-700 bg-slate-800/80 text-slate-300";

  const boxCls =
    dir === "BULLISH"
      ? "border-red-500/25 bg-red-500/5"
      : dir === "BEARISH"
      ? "border-emerald-500/25 bg-emerald-500/5"
      : dir === "MIXED"
      ? "border-amber-500/25 bg-amber-500/5"
      : "border-slate-800 bg-bgDeep/60";

  const items = digest?.items ?? [];

  const regCls =
    regulatoryAlert?.level === "DISPOSITION"
      ? "border-red-500/60 bg-red-500/15 text-red-200"
      : regulatoryAlert?.level === "PENDING_DISPOSITION"
      ? "border-orange-500/60 bg-orange-500/15 text-orange-200"
      : "border-amber-500/50 bg-amber-500/15 text-amber-200";

  return (
    <div className="space-y-1.5">
      {regulatoryAlert && (
        <div className={`rounded-xl border px-3 py-2 text-[11px] space-y-0.5 ${regCls}`}>
          <div className="flex flex-wrap items-center justify-between gap-1 font-bold">
            <span className="inline-flex items-center gap-1">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {regulatoryAlert.badge}
            </span>
            {regulatoryAlert.period && (
              <span className="rounded bg-black/30 px-1.5 py-0.5 text-[10px]">
                處置期：{regulatoryAlert.period}
              </span>
            )}
          </div>
          <div className="text-[10.5px] opacity-90">
            原因：{regulatoryAlert.reason}
          </div>
          <div className="text-[10px] opacity-80">
            提醒：{regulatoryAlert.measures}
          </div>
        </div>
      )}

      <div className={`rounded-xl border p-2.5 text-[11px] space-y-1.5 ${boxCls}`}>
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 font-bold text-slate-200">
            <Newspaper className="h-3.5 w-3.5 text-sky-400" />
            新聞白話解讀
          </span>
          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badgeCls}`}>
            {digest?.direction_label || "📰 雲端下次排程自動抓取摘要"}
          </span>
        </div>
        <div className="flex items-center gap-2 text-[10px]">
          <a
            href={yahooUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 text-sky-300 hover:underline"
          >
            Yahoo股市 <ExternalLink className="h-2.5 w-2.5" />
          </a>
          <a
            href={moneylinkUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 text-amber-300 hover:underline"
          >
            富聯網 <ExternalLink className="h-2.5 w-2.5" />
          </a>
        </div>
      </div>

      <p className="text-slate-200 leading-relaxed">
        {digest?.plain_summary ||
          `${name || clean}(${clean}) 已加入追蹤，下次雲端排程（盤中／收盤）將自動彙整 Yahoo奇摩股市與富聯網最新新聞並解讀股價影響方向；也可直接點擊右上連結查看即時新聞。`}
      </p>

      {items.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-slate-400 hover:text-slate-200"
          >
            {expanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            {expanded ? "收合" : "查看"}近 7 日相關新聞 ({items.length} 則
            {digest?.sources?.length ? ` · ${digest.sources.slice(0, 2).join("、")}` : ""})
          </button>
          {(expanded || !compact) && expanded && (
            <ul className="mt-1.5 space-y-1 border-t border-slate-800/80 pt-1.5">
              {items.map((it, idx) => {
                const tag =
                  it.sentiment === "BULLISH"
                    ? "📈"
                    : it.sentiment === "BEARISH"
                    ? "📉"
                    : it.sentiment === "MIXED"
                    ? "⚖️"
                    : "📰";
                return (
                  <li key={idx} className="flex items-start justify-between gap-2 text-[10.5px]">
                    <div className="min-w-0">
                      <span className="mr-1">{tag}</span>
                      {it.link ? (
                        <a
                          href={it.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-slate-200 hover:text-sky-300 hover:underline"
                        >
                          {it.title}
                        </a>
                      ) : (
                        <span className="text-slate-200">{it.title}</span>
                      )}
                    </div>
                    <span className="shrink-0 text-[10px] text-slate-500">
                      {it.source} · {it.published_at.slice(5)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      </div>
    </div>
  );
}
