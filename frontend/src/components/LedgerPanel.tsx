import React, { useEffect, useMemo, useState } from "react";
import { NotebookPen, Trash2 } from "lucide-react";
import { LedgerEntry, LedgerKind, replayLedger } from "../ledger";
import {
  computeOrderSuggestion,
  estimateNetPnl,
  estimateOrderCost,
} from "../paperStore";
import { lookupStockAsync, lookupStockSync, StockMeta } from "../stockLookup";
import { ChartBar, IntradayBar } from "../types";
import { KLineChart } from "./KLineChart";

interface Props {
  kind: LedgerKind;
  title: string;
  hint: string;
  entries: LedgerEntry[];
  today: string;
  latestPrices: Record<string, number>;
  charts?: Record<string, ChartBar[]>;
  intradayCharts?: Record<string, IntradayBar[]>;
  marketBear?: boolean;
  stockDirectory?: Record<string, string[]>;
  finmindToken?: string;
  onAdd: (entry: LedgerEntry) => void;
  onDelete: (id: string) => void;
  notify: (msg: string) => void;
}

const ETF_QUICK_PRESETS = [
  { code: "006208", name: "富邦台50" },
  { code: "00631L", name: "台灣50正2" },
  { code: "00632R", name: "台灣50反1" },
  { code: "0050", name: "元大台灣50" },
  { code: "00878", name: "國泰永續高股息" },
  { code: "0056", name: "元大高股息" },
  { code: "00919", name: "群益台灣精選高息" },
];

function twColor(val: number): string {
  if (val > 0) return "text-twUp";
  if (val < 0) return "text-twDown";
  return "text-slate-300";
}

function fmtNtd(val: number): string {
  const sign = val > 0 ? "+" : "";
  return `${sign}NT$${Math.round(val).toLocaleString()}`;
}

export function LedgerPanel({
  kind,
  title,
  hint,
  entries,
  today,
  latestPrices,
  charts = {},
  intradayCharts = {},
  marketBear = false,
  stockDirectory,
  finmindToken,
  onAdd,
  onDelete,
  notify,
}: Props) {
  const mine = useMemo(() => entries.filter((e) => e.kind === kind), [entries, kind]);
  const replay = useMemo(() => replayLedger(mine), [mine]);

  const [date, setDate] = useState(today);
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [code, setCode] = useState(kind === "ETF" ? "006208" : "");
  const [resolved, setResolved] = useState<StockMeta | null>(null);
  const [shares, setShares] = useState("");
  const [price, setPrice] = useState("");
  const [note, setNote] = useState("");
  const [openChartCode, setOpenChartCode] = useState<string | null>(null);

  useEffect(() => {
    const c = code.trim().toUpperCase();
    if (!c) {
      setResolved(null);
      return;
    }
    const presetHit = ETF_QUICK_PRESETS.find((o) => o.code === c);
    const syncHit = lookupStockSync(c, stockDirectory);
    if (syncHit) {
      setResolved(syncHit);
      return;
    }
    if (presetHit) {
      setResolved({ name: presetHit.name, industry: "ETF" });
      return;
    }
    if (c.length >= 4) {
      let active = true;
      lookupStockAsync(c, stockDirectory, finmindToken).then((meta) => {
        if (active) setResolved(meta);
      });
      return () => {
        active = false;
      };
    } else {
      setResolved(null);
    }
  }, [code, kind, stockDirectory, finmindToken]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const qty = Math.floor(Number(shares));
    const px = Number(price);
    const c = code.trim().toUpperCase();
    if (!c || !date || qty <= 0 || px <= 0) {
      notify("請填寫代號、股數與成交均價");
      return;
    }
    const presetHit = ETF_QUICK_PRESETS.find((o) => o.code === c);
    const meta =
      resolved || (await lookupStockAsync(c, stockDirectory, finmindToken));
    const finalName = meta?.name && meta.name !== c ? meta.name : presetHit?.name ?? c;
    const finalInd = kind === "ETF" ? (meta?.industry && meta.industry !== "台股個股" ? meta.industry : "ETF") : meta.industry;

    const entry: LedgerEntry = {
      id: `${Date.now()}-${c}-${Math.random().toString(36).slice(2, 6)}`,
      kind,
      date,
      code: c,
      name: finalName,
      industry: finalInd,
      side,
      shares: qty,
      price: px,
      note: note.trim(),
    };
    const test = replayLedger([...mine, entry]);
    if (test.errors.length > replay.errors.length) {
      notify(test.errors[test.errors.length - 1]);
      return;
    }
    onAdd(entry);
    setShares("");
    setPrice("");
    setNote("");
    notify(
      `已記錄 ${side === "BUY" ? "買進" : "賣出"} ${c} ${finalName} (${finalInd}) ${qty} 股 @ ${px}`
    );
  };

  const inputCls =
    "w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-xs text-slate-100";
  const sorted = [...mine].sort((a, b) =>
    a.date < b.date ? 1 : a.date > b.date ? -1 : 0
  );

  return (
    <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-3">
      <div>
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          <NotebookPen className="h-4 w-4 text-amber-400" />
          {title}
        </h3>
        <p className="mt-0.5 text-[11px] text-slate-400">{hint}</p>
      </div>

      {/* Current holdings derived from ledger (with Cathay Net PnL, Suggested Stop-Loss & K-Line!) */}
      {replay.holdings.length > 0 && (
        <div className="space-y-2">
          {replay.holdings.map((h) => {
            const bars = charts[h.code] ?? [];
            const iBars = intradayCharts[h.code] ?? [];
            const px =
              latestPrices[h.code] ??
              (bars.length > 0 ? bars[bars.length - 1].close : undefined);
            const costWithFee = estimateOrderCost(h.avgPrice, h.shares);
            const netUnreal =
              px && px > 0
                ? estimateNetPnl(h.avgPrice, px, h.shares, false, "LONG", h.code)
                : null;
            const netPct =
              netUnreal !== null && costWithFee > 0 ? netUnreal / costWithFee : null;
            const adv = computeOrderSuggestion({
              code: h.code,
              name: h.name,
              tradeMode: "SWING",
              side: "LONG",
              budget: Math.max(40000, costWithFee),
              bars,
              intradayBars: iBars,
              fallbackPrice: px ?? h.avgPrice,
              marketBear,
            });
            const stopPx = adv?.suggestedStop ?? 0;
            const stopNetPnl =
              stopPx > 0
                ? estimateNetPnl(h.avgPrice, stopPx, h.shares, false, "LONG", h.code)
                : null;
            const showChart = openChartCode === h.code;

            return (
              <div
                key={h.code}
                className="rounded-xl border border-slate-800 bg-panelSoft p-3 space-y-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <strong className="text-sm text-slate-100">
                      {h.code} {h.name}
                    </strong>{" "}
                    <span className="text-[11px] text-slate-400">
                      ({h.industry}) · {h.shares.toLocaleString()} 股 · 均價 {h.avgPrice.toFixed(2)} · 成本(含費) NT$
                      {costWithFee.toLocaleString()}
                    </span>
                  </div>
                  <div className="text-right">
                    {px ? (
                      <div className="text-[11px] text-slate-300">
                        現價 <strong className="text-slate-100">{px.toFixed(2)}</strong>
                      </div>
                    ) : null}
                    {netUnreal !== null && (
                      <div className={`font-bold ${twColor(netUnreal)}`}>
                        預估實賺 {fmtNtd(netUnreal)}
                        {netPct !== null
                          ? ` (${netPct >= 0 ? "+" : ""}${(netPct * 100).toFixed(2)}%)`
                          : ""}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300 border-t border-slate-800/80 pt-1.5">
                  <span>
                    {stopPx > 0 ? (
                      <>
                        建議停損 <strong className="text-twDown">{stopPx.toFixed(2)}</strong>
                        {stopNetPnl !== null ? (
                          <span className="text-slate-400">
                            （觸停損實損益 <strong className={twColor(stopNetPnl)}>{fmtNtd(stopNetPnl)}</strong>）
                          </span>
                        ) : null}
                        {adv?.suggestedTakeProfit ? (() => {
                          const tpNet = estimateNetPnl(
                            h.avgPrice,
                            adv.suggestedTakeProfit,
                            h.shares,
                            false,
                            "LONG",
                            h.code
                          );
                          return (
                            <span className="text-slate-400">
                              {" "}· 參考目標{" "}
                              <strong className="text-twUp">
                                {adv.suggestedTakeProfit.toFixed(2)} ({fmtNtd(tpNet)})
                              </strong>
                            </span>
                          );
                        })() : null}
                      </>
                    ) : (
                      <span className="text-slate-400">尚無 K 線資料（已扣除買賣手續費 2.8折與證交稅）</span>
                    )}
                  </span>
                  {bars.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setOpenChartCode(showChart ? null : h.code)}
                      className="rounded-lg border border-slate-700 bg-bgDeep px-2.5 py-1 text-[11px] font-semibold text-amber-300 hover:bg-slate-800"
                    >
                      {showChart ? "收合 K 線" : "📈 查看 K 線"}
                    </button>
                  )}
                </div>

                {showChart && bars.length > 0 && (
                  <KLineChart
                    bars={bars}
                    intradayBars={iBars}
                    entryPrice={h.avgPrice}
                    stopPrice={stopPx > 0 ? stopPx : undefined}
                    targetPrice={adv?.suggestedTakeProfit}
                    height={195}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Streamlined Form: Free Code Input for BOTH Stocks & Any ETF + Quick ETF Preset Chips */}
      <form onSubmit={submit} className="space-y-2">
        {kind === "ETF" && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-slate-400">常用 ETF 快選（或下方自由輸入任何代號）：</span>
            {ETF_QUICK_PRESETS.map((o) => (
              <button
                key={o.code}
                type="button"
                onClick={() => setCode(o.code)}
                className={`rounded-lg border px-2 py-0.5 transition ${
                  code.trim().toUpperCase() === o.code
                    ? "border-amber-400 bg-amber-500/20 text-amber-200 font-semibold"
                    : "border-slate-700 bg-panelSoft text-slate-300 hover:border-slate-500"
                }`}
              >
                {o.code} {o.name}
              </button>
            ))}
          </div>
        )}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={inputCls}
          />
          <select
            value={side}
            onChange={(e) => setSide(e.target.value as "BUY" | "SELL")}
            className={inputCls}
          >
            <option value="BUY">買進</option>
            <option value="SELL">賣出</option>
          </select>
          <div className="col-span-2 flex items-center gap-2">
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={
                kind === "ETF"
                  ? "輸入任意 ETF 代號 (如 006208 / 00632R / 00878)"
                  : "輸入股票代號 (如 2330)"
              }
              className={inputCls}
            />
            {resolved && (
              <span className="shrink-0 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-medium text-amber-300">
                {resolved.name} · {resolved.industry}
              </span>
            )}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <input
            type="number"
            inputMode="numeric"
            value={shares}
            onChange={(e) => setShares(e.target.value)}
            placeholder="實際股數"
            className={inputCls}
          />
          <input
            type="number"
            inputMode="decimal"
            step="0.01"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="成交均價"
            className={inputCls}
          />
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="備註（選填）"
            className={`${inputCls} col-span-2 sm:col-span-1`}
          />
        </div>
        <button
          type="submit"
          className="w-full rounded-xl bg-red-500 py-2 text-xs font-semibold text-white hover:bg-red-600"
        >
          記錄這筆{side === "BUY" ? "買進" : "賣出"}
        </button>
      </form>

      {replay.errors.length > 0 && (
        <p className="rounded-xl bg-red-500/10 px-3 py-2 text-[11px] text-red-300">
          帳本異常：{replay.errors[0]}（請刪除有誤的紀錄）
        </p>
      )}

      {/* Entry list */}
      {sorted.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] text-slate-400">
            流水帳（新到舊，共 {sorted.length} 筆）
          </div>
          {sorted.map((e) => (
            <div
              key={e.id}
              className="flex items-center justify-between gap-2 rounded-xl bg-panelSoft px-3 py-2 text-xs"
            >
              <span>
                <span className="text-slate-400">{e.date}</span>{" "}
                <strong className={e.side === "BUY" ? "text-twUp" : "text-twDown"}>
                  {e.side === "BUY" ? "買" : "賣"}
                </strong>{" "}
                {e.code} {e.name} ({e.industry}) · {e.shares.toLocaleString()} 股 @{" "}
                {e.price}
                {e.note ? (
                  <span className="block text-[11px] text-slate-500">{e.note}</span>
                ) : null}
              </span>
              <button
                onClick={() => onDelete(e.id)}
                aria-label="刪除"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-800 hover:text-red-400"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
