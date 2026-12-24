import React, { useEffect, useMemo, useState } from "react";
import {
  Bot,
  CalendarClock,
  Eye,
  Hand,
  PlusCircle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Trophy,
  XCircle,
  Zap,
} from "lucide-react";
import { fetchLatestBarsForCode, WatchStockItem } from "../aiDoctor";
import { recalculateHistoricalFalseStopDayTrades } from "../dayTradeEngine";
import { buildSession5mFromDailyBar } from "../intradayMonitor";
import {
  brokerFee,
  buildClosedTrade,
  ceilTwTick,
  computeLocalTradeStats,
  computeOrderSuggestion,
  consolidateSimPositions,
  DAY_TRADE_LOT_SIZE,
  DEFAULT_AI_DAY_TRADE_SIM,
  estimateNetPnl,
  estimateOrderCost,
  evaluatePaperPosition,
  floorTwTick,
  fmtSignedReturnPct,
  getTaiwanMarketSession,
  MarketRiskContext,
  mergeIntoSimPositions,
  suggestShares,
} from "../paperStore";
import {
  actualProfitNtd,
  actualReturnPct,
  computeTradeBasedProfitAndCapital,
  computeTwrSeries,
  migrateCapitalFlows,
  netContributed,
  resolveSimCapitalFlows,
  totalTopUpsOnly,
} from "../performance";
import {
  buildExitPendingOrder,
  buildOcoExitOrders,
  calcBrokerFee,
  checkPreTradeRisk,
  DEFAULT_FEE_CONFIG,
  getLockedSharesForPosition,
  isOddLotShares,
  recordDailyEquityPoint,
  resolveExecutionQuote,
} from "../simEngine";
import { isEtfCode, isInverseEtf, lookupStockAsync, lookupStockSync } from "../stockLookup";
import { getTaiwanTimeString } from "../timeUtils";
import {
  AiDayTradeSimState,
  AiSimStrategyMode,
  AppSimPortfolio,
  Candidate,
  ChartBar,
  ETFPlan,
  ForwardLive,
  IntradayBar,
  LocalPaperPosition,
  OddLotQuote,
  RegulatoryAlert,
  SimPendingOrder,
  SurgeRadarItem,
  TradeMode,
  TradeSide,
} from "../types";
import { KLineChart } from "./KLineChart";
import { ReplayGymPanel } from "./ReplayGymPanel";
import { SimAnalyticsPanel } from "./SimAnalyticsPanel";
import { SimWatchlistDrawer } from "./SimWatchlistDrawer";

interface Props {
  tradeDate: string;
  aiEtfPlan: ETFPlan;
  etfPlan: ETFPlan;
  forwardLive: ForwardLive;
  candidates: Candidate[];
  surgeRadar?: SurgeRadarItem[];
  watchlist: WatchStockItem[];
  marketContext: MarketRiskContext;
  charts: Record<string, ChartBar[]>;
  intradayCharts?: Record<string, IntradayBar[]>;
  liveCharts?: Record<string, ChartBar[]>;
  refreshingCharts?: boolean;
  onRefreshLiveCharts?: (codes: string[]) => void;
  onAddToWatchlist?: (code: string, name: string) => void;
  stockDirectory?: Record<string, string[]>;
  finmindToken?: string;
  allocationMode: "AI_AUTO" | "CUSTOM";
  appSim?: AppSimPortfolio;
  onChangeSim: (next: AppSimPortfolio) => void;
  aiCapitalTopUp?: number;
  onChangeAiCapitalTopUp?: (next: number) => void;
  aiDayTradeSim?: AiDayTradeSimState;
  onChangeAiDayTradeSim?: (next: AiDayTradeSimState) => void;
  aiDayTradeAccounts?: AiDayTradeSimState[];
  activeAiDayTradeAccountId?: string;
  onSelectAiDayTradeAccount?: (accountId: string) => void;
  onCreateAiDayTradeAccount?: (name: string, initialCapital: number, strategyMode: AiSimStrategyMode) => void;
  onRenameAiDayTradeAccount?: (accountId: string, nextName: string) => void;
  onRunAiDayTradeScan?: () => void;
  runningAiDayTrade?: boolean;
  oddLotPrices?: Record<string, OddLotQuote>;
  regulatoryAlerts?: Record<string, RegulatoryAlert>;
  radarOrder?: string[];
  hiddenWatchlistIds?: string[];
  onChangeHiddenWatchlistIds?: (ids: string[]) => void;
  simAccounts?: AppSimPortfolio[];
  activeSimAccountId?: string;
  onSelectSimAccount?: (accountId: string) => void;
  onCreateSimAccount?: (name: string, capital: number) => void;
  onGoETF: () => void;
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

function actionBadgeStyle(action: string): { label: string; cls: string } {
  switch (action) {
    case "ETF_BUY":
      return {
        label: "ETF買進",
        cls: "bg-red-500/20 text-red-300 border border-red-500/30",
      };
    case "ETF_SELL":
      return {
        label: "ETF減碼",
        cls: "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30",
      };
    case "STOCK_BUY":
      return {
        label: "個股買進",
        cls: "bg-amber-500/20 text-amber-300 border border-amber-500/30",
      };
    case "STOCK_SELL":
      return {
        label: "個股出場",
        cls: "bg-sky-500/20 text-sky-300 border border-sky-500/30",
      };
    default:
      return {
        label: action,
        cls: "bg-slate-700 text-slate-200",
      };
  }
}

export function AppSimPanel({
  tradeDate,
  aiEtfPlan,
  etfPlan,
  forwardLive,
  candidates,
  surgeRadar = [],
  watchlist,
  marketContext,
  charts,
  intradayCharts = {},
  liveCharts,
  refreshingCharts,
  onRefreshLiveCharts,
  onAddToWatchlist,
  stockDirectory,
  finmindToken,
  allocationMode,
  appSim,
  onChangeSim,
  aiCapitalTopUp = 0,
  onChangeAiCapitalTopUp,
  aiDayTradeSim,
  onChangeAiDayTradeSim,
  aiDayTradeAccounts,
  activeAiDayTradeAccountId,
  onSelectAiDayTradeAccount,
  onCreateAiDayTradeAccount,
  onRenameAiDayTradeAccount,
  onRunAiDayTradeScan,
  runningAiDayTrade,
  oddLotPrices,
  regulatoryAlerts,
  radarOrder = [],
  hiddenWatchlistIds = [],
  onChangeHiddenWatchlistIds,
  simAccounts,
  activeSimAccountId,
  onSelectSimAccount,
  onCreateSimAccount,
  onGoETF,
  notify,
}: Props) {
  const [simTrack, setSimTrack] = useState<"USER_MANUAL" | "AI_BOT" | "ANALYTICS" | "REPLAY">("USER_MANUAL");
  const aiDt = aiDayTradeSim ?? DEFAULT_AI_DAY_TRADE_SIM;
  const aiDtStats = useMemo(
    () => computeLocalTradeStats(aiDt.closedTrades),
    [aiDt.closedTrades]
  );
  const aiDtEvalPositions = useMemo(
    () =>
      aiDt.positions.map((p) =>
        evaluatePaperPosition(
          p,
          liveCharts?.[p.code] ?? charts[p.code],
          marketContext
        )
      ),
    [aiDt.positions, liveCharts, charts, marketContext]
  );
  const aiDtPosVal = aiDtEvalPositions.reduce((s, x) => {
    const isShort = x.pos.side === "SHORT";
    return s + (isShort ? x.pos.entry_price * x.pos.shares + x.unrealizedPnl : x.currentPrice * x.pos.shares);
  }, 0);
  const aiDtEquity = aiDt.cash + aiDtPosVal;
  const aiDtFlows = useMemo(
    () =>
      aiDt.capitalFlows && aiDt.capitalFlows.length > 0
        ? aiDt.capitalFlows
        : migrateCapitalFlows(aiDt.initialCapital, tradeDate, aiDt.logs),
    [aiDt.capitalFlows, aiDt.initialCapital, tradeDate, aiDt.logs]
  );
  const aiDtUnrealizedPnl = aiDtEvalPositions.reduce((s, x) => s + x.unrealizedPnl, 0);
  const aiDtPerf = computeTradeBasedProfitAndCapital({
    totalEquity: aiDtEquity,
    closedTrades: aiDt.closedTrades,
    stockUnrealizedPnl: aiDtUnrealizedPnl,
    fallbackContributed: netContributed(aiDtFlows, aiDt.initialCapital),
  });
  const aiDtContributed = aiDtPerf.trueContributed;
  const aiDtActualProfit = aiDtPerf.actualProfit;
  const aiDtRet = aiDtPerf.actualReturnPct;

  const defaultSim: AppSimPortfolio = {
    inceptionDate: tradeDate,
    initialCapital: 40000,
    cash: 40000,
    shares006208: 0,
    avg006208: 0,
    shares00631L: 0,
    avg00631L: 0,
    stockPositions: [],
    pendingOrders: [],
    closedTrades: [],
    logs: [],
  };

  const sim = appSim ?? defaultSim;
  const pendingOrders = sim.pendingOrders ?? [];
  const activePending = pendingOrders.filter((o) => o.status === "PENDING");
  const marketSession = getTaiwanMarketSession();

  const [capInput, setCapInput] = useState(String(sim.initialCapital));
  const [addCapInput, setAddCapInput] = useState("10000");
  const [aiTopUpInput, setAiTopUpInput] = useState("10000");
  const [aiDtTopUpInput, setAiDtTopUpInput] = useState("10000");
  const [simTradeMode, setSimTradeMode] = useState<TradeMode>("SWING");
  const [simSide, setSimSide] = useState<TradeSide>("LONG");
  const [forceImmediateFill, setForceImmediateFill] = useState(false);
  const [simCode, setSimCode] = useState("");
  const [simEntry, setSimEntry] = useState("");
  const [simStop, setSimStop] = useState("");
  const [simTp, setSimTp] = useState("");
  const [simQty, setSimQty] = useState("");
  const [adHocBars, setAdHocBars] = useState<Record<string, ChartBar[]>>({});
  const [loadingAdviceCode, setLoadingAdviceCode] = useState<string | null>(null);

  // Per-row custom shares, custom price & mode for Watchlist / Candidate quick-order buttons
  const [wlCustomQty, setWlCustomQty] = useState<Record<string, string>>({});
  const [wlCustomPrice, setWlCustomPrice] = useState<Record<string, string>>({});
  const [wlMode, setWlMode] = useState<Record<string, "SWING" | "DAY_LONG" | "DAY_SHORT">>({});
  const [candCustomQty, setCandCustomQty] = useState<Record<string, string>>({});
  const [candCustomPrice, setCandCustomPrice] = useState<Record<string, string>>({});
  const [candMode, setCandMode] = useState<Record<string, TradeMode>>({});
  const [openPosChartId, setOpenPosChartId] = useState<string | null>(null);
  const [openPosLotsId, setOpenPosLotsId] = useState<string | null>(null);
  const [exitPanel, setExitPanel] = useState<{
    posId: string;
    intent: "CLOSE" | "REDUCE";
    priceMode: "AI_LIMIT" | "MARKET";
    limitPrice: string;
    reducePct: number;
  } | null>(null);

  const [etfManualCode, setEtfManualCode] = useState<"006208" | "00631L">("006208");
  const [etfManualSide, setEtfManualSide] = useState<"BUY" | "SELL">("BUY");
  const [etfManualShares, setEtfManualShares] = useState("");

  const px6208 = etfPlan.etf_006208.price;
  const px631l = etfPlan.etf_00631l.price;
  const w6208 = etfPlan.etf_006208.target_weight;
  const w631l = etfPlan.etf_00631l.target_weight;
  const wSwing = Math.max(0, Number((1 - w6208 - w631l).toFixed(4)));

  const aiW6208 = aiEtfPlan.etf_006208.target_weight;
  const aiW631l = aiEtfPlan.etf_00631l.target_weight;
  const aiWSwing = Math.max(0, Number((1 - aiW6208 - aiW631l).toFixed(4)));

  const consolidatedStocks = useMemo(
    () => consolidateSimPositions(sim.stockPositions),
    [sim.stockPositions]
  );

  const evalStocks = useMemo(
    () =>
      consolidatedStocks.map((p) =>
        evaluatePaperPosition(
          p,
          liveCharts?.[p.code] ?? charts[p.code] ?? adHocBars[p.code],
          marketContext
        )
      ),
    [consolidatedStocks, charts, liveCharts, adHocBars, marketContext]
  );

  const reservedPendingCash = activePending.reduce((s, o) => s + o.reservedCash, 0);
  const val6208 = sim.shares006208 * px6208;
  const val631l = sim.shares00631L * px631l;
  const valStocks = evalStocks.reduce((s, x) => {
    const isShort = x.pos.side === "SHORT";
    if (!isShort) return s + x.currentPrice * x.pos.shares;
    // For short day-trade: margin reserved = entry_price * shares, mark-to-market = margin + unrealizedPnl
    return s + x.pos.entry_price * x.pos.shares + x.unrealizedPnl;
  }, 0);
  const totalEquity = sim.cash + reservedPendingCash + val6208 + val631l + valStocks;
  const simFlows = useMemo(
    () => resolveSimCapitalFlows(sim),
    [sim.capitalFlows, sim.initialCapital, sim.inceptionDate, sim.logs]
  );
  const stockUnrealizedTotal = evalStocks.reduce((s, x) => s + x.unrealizedPnl, 0);
  const etfUnrealizedTotal =
    (sim.shares006208 > 0 && sim.avg006208 > 0
      ? estimateNetPnl(sim.avg006208, px6208, sim.shares006208, false, "LONG", "006208")
      : 0) +
    (sim.shares00631L > 0 && sim.avg00631L > 0
      ? estimateNetPnl(sim.avg00631L, px631l, sim.shares00631L, false, "LONG", "00631L")
      : 0);
  const simDivCashTotal = (sim.dividendCredits ?? []).reduce((s, d) => s + d.totalCash, 0);
  // Trade-based accounting: Real Profit = Realized PnL + Unrealized PnL + Dividends.
  // True Contributed Capital = Total Equity - Real Profit -> added capital across phone/PC NEVER counts as profit!
  const userPerf = computeTradeBasedProfitAndCapital({
    totalEquity,
    closedTrades: sim.closedTrades,
    stockUnrealizedPnl: stockUnrealizedTotal,
    etfUnrealizedPnl: etfUnrealizedTotal,
    dividendCash: simDivCashTotal,
    fallbackContributed: netContributed(simFlows, sim.initialCapital),
  });
  const userContributed = userPerf.trueContributed;
  const userTopUps = totalTopUpsOnly(simFlows);
  const userActualProfit = userPerf.actualProfit;
  const totalRet = userPerf.actualReturnPct;

  // Automatically record today's personal equity point for the Equity Curve chart
  useEffect(() => {
    const dt = marketSession.todayTw || tradeDate;
    if (!dt || totalEquity <= 0) return;
    const mv = val6208 + val631l + valStocks;
    const updated = recordDailyEquityPoint(sim, dt, totalEquity, mv, etfPlan.taiex_close);
    if (updated !== sim) {
      onChangeSim(updated);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tradeDate, Math.round(totalEquity)]);
  const swingTargetBudget = Math.max(20000, totalEquity * wSwing);
  const simStats = useMemo(
    () => computeLocalTradeStats(sim.closedTrades),
    [sim.closedTrades]
  );

  const aiEtfHoldings = forwardLive.etf_holdings ?? [];
  const aiLedgerLogs = forwardLive.ledger_logs ?? [];
  const aiEtfMktVal =
    forwardLive.etf_market_value ??
    aiEtfHoldings.reduce((s, h) => s + h.market_value, 0);
  const aiStockMktVal =
    forwardLive.stock_market_value ??
    Math.max(0, forwardLive.market_value - aiEtfMktVal);
  // True cloud AI performance (NEVER diluted or inflated by local unused aiCapitalTopUp!)
  const aiCloudBudget = forwardLive.allocated_budget;
  const aiCloudEquity = forwardLive.equity;
  const aiActualProfit = Math.round(aiCloudEquity - aiCloudBudget);
  const aiRet =
    aiCloudBudget > 0 ? (aiCloudEquity - aiCloudBudget) / aiCloudBudget : forwardLive.total_return ?? 0;
  // Benchmark TAIEX return since AI inception_date (from backend or TAIEX chart bars)
  const aiBenchInfo = useMemo(() => {
    if (
      forwardLive.benchmark &&
      typeof forwardLive.benchmark.taiex_return === "number"
    ) {
      return {
        taiexRet: forwardLive.benchmark.taiex_return,
        alpha:
          typeof forwardLive.benchmark.alpha_vs_taiex === "number"
            ? forwardLive.benchmark.alpha_vs_taiex
            : aiRet - forwardLive.benchmark.taiex_return,
      };
    }
    const taiexBars = charts["TAIEX"] ?? [];
    const startBar =
      taiexBars.find((b) => b.time >= forwardLive.inception_date) ?? taiexBars[0];
    const endBar = taiexBars[taiexBars.length - 1];
    if (startBar && endBar && startBar.close > 0) {
      const taiexRet = endBar.close / startBar.close - 1;
      return { taiexRet, alpha: aiRet - taiexRet };
    }
    return null;
  }, [forwardLive.benchmark, forwardLive.inception_date, charts, aiRet]);
  const aiAdjustedBudget = aiCloudBudget;
  const aiAdjustedCash = forwardLive.cash;
  const aiAdjustedEquity = aiCloudEquity;
  const diffRet = totalRet - aiRet;

  // Auto-fetch bars when user types a valid 4+ char stock code so buy/sell & stop-loss advice appears immediately!
  const cleanSimCode = simCode.trim().toUpperCase();
  useEffect(() => {
    if (cleanSimCode.length < 4) return;
    if (liveCharts?.[cleanSimCode] || charts[cleanSimCode] || adHocBars[cleanSimCode]) return;
    let cancelled = false;
    setLoadingAdviceCode(cleanSimCode);
    fetchLatestBarsForCode(cleanSimCode, finmindToken)
      .then((bars) => {
        if (!cancelled && bars.length > 0) {
          setAdHocBars((prev) => ({ ...prev, [cleanSimCode]: bars }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingAdviceCode(null);
      });
    return () => {
      cancelled = true;
    };
  }, [cleanSimCode, finmindToken]);

  // Compute live automatic buy/sell & stop-loss suggestion for `cleanSimCode`
  const liveOrderAdvice = useMemo(() => {
    if (cleanSimCode.length < 4) return null;
    const dBars =
      liveCharts?.[cleanSimCode] ?? charts[cleanSimCode] ?? adHocBars[cleanSimCode];
    const iBars = intradayCharts[cleanSimCode];
    const cand = candidates.find((c) => c.code === cleanSimCode);
    const sg = surgeRadar.find((s) => s.code === cleanSimCode);
    const wl = watchlist.find((w) => w.code === cleanSimCode);
    return computeOrderSuggestion({
      code: cleanSimCode,
      name: lookupStockSync(cleanSimCode, stockDirectory)?.name ?? wl?.name,
      tradeMode: simTradeMode,
      side: simTradeMode === "DAY_TRADE" ? simSide : "LONG",
      budget: swingTargetBudget * forwardLive.defense.risk_scale,
      availableCash: sim.cash,
      bars: dBars ?? wl?.lastReport?.bars,
      intradayBars: iBars,
      candidate: cand,
      surge: sg,
      fallbackPrice: wl?.lastReport?.close,
      marketBear: marketContext.bear,
    });
  }, [
    cleanSimCode,
    simTradeMode,
    simSide,
    liveCharts,
    charts,
    adHocBars,
    intradayCharts,
    candidates,
    surgeRadar,
    watchlist,
    swingTargetBudget,
    forwardLive.defense.risk_scale,
    sim.cash,
  ]);

  // Recalculate stop-loss & take-profit proportionally whenever user types a custom entry price
  const recalcLevelsForCustomEntry = (
    newEntry: number,
    mode: TradeMode,
    side: TradeSide,
    codeStr: string,
    nameStr?: string,
    baseEntry?: number,
    baseStop?: number,
    baseTp?: number,
    atr14?: number
  ): { stop: number; tp: number } => {
    const isEtf = isEtfCode(codeStr);
    const isInv = isInverseEtf(codeStr, nameStr);
    const isDt = mode === "DAY_TRADE";
    const defaultRiskDist =
      baseEntry && baseStop && Math.abs(baseEntry - baseStop) > 0
        ? Math.abs(baseEntry - baseStop)
        : atr14 && atr14 > 0
        ? (isDt ? 0.8 : isInv ? 1.8 : 2.0) * atr14
        : newEntry * (isDt ? 0.02 : isInv ? 0.04 : 0.06);
    const stop =
      side === "SHORT"
        ? ceilTwTick(newEntry + defaultRiskDist, isEtf)
        : floorTwTick(Math.max(0.01, newEntry - defaultRiskDist), isEtf);
    const tpMult =
      baseEntry && baseTp && baseEntry > 0
        ? baseTp / baseEntry
        : isDt
        ? side === "SHORT"
          ? 0.965
          : 1.035
        : isInv
        ? 1.08
        : 1.2;
    const tp = floorTwTick(Math.max(0.01, newEntry * tpMult), isEtf);
    return { stop, tp };
  };

  // Automatically pre-fill entry/stop/tp whenever advice changes for a typed code!
  useEffect(() => {
    if (!liveOrderAdvice) return;
    setSimEntry(String(liveOrderAdvice.suggestedEntry));
    setSimStop(String(liveOrderAdvice.suggestedStop));
    setSimTp(String(liveOrderAdvice.suggestedTakeProfit));
  }, [
    liveOrderAdvice?.code,
    liveOrderAdvice?.tradeMode,
    liveOrderAdvice?.side,
    liveOrderAdvice?.suggestedEntry,
    liveOrderAdvice?.suggestedStop,
  ]);

  // Unified order execution: executes intraday OR queues next-business-day pending order after hours!
  const submitSimulatedStockOrder = (params: {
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
  }) => {
    const {
      code,
      name,
      industry,
      tradeMode,
      entryPrice,
      stopPrice,
      takeProfitPrice,
      customShares,
      note,
    } = params;
    const isDayTrade = tradeMode === "DAY_TRADE";
    const side: TradeSide = isDayTrade ? params.side : "LONG";

    if (side === "LONG" && stopPrice >= entryPrice) {
      notify("做多單的停損價必須低於買進價！");
      return false;
    }
    if (side === "SHORT" && stopPrice <= entryPrice) {
      notify("當沖放空單的回補停損價必須高於放空價！");
      return false;
    }

    if (isDayTrade && customShares !== undefined && customShares > 0) {
      const flooredCustom = Math.floor(customShares);
      if (flooredCustom < DAY_TRADE_LOT_SIZE || flooredCustom % DAY_TRADE_LOT_SIZE !== 0) {
        notify("⚠️ 依台灣證交所規定，現股當沖必須以「整張（1,000 股的倍數）」為單位，零股不得當沖！");
        return false;
      }
    }

    const defaultQty = suggestShares(
      swingTargetBudget * forwardLive.defense.risk_scale,
      entryPrice,
      stopPrice,
      isDayTrade
    );
    let qty =
      customShares !== undefined && customShares > 0
        ? Math.floor(customShares)
        : defaultQty;
    if (isDayTrade) {
      qty = Math.floor(qty / DAY_TRADE_LOT_SIZE) * DAY_TRADE_LOT_SIZE;
      while (qty >= DAY_TRADE_LOT_SIZE && qty * entryPrice + brokerFee(qty * entryPrice) > sim.cash) {
        qty -= DAY_TRADE_LOT_SIZE;
      }
      if (qty < DAY_TRADE_LOT_SIZE) {
        const oneLotCost = estimateOrderCost(entryPrice, DAY_TRADE_LOT_SIZE);
        notify(
          `⚠️ 依台股規定零股不得當沖！此標的 1 張 (1,000 股) 需 NT$${oneLotCost.toLocaleString()}，目前模擬倉現金 NT$${Math.round(sim.cash).toLocaleString()} 不足，請新增本金或改選「波段」。`
        );
        return false;
      }
    } else {
      while (qty > 0 && qty * entryPrice + brokerFee(qty * entryPrice) > sim.cash) {
        qty--;
      }
      if (qty <= 0) {
        notify("手動模擬可用現金不足以建立此委託單");
        return false;
      }
    }

    const cost = Math.round(qty * entryPrice + brokerFee(qty * entryPrice));
    const shouldQueuePending = !marketSession.isIntraday && !forceImmediateFill;
    const isEtf = isEtfCode(code);
    const modeTag = isDayTrade
      ? `⚡當沖${side === "SHORT" ? "放空" : "做多"}(整張·稅${isEtf ? "0.10" : "0.15"}%)`
      : "📈波段多單";

    if (shouldQueuePending) {
      const targetDt = marketSession.nextTradingDate;
      const pendingOd: SimPendingOrder = {
        id: `od-${Date.now()}-${code}`,
        createdAt: `${marketSession.todayTw} ${marketSession.timeTw}`,
        targetTradeDate: targetDt,
        code,
        name,
        industry,
        tradeMode,
        side,
        limitPrice: Number(entryPrice.toFixed(2)),
        stopPrice: Number(stopPrice.toFixed(2)),
        takeProfitPrice: takeProfitPrice ? Number(takeProfitPrice.toFixed(2)) : undefined,
        shares: qty,
        reservedCash: cost,
        status: "PENDING",
        note: `${note}（盤後預約 ${targetDt} 委託）`,
      };
      onChangeSim({
        ...sim,
        cash: Math.round(sim.cash - cost),
        pendingOrders: [pendingOd, ...pendingOrders],
        logs: [
          `${marketSession.todayTw} [盤後預約→${targetDt}] 掛單 ${code} ${name} [${modeTag}] ${qty}股 限價 ${entryPrice} (停損 ${stopPrice})`,
          ...sim.logs,
        ].slice(0, 40),
      });
      notify(`已預約下一營業日 (${targetDt}) 委託單：${code} ${name} ${qty} 股 @ ${entryPrice}`);
      return true;
    }

    const fillDate = marketSession.todayTw || tradeDate;
    const fillTime = getTaiwanTimeString(new Date(), true);
    const newPos: LocalPaperPosition = {
      id: `${Date.now()}-${code}`,
      code,
      name,
      industry,
      entry_date: fillDate,
      entry_time: fillTime,
      entry_price: Number(entryPrice.toFixed(2)),
      shares: qty,
      initial_shares: qty,
      initial_stop: Number(stopPrice.toFixed(2)),
      current_stop: Number(stopPrice.toFixed(2)),
      take_profit: takeProfitPrice ? Number(takeProfitPrice.toFixed(2)) : undefined,
      highest_price: entryPrice,
      lowest_price: entryPrice,
      partial_exit_done: false,
      breakeven_done: false,
      session: "INTRADAY",
      trade_mode: tradeMode,
      side,
      note,
    };
    onChangeSim({
      ...sim,
      cash: Math.round(sim.cash - cost),
      stockPositions: mergeIntoSimPositions(sim.stockPositions, newPos),
      logs: [
        `${fillDate} ${fillTime} [${modeTag}] 模擬成交 ${code} ${name} ${qty}股 @ ${entryPrice} (停損 ${stopPrice})`,
        ...sim.logs,
      ].slice(0, 60),
    });
    notify(`模擬成交 (${fillTime})：${code} ${name} [${modeTag}] ${qty} 股 @ ${entryPrice}`);
    return true;
  };

  const handleCancelPendingOrder = (orderId: string) => {
    const target = pendingOrders.find((o) => o.id === orderId && o.status === "PENDING");
    if (!target) return;
    onChangeSim({
      ...sim,
      cash: Math.round(sim.cash + target.reservedCash),
      pendingOrders: pendingOrders.map((o) =>
        o.id === orderId ? { ...o, status: "CANCELLED" as const } : o
      ),
      logs: [
        `${marketSession.todayTw} [取消預約單] ${target.code} ${target.name} ${target.shares}股（退回預留 NT$${target.reservedCash.toLocaleString()}）`,
        ...sim.logs,
      ].slice(0, 40),
    });
    notify(`已取消 ${target.code} 預約委託單並退還預留現金`);
  };

  const handleForceFillPendingOrder = (orderId: string) => {
    const od = pendingOrders.find((o) => o.id === orderId && o.status === "PENDING");
    if (!od) return;
    const newPos: LocalPaperPosition = {
      id: `pos-${od.id}`,
      code: od.code,
      name: od.name,
      industry: od.industry,
      entry_date: od.targetTradeDate,
      entry_price: od.limitPrice,
      shares: od.shares,
      initial_shares: od.shares,
      initial_stop: od.stopPrice,
      current_stop: od.stopPrice,
      take_profit: od.takeProfitPrice,
      highest_price: od.limitPrice,
      lowest_price: od.limitPrice,
      partial_exit_done: false,
      breakeven_done: false,
      session: "PRE_OPEN",
      trade_mode: od.tradeMode,
      side: od.side,
      note: od.note,
    };
    onChangeSim({
      ...sim,
      stockPositions: mergeIntoSimPositions(sim.stockPositions, newPos),
      pendingOrders: pendingOrders.map((o) =>
        o.id === orderId
          ? { ...o, status: "FILLED" as const, execPrice: od.limitPrice, execTime: "手動觸發成交" }
          : o
      ),
      logs: [
        `${od.targetTradeDate} [預約單轉成交] ${od.code} ${od.name} ${od.shares}股 @ ${od.limitPrice}`,
        ...sim.logs,
      ].slice(0, 40),
    });
    notify(`已將 ${od.code} 預約委託單以限價 ${od.limitPrice} 轉為持倉`);
  };

  // Manual Sim: Rebalance simulated 006208 + 00631L according to current AI or Custom ratio
  const handleRebalanceETF = () => {
    let cash = sim.cash;
    let s6208 = sim.shares006208;
    let avg6208 = sim.avg006208;
    let s631l = sim.shares00631L;
    let avg631l = sim.avg00631L;
    const logs = [...sim.logs];

    const targetSh6208 = px6208 > 0 ? Math.floor((totalEquity * w6208) / px6208) : 0;
    const targetSh631l = px631l > 0 ? Math.floor((totalEquity * w631l) / px631l) : 0;

    const diff631 = targetSh631l - s631l;
    if (diff631 < 0) {
      const sellN = Math.abs(diff631);
      const amt = sellN * px631l;
      const fee = brokerFee(amt);
      const tax = Math.floor(amt * 0.001);
      cash += amt - fee - tax;
      s631l -= sellN;
      if (s631l === 0) avg631l = 0;
      logs.unshift(`${tradeDate} 手動模擬減碼 00631L ${sellN}股 @ ${px631l}`);
    }

    const diff6208 = targetSh6208 - s6208;
    if (diff6208 < 0) {
      const sellN = Math.abs(diff6208);
      const amt = sellN * px6208;
      const fee = brokerFee(amt);
      const tax = Math.floor(amt * 0.001);
      cash += amt - fee - tax;
      s6208 -= sellN;
      if (s6208 === 0) avg6208 = 0;
      logs.unshift(`${tradeDate} 手動模擬減碼 006208 ${sellN}股 @ ${px6208}`);
    }

    if (diff6208 > 0 && px6208 > 0) {
      let buyN = diff6208;
      while (buyN > 0 && buyN * px6208 + brokerFee(buyN * px6208) > cash) buyN--;
      if (buyN > 0) {
        const cost = buyN * px6208 + brokerFee(buyN * px6208);
        avg6208 = (avg6208 * s6208 + px6208 * buyN) / (s6208 + buyN);
        s6208 += buyN;
        cash -= cost;
        logs.unshift(`${tradeDate} 手動模擬買入 006208 ${buyN}股 @ ${px6208}`);
      }
    }

    if (diff631 > 0 && px631l > 0) {
      let buyN = diff631;
      while (buyN > 0 && buyN * px631l + brokerFee(buyN * px631l) > cash) buyN--;
      if (buyN > 0) {
        const cost = buyN * px631l + brokerFee(buyN * px631l);
        avg631l = (avg631l * s631l + px631l * buyN) / (s631l + buyN);
        s631l += buyN;
        cash -= cost;
        logs.unshift(`${tradeDate} 手動模擬買入 00631L ${buyN}股 @ ${px631l}`);
      }
    }

    onChangeSim({
      ...sim,
      cash: Math.round(cash),
      shares006208: s6208,
      avg006208: Number(avg6208.toFixed(2)),
      shares00631L: s631l,
      avg00631L: Number(avg631l.toFixed(2)),
      logs: logs.slice(0, 40),
    });
    notify(
      `手動模擬倉已依${allocationMode === "CUSTOM" ? "自訂" : "AI建議"}比例 (${Math.round(
        w6208 * 100
      )}% / ${Math.round(w631l * 100)}% / ${Math.round(wSwing * 100)}%) 配倉 ETF！`
    );
  };

  const handleManualEtfTrade = (e: React.FormEvent) => {
    e.preventDefault();
    const sh = Math.floor(Number(etfManualShares));
    if (!sh || sh <= 0) {
      notify("請輸入大於 0 的 ETF 股數");
      return;
    }
    const is6208 = etfManualCode === "006208";
    const px = is6208 ? px6208 : px631l;
    if (px <= 0) return;

    let cash = sim.cash;
    let s6208 = sim.shares006208;
    let avg6208 = sim.avg006208;
    let s631l = sim.shares00631L;
    let avg631l = sim.avg00631L;

    if (etfManualSide === "BUY") {
      const fee = brokerFee(sh * px);
      const cost = sh * px + fee;
      if (cost > cash) {
        notify("手動模擬倉現金不足以買進該 ETF 股數");
        return;
      }
      cash -= cost;
      if (is6208) {
        avg6208 = (avg6208 * s6208 + px * sh) / (s6208 + sh);
        s6208 += sh;
      } else {
        avg631l = (avg631l * s631l + px * sh) / (s631l + sh);
        s631l += sh;
      }
    } else {
      const curHeld = is6208 ? s6208 : s631l;
      if (sh > curHeld) {
        notify(`目前手動模擬僅持有 ${curHeld} 股 ${etfManualCode}`);
        return;
      }
      const amt = sh * px;
      const fee = brokerFee(amt);
      const tax = Math.floor(amt * 0.001);
      cash += amt - fee - tax;
      if (is6208) {
        s6208 -= sh;
        if (s6208 === 0) avg6208 = 0;
      } else {
        s631l -= sh;
        if (s631l === 0) avg631l = 0;
      }
    }

    onChangeSim({
      ...sim,
      cash: Math.round(cash),
      shares006208: s6208,
      avg006208: Number(avg6208.toFixed(2)),
      shares00631L: s631l,
      avg00631L: Number(avg631l.toFixed(2)),
      logs: [
        `${tradeDate} 手動模擬${etfManualSide === "BUY" ? "買入" : "賣出"} ${etfManualCode} ${sh}股 @ ${px}`,
        ...sim.logs,
      ].slice(0, 40),
    });
    setEtfManualShares("");
    notify(`手動模擬${etfManualSide === "BUY" ? "買入" : "賣出"} ${etfManualCode} ${sh} 股成功`);
  };

  const handleResetCapital = () => {
    const cap = Math.max(10000, Number(capInput) || 100000);
    onChangeSim({
      ...defaultSim,
      inceptionDate: tradeDate,
      initialCapital: cap,
      cash: cap,
      capitalFlows: [
        {
          id: `init-${Date.now()}`,
          date: marketSession.todayTw || tradeDate,
          amount: cap,
          kind: "INITIAL",
          note: "重設初始本金",
        },
      ],
      logs: [`${tradeDate} 重設手動模擬本金 NT$${cap.toLocaleString()}（勝率歸零重新起算）`],
    });
    notify(`已重設手動模擬本金為 NT$${cap.toLocaleString()}`);
  };

  const handleAddUserCapital = () => {
    const addAmt = Math.round(Number(addCapInput) || 0);
    if (addAmt <= 0) {
      notify("請輸入大於 0 的追加本金金額");
      return;
    }
    const dt = marketSession.todayTw || tradeDate;
    const nextFlows = [
      ...simFlows,
      {
        id: `topup-${Date.now()}`,
        date: dt,
        amount: addAmt,
        kind: "TOPUP" as const,
        note: "手動追加本金",
      },
    ];
    const nextTotalContrib = netContributed(nextFlows, sim.initialCapital + addAmt);
    onChangeSim({
      ...sim,
      initialCapital: nextTotalContrib,
      cash: Math.round(sim.cash + addAmt),
      capitalFlows: nextFlows,
      logs: [
        `${dt} [手動新增本金] 入金 +NT$${addAmt.toLocaleString()}（總投入本金 NT$${nextTotalContrib.toLocaleString()}，不計入獲利）`,
        ...sim.logs,
      ].slice(0, 60),
    });
    notify(`已為我的手動模擬倉追加本金 +NT$${addAmt.toLocaleString()}（已計入本金基數，不計入獲利）！`);
  };

  const handleCalibrateContributedCapital = () => {
    const raw = window.prompt(
      `校正「累計投入本金」（僅更新本金基數，不動現金與持倉，讓實際獲益＝總資產−投入本金準確呈現）：\n目前總資產 NT$${Math.round(
        totalEquity
      ).toLocaleString()} · 目前紀錄投入本金 NT$${userContributed.toLocaleString()}`,
      String(userContributed)
    );
    if (raw === null) return;
    const nextBase = Math.round(Number(raw.replace(/,/g, "")) || 0);
    if (nextBase <= 0) {
      notify("請輸入大於 0 的累計投入本金");
      return;
    }
    const dt = sim.inceptionDate || tradeDate;
    onChangeSim({
      ...sim,
      initialCapital: nextBase,
      capitalFlows: [
        {
          id: `calibrated-${Date.now()}`,
          date: dt,
          amount: nextBase,
          kind: "INITIAL",
          note: "手動校正累計投入本金",
        },
      ],
      logs: [
        `${marketSession.todayTw || tradeDate} [校正累計投入本金] NT$${nextBase.toLocaleString()}`,
        ...sim.logs,
      ].slice(0, 60),
    });
    notify(`已校正累計投入本金為 NT$${nextBase.toLocaleString()}！`);
  };

  const handleDeletePosition = (pos: LocalPaperPosition) => {
    const refund = estimateOrderCost(pos.entry_price, pos.shares);
    if (
      !window.confirm(
        `確定要刪除誤觸持倉「${pos.code} ${pos.name} ${pos.shares}股 @ ${pos.entry_price}」？\n刪除後將原額退還 NT$${refund.toLocaleString()} 至可用現金，且不計入勝率與已平倉損益。`
      )
    ) {
      return;
    }
    onChangeSim({
      ...sim,
      cash: Math.round(sim.cash + refund),
      stockPositions: sim.stockPositions.filter((x) => x.id !== pos.id),
      logs: [
        `${marketSession.todayTw || tradeDate} [刪除誤觸持倉] ${pos.code} ${pos.name} ${pos.shares}股（退還 NT$${refund.toLocaleString()}，不計勝率）`,
        ...sim.logs,
      ].slice(0, 40),
    });
    notify(`已刪除 ${pos.code} 持倉並退還 NT$${refund.toLocaleString()} 現金`);
  };

  const handleSimBuyCandidate = (c: Candidate) => {
    const mode = candMode[c.code] ?? "SWING";
    const rawQty = (candCustomQty[c.code] ?? "").trim();
    const rawPx = (candCustomPrice[c.code] ?? "").trim();
    const customShares = rawQty !== "" && Number(rawQty) > 0 ? Math.floor(Number(rawQty)) : undefined;
    const customPx = rawPx !== "" && Number(rawPx) > 0 ? Number(rawPx) : undefined;
    const advice = computeOrderSuggestion({
      code: c.code,
      name: c.name,
      tradeMode: mode,
      side: "LONG",
      budget: swingTargetBudget * forwardLive.defense.risk_scale,
      availableCash: sim.cash,
      bars: liveCharts?.[c.code] ?? charts[c.code],
      intradayBars: intradayCharts[c.code],
      candidate: c,
      marketBear: marketContext.bear,
    });
    const px = customPx ?? advice?.suggestedEntry ?? c.limit_buy_price;
    const { stop: recalcStop, tp: recalcTp } = customPx
      ? recalcLevelsForCustomEntry(
          px,
          mode,
          "LONG",
          c.code,
          c.name,
          advice?.suggestedEntry ?? c.limit_buy_price,
          advice?.suggestedStop ?? c.stop_trigger_price,
          advice?.suggestedTakeProfit ?? c.tp20_price,
          advice?.atr14 ?? c.atr14
        )
      : {
          stop: advice?.suggestedStop ?? c.stop_trigger_price,
          tp: advice?.suggestedTakeProfit ?? c.tp20_price,
        };
    const ok = submitSimulatedStockOrder({
      code: c.code,
      name: c.name,
      industry: c.industry,
      tradeMode: mode,
      side: "LONG",
      entryPrice: px,
      stopPrice: recalcStop,
      takeProfitPrice: recalcTp,
      customShares,
      note: mode === "DAY_TRADE" ? "AI推薦轉當沖模擬" : "AI推薦轉波段模擬",
    });
    if (ok) {
      setCandCustomQty((prev) => ({ ...prev, [c.code]: "" }));
      setCandCustomPrice((prev) => ({ ...prev, [c.code]: "" }));
    }
  };

  const handleSimManualOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    const c = simCode.trim().toUpperCase();
    const entry = Number(simEntry);
    const stop = Number(simStop);
    const tp = simTp ? Number(simTp) : undefined;
    if (!c || entry <= 0 || stop <= 0) {
      notify("請輸入股票代號、買賣價與停損價");
      return;
    }
    const meta = await lookupStockAsync(c, stockDirectory, finmindToken);
    const customShares =
      simQty.trim() !== "" && Number(simQty) > 0 ? Math.floor(Number(simQty)) : undefined;
    const ok = submitSimulatedStockOrder({
      code: c,
      name: meta.name,
      industry: meta.industry,
      tradeMode: simTradeMode,
      side: simTradeMode === "DAY_TRADE" ? simSide : "LONG",
      entryPrice: entry,
      stopPrice: stop,
      takeProfitPrice: tp,
      customShares,
      note:
        simTradeMode === "DAY_TRADE"
          ? `手動當沖${simSide === "SHORT" ? "放空" : "做多"}模擬`
          : "手動波段模擬下單",
    });
    if (ok) {
      setSimCode("");
      setSimQty("");
    }
  };

  const handleSimCloseStock = (
    pos: LocalPaperPosition,
    boardPx: number,
    opts?: { limitPrice?: number; strategyTag?: string; mistakeTag?: string }
  ) => {
    const locked = getLockedSharesForPosition(pendingOrders, pos.id);
    const availShares = pos.shares - locked;
    if (availShares <= 0) {
      notify(`⚠️ ${pos.code} 全部 ${pos.shares} 股皆已掛在預約賣單中，請先取消原委託單或等待開盤撮合`);
      return;
    }

    const isShort = pos.side === "SHORT";
    const isDayTrade = pos.trade_mode === "DAY_TRADE";
    const exitAction: "BUY" | "SELL" = isShort ? "BUY" : "SELL";
    const resolved = resolveExecutionQuote({
      code: pos.code,
      shares: availShares,
      action: exitAction,
      boardPrice: boardPx,
      snapshotOddQuote: oddLotPrices?.[pos.code.trim().toUpperCase()],
      feeConfig: sim.feeConfig ?? DEFAULT_FEE_CONFIG,
    });

    // Strict rule: outside intraday trading hours (09:00-13:30), NEVER settle immediately!
    // Always queue a pending exit order for the next Taiwan trading day.
    if (!marketSession.isIntraday) {
      const hasLimit = opts?.limitPrice !== undefined && opts.limitPrice > 0;
      const targetDt = marketSession.nextTradingDate;
      const exitOd = buildExitPendingOrder({
        pos,
        intent: "CLOSE",
        shares: availShares,
        priceType: hasLimit ? "LIMIT" : "MARKET",
        limitPrice: hasLimit ? opts!.limitPrice! : resolved.price,
        targetTradeDate: targetDt,
        tif: "ROD",
        note: `${isDayTrade ? "預約沖銷" : "預約平倉"}（${hasLimit ? `限價 ${opts!.limitPrice!.toFixed(2)}` : "下一營業日開盤市價"} · ${resolved.sourceLabel}）`,
      });
      onChangeSim({
        ...sim,
        pendingOrders: [exitOd, ...pendingOrders],
        logs: [
          `${marketSession.todayTw} [休市預約平倉→${targetDt}] ${pos.code} ${pos.name} ${availShares}股 (${hasLimit ? `限價 ${opts!.limitPrice!.toFixed(2)}` : "開盤市價"})`,
          ...sim.logs,
        ].slice(0, 80),
      });
      notify(
        `🌙 非盤中時段禁止立即平倉！已為 ${pos.code} 掛上 ${targetDt} 預約平倉單（${availShares} 股 · ${
          hasLimit ? `限價 ${opts!.limitPrice!.toFixed(2)}` : "開盤真實市價撮合"
        }）`
      );
      return;
    }

    // Intraday: if user specified a limit price worse/better than live market, queue intraday limit exit
    if (
      opts?.limitPrice &&
      opts.limitPrice > 0 &&
      ((!isShort && opts.limitPrice > resolved.price) || (isShort && opts.limitPrice < resolved.price))
    ) {
      const exitOd = buildExitPendingOrder({
        pos,
        intent: "CLOSE",
        shares: availShares,
        priceType: "LIMIT",
        limitPrice: opts.limitPrice,
        targetTradeDate: marketSession.todayTw,
        tif: "ROD",
        note: `盤中限價平倉單 @ ${opts.limitPrice.toFixed(2)}`,
      });
      onChangeSim({
        ...sim,
        pendingOrders: [exitOd, ...pendingOrders],
        logs: [
          `${marketSession.todayTw} [盤中掛限價平倉] ${pos.code} ${pos.name} ${availShares}股 @ ${opts.limitPrice.toFixed(2)}`,
          ...sim.logs,
        ].slice(0, 80),
      });
      notify(`已掛盤中限價平倉單：${pos.code} ${availShares} 股 @ ${opts.limitPrice.toFixed(2)}，觸價將自動成交`);
      return;
    }

    // Intraday market execution at real market / odd-lot price
    const exitPx = resolved.price;
    const isStop = isShort ? exitPx >= pos.current_stop : exitPx <= pos.current_stop;
    const tr = buildClosedTrade(
      pos,
      marketSession.todayTw || tradeDate,
      exitPx,
      availShares,
      isDayTrade ? 0 : 1,
      isStop ? "STOP_LOSS" : isDayTrade ? "DAYTRADE_OFFSET" : "SIM_EXIT",
      availShares >= pos.shares,
      pos.note
    );
    tr.is_odd_lot = resolved.isOddLot;
    if (opts?.strategyTag) tr.strategy_tag = opts.strategyTag;
    if (opts?.mistakeTag) tr.mistake_tag = opts.mistakeTag;

    const feeCfg = sim.feeConfig ?? DEFAULT_FEE_CONFIG;
    const entryFeePaid = calcBrokerFee(pos.entry_price * availShares, availShares, feeCfg);
    const returnedCash = pos.entry_price * availShares + entryFeePaid + tr.net_pnl;
    const modeTag = isDayTrade ? "盤中當沖沖銷" : resolved.isOddLot ? "盤中零股平倉" : "盤中波段平倉";
    onChangeSim({
      ...sim,
      cash: Math.round(sim.cash + returnedCash),
      stockPositions:
        availShares >= pos.shares
          ? sim.stockPositions.filter((x) => x.id !== pos.id)
          : sim.stockPositions.map((x) =>
              x.id === pos.id ? { ...x, shares: x.shares - availShares } : x
            ),
      closedTrades: [tr, ...sim.closedTrades],
      logs: [
        `${marketSession.todayTw || tradeDate} [${modeTag}] ${pos.code} ${pos.name} ${availShares}股 @ ${exitPx} (${resolved.sourceLabel} · ${fmtNtd(
          tr.net_pnl
        )}${isDayTrade ? " · 稅0.15%" : ""})`,
        ...sim.logs,
      ].slice(0, 80),
    });
    notify(`${modeTag} ${pos.code} 完成（${resolved.sourceLabel} ${exitPx}），淨損益 ${fmtNtd(tr.net_pnl)}`);
  };

  const handleArmOcoOrders = (pos: LocalPaperPosition) => {
    const tp = pos.take_profit && pos.take_profit > 0
      ? pos.take_profit
      : floorTwTick(pos.entry_price * (pos.side === "SHORT" ? 0.94 : 1.2), isEtfCode(pos.code));
    const orders = buildOcoExitOrders({
      pos,
      stopPrice: pos.current_stop,
      takeProfitPrice: tp,
      targetTradeDate: marketSession.isIntraday ? marketSession.todayTw : marketSession.nextTradingDate,
    });
    // Replace any old pending OCO orders for this position
    const kept = pendingOrders.filter(
      (o) => !(o.status === "PENDING" && o.positionId === pos.id && (o.orderIntent === "STOP_LOSS" || o.orderIntent === "TAKE_PROFIT"))
    );
    onChangeSim({
      ...sim,
      pendingOrders: [...orders, ...kept],
      logs: [
        `${marketSession.todayTw} [掛OCO條件單] ${pos.code} 停損 ${pos.current_stop} / 停利 ${tp} (${pos.shares}股 GTC)`,
        ...sim.logs,
      ].slice(0, 80),
    });
    notify(`🛡️ 已為 ${pos.code} 掛上 OCO 自動停損(${pos.current_stop})＋停利(${tp}) 條件單！`);
  };

  const handleConvertDayTradeToSwing = (posId: string) => {
    onChangeSim({
      ...sim,
      stockPositions: sim.stockPositions.map((p) =>
        p.id === posId ? { ...p, trade_mode: "SWING", note: `${p.note} (轉波段留倉)` } : p
      ),
      logs: [`${marketSession.todayTw || tradeDate} 將當沖多單轉為波段留倉`, ...sim.logs].slice(0, 40),
    });
    notify("已轉為波段留倉部位（賣出證交稅恢復為 0.30%）");
  };

  const handleSimBuyWatchlist = (w: WatchStockItem) => {
    const rep = w.lastReport;
    const bars = liveCharts?.[w.code] ?? charts[w.code] ?? rep?.bars;
    const sel = wlMode[w.id] ?? "SWING";
    const mode: TradeMode = sel === "SWING" ? "SWING" : "DAY_TRADE";
    const side: TradeSide = sel === "DAY_SHORT" ? "SHORT" : "LONG";
    const rawQty = (wlCustomQty[w.id] ?? "").trim();
    const rawPx = (wlCustomPrice[w.id] ?? "").trim();
    const customShares = rawQty !== "" && Number(rawQty) > 0 ? Math.floor(Number(rawQty)) : undefined;
    const customPx = rawPx !== "" && Number(rawPx) > 0 ? Number(rawPx) : undefined;

    const advice = computeOrderSuggestion({
      code: w.code,
      name: rep?.name || w.name,
      tradeMode: mode,
      side,
      budget: swingTargetBudget * forwardLive.defense.risk_scale,
      availableCash: sim.cash,
      bars,
      intradayBars: intradayCharts[w.code],
      fallbackPrice: rep?.close || w.avgPrice,
      marketBear: marketContext.bear,
    });
    if (!advice || advice.refPrice <= 0) {
      notify(`${w.code} 尚未有報價，請先至「今日決策」自選診斷室評估一次`);
      return;
    }
    const entryPx = customPx ?? advice.suggestedEntry;
    const { stop: stopPx, tp: tpPx } = customPx
      ? recalcLevelsForCustomEntry(
          entryPx,
          mode,
          side,
          w.code,
          rep?.name || w.name,
          advice.suggestedEntry,
          advice.suggestedStop,
          advice.suggestedTakeProfit,
          advice.atr14
        )
      : { stop: advice.suggestedStop, tp: advice.suggestedTakeProfit };
    const ok = submitSimulatedStockOrder({
      code: w.code,
      name: rep?.name || w.name,
      industry:
        rep?.industry ||
        lookupStockSync(w.code, stockDirectory)?.industry ||
        "自選觀察",
      tradeMode: mode,
      side,
      entryPrice: entryPx,
      stopPrice: stopPx,
      takeProfitPrice: tpPx,
      customShares,
      note:
        mode === "DAY_TRADE"
          ? `自選轉當沖${side === "SHORT" ? "放空" : "做多"}模擬`
          : "自選觀察轉波段模擬",
    });
    if (ok) {
      setWlCustomQty((prev) => ({ ...prev, [w.id]: "" }));
      setWlCustomPrice((prev) => ({ ...prev, [w.id]: "" }));
    }
  };

  const handleSimReduceStock = (
    pos: LocalPaperPosition,
    sellQty: number,
    boardPx: number,
    reasonLabel: string,
    limitPrice?: number
  ) => {
    const locked = getLockedSharesForPosition(pendingOrders, pos.id);
    const availShares = pos.shares - locked;
    if (availShares <= 0) {
      notify(`⚠️ ${pos.code} 可減碼股數不足（已有 ${locked} 股掛在預約賣單中）`);
      return;
    }
    const qty = Math.min(availShares, Math.max(1, Math.floor(sellQty)));
    if (qty >= availShares && locked === 0) {
      handleSimCloseStock(pos, boardPx, { limitPrice });
      return;
    }

    const isShort = pos.side === "SHORT";
    const resolved = resolveExecutionQuote({
      code: pos.code,
      shares: qty,
      action: isShort ? "BUY" : "SELL",
      boardPrice: boardPx,
      snapshotOddQuote: oddLotPrices?.[pos.code.trim().toUpperCase()],
      feeConfig: sim.feeConfig ?? DEFAULT_FEE_CONFIG,
    });

    // Strict rule: outside intraday trading hours, queue pending REDUCE order for next trading day!
    if (!marketSession.isIntraday) {
      const hasLimit = limitPrice !== undefined && limitPrice > 0;
      const targetDt = marketSession.nextTradingDate;
      const reduceOd = buildExitPendingOrder({
        pos,
        intent: "REDUCE",
        shares: qty,
        priceType: hasLimit ? "LIMIT" : "MARKET",
        limitPrice: hasLimit ? limitPrice! : resolved.price,
        targetTradeDate: targetDt,
        tif: "ROD",
        note: `${reasonLabel}（${hasLimit ? `限價 ${limitPrice!.toFixed(2)}` : "下一營業日開盤市價"} · ${resolved.sourceLabel}）`,
      });
      onChangeSim({
        ...sim,
        pendingOrders: [reduceOd, ...pendingOrders],
        logs: [
          `${marketSession.todayTw} [休市預約減碼→${targetDt}] ${pos.code} ${pos.name} ${qty}股 (${hasLimit ? `限價 ${limitPrice!.toFixed(2)}` : "開盤市價"})`,
          ...sim.logs,
        ].slice(0, 80),
      });
      notify(`🌙 非盤中時段已掛 ${targetDt} 預約減碼單：${pos.code} ${qty} 股（待真實開盤撮合）`);
      return;
    }

    const exitPx = resolved.price;
    const isDayTrade = pos.trade_mode === "DAY_TRADE";
    const tr = buildClosedTrade(
      pos,
      marketSession.todayTw || tradeDate,
      exitPx,
      qty,
      isDayTrade ? 0 : 1,
      "PARTIAL_EXIT",
      false,
      reasonLabel
    );
    tr.is_odd_lot = resolved.isOddLot;
    const feeCfg = sim.feeConfig ?? DEFAULT_FEE_CONFIG;
    const entryPortionFee = Math.round(
      (calcBrokerFee(pos.entry_price * pos.initial_shares, pos.initial_shares, feeCfg) * qty) /
        Math.max(1, pos.initial_shares)
    );
    const returnedCash = pos.entry_price * qty + entryPortionFee + tr.net_pnl;
    const sellLot = {
      id: `lot-sell-${Date.now()}-${pos.code}`,
      date: marketSession.todayTw || tradeDate,
      action: (pos.side === "SHORT" ? "COVER" : "SELL") as "SELL" | "COVER",
      price: Number(exitPx.toFixed(2)),
      shares: qty,
      fee: calcBrokerFee(exitPx * qty, qty, feeCfg),
      note: `${reasonLabel} (${resolved.sourceLabel} · ${fmtNtd(tr.net_pnl)})`,
    };
    onChangeSim({
      ...sim,
      cash: Math.round(sim.cash + returnedCash),
      stockPositions: consolidateSimPositions(sim.stockPositions).map((x) =>
        x.id === pos.id
          ? {
              ...x,
              shares: x.shares - qty,
              partial_exit_done: true,
              lots: [...(x.lots ?? []), sellLot],
            }
          : x
      ),
      closedTrades: [tr, ...sim.closedTrades],
      logs: [
        `${marketSession.todayTw || tradeDate} ${reasonLabel} ${pos.code} ${pos.name} 減碼 ${qty}股 @ ${exitPx} (${resolved.sourceLabel} · ${fmtNtd(
          tr.net_pnl
        )})`,
        ...sim.logs,
      ].slice(0, 80),
    });
    notify(`已盤中減碼 ${pos.code} ${qty} 股 @ ${exitPx}（${resolved.sourceLabel}），淨損益 ${fmtNtd(tr.net_pnl)}`);
  };

  const handleSimAddStock = (pos: LocalPaperPosition, addQty: number, buyPx: number) => {
    let qty = Math.floor(addQty);
    if (qty <= 0 || buyPx <= 0) return;
    while (qty > 0 && qty * buyPx + brokerFee(qty * buyPx) > sim.cash) qty--;
    if (qty <= 0) {
      notify("手動模擬可用現金不足以加碼");
      return;
    }
    const cost = qty * buyPx + brokerFee(qty * buyPx);
    const newShares = pos.shares + qty;
    const newAvg = Number(((pos.entry_price * pos.shares + buyPx * qty) / newShares).toFixed(2));
    const addLot = {
      id: `lot-add-${Date.now()}-${pos.code}`,
      date: marketSession.todayTw || tradeDate,
      action: "BUY" as const,
      price: Number(buyPx.toFixed(2)),
      shares: qty,
      fee: brokerFee(qty * buyPx),
      note: "加碼買進",
    };
    onChangeSim({
      ...sim,
      cash: Math.round(sim.cash - cost),
      stockPositions: consolidateSimPositions(sim.stockPositions).map((x) =>
        x.id === pos.id
          ? {
              ...x,
              shares: newShares,
              initial_shares: x.initial_shares + qty,
              entry_price: newAvg,
              highest_price: Math.max(x.highest_price, buyPx),
              lots: [...(x.lots ?? []), addLot],
            }
          : x
      ),
      logs: [
        `${marketSession.todayTw || tradeDate} 手動模擬加碼 ${pos.code} ${pos.name} +${qty}股 @ ${buyPx}（均價 ${newAvg}）`,
        ...sim.logs,
      ].slice(0, 60),
    });
    notify(`已加碼 ${pos.code} +${qty} 股（新均價 ${newAvg}）`);
  };

  const handleSimSetCustomStop = (pos: LocalPaperPosition) => {
    const raw = window.prompt(
      `修改 ${pos.code} ${pos.name} 停損價（買進均價 ${pos.entry_price}，目前停損 ${pos.current_stop}）：`,
      String(pos.current_stop)
    );
    const val = Number(raw);
    if (!raw || Number.isNaN(val) || val <= 0) return;
    onChangeSim({
      ...sim,
      stockPositions: sim.stockPositions.map((x) =>
        x.id === pos.id
          ? { ...x, current_stop: Number(val.toFixed(2)), initial_stop: Number(val.toFixed(2)) }
          : x
      ),
      logs: [
        `${marketSession.todayTw || tradeDate} 手動調整 ${pos.code} 停損價 → ${val.toFixed(2)}`,
        ...sim.logs,
      ].slice(0, 40),
    });
    notify(`已將 ${pos.code} 停損價更新為 ${val.toFixed(2)}`);
  };

  const handleSimRaiseStop = (posId: string, newStop: number) => {
    onChangeSim({
      ...sim,
      stockPositions: sim.stockPositions.map((x) => {
        if (x.id !== posId) return x;
        const ok = x.side === "SHORT" ? newStop < x.current_stop : newStop > x.current_stop;
        return ok ? { ...x, current_stop: newStop, breakeven_done: true } : x;
      }),
      logs: [`${marketSession.todayTw || tradeDate} 移動模擬停損至 ${newStop.toFixed(2)}`, ...sim.logs].slice(0, 40),
    });
    notify(`已移動防守停損至 ${newStop.toFixed(2)}`);
  };

  const codeHint = lookupStockSync(simCode, stockDirectory);

  return (
    <div className="space-y-4">
      {/* Top Side-by-Side PK Banner + Dual-Track Switcher */}
      <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
            <Trophy className="h-4 w-4 text-amber-400" />
            雙軌模擬操盤艙（支援波段留倉 ＆ 現股當沖 0.15% 減半稅率 · 盤後自動掛下一營業日單）
          </div>
          <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[11px] text-slate-300">
            我的手動 vs AI 差距:{" "}
            <strong className={twColor(diffRet)}>
              {diffRet >= 0 ? "+" : ""}
              {(diffRet * 100).toFixed(2)}%
            </strong>
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2.5 text-left">
          <button
            type="button"
            onClick={() => setSimTrack("USER_MANUAL")}
            className={`rounded-2xl border p-3 transition text-left ${
              simTrack === "USER_MANUAL"
                ? "border-amber-500 bg-amber-500/10 shadow-sm"
                : "border-slate-800 bg-panelSoft hover:border-slate-700"
            }`}
          >
            <div className="flex items-center justify-between text-xs font-bold text-slate-100">
              <span className="flex items-center gap-1">
                <Hand className="h-3.5 w-3.5 text-amber-400" />
                我的手動模擬倉（波段＋當沖）
              </span>
              {simTrack === "USER_MANUAL" && (
                <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] text-slate-950 font-bold">
                  操作中
                </span>
              )}
            </div>
            <div className={`mt-1.5 text-base font-extrabold ${twColor(userActualProfit)}`}>
              實際獲益 {fmtNtd(userActualProfit)}{" "}
              <span className="text-xs">
                ({totalRet >= 0 ? "+" : ""}
                {(totalRet * 100).toFixed(2)}%)
              </span>
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-400">
              總資產 NT${Math.round(totalEquity).toLocaleString()} · 投入本金 NT$
              {userContributed.toLocaleString()}
              {userTopUps > 0 ? ` (含追加 $${userTopUps.toLocaleString()})` : ""} · 持倉{" "}
              {sim.stockPositions.length} 檔 · 預約 {activePending.length} 筆
            </div>
          </button>

          <button
            type="button"
            onClick={() => setSimTrack("AI_BOT")}
            className={`rounded-2xl border p-3 transition text-left ${
              simTrack === "AI_BOT"
                ? "border-red-500 bg-red-500/10 shadow-sm"
                : "border-slate-800 bg-panelSoft hover:border-slate-700"
            }`}
          >
            <div className="flex items-center justify-between text-xs font-bold text-slate-100">
              <span className="flex items-center gap-1">
                <Bot className="h-3.5 w-3.5 text-red-400" />
                AI 全自動模擬倉
              </span>
              {simTrack === "AI_BOT" && (
                <span className="rounded bg-red-500 px-1.5 py-0.5 text-[10px] text-white">
                  檢視中
                </span>
              )}
            </div>
            <div className={`mt-1.5 text-base font-extrabold ${twColor(aiActualProfit)}`}>
              實際獲益 {fmtNtd(aiActualProfit)}{" "}
              <span className="text-xs">
                ({aiRet >= 0 ? "+" : ""}
                {(aiRet * 100).toFixed(2)}%)
              </span>
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-400">
              雲端總資產 NT${Math.round(aiCloudEquity).toLocaleString()} / 本金 NT$
              {Math.round(aiCloudBudget).toLocaleString()}
              {aiBenchInfo && (
                <span className={`ml-1 font-semibold ${twColor(aiBenchInfo.alpha)}`}>
                  · vs大盤 α {aiBenchInfo.alpha >= 0 ? "+" : ""}
                  {(aiBenchInfo.alpha * 100).toFixed(1)}%
                </span>
              )}
              {aiCapitalTopUp > 0 && (
                <span className="ml-1 text-slate-500">
                  （另有本機未投入加碼 ${aiCapitalTopUp.toLocaleString()}）
                </span>
              )}
            </div>
          </button>
        </div>

        {/* Extra Feature Sub-Tabs (Analytics / T+2 / Dividends / Review & Historical Replay Gym) + Multi-Account Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSimTrack("ANALYTICS")}
              className={`rounded-xl px-3 py-1.5 font-semibold transition ${
                simTrack === "ANALYTICS"
                  ? "bg-sky-500 text-slate-950"
                  : "border border-slate-700 bg-panelSoft text-slate-200 hover:border-sky-500/40"
              }`}
            >
              📈 淨值曲線／T+2／除息／覆盤
            </button>
            <button
              type="button"
              onClick={() => setSimTrack("REPLAY")}
              className={`rounded-xl px-3 py-1.5 font-semibold transition ${
                simTrack === "REPLAY"
                  ? "bg-indigo-500 text-white"
                  : "border border-slate-700 bg-panelSoft text-slate-200 hover:border-indigo-500/40"
              }`}
            >
              🎮 歷史K線盲測訓練場
            </button>
          </div>

          {simAccounts && onSelectSimAccount && onCreateSimAccount && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-400">帳本：</span>
              <select
                value={activeSimAccountId ?? sim.accountId ?? "default"}
                onChange={(e) => onSelectSimAccount(e.target.value)}
                className="rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-[11px] text-slate-100"
              >
                {simAccounts.map((acc) => (
                  <option key={acc.accountId ?? "default"} value={acc.accountId ?? "default"}>
                    {acc.accountName ?? "主模擬倉"} (NT${Math.round(acc.initialCapital).toLocaleString()})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  const nm = window.prompt("新增獨立模擬帳本名稱（例如：50萬當沖練習倉）：", "新模擬練習倉");
                  if (!nm || !nm.trim()) return;
                  const capRaw = window.prompt("初始模擬本金 (NT$)：", "100000");
                  const cap = Math.max(10000, Math.round(Number(capRaw) || 100000));
                  onCreateSimAccount(nm.trim(), cap);
                }}
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/20"
              >
                +開新帳本
              </button>
            </div>
          )}
        </div>

        {/* Anytime Ad-hoc Capital Top-Up Bar for BOTH User & AI (Not limited to monthly!) */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-xs">
          <span className="font-semibold text-emerald-300">
            💰 隨時新增模擬本金（不限每月固定，隨時自由追加）：
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type="number"
              min={1000}
              step={1000}
              value={addCapInput}
              onChange={(e) => setAddCapInput(e.target.value)}
              placeholder="輸入金額"
              className="w-24 rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-slate-100"
            />
            <button
              type="button"
              onClick={handleAddUserCapital}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 font-semibold text-slate-950 hover:bg-amber-400"
            >
              <PlusCircle className="h-3.5 w-3.5" /> +加自己本金
            </button>
            {onChangeAiCapitalTopUp && (
              <button
                type="button"
                onClick={() => {
                  const amt = Math.round(Number(addCapInput) || 0);
                  if (amt <= 0) {
                    notify("請輸入大於 0 的追加金額");
                    return;
                  }
                  onChangeAiCapitalTopUp(aiCapitalTopUp + amt);
                  notify(`已隨時為 AI 模擬倉追加本金 +NT$${amt.toLocaleString()}！`);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-red-500 px-2.5 py-1 font-semibold text-white hover:bg-red-600"
              >
                <PlusCircle className="h-3.5 w-3.5" /> +加 AI 本金
              </button>
            )}
          </div>
        </div>
      </div>

      {/* TRACK C: 📈 ANALYTICS / T+2 / DIVIDENDS / JOURNAL */}
      {simTrack === "ANALYTICS" && (
        <SimAnalyticsPanel
          sim={sim}
          forwardLive={forwardLive}
          onChangeSim={onChangeSim}
          notify={notify}
        />
      )}

      {/* TRACK D: 🎮 BLIND HISTORICAL K-LINE REPLAY GYM */}
      {simTrack === "REPLAY" && (
        <ReplayGymPanel
          charts={{ ...charts, ...(liveCharts ?? {}) }}
          stockDirectory={stockDirectory}
        />
      )}

      {/* ===================================================================== */}
      {/* TRACK A: 🤖 AI 100% AUTONOMOUS CLOUD BOT (READ-ONLY)                  */}
      {/* ===================================================================== */}
      {simTrack === "AI_BOT" && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-red-500/30 bg-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
                  <Bot className="h-4 w-4 text-red-400" />
                  AI 全自動模擬倉（{forwardLive.inception_date} 起算 · 全程免人工點擊）
                </h2>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  AI 每日於雲端排程（09:00 開盤 / 12:51 盤中 / 18:26 盤後）完全依照自身產出建議自動買賣：
                  目前目標配置 006208 {(aiW6208 * 100).toFixed(0)}% · 正二 {(aiW631l * 100).toFixed(0)}% · 波段個股池{" "}
                  {(aiWSwing * 100).toFixed(0)}%
                </p>
              </div>
              <span className="flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
                <ShieldCheck className="h-3.5 w-3.5" />
                唯讀監控 · AI 自動執行中
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 text-xs">
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">
                  AI 實際獲益（本金 NT${Math.round(aiAdjustedBudget).toLocaleString()}）
                </div>
                <div className={`mt-1 text-base font-bold ${twColor(aiActualProfit)}`}>
                  {fmtNtd(aiActualProfit)} ({aiRet >= 0 ? "+" : ""}
                  {(aiRet * 100).toFixed(2)}%)
                </div>
                <div className="mt-0.5 text-[10px] text-slate-400">
                  總資產 NT${Math.round(aiAdjustedEquity).toLocaleString()}
                  {aiBenchInfo && (
                    <span className={`ml-1 font-semibold ${twColor(aiBenchInfo.alpha)}`}>
                      · 大盤 {(aiBenchInfo.taiexRet * 100).toFixed(1)}% (α{" "}
                      {aiBenchInfo.alpha >= 0 ? "+" : ""}
                      {(aiBenchInfo.alpha * 100).toFixed(1)}%)
                    </span>
                  )}
                </div>
              </div>
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">AI 可用現金餘額</div>
                <div className="mt-1 text-base font-bold text-slate-100">
                  NT${Math.round(aiAdjustedCash).toLocaleString()}
                </div>
              </div>
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">AI 持倉市值 (ETF / 個股)</div>
                <div className="mt-1 font-semibold text-amber-300">
                  ${Math.round(aiEtfMktVal).toLocaleString()} / $
                  {Math.round(aiStockMktVal).toLocaleString()}
                </div>
              </div>
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">AI 上線後個股已平倉勝率</div>
                <div className="mt-1 text-base font-bold text-twUp">
                  {forwardLive.stats.total_trades === 0
                    ? "0勝0敗 (剛起算)"
                    : `${(forwardLive.stats.win_rate * 100).toFixed(1)}% (${forwardLive.stats.wins}勝${forwardLive.stats.losses}敗)`}
                </div>
              </div>
            </div>

            {onChangeAiCapitalTopUp && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-panelSoft px-3 py-2 text-xs">
                <span className="text-slate-300">
                  💰 幫 AI 模擬倉手動新增本金（本機累計追加：
                  <strong className="text-amber-300">
                    NT${aiCapitalTopUp.toLocaleString()}
                  </strong>
                  ）
                </span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={1000}
                    step={1000}
                    value={aiTopUpInput}
                    onChange={(e) => setAiTopUpInput(e.target.value)}
                    placeholder="追加金額"
                    className="w-28 rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const amt = Math.round(Number(aiTopUpInput) || 0);
                      if (amt <= 0) {
                        notify("請輸入大於 0 的追加金額");
                        return;
                      }
                      onChangeAiCapitalTopUp(aiCapitalTopUp + amt);
                      notify(`已幫 AI 模擬倉追加本金 +NT$${amt.toLocaleString()}！`);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    <PlusCircle className="h-3.5 w-3.5" />
                    幫 AI 加本金
                  </button>
                  {aiCapitalTopUp > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        onChangeAiCapitalTopUp(0);
                        notify("已將 AI 本機追加本金歸零");
                      }}
                      className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-400 hover:text-slate-200"
                    >
                      歸零
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="space-y-2 border-t border-slate-800 pt-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-200">
                  📦 AI 自動持有 ETF 部位（權重偏離 ≥ 4% 時 AI 自動買賣再平衡）
                </span>
                <span className="text-[11px] text-slate-400">含手續費與 0.1% ETF 證交稅</span>
              </div>
              {aiEtfHoldings.length === 0 ? (
                <div className="rounded-xl bg-panelSoft p-3 text-slate-400">
                  目前 AI 尚未持有 ETF 部位。
                </div>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {aiEtfHoldings.map((eh) => (
                    <div
                      key={eh.code}
                      className="flex items-center justify-between rounded-xl bg-panelSoft p-3"
                    >
                      <div>
                        <div className="font-bold text-slate-100">
                          {eh.code} {eh.name}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          持有 {eh.shares} 股 · 均價 {eh.avg_price.toFixed(2)} · 現價{" "}
                          {eh.current_price.toFixed(2)}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-semibold text-slate-100">
                          NT${Math.round(eh.market_value).toLocaleString()}
                        </div>
                        <div className={`text-[11px] font-bold ${twColor(eh.unrealized_pnl)}`}>
                          {fmtNtd(eh.unrealized_pnl)} ({(eh.unrealized_pct * 100).toFixed(2)}%)
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2 border-t border-slate-800 pt-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-200">
                  📈 AI 自動持有波段個股（觸及停損/移動停利/時間停損 AI 自動出場）
                </span>
                <span className="text-[11px] text-slate-400">{forwardLive.defense.label}</span>
              </div>
              {forwardLive.active_positions.length === 0 ? (
                <div className="rounded-xl bg-panelSoft p-3 text-[11px] text-slate-400">
                  目前 AI 個股空手觀望中（當大盤允許進場且出現 BUY 標的時，AI 會於隔日開盤或 12:51 盤中自動買進）。
                </div>
              ) : (
                <div className="space-y-2">
                  {forwardLive.active_positions.map((pos) => {
                    const aiNetPnl = estimateNetPnl(
                      pos.entry_price,
                      pos.current_price,
                      pos.shares,
                      false,
                      "LONG",
                      pos.code
                    );
                    const aiCostBase = estimateOrderCost(pos.entry_price, pos.shares);
                    const aiNetPct = aiCostBase > 0 ? aiNetPnl / aiCostBase : pos.unrealized_pct;
                    const showAiChart = openPosChartId === `ai-${pos.id}`;
                    const aiBars = liveCharts?.[pos.code] ?? charts[pos.code] ?? [];
                    return (
                      <div
                        key={pos.id}
                        className="rounded-xl bg-panelSoft p-3 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <strong>
                              {pos.code} {pos.name}
                            </strong>{" "}
                            <span className="text-slate-400">
                              ({pos.industry} · {pos.shares}股 @ {pos.entry_price.toFixed(2)})
                            </span>
                            <div className="text-[11px] text-slate-400">
                              進場日 {pos.entry_date} · 現價 {pos.current_price.toFixed(2)} · 建議停損{" "}
                              <strong className="text-twDown">{pos.current_stop.toFixed(2)}</strong>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <div className={`text-right font-bold ${twColor(aiNetPnl)}`}>
                              {fmtNtd(aiNetPnl)} ({aiNetPct >= 0 ? "+" : ""}
                              {(aiNetPct * 100).toFixed(2)}%)
                              <div className="text-[10px] font-normal text-slate-400">含買賣稅費預估</div>
                            </div>
                            {aiBars.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setOpenPosChartId(showAiChart ? null : `ai-${pos.id}`)
                                }
                                className="rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-[11px] text-amber-300 hover:bg-slate-800"
                              >
                                {showAiChart ? "收合" : "K線"}
                              </button>
                            )}
                          </div>
                        </div>
                        {showAiChart && aiBars.length > 0 && (
                          <KLineChart
                            bars={aiBars}
                            intradayBars={intradayCharts[pos.code]}
                            entryPrice={pos.entry_price}
                            stopPrice={pos.current_stop}
                            height={185}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Independent AI 5-Min Intraday Simulation Sub-Account (Multi-Account + Swing & Day-Trade) */}
          {onChangeAiDayTradeSim && (
            <div className="rounded-2xl border border-amber-500/35 bg-panel p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
                    <Zap className="h-4 w-4 text-amber-400" />
                    ⚡ {aiDt.accountName || "AI 5分K 即時模擬帳本"}（每 5 分鐘偵測訊號 · 波段＋雙向當沖）
                  </h3>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    盤中每 5 分鐘自動偵測即時 5 分 K 突破與轉弱訊號（不再只於 12:51 交易一次）：支援「波段個股（可零股留倉）」與「整張雙向當沖（做多＋放空、13:20 沖銷）」，並可自由開設多個獨立 AI 帳本命名比較！
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onChangeAiDayTradeSim({ ...aiDt, enabled: !aiDt.enabled })
                    }
                    className={`rounded-xl border px-2.5 py-1 text-[11px] font-semibold ${
                      aiDt.enabled
                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                        : "border-slate-700 bg-panelSoft text-slate-400"
                    }`}
                  >
                    {aiDt.enabled ? "🟢 5分K 自動交易：開" : "⏸️ 5分K 自動交易：關"}
                  </button>
                  {onRunAiDayTradeScan && (
                    <button
                      type="button"
                      disabled={runningAiDayTrade}
                      onClick={onRunAiDayTradeScan}
                      className="inline-flex items-center gap-1 rounded-xl bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                    >
                      <Zap className="h-3.5 w-3.5" />
                      {runningAiDayTrade ? "AI 掃描中…" : "立即執行 5分K 掃描"}
                    </button>
                  )}
                </div>
              </div>

              {/* AI Multi-Account Switcher + Create + Rename + Strategy Mode */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-panelSoft px-3 py-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-slate-400">AI 帳本：</span>
                  {aiDayTradeAccounts && onSelectAiDayTradeAccount && (
                    <select
                      value={activeAiDayTradeAccountId ?? aiDt.accountId ?? "ai-default"}
                      onChange={(e) => onSelectAiDayTradeAccount(e.target.value)}
                      className="rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-[11px] text-slate-100"
                    >
                      {aiDayTradeAccounts.map((acc) => (
                        <option
                          key={acc.accountId ?? "ai-default"}
                          value={acc.accountId ?? "ai-default"}
                        >
                          {acc.accountName ?? "AI 主模擬帳本"} (NT$
                          {Math.round(acc.initialCapital).toLocaleString()})
                        </option>
                      ))}
                    </select>
                  )}
                  {onRenameAiDayTradeAccount && (
                    <button
                      type="button"
                      onClick={() => {
                        const curId = activeAiDayTradeAccountId ?? aiDt.accountId ?? "ai-default";
                        const nextName = window.prompt(
                          "重新命名此 AI 模擬帳本：",
                          aiDt.accountName ?? "AI 主模擬帳本"
                        );
                        if (nextName && nextName.trim()) {
                          onRenameAiDayTradeAccount(curId, nextName.trim());
                        }
                      }}
                      className="rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-[11px] text-slate-300 hover:border-amber-400 hover:text-amber-300"
                    >
                      ✏️ 改名
                    </button>
                  )}
                  {onCreateAiDayTradeAccount && (
                    <button
                      type="button"
                      onClick={() => {
                        const nm = window.prompt(
                          "新 AI 模擬帳本名稱（例如：AI 波段5分K實驗倉）：",
                          "新 AI 5分K 帳本"
                        );
                        if (!nm || !nm.trim()) return;
                        const capRaw = window.prompt("初始模擬本金 (NT$)：", "100000");
                        const cap = Math.max(10000, Math.round(Number(capRaw) || 100000));
                        onCreateAiDayTradeAccount(nm.trim(), cap, aiDt.strategyMode ?? "BOTH");
                      }}
                      className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/25"
                    >
                      +開新 AI 帳本
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-slate-400">5分K 模式：</span>
                  <select
                    value={aiDt.strategyMode ?? "BOTH"}
                    onChange={(e) =>
                      onChangeAiDayTradeSim({
                        ...aiDt,
                        strategyMode: e.target.value as AiSimStrategyMode,
                      })
                    }
                    className="rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-[11px] text-amber-200"
                  >
                    <option value="BOTH">🔄 雙軌：波段(可零股)＋當沖(整張雙向)</option>
                    <option value="SWING_ONLY">📈 僅 5分K 波段（可零股留倉）</option>
                    <option value="DAY_TRADE_ONLY">⚡ 僅 5分K 當沖（整張雙向）</option>
                  </select>
                </div>
              </div>

              {aiDt.autoPausedReason && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                  ⚠️ <strong>AI 當沖保護機制已觸發：</strong>
                  {aiDt.autoPausedReason}（可手動點擊「立即執行 AI 當沖掃描」覆寫測試）
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="rounded-xl bg-panelSoft p-2.5">
                  <div className="text-[11px] text-slate-400">
                    AI 雙向當沖實際獲益（投入 ${aiDtContributed.toLocaleString()}）
                  </div>
                  <div className={`mt-1 text-sm font-bold ${twColor(aiDtActualProfit)}`}>
                    {fmtNtd(aiDtActualProfit)} ({aiDtRet >= 0 ? "+" : ""}
                    {(aiDtRet * 100).toFixed(2)}%)
                  </div>
                  <div className="text-[10px] text-slate-400">
                    總資產 NT${Math.round(aiDtEquity).toLocaleString()}
                  </div>
                </div>
                <div className="rounded-xl bg-panelSoft p-2.5">
                  <div className="text-[11px] text-slate-400">AI 當沖可用現金</div>
                  <div className="mt-1 text-sm font-bold text-slate-100">
                    NT${Math.round(aiDt.cash).toLocaleString()}
                  </div>
                </div>
                <div className="rounded-xl bg-panelSoft p-2.5">
                  <div className="text-[11px] text-slate-400">當沖持倉 / 已沖銷筆數</div>
                  <div className="mt-1 text-sm font-bold text-amber-300">
                    {aiDt.positions.length} 檔 / {aiDt.closedTrades.length} 筆
                  </div>
                </div>
                <div className="rounded-xl bg-panelSoft p-2.5">
                  <div className="text-[11px] text-slate-400">AI 當沖勝率 (扣稅費淨損益)</div>
                  <div className="mt-1 text-sm font-bold text-twUp">
                    {aiDtStats.total_trades === 0
                      ? "尚無沖銷紀錄"
                      : `${(aiDtStats.win_rate * 100).toFixed(1)}% (${fmtNtd(aiDtStats.total_net_pnl)})`}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-panelSoft px-3 py-2">
                <span className="text-[11px] text-slate-400">
                  {aiDt.lastScanAt ? `最後掃描：${aiDt.lastScanAt}` : "尚未執行 AI 當沖掃描"}
                </span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={1000}
                    step={1000}
                    value={aiDtTopUpInput}
                    onChange={(e) => setAiDtTopUpInput(e.target.value)}
                    className="w-24 rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-[11px] text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const amt = Math.round(Number(aiDtTopUpInput) || 0);
                      if (amt <= 0) return;
                      const nextDtFlows = [
                        ...aiDtFlows,
                        {
                          id: `aidt-topup-${Date.now()}`,
                          date: marketSession.todayTw || tradeDate,
                          amount: amt,
                          kind: "TOPUP" as const,
                          note: "追加當沖本金",
                        },
                      ];
                      onChangeAiDayTradeSim({
                        ...aiDt,
                        initialCapital: netContributed(nextDtFlows, aiDt.initialCapital + amt),
                        cash: aiDt.cash + amt,
                        capitalFlows: nextDtFlows,
                        logs: [
                          `${marketSession.todayTw} [追加當沖本金] +NT$${amt.toLocaleString()}`,
                          ...aiDt.logs,
                        ].slice(0, 30),
                      });
                      notify(`已為 AI 當沖艙追加本金 +NT$${amt.toLocaleString()}`);
                    }}
                    className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-300"
                  >
                    + 加當沖本金
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const targetCodes = Array.from(
                        new Set(
                          aiDt.closedTrades
                            .filter((t) => t.exit_reason === "AI_DT_STOP" && t.exit_date <= "2026-12-24")
                            .map((t) => t.code.trim().toUpperCase())
                        )
                      );
                      if (!targetCodes.length) {
                        notify("目前沒有待校正的 2026-12-24（含）以前誤判停損當沖紀錄");
                        return;
                      }
                      const mergedBars: Record<string, ChartBar[]> = {
                        ...charts,
                        ...(liveCharts ?? {}),
                      };
                      await Promise.all(
                        targetCodes.map(async (c) => {
                          if (mergedBars[c] && mergedBars[c].length > 0) return;
                          try {
                            const fresh = await fetchLatestBarsForCode(c, finmindToken);
                            if (fresh.length > 0) mergedBars[c] = fresh;
                          } catch {
                            // skip if fetch fails
                          }
                        })
                      );
                      const res = recalculateHistoricalFalseStopDayTrades(aiDt, mergedBars);
                      if (res.fixedCount === 0) {
                        notify("已比對所有歷史當沖單，無須校正（或缺少該日 K 線資料）");
                        return;
                      }
                      onChangeAiDayTradeSim(res.nextState);
                      notify(
                        `✅ 已依真實收盤價校正 ${res.fixedCount} 筆舊版誤判停損當沖單，回補 ${
                          res.pnlDeltaNtd >= 0 ? "+" : ""
                        }NT$${res.pnlDeltaNtd.toLocaleString()}！`
                      );
                    }}
                    title="自動抓取歷史收盤價，校正 2026-12-24 以前被舊版全日高低價 Bug 誤判停損的當沖紀錄"
                    className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25"
                  >
                    🔧 校正舊版誤判紀錄
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onChangeAiDayTradeSim({
                        ...DEFAULT_AI_DAY_TRADE_SIM,
                        enabled: aiDt.enabled,
                        logs: [`${marketSession.todayTw} 重設 AI 當沖模擬艙本金 NT$40,000`],
                      });
                      notify("已重設 AI 當沖模擬艙");
                    }}
                    className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-400 hover:text-slate-200"
                  >
                    重設
                  </button>
                </div>
              </div>

              {aiDtEvalPositions.length > 0 && (
                <div className="space-y-1.5">
                  {aiDtEvalPositions.map((ev) => (
                    <div
                      key={ev.pos.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-panelSoft px-3 py-2"
                    >
                      <div>
                        <span
                          className={`mr-1.5 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            ev.pos.trade_mode === "SWING"
                              ? "bg-sky-500/20 text-sky-300"
                              : ev.pos.side === "SHORT"
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-red-500/20 text-red-300"
                          }`}
                        >
                          {ev.pos.trade_mode === "SWING"
                            ? "📈5分K波段"
                            : ev.pos.side === "SHORT"
                            ? "⚡當沖空"
                            : "⚡當沖多"}
                        </span>
                        <strong className="text-slate-100">
                          {ev.pos.code} {ev.pos.name}
                        </strong>{" "}
                        <span className="text-slate-400">
                          {ev.pos.shares}股 @ {ev.pos.entry_price} · 成交{" "}
                          {ev.pos.entry_date}
                          {ev.pos.entry_time ? ` ${ev.pos.entry_time}` : ""} · 投入(含費) NT$
                          {estimateOrderCost(ev.pos.entry_price, ev.pos.shares).toLocaleString()} · 停損{" "}
                          {ev.pos.current_stop}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`font-bold ${twColor(ev.unrealizedPnl)}`}>
                          {fmtNtd(ev.unrealizedPnl)} ({(ev.unrealizedPct * 100).toFixed(2)}%)
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const closeTime = getTaiwanTimeString(new Date(), true);
                            const tr = buildClosedTrade(
                              ev.pos,
                              marketSession.todayTw || tradeDate,
                              ev.currentPrice,
                              ev.pos.shares,
                              0,
                              "AI_DT_MANUAL_CLOSE",
                              true,
                              ev.pos.note,
                              closeTime
                            );
                            const entryFeePaid = brokerFee(ev.pos.entry_price * ev.pos.shares);
                            const retCash = ev.pos.entry_price * ev.pos.shares + entryFeePaid + tr.net_pnl;
                            onChangeAiDayTradeSim({
                              ...aiDt,
                              cash: Math.round(aiDt.cash + retCash),
                              positions: aiDt.positions.filter((x) => x.id !== ev.pos.id),
                              closedTrades: [tr, ...aiDt.closedTrades],
                              logs: [
                                `${marketSession.todayTw} ${closeTime} [手動平倉AI部位] ${ev.pos.code} ${ev.pos.shares}股 @ ${ev.currentPrice} (${fmtNtd(tr.net_pnl)})`,
                                ...aiDt.logs,
                              ].slice(0, 40),
                            });
                            notify(`已平倉 AI 當沖單 ${ev.pos.code}，淨損益 ${fmtNtd(tr.net_pnl)}`);
                          }}
                          className="rounded-lg bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white"
                        >
                          立即沖銷
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {aiDt.logs.length > 0 && (
                <div className="border-t border-slate-800 pt-2 text-[11px] text-slate-400 space-y-0.5">
                  {aiDt.logs.slice(0, 6).map((lg, i) => (
                    <div key={i}>• {lg}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-2.5 text-xs">
            <div className="font-semibold text-slate-200">
              📋 AI 個股自動委託佇列（隔日開盤限價單 ＆ 12:51 盤中即時單）
            </div>
            {forwardLive.orders.length === 0 ? (
              <p className="text-[11px] text-slate-400">
                目前尚無待執行個股委託單（空頭保護或無量化十關 BUY 訊號時 AI 不亂出手）。
              </p>
            ) : (
              <div className="space-y-1.5">
                {forwardLive.orders.slice(0, 12).map((od) => (
                  <div
                    key={od.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-panelSoft px-3 py-2"
                  >
                    <div>
                      <span className="font-bold text-slate-100">
                        {od.code} {od.name}
                      </span>{" "}
                      <span className="text-[11px] text-slate-400">
                        ({od.signal_date} 訊號 · 限價 {od.limit_price} · 停損 {od.stop_price})
                      </span>
                      <div className="text-[11px] text-slate-400">{od.detail}</div>
                    </div>
                    <span
                      className={`rounded-lg px-2 py-0.5 text-[10.5px] font-bold ${
                        od.status === "FILLED"
                          ? "bg-red-500/20 text-red-300"
                          : od.status === "PENDING"
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-slate-700 text-slate-300"
                      }`}
                    >
                      {od.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200">
                🧾 AI 全自動下單與交易流水帳（真實模擬扣費紀錄）
              </span>
              <span className="text-[11px] text-slate-400">共 {aiLedgerLogs.length} 筆</span>
            </div>
            {aiLedgerLogs.length === 0 ? (
              <p className="text-[11px] text-slate-400">尚無自動成交紀錄。</p>
            ) : (
              <div className="space-y-1.5">
                {aiLedgerLogs.slice(0, 20).map((lg) => {
                  const badge = actionBadgeStyle(lg.action);
                  return (
                    <div
                      key={lg.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-panelSoft px-3 py-2"
                    >
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${badge.cls}`}>
                            {badge.label}
                          </span>
                          <span className="font-bold text-slate-100">
                            {lg.code} {lg.name}
                          </span>
                          <span className="text-slate-300">
                            {lg.shares}股 @ {lg.price.toFixed(2)}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {lg.exec_date} [{lg.session}] · {lg.detail}
                        </div>
                      </div>
                      <div className="text-[11px] text-slate-400">
                        稅費 NT${lg.fee_tax}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TRACK B: 🖐️ USER MANUAL SIMULATION PORTFOLIO (SWING + DAY-TRADING)    */}
      {/* ===================================================================== */}
      {simTrack === "USER_MANUAL" && (
        <div className="space-y-4">
          {/* Account Summary + ETF Quick Controls */}
          <div className="rounded-2xl border border-amber-500/30 bg-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
                  <Hand className="h-4 w-4 text-amber-400" />
                  我的手動模擬倉（{sim.inceptionDate} 起算 · 波段＋當沖雙支援）
                </h2>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  套用「{allocationMode === "CUSTOM" ? "🎛️ 自訂比例" : "🤖 AI 建議比例"}」：
                  006208 {(w6208 * 100).toFixed(0)}% · 正二 {(w631l * 100).toFixed(0)}% · 個股池{" "}
                  {(wSwing * 100).toFixed(0)}%
                </p>
              </div>
              <button
                type="button"
                onClick={onGoETF}
                className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300"
              >
                調整比例拉桿 →
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 text-xs">
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">
                  實際獲益（已扣真實投入本金 ${userContributed.toLocaleString()}）
                </div>
                <div className={`mt-1 text-base font-bold ${twColor(userActualProfit)}`}>
                  {fmtNtd(userActualProfit)} ({totalRet >= 0 ? "+" : ""}
                  {(totalRet * 100).toFixed(2)}%)
                </div>
                <div className="mt-0.5 text-[10px] text-slate-400">
                  已實現 {fmtNtd(userPerf.realizedPnl)} · 未實現 {fmtNtd(userPerf.unrealizedPnl)} · 總資產 NT$
                  {Math.round(totalEquity).toLocaleString()}
                </div>
              </div>
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">
                  可用現金 {reservedPendingCash > 0 ? `(另預留 $${reservedPendingCash.toLocaleString()})` : ""}
                </div>
                <div className="mt-1 text-base font-bold text-slate-100">
                  NT${Math.round(sim.cash).toLocaleString()}
                </div>
              </div>
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">ETF 市值 (6208 / 正二)</div>
                <div className="mt-1 font-semibold text-amber-300">
                  ${Math.round(val6208).toLocaleString()} ({sim.shares006208}股) / $
                  {Math.round(val631l).toLocaleString()} ({sim.shares00631L}股)
                </div>
              </div>
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">個股模擬勝率 (含當沖)</div>
                <div className="mt-1 text-base font-bold text-twUp">
                  {simStats.total_trades === 0
                    ? "0勝0敗 (剛起算)"
                    : `${(simStats.win_rate * 100).toFixed(1)}% (${simStats.wins}勝${simStats.losses}敗)`}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2.5 text-xs">
              <button
                type="button"
                onClick={handleRebalanceETF}
                className="flex items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2 font-semibold text-slate-950 hover:bg-amber-400"
              >
                <Zap className="h-3.5 w-3.5" />
                依設定比例一鍵配倉 ETF
              </button>
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  type="number"
                  min={1000}
                  step={1000}
                  value={addCapInput}
                  onChange={(e) => setAddCapInput(e.target.value)}
                  placeholder="新增本金"
                  className="w-24 rounded-xl border border-emerald-500/40 bg-panelSoft px-2.5 py-1.5 text-slate-100"
                />
                <button
                  type="button"
                  onClick={handleAddUserCapital}
                  className="flex items-center gap-1 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 font-semibold text-emerald-300 hover:bg-emerald-500/25"
                >
                  <PlusCircle className="h-3.5 w-3.5" /> 新增本金
                </button>
                <button
                  type="button"
                  onClick={handleCalibrateContributedCapital}
                  title="修正累計投入本金基數（不動現金與持倉），讓實際獲益精準反映真實損益"
                  className="flex items-center gap-1 rounded-xl border border-sky-500/40 bg-sky-500/10 px-2.5 py-1.5 font-semibold text-sky-300 hover:bg-sky-500/20"
                >
                  校正本金基數
                </button>
                <input
                  type="number"
                  value={capInput}
                  onChange={(e) => setCapInput(e.target.value)}
                  className="w-24 rounded-xl border border-slate-700 bg-panelSoft px-2.5 py-1.5 text-slate-100"
                />
                <button
                  type="button"
                  onClick={handleResetCapital}
                  className="flex items-center gap-1 rounded-xl border border-slate-700 px-2.5 py-1.5 text-slate-300 hover:bg-slate-800"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> 重設本金
                </button>
              </div>
            </div>

            <form
              onSubmit={handleManualEtfTrade}
              className="grid grid-cols-2 gap-2 border-t border-slate-800 pt-2.5 sm:grid-cols-4 text-xs"
            >
              <select
                value={etfManualCode}
                onChange={(e) => setEtfManualCode(e.target.value as "006208" | "00631L")}
                className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
              >
                <option value="006208">006208 富邦台50 (現價 {px6208})</option>
                <option value="00631L">00631L 台灣50正2 (現價 {px631l})</option>
              </select>
              <select
                value={etfManualSide}
                onChange={(e) => setEtfManualSide(e.target.value as "BUY" | "SELL")}
                className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
              >
                <option value="BUY">模擬買進 ETF</option>
                <option value="SELL">模擬賣出 ETF</option>
              </select>
              <input
                type="number"
                value={etfManualShares}
                onChange={(e) => setEtfManualShares(e.target.value)}
                placeholder="輸入模擬股數 (如100)"
                className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
              />
              <button
                type="submit"
                className="rounded-xl border border-amber-500/40 bg-amber-500/15 py-2 font-semibold text-amber-300 hover:bg-amber-500/25"
              >
                自訂股數下單 ETF
              </button>
            </form>
          </div>

          {/* Smart Stock Order Workstation (Swing + Day-Trade + Auto Advice + Next-Day Pending Queue) */}
          <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-3.5">
            {/* Market Hours & Next-Business-Day Routing Banner */}
            <div
              className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                marketSession.isIntraday
                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
                  : "border-amber-500/35 bg-amber-500/10 text-amber-200"
              }`}
            >
              <div className="flex items-center gap-1.5 font-semibold">
                <CalendarClock className="h-4 w-4 shrink-0" />
                <span>{marketSession.label}</span>
              </div>
              {!marketSession.isIntraday && (
                <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={forceImmediateFill}
                    onChange={(e) => setForceImmediateFill(e.target.checked)}
                    className="accent-amber-400"
                  />
                  盤後強制立即試算成交（不掛預約單）
                </label>
              )}
            </div>

            {/* Section 1: Manual / Smart Order Form with Auto Buy/Sell & Stop-Loss Advisor */}
            <form onSubmit={handleSimManualOrder} className="space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-100">
                  🎯 智慧模擬下單台（輸入代號自動帶出買賣限價、停損建議與預設股數）
                </span>
                {/* Mode Toggle: 波段留倉 vs 現股當沖(做多/放空) */}
                <div className="inline-flex rounded-xl border border-slate-700 bg-bgDeep p-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSimTradeMode("SWING");
                      setSimSide("LONG");
                    }}
                    className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                      simTradeMode === "SWING"
                        ? "bg-red-500 text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    📈 波段留倉 (稅0.3%)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSimTradeMode("DAY_TRADE");
                      setSimSide("LONG");
                    }}
                    className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                      simTradeMode === "DAY_TRADE" && simSide === "LONG"
                        ? "bg-amber-500 text-slate-950"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    ⚡ 當沖做多 (稅0.15%)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSimTradeMode("DAY_TRADE");
                      setSimSide("SHORT");
                    }}
                    className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                      simTradeMode === "DAY_TRADE" && simSide === "SHORT"
                        ? "bg-emerald-500 text-slate-950"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    ⚡ 當沖放空 (先賣後買)
                  </button>
                </div>
              </div>

              {/* Automatic Buy/Sell & Stop-Loss Suggestion Card */}
              {cleanSimCode.length >= 4 && (
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 space-y-2">
                  {loadingAdviceCode === cleanSimCode && !liveOrderAdvice ? (
                    <div className="text-amber-200">
                      正在即時抓取 {cleanSimCode} 最新量價與 ATR 計算買賣與停損建議…
                    </div>
                  ) : liveOrderAdvice ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-bold text-amber-200">
                          <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                          {cleanSimCode} {codeHint?.name ?? ""} 自動買賣＆停損建議（現價{" "}
                          {liveOrderAdvice.refPrice.toFixed(2)} · {liveOrderAdvice.taxLabel}）
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSimEntry(String(liveOrderAdvice.suggestedEntry));
                            setSimStop(String(liveOrderAdvice.suggestedStop));
                            setSimTp(String(liveOrderAdvice.suggestedTakeProfit));
                          }}
                          className="rounded-lg border border-amber-400/50 bg-amber-500/20 px-2 py-0.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/30"
                        >
                          重新套用建議價位
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <div className="rounded-lg bg-bgDeep/75 p-2">
                          <div className="text-[10px] text-slate-400">
                            {simSide === "SHORT" ? "建議放空賣出價" : "建議買進限價"}
                          </div>
                          <div className="font-bold text-twUp">
                            {liveOrderAdvice.suggestedEntry.toFixed(2)} 元
                          </div>
                        </div>
                        <div className="rounded-lg bg-bgDeep/75 p-2">
                          <div className="text-[10px] text-slate-400">建議停損觸價 (最大風險)</div>
                          <div className="font-bold text-twDown">
                            {liveOrderAdvice.suggestedStop.toFixed(2)} (
                            {fmtSignedReturnPct(
                              liveOrderAdvice.suggestedEntry,
                              liveOrderAdvice.suggestedStop,
                              liveOrderAdvice.side
                            )}{" "}
                            / {fmtNtd(liveOrderAdvice.estStopLossNtd)})
                          </div>
                        </div>
                        <div className="rounded-lg bg-bgDeep/75 p-2">
                          <div className="text-[10px] text-slate-400">建議停利目標 (扣稅實賺)</div>
                          <div className="font-bold text-amber-300">
                            {liveOrderAdvice.suggestedTakeProfit.toFixed(2)} (
                            {fmtSignedReturnPct(
                              liveOrderAdvice.suggestedEntry,
                              liveOrderAdvice.suggestedTakeProfit,
                              liveOrderAdvice.side
                            )}{" "}
                            / {fmtNtd(liveOrderAdvice.estTakeProfitNtd)})
                          </div>
                        </div>
                        <div className="rounded-lg bg-bgDeep/75 p-2">
                          <div className="text-[10px] text-slate-400">建議預設股數 (成本)</div>
                          <div className="font-bold text-slate-100">
                            {liveOrderAdvice.suggestedShares} 股 (${liveOrderAdvice.estCostNtd.toLocaleString()})
                          </div>
                        </div>
                      </div>
                      <div className="text-[11px] text-slate-200">
                        {liveOrderAdvice.signalBadge}：{liveOrderAdvice.summary}
                      </div>
                    </>
                  ) : (
                    <div className="text-slate-300">
                      查無 {cleanSimCode} 歷史 K 線，請直接手動填寫下方委託價與停損價。
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                <div className="flex items-center gap-1">
                  <input
                    value={simCode}
                    onChange={(e) => setSimCode(e.target.value)}
                    placeholder="輸入代號 (如2330)"
                    className="w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
                  />
                  {codeHint && (
                    <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-1 text-[10px] text-amber-300">
                      {codeHint.name}
                    </span>
                  )}
                </div>
                <input
                  type="number"
                  step="0.01"
                  value={simEntry}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSimEntry(val);
                    const num = Number(val);
                    if (num > 0) {
                      const { stop, tp } = recalcLevelsForCustomEntry(
                        num,
                        simTradeMode,
                        simTradeMode === "DAY_TRADE" ? simSide : "LONG",
                        cleanSimCode,
                        codeHint?.name,
                        liveOrderAdvice?.suggestedEntry,
                        liveOrderAdvice?.suggestedStop,
                        liveOrderAdvice?.suggestedTakeProfit,
                        liveOrderAdvice?.atr14
                      );
                      setSimStop(String(stop));
                      setSimTp(String(tp));
                    }
                  }}
                  placeholder={simSide === "SHORT" ? "模擬先賣價" : "模擬買進價"}
                  className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
                />
                <input
                  type="number"
                  step="0.01"
                  value={simStop}
                  onChange={(e) => setSimStop(e.target.value)}
                  placeholder="停損價"
                  className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
                />
                <input
                  type="number"
                  step="0.01"
                  value={simTp}
                  onChange={(e) => setSimTp(e.target.value)}
                  placeholder="停利目標(選填)"
                  className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
                />
                <input
                  type="number"
                  min={simTradeMode === "DAY_TRADE" ? DAY_TRADE_LOT_SIZE : 1}
                  step={simTradeMode === "DAY_TRADE" ? DAY_TRADE_LOT_SIZE : 1}
                  value={simQty}
                  onChange={(e) => setSimQty(e.target.value)}
                  placeholder={
                    simTradeMode === "DAY_TRADE"
                      ? liveOrderAdvice && liveOrderAdvice.suggestedShares >= DAY_TRADE_LOT_SIZE
                        ? `當沖 ${liveOrderAdvice.suggestedShares / 1000} 張 (${liveOrderAdvice.suggestedShares}股)`
                        : "限整張 (1000股倍數)"
                      : liveOrderAdvice
                      ? `預設 ${liveOrderAdvice.suggestedShares} 股`
                      : "股數(空白用預設)"
                  }
                  className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-red-500 py-2 font-semibold text-white hover:bg-red-600"
                >
                  {!marketSession.isIntraday && !forceImmediateFill
                    ? `預約 ${marketSession.nextTradingDate.slice(5)} 單`
                    : simTradeMode === "DAY_TRADE"
                    ? `執行當沖${simSide === "SHORT" ? "放空" : "買進"}`
                    : "執行模擬買進"}
                </button>
              </div>
              {(() => {
                const effEntry = Number(simEntry) || 0;
                const effStop = Number(simStop) || 0;
                const effTp = Number(simTp) || 0;
                const isDt = simTradeMode === "DAY_TRADE";
                const effSide: TradeSide = isDt ? simSide : "LONG";
                const defQty =
                  effEntry > 0 && effStop > 0
                    ? suggestShares(
                        swingTargetBudget * forwardLive.defense.risk_scale,
                        effEntry,
                        effStop,
                        isDt
                      )
                    : liveOrderAdvice?.suggestedShares ?? 0;
                const effQty =
                  simQty.trim() !== "" && Number(simQty) > 0 ? Math.floor(Number(simQty)) : defQty;
                if (effEntry <= 0 || effQty <= 0) return null;
                const rawAmt = Math.round(effEntry * effQty);
                const fee = brokerFee(rawAmt);
                const totalWithFee = rawAmt + fee;
                const stopPnl =
                  effStop > 0
                    ? estimateNetPnl(effEntry, effStop, effQty, isDt, effSide, cleanSimCode)
                    : 0;
                const tpPnl =
                  effTp > 0
                    ? estimateNetPnl(effEntry, effTp, effQty, isDt, effSide, cleanSimCode)
                    : 0;
                return (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-panelSoft px-3 py-2 text-[11px] text-slate-300">
                    <span>
                      預計下單：<strong className="text-slate-100">{effQty} 股</strong> ×{" "}
                      <strong>{effEntry.toFixed(2)}</strong>（含手續費{" "}
                      <strong className="text-amber-300">NT${totalWithFee.toLocaleString()}</strong>）
                    </span>
                    <span className="flex flex-wrap items-center gap-2.5">
                      {effStop > 0 && (
                        <span>
                          停損 {effStop.toFixed(2)}：
                          <strong className="text-twDown">
                            {fmtSignedReturnPct(effEntry, effStop, effSide)} / {fmtNtd(stopPnl)}
                          </strong>
                        </span>
                      )}
                      {effTp > 0 && (
                        <span>
                          目標 {effTp.toFixed(2)}：
                          <strong className="text-twUp">
                            {fmtSignedReturnPct(effEntry, effTp, effSide)} / {fmtNtd(tpPnl)}
                          </strong>
                        </span>
                      )}
                    </span>
                  </div>
                );
              })()}
            </form>

            {/* Section 2: Quick Order from AI BUY Candidates (with Custom Shares & Mode!) */}
            {candidates.filter((c) => c.verdict === "BUY").length > 0 && (
              <div className="space-y-1.5 border-t border-slate-800 pt-2.5">
                <div className="text-[11px] font-semibold text-red-300">
                  🟢 AI 今日推薦買進清單（可自訂股數或留空使用預設股數）：
                </div>
                {candidates
                  .filter((c) => c.verdict === "BUY")
                  .map((c) => {
                    const mode = candMode[c.code] ?? "SWING";
                    const isDt = mode === "DAY_TRADE";
                    const hasCustomPx =
                      (candCustomPrice[c.code] ?? "").trim() !== "" && Number(candCustomPrice[c.code]) > 0;
                    const effPx = hasCustomPx
                      ? Number(candCustomPrice[c.code])
                      : isDt
                      ? c.close
                      : c.limit_buy_price;
                    const dtRiskDist = Math.min(
                      effPx * 0.02,
                      Math.max(effPx * 0.012, (c.atr14 || effPx * 0.02) * 0.8)
                    );
                    const { stop: effStop, tp: effTp } = isDt
                      ? (() => {
                          const s = floorTwTick(Math.max(0.01, effPx - dtRiskDist), isEtfCode(c.code));
                          const t = floorTwTick(
                            Math.max(effPx + 1.8 * Math.max(0.01, effPx - s), effPx * 1.035),
                            isEtfCode(c.code)
                          );
                          return { stop: s, tp: t };
                        })()
                      : hasCustomPx
                      ? recalcLevelsForCustomEntry(
                          effPx,
                          mode,
                          "LONG",
                          c.code,
                          c.name,
                          c.limit_buy_price,
                          c.stop_trigger_price,
                          c.tp20_price,
                          c.atr14
                        )
                      : {
                          stop: c.stop_trigger_price,
                          tp: c.tp20_price ?? floorTwTick(effPx * 1.2, isEtfCode(c.code)),
                        };
                    const defSh = suggestShares(
                      swingTargetBudget * forwardLive.defense.risk_scale,
                      effPx,
                      effStop,
                      isDt
                    );
                    const effSh =
                      (candCustomQty[c.code] ?? "").trim() !== "" && Number(candCustomQty[c.code]) > 0
                        ? Math.floor(Number(candCustomQty[c.code]))
                        : defSh;
                    const estWithFee = estimateOrderCost(effPx, effSh);
                    const stopNetPnl = estimateNetPnl(effPx, effStop, effSh, isDt, "LONG", c.code);
                    const tpNetPnl =
                      effTp > 0 ? estimateNetPnl(effPx, effTp, effSh, isDt, "LONG", c.code) : 0;
                    return (
                      <div
                        key={c.code}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-panelSoft px-3 py-2 text-xs"
                      >
                        <div>
                          <strong>
                            {c.code} {c.name}
                          </strong>{" "}
                          <span className="text-[11px] text-slate-400">
                            · 買價 <strong className="text-slate-100">{effPx}</strong> · 停損{" "}
                            <strong className="text-twDown">
                              {effStop} ({fmtSignedReturnPct(effPx, effStop, "LONG")} / {fmtNtd(stopNetPnl)})
                            </strong>{" "}
                            · 目標{" "}
                            <strong className="text-twUp">
                              {effTp} ({fmtSignedReturnPct(effPx, effTp, "LONG")} / {fmtNtd(tpNetPnl)})
                            </strong>{" "}
                            · {effSh}股 ·{" "}
                            <strong className="text-amber-300">含手續費 NT${estWithFee.toLocaleString()}</strong>
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <select
                            value={candMode[c.code] ?? "SWING"}
                            onChange={(e) =>
                              setCandMode((prev) => ({
                                ...prev,
                                [c.code]: e.target.value as TradeMode,
                              }))
                            }
                            className="rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-[11px] text-slate-200"
                          >
                            <option value="SWING">📈 波段</option>
                            <option value="DAY_TRADE">⚡ 當沖</option>
                          </select>
                          <input
                            type="number"
                            step="0.01"
                            min={0.01}
                            value={candCustomPrice[c.code] ?? ""}
                            onChange={(e) =>
                              setCandCustomPrice((prev) => ({
                                ...prev,
                                [c.code]: e.target.value,
                              }))
                            }
                            placeholder={`買價預設 ${c.limit_buy_price}`}
                            className="w-28 rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-[11px] text-slate-100"
                          />
                          <input
                            type="number"
                            min={isDt ? DAY_TRADE_LOT_SIZE : 1}
                            step={isDt ? DAY_TRADE_LOT_SIZE : 1}
                            value={candCustomQty[c.code] ?? ""}
                            onChange={(e) =>
                              setCandCustomQty((prev) => ({
                                ...prev,
                                [c.code]: e.target.value,
                              }))
                            }
                            placeholder={
                              isDt
                                ? defSh >= DAY_TRADE_LOT_SIZE
                                  ? `預設 ${defSh / 1000}張`
                                  : "限整張(1000)"
                                : `預設 ${defSh} 股`
                            }
                            className="w-24 rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-[11px] text-slate-100"
                          />
                          <button
                            type="button"
                            onClick={() => handleSimBuyCandidate(c)}
                            className="rounded-lg bg-red-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-600"
                          >
                            {!marketSession.isIntraday && !forceImmediateFill
                              ? "預約下營業日單"
                              : "模擬下單"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}

            {/* Section 3: Quick Order from My Watchlist (with Custom Shares & Day-Trade option!) */}
            <SimWatchlistDrawer
              watchlist={watchlist}
              radarOrder={radarOrder}
              hiddenIds={hiddenWatchlistIds}
              onToggleHide={(id) => {
                if (!onChangeHiddenWatchlistIds) return;
                const next = hiddenWatchlistIds.includes(id)
                  ? hiddenWatchlistIds.filter((x) => x !== id)
                  : [...hiddenWatchlistIds, id];
                onChangeHiddenWatchlistIds(next);
              }}
              onRestoreAllHidden={() => onChangeHiddenWatchlistIds?.([])}
              charts={charts}
              liveCharts={liveCharts}
              intradayCharts={intradayCharts}
              oddLotPrices={oddLotPrices}
              regulatoryAlerts={regulatoryAlerts}
              marketContext={marketContext}
              swingBudget={swingTargetBudget * forwardLive.defense.risk_scale}
              availableCash={sim.cash}
              isIntraday={marketSession.isIntraday}
              wlMode={wlMode}
              onChangeWlMode={(id, next) => setWlMode((prev) => ({ ...prev, [id]: next }))}
              wlCustomQty={wlCustomQty}
              onChangeWlQty={(id, val) => setWlCustomQty((prev) => ({ ...prev, [id]: val }))}
              wlCustomPrice={wlCustomPrice}
              onChangeWlPrice={(id, val) => setWlCustomPrice((prev) => ({ ...prev, [id]: val }))}
              recalcLevels={recalcLevelsForCustomEntry}
              onBuyWatchlist={handleSimBuyWatchlist}
            />

            {/* Section 4: Next-Business-Day Pending Orders Queue */}
            {activePending.length > 0 && (
              <div className="space-y-2 border-t border-slate-800 pt-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-amber-300 flex items-center gap-1.5">
                    <CalendarClock className="h-4 w-4" />
                    待成交預約委託單佇列（共 {activePending.length} 筆 · 將於目標營業日達限價自動成交）
                  </span>
                </div>
                <div className="space-y-1.5">
                  {activePending.map((od) => (
                    <div
                      key={od.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2"
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-slate-950">
                            預約 {od.targetTradeDate}
                          </span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-200">
                            {od.tradeMode === "DAY_TRADE"
                              ? `⚡ 當沖${od.side === "SHORT" ? "放空" : "做多"}`
                              : "📈 波段留倉"}
                          </span>
                          <strong className="text-slate-100">
                            {od.code} {od.name}
                          </strong>
                          <span className="text-slate-200">
                            {od.shares} 股 @ 限價 {od.limitPrice.toFixed(2)}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-300">
                          停損{" "}
                          <strong className="text-twDown">
                            {od.stopPrice.toFixed(2)} (
                            {fmtSignedReturnPct(od.limitPrice, od.stopPrice, od.side)} /{" "}
                            {fmtNtd(
                              estimateNetPnl(
                                od.limitPrice,
                                od.stopPrice,
                                od.shares,
                                od.tradeMode === "DAY_TRADE",
                                od.side,
                                od.code
                              )
                            )}
                            )
                          </strong>
                          {od.takeProfitPrice ? (
                            <>
                              {" "}· 目標{" "}
                              <strong className="text-twUp">
                                {od.takeProfitPrice.toFixed(2)} (
                                {fmtSignedReturnPct(od.limitPrice, od.takeProfitPrice, od.side)} /{" "}
                                {fmtNtd(
                                  estimateNetPnl(
                                    od.limitPrice,
                                    od.takeProfitPrice,
                                    od.shares,
                                    od.tradeMode === "DAY_TRADE",
                                    od.side,
                                    od.code
                                  )
                                )}
                                )
                              </strong>
                            </>
                          ) : null}{" "}
                          · 預留(含費) NT${od.reservedCash.toLocaleString()}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleForceFillPendingOrder(od.id)}
                          className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25"
                        >
                          立即轉成交
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCancelPendingOrder(od.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/15 px-2 py-1 text-[11px] text-red-300 hover:bg-red-500/25"
                        >
                          <XCircle className="h-3 w-3" /> 取消刪單
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Section 5: Active Manual Simulated Stock Positions (Swing & Day-Trade) */}
            {evalStocks.length > 0 && (
              <div className="space-y-2.5 pt-2.5 text-xs border-t border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-200">
                    我的模擬持倉中個股（共 {evalStocks.length} 檔 · 支援當沖沖銷、AI 風險加減碼與 5 分 K 棒）：
                  </span>
                  {onRefreshLiveCharts && (
                    <button
                      type="button"
                      disabled={refreshingCharts}
                      onClick={() =>
                        onRefreshLiveCharts(sim.stockPositions.map((p) => p.code))
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3 w-3 ${refreshingCharts ? "animate-spin" : ""}`} />
                      {refreshingCharts ? "更新報價中…" : "刷新即時報價"}
                    </button>
                  )}
                </div>
                {evalStocks.map((ev) => {
                  const isDayTrade = ev.pos.trade_mode === "DAY_TRADE";
                  const isShort = ev.pos.side === "SHORT";
                  const inWatchlist = watchlist.some((w) => w.code === ev.pos.code);
                  const showPosChart = openPosChartId === ev.pos.id;
                  const dBars =
                    liveCharts?.[ev.pos.code] ?? charts[ev.pos.code] ?? adHocBars[ev.pos.code] ?? [];
                  const iBars =
                    intradayCharts[ev.pos.code]?.length
                      ? intradayCharts[ev.pos.code]
                      : dBars.length > 0
                      ? buildSession5mFromDailyBar(dBars[dBars.length - 1], ev.pos.code)
                      : [];
                  const riskBadgeCls =
                    ev.advice.riskLevel === "HIGH"
                      ? "bg-red-500/20 text-red-300 border-red-500/40"
                      : ev.advice.riskLevel === "MEDIUM"
                      ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
                      : "bg-emerald-500/20 text-emerald-300 border-emerald-500/40";
                  return (
                    <div
                      key={ev.pos.id}
                      className={`rounded-xl border p-3 space-y-2 ${
                        isDayTrade
                          ? "border-amber-500/35 bg-panelSoft"
                          : "border-slate-800 bg-panelSoft"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                isDayTrade
                                  ? "bg-amber-500 text-slate-950"
                                  : "bg-red-500/20 text-red-300 border border-red-500/30"
                              }`}
                            >
                              {isDayTrade
                                ? `⚡ 當沖${isShort ? "空單" : "多單"} (稅0.15%)`
                                : "📈 波段多單"}
                            </span>
                            <strong className="text-sm text-slate-100">
                              {ev.pos.code} {ev.pos.name}
                            </strong>
                            <span className="text-slate-400">
                              ({ev.pos.industry} · 總數 <strong className="text-slate-200">{ev.pos.shares}股</strong> · 均價{" "}
                              <strong className="text-slate-200">{ev.pos.entry_price}</strong> · 投入含手續費 NT$
                              {estimateOrderCost(ev.pos.entry_price, ev.pos.shares).toLocaleString()})
                            </span>
                            {ev.pos.lots && ev.pos.lots.length > 1 && (
                              <span className="rounded bg-sky-500/15 border border-sky-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                                合併 {ev.pos.lots.length} 筆分批
                              </span>
                            )}
                          </div>
                          <div className="mt-1 text-[11px] text-slate-300">
                            現價 <strong>{ev.currentPrice.toFixed(2)}</strong>{" "}
                            <span className={`font-semibold ${twColor(ev.dayChangePct)}`}>
                              (日 {ev.dayChangePct >= 0 ? "+" : ""}
                              {(ev.dayChangePct * 100).toFixed(2)}%)
                            </span>{" "}
                            · 停損{" "}
                            <strong className="text-twDown">
                              {ev.pos.current_stop.toFixed(2)} (
                              {fmtNtd(
                                estimateNetPnl(
                                  ev.pos.entry_price,
                                  ev.pos.current_stop,
                                  ev.pos.shares,
                                  isDayTrade,
                                  ev.pos.side ?? "LONG",
                                  ev.pos.code
                                )
                              )}
                              )
                            </strong>
                            {ev.pos.take_profit ? (
                              <>
                                {" "}· 目標{" "}
                                <strong className="text-twUp">
                                  {ev.pos.take_profit.toFixed(2)} (
                                  {fmtNtd(
                                    estimateNetPnl(
                                      ev.pos.entry_price,
                                      ev.pos.take_profit,
                                      ev.pos.shares,
                                      isDayTrade,
                                      ev.pos.side ?? "LONG",
                                      ev.pos.code
                                    )
                                  )}
                                  )
                                </strong>
                              </>
                            ) : null}{" "}
                            · 更新 {ev.latestDate}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className={`text-sm font-bold ${twColor(ev.unrealizedPnl)}`}>
                            {fmtNtd(ev.unrealizedPnl)} ({ev.unrealizedPct >= 0 ? "+" : ""}
                            {(ev.unrealizedPct * 100).toFixed(2)}%)
                          </div>
                          <span
                            className={`inline-block mt-0.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${riskBadgeCls}`}
                          >
                            {ev.actionBadge}
                          </span>
                        </div>
                      </div>

                      <div className="rounded-lg bg-bgDeep/70 px-2.5 py-1.5 text-[11px] text-slate-300">
                        🤖 AI 風險建議：{ev.advice.reason}
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setOpenPosLotsId(openPosLotsId === ev.pos.id ? null : ev.pos.id)
                          }
                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                            openPosLotsId === ev.pos.id
                              ? "border-sky-400 bg-sky-500/20 text-sky-200"
                              : "border-slate-700 text-slate-200 hover:bg-slate-800"
                          }`}
                        >
                          📋 分批明細 ({ev.pos.lots?.length ?? 1}筆)
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setOpenPosChartId(showPosChart ? null : ev.pos.id)
                          }
                          className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                        >
                          {showPosChart ? "收合K棒" : "5分K/日K"}
                        </button>
                        {((!isShort && ev.recommendedStop > ev.pos.current_stop) ||
                          (isShort && ev.recommendedStop < ev.pos.current_stop)) && (
                          <button
                            type="button"
                            onClick={() => handleSimRaiseStop(ev.pos.id, ev.recommendedStop)}
                            className="rounded-lg bg-amber-500/20 border border-amber-500/40 px-2.5 py-1 text-[11px] font-semibold text-amber-300"
                          >
                            移動停損 {ev.recommendedStop.toFixed(2)}
                          </button>
                        )}
                        {isDayTrade && !isShort && (
                          <button
                            type="button"
                            onClick={() => handleConvertDayTradeToSwing(ev.pos.id)}
                            className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] text-sky-300"
                          >
                            轉波段留倉
                          </button>
                        )}
                        {ev.advice.action === "REDUCE" &&
                          ev.advice.reducePct > 0 &&
                          ev.advice.reducePct < 100 &&
                          ev.pos.shares >= 2 && (
                            <button
                              type="button"
                              onClick={() =>
                                handleSimReduceStock(
                                  ev.pos,
                                  ev.advice.reduceShares,
                                  ev.currentPrice,
                                  `AI依風險建議減碼 ${ev.advice.reducePct}%`
                                )
                              }
                              className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
                            >
                              依AI減碼 {ev.advice.reducePct}% ({ev.advice.reduceShares}股)
                            </button>
                          )}
                        {ev.advice.action === "ADD" && ev.advice.addShares > 0 && !isShort && (
                          <button
                            type="button"
                            onClick={() =>
                              handleSimAddStock(ev.pos, ev.advice.addShares, ev.currentPrice)
                            }
                            className="rounded-lg bg-red-500/20 border border-red-500/40 px-2.5 py-1 text-[11px] font-semibold text-red-300"
                          >
                            依AI加碼 +{ev.advice.addShares}股
                          </button>
                        )}
                        {ev.pos.shares >= 2 && (
                          <button
                            type="button"
                            onClick={() => {
                              const defPct =
                                ev.advice.reducePct > 0 && ev.advice.reducePct < 100
                                  ? ev.advice.reducePct
                                  : 50;
                              const aiDefExit = floorTwTick(ev.currentPrice, isEtfCode(ev.pos.code));
                              setExitPanel({
                                posId: ev.pos.id,
                                intent: "REDUCE",
                                priceMode: "AI_LIMIT",
                                limitPrice: String(aiDefExit),
                                reducePct: defPct,
                              });
                            }}
                            className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                          >
                            {marketSession.isIntraday ? "盤中減碼" : "📅 預約減碼"}
                          </button>
                        )}
                        {!inWatchlist && onAddToWatchlist && (
                          <button
                            type="button"
                            onClick={() => onAddToWatchlist(ev.pos.code, ev.pos.name)}
                            className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] text-sky-300"
                          >
                            +自選盯盤
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleSimSetCustomStop(ev.pos)}
                          className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                        >
                          ✏️ 改停損
                        </button>
                        <button
                          type="button"
                          onClick={() => handleArmOcoOrders(ev.pos)}
                          title="掛上 GTC 自動停損＋停利二擇一條件單，盤中/開盤觸價自動平倉"
                          className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25"
                        >
                          🛡️ 掛OCO停損/利
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeletePosition(ev.pos)}
                          title="誤觸下單？刪除此持倉並原額退還現金（不計入勝率）"
                          className="inline-flex items-center gap-1 rounded-lg border border-red-500/35 bg-red-500/10 px-2 py-1 text-[11px] text-red-300 hover:bg-red-500/20"
                        >
                          <Trash2 className="h-3 w-3" /> 刪除誤觸
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const aiDefExit = floorTwTick(ev.currentPrice, isEtfCode(ev.pos.code));
                            setExitPanel({
                              posId: ev.pos.id,
                              intent: "CLOSE",
                              priceMode: "AI_LIMIT",
                              limitPrice: String(aiDefExit),
                              reducePct: 100,
                            });
                          }}
                          className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                            !marketSession.isIntraday
                              ? "bg-indigo-600 text-white hover:bg-indigo-500"
                              : isDayTrade
                              ? "bg-amber-500 text-slate-950 hover:bg-amber-400"
                              : "bg-emerald-600 text-white"
                          }`}
                        >
                          {!marketSession.isIntraday
                            ? `📅 預約${marketSession.nextTradingDate.slice(5)}平倉`
                            : isDayTrade
                            ? "⚡ 盤中沖銷"
                            : isOddLotShares(ev.pos.shares)
                            ? "盤中零股平倉"
                            : "盤中平倉"}
                        </button>
                      </div>

                      {/* Inline Exit / Reduce Order Selector: AI Suggested Limit Price vs Market Price */}
                      {exitPanel && exitPanel.posId === ev.pos.id && (() => {
                        const isReduce = exitPanel.intent === "REDUCE";
                        const targetShares = isReduce
                          ? Math.min(
                              ev.pos.shares,
                              Math.max(1, Math.round((ev.pos.shares * exitPanel.reducePct) / 100))
                            )
                          : ev.pos.shares;
                        const aiExitRef = floorTwTick(ev.currentPrice, isEtfCode(ev.pos.code));
                        const chosenLimitPx =
                          Number(exitPanel.limitPrice) > 0 ? Number(exitPanel.limitPrice) : aiExitRef;
                        return (
                          <div className="rounded-xl border border-indigo-500/40 bg-bgDeep/90 p-3 space-y-2.5 text-xs">
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-indigo-300">
                                {isReduce
                                  ? `📉 ${marketSession.isIntraday ? "盤中減碼" : `預約 ${marketSession.nextTradingDate} 減碼`}：${ev.pos.code} ${ev.pos.name}`
                                  : `💰 ${marketSession.isIntraday ? "盤中平倉" : `預約 ${marketSession.nextTradingDate} 平倉`}：${ev.pos.code} ${ev.pos.name}`}
                              </span>
                              <button
                                type="button"
                                onClick={() => setExitPanel(null)}
                                className="text-[11px] text-slate-400 hover:text-slate-200"
                              >
                                取消
                              </button>
                            </div>

                            {isReduce && (
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                <span className="text-slate-400">減碼比例：</span>
                                {[25, 35, 50, 70].map((pctOpt) => (
                                  <button
                                    key={pctOpt}
                                    type="button"
                                    onClick={() =>
                                      setExitPanel((cur) => (cur ? { ...cur, reducePct: pctOpt } : cur))
                                    }
                                    className={`rounded-lg px-2 py-0.5 font-semibold ${
                                      exitPanel.reducePct === pctOpt
                                        ? "bg-amber-500 text-slate-950"
                                        : "border border-slate-700 bg-panelSoft text-slate-300"
                                    }`}
                                  >
                                    {pctOpt}%
                                  </button>
                                ))}
                                <span className="text-amber-300 font-semibold">
                                  ({targetShares} / {ev.pos.shares} 股)
                                </span>
                              </div>
                            )}

                            {/* Price Mode Toggle: AI Suggested Limit vs Market Price */}
                            <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                              <button
                                type="button"
                                onClick={() =>
                                  setExitPanel((cur) =>
                                    cur
                                      ? {
                                          ...cur,
                                          priceMode: "AI_LIMIT",
                                          limitPrice: cur.limitPrice || String(aiExitRef),
                                        }
                                      : cur
                                  )
                                }
                                className={`rounded-xl border px-2.5 py-2 text-left transition ${
                                  exitPanel.priceMode === "AI_LIMIT"
                                    ? "border-amber-400 bg-amber-500/15 text-amber-200 font-bold"
                                    : "border-slate-700 bg-panelSoft text-slate-300"
                                }`}
                              >
                                <div>🤖 AI 預設股價（限價）</div>
                                <div className="text-[10px] opacity-80 font-normal">
                                  預設 {aiExitRef.toFixed(2)}（可微調目標價）
                                </div>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setExitPanel((cur) => (cur ? { ...cur, priceMode: "MARKET" } : cur))
                                }
                                className={`rounded-xl border px-2.5 py-2 text-left transition ${
                                  exitPanel.priceMode === "MARKET"
                                    ? "border-emerald-400 bg-emerald-500/15 text-emerald-200 font-bold"
                                    : "border-slate-700 bg-panelSoft text-slate-300"
                                }`}
                              >
                                <div>⚡ 市價成交</div>
                                <div className="text-[10px] opacity-80 font-normal">
                                  {marketSession.isIntraday ? "依盤中即時市價/零股價" : "依下營業日真實開盤市價"}
                                </div>
                              </button>
                            </div>

                            {exitPanel.priceMode === "AI_LIMIT" && (
                              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                <label className="text-slate-300">委託限價：</label>
                                <input
                                  type="number"
                                  inputMode="decimal"
                                  step="0.05"
                                  value={exitPanel.limitPrice}
                                  onChange={(e) =>
                                    setExitPanel((cur) =>
                                      cur ? { ...cur, limitPrice: e.target.value } : cur
                                    )
                                  }
                                  onBlur={() => {
                                    const v = Number(exitPanel.limitPrice);
                                    if (v > 0) {
                                      const aligned = floorTwTick(v, isEtfCode(ev.pos.code));
                                      setExitPanel((cur) =>
                                        cur ? { ...cur, limitPrice: String(aligned) } : cur
                                      );
                                    }
                                  }}
                                  className="w-28 rounded-lg border border-slate-700 bg-panelSoft px-2 py-1 text-slate-100"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExitPanel((cur) =>
                                      cur ? { ...cur, limitPrice: String(aiExitRef) } : cur
                                    )
                                  }
                                  className="rounded-lg border border-slate-700 px-2 py-1 text-[10.5px] text-amber-300 hover:bg-slate-800"
                                >
                                  重設 AI 價 ({aiExitRef.toFixed(2)})
                                </button>
                              </div>
                            )}

                            <div className="flex justify-end gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => setExitPanel(null)}
                                className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300 hover:bg-slate-800"
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const limArg =
                                    exitPanel.priceMode === "AI_LIMIT" ? chosenLimitPx : undefined;
                                  if (isReduce) {
                                    handleSimReduceStock(
                                      ev.pos,
                                      targetShares,
                                      ev.currentPrice,
                                      `自訂減碼 ${exitPanel.reducePct}%`,
                                      limArg
                                    );
                                  } else {
                                    handleSimCloseStock(ev.pos, ev.currentPrice, {
                                      limitPrice: limArg,
                                    });
                                  }
                                  setExitPanel(null);
                                }}
                                className="rounded-lg bg-indigo-500 px-4 py-1.5 font-bold text-white hover:bg-indigo-400"
                              >
                                {exitPanel.priceMode === "AI_LIMIT"
                                  ? `確認掛限價 ${chosenLimitPx.toFixed(2)} (${targetShares}股)`
                                  : `確認市價${isReduce ? "減碼" : "平倉"} (${targetShares}股)`}
                              </button>
                            </div>
                          </div>
                        );
                      })()}

                      {openPosLotsId === ev.pos.id && (
                        <div className="rounded-xl border border-slate-700/80 bg-bgDeep/80 p-2.5 space-y-1.5 text-[11px]">
                          <div className="flex items-center justify-between font-semibold text-sky-300">
                            <span>📋 {ev.pos.code} {ev.pos.name} 分批買賣明細（現存 {ev.pos.shares} 股 · 加權均價 {ev.pos.entry_price}）</span>
                          </div>
                          <div className="divide-y divide-slate-800">
                            {(ev.pos.lots && ev.pos.lots.length > 0
                              ? ev.pos.lots
                              : [
                                  {
                                    id: `def-${ev.pos.id}`,
                                    date: ev.pos.entry_date,
                                    time: ev.pos.entry_time,
                                    action: (ev.pos.side === "SHORT" ? "SHORT" : "BUY") as "BUY" | "SHORT",
                                    price: ev.pos.entry_price,
                                    shares: ev.pos.shares,
                                    fee: brokerFee(ev.pos.entry_price * ev.pos.shares),
                                    note: ev.pos.note,
                                  },
                                ]
                            ).map((lot) => {
                              const isOut = lot.action === "SELL" || lot.action === "COVER";
                              const actLbl =
                                lot.action === "SHORT"
                                  ? "放空先賣"
                                  : lot.action === "COVER"
                                  ? "回補買回"
                                  : lot.action === "SELL"
                                  ? "減碼賣出"
                                  : "分批買進";
                              return (
                                <div
                                  key={lot.id}
                                  className="flex flex-wrap items-center justify-between gap-2 py-1.5"
                                >
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-slate-400">
                                      {lot.date}
                                      {lot.time ? ` ${lot.time}` : ""}
                                    </span>
                                    <span
                                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                        isOut
                                          ? "bg-emerald-500/20 text-emerald-300"
                                          : "bg-red-500/20 text-red-300"
                                      }`}
                                    >
                                      {actLbl}
                                    </span>
                                    <span className="font-semibold text-slate-100">
                                      {lot.shares} 股 @ {lot.price.toFixed(2)}
                                    </span>
                                    <span className="text-slate-400">
                                      (含費 NT${Math.round(lot.price * lot.shares + lot.fee).toLocaleString()})
                                    </span>
                                  </div>
                                  {lot.note && (
                                    <span className="text-[10.5px] text-slate-400">{lot.note}</span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {showPosChart && (dBars.length > 0 || iBars.length > 0) && (
                        <KLineChart
                          bars={dBars}
                          intradayBars={iBars}
                          defaultView={isDayTrade && iBars.length > 0 ? "intraday" : "daily"}
                          stopPrice={ev.pos.current_stop}
                          entryPrice={ev.pos.entry_price}
                          targetPrice={ev.pos.take_profit}
                          height={190}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {sim.logs.length > 0 && (
              <div className="border-t border-slate-800 pt-2 text-[11px] text-slate-400 space-y-1">
                <div>我的模擬操盤紀錄（含預約掛單、當沖沖銷與波段平倉）：</div>
                {sim.logs.slice(0, 10).map((lg, idx) => (
                  <div key={idx}>• {lg}</div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
