import React, { useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bell,
  Bot,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  EyeOff,
  GripVertical,
  PlusCircle,
  Radio,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldAlert,
  Zap,
} from "lucide-react";
import { WatchStockItem } from "../aiDoctor";
import { useLongPressReorder } from "../hooks/useLongPressReorder";
import { HoldingSummary } from "../ledger";
import {
  AiIntradaySimItem,
  buildSession5mFromDailyBar,
  IntradayQuoteSnapshot,
  sendTestTelegramStopLoss,
} from "../intradayMonitor";
import {
  ceilTwTick,
  computeOrderSuggestion,
  estimateNetPnl,
  estimateOrderCost,
  floorTwTick,
  fmtSignedReturnPct,
  suggestShares,
  TaiwanMarketSession,
  twTickSize,
} from "../paperStore";
import { isOddLotShares, resolveExecutionQuote } from "../simEngine";
import { normalizeCode, reorderCodesList, sortItemsByRadarOrder } from "../orderSync";
import { recommendBestAction } from "../strategyRecommender";
import { isEtfCode, lookupStockSync } from "../stockLookup";
import {
  Candidate,
  ChartBar,
  IntradayBar,
  LocalPaperPosition,
  OddLotQuote,
  RegulatoryAlert,
  SimPendingOrder,
  StockNewsDigest,
  StopLossAlertEvent,
  SurgeRadarItem,
  TradeMode,
  TradeSide,
  WatchlistDailyUpdate,
} from "../types";
import { KLineChart } from "./KLineChart";
import { NewsDigestBox } from "./NewsDigestBox";

export interface UnifiedRadarTarget {
  code: string;
  name: string;
  industry: string;
  sources: string[];
  isUserTracked: boolean;
  isAiRecommended: boolean;
  isHeldOrSim: boolean;
  isEtf: boolean;
  heldShares: number;
  heldEntryPrice: number;
  activeStopPrice: number;
  activeTakeProfit: number;
  tradeMode: TradeMode;
  side: TradeSide;
  candidate?: Candidate;
  surge?: SurgeRadarItem;
}

interface Props {
  marketSession: TaiwanMarketSession;
  marketBear: boolean;
  budget: number;
  availableSimCash: number;
  candidates: Candidate[];
  resilientCandidates: {
    code: string;
    name: string;
    industry: string;
    close: number;
    setup_type: string;
    ret20: number;
  }[];
  surgeRadar: SurgeRadarItem[];
  watchlist: WatchStockItem[];
  watchlistUpdates?: WatchlistDailyUpdate[];
  ledgerHoldings?: HoldingSummary[];
  simPositions: LocalPaperPosition[];
  pendingOrders: SimPendingOrder[];
  manualPositions: LocalPaperPosition[];
  radarOrder?: string[];
  radarHiddenCodes?: string[];
  dailyCharts: Record<string, ChartBar[]>;
  intradayCharts: Record<string, IntradayBar[]>;
  liveQuotes: Record<string, IntradayQuoteSnapshot>;
  aiSimItems: AiIntradaySimItem[];
  aiSimLogs: string[];
  stopAlerts: StopLossAlertEvent[];
  autoRefreshEnabled: boolean;
  secondsUntilRefresh: number;
  lastRefreshedAt: string;
  isRefreshing: boolean;
  telegramBotToken: string;
  telegramChatId: string;
  intradayProxyUrl?: string;
  fugleApiKey?: string;
  stockDirectory?: Record<string, string[]>;
  onToggleAutoRefresh: () => void;
  onManualRefreshNow: () => void;
  onQuickAddWatchCode: (code: string) => void;
  onChangeRadarOrder?: (next: string[]) => void;
  onHideRadarCode?: (code: string) => void;
  onUnhideRadarCode?: (code: string) => void;
  onResetRadarCustom?: () => void;
  onPlaceSimOrder: (order: {
    code: string;
    name: string;
    industry: string;
    tradeMode: TradeMode;
    side: TradeSide;
    entryPrice: number;
    stopPrice: number;
    takeProfitPrice?: number;
    customShares?: number;
    note: string;
  }) => void;
  onSaveTelegramConfig: (
    botToken: string,
    chatId: string,
    proxyUrl?: string,
    fugleKey?: string
  ) => void;
  onClearAlerts: () => void;
  newsDigests?: Record<string, StockNewsDigest>;
  regulatoryAlerts?: Record<string, RegulatoryAlert>;
  oddLotPrices?: Record<string, OddLotQuote>;
  notify: (msg: string) => void;
}

function twColor(val: number): string {
  if (val > 0) return "text-twUp";
  if (val < 0) return "text-twDown";
  return "text-slate-300";
}

function fmtNtd(val: number): string {
  const sign = val > 0 ? "+" : "";
  return `${sign}NT$${Math.round(val).toLocaleString()}`;
}

export function LiveRadarPanel({
  marketSession,
  marketBear,
  budget,
  availableSimCash,
  candidates,
  resilientCandidates,
  surgeRadar,
  watchlist,
  watchlistUpdates = [],
  ledgerHoldings = [],
  simPositions,
  pendingOrders,
  manualPositions,
  radarOrder = [],
  radarHiddenCodes = [],
  dailyCharts,
  intradayCharts,
  liveQuotes,
  aiSimItems,
  aiSimLogs,
  stopAlerts,
  autoRefreshEnabled,
  secondsUntilRefresh,
  lastRefreshedAt,
  isRefreshing,
  telegramBotToken,
  telegramChatId,
  intradayProxyUrl = "",
  fugleApiKey = "",
  stockDirectory,
  onToggleAutoRefresh,
  onManualRefreshNow,
  onQuickAddWatchCode,
  onChangeRadarOrder,
  onHideRadarCode,
  onUnhideRadarCode,
  onResetRadarCustom,
  onPlaceSimOrder,
  onSaveTelegramConfig,
  onClearAlerts,
  newsDigests,
  regulatoryAlerts,
  oddLotPrices,
  notify,
}: Props) {
  const [filterTab, setFilterTab] = useState<"ALL" | "USER" | "AI" | "DANGER">("ALL");
  const [quickCode, setQuickCode] = useState("");
  const [showAlertConfig, setShowAlertConfig] = useState(false);
  const [tgTokenInput, setTgTokenInput] = useState(telegramBotToken);
  const [tgChatInput, setTgChatInput] = useState(telegramChatId);
  const [proxyUrlInput, setProxyUrlInput] = useState(intradayProxyUrl);
  const [fugleKeyInput, setFugleKeyInput] = useState(fugleApiKey);

  const primaryQuoteSource = useMemo(() => {
    const vals = Object.values(liveQuotes);
    if (vals.some((q) => q.source === "FUGLE")) return "FUGLE";
    if (vals.some((q) => q.source === "MIS")) return "MIS";
    if (vals.some((q) => q.source === "YAHOO")) return "YAHOO";
    if (vals.some((q) => q.source === "SYNTHETIC")) return "SYNTHETIC";
    return null;
  }, [liveQuotes]);

  // Per-card interactive controls: chart expansion, mode (SWING vs DAY_TRADE), custom price/stop/tp/shares
  const [openCharts, setOpenCharts] = useState<Record<string, boolean>>({});
  const [cardMode, setCardMode] = useState<Record<string, { mode: TradeMode; side: TradeSide }>>({});
  const [cardShares, setCardShares] = useState<Record<string, string>>({});
  const [cardPrice, setCardPrice] = useState<Record<string, string>>({});
  const [cardStop, setCardStop] = useState<Record<string, string>>({});
  const [cardTp, setCardTp] = useState<Record<string, string>>({});
  const [openCustomOrder, setOpenCustomOrder] = useState<Record<string, boolean>>({});
  const [pinnedFlashCode, setPinnedFlashCode] = useState<string | null>(null);
  const [dragCode, setDragCode] = useState<string | null>(null);
  const [dragOverCode, setDragOverCode] = useState<string | null>(null);
  const [touchSortMode, setTouchSortMode] = useState(false);
  const [compactView, setCompactView] = useState(false);
  const [expandedCompactCode, setExpandedCompactCode] = useState<string | null>(null);
  const [defaultChartOpen, setDefaultChartOpen] = useState(true);
  const [showHiddenDrawer, setShowHiddenDrawer] = useState(false);

  // Build unified deduplicated target list combining User Tracked + AI Recommended
  const unifiedTargets: UnifiedRadarTarget[] = useMemo(() => {
    const map = new Map<string, UnifiedRadarTarget>();

    const ensure = (code: string, name: string, industry: string): UnifiedRadarTarget => {
      const c = code.trim().toUpperCase();
      let item = map.get(c);
      if (!item) {
        const dir = lookupStockSync(c, stockDirectory);
        item = {
          code: c,
          name: name && name !== c ? name : dir?.name ?? c,
          industry: industry && industry !== "未分類" ? industry : dir?.industry ?? "台股",
          sources: [],
          isUserTracked: false,
          isAiRecommended: false,
          isHeldOrSim: false,
          isEtf: isEtfCode(c),
          heldShares: 0,
          heldEntryPrice: 0,
          activeStopPrice: 0,
          activeTakeProfit: 0,
          tradeMode: "SWING",
          side: "LONG",
        };
        map.set(c, item);
      }
      return item;
    };

    // 0. Real broker ledger holdings (highest priority: Tier 0!)
    ledgerHoldings.forEach((h) => {
      const it = ensure(h.code, h.name, h.industry);
      it.isUserTracked = true;
      it.isHeldOrSim = true;
      it.heldShares += h.shares;
      if (it.heldEntryPrice === 0 && h.avgPrice > 0) {
        it.heldEntryPrice = h.avgPrice;
      }
      if (it.activeStopPrice === 0 && h.avgPrice > 0) {
        it.activeStopPrice = floorTwTick(h.avgPrice * 0.94, it.isEtf);
      }
      if (it.activeTakeProfit === 0 && h.avgPrice > 0) {
        it.activeTakeProfit = floorTwTick(h.avgPrice * 1.2, it.isEtf);
      }
      const tag = `真實持股(${h.shares}股)`;
      if (!it.sources.includes(tag)) it.sources.push(tag);
    });

    // 1. User simulated active positions (highest priority: Tier 0!)
    simPositions.forEach((p) => {
      const it = ensure(p.code, p.name, p.industry);
      it.isUserTracked = true;
      it.isHeldOrSim = true;
      it.heldShares += p.shares;
      it.heldEntryPrice = p.entry_price;
      it.activeStopPrice = p.current_stop;
      it.activeTakeProfit =
        p.take_profit && p.take_profit > 0
          ? p.take_profit
          : floorTwTick(
              p.entry_price * (p.side === "SHORT" ? 0.965 : p.trade_mode === "DAY_TRADE" ? 1.035 : 1.2),
              it.isEtf
            );
      it.tradeMode = p.trade_mode ?? "SWING";
      it.side = p.side ?? "LONG";
      const tag = p.trade_mode === "DAY_TRADE" ? `模擬當沖(${p.shares}股)` : `模擬持倉(${p.shares}股)`;
      if (!it.sources.includes(tag)) it.sources.push(tag);
    });

    // 2. User manual tracked positions
    manualPositions.forEach((p) => {
      const it = ensure(p.code, p.name, p.industry);
      it.isUserTracked = true;
      it.isHeldOrSim = true;
      if (it.heldShares === 0) {
        it.heldShares = p.shares;
        it.heldEntryPrice = p.entry_price;
      }
      if (it.activeStopPrice === 0) it.activeStopPrice = p.current_stop;
      if (!it.sources.includes("手動覆盤追蹤")) it.sources.push("手動覆盤追蹤");
    });

    // 3. User pending next-day orders (also Tier 0!)
    pendingOrders
      .filter((o) => o.status === "PENDING")
      .forEach((o) => {
        const it = ensure(o.code, o.name, o.industry);
        it.isUserTracked = true;
        it.isHeldOrSim = true;
        if (it.activeStopPrice === 0) it.activeStopPrice = o.stopPrice;
        const tag = `預約掛單(${o.targetTradeDate})`;
        if (!it.sources.includes(tag)) it.sources.push(tag);
      });

    // 4. User watchlist
    watchlist.forEach((w) => {
      const it = ensure(w.code, w.lastReport?.name || w.name, w.lastReport?.industry || "自選觀察");
      it.isUserTracked = true;
      if (it.activeStopPrice === 0 && w.lastReport?.stopPrice) {
        it.activeStopPrice = w.lastReport.stopPrice;
      }
      const tag = w.mode === "HOLDING" ? `自選持股(${w.shares}股)` : "自選觀察";
      if (!it.sources.includes(tag)) it.sources.push(tag);
    });

    // 4b. Cloud scheduled daily watchlist updates (synced with StockDoctorPanel!)
    watchlistUpdates.forEach((wu) => {
      const it = ensure(wu.code, wu.name, wu.industry || "雲端自選");
      it.isUserTracked = true;
      if (it.activeStopPrice === 0 && wu.stop_trigger_price > 0) {
        it.activeStopPrice = wu.stop_trigger_price;
      }
      if (!it.sources.includes("🔔 雲端排程追蹤")) {
        it.sources.push("🔔 雲端排程追蹤");
      }
    });

    // 5. AI Wave Candidates (BUY / WATCH)
    candidates.forEach((c) => {
      const it = ensure(c.code, c.name, c.industry);
      it.isAiRecommended = true;
      it.candidate = c;
      if (it.activeStopPrice === 0) it.activeStopPrice = c.stop_trigger_price;
      const tag = c.verdict === "BUY" ? "🤖 AI波段推薦BUY" : "🤖 AI波段觀察";
      if (!it.sources.includes(tag)) it.sources.push(tag);
    });

    // 6. Bear Resilient Candidates
    resilientCandidates.forEach((rc) => {
      const it = ensure(rc.code, rc.name, rc.industry);
      it.isAiRecommended = true;
      if (!it.sources.includes("🛡️ 逆勢強股")) it.sources.push("🛡️ 逆勢強股");
    });

    // 7. Surge Radar
    surgeRadar.forEach((s) => {
      const it = ensure(s.code, s.name, s.industry);
      it.isAiRecommended = true;
      it.surge = s;
      if (it.activeStopPrice === 0) it.activeStopPrice = s.stop_trigger_price;
      const tag =
        s.surge_stage === "PRE_IGNITION" ? "🚀 AI起漲卡位" : "🔥 AI強勢飆股";
      if (!it.sources.includes(tag)) it.sources.push(tag);
    });

    const hiddenSet = new Set(radarHiddenCodes.map((c) => normalizeCode(c)));
    const defaultTier = (t: UnifiedRadarTarget): number => {
      if (t.isHeldOrSim) return 0; // 實際帳本或模擬操盤持倉／預約單在最上面
      if (t.isEtf) return 1;       // ETF 其次
      return 2;                    // 純追蹤＆AI推薦在下
    };

    const visible = Array.from(map.values()).filter((t) => !hiddenSet.has(t.code));
    return sortItemsByRadarOrder(
      visible,
      (t) => t.code,
      radarOrder,
      (a, b) => {
        const ta = defaultTier(a);
        const tb = defaultTier(b);
        if (ta !== tb) return ta - tb;
        if (a.isUserTracked !== b.isUserTracked) return a.isUserTracked ? -1 : 1;
        return 0;
      }
    );
  }, [
    ledgerHoldings,
    simPositions,
    manualPositions,
    pendingOrders,
    watchlist,
    watchlistUpdates,
    candidates,
    resilientCandidates,
    surgeRadar,
    stockDirectory,
    radarOrder,
    radarHiddenCodes,
  ]);

  const moveRadarItem = (code: string, dir: -1 | 1) => {
    if (!onChangeRadarOrder) return;
    const list = unifiedTargets.map((t) => t.code);
    const idx = list.indexOf(normalizeCode(code));
    const targetIdx = idx + dir;
    if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
    const next = reorderCodesList(radarOrder, list, list[idx], list[targetIdx]);
    onChangeRadarOrder(next);
  };

  const aiMap = useMemo(
    () => new Map(aiSimItems.map((x) => [x.code, x])),
    [aiSimItems]
  );

  const filteredTargets = useMemo(() => {
    return unifiedTargets.filter((t) => {
      if (filterTab === "USER") return t.isUserTracked;
      if (filterTab === "AI") return t.isAiRecommended;
      if (filterTab === "DANGER") {
        const q = liveQuotes[t.code];
        const px = q?.close ?? t.candidate?.close ?? t.surge?.close ?? 0;
        const stop = t.activeStopPrice;
        if (px <= 0 || stop <= 0) return false;
        const dist = t.side === "SHORT" ? (stop - px) / px : (px - stop) / px;
        return dist <= 0.03;
      }
      return true;
    });
  }, [unifiedTargets, filterTab, liveQuotes]);

  const mm = String(Math.floor(secondsUntilRefresh / 60)).padStart(2, "0");
  const ss = String(secondsUntilRefresh % 60).padStart(2, "0");

  const reorderRadarCodes = (fromCode: string, toCode: string) => {
    if (!onChangeRadarOrder || normalizeCode(fromCode) === normalizeCode(toCode)) return;
    const list = unifiedTargets.map((x) => x.code);
    const next = reorderCodesList(radarOrder, list, fromCode, toCode);
    onChangeRadarOrder(next);
  };

  const indexTouchDrag = useLongPressReorder(
    onChangeRadarOrder ? reorderRadarCodes : undefined,
    240
  );
  const cardTouchDrag = useLongPressReorder(
    onChangeRadarOrder ? reorderRadarCodes : undefined,
    260
  );

  const notifGranted =
    typeof window !== "undefined" &&
    "Notification" in window &&
    Notification.permission === "granted";

  const requestBrowserNotif = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      notify("此瀏覽器不支援系統通知，建議搭配 Telegram 停損推播");
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === "granted") {
      notify("已開啟本機停損觸價通知！（平時 5 分鐘刷新保持靜默不打擾）");
    } else {
      notify("瀏覽器通知權限未開啟，可設定 Telegram Token 接收停損警報");
    }
  };

  const quickHint = lookupStockSync(quickCode, stockDirectory);

  return (
    <div className="space-y-4">
      {/* Top Stop-Loss Breach Alert Banner (ONLY shown when a stock hits stop-loss!) */}
      {stopAlerts.length > 0 && (
        <div className="rounded-2xl border-2 border-red-500 bg-red-500/15 p-4 space-y-2 shadow-lg">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-extrabold text-red-300">
              <AlertTriangle className="h-5 w-5 text-red-400 animate-pulse" />
              🚨 盤中停損觸價警報（共 {stopAlerts.length} 筆觸發 · 已發送警報通知）
            </div>
            <button
              type="button"
              onClick={onClearAlerts}
              className="rounded-lg border border-red-400/40 px-2.5 py-1 text-[11px] text-red-200 hover:bg-red-500/20"
            >
              已知悉清除
            </button>
          </div>
          <div className="space-y-1.5 text-xs">
            {stopAlerts.slice(0, 6).map((al) => (
              <div
                key={al.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-bgDeep/80 px-3 py-2"
              >
                <div>
                  <strong className="text-red-300">
                    [{al.triggeredAt}] {al.code} {al.name}
                  </strong>{" "}
                  <span className="text-slate-300">
                    ({al.source} · {al.tradeMode === "DAY_TRADE" ? "當沖" : "波段"})
                  </span>
                  <div className="text-[11px] text-slate-300">
                    最新價 <strong>{al.currentPrice.toFixed(2)}</strong>（盤中極值{" "}
                    {al.extremePrice.toFixed(2)}）已觸及停損價{" "}
                    <strong className="text-twDown">{al.stopPrice.toFixed(2)}</strong>
                  </div>
                </div>
                <span className="rounded-full bg-red-500/25 px-2.5 py-0.5 text-[10.5px] font-bold text-red-200">
                  {al.telegramSent ? "✅ 已推播 Telegram + 本機" : "🔔 本機警報已觸發"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Control Header: 5-Min Silent Refresh Timer + Market Session + Stop-Loss Notification Setup */}
      <div className="rounded-2xl border border-sky-500/30 bg-panel p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
                <Radio className="h-4 w-4 text-sky-400 animate-pulse" />
                盤中 5 分鐘即時戰情室（手動追蹤 ＆ AI 推薦同步監控）
              </h2>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  marketSession.isIntraday
                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                    : "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                }`}
              >
                {marketSession.isIntraday ? `🟢 盤中即時 (${marketSession.timeTw})` : `🌙 盤後/休市 (${marketSession.timeTw})`}
              </span>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              每 5 分鐘自動靜默刷新 K 線、盤中 5 分 K 棒、建議股數與停損（平時不傳訊息打擾；
              <strong className="text-red-300">唯獨觸及停損價時立即發送警報通知</strong>，同時 AI 同步執行盤中篩選模擬）。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={onToggleAutoRefresh}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 font-semibold transition ${
                autoRefreshEnabled && marketSession.isIntraday
                  ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                  : autoRefreshEnabled
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                  : "border-slate-700 bg-panelSoft text-slate-400"
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              {!autoRefreshEnabled
                ? "自動刷新已關閉"
                : marketSession.isIntraday
                ? `盤中自動刷新 ON (${mm}:${ss})`
                : "🌙 盤後待命（09:00自動啟用）"}
            </button>
            <button
              type="button"
              disabled={isRefreshing}
              onClick={onManualRefreshNow}
              className="inline-flex items-center gap-1 rounded-xl bg-amber-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
              {isRefreshing ? "刷新中…" : "立即刷新"}
            </button>
            <button
              type="button"
              onClick={() => setShowAlertConfig((v) => !v)}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-panelSoft px-2.5 py-1.5 text-slate-200 hover:bg-slate-800"
            >
              <Bell className="h-3.5 w-3.5 text-red-400" />
              停損通知設定
            </button>
          </div>
        </div>

        {/* Status Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-panelSoft px-3 py-2 text-[11px] text-slate-300">
          <div className="flex flex-wrap items-center gap-3">
            <span>
              📡 監控總數：<strong>{unifiedTargets.length} 檔</strong>（我的追蹤{" "}
              {unifiedTargets.filter((t) => t.isUserTracked).length} · AI 推薦{" "}
              {unifiedTargets.filter((t) => t.isAiRecommended).length}）
            </span>
            <span>
              🕒 上次靜默更新：<strong>{lastRefreshedAt || "載入快照基準"}</strong>
            </span>
            {primaryQuoteSource && (
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  primaryQuoteSource === "FUGLE"
                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                    : primaryQuoteSource === "MIS"
                    ? "bg-sky-500/20 text-sky-300 border border-sky-500/40"
                    : primaryQuoteSource === "SYNTHETIC"
                    ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                    : "bg-slate-800 text-slate-300"
                }`}
              >
                {primaryQuoteSource === "FUGLE"
                  ? "⚡ 富果 Fugle 官方即時"
                  : primaryQuoteSource === "MIS"
                  ? "📡 證交所 MIS 即時"
                  : primaryQuoteSource === "SYNTHETIC"
                  ? "⚠️ 合成 K 線（僅供顯示，不參與 AI 當沖）"
                  : "📊 Yahoo 盤中"}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {radarHiddenCodes.length > 0 && (
              <button
                type="button"
                onClick={() => setShowHiddenDrawer((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-semibold text-amber-300 hover:bg-amber-500/20"
              >
                <EyeOff className="h-3 w-3" />
                已隱藏 ({radarHiddenCodes.length})
              </button>
            )}
            {(radarOrder.length > 0 || radarHiddenCodes.length > 0) && onResetRadarCustom && (
              <button
                type="button"
                onClick={onResetRadarCustom}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-bgDeep px-2 py-0.5 text-[10.5px] text-slate-300 hover:text-amber-300"
              >
                <RotateCcw className="h-3 w-3" />
                恢復預設排序
                {radarHiddenCodes.length > 0 ? ` / 全還原` : ""}
              </button>
            )}
            <span className="text-amber-300">{marketSession.label}</span>
          </div>
        </div>

        {/* Individual Hidden Stock Restore Drawer */}
        {showHiddenDrawer && radarHiddenCodes.length > 0 && (
          <div className="rounded-xl border border-amber-500/30 bg-bgDeep/80 p-2.5 space-y-1.5 text-xs">
            <div className="flex items-center justify-between text-[11px] font-semibold text-amber-300">
              <span>👁️ 盤中盯盤已隱藏清單（不影響自選與持倉，點代號即可還原）</span>
              <button
                type="button"
                onClick={() => setShowHiddenDrawer(false)}
                className="text-slate-400 hover:text-slate-200"
              >
                收合
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {radarHiddenCodes.map((hc) => {
                const meta = lookupStockSync(hc, stockDirectory);
                return (
                  <button
                    key={hc}
                    type="button"
                    onClick={() => onUnhideRadarCode?.(hc)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-panelSoft px-2.5 py-1 text-[11px] text-slate-200 hover:border-amber-400 hover:text-amber-200"
                  >
                    <Eye className="h-3 w-3 text-amber-400" />
                    <span className="font-bold">{hc}</span>
                    {meta?.name && <span className="text-slate-400">{meta.name}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Collapsible Stop-Loss Alert Channel Settings */}
        {showAlertConfig && (
          <div className="rounded-xl border border-slate-700 bg-panelSoft p-3 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-slate-100 flex items-center gap-1.5">
                <Settings2 className="h-4 w-4 text-amber-400" />
                停損觸價專屬通知管道（平時每 5 分鐘刷新絕不發訊息，僅跌破/突破停損時推播）
              </div>
              <button
                type="button"
                onClick={requestBrowserNotif}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                  notifGranted
                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                    : "bg-amber-500 text-slate-950"
                }`}
              >
                {notifGranted ? "✅ 瀏覽器系統通知已啟用" : "🔔 點此開啟瀏覽器通知"}
              </button>
            </div>
            <div className="text-[11px] text-amber-200/90">
              💡 線上網頁版（GitHub Pages）無法讀取你電腦的 `.env`，請在此貼入一次你的 Telegram Bot Token 與 Chat ID（會隨跨裝置雲端同步一起備份），盤中觸及停損即立刻推播！
            </div>
            <div className="grid gap-2 sm:grid-cols-4">
              <input
                type="password"
                value={tgTokenInput}
                onChange={(e) => setTgTokenInput(e.target.value)}
                placeholder="Telegram Bot Token"
                className="rounded-xl border border-slate-700 bg-bgDeep px-3 py-2 text-slate-100"
              />
              <input
                value={tgChatInput}
                onChange={(e) => setTgChatInput(e.target.value)}
                placeholder="Telegram Chat ID"
                className="rounded-xl border border-slate-700 bg-bgDeep px-3 py-2 text-slate-100"
              />
              <button
                type="button"
                onClick={async () => {
                  onSaveTelegramConfig(
                    tgTokenInput.trim(),
                    tgChatInput.trim(),
                    proxyUrlInput.trim(),
                    fugleKeyInput.trim()
                  );
                  const r = await sendTestTelegramStopLoss(tgTokenInput, tgChatInput);
                  if (r.ok) {
                    notify("✅ 已發送測試訊息到你的 Telegram！");
                  } else {
                    notify(`❌ Telegram 測試失敗：${r.error}`);
                  }
                }}
                className="rounded-xl border border-sky-500/40 bg-sky-500/15 py-2 font-semibold text-sky-300 hover:bg-sky-500/25"
              >
                🧪 測試發送
              </button>
              <button
                type="button"
                onClick={() => {
                  onSaveTelegramConfig(
                    tgTokenInput.trim(),
                    tgChatInput.trim(),
                    proxyUrlInput.trim(),
                    fugleKeyInput.trim()
                  );
                  setShowAlertConfig(false);
                  notify("已儲存停損推播＆即時報價設定！");
                }}
                className="rounded-xl bg-red-500 py-2 font-semibold text-white hover:bg-red-600"
              >
                儲存設定
              </button>
            </div>
            <div className="pt-1 border-t border-slate-800 space-y-1">
              <div className="text-[11px] text-slate-300 font-semibold">
                ⚡ 盤中即時 5分K Proxy URL（選填 · 貼上免費 Cloudflare Worker 網址即可盤中即時報價）
              </div>
              <input
                value={proxyUrlInput}
                onChange={(e) => setProxyUrlInput(e.target.value)}
                placeholder="例如 https://tw-stock-live.yourname.workers.dev（留空則用 FinMind / 雲端快照）"
                className="w-full rounded-xl border border-slate-700 bg-bgDeep px-3 py-2 text-slate-100"
              />
              <div className="pt-1 text-[11px] text-emerald-300 font-semibold">
                🚀 富果 Fugle 免費盤中 API Key（選填 · 搭配上方 Worker 可升級官方即時 5分K 與五檔報價）
              </div>
              <input
                type="password"
                value={fugleKeyInput}
                onChange={(e) => setFugleKeyInput(e.target.value)}
                placeholder="貼上 Fugle MarketData API Key（僅存本機，未填自動使用 MIS + Yahoo）"
                className="w-full rounded-xl border border-slate-700 bg-bgDeep px-3 py-2 text-slate-100"
              />
            </div>
          </div>
        )}

        {/* Quick Add Any Stock to 5-Min Live Radar + Filter Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap gap-1.5 text-xs">
            {[
              { key: "ALL", label: `全部監控 (${unifiedTargets.length})` },
              {
                key: "USER",
                label: `📌 我的追蹤＆持倉 (${unifiedTargets.filter((t) => t.isUserTracked).length})`,
              },
              {
                key: "AI",
                label: `🤖 AI 推薦＆飆股 (${unifiedTargets.filter((t) => t.isAiRecommended).length})`,
              },
              { key: "DANGER", label: "🚨 逼近/觸及停損" },
            ].map((tb) => (
              <button
                key={tb.key}
                type="button"
                onClick={() => setFilterTab(tb.key as typeof filterTab)}
                className={`rounded-xl px-3 py-1.5 font-semibold transition ${
                  filterTab === tb.key
                    ? "bg-red-500 text-white"
                    : "border border-slate-700 bg-panelSoft text-slate-300 hover:bg-slate-800"
                }`}
              >
                {tb.label}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              const c = quickCode.trim().toUpperCase();
              if (!c) return;
              onQuickAddWatchCode(c);
              setQuickCode("");
            }}
            className="flex items-center gap-1.5 text-xs"
          >
            <input
              value={quickCode}
              onChange={(e) => setQuickCode(e.target.value)}
              placeholder="輸入代號加入盯盤 (如2330)"
              className="w-44 rounded-xl border border-slate-700 bg-panelSoft px-3 py-1.5 text-slate-100"
            />
            {quickHint && (
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                {quickHint.name}
              </span>
            )}
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-xl border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 font-semibold text-amber-300 hover:bg-amber-500/25"
            >
              <PlusCircle className="h-3.5 w-3.5" />
              加入盯盤
            </button>
          </form>
        </div>
      </div>

      {/* AI Simultaneous Intraday Screening & Simulation Summary Bar */}
      <div className="rounded-2xl border border-red-500/25 bg-panel p-4 space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-bold text-slate-100">
            <Bot className="h-4 w-4 text-red-400" />
            AI 盤中同步篩選 ＆ 自動模擬引擎（隨每 5 分鐘刷新自動重算）
          </div>
          <div className="flex flex-wrap gap-2 text-[11px]">
            <span className="rounded-full bg-red-500/15 px-2.5 py-0.5 text-red-300 font-semibold">
              突破買進訊號{" "}
              {aiSimItems.filter((x) => x.aiAction === "AI_BUY_BREAKOUT").length} 檔
            </span>
            <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-amber-300 font-semibold">
              當沖偏多{" "}
              {aiSimItems.filter((x) => x.aiAction === "AI_DAYTRADE_LONG").length} 檔
            </span>
            <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-emerald-300 font-semibold">
              觸停損剔除{" "}
              {aiSimItems.filter((x) => x.aiAction === "AI_STOP_OUT").length} 檔
            </span>
          </div>
        </div>
        {aiSimLogs.length > 0 ? (
          <div className="rounded-xl bg-panelSoft p-2.5 space-y-1 text-[11px] text-slate-300">
            {aiSimLogs.slice(0, 4).map((lg, idx) => (
              <div key={idx}>• {lg}</div>
            ))}
          </div>
        ) : (
          <div className="text-[11px] text-slate-400">
            {marketBear
              ? "目前大盤處於空頭保護期，AI 盤中同步監控防守停損與當沖短打訊號，不盲目擴張波段倉位。"
              : "AI 正隨每 5 分鐘報價同步篩選盤中站穩 VWAP 且量價突破之起漲標的。"}
          </div>
        )}
      </div>

      {/* Quick-Jump Stock Index & Drag-and-Drop Reorder Bar */}
      {filteredTargets.length > 0 && (
        <div
          id="radar-index-bar"
          className="scroll-mt-28 rounded-2xl border border-slate-800 bg-panel p-3 space-y-2 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-bold text-slate-100">
              <span>📋 盯盤快速索引清單（共 {filteredTargets.length} 檔）</span>
              <span className="text-[10.5px] font-normal text-slate-400">
                {touchSortMode
                  ? "點 ◀ / ▶ 或長按拖曳調整順序（同步診斷室＆雲端）"
                  : "點股票直達卡片 · 手機長按 0.3 秒即可拖曳排序"}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCompactView((v) => !v)}
                className={`rounded-lg border px-2 py-0.5 text-[11px] font-semibold transition ${
                  compactView
                    ? "border-sky-400 bg-sky-500/20 text-sky-200"
                    : "border-slate-700 bg-panelSoft text-slate-300 hover:bg-slate-800"
                }`}
              >
                {compactView ? "🃏 切回完整卡片" : "📋 精簡看盤表"}
              </button>
              {!compactView && (
                <button
                  type="button"
                  onClick={() => {
                    const next = !defaultChartOpen;
                    setDefaultChartOpen(next);
                    setOpenCharts({});
                  }}
                  className="rounded-lg border border-slate-700 bg-panelSoft px-2 py-0.5 text-[11px] font-semibold text-slate-300 hover:bg-slate-800"
                >
                  {defaultChartOpen ? "📉 全收合K線" : "📈 全展開K線"}
                </button>
              )}
              <button
                type="button"
                onClick={() => setTouchSortMode((v) => !v)}
                className={`rounded-lg border px-2 py-0.5 text-[11px] font-semibold transition ${
                  touchSortMode
                    ? "border-amber-400 bg-amber-500/20 text-amber-200"
                    : "border-slate-700 bg-panelSoft text-slate-300 hover:bg-slate-800"
                }`}
              >
                {touchSortMode ? "✅ 完成排序" : "↕️ 調整順序"}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {filteredTargets.map((t, idx) => {
              const q = liveQuotes[t.code];
              const dBars = dailyCharts[t.code] ?? [];
              const lastBar = dBars.length > 0 ? dBars[dBars.length - 1] : null;
              const prevBar = dBars.length >= 2 ? dBars[dBars.length - 2] : null;
              const ret =
                q?.dayRet ??
                (lastBar && prevBar && prevBar.close > 0
                  ? lastBar.close / prevBar.close - 1
                  : 0);
              const isDragging = dragCode === t.code || indexTouchDrag.touchDragCode === t.code;
              const isDragOver =
                (dragOverCode === t.code && dragCode !== t.code) ||
                (indexTouchDrag.touchOverCode === t.code && indexTouchDrag.touchDragCode !== t.code);

              const jumpToCard = () => {
                if (indexTouchDrag.shouldSuppressClick()) return;
                const el = document.getElementById(`radar-card-${t.code}`);
                if (el) {
                  el.scrollIntoView({ behavior: "smooth", block: "center" });
                }
                setPinnedFlashCode(t.code);
                window.setTimeout(() => {
                  setPinnedFlashCode((cur) => (cur === t.code ? null : cur));
                }, 2200);
              };

              return (
                <div
                  key={t.code}
                  data-reorder-code={t.code}
                  draggable={Boolean(onChangeRadarOrder)}
                  {...indexTouchDrag.getTouchHandlers(t.code, "data-reorder-code")}
                  onDragStart={() => setDragCode(t.code)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (dragOverCode !== t.code) setDragOverCode(t.code);
                  }}
                  onDragLeave={() => {
                    if (dragOverCode === t.code) setDragOverCode(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragCode) reorderRadarCodes(dragCode, t.code);
                    setDragCode(null);
                    setDragOverCode(null);
                  }}
                  onDragEnd={() => {
                    setDragCode(null);
                    setDragOverCode(null);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 transition select-none touch-manipulation ${
                    isDragging
                      ? "opacity-60 border-amber-400 bg-amber-500/25 ring-2 ring-amber-400 scale-105"
                      : isDragOver
                      ? "border-amber-400 bg-amber-500/25 scale-105"
                      : t.isHeldOrSim
                      ? "border-amber-500/45 bg-amber-500/10 hover:bg-amber-500/20"
                      : "border-slate-700/90 bg-panelSoft hover:border-slate-500"
                  }`}
                >
                  <GripVertical className="h-3.5 w-3.5 text-slate-400 cursor-grab shrink-0" />
                  {touchSortMode && idx > 0 && (
                    <button
                      type="button"
                      onClick={() => reorderRadarCodes(t.code, filteredTargets[idx - 1].code)}
                      className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-amber-300 hover:bg-slate-700"
                      title="往前移"
                    >
                      ◀
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={jumpToCard}
                    className="inline-flex items-center gap-1 text-left"
                  >
                    <span className="font-bold text-slate-100">{t.code}</span>
                    <span className="text-[11px] text-slate-300 max-w-[4.5rem] truncate">
                      {t.name}
                    </span>
                    <span className={`text-[10.5px] font-semibold ${twColor(ret)}`}>
                      {ret > 0 ? "+" : ""}
                      {(ret * 100).toFixed(1)}%
                    </span>
                  </button>
                  {touchSortMode && idx < filteredTargets.length - 1 && (
                    <button
                      type="button"
                      onClick={() => reorderRadarCodes(t.code, filteredTargets[idx + 1].code)}
                      className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-amber-300 hover:bg-slate-700"
                      title="往後移"
                    >
                      ▶
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Live Monitored Stock Cards (K-Line + 5m Intraday K-Bars + Suggested Shares + Stop + Sim Order) */}
      {filteredTargets.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-panel p-6 text-center text-xs text-slate-400">
          <ShieldAlert className="mx-auto mb-2 h-7 w-7 text-slate-500" />
          目前此分類暫無監控個股，可於上方輸入四碼代號加入盯盤。
        </div>
      ) : (
        <div className={compactView ? "space-y-2" : "grid gap-3.5 sm:grid-cols-2"}>
          {filteredTargets.map((t) => {
            const q = liveQuotes[t.code];
            const dBars = dailyCharts[t.code] ?? [];
            const rawIntra = q?.bars5m?.length
              ? q.bars5m
              : intradayCharts[t.code]?.length
              ? intradayCharts[t.code]
              : dBars.length > 0
              ? buildSession5mFromDailyBar(dBars[dBars.length - 1], t.code)
              : [];

            const regAlert = regulatoryAlerts?.[t.code.trim().toUpperCase()];
            const bestRec = recommendBestAction({
              code: t.code,
              name: t.name,
              bars: dBars,
              intradayBars: rawIntra,
              candidate: t.candidate,
              surge: t.surge,
              fallbackPrice: q?.close ?? (t.heldEntryPrice || undefined),
              marketBear,
              availableCash: availableSimCash,
              regulatoryAlert: regAlert,
            });

            const sel = cardMode[t.code] ?? {
              mode: t.heldShares > 0 ? t.tradeMode : bestRec.recommendedMode,
              side: t.heldShares > 0 ? t.side : bestRec.recommendedSide,
            };
            const advice = computeOrderSuggestion({
              code: t.code,
              name: t.name,
              tradeMode: sel.mode,
              side: sel.side,
              budget,
              availableCash: availableSimCash,
              bars: dBars,
              intradayBars: rawIntra,
              candidate: t.candidate,
              surge: t.surge,
              fallbackPrice: t.heldEntryPrice || undefined,
              marketBear,
            });

            const livePx = q?.close ?? advice?.refPrice ?? t.heldEntryPrice ?? 0;
            const dayRet = q?.dayRet ?? advice?.dayChangePct ?? 0;
            const dayHigh = q?.high ?? (dBars.length ? dBars[dBars.length - 1].high : livePx);
            const dayLow = q?.low ?? (dBars.length ? dBars[dBars.length - 1].low : livePx);
            const vwap = q?.vwap ?? advice?.vwap ?? livePx;

            const aiSuggestedEntry = advice?.suggestedEntry ?? livePx;
            const aiSuggestedStop = advice?.suggestedStop ?? t.activeStopPrice;
            const aiSuggestedTp = advice?.suggestedTakeProfit ?? 0;

            const customPxRaw = (cardPrice[t.code] ?? "").trim();
            const customStopRaw = (cardStop[t.code] ?? "").trim();
            const customTpRaw = (cardTp[t.code] ?? "").trim();
            const hasCustomPx = customPxRaw !== "" && Number(customPxRaw) > 0;

            // Default is strictly AI suggested price; when user changes entry price,
            // dynamically recalculate stop-loss, take-profit & suggested shares!
            const effEntry = hasCustomPx ? Number(customPxRaw) : aiSuggestedEntry;

            let dynamicStop = aiSuggestedStop;
            let dynamicTp = aiSuggestedTp;
            if (hasCustomPx && aiSuggestedEntry > 0) {
              const tick = twTickSize(effEntry, t.isEtf);
              const baseRiskDist = Math.max(
                tick,
                advice?.atr14 ? Math.abs(aiSuggestedEntry - aiSuggestedStop) : effEntry * 0.05
              );
              if (sel.side === "SHORT") {
                dynamicStop = ceilTwTick(effEntry + baseRiskDist, t.isEtf);
                const tpRatio = aiSuggestedTp > 0 ? aiSuggestedTp / aiSuggestedEntry : 0.965;
                dynamicTp = floorTwTick(Math.max(tick, effEntry * tpRatio), t.isEtf);
              } else {
                dynamicStop = floorTwTick(Math.max(tick, effEntry - baseRiskDist), t.isEtf);
                const tpRatio = aiSuggestedTp > 0 ? aiSuggestedTp / aiSuggestedEntry : 1.2;
                dynamicTp = floorTwTick(Math.max(effEntry + tick, effEntry * tpRatio), t.isEtf);
              }
            }

            const effStop =
              customStopRaw !== "" && Number(customStopRaw) > 0
                ? Number(customStopRaw)
                : dynamicStop;
            const effTp =
              customTpRaw !== "" && Number(customTpRaw) > 0
                ? Number(customTpRaw)
                : dynamicTp;

            const defaultShares =
              effEntry > 0 && effStop > 0 && Math.abs(effEntry - effStop) > 1e-6
                ? suggestShares(budget, effEntry, effStop, sel.mode === "DAY_TRADE")
                : advice?.suggestedShares ?? (sel.mode === "DAY_TRADE" ? 0 : 1);
            const customRaw = cardShares[t.code] ?? "";
            const chosenShares =
              customRaw.trim() !== "" && Number(customRaw) > 0
                ? Math.floor(Number(customRaw))
                : defaultShares;

            const oddExec =
              aiSuggestedEntry > 0 && isOddLotShares(chosenShares)
                ? resolveExecutionQuote({
                    code: t.code,
                    shares: chosenShares,
                    action: sel.side === "SHORT" ? "SELL" : "BUY",
                    boardPrice: aiSuggestedEntry,
                    liveOddQuote: q?.oddLot,
                    snapshotOddQuote: oddLotPrices?.[t.code.trim().toUpperCase()],
                  })
                : null;

            const isHeldAnchor = t.heldShares > 0 && t.heldEntryPrice > 0;
            const heldStop =
              isHeldAnchor && t.activeStopPrice > 0
                ? t.activeStopPrice
                : isHeldAnchor
                ? floorTwTick(t.heldEntryPrice * 0.94, t.isEtf)
                : effStop;
            const heldTp =
              isHeldAnchor && t.activeTakeProfit > 0
                ? t.activeTakeProfit
                : isHeldAnchor
                ? floorTwTick(t.heldEntryPrice * 1.2, t.isEtf)
                : effTp;

            const monitorStop = isHeldAnchor ? heldStop : effStop;
            const chartEntry = isHeldAnchor && !hasCustomPx ? t.heldEntryPrice : effEntry;
            const chartStop = isHeldAnchor && !hasCustomPx ? heldStop : effStop;
            const chartTp = isHeldAnchor && !hasCustomPx ? heldTp : effTp;
            const distPct =
              livePx > 0 && monitorStop > 0
                ? sel.side === "SHORT"
                  ? (monitorStop - livePx) / livePx
                  : (livePx - monitorStop) / livePx
                : 0.05;
            const isBreached = distPct <= 0;
            const meterPct = Math.max(0, Math.min(100, Math.round((distPct / 0.1) * 100)));

            const aiLive = aiMap.get(t.code);
            const isChartOpen = openCharts[t.code] ?? defaultChartOpen;
            const isCustomOrderOpen = openCustomOrder[t.code] ?? false;

            const cardDragging = cardTouchDrag.touchDragCode === t.code;
            const cardDragOver =
              cardTouchDrag.touchOverCode === t.code && cardTouchDrag.touchDragCode !== t.code;

            if (compactView && expandedCompactCode !== t.code) {
              return (
                <div
                  key={t.code}
                  id={`radar-card-${t.code}`}
                  data-reorder-card={t.code}
                  {...cardTouchDrag.getTouchHandlers(t.code, "data-reorder-card")}
                  className={`scroll-mt-28 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-xs transition select-none touch-manipulation ${
                    cardDragging
                      ? "opacity-60 border-amber-400 bg-amber-500/20 ring-2 ring-amber-400"
                      : cardDragOver
                      ? "border-amber-400 bg-amber-500/20 scale-[1.01]"
                      : pinnedFlashCode === t.code
                      ? "border-amber-400 bg-amber-500/15 ring-2 ring-amber-400/70"
                      : isBreached
                      ? "border-red-500 bg-red-500/10"
                      : t.isHeldOrSim
                      ? "border-amber-500/45 bg-panel"
                      : "border-slate-800 bg-panel"
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="font-extrabold text-white">{t.code}</span>
                    <span className="font-semibold text-slate-200">{t.name}</span>
                    {t.isHeldOrSim && (
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                        持股/模擬
                      </span>
                    )}
                    {regAlert && (
                      <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] font-bold text-red-300">
                        {regAlert.level === "DISPOSITION"
                          ? "🚨處置"
                          : regAlert.level === "PENDING_DISPOSITION"
                          ? "⛔將處置"
                          : "⚠️注意"}
                      </span>
                    )}
                    <span className="text-[11px] text-slate-400">
                      停損 {effStop.toFixed(2)} (
                      <span className={isBreached ? "text-red-400 font-bold" : "text-slate-300"}>
                        距 {(distPct * 100).toFixed(1)}%
                      </span>
                      )
                    </span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <div className="text-right">
                      <span className="font-bold text-slate-100">{livePx.toFixed(2)}</span>{" "}
                      <span className={`font-semibold ${twColor(dayRet)}`}>
                        {dayRet > 0 ? "+" : ""}
                        {(dayRet * 100).toFixed(2)}%
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setExpandedCompactCode(t.code)}
                      className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25"
                    >
                      展開K線/下單
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={t.code}
                id={`radar-card-${t.code}`}
                data-reorder-card={t.code}
                className={`scroll-mt-28 rounded-2xl border p-4 space-y-3 transition ${
                  cardDragging
                    ? "opacity-60 border-amber-400 bg-amber-500/20 ring-2 ring-amber-400"
                    : cardDragOver
                    ? "border-amber-400 bg-amber-500/20 ring-2 ring-amber-400/70"
                    : pinnedFlashCode === t.code
                    ? "border-amber-400 bg-amber-500/15 ring-2 ring-amber-400/70"
                    : isBreached
                    ? "border-red-500 bg-red-500/10 shadow-[0_0_20px_rgba(239,68,68,0.2)]"
                    : t.isHeldOrSim
                    ? "border-amber-500/50 bg-panel"
                    : t.isUserTracked
                    ? "border-amber-500/30 bg-panel"
                    : "border-slate-800 bg-panel"
                }`}
              >
                {/* Card Header: Long-press drag handle + Code + Name + Source Badges + Live Price */}
                {compactView && expandedCompactCode === t.code && (
                  <div className="flex justify-end -mt-1 -mb-1">
                    <button
                      type="button"
                      onClick={() => setExpandedCompactCode(null)}
                      className="rounded-lg border border-slate-700 bg-panelSoft px-2 py-0.5 text-[10.5px] text-slate-300 hover:bg-slate-800"
                    >
                      收合回精簡列
                    </button>
                  </div>
                )}
                <div
                  {...cardTouchDrag.getTouchHandlers(t.code, "data-reorder-card")}
                  className="flex items-start justify-between gap-2 select-none touch-manipulation"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <GripVertical
                        className="h-4 w-4 text-slate-500 shrink-0 cursor-grab"
                        aria-label="長按拖曳調整順序"
                      />
                      <span className="text-base font-extrabold text-white">{t.code}</span>
                      <span className="text-sm font-bold text-slate-100">{t.name}</span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                        {t.industry}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {t.sources.map((src, i) => (
                        <span
                          key={i}
                          className="rounded-md bg-panelSoft border border-slate-700/80 px-1.5 py-0.5 text-[10px] font-medium text-amber-300"
                        >
                          {src}
                        </span>
                      ))}
                      {aiLive && (
                        <span className="rounded-md bg-sky-500/15 border border-sky-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                          {aiLive.aiLabel}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-start gap-2 shrink-0">
                    <div className="text-right">
                      <div className={`text-lg font-extrabold ${twColor(dayRet)}`}>
                        {livePx > 0 ? livePx.toFixed(2) : "—"}
                      </div>
                      <div className={`text-xs font-bold ${twColor(dayRet)}`}>
                        {dayRet >= 0 ? "+" : ""}
                        {(dayRet * 100).toFixed(2)}%
                      </div>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      {onChangeRadarOrder && (
                        <>
                          <button
                            type="button"
                            onClick={() => moveRadarItem(t.code, -1)}
                            title="上移順位"
                            className="rounded border border-slate-700 bg-bgDeep p-0.5 text-slate-400 hover:border-amber-400 hover:text-amber-300"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveRadarItem(t.code, 1)}
                            title="下移順位"
                            className="rounded border border-slate-700 bg-bgDeep p-0.5 text-slate-400 hover:border-amber-400 hover:text-amber-300"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                        </>
                      )}
                      {onHideRadarCode && (
                        <button
                          type="button"
                          onClick={() => onHideRadarCode(t.code)}
                          title="暫時隱藏於盤中盯盤（不會刪除自選或持倉，可隨時還原）"
                          className="rounded border border-slate-700 bg-bgDeep p-1 text-slate-400 hover:border-amber-400 hover:text-amber-300"
                        >
                          <EyeOff className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Auto Best-Action & Directional Bias Banner */}
                <div
                  className={`rounded-xl border px-3 py-2 text-[11px] space-y-0.5 ${
                    bestRec.tone === "buy"
                      ? "border-red-500/35 bg-red-500/10 text-red-100"
                      : bestRec.tone === "sell"
                      ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-100"
                      : bestRec.tone === "warn"
                      ? "border-amber-500/35 bg-amber-500/10 text-amber-100"
                      : "border-slate-700 bg-panelSoft text-slate-200"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-bold">
                      {bestRec.biasLabel} · {bestRec.actionLabel}
                    </span>
                    <span className="text-[10px] opacity-80">
                      波段多 {bestRec.scores.swingLong} · 當沖多 {bestRec.scores.dayLong} · 當沖空{" "}
                      {bestRec.scores.dayShort}
                    </span>
                  </div>
                  <div className="text-[10.5px] opacity-90">{bestRec.reason}</div>
                </div>

                {/* Intraday H/L/VWAP + Visual Stop-Loss Distance Meter */}
                <div className="rounded-xl bg-panelSoft p-2.5 space-y-1.5 text-[11px]">
                  <div className="flex flex-wrap justify-between text-slate-400">
                    <span>
                      今高 <strong className="text-twUp">{dayHigh.toFixed(2)}</strong> · 今低{" "}
                      <strong className="text-twDown">{dayLow.toFixed(2)}</strong> · 均價(VWAP){" "}
                      <strong className="text-amber-300">{vwap.toFixed(2)}</strong>
                    </span>
                    <span className={isBreached ? "font-bold text-red-400" : "text-slate-300"}>
                      {isBreached
                        ? "🚨 已觸及停損價！"
                        : `距停損 ${(distPct * 100).toFixed(1)}%`}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full transition-all ${
                        isBreached
                          ? "bg-red-500 w-full"
                          : distPct < 0.025
                          ? "bg-amber-400"
                          : "bg-emerald-400"
                      }`}
                      style={{ width: `${isBreached ? 100 : Math.max(8, meterPct)}%` }}
                    />
                  </div>
                </div>

                {/* PRIMARY: K-Line Chart ON TOP (with quick collapse toggle) */}
                {(dBars.length > 0 || rawIntra.length > 0) && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-slate-300">📊 即時 5 分 K / 日 K 走勢</span>
                      <button
                        type="button"
                        onClick={() =>
                          setOpenCharts((prev) => ({ ...prev, [t.code]: !isChartOpen }))
                        }
                        className="rounded-lg border border-slate-700 bg-panelSoft px-2 py-0.5 text-[10.5px] text-slate-300 hover:bg-slate-800"
                      >
                        {isChartOpen ? "收合 K 線" : "展開 K 線"}
                      </button>
                    </div>
                    {isChartOpen && (
                      <KLineChart
                        bars={dBars}
                        intradayBars={rawIntra}
                        defaultView={rawIntra.length > 0 ? "intraday" : "daily"}
                        stopPrice={chartStop}
                        entryPrice={chartEntry}
                        targetPrice={chartTp > 0 ? chartTp : undefined}
                        height={205}
                      />
                    )}
                  </div>
                )}

                {/* Mode Switcher (波段 vs 當沖做多 vs 當沖放空) + Auto Order Advice Grid */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="inline-flex rounded-lg border border-slate-700 bg-bgDeep p-0.5">
                      {[
                        { label: "📈 波段留倉", mode: "SWING" as TradeMode, side: "LONG" as TradeSide },
                        { label: "⚡ 當沖做多", mode: "DAY_TRADE" as TradeMode, side: "LONG" as TradeSide },
                        { label: "⚡ 當沖放空", mode: "DAY_TRADE" as TradeMode, side: "SHORT" as TradeSide },
                      ].map((opt) => {
                        const active = sel.mode === opt.mode && sel.side === opt.side;
                        return (
                          <button
                            key={`${opt.mode}-${opt.side}`}
                            type="button"
                            onClick={() =>
                              setCardMode((prev) => ({
                                ...prev,
                                [t.code]: { mode: opt.mode, side: opt.side },
                              }))
                            }
                            className={`rounded-md px-2 py-0.5 font-semibold transition ${
                              active
                                ? "bg-amber-500 text-slate-950"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                    <span className="text-[10.5px] text-slate-400">
                      {sel.mode === "DAY_TRADE" ? "證交稅 0.15% 減半" : "證交稅 0.30%"}
                    </span>
                  </div>

                  {advice && (() => {
                    const isDtCard = sel.mode === "DAY_TRADE";
                    const showHeldBasis = isHeldAnchor && !hasCustomPx && !isCustomOrderOpen;
                    const dispEntry = showHeldBasis ? t.heldEntryPrice : effEntry;
                    const dispStop = showHeldBasis ? heldStop : effStop;
                    const dispTp = showHeldBasis ? heldTp : effTp;
                    const dispShares = showHeldBasis ? t.heldShares : chosenShares;
                    const cardCost = estimateOrderCost(dispEntry, dispShares);
                    const cardLivePnl =
                      showHeldBasis && dispEntry > 0 && livePx > 0
                        ? estimateNetPnl(dispEntry, livePx, dispShares, isDtCard, sel.side, t.code)
                        : 0;
                    const cardStopPnl =
                      dispEntry > 0 && dispStop > 0
                        ? estimateNetPnl(dispEntry, dispStop, dispShares, isDtCard, sel.side, t.code)
                        : 0;
                    const cardTpPnl =
                      dispEntry > 0 && dispTp > 0
                        ? estimateNetPnl(dispEntry, dispTp, dispShares, isDtCard, sel.side, t.code)
                        : 0;
                    return (
                      <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-slate-800 bg-bgDeep/70 p-2.5 text-xs">
                        {showHeldBasis && (
                          <div className="col-span-3 flex flex-wrap items-center justify-between gap-1 border-b border-amber-500/25 pb-1.5 text-[10.5px]">
                            <span className="font-bold text-amber-300">
                              📌 依你的購入均價基準計算（停損與目標價皆鎖定你的成本）
                            </span>
                            <span className={`font-bold ${twColor(cardLivePnl)}`}>
                              目前淨損益 {fmtNtd(cardLivePnl)} (
                              {fmtSignedReturnPct(dispEntry, livePx, sel.side)})
                            </span>
                          </div>
                        )}
                        <div>
                          <div className="text-[10px] text-slate-400">
                            {showHeldBasis
                              ? `你的購入均價 (${dispShares}股)`
                              : `${sel.side === "SHORT" ? "建議先賣價" : "建議買進價"} (${dispShares}股)`}
                          </div>
                          <div className="font-bold text-slate-100">
                            {showHeldBasis ? "" : sel.side === "SHORT" ? "≥ " : "≤ "}
                            {dispEntry.toFixed(2)}
                          </div>
                          <div className="text-[10px] text-amber-300">
                            含費 NT${cardCost.toLocaleString()}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-400">
                            {showHeldBasis ? "持倉停損 (觸價實損)" : "防守停損 (觸價實損)"}
                          </div>
                          <div className="font-bold text-twDown">{dispStop.toFixed(2)}</div>
                          <div className="text-[10px] font-semibold text-twDown">
                            {fmtSignedReturnPct(dispEntry, dispStop, sel.side)} / {fmtNtd(cardStopPnl)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-400">
                            {showHeldBasis ? "持倉目標 (達標實賺)" : "目標停利 (達標實賺)"}
                          </div>
                          <div className="font-bold text-twUp">{dispTp.toFixed(2)}</div>
                          <div className="text-[10px] font-semibold text-twUp">
                            {fmtSignedReturnPct(dispEntry, dispTp, sel.side)} / {fmtNtd(cardTpPnl)}
                          </div>
                        </div>
                        <div className="col-span-3 border-t border-slate-800/80 pt-1.5 text-[11px] text-slate-300">
                          {advice.signalBadge}：{advice.summary}
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {/* Collapsible Custom Price / Stop / TP / Shares Simulated Order (Default Collapsed) */}
                <div className="rounded-xl border border-slate-800 bg-bgDeep/60 p-2.5 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenCustomOrder((prev) => ({
                          ...prev,
                          [t.code]: !isCustomOrderOpen,
                        }))
                      }
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-300 hover:text-amber-200"
                    >
                      <span>⚡ 自訂價格／股數模擬下單</span>
                      {isCustomOrderOpen ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>
                    {!isCustomOrderOpen && (
                      <button
                        type="button"
                        disabled={effEntry <= 0 || effStop <= 0 || chosenShares <= 0}
                        onClick={() => {
                          onPlaceSimOrder({
                            code: t.code,
                            name: t.name,
                            industry: t.industry,
                            tradeMode: sel.mode,
                            side: sel.side,
                            entryPrice: effEntry,
                            stopPrice: effStop,
                            takeProfitPrice: effTp > 0 ? effTp : undefined,
                            customShares: chosenShares,
                            note: `${
                              sel.mode === "DAY_TRADE"
                                ? `盤中戰情當沖${sel.side === "SHORT" ? "放空" : "做多"}`
                                : isOddLotShares(chosenShares)
                                ? "盤中戰情零股下單"
                                : "盤中戰情波段下單"
                            }`,
                          });
                        }}
                        className="rounded-lg bg-red-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-600 disabled:opacity-50"
                      >
                        {marketSession.isIntraday
                          ? `⚡ 依AI建議下單 (${chosenShares}股 @ ${effEntry.toFixed(2)})`
                          : `📅 預約AI價 (${chosenShares}股 @ ${effEntry.toFixed(2)})`}
                      </button>
                    )}
                  </div>

                  {isCustomOrderOpen && (
                    <div className="space-y-2 border-t border-slate-800/80 pt-2">
                      <div className="flex flex-wrap items-center justify-between gap-1 text-[10.5px]">
                        <span className="text-slate-400">
                          預設為 AI 建議價（{aiSuggestedEntry.toFixed(2)}）；修改委託價時停損／停利會自動重算
                        </span>
                        {oddExec && (
                          <button
                            type="button"
                            onClick={() =>
                              setCardPrice((prev) => ({
                                ...prev,
                                [t.code]: String(oddExec.price),
                              }))
                            }
                            className="rounded bg-sky-500/15 border border-sky-500/35 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/25"
                          >
                            {oddExec.sourceLabel} {oddExec.price.toFixed(2)}（點此帶入）
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-0.5">委託價 (預設AI價)</label>
                          <input
                            type="number"
                            inputMode="decimal"
                            step="0.05"
                            value={cardPrice[t.code] ?? ""}
                            onChange={(e) =>
                              setCardPrice((prev) => ({ ...prev, [t.code]: e.target.value }))
                            }
                            onBlur={() => {
                              const v = Number(cardPrice[t.code]);
                              if (v > 0) {
                                const aligned = floorTwTick(v, t.isEtf);
                                if (Math.abs(aligned - v) > 1e-6) {
                                  setCardPrice((prev) => ({ ...prev, [t.code]: String(aligned) }));
                                  notify(`已自動對齊台股合法檔位：${v} → ${aligned}`);
                                }
                              }
                            }}
                            placeholder={aiSuggestedEntry > 0 ? aiSuggestedEntry.toFixed(2) : "AI建議價"}
                            className="w-full rounded-lg border border-slate-700 bg-panelSoft px-2 py-1.5 text-slate-100"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-0.5">停損價 (隨價連動)</label>
                          <input
                            type="number"
                            inputMode="decimal"
                            step="0.05"
                            value={cardStop[t.code] ?? ""}
                            onChange={(e) =>
                              setCardStop((prev) => ({ ...prev, [t.code]: e.target.value }))
                            }
                            onBlur={() => {
                              const v = Number(cardStop[t.code]);
                              if (v > 0) {
                                const aligned = floorTwTick(v, t.isEtf);
                                if (Math.abs(aligned - v) > 1e-6) {
                                  setCardStop((prev) => ({ ...prev, [t.code]: String(aligned) }));
                                }
                              }
                            }}
                            placeholder={dynamicStop > 0 ? dynamicStop.toFixed(2) : "停損"}
                            className="w-full rounded-lg border border-slate-700 bg-panelSoft px-2 py-1.5 text-slate-100"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-0.5">停利價 (隨價連動)</label>
                          <input
                            type="number"
                            inputMode="decimal"
                            step="0.05"
                            value={cardTp[t.code] ?? ""}
                            onChange={(e) =>
                              setCardTp((prev) => ({ ...prev, [t.code]: e.target.value }))
                            }
                            onBlur={() => {
                              const v = Number(cardTp[t.code]);
                              if (v > 0) {
                                const aligned = floorTwTick(v, t.isEtf);
                                if (Math.abs(aligned - v) > 1e-6) {
                                  setCardTp((prev) => ({ ...prev, [t.code]: String(aligned) }));
                                }
                              }
                            }}
                            placeholder={dynamicTp > 0 ? dynamicTp.toFixed(2) : "選填"}
                            className="w-full rounded-lg border border-slate-700 bg-panelSoft px-2 py-1.5 text-slate-100"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-0.5">
                            股數 {isOddLotShares(chosenShares) ? "(零股)" : "(整張)"}
                          </label>
                          <input
                            type="number"
                            inputMode="numeric"
                            min={sel.mode === "DAY_TRADE" ? 1000 : 1}
                            step={sel.mode === "DAY_TRADE" ? 1000 : 1}
                            value={customRaw}
                            onChange={(e) =>
                              setCardShares((prev) => ({ ...prev, [t.code]: e.target.value }))
                            }
                            placeholder={
                              sel.mode === "DAY_TRADE"
                                ? defaultShares >= 1000
                                  ? `${defaultShares}股`
                                  : "限1000倍數"
                                : `${defaultShares}股`
                            }
                            className="w-full rounded-lg border border-slate-700 bg-panelSoft px-2 py-1.5 text-slate-100"
                          />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {sel.mode === "SWING" && (
                          <div className="flex items-center gap-1 text-[10px]">
                            {[100, 500, 1000].map((qPreset) => (
                              <button
                                key={qPreset}
                                type="button"
                                onClick={() =>
                                  setCardShares((prev) => ({ ...prev, [t.code]: String(qPreset) }))
                                }
                                className="rounded-md border border-slate-700 bg-panelSoft px-1.5 py-1 text-slate-300 hover:border-amber-400 hover:text-amber-300"
                              >
                                {qPreset === 1000 ? "1張" : `${qPreset}股`}
                              </button>
                            ))}
                          </div>
                        )}
                        <button
                          type="button"
                          disabled={effEntry <= 0 || effStop <= 0 || chosenShares <= 0}
                          onClick={() => {
                            onPlaceSimOrder({
                              code: t.code,
                              name: t.name,
                              industry: t.industry,
                              tradeMode: sel.mode,
                              side: sel.side,
                              entryPrice: effEntry,
                              stopPrice: effStop,
                              takeProfitPrice: effTp > 0 ? effTp : undefined,
                              customShares: chosenShares,
                              note: `${
                                sel.mode === "DAY_TRADE"
                                  ? `盤中戰情當沖${sel.side === "SHORT" ? "放空" : "做多"}`
                                  : isOddLotShares(chosenShares)
                                  ? "盤中戰情零股下單"
                                  : "盤中戰情波段下單"
                              }${customPxRaw ? ` (自訂價${effEntry})` : ""}`,
                            });
                            setCardShares((prev) => ({ ...prev, [t.code]: "" }));
                            setCardPrice((prev) => ({ ...prev, [t.code]: "" }));
                            setCardStop((prev) => ({ ...prev, [t.code]: "" }));
                            setCardTp((prev) => ({ ...prev, [t.code]: "" }));
                            setOpenCustomOrder((prev) => ({ ...prev, [t.code]: false }));
                            setFilterTab("ALL");
                            setPinnedFlashCode(t.code);
                            window.scrollTo({ top: 0, behavior: "smooth" });
                            window.setTimeout(() => {
                              setPinnedFlashCode((cur) => (cur === t.code ? null : cur));
                            }, 3500);
                          }}
                          className="flex-1 rounded-xl bg-red-500 px-3 py-1.5 font-semibold text-white hover:bg-red-600 disabled:opacity-50"
                        >
                          {marketSession.isIntraday
                            ? `⚡ 模擬${sel.mode === "DAY_TRADE" ? "當沖" : isOddLotShares(chosenShares) ? "零股買進" : "買進"} ${chosenShares}股 @ ${effEntry.toFixed(2)}`
                            : `📅 預約下營業日單 ${chosenShares}股 @ ${effEntry.toFixed(2)}`}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Plain-Language News & Official TWSE/TPEX Disposition/Attention Alert */}
                <NewsDigestBox
                  code={t.code}
                  name={t.name}
                  digest={newsDigests?.[t.code.trim().toUpperCase()]}
                  regulatoryAlert={regulatoryAlerts?.[t.code.trim().toUpperCase()]}
                  compact
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
