import React, { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Eye, EyeOff, RotateCcw, Search } from "lucide-react";
import { WatchStockItem } from "../aiDoctor";
import {
  computeOrderSuggestion,
  estimateNetPnl,
  estimateOrderCost,
  floorTwTick,
  fmtSignedReturnPct,
  MarketRiskContext,
  suggestShares,
} from "../paperStore";
import { isOddLotShares, resolveExecutionQuote } from "../simEngine";
import { isEtfCode } from "../stockLookup";
import { recommendBestAction } from "../strategyRecommender";
import {
  ChartBar,
  IntradayBar,
  OddLotQuote,
  RegulatoryAlert,
  TradeMode,
  TradeSide,
} from "../types";

interface Props {
  watchlist: WatchStockItem[];
  radarOrder?: string[];
  hiddenIds: string[];
  onToggleHide: (id: string) => void;
  onRestoreAllHidden: () => void;
  charts: Record<string, ChartBar[]>;
  liveCharts?: Record<string, ChartBar[]>;
  intradayCharts: Record<string, IntradayBar[]>;
  oddLotPrices?: Record<string, OddLotQuote>;
  regulatoryAlerts?: Record<string, RegulatoryAlert>;
  marketContext: MarketRiskContext;
  swingBudget: number;
  availableCash: number;
  isIntraday: boolean;
  wlMode: Record<string, "SWING" | "DAY_LONG" | "DAY_SHORT">;
  onChangeWlMode: (id: string, next: "SWING" | "DAY_LONG" | "DAY_SHORT") => void;
  wlCustomQty: Record<string, string>;
  onChangeWlQty: (id: string, val: string) => void;
  wlCustomPrice: Record<string, string>;
  onChangeWlPrice: (id: string, val: string) => void;
  recalcLevels: (
    entryPx: number,
    mode: TradeMode,
    side: TradeSide,
    code: string,
    name: string,
    defEntry: number,
    defStop: number,
    defTp: number,
    atr14: number
  ) => { stop: number; tp: number };
  onBuyWatchlist: (w: WatchStockItem) => void;
}

const COLLAPSE_STORAGE_KEY = "tw_sim_watchlist_collapsed_v1";

function fmtNtd(val: number): string {
  const sign = val > 0 ? "+" : "";
  return `${sign}NT$${Math.round(val).toLocaleString()}`;
}

export function SimWatchlistDrawer({
  watchlist,
  radarOrder = [],
  hiddenIds,
  onToggleHide,
  onRestoreAllHidden,
  charts,
  liveCharts,
  intradayCharts,
  oddLotPrices,
  regulatoryAlerts,
  marketContext,
  swingBudget,
  availableCash,
  isIntraday,
  wlMode,
  onChangeWlMode,
  wlCustomQty,
  onChangeWlQty,
  wlCustomPrice,
  onChangeWlPrice,
  recalcLevels,
  onBuyWatchlist,
}: Props) {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(COLLAPSE_STORAGE_KEY);
      if (saved !== null) return saved === "1";
    } catch {
      // ignore
    }
    return watchlist.length > 4;
  });
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [showHiddenList, setShowHiddenList] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSE_STORAGE_KEY, collapsed ? "1" : "0");
    } catch {
      // ignore
    }
  }, [collapsed]);

  const hiddenSet = useMemo(() => new Set(hiddenIds), [hiddenIds]);

  const orderedWatchlist = useMemo(() => {
    if (!radarOrder.length) return watchlist;
    const rankMap = new Map(radarOrder.map((c, idx) => [c.trim().toUpperCase(), idx]));
    return [...watchlist].sort((a, b) => {
      const ra = rankMap.get(a.code.trim().toUpperCase()) ?? 9999;
      const rb = rankMap.get(b.code.trim().toUpperCase()) ?? 9999;
      return ra - rb;
    });
  }, [watchlist, radarOrder]);

  const visibleList = useMemo(() => {
    const q = query.trim().toUpperCase();
    return orderedWatchlist.filter((w) => {
      if (hiddenSet.has(w.id)) return false;
      if (!q) return true;
      return w.code.toUpperCase().includes(q) || (w.name || "").toUpperCase().includes(q);
    });
  }, [orderedWatchlist, hiddenSet, query]);

  const hiddenItems = useMemo(
    () => orderedWatchlist.filter((w) => hiddenSet.has(w.id)),
    [orderedWatchlist, hiddenSet]
  );
  const hiddenCount = hiddenItems.length;
  const displayed = showAll ? visibleList : visibleList.slice(0, 5);

  if (watchlist.length === 0) return null;

  return (
    <div className="space-y-2 border-t border-slate-800 pt-2.5">
      {/* Collapsible Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-amber-300 hover:text-amber-200"
        >
          <Eye className="h-3.5 w-3.5" />
          <span>
            從我的自選觀察清單模擬下單（顯示 {visibleList.length} / 共 {watchlist.length} 檔）
          </span>
          {collapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
        </button>

        <div className="flex items-center gap-1.5 text-[10.5px]">
          {hiddenCount > 0 && (
            <>
              <button
                type="button"
                onClick={() => setShowHiddenList((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-semibold text-amber-300 hover:bg-amber-500/20"
              >
                <EyeOff className="h-3 w-3" />
                已隱藏 ({hiddenCount})
              </button>
              <button
                type="button"
                onClick={onRestoreAllHidden}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-panelSoft px-2 py-0.5 text-slate-300 hover:text-amber-300"
              >
                <RotateCcw className="h-3 w-3" />
                全還原
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            className="rounded-lg border border-slate-700 bg-panelSoft px-2 py-0.5 text-slate-300 hover:bg-slate-800"
          >
            {collapsed ? "展開清單" : "收合清單"}
          </button>
        </div>
      </div>

      {/* Individual Hidden Items Restore Strip */}
      {showHiddenList && hiddenCount > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-bgDeep/80 p-2 space-y-1.5 text-[11px]">
          <div className="text-amber-300 font-semibold">點選代號單獨恢復顯示：</div>
          <div className="flex flex-wrap gap-1.5">
            {hiddenItems.map((hw) => (
              <button
                key={hw.id}
                type="button"
                onClick={() => onToggleHide(hw.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-panelSoft px-2 py-1 text-slate-200 hover:border-amber-400 hover:text-amber-200"
              >
                <Eye className="h-3 w-3 text-amber-400" />
                <span className="font-bold">{hw.code}</span>
                <span className="text-slate-400">{hw.lastReport?.name || hw.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {!collapsed && (
        <div className="space-y-2">
          {/* Quick Search Bar when >= 4 items */}
          {watchlist.length >= 4 && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="快速篩選代號或名稱（例如 2330、台積電）…"
                className="w-full rounded-xl border border-slate-700 bg-bgDeep py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500"
              />
            </div>
          )}

          {displayed.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-panelSoft p-3 text-center text-xs text-slate-400">
              目前無符合條件的自選標的（可清除搜尋或還原已隱藏標的）。
            </div>
          ) : (
            displayed.map((w) => {
              const rep = w.lastReport;
              const bars = liveCharts?.[w.code] ?? charts[w.code] ?? rep?.bars;
              const bestRec = recommendBestAction({
                code: w.code,
                name: rep?.name || w.name,
                bars,
                intradayBars: intradayCharts[w.code],
                fallbackPrice: rep?.close || w.avgPrice,
                marketBear: marketContext.bear,
                availableCash,
                regulatoryAlert: regulatoryAlerts?.[w.code.trim().toUpperCase()],
              });

              const defaultWlKey: "SWING" | "DAY_LONG" | "DAY_SHORT" =
                bestRec.recommendedMode === "DAY_TRADE"
                  ? bestRec.recommendedSide === "SHORT"
                    ? "DAY_SHORT"
                    : "DAY_LONG"
                  : "SWING";
              const sel = wlMode[w.id] ?? defaultWlKey;
              const mode: TradeMode = sel === "SWING" ? "SWING" : "DAY_TRADE";
              const side: TradeSide = sel === "DAY_SHORT" ? "SHORT" : "LONG";

              const adv = computeOrderSuggestion({
                code: w.code,
                name: rep?.name || w.name,
                tradeMode: mode,
                side,
                budget: swingBudget,
                availableCash,
                bars,
                intradayBars: intradayCharts[w.code],
                fallbackPrice: rep?.close || w.avgPrice,
                marketBear: marketContext.bear,
              });

              const defBoardPx = adv?.suggestedEntry ?? rep?.limitBuyPrice ?? 0;
              const hasCustomPx =
                (wlCustomPrice[w.id] ?? "").trim() !== "" && Number(wlCustomPrice[w.id]) > 0;

              const rawQty = (wlCustomQty[w.id] ?? "").trim();
              const preliminarySh =
                rawQty !== "" && Number(rawQty) > 0
                  ? Math.floor(Number(rawQty))
                  : adv?.suggestedShares ?? (mode === "DAY_TRADE" ? 0 : rep?.suggestedShares ?? 1);

              const oddResolved =
                !hasCustomPx && defBoardPx > 0 && isOddLotShares(preliminarySh)
                  ? resolveExecutionQuote({
                      code: w.code,
                      shares: preliminarySh,
                      action: side === "SHORT" ? "SELL" : "BUY",
                      boardPrice: defBoardPx,
                      snapshotOddQuote: oddLotPrices?.[w.code.trim().toUpperCase()],
                    })
                  : null;

              const effPx = hasCustomPx
                ? Number(wlCustomPrice[w.id])
                : oddResolved?.price ?? defBoardPx;

              const { stop: effStop, tp: effTp } =
                (hasCustomPx || oddResolved) && adv
                  ? recalcLevels(
                      effPx,
                      mode,
                      side,
                      w.code,
                      rep?.name || w.name,
                      adv.suggestedEntry,
                      adv.suggestedStop,
                      adv.suggestedTakeProfit,
                      adv.atr14
                    )
                  : {
                      stop: adv?.suggestedStop ?? rep?.stopPrice ?? 0,
                      tp: adv?.suggestedTakeProfit ?? 0,
                    };

              const riskGap = Math.abs(effPx - effStop);
              const defSh =
                effPx > 0 && effStop > 0 && riskGap > 0
                  ? suggestShares(
                      swingBudget,
                      effPx,
                      Math.max(0.01, effPx - riskGap),
                      mode === "DAY_TRADE"
                    )
                  : preliminarySh;
              const effSh = rawQty !== "" && Number(rawQty) > 0 ? Math.floor(Number(rawQty)) : defSh;
              const estWithFee = effPx > 0 ? estimateOrderCost(effPx, effSh) : 0;
              const isDt = mode === "DAY_TRADE";
              const stopNetPnl =
                effPx > 0 && effStop > 0
                  ? estimateNetPnl(effPx, effStop, effSh, isDt, side, w.code)
                  : 0;
              const tpNetPnl =
                effPx > 0 && effTp > 0
                  ? estimateNetPnl(effPx, effTp, effSh, isDt, side, w.code)
                  : 0;

              return (
                <div
                  key={w.id}
                  className="rounded-xl border border-amber-500/20 bg-panelSoft px-3 py-2 text-xs space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-white">
                        {w.code} {rep?.name || w.name}
                      </span>
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                          bestRec.tone === "buy"
                            ? "bg-red-500/20 text-red-300 border border-red-500/30"
                            : bestRec.tone === "sell"
                            ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                            : "bg-slate-700/80 text-slate-300"
                        }`}
                      >
                        {bestRec.biasLabel} · {bestRec.actionLabel}
                      </span>
                      {oddResolved && (
                        <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">
                          {oddResolved.sourceLabel} {oddResolved.price.toFixed(2)}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => onToggleHide(w.id)}
                      title="暫時隱藏此自選項目（可隨時還原）"
                      className="inline-flex items-center gap-0.5 rounded-lg border border-slate-700 bg-bgDeep px-1.5 py-0.5 text-[10px] text-slate-400 hover:text-amber-300"
                    >
                      <EyeOff className="h-3 w-3" />
                      隱藏
                    </button>
                  </div>

                  <div className="text-[10.5px] text-slate-400">{bestRec.reason}</div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <div className="inline-flex rounded-lg border border-slate-700 bg-bgDeep p-0.5 text-[10.5px]">
                        {[
                          { k: "SWING" as const, l: "波段多" },
                          { k: "DAY_LONG" as const, l: "當沖多" },
                          { k: "DAY_SHORT" as const, l: "當沖空" },
                        ].map((o) => (
                          <button
                            key={o.k}
                            type="button"
                            onClick={() => onChangeWlMode(w.id, o.k)}
                            className={`rounded px-2 py-0.5 font-semibold ${
                              sel === o.k ? "bg-amber-500 text-slate-950" : "text-slate-400"
                            }`}
                          >
                            {o.l}
                          </button>
                        ))}
                      </div>
                      <input
                        type="number"
                        inputMode="decimal"
                        step="0.05"
                        value={wlCustomPrice[w.id] ?? ""}
                        onChange={(e) => onChangeWlPrice(w.id, e.target.value)}
                        onBlur={() => {
                          const v = Number(wlCustomPrice[w.id]);
                          if (v > 0) {
                            const aligned = floorTwTick(v, isEtfCode(w.code));
                            if (Math.abs(aligned - v) > 1e-6) {
                              onChangeWlPrice(w.id, String(aligned));
                            }
                          }
                        }}
                        placeholder={`價 ${effPx > 0 ? effPx.toFixed(2) : "—"}`}
                        className="w-24 rounded-lg border border-slate-700 bg-bgDeep px-2 py-1.5 text-[11px] text-slate-100"
                      />
                      <input
                        type="number"
                        inputMode="numeric"
                        min={isDt ? 1000 : 1}
                        step={isDt ? 1000 : 1}
                        value={wlCustomQty[w.id] ?? ""}
                        onChange={(e) => onChangeWlQty(w.id, e.target.value)}
                        placeholder={`${defSh}股`}
                        className="w-20 rounded-lg border border-slate-700 bg-bgDeep px-2 py-1.5 text-[11px] text-slate-100"
                      />
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-[10.5px] text-slate-400">
                        含費 NT${estWithFee.toLocaleString()} · 損{" "}
                        <span className="text-twDown">{fmtNtd(stopNetPnl)}</span> · 利{" "}
                        <span className="text-twUp">
                          {fmtSignedReturnPct(effPx, effTp, side)} ({fmtNtd(tpNetPnl)})
                        </span>
                      </span>
                      <button
                        type="button"
                        disabled={effPx <= 0 || effSh <= 0}
                        onClick={() => onBuyWatchlist(w)}
                        className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                      >
                        {isIntraday ? "模擬下單" : "預約下單"}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}

          {visibleList.length > 5 && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="w-full rounded-xl border border-slate-800 bg-bgDeep py-1.5 text-center text-[11px] font-semibold text-slate-300 hover:border-amber-500/40 hover:text-amber-300"
            >
              {showAll
                ? "只顯示前 5 筆"
                : `展開其餘 ${visibleList.length - 5} 檔自選觀察股`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
