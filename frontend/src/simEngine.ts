import { isEtfCode } from "./stockLookup";
import { getTaiwanTimeString } from "./timeUtils";
import {
  brokerFee,
  buildClosedTrade,
  ceilTwTick,
  consolidateSimPositions,
  floorTwTick,
  mergeIntoSimPositions,
  nextTaiwanTradingDay,
  sellTax,
  twTickSize,
} from "./paperStore";
import {
  AppSimPortfolio,
  BrokerFeeConfig,
  ChartBar,
  DividendCreditRecord,
  IntradayBar,
  LocalPaperPosition,
  OddLotQuote,
  PendingOrderIntent,
  PendingOrderPriceType,
  PendingOrderTif,
  SettlementEntry,
  SimEquityPoint,
  SimPendingOrder,
  TradeMode,
  TradeSide,
} from "./types";

export const DEFAULT_FEE_CONFIG: BrokerFeeConfig = {
  discount: 0.28,
  minFeeBoard: 1,
  minFeeOdd: 1,
  enableSlippage: false,
  slippageTicks: 1,
};

export function isOddLotShares(shares: number): boolean {
  return shares > 0 && shares % 1000 !== 0;
}

export function calcBrokerFee(
  amount: number,
  shares: number,
  cfg?: BrokerFeeConfig
): number {
  if (amount <= 0) return 0;
  if (!cfg) return brokerFee(amount);
  const minFee = isOddLotShares(shares) ? cfg.minFeeOdd : cfg.minFeeBoard;
  const raw = Math.floor(amount * 0.001425 * cfg.discount);
  return Math.max(minFee, raw);
}

export function addTaiwanTradingDays(fromDateStr: string, tradingDays: number): string {
  let cur = fromDateStr;
  for (let i = 0; i < tradingDays; i++) {
    cur = nextTaiwanTradingDay(cur, false);
  }
  return cur;
}

export interface ResolvedExecutionPrice {
  price: number;
  boardPrice: number;
  isOddLot: boolean;
  source: "BOARD_LIVE" | "TWSE_ODD_LIVE" | "FINMIND_ODD_EOD" | "ESTIMATED_SPREAD";
  sourceLabel: string;
  spreadVsBoard: number;
}

/**
 * Resolves the realistic execution price for whole-lot vs odd-lot (零股) trades.
 * When shares is not a multiple of 1,000, strictly uses odd-lot quotes (live TWSE MIS
 * or FinMind EOD odd-lot price, or explicit ±1 tick spread estimate if unavailable).
 */
export function resolveExecutionQuote(params: {
  code: string;
  shares: number;
  action: "BUY" | "SELL";
  boardPrice: number;
  liveOddQuote?: OddLotQuote;
  snapshotOddQuote?: OddLotQuote;
  feeConfig?: BrokerFeeConfig;
}): ResolvedExecutionPrice {
  const { code, shares, action, boardPrice, liveOddQuote, snapshotOddQuote, feeConfig } = params;
  const isEtf = isEtfCode(code);
  const tick = twTickSize(boardPrice, isEtf);
  const odd = isOddLotShares(shares);

  if (!odd) {
    let px = boardPrice;
    if (feeConfig?.enableSlippage && feeConfig.slippageTicks > 0 && px > 0) {
      const delta = tick * feeConfig.slippageTicks;
      px = action === "BUY" ? ceilTwTick(px + delta, isEtf) : floorTwTick(Math.max(tick, px - delta), isEtf);
    }
    return {
      price: Number(px.toFixed(2)),
      boardPrice: Number(boardPrice.toFixed(2)),
      isOddLot: false,
      source: "BOARD_LIVE",
      sourceLabel: "整張報價",
      spreadVsBoard: Number((px - boardPrice).toFixed(2)),
    };
  }

  // Odd-lot pricing priority: 1) Live TWSE MIS odd-lot -> 2) Snapshot EOD odd-lot -> 3) ±1 tick spread
  if (liveOddQuote && liveOddQuote.price > 0) {
    const px =
      action === "BUY"
        ? liveOddQuote.ask > 0
          ? liveOddQuote.ask
          : liveOddQuote.price
        : liveOddQuote.bid > 0
        ? liveOddQuote.bid
        : liveOddQuote.price;
    return {
      price: Number(px.toFixed(2)),
      boardPrice: Number(boardPrice.toFixed(2)),
      isOddLot: true,
      source: "TWSE_ODD_LIVE",
      sourceLabel: "盤中零股即時價",
      spreadVsBoard: Number((px - boardPrice).toFixed(2)),
    };
  }

  if (snapshotOddQuote && snapshotOddQuote.price > 0) {
    let px = snapshotOddQuote.price;
    if (feeConfig?.enableSlippage && feeConfig.slippageTicks > 0) {
      const delta = tick * feeConfig.slippageTicks;
      px = action === "BUY" ? ceilTwTick(px + delta, isEtf) : floorTwTick(Math.max(tick, px - delta), isEtf);
    }
    return {
      price: Number(px.toFixed(2)),
      boardPrice: Number(boardPrice.toFixed(2)),
      isOddLot: true,
      source: "FINMIND_ODD_EOD",
      sourceLabel: "零股收盤成交價",
      spreadVsBoard: Number((px - boardPrice).toFixed(2)),
    };
  }

  // Fallback: explicit odd-lot spread (±1 tick from board price)
  const estPx =
    action === "BUY"
      ? ceilTwTick(boardPrice + tick, isEtf)
      : floorTwTick(Math.max(tick, boardPrice - tick), isEtf);
  return {
    price: Number(estPx.toFixed(2)),
    boardPrice: Number(boardPrice.toFixed(2)),
    isOddLot: true,
    source: "ESTIMATED_SPREAD",
    sourceLabel: action === "BUY" ? "推估零股買價(+1檔)" : "推估零股賣價(-1檔)",
    spreadVsBoard: Number((estPx - boardPrice).toFixed(2)),
  };
}

/**
 * Computes shares of `positionId` currently locked by pending manual REDUCE/CLOSE orders.
 * Conditional STOP_LOSS/TAKE_PROFIT orders do not double-lock shares.
 */
export function getLockedSharesForPosition(
  pendingOrders: SimPendingOrder[] | undefined,
  positionId: string
): number {
  if (!pendingOrders || !pendingOrders.length) return 0;
  return pendingOrders
    .filter(
      (o) =>
        o.status === "PENDING" &&
        o.positionId === positionId &&
        (o.orderIntent === "REDUCE" || o.orderIntent === "CLOSE")
    )
    .reduce((sum, o) => sum + o.shares, 0);
}

/**
 * Checks whether a Taiwan stock bar was locked at daily limit-up (+9.5%+) or limit-down (-9.5%-).
 */
export function isBarLimitLocked(
  prevClose: number,
  bar: { open: number; high: number; low: number; close: number },
  action: "BUY" | "SELL"
): boolean {
  if (prevClose <= 0) return false;
  if (action === "BUY") {
    // Locked limit-up all day (no sellers)
    const upThreshold = prevClose * 1.095;
    return bar.low >= upThreshold && bar.open >= upThreshold;
  }
  // Locked limit-down all day (no buyers)
  const downThreshold = prevClose * 0.905;
  return bar.high <= downThreshold && bar.open <= downThreshold;
}

export function buildExitPendingOrder(params: {
  pos: LocalPaperPosition;
  intent: "REDUCE" | "CLOSE";
  shares: number;
  priceType: PendingOrderPriceType;
  limitPrice: number;
  targetTradeDate: string;
  tif?: PendingOrderTif;
  note: string;
}): SimPendingOrder {
  const { pos, intent, shares, priceType, limitPrice, targetTradeDate, tif = "ROD", note } = params;
  return {
    id: `ord-exit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString().slice(0, 16).replace("T", " "),
    targetTradeDate,
    code: pos.code,
    name: pos.name,
    industry: pos.industry,
    tradeMode: pos.trade_mode ?? "SWING",
    side: pos.side ?? "LONG",
    orderIntent: intent,
    positionId: pos.id,
    priceType,
    tif,
    isOddLot: isOddLotShares(shares),
    limitPrice: Number(limitPrice.toFixed(2)),
    stopPrice: pos.current_stop,
    takeProfitPrice: pos.take_profit,
    shares,
    reservedCash: 0,
    status: "PENDING",
    note,
  };
}

export function buildOcoExitOrders(params: {
  pos: LocalPaperPosition;
  stopPrice: number;
  takeProfitPrice: number;
  targetTradeDate: string;
}): SimPendingOrder[] {
  const { pos, stopPrice, takeProfitPrice, targetTradeDate } = params;
  const groupId = `oco-${Date.now()}-${pos.code}`;
  const created = new Date().toISOString().slice(0, 16).replace("T", " ");
  const odd = isOddLotShares(pos.shares);
  const out: SimPendingOrder[] = [];
  if (stopPrice > 0) {
    out.push({
      id: `ord-sl-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      createdAt: created,
      targetTradeDate,
      code: pos.code,
      name: pos.name,
      industry: pos.industry,
      tradeMode: pos.trade_mode ?? "SWING",
      side: pos.side ?? "LONG",
      orderIntent: "STOP_LOSS",
      positionId: pos.id,
      ocoGroupId: groupId,
      priceType: "STOP_TRIGGER",
      tif: "GTC",
      isOddLot: odd,
      limitPrice: Number(stopPrice.toFixed(2)),
      stopPrice: Number(stopPrice.toFixed(2)),
      takeProfitPrice: takeProfitPrice > 0 ? Number(takeProfitPrice.toFixed(2)) : undefined,
      shares: pos.shares,
      reservedCash: 0,
      status: "PENDING",
      note: `OCO 自動停損單 (觸價 ${stopPrice.toFixed(2)})`,
    });
  }
  if (takeProfitPrice > 0) {
    out.push({
      id: `ord-tp-${Date.now() + 1}-${Math.random().toString(36).slice(2, 5)}`,
      createdAt: created,
      targetTradeDate,
      code: pos.code,
      name: pos.name,
      industry: pos.industry,
      tradeMode: pos.trade_mode ?? "SWING",
      side: pos.side ?? "LONG",
      orderIntent: "TAKE_PROFIT",
      positionId: pos.id,
      ocoGroupId: groupId,
      priceType: "LIMIT",
      tif: "GTC",
      isOddLot: odd,
      limitPrice: Number(takeProfitPrice.toFixed(2)),
      stopPrice: Number(stopPrice.toFixed(2)),
      takeProfitPrice: Number(takeProfitPrice.toFixed(2)),
      shares: pos.shares,
      reservedCash: 0,
      status: "PENDING",
      note: `OCO 自動停利單 (觸價 ${takeProfitPrice.toFixed(2)})`,
    });
  }
  return out;
}

export interface PreTradeRiskResult {
  passed: boolean;
  warnings: { level: "ERROR" | "WARN" | "OK"; label: string }[];
  riskAmountNtd: number;
  riskPctOfEquity: number;
  positionPctOfEquity: number;
}

export function checkPreTradeRisk(params: {
  code: string;
  industry: string;
  tradeMode: TradeMode;
  side: TradeSide;
  entryPrice: number;
  stopPrice: number;
  shares: number;
  totalEquity: number;
  availableCash: number;
  existingPositions: LocalPaperPosition[];
  feeConfig?: BrokerFeeConfig;
  isDisposition?: boolean;
}): PreTradeRiskResult {
  const {
    code,
    industry,
    tradeMode,
    entryPrice,
    stopPrice,
    shares,
    totalEquity,
    availableCash,
    existingPositions,
    feeConfig,
    isDisposition,
  } = params;
  const warnings: PreTradeRiskResult["warnings"] = [];
  const amt = entryPrice * shares;
  const fee = calcBrokerFee(amt, shares, feeConfig);
  const totalCost = Math.round(amt + fee);
  const riskDist = Math.abs(entryPrice - stopPrice);
  const riskAmountNtd = Math.round(riskDist * shares);
  const eq = Math.max(1, totalEquity);
  const riskPctOfEquity = riskAmountNtd / eq;
  const positionPctOfEquity = amt / eq;

  if (tradeMode === "DAY_TRADE" && isOddLotShares(shares)) {
    warnings.push({
      level: "ERROR",
      label: "台股規定零股不得現股當沖（須為 1,000 股整張倍數）",
    });
  }
  if (totalCost > availableCash) {
    warnings.push({
      level: "ERROR",
      label: `可用現金不足（需 NT$${totalCost.toLocaleString()}，目前 NT$${Math.round(availableCash).toLocaleString()}）`,
    });
  }
  if (isDisposition) {
    warnings.push({
      level: "WARN",
      label: "🚨 處置股警示：須預收款券且分盤撮合，量化規則建議迴避",
    });
  }
  if (riskPctOfEquity > 0.015) {
    warnings.push({
      level: "WARN",
      label: `單筆風險 ${(riskPctOfEquity * 100).toFixed(2)}% > 1.5% 紀律上限（NT$${riskAmountNtd.toLocaleString()}）`,
    });
  }
  if (positionPctOfEquity > 0.3) {
    warnings.push({
      level: "WARN",
      label: `單檔佔比 ${(positionPctOfEquity * 100).toFixed(1)}% > 30% 上限`,
    });
  }
  const uniqueCodes = new Set(existingPositions.map((p) => p.code.toUpperCase()));
  if (!uniqueCodes.has(code.toUpperCase()) && uniqueCodes.size >= 4) {
    warnings.push({
      level: "WARN",
      label: `目前已有 ${uniqueCodes.size} 檔持倉（超過 4 檔分散上限）`,
    });
  }
  const sameIndustryCount = existingPositions.filter(
    (p) => p.industry === industry && p.code.toUpperCase() !== code.toUpperCase()
  ).length;
  if (industry && industry !== "台股" && industry !== "自選觀察" && sameIndustryCount >= 2) {
    warnings.push({
      level: "WARN",
      label: `同產業「${industry}」已持有 ${sameIndustryCount} 檔（超過 2 檔上限）`,
    });
  }
  if (warnings.length === 0) {
    warnings.push({
      level: "OK",
      label: `風控全數通過（單筆風險 ${(riskPctOfEquity * 100).toFixed(2)}% · 單檔佔比 ${(positionPctOfEquity * 100).toFixed(1)}%）`,
    });
  }

  return {
    passed: !warnings.some((w) => w.level === "ERROR"),
    warnings,
    riskAmountNtd,
    riskPctOfEquity,
    positionPctOfEquity,
  };
}

/**
 * Full matching engine for OPEN, REDUCE, CLOSE, STOP_LOSS, TAKE_PROFIT pending orders.
 * Enforces:
 *  - Real trading dates & market bars (never fills future-dated orders early)
 *  - Taiwan ±10% limit-up / limit-down lock protection
 *  - Odd-lot price adjustments when `isOddLot` is true
 *  - ROD expiry refunding reservedCash & unlocking shares
 *  - OCO cancellation of sibling order upon fill
 *  - T+2 settlement queue logging
 */
export function reconcileAllPendingOrders(
  sim: AppSimPortfolio,
  chartsMap: Record<string, ChartBar[]>,
  intradayMap: Record<string, IntradayBar[]>,
  oddLotMap: Record<string, OddLotQuote> = {},
  todayTw?: string,
  isIntraday = false
): { nextSim: AppSimPortfolio; filledEvents: string[] } {
  const pending = sim.pendingOrders ?? [];
  if (!pending.some((o) => o.status === "PENDING")) {
    return { nextSim: sim, filledEvents: [] };
  }

  let changed = false;
  let cash = sim.cash;
  let nextPositions = consolidateSimPositions([...sim.stockPositions]);
  const nextClosed = [...sim.closedTrades];
  const nextLogs = [...sim.logs];
  const nextSettlements: SettlementEntry[] = [...(sim.settlementQueue ?? [])];
  const filledEvents: string[] = [];
  const cancelledOcoGroups = new Set<string>();
  const feeCfg = sim.feeConfig ?? DEFAULT_FEE_CONFIG;

  const nextOrders = pending.map((od) => {
    if (od.status !== "PENDING") return od;
    if (od.ocoGroupId && cancelledOcoGroups.has(od.ocoGroupId)) {
      changed = true;
      return { ...od, status: "CANCELLED" as const };
    }

    const intent: PendingOrderIntent = od.orderIntent ?? "OPEN";
    const priceType: PendingOrderPriceType = od.priceType ?? "LIMIT";
    const tif: PendingOrderTif = od.tif ?? (intent === "STOP_LOSS" || intent === "TAKE_PROFIT" ? "GTC" : "ROD");
    const cleanCode = od.code.trim().toUpperCase();
    const isEtf = isEtfCode(cleanCode);
    const intra = intradayMap[cleanCode];
    const daily = chartsMap[cleanCode];
    const latestIntra = intra && intra.length > 0 ? intra[intra.length - 1] : null;
    const matchedDailyIdx =
      daily && daily.length > 0
        ? daily.findIndex((b) => b.time >= od.targetTradeDate)
        : -1;
    const matchedDaily = matchedDailyIdx >= 0 && daily ? daily[matchedDailyIdx] : null;
    const prevDaily = matchedDailyIdx > 0 && daily ? daily[matchedDailyIdx - 1] : null;

    const useIntra =
      latestIntra !== null &&
      latestIntra.date >= od.targetTradeDate &&
      (!matchedDaily || latestIntra.date <= matchedDaily.time);

    const barDate = useIntra ? latestIntra!.date : matchedDaily?.time ?? "";

    // Check ROD expiry if date has already passed and order never matched on its targetTradeDate
    if (!barDate || barDate < od.targetTradeDate) {
      return od;
    }

    const barOpen = useIntra ? intra![0].open : matchedDaily!.open;
    const barLow = useIntra ? Math.min(...intra!.map((b) => b.low)) : matchedDaily!.low;
    const barHigh = useIntra ? Math.max(...intra!.map((b) => b.high)) : matchedDaily!.high;
    const barClose = useIntra ? latestIntra!.close : matchedDaily!.close;
    const prevClose = prevDaily?.close ?? barOpen;

    // For OPEN orders
    if (intent === "OPEN") {
      const action: "BUY" | "SELL" = od.side === "SHORT" ? "SELL" : "BUY";
      if (isBarLimitLocked(prevClose, { open: barOpen, high: barHigh, low: barLow, close: barClose }, action)) {
        if (tif === "ROD" && (!isIntraday || barDate > od.targetTradeDate)) {
          changed = true;
          cash = Math.round(cash + od.reservedCash);
          nextLogs.unshift(`${barDate} [漲跌停鎖死失效] ${od.code} 預約單未成交，退還圈存 NT$${od.reservedCash.toLocaleString()}`);
          return { ...od, status: "EXPIRED_GAP" as const };
        }
        return od;
      }

      let rawFillPx: number | null = null;
      if (priceType === "MARKET") {
        rawFillPx = barOpen > 0 ? barOpen : barClose;
      } else if (od.side === "LONG") {
        if (barOpen > 0 && barOpen <= od.limitPrice) rawFillPx = barOpen;
        else if (barLow > 0 && barLow <= od.limitPrice) rawFillPx = od.limitPrice;
      } else {
        if (barOpen > 0 && barOpen >= od.limitPrice) rawFillPx = barOpen;
        else if (barHigh > 0 && barHigh >= od.limitPrice) rawFillPx = od.limitPrice;
      }

      if (rawFillPx === null) {
        // Expire ROD order if trading day ended without fill
        const dayEnded = (todayTw && barDate < todayTw) || (todayTw === barDate && !isIntraday);
        if (tif === "ROD" && dayEnded) {
          changed = true;
          cash = Math.round(cash + od.reservedCash);
          nextLogs.unshift(`${barDate} [ROD過期退單] ${od.code} 未觸及限價 ${od.limitPrice}，退還 NT$${od.reservedCash.toLocaleString()}`);
          return { ...od, status: "EXPIRED_GAP" as const };
        }
        return od;
      }

      // Apply odd-lot price resolution if odd-lot order
      const oddInfo = resolveExecutionQuote({
        code: cleanCode,
        shares: od.shares,
        action,
        boardPrice: rawFillPx,
        liveOddQuote: oddLotMap[cleanCode],
        feeConfig: feeCfg,
      });
      const fillPx = oddInfo.isOddLot && priceType === "MARKET" ? oddInfo.price : rawFillPx;

      changed = true;
      const fee = calcBrokerFee(fillPx * od.shares, od.shares, feeCfg);
      const actualCost = fillPx * od.shares + fee;
      cash = Math.round(cash + od.reservedCash - actualCost);

      const plannedRiskDist = Math.max(
        twTickSize(fillPx, isEtf),
        Math.abs(od.limitPrice - od.stopPrice)
      );
      const adjustedStop =
        od.side === "SHORT"
          ? ceilTwTick(fillPx + plannedRiskDist, isEtf)
          : floorTwTick(Math.max(0.01, fillPx - plannedRiskDist), isEtf);
      const adjustedTp =
        od.takeProfitPrice && od.limitPrice > 0
          ? floorTwTick(Math.max(0.01, fillPx * (od.takeProfitPrice / od.limitPrice)), isEtf)
          : od.takeProfitPrice;

      const fillTimeStr = getTaiwanTimeString(new Date(), true);
      const newPos: LocalPaperPosition = {
        id: `pos-${od.id}`,
        code: cleanCode,
        name: od.name,
        industry: od.industry,
        entry_date: barDate,
        entry_time: fillTimeStr,
        entry_price: Number(fillPx.toFixed(2)),
        shares: od.shares,
        initial_shares: od.shares,
        initial_stop: adjustedStop,
        current_stop: adjustedStop,
        take_profit: adjustedTp,
        highest_price: fillPx,
        lowest_price: fillPx,
        partial_exit_done: false,
        breakeven_done: false,
        session: "PRE_OPEN",
        trade_mode: od.tradeMode,
        side: od.side,
        note: od.note,
      };
      nextPositions = mergeIntoSimPositions(nextPositions, newPos);
      nextSettlements.unshift({
        id: `stl-${od.id}`,
        tradeDate: barDate,
        settleDate: addTaiwanTradingDays(barDate, 2),
        code: cleanCode,
        name: od.name,
        direction: "PAY",
        amount: Math.round(actualCost),
        detail: `${oddInfo.isOddLot ? "零股" : "整張"}買進 ${od.shares}股 @ ${fillPx.toFixed(2)}`,
      });
      const modeTag =
        od.tradeMode === "DAY_TRADE"
          ? `當沖${od.side === "SHORT" ? "空單" : "多單"}`
          : oddInfo.isOddLot
          ? "零股波段"
          : "波段多單";
      const logLine = `${barDate} [預約單成交] ${od.code} ${od.name} (${modeTag}) ${od.shares}股 @ ${fillPx.toFixed(2)}`;
      nextLogs.unshift(logLine);
      filledEvents.push(logLine);

      return {
        ...od,
        status: "FILLED" as const,
        execPrice: Number(fillPx.toFixed(2)),
        execTime: latestIntra?.label ?? barDate,
      };
    }

    // For EXIT orders: REDUCE / CLOSE / STOP_LOSS / TAKE_PROFIT
    const posIdx = nextPositions.findIndex(
      (p) => (od.positionId && p.id === od.positionId) || p.code.toUpperCase() === cleanCode
    );
    if (posIdx < 0) {
      changed = true;
      return { ...od, status: "CANCELLED" as const };
    }
    const pos = nextPositions[posIdx];
    const isShort = pos.side === "SHORT";
    const exitAction: "BUY" | "SELL" = isShort ? "BUY" : "SELL";

    if (isBarLimitLocked(prevClose, { open: barOpen, high: barHigh, low: barLow, close: barClose }, exitAction)) {
      return od; // Deferred until unlocked
    }

    let rawExitPx: number | null = null;
    if (priceType === "MARKET") {
      rawExitPx = barOpen > 0 ? barOpen : barClose;
    } else if (intent === "STOP_LOSS") {
      // Triggered when price breaches stop
      if (!isShort && barLow <= od.limitPrice) {
        rawExitPx = barOpen <= od.limitPrice ? barOpen : od.limitPrice;
      } else if (isShort && barHigh >= od.limitPrice) {
        rawExitPx = barOpen >= od.limitPrice ? barOpen : od.limitPrice;
      }
    } else {
      // LIMIT sell / TAKE_PROFIT / REDUCE / CLOSE
      if (!isShort) {
        if (barOpen >= od.limitPrice) rawExitPx = barOpen;
        else if (barHigh >= od.limitPrice) rawExitPx = od.limitPrice;
      } else {
        if (barOpen <= od.limitPrice) rawExitPx = barOpen;
        else if (barLow <= od.limitPrice) rawExitPx = od.limitPrice;
      }
    }

    if (rawExitPx === null) {
      const dayEnded = (todayTw && barDate < todayTw) || (todayTw === barDate && !isIntraday);
      if (tif === "ROD" && dayEnded) {
        changed = true;
        nextLogs.unshift(`${barDate} [ROD賣單過期] ${od.code} 未觸及目標價 ${od.limitPrice}，已自動釋放股數`);
        return { ...od, status: "EXPIRED_GAP" as const };
      }
      return od;
    }

    const qty = Math.min(pos.shares, Math.max(1, od.shares));
    const isFinal = qty >= pos.shares;
    const oddInfo = resolveExecutionQuote({
      code: cleanCode,
      shares: qty,
      action: exitAction,
      boardPrice: rawExitPx,
      liveOddQuote: oddLotMap[cleanCode],
      feeConfig: feeCfg,
    });
    const exitPx = oddInfo.isOddLot && priceType === "MARKET" ? oddInfo.price : rawExitPx;

    changed = true;
    if (od.ocoGroupId) cancelledOcoGroups.add(od.ocoGroupId);

    const isDayTrade = pos.trade_mode === "DAY_TRADE";
    const holdDays =
      daily && daily.length > 0
        ? daily.filter((b) => b.time > pos.entry_date && b.time <= barDate).length
        : isDayTrade
        ? 0
        : 1;
    const reasonCode =
      intent === "STOP_LOSS"
        ? "STOP_LOSS"
        : intent === "TAKE_PROFIT"
        ? "TAKE_PROFIT"
        : isFinal
        ? isDayTrade
          ? "DAYTRADE_OFFSET"
          : "SIM_EXIT"
        : "PARTIAL_EXIT";

    const tr = buildClosedTrade(
      pos,
      barDate,
      exitPx,
      qty,
      holdDays,
      reasonCode,
      isFinal,
      od.note
    );
    tr.is_odd_lot = oddInfo.isOddLot;

    const entryFeePortion = Math.round(
      (calcBrokerFee(pos.entry_price * pos.initial_shares, pos.initial_shares, feeCfg) * qty) /
        Math.max(1, pos.initial_shares)
    );
    const returnedCash = pos.entry_price * qty + entryFeePortion + tr.net_pnl;
    cash = Math.round(cash + returnedCash);

    nextClosed.unshift(tr);
    nextSettlements.unshift({
      id: `stl-${od.id}`,
      tradeDate: barDate,
      settleDate: addTaiwanTradingDays(barDate, 2),
      code: cleanCode,
      name: pos.name,
      direction: "RECEIVE",
      amount: Math.round(exitPx * qty - calcBrokerFee(exitPx * qty, qty, feeCfg) - sellTax(exitPx * qty, isDayTrade, cleanCode)),
      detail: `${oddInfo.isOddLot ? "零股" : "整張"}${isFinal ? "平倉" : "減碼"} ${qty}股 @ ${exitPx.toFixed(2)}`,
    });

    if (isFinal) {
      nextPositions = nextPositions.filter((p) => p.id !== pos.id);
    } else {
      nextPositions = nextPositions.map((p) =>
        p.id === pos.id
          ? {
              ...p,
              shares: p.shares - qty,
              partial_exit_done: true,
              lots: [
                ...(p.lots ?? []),
                {
                  id: `lot-exit-${od.id}`,
                  date: barDate,
                  action: isShort ? "COVER" : "SELL",
                  price: Number(exitPx.toFixed(2)),
                  shares: qty,
                  fee: calcBrokerFee(exitPx * qty, qty, feeCfg),
                  note: od.note,
                },
              ],
            }
          : p
      );
    }

    const intentLabel =
      intent === "STOP_LOSS"
        ? "OCO停損成交"
        : intent === "TAKE_PROFIT"
        ? "OCO停利成交"
        : isFinal
        ? "預約平倉成交"
        : "預約減碼成交";
    const logLine = `${barDate} [${intentLabel}] ${pos.code} ${pos.name} ${qty}股 @ ${exitPx.toFixed(2)} (淨損益 ${tr.net_pnl >= 0 ? "+" : ""}NT$${tr.net_pnl.toLocaleString()})`;
    nextLogs.unshift(logLine);
    filledEvents.push(logLine);

    return {
      ...od,
      status: "FILLED" as const,
      execPrice: Number(exitPx.toFixed(2)),
      execTime: latestIntra?.label ?? barDate,
    };
  });

  if (!changed) return { nextSim: sim, filledEvents: [] };

  // Second pass: cancel any remaining OCO siblings created before the filled leg in the array
  const finalOrders = nextOrders.map((o) =>
    o.status === "PENDING" && o.ocoGroupId && cancelledOcoGroups.has(o.ocoGroupId)
      ? { ...o, status: "CANCELLED" as const }
      : o
  );

  return {
    nextSim: {
      ...sim,
      cash,
      stockPositions: nextPositions,
      pendingOrders: finalOrders.slice(0, 80),
      closedTrades: nextClosed,
      settlementQueue: nextSettlements.slice(0, 60),
      logs: nextLogs.slice(0, 80),
    },
    filledEvents,
  };
}

/**
 * Upserts a daily equity snapshot into `sim.equityHistory` and calculates rolling drawdown.
 */
export function recordDailyEquityPoint(
  sim: AppSimPortfolio,
  date: string,
  equity: number,
  marketValue: number,
  benchmarkClose?: number
): AppSimPortfolio {
  if (!date || equity <= 0) return sim;
  const hist = [...(sim.equityHistory ?? [])];
  const prevPeak = hist.reduce((m, p) => Math.max(m, p.equity), sim.initialCapital);
  const peak = Math.max(prevPeak, equity);
  const dd = peak > 0 ? Math.max(0, (peak - equity) / peak) : 0;
  const pt: SimEquityPoint = {
    date,
    equity: Math.round(equity),
    cash: Math.round(sim.cash),
    marketValue: Math.round(marketValue),
    drawdown: Number(dd.toFixed(4)),
    benchmarkClose,
  };
  const idx = hist.findIndex((p) => p.date === date);
  if (idx >= 0) {
    if (
      Math.abs(hist[idx].equity - pt.equity) < 2 &&
      Math.abs(hist[idx].marketValue - pt.marketValue) < 2
    ) {
      return sim;
    }
    hist[idx] = pt;
  } else {
    hist.push(pt);
    hist.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }
  return { ...sim, equityHistory: hist.slice(-365) };
}

/**
 * Credits cash dividends to `sim.cash` for any held stock/ETF crossing an ex-dividend date.
 */
export function applyDividendCredit(
  sim: AppSimPortfolio,
  credit: Omit<DividendCreditRecord, "id" | "totalCash">
): { nextSim: AppSimPortfolio; credited: boolean } {
  const existing = sim.dividendCredits ?? [];
  const dup = existing.some((d) => d.code === credit.code && d.exDate === credit.exDate);
  if (dup || credit.shares <= 0 || credit.cashPerShare <= 0) {
    return { nextSim: sim, credited: false };
  }
  const totalCash = Math.round(credit.shares * credit.cashPerShare);
  if (totalCash <= 0) return { nextSim: sim, credited: false };
  const rec: DividendCreditRecord = {
    ...credit,
    id: `div-${credit.code}-${credit.exDate}`,
    totalCash,
  };
  return {
    nextSim: {
      ...sim,
      cash: Math.round(sim.cash + totalCash),
      dividendCredits: [rec, ...existing].slice(0, 100),
      logs: [
        `${credit.exDate} [除息入帳] ${credit.code} ${credit.name} ${credit.shares}股 × NT$${credit.cashPerShare} = +NT$${totalCash.toLocaleString()}`,
        ...sim.logs,
      ].slice(0, 80),
    },
    credited: true,
  };
}
