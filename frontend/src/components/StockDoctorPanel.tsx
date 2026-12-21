import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Bell,
  CheckCircle2,
  GripVertical,
  KeyRound,
  Loader2,
  PlusCircle,
  RefreshCw,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  diagnoseStockOnDemand,
  StockDiagnosisReport,
  WatchStockItem,
} from "../aiDoctor";
import { useLongPressReorder } from "../hooks/useLongPressReorder";
import { HoldingSummary } from "../ledger";
import {
  ceilTwTick,
  estimateNetPnl,
  estimateOrderCost,
  floorTwTick,
  fmtSignedReturnPct,
  suggestShares,
} from "../paperStore";
import {
  normalizeCode,
  reorderCodesList,
  sortItemsByRadarOrder,
} from "../orderSync";
import { isEtfCode, isInverseEtf, lookupStockAsync, lookupStockSync } from "../stockLookup";
import { RegulatoryAlert, StockNewsDigest, TradeMode, TradeSide, WatchlistDailyUpdate } from "../types";
import { KLineChart } from "./KLineChart";
import { NewsDigestBox } from "./NewsDigestBox";

interface Props {
  watchlist: WatchStockItem[];
  ledgerHoldings: HoldingSummary[];
  swingBudget: number;
  marketBear?: boolean;
  finmindToken: string;
  geminiApiKey: string;
  intradayProxyUrl?: string;
  stockDirectory?: Record<string, string[]>;
  tradeDate?: string;
  watchlistUpdates?: WatchlistDailyUpdate[];
  newsDigests?: Record<string, StockNewsDigest>;
  regulatoryAlerts?: Record<string, RegulatoryAlert>;
  radarOrder?: string[];
  radarHiddenCodes?: string[];
  onChangeRadarOrder?: (next: string[]) => void;
  onRemoveCloudCode?: (code: string) => void;
  onChangeWatchlist: (next: WatchStockItem[], focusCode?: string) => void;
  onSaveKeys: (finmind: string, gemini: string) => void;
  onSimBuy?: (
    item: WatchStockItem,
    customShares?: number,
    tradeMode?: TradeMode,
    customPrice?: number,
    side?: TradeSide
  ) => void;
  notify: (msg: string) => void;
}

export function StockDoctorPanel({
  watchlist,
  ledgerHoldings,
  swingBudget,
  marketBear,
  finmindToken,
  geminiApiKey,
  intradayProxyUrl,
  stockDirectory,
  tradeDate,
  watchlistUpdates,
  newsDigests,
  regulatoryAlerts,
  radarOrder = [],
  radarHiddenCodes = [],
  onChangeRadarOrder,
  onRemoveCloudCode,
  onChangeWatchlist,
  onSaveKeys,
  onSimBuy,
  notify,
}: Props) {
  const [code, setCode] = useState("");
  const [mode, setMode] = useState<"HOLDING" | "WATCHING">("WATCHING");
  const [shares, setShares] = useState("");
  const [avgPrice, setAvgPrice] = useState("");
  const [runningId, setRunningId] = useState<string | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [showKeyBox, setShowKeyBox] = useState(false);
  const [fmKeyInput, setFmKeyInput] = useState(finmindToken);
  const [gmKeyInput, setGmKeyInput] = useState(geminiApiKey);
  const [openChartId, setOpenChartId] = useState<string | null>(null);
  const [customQtyMap, setCustomQtyMap] = useState<Record<string, string>>({});
  const [customPriceMap, setCustomPriceMap] = useState<Record<string, string>>({});
  const [tradeModeMap, setTradeModeMap] = useState<
    Record<string, "SWING" | "DAY_LONG" | "DAY_SHORT">
  >({});
  const autoRefreshedDateRef = useRef<string>("");
  const watchlistRef = useRef<WatchStockItem[]>(watchlist);
  watchlistRef.current = watchlist;

  const [cloudDragCode, setCloudDragCode] = useState<string | null>(null);
  const [cloudOverCode, setCloudOverCode] = useState<string | null>(null);
  const [justAddedCode, setJustAddedCode] = useState<string | null>(null);
  const [asyncHint, setAsyncHint] = useState<{
    code: string;
    name: string;
    industry: string;
  } | null>(null);
  const [lookingUpCode, setLookingUpCode] = useState(false);

  const cleanInputCode = normalizeCode(code);
  const syncInputHint = useMemo(() => {
    if (!cleanInputCode) return null;
    const fromDir = lookupStockSync(cleanInputCode, stockDirectory);
    if (fromDir) return fromDir;
    const fromCloud = (watchlistUpdates ?? []).find(
      (u) => normalizeCode(u.code) === cleanInputCode
    );
    if (fromCloud && fromCloud.name && fromCloud.name !== cleanInputCode) {
      return { name: fromCloud.name, industry: fromCloud.industry || "台股" };
    }
    const fromWl = watchlist.find((w) => normalizeCode(w.code) === cleanInputCode);
    const wlName = fromWl?.lastReport?.name || fromWl?.name;
    if (wlName && wlName !== cleanInputCode) {
      return { name: wlName, industry: fromWl?.lastReport?.industry || "台股" };
    }
    return null;
  }, [cleanInputCode, stockDirectory, watchlistUpdates, watchlist]);

  // Auto-resolve stock name via FinMind when typing a 4-6 char code not in local directory
  useEffect(() => {
    if (!cleanInputCode || syncInputHint || !/^[0-9]{4,6}[A-Z]?$/.test(cleanInputCode)) {
      setAsyncHint(null);
      setLookingUpCode(false);
      return;
    }
    let cancelled = false;
    setLookingUpCode(true);
    const timer = window.setTimeout(() => {
      lookupStockAsync(cleanInputCode, stockDirectory, finmindToken)
        .then((meta) => {
          if (cancelled) return;
          if (meta && meta.name && normalizeCode(meta.name) !== cleanInputCode) {
            setAsyncHint({
              code: cleanInputCode,
              name: meta.name,
              industry: meta.industry,
            });
          } else {
            setAsyncHint(null);
          }
        })
        .catch(() => {
          if (!cancelled) setAsyncHint(null);
        })
        .finally(() => {
          if (!cancelled) setLookingUpCode(false);
        });
    }, 240);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cleanInputCode, syncInputHint, stockDirectory, finmindToken]);

  const resolvedInputHint =
    syncInputHint ||
    (asyncHint && asyncHint.code === cleanInputCode
      ? { name: asyncHint.name, industry: asyncHint.industry }
      : null);

  // Sync display order of BOTH Cloud Schedule (`watchlistUpdates`) and Local Watchlist with LiveRadarPanel (`radarOrder`)
  const hiddenSet = useMemo(
    () => new Set(radarHiddenCodes.map((c) => normalizeCode(c))),
    [radarHiddenCodes]
  );

  // Merge cloud `watchlistUpdates` + any newly added local `watchlist` items in CONSISTENT order
  // (no reverse unshift!) so top summary list, lower cards, AND 盤中盯盤 stay 100% aligned!
  const orderedCloudUpdates = useMemo(() => {
    const cloudList = (watchlistUpdates ?? []).filter(
      (wu) => !hiddenSet.has(normalizeCode(wu.code))
    );
    const seen = new Set(cloudList.map((wu) => normalizeCode(wu.code)));
    const localOnly: WatchlistDailyUpdate[] = [];

    for (const w of watchlist) {
      const clean = normalizeCode(w.code);
      if (!clean || seen.has(clean) || hiddenSet.has(clean)) continue;
      seen.add(clean);
      const rep = w.lastReport;
      const dir = lookupStockSync(clean, stockDirectory);
      localOnly.push({
        code: clean,
        name: rep?.name || (w.name && w.name !== clean ? w.name : dir?.name || clean),
        industry: rep?.industry || dir?.industry || "自選觀察",
        trade_date: rep?.evaluatedAt || tradeDate || "",
        close: rep?.close ?? 0,
        day_ret: rep?.dayChangePct ?? 0,
        ma10: rep?.ma10 ?? null,
        ma20: rep?.ma20 ?? null,
        ma60: rep?.ma60 ?? null,
        atr14: rep?.atr14 ?? 0,
        limit_buy_price: rep?.limitBuyPrice ?? 0,
        stop_trigger_price: rep?.stopPrice ?? 0,
        suggested_shares: rep?.suggestedShares ?? 0,
        est_cost: rep ? Math.round(rep.limitBuyPrice * rep.suggestedShares) : 0,
        verdict_badge: rep?.verdictBadge || (runningId === w.id ? "⏳ AI 即時評估中…" : "🆕 已同步追蹤（待評估）"),
        verdict_tone: rep?.verdictTone || "warn",
        action_plan: rep?.actionPlan || "已同步至自選診斷與盤中盯盤",
      });
    }

    const merged: WatchlistDailyUpdate[] = [...localOnly, ...cloudList];
    return sortItemsByRadarOrder(merged, (wu) => wu.code, radarOrder);
  }, [watchlistUpdates, watchlist, radarOrder, hiddenSet, stockDirectory, tradeDate, runningId]);

  const orderedWatchlist = useMemo(() => {
    return sortItemsByRadarOrder(watchlist, (w) => w.code, radarOrder);
  }, [watchlist, radarOrder]);

  const cloudHeaderDate = useMemo(() => {
    if (tradeDate && /^\d{4}-\d{2}-\d{2}$/.test(tradeDate)) return tradeDate;
    const dates = (watchlistUpdates ?? [])
      .map((u) => u.trade_date)
      .filter((d): d is string => Boolean(d && /^\d{4}-\d{2}-\d{2}$/.test(d)))
      .sort();
    return dates[dates.length - 1] || orderedCloudUpdates[0]?.trade_date || "";
  }, [tradeDate, watchlistUpdates, orderedCloudUpdates]);

  const reorderDocCodes = (fromCode: string, toCode: string) => {
    if (!onChangeRadarOrder || normalizeCode(fromCode) === normalizeCode(toCode)) return;
    const visibleCodes = [
      ...orderedCloudUpdates.map((wu) => wu.code),
      ...orderedWatchlist.map((w) => w.code),
    ];
    const next = reorderCodesList(radarOrder, visibleCodes, fromCode, toCode);
    onChangeRadarOrder(next);
  };

  const docTouchDrag = useLongPressReorder(
    onChangeRadarOrder ? reorderDocCodes : undefined,
    260
  );
  const cloudTouchDrag = useLongPressReorder(
    onChangeRadarOrder ? reorderDocCodes : undefined,
    240
  );

  const runDiagnosis = async (target: WatchStockItem, listSnapshot?: WatchStockItem[]) => {
    setRunningId(target.id);
    try {
      const report = await diagnoseStockOnDemand(
        target,
        swingBudget,
        finmindToken,
        geminiApiKey,
        marketBear,
        intradayProxyUrl,
        stockDirectory
      );
      // Merge into LATEST watchlistRef.current (never overwrite concurrent user additions!)
      const base = watchlistRef.current.some((w) => w.id === target.id)
        ? watchlistRef.current
        : listSnapshot ?? [target, ...watchlistRef.current];
      const updated = base.map((w) =>
        w.id === target.id
          ? { ...w, name: report.name, lastReport: report }
          : w
      );
      watchlistRef.current = updated;
      onChangeWatchlist(updated);
      notify(`${report.code} ${report.name} 評估完成！`);
    } catch (e) {
      notify(e instanceof Error ? e.message : "評估失敗，請稍後再試");
    } finally {
      setRunningId(null);
    }
  };

  const runRefreshAll = async (silent = false) => {
    if (!watchlistRef.current.length || refreshingAll) return;
    setRefreshingAll(true);
    try {
      const snapshotToScan = [...watchlistRef.current];
      const reportById = new Map<string, StockDiagnosisReport>();
      let okCount = 0;
      for (const item of snapshotToScan) {
        try {
          const report = await diagnoseStockOnDemand(
            item,
            swingBudget,
            finmindToken,
            geminiApiKey,
            marketBear,
            intradayProxyUrl,
            stockDirectory
          );
          reportById.set(item.id, report);
          okCount += 1;
        } catch {
          // Continue updating remaining items
        }
      }
      if (reportById.size > 0) {
        // Merge updated reports into LATEST watchlistRef.current so newly-added stocks are NEVER wiped!
        const merged = watchlistRef.current.map((w) => {
          const rep = reportById.get(w.id);
          return rep ? { ...w, name: rep.name, lastReport: rep } : w;
        });
        watchlistRef.current = merged;
        onChangeWatchlist(merged);
      }
      if (!silent) {
        notify(`已自動更新 ${okCount}/${snapshotToScan.length} 檔自選觀察與建議股數！`);
      }
    } finally {
      setRefreshingAll(false);
    }
  };

  // Auto-refresh stale watchlist items once when a new tradeDate arrives
  useEffect(() => {
    if (!tradeDate || !watchlist.length) return;
    if (autoRefreshedDateRef.current === tradeDate) return;
    const hasStale = watchlist.some(
      (w) => !w.lastReport || w.lastReport.evaluatedAt < tradeDate
    );
    autoRefreshedDateRef.current = tradeDate;
    if (hasStale) {
      void runRefreshAll(true);
    }
  }, [tradeDate, watchlist.length]);

  const handleCopyWatchlistForTelegram = async () => {
    const codes = Array.from(new Set(watchlist.map((w) => w.code.trim().toUpperCase()).filter(Boolean)));
    if (!codes.length) {
      notify("請先加入至少 1 檔自選觀察股");
      return;
    }
    const joined = codes.join(",");
    try {
      await navigator.clipboard.writeText(joined);
      notify(`已複製 ${joined}！貼至 GitHub Repo Variable WATCHLIST_CODES 即可每日定時推播`);
    } catch {
      window.prompt("複製以下代號貼至 GitHub Variable WATCHLIST_CODES（每日定時推播）：", joined);
    }
  };

  const handleAddAndDiagnose = async (e: React.FormEvent) => {
    e.preventDefault();
    const c = normalizeCode(code);
    if (!c) {
      notify("請輸入台股代號（例如 2330 或 2603）");
      return;
    }
    const qty = mode === "HOLDING" ? Math.max(1, Number(shares) || 0) : 0;
    const avg = mode === "HOLDING" ? Math.max(0, Number(avgPrice) || 0) : 0;
    if (mode === "HOLDING" && avg <= 0) {
      notify("已持有模式請填寫買進均價，以便計算保本與停損建議");
      return;
    }
    const existing = watchlistRef.current.find(
      (w) => normalizeCode(w.code) === c && w.mode === mode
    );
    const resolvedName =
      resolvedInputHint?.name ||
      existing?.lastReport?.name ||
      (existing?.name && normalizeCode(existing.name) !== c ? existing.name : "") ||
      c;
    const item: WatchStockItem = {
      id: existing?.id || `${Date.now()}-${c}`,
      code: c,
      name: resolvedName,
      mode,
      shares: qty,
      avgPrice: avg,
      lastReport: existing?.lastReport,
    };
    const next = [
      item,
      ...watchlistRef.current.filter(
        (w) => !(normalizeCode(w.code) === c && w.mode === mode)
      ),
    ];
    watchlistRef.current = next;
    onChangeWatchlist(next, c);
    setJustAddedCode(c);
    window.setTimeout(() => {
      setJustAddedCode((cur) => (cur === c ? null : cur));
    }, 3500);
    setCode("");
    setShares("");
    setAvgPrice("");
    notify(`已加入並置頂 ${c} ${item.name}（同步至三清單與盤中盯盤），正在即時評估…`);
    await runDiagnosis(item, next);
  };

  const handleImportFromLedger = async () => {
    if (!ledgerHoldings.length) {
      notify("目前個股實際帳本尚無未平倉持股");
      return;
    }
    const merged = [...watchlist];
    for (const h of ledgerHoldings) {
      const idx = merged.findIndex((w) => w.code === h.code && w.mode === "HOLDING");
      const item: WatchStockItem = {
        id: idx >= 0 ? merged[idx].id : `${Date.now()}-${h.code}`,
        code: h.code,
        name: h.name,
        mode: "HOLDING",
        shares: h.shares,
        avgPrice: Number(h.avgPrice.toFixed(2)),
        lastReport: idx >= 0 ? merged[idx].lastReport : undefined,
      };
      if (idx >= 0) merged[idx] = item;
      else merged.unshift(item);
    }
    onChangeWatchlist(merged);
    notify(`已同步 ${ledgerHoldings.length} 檔帳本持股，點擊「AI 評估」即可逐一健檢！`);
  };

  const toneMap = {
    buy: "border-red-500/40 bg-red-500/15 text-red-300",
    hold: "border-red-500/40 bg-red-500/15 text-red-300",
    warn: "border-amber-500/40 bg-amber-500/15 text-amber-300",
    sell: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  };

  return (
    <div className="rounded-2xl border border-amber-500/30 bg-panel p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
            <Sparkles className="h-4 w-4 text-amber-400" />
            自選＆目前持有個股 AI 風險評估診斷室
          </h2>
          <p className="mt-0.5 text-[11px] text-slate-400">
            輸入任何台股代號（持有中或想買進），即時抓取真實價量、法人籌碼與營收，評估該買進、續抱或停損。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {watchlist.length > 0 && (
            <>
              <button
                type="button"
                disabled={refreshingAll || runningId !== null}
                onClick={() => runRefreshAll(false)}
                className="flex items-center gap-1 rounded-xl border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${refreshingAll ? "animate-spin" : ""}`} />
                {refreshingAll ? "更新中…" : "全部更新"}
              </button>
              <button
                type="button"
                onClick={handleCopyWatchlistForTelegram}
                title="複製代號貼至 GitHub WATCHLIST_CODES，每日 08:23/12:51/18:26 自動推播"
                className="flex items-center gap-1 rounded-xl border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                <Bell className="h-3 w-3 text-sky-400" />
                同步推播
              </button>
            </>
          )}
          {ledgerHoldings.length > 0 && (
            <button
              type="button"
              onClick={handleImportFromLedger}
              className="rounded-xl border border-slate-700 px-2.5 py-1 text-[11px] text-amber-300 hover:bg-slate-800"
            >
              同步帳本持股 ({ledgerHoldings.length})
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowKeyBox((v) => !v)}
            className="flex items-center gap-1 rounded-xl border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
          >
            <KeyRound className="h-3.5 w-3.5 text-amber-400" />
            {geminiApiKey ? "AI金鑰已設" : "設定AI金鑰"}
          </button>
        </div>
      </div>

      {showKeyBox && (
        <div className="rounded-xl border border-slate-700 bg-panelSoft p-3 space-y-2 text-xs">
          <p className="text-[11px] text-slate-300">
            金鑰僅加密儲存於你這支 iPhone 本機瀏覽器（IndexedDB），不會上傳至任何公開網頁。未填亦可免費執行量化引擎即時診斷；填入 Gemini Key 可啟用 AI 深度語意評估。
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              type="password"
              value={gmKeyInput}
              onChange={(e) => setGmKeyInput(e.target.value)}
              placeholder="貼上 GEMINI_API_KEY（選填）"
              className="rounded-xl border border-slate-700 bg-bgDeep px-3 py-2 text-slate-100"
            />
            <input
              type="password"
              value={fmKeyInput}
              onChange={(e) => setFmKeyInput(e.target.value)}
              placeholder="貼上 FINMIND_TOKEN（選填，提高額度）"
              className="rounded-xl border border-slate-700 bg-bgDeep px-3 py-2 text-slate-100"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                onSaveKeys(fmKeyInput.trim(), gmKeyInput.trim());
                setShowKeyBox(false);
                notify("已保存本機金鑰設定！");
              }}
              className="rounded-xl bg-amber-500 px-3.5 py-1.5 font-semibold text-slate-950"
            >
              儲存於本機
            </button>
          </div>
        </div>
      )}

      {/* Add & Evaluate Form (auto-resolves name & industry from code!) */}
      <form onSubmit={handleAddAndDiagnose} className="space-y-2 text-xs">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as "HOLDING" | "WATCHING")}
            className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
          >
            <option value="WATCHING">👀 我想觀察買進</option>
            <option value="HOLDING">📌 我目前持有中</option>
          </select>
          <div className="flex items-center gap-1.5">
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="輸入代號 (如 2330)"
              className="w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
            />
            {resolvedInputHint ? (
              <span className="shrink-0 rounded-lg bg-amber-500/15 px-2 py-1 text-[10px] font-medium text-amber-300">
                {resolvedInputHint.name}
              </span>
            ) : lookingUpCode ? (
              <span className="shrink-0 rounded-lg bg-slate-800 px-2 py-1 text-[10px] text-slate-400">
                查詢中…
              </span>
            ) : null}
          </div>
          {mode === "HOLDING" ? (
            <>
              <input
                type="number"
                inputMode="numeric"
                value={shares}
                onChange={(e) => setShares(e.target.value)}
                placeholder="持有股數"
                className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
              />
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                value={avgPrice}
                onChange={(e) => setAvgPrice(e.target.value)}
                placeholder="買進均價"
                className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
              />
            </>
          ) : (
            <button
              type="submit"
              className="col-span-2 rounded-xl bg-red-500 py-2 font-semibold text-white hover:bg-red-600 disabled:opacity-50"
            >
              {runningId ? "⚡ 加入並評估（前筆仍在評估中）" : "🤖 加入並立即評估該不該買"}
            </button>
          )}
        </div>
        {mode === "HOLDING" && (
          <button
            type="submit"
            className="w-full rounded-xl bg-red-500 py-2 font-semibold text-white hover:bg-red-600 disabled:opacity-50"
          >
            {runningId ? "⚡ 加入持股並立即診斷" : "🤖 加入持股並立即診斷續抱/停損"}
          </button>
        )}
      </form>

      {/* Cloud Daily Watchlist Updates (2-way synced with LiveRadarPanel order + delete) */}
      {orderedCloudUpdates.length > 0 && (
        <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 space-y-1.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-semibold text-sky-300">
            <span>
              🔔 雲端排程每日自動追蹤更新（拖曳／長按可調順序，與下方列表＆盤中盯盤同步）
            </span>
            <span>{cloudHeaderDate}</span>
          </div>
          <div className="space-y-1">
            {orderedCloudUpdates.map((wu, idx) => {
              const cCode = wu.code.trim().toUpperCase();
              const isDrag =
                cloudDragCode === cCode || cloudTouchDrag.touchDragCode === cCode;
              const isOver =
                (cloudOverCode === cCode && cloudDragCode !== cCode) ||
                (cloudTouchDrag.touchOverCode === cCode &&
                  cloudTouchDrag.touchDragCode !== cCode);
              return (
                <div
                  key={wu.code}
                  data-reorder-cloud={cCode}
                  draggable={Boolean(onChangeRadarOrder)}
                  {...cloudTouchDrag.getTouchHandlers(cCode, "data-reorder-cloud")}
                  onDragStart={() => setCloudDragCode(cCode)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (cloudOverCode !== cCode) setCloudOverCode(cCode);
                  }}
                  onDragLeave={() => {
                    if (cloudOverCode === cCode) setCloudOverCode(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (cloudDragCode) reorderDocCodes(cloudDragCode, cCode);
                    setCloudDragCode(null);
                    setCloudOverCode(null);
                  }}
                  onDragEnd={() => {
                    setCloudDragCode(null);
                    setCloudOverCode(null);
                  }}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 transition select-none touch-manipulation ${
                    isDrag
                      ? "opacity-60 bg-amber-500/20 ring-2 ring-amber-400"
                      : isOver
                      ? "bg-amber-500/15 ring-1 ring-amber-400"
                      : justAddedCode === cCode
                      ? "bg-amber-500/15 ring-1 ring-amber-400/80"
                      : "bg-bgDeep/70"
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <GripVertical
                      className="h-3.5 w-3.5 text-slate-500 shrink-0 cursor-grab"
                      aria-label="拖曳調整順序"
                    />
                    <strong className="text-slate-100">
                      {wu.code} {wu.name}
                    </strong>{" "}
                    <span className={wu.day_ret >= 0 ? "text-twUp" : "text-twDown"}>
                      {wu.close} ({wu.day_ret >= 0 ? "+" : ""}
                      {(wu.day_ret * 100).toFixed(1)}%)
                    </span>{" "}
                    <span className="text-[11px] text-slate-400">
                      · 限價 &le;{wu.limit_buy_price} × {wu.suggested_shares}股 · 停損 {wu.stop_trigger_price}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <span className="text-[11px] text-amber-300 mr-1">{wu.verdict_badge}</span>
                    {onChangeRadarOrder && idx > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          reorderDocCodes(cCode, orderedCloudUpdates[idx - 1].code)
                        }
                        title="上移（同步盤中盯盤）"
                        className="rounded border border-slate-700 bg-panelSoft p-0.5 text-slate-400 hover:border-amber-400 hover:text-amber-300"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                    )}
                    {onChangeRadarOrder && idx < orderedCloudUpdates.length - 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          reorderDocCodes(cCode, orderedCloudUpdates[idx + 1].code)
                        }
                        title="下移（同步盤中盯盤）"
                        className="rounded border border-slate-700 bg-panelSoft p-0.5 text-slate-400 hover:border-amber-400 hover:text-amber-300"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                    )}
                    {onRemoveCloudCode && (
                      <button
                        type="button"
                        onClick={() => onRemoveCloudCode(cCode)}
                        title="從雲端排程顯示與盤中盯盤同步移除"
                        className="rounded border border-slate-700 bg-panelSoft p-0.5 text-slate-500 hover:border-red-500/50 hover:text-red-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Evaluated Watchlist / Holdings Cards (synced with Cloud Schedule & LiveRadar order + mobile long-press drag) */}
      {orderedWatchlist.length > 0 && (
        <div className="space-y-2.5 pt-1">
          {orderedWatchlist.map((w, wIdx) => {
            const rep = w.lastReport;
            const isBusy = runningId === w.id;
            const showChart = openChartId === w.id;
            const cleanCode = w.code.trim().toUpperCase();
            const isDragging =
              docTouchDrag.touchDragCode === cleanCode || cloudDragCode === cleanCode;
            const isDragOver =
              (docTouchDrag.touchOverCode === cleanCode &&
                docTouchDrag.touchDragCode !== cleanCode) ||
              (cloudOverCode === cleanCode && cloudDragCode !== cleanCode);
            return (
              <div
                key={w.id}
                data-reorder-doc={cleanCode}
                draggable={Boolean(onChangeRadarOrder)}
                onDragStart={() => setCloudDragCode(cleanCode)}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (cloudOverCode !== cleanCode) setCloudOverCode(cleanCode);
                }}
                onDragLeave={() => {
                  if (cloudOverCode === cleanCode) setCloudOverCode(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (cloudDragCode) reorderDocCodes(cloudDragCode, cleanCode);
                  setCloudDragCode(null);
                  setCloudOverCode(null);
                }}
                onDragEnd={() => {
                  setCloudDragCode(null);
                  setCloudOverCode(null);
                }}
                className={`rounded-xl border p-3.5 space-y-2.5 text-xs transition ${
                  isDragging
                    ? "opacity-60 border-amber-400 bg-amber-500/20 ring-2 ring-amber-400"
                    : isDragOver
                    ? "border-amber-400 bg-amber-500/15 ring-2 ring-amber-400/70"
                    : justAddedCode === cleanCode
                    ? "border-amber-400 bg-amber-500/10 ring-1 ring-amber-400/70"
                    : "border-slate-800 bg-panelSoft"
                }`}
              >
                <div
                  {...docTouchDrag.getTouchHandlers(cleanCode, "data-reorder-doc")}
                  className="flex flex-wrap items-center justify-between gap-2 select-none touch-manipulation"
                >
                  <div className="flex flex-wrap items-center gap-1">
                    <GripVertical
                      className="h-3.5 w-3.5 text-slate-500 shrink-0 cursor-grab"
                      aria-label="長按拖曳調整順序（同步盤中盯盤）"
                    />
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 mr-1">
                      {w.mode === "HOLDING"
                        ? `持有 ${w.shares}股 @ ${w.avgPrice}`
                        : "自選觀察"}
                    </span>
                    <strong className="text-sm text-slate-100">
                      {w.code}{" "}
                      {(() => {
                        const cands = [
                          lookupStockSync(w.code, stockDirectory)?.name,
                          watchlistUpdates?.find(
                            (u) => u.code.trim().toUpperCase() === cleanCode
                          )?.name,
                          rep?.name,
                          w.name,
                        ].filter((s): s is string => Boolean(s && s.trim() && s.trim() !== cleanCode));
                        return cands.find((s) => /[\u4e00-\u9fff]/.test(s)) || cands[0] || cleanCode;
                      })()}
                    </strong>
                    {rep && (
                      <span className="ml-1.5 text-[11px] text-slate-400">
                        現價 {rep.close}
                        {typeof rep.dayChangePct === "number" && (
                          <span
                            className={`ml-1 font-semibold ${
                              rep.dayChangePct > 0
                                ? "text-twUp"
                                : rep.dayChangePct < 0
                                ? "text-twDown"
                                : "text-slate-400"
                            }`}
                          >
                            ({rep.dayChangePct >= 0 ? "+" : ""}
                            {(rep.dayChangePct * 100).toFixed(1)}%)
                          </span>
                        )}{" "}
                        · {rep.evaluatedAt}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {rep && (
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                          toneMap[rep.verdictTone]
                        }`}
                      >
                        {rep.verdictBadge}
                      </span>
                    )}
                    {onChangeRadarOrder && wIdx > 0 && (
                      <button
                        type="button"
                        onClick={() => reorderDocCodes(cleanCode, orderedWatchlist[wIdx - 1].code)}
                        title="上移（同步雲端排程＆盤中盯盤）"
                        className="rounded-lg border border-slate-700 p-1 text-slate-400 hover:border-amber-400 hover:text-amber-300"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                    )}
                    {onChangeRadarOrder && wIdx < orderedWatchlist.length - 1 && (
                      <button
                        type="button"
                        onClick={() => reorderDocCodes(cleanCode, orderedWatchlist[wIdx + 1].code)}
                        title="下移（同步雲端排程＆盤中盯盤）"
                        className="rounded-lg border border-slate-700 p-1 text-slate-400 hover:border-amber-400 hover:text-amber-300"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => runDiagnosis(w, watchlist)}
                      title="重新評估最新市況"
                      className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onChangeWatchlist(watchlist.filter((x) => x.id !== w.id))
                      }
                      title="刪除自選（同步從盤中盯盤移除）"
                      className="rounded-lg p-1.5 text-slate-500 hover:text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {rep && (
                  <>
                    <div className="rounded-lg bg-bgDeep/70 p-2.5 space-y-1">
                      <div className="text-[10px] text-amber-300">{rep.aiSource}</div>
                      <p className="text-slate-200">{rep.summary}</p>
                      <p className="font-medium text-amber-200">
                        👉 操作建議：{rep.actionPlan}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                      {rep.checks.map((ck, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg bg-bgDeep/50 px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="flex items-center gap-1 font-medium text-slate-200">
                            {ck.pass ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-red-400 shrink-0" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                            )}
                            {ck.label}
                          </div>
                          <div className="mt-0.5 text-[10px] text-slate-400 truncate">
                            {ck.detail}
                          </div>
                        </div>
                      ))}
                    </div>

                    <NewsDigestBox
                      code={w.code}
                      name={rep.name || w.name}
                      digest={newsDigests?.[w.code.trim().toUpperCase()]}
                      regulatoryAlert={regulatoryAlerts?.[w.code.trim().toUpperCase()]}
                      compact
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-slate-400">
                      {(() => {
                        const rawQty = (customQtyMap[w.id] ?? "").trim();
                        const rawPx = (customPriceMap[w.id] ?? "").trim();
                        const selMode = tradeModeMap[w.id] ?? "SWING";
                        const isDt = selMode !== "SWING";
                        const side: TradeSide = selMode === "DAY_SHORT" ? "SHORT" : "LONG";
                        const hasCustomPx = rawPx !== "" && Number(rawPx) > 0;
                        const isEtf = isEtfCode(w.code);
                        const isInv = isInverseEtf(w.code, rep.name || w.name);
                        const effPx = hasCustomPx
                          ? Number(rawPx)
                          : isDt
                          ? rep.close || rep.limitBuyPrice
                          : rep.limitBuyPrice;
                        const dtRiskDist = Math.min(
                          effPx * 0.02,
                          Math.max(effPx * 0.012, (rep.atr14 || effPx * 0.02) * 0.8)
                        );
                        const swingRiskDist = Math.max(0.01, rep.limitBuyPrice - rep.stopPrice);
                        const effStop = isDt
                          ? side === "SHORT"
                            ? ceilTwTick(effPx + dtRiskDist, isEtf)
                            : floorTwTick(Math.max(0.01, effPx - dtRiskDist), isEtf)
                          : hasCustomPx
                          ? floorTwTick(Math.max(0.01, effPx - swingRiskDist), isEtf)
                          : rep.stopPrice;
                        const riskGap = Math.max(0.01, Math.abs(effPx - effStop));
                        const dtTpPrice =
                          side === "SHORT"
                            ? Math.max(0.01, Math.min(effPx - 1.8 * riskGap, effPx * 0.965))
                            : Math.max(effPx + 1.8 * riskGap, effPx * 1.035);
                        const effTp = floorTwTick(
                          isDt ? dtTpPrice : effPx * (isInv ? 1.08 : 1.2),
                          isEtf
                        );
                        const effDefQty =
                          effPx > 0 && effStop > 0 && riskGap > 0
                            ? suggestShares(swingBudget, effPx, Math.max(0.01, effPx - riskGap), isDt)
                            : isDt
                            ? 0
                            : rep.suggestedShares;
                        const effQty =
                          rawQty !== "" && Number(rawQty) > 0 ? Math.floor(Number(rawQty)) : effDefQty;
                        const estCost = estimateOrderCost(effPx, effQty);
                        const stopNetPnl = estimateNetPnl(effPx, effStop, effQty, isDt, side, w.code);
                        const tpNetPnl = estimateNetPnl(effPx, effTp, effQty, isDt, side, w.code);
                        const stopPctStr = fmtSignedReturnPct(effPx, effStop, side);
                        const tpPctStr = fmtSignedReturnPct(effPx, effTp, side);
                        const fmtPnl = (v: number) =>
                          `${v > 0 ? "+" : ""}NT$${Math.round(v).toLocaleString()}`;
                        return (
                          <span>
                            {side === "SHORT" ? "先賣價" : "買價"}{" "}
                            <strong className="text-slate-100">{effPx}</strong> ·
                            停損 <strong className="text-twDown">{effStop} ({stopPctStr} / {fmtPnl(stopNetPnl)})</strong> ·
                            目標 <strong className="text-twUp">{effTp} ({tpPctStr} / {fmtPnl(tpNetPnl)})</strong> ·
                            <strong className="text-slate-100">{effQty}股</strong> ·
                            含手續費 <strong className="text-amber-300">NT${estCost.toLocaleString()}</strong>
                            {w.mode === "HOLDING" &&
                              rep.suggestedReducePct &&
                              rep.suggestedReducePct > 0 && (
                                <span className="ml-1.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                                  AI建議減碼 {rep.suggestedReducePct}%
                                </span>
                              )}
                          </span>
                        );
                      })()}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {onSimBuy && (
                          <>
                            <select
                              value={tradeModeMap[w.id] ?? "SWING"}
                              onChange={(e) =>
                                setTradeModeMap((prev) => ({
                                  ...prev,
                                  [w.id]: e.target.value as "SWING" | "DAY_LONG" | "DAY_SHORT",
                                }))
                              }
                              className="rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-[11px] text-slate-200"
                            >
                              <option value="SWING">📈 波段留倉</option>
                              <option value="DAY_LONG">⚡ 當沖做多 (先買後賣)</option>
                              <option value="DAY_SHORT">⚡ 當沖放空 (先賣後買)</option>
                            </select>
                            <input
                              type="number"
                              step="0.01"
                              min={0.01}
                              value={customPriceMap[w.id] ?? ""}
                              onChange={(e) =>
                                setCustomPriceMap((prev) => ({
                                  ...prev,
                                  [w.id]: e.target.value,
                                }))
                              }
                              placeholder={
                                (tradeModeMap[w.id] ?? "SWING") === "DAY_SHORT"
                                  ? `先賣預設 ${rep.close || rep.limitBuyPrice}`
                                  : `買價預設 ${
                                      (tradeModeMap[w.id] ?? "SWING") === "DAY_LONG"
                                        ? rep.close || rep.limitBuyPrice
                                        : rep.limitBuyPrice
                                    }`
                              }
                              className="w-28 rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-[11px] text-slate-100"
                            />
                            <input
                              type="number"
                              min={(tradeModeMap[w.id] ?? "SWING") !== "SWING" ? 1000 : 1}
                              step={(tradeModeMap[w.id] ?? "SWING") !== "SWING" ? 1000 : 1}
                              value={customQtyMap[w.id] ?? ""}
                              onChange={(e) =>
                                setCustomQtyMap((prev) => ({
                                  ...prev,
                                  [w.id]: e.target.value,
                                }))
                              }
                              placeholder={
                                (tradeModeMap[w.id] ?? "SWING") !== "SWING"
                                  ? "當沖限整張(1000)"
                                  : `預設 ${rep.suggestedShares} 股`
                              }
                              className="w-28 rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-[11px] text-slate-100"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                const rawQ = (customQtyMap[w.id] ?? "").trim();
                                const rawP = (customPriceMap[w.id] ?? "").trim();
                                const parsedQ = rawQ !== "" && Number(rawQ) > 0 ? Math.floor(Number(rawQ)) : undefined;
                                const parsedP = rawP !== "" && Number(rawP) > 0 ? Number(rawP) : undefined;
                                const sel = tradeModeMap[w.id] ?? "SWING";
                                const tm: TradeMode = sel === "SWING" ? "SWING" : "DAY_TRADE";
                                const sd: TradeSide = sel === "DAY_SHORT" ? "SHORT" : "LONG";
                                onSimBuy(w, parsedQ, tm, parsedP, sd);
                                setCustomQtyMap((prev) => ({ ...prev, [w.id]: "" }));
                                setCustomPriceMap((prev) => ({ ...prev, [w.id]: "" }));
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/15 px-2.5 py-1 text-[11px] font-semibold text-red-300 hover:bg-red-500/25"
                            >
                              <PlusCircle className="h-3 w-3" />
                              加入模擬下單
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setOpenChartId(showChart ? null : w.id)
                          }
                          className="text-amber-400 hover:underline px-1"
                        >
                          {showChart ? "收合 K 線" : "查看 K 線"}
                        </button>
                      </div>
                    </div>

                    {showChart && rep.bars.length > 0 && (
                      <KLineChart bars={rep.bars} stopPrice={rep.stopPrice} height={200} />
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
