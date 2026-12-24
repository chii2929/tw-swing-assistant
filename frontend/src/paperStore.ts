import {
  AiDayTradeSimState,
  AppSimPortfolio,
  Candidate,
  ChartBar,
  ETFPlan,
  IntradayBar,
  LocalPaperPosition,
  PositionLot,
  SimPendingOrder,
  SurgeRadarItem,
  TradeMode,
  TradeRecord,
  TradeSide,
  TradeStats,
  UserBudgetSettings,
} from "./types";
import { isEtfCode, isInverseEtf } from "./stockLookup";
import { getTaiwanTimeString } from "./timeUtils";

const DB_NAME = "tw_swing_paper_db";
const DB_VERSION = 1;

export const DEFAULT_AI_DAY_TRADE_SIM: AiDayTradeSimState = {
  accountId: "ai-default",
  accountName: "AI 主模擬帳本（5分K雙軌）",
  strategyMode: "BOTH",
  enabled: false,
  initialCapital: 100000,
  cash: 100000,
  positions: [],
  closedTrades: [],
  logs: [],
};

export const DEFAULT_USER_SETTINGS: UserBudgetSettings = {
  existingCashBudget: 40000,
  monthlyNewBudget: 5000,
  allocatedForwardBudget: 40000,
  held006208Shares: 0,
  avgCost006208: 223.25,
  held00631LShares: 0,
  avgCost00631L: 29.02,
  allocationMode: "AI_AUTO",
  customWeight00631L: 0.15,
  customWeightSwing: 0.50,
};

export interface PaperPortfolioData {
  positions: LocalPaperPosition[];
  closedTrades: TradeRecord[];
  settings?: UserBudgetSettings;
  ledger?: import("./ledger").LedgerEntry[];
  watchlist?: import("./aiDoctor").WatchStockItem[];
  hiddenWatchlistIds?: string[];
  appSim?: AppSimPortfolio;
  simAccounts?: AppSimPortfolio[];
  activeSimAccountId?: string;
  aiDayTradeSim?: AiDayTradeSimState;
  aiDayTradeAccounts?: AiDayTradeSimState[];
  activeAiDayTradeAccountId?: string;
  aiCapitalTopUp?: number;
  radarOrder?: string[];
  radarHiddenCodes?: string[];
  cloudStopAlerted?: string[];
  updatedAt?: string;
  googleClientId?: string;
  finmindToken?: string;
  geminiApiKey?: string;
  telegramBotToken?: string;
  telegramChatId?: string;
  intradayProxyUrl?: string;
  fugleApiKey?: string;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("kv")) {
        db.createObjectStore("kv");
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadPaperPortfolio(): Promise<PaperPortfolioData> {
  try {
    const db = await openDB();
    return await new Promise((resolve) => {
      const tx = db.transaction("kv", "readonly");
      const req = tx.objectStore("kv").get("portfolio");
      req.onsuccess = () =>
        resolve(req.result || { positions: [], closedTrades: [] });
      req.onerror = () => resolve({ positions: [], closedTrades: [] });
    });
  } catch {
    return { positions: [], closedTrades: [] };
  }
}

export async function savePaperPortfolio(data: PaperPortfolioData): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put(data, "portfolio");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function twTickSize(price: number, isEtf = false): number {
  if (isEtf) {
    return price < 50 ? 0.01 : 0.05;
  }
  if (price < 10) return 0.01;
  if (price < 50) return 0.05;
  if (price < 100) return 0.1;
  if (price < 500) return 0.5;
  if (price < 1000) return 1.0;
  return 5.0;
}

export function floorTwTick(price: number, isEtf = false): number {
  if (price <= 0) return 0;
  const tick = twTickSize(price, isEtf);
  return Number((Math.floor((price + 1e-9) / tick) * tick).toFixed(2));
}

export function ceilTwTick(price: number, isEtf = false): number {
  if (price <= 0) return 0;
  const tick = twTickSize(price, isEtf);
  return Number((Math.ceil((price - 1e-9) / tick) * tick).toFixed(2));
}

// Known TWSE holidays (2026-2027) so after-hours orders land on the exact next business day
const TWSE_HOLIDAYS = new Set([
  "2026-01-01",
  "2026-02-16",
  "2026-02-17",
  "2026-02-18",
  "2026-02-19",
  "2026-02-20",
  "2026-02-27",
  "2026-04-03",
  "2026-04-06",
  "2026-05-01",
  "2026-06-19",
  "2026-09-25",
  "2026-10-09",
  "2026-12-25",
  "2027-01-01",
]);

function isTwTradingWeekday(dateStr: string): boolean {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  return !TWSE_HOLIDAYS.has(dateStr);
}

export function nextTaiwanTradingDay(fromDateStr: string, includeSameDay = false): string {
  const [y, m, d] = fromDateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (!includeSameDay) {
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  for (let i = 0; i < 20; i++) {
    const cand = dt.toISOString().slice(0, 10);
    if (isTwTradingWeekday(cand)) return cand;
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return dt.toISOString().slice(0, 10);
}

export interface TaiwanMarketSession {
  phase: "PRE_MARKET" | "INTRADAY" | "AFTER_HOURS";
  isIntraday: boolean;
  todayTw: string;
  timeTw: string;
  minutesTw: number;
  nextTradingDate: string;
  label: string;
}

export function getTaiwanMarketSession(now: Date = new Date()): TaiwanMarketSession {
  // Convert to UTC+8 (Asia/Taipei) deterministically
  const twMs = now.getTime() + 8 * 3600 * 1000;
  const tw = new Date(twMs);
  const todayTw = tw.toISOString().slice(0, 10);
  const hh = tw.getUTCHours();
  const mm = tw.getUTCMinutes();
  const timeTw = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  const minutesTw = hh * 60 + mm;
  const isTradingDay = isTwTradingWeekday(todayTw);

  if (isTradingDay && minutesTw < 9 * 60) {
    return {
      phase: "PRE_MARKET",
      isIntraday: false,
      todayTw,
      timeTw,
      minutesTw,
      nextTradingDate: todayTw,
      label: `🌅 盤前預約時段 (${timeTw}) · 將掛今日 (${todayTw}) 開盤/盤中委託單`,
    };
  }
  if (isTradingDay && minutesTw >= 9 * 60 && minutesTw <= 13 * 60 + 30) {
    return {
      phase: "INTRADAY",
      isIntraday: true,
      todayTw,
      timeTw,
      minutesTw,
      nextTradingDate: todayTw,
      label: `🟢 盤中交易中 (${timeTw}) · 可即時模擬成交`,
    };
  }
  const nextDt = nextTaiwanTradingDay(todayTw, false);
  return {
    phase: "AFTER_HOURS",
    isIntraday: false,
    todayTw,
    timeTw,
    minutesTw,
    nextTradingDate: nextDt,
    label: `🌙 盤後／休市 (${timeTw}) · 自動預約下一營業日 (${nextDt}) 委託單`,
  };
}

// Exact Taiwan fee/tax rules (Cathay 2.8折 = 0.399‰, 無條件捨去 min NT$1; Day-trade stock tax 0.15%; ETF tax 0.10%)
export const DAY_TRADE_LOT_SIZE = 1000;

export function brokerFee(amount: number): number {
  if (amount <= 0) return 0;
  return Math.max(1, Math.floor(amount * 0.001425 * 0.28));
}

export function sellTax(amount: number, isDayTrade = false, code = ""): number {
  if (amount <= 0) return 0;
  const rate = isEtfCode(code) ? 0.001 : isDayTrade ? 0.0015 : 0.003;
  return Math.floor(amount * rate);
}

export function suggestShares(
  capital: number,
  entry: number,
  stop: number,
  isDayTrade = false
): number {
  const riskDist = Math.abs(entry - stop);
  if (entry <= 0 || stop <= 0 || riskDist <= 1e-6 || capital < entry) return 0;
  if (isDayTrade) {
    // Taiwan TWSE/TPEX regulation: Day-trading MUST be in whole lots (1 張 = 1,000 shares); odd lots cannot day-trade!
    const oneLotCost = entry * DAY_TRADE_LOT_SIZE + brokerFee(entry * DAY_TRADE_LOT_SIZE);
    if (capital < oneLotCost) return 0;
    const byRiskLots = Math.floor((capital * 0.015) / (riskDist * DAY_TRADE_LOT_SIZE));
    const byCapLots = Math.floor(capital / oneLotCost);
    const lots = Math.max(1, Math.min(Math.max(1, byRiskLots), byCapLots));
    return lots * DAY_TRADE_LOT_SIZE;
  }
  const byRisk = Math.floor((capital * 0.015) / riskDist);
  const byCap = Math.floor((capital * 0.3) / entry);
  return Math.max(1, Math.min(Math.max(1, byRisk), Math.max(1, byCap)));
}

export function fmtSignedReturnPct(
  entryPrice: number,
  targetPrice: number,
  side: TradeSide = "LONG"
): string {
  if (!entryPrice || entryPrice <= 0 || !targetPrice || targetPrice <= 0) return "0.0%";
  const ret =
    side === "SHORT"
      ? (entryPrice - targetPrice) / entryPrice
      : (targetPrice - entryPrice) / entryPrice;
  const pct = ret * 100;
  return `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

export function estimateOrderCost(entryPrice: number, shares: number): number {
  if (entryPrice <= 0 || shares <= 0) return 0;
  const amt = entryPrice * shares;
  return Math.round(amt + brokerFee(amt));
}

export function estimateNetPnl(
  entryPrice: number,
  exitPrice: number,
  shares: number,
  isDayTrade = false,
  side: TradeSide = "LONG",
  code = ""
): number {
  if (entryPrice <= 0 || exitPrice <= 0 || shares <= 0) return 0;
  const buyAmt = (side === "SHORT" ? exitPrice : entryPrice) * shares;
  const sellAmt = (side === "SHORT" ? entryPrice : exitPrice) * shares;
  return Math.round(
    sellAmt -
      buyAmt -
      brokerFee(buyAmt) -
      brokerFee(sellAmt) -
      sellTax(sellAmt, isDayTrade, code)
  );
}

export function buildClosedTrade(
  pos: LocalPaperPosition,
  exitDate: string,
  exitPrice: number,
  closedShares: number,
  holdDays: number,
  reason: string,
  isFinal: boolean,
  note?: string,
  exitTime?: string
): TradeRecord {
  const isDayTrade = pos.trade_mode === "DAY_TRADE";
  const side: TradeSide = pos.side ?? "LONG";
  const totalEntryFee = brokerFee(pos.entry_price * pos.initial_shares);
  const priorClosed = pos.initial_shares - pos.shares;
  const entryFee = isFinal
    ? totalEntryFee -
      (priorClosed > 0
        ? Math.round((totalEntryFee * priorClosed) / pos.initial_shares)
        : 0)
    : Math.round((totalEntryFee * closedShares) / pos.initial_shares);

  const exitAmt = exitPrice * closedShares;
  const exitFee = brokerFee(exitAmt);
  const sellLegAmt = (side === "SHORT" ? pos.entry_price : exitPrice) * closedShares;
  const tax = sellTax(sellLegAmt, isDayTrade, pos.code);
  const gross =
    side === "SHORT"
      ? (pos.entry_price - exitPrice) * closedShares
      : (exitPrice - pos.entry_price) * closedShares;
  const net = gross - entryFee - exitFee - tax;
  const riskUnit = Math.abs(pos.entry_price - pos.initial_stop);
  const rMult = riskUnit > 0 ? net / (riskUnit * closedShares) : null;

  return {
    code: pos.code,
    name: pos.name,
    entry_date: pos.entry_date,
    entry_time: pos.entry_time,
    exit_date: exitDate,
    exit_time: exitTime ?? getTaiwanTimeString(new Date(), true),
    entry_price: pos.entry_price,
    exit_price: exitPrice,
    shares: closedShares,
    gross_pnl: Math.round(gross),
    buy_fee: side === "SHORT" ? exitFee : entryFee,
    sell_fee: side === "SHORT" ? entryFee : exitFee,
    tax,
    net_pnl: Math.round(net),
    r_multiple: rMult !== null ? Number(rMult.toFixed(2)) : null,
    hold_days: isDayTrade ? 0 : holdDays,
    exit_reason: reason,
    note: note ?? pos.note,
    trade_mode: pos.trade_mode ?? "SWING",
    side,
  };
}

export interface MarketRiskContext {
  bear?: boolean;
  globalRegime?: "BULLISH" | "NEUTRAL" | "CAUTION" | "INCOMPLETE";
}

export interface PositionRiskAdvice {
  action: "HOLD" | "ADD" | "REDUCE" | "EXIT";
  riskLevel: "LOW" | "MEDIUM" | "HIGH";
  reducePct: number; // 0..100
  reduceShares: number;
  addShares: number;
  reason: string;
}

export interface EvaluatedPosition {
  pos: LocalPaperPosition;
  currentPrice: number;
  prevClose: number;
  dayChangePct: number;
  latestDate: string;
  unrealizedPnl: number;
  unrealizedPct: number;
  holdDays: number;
  recommendedStop: number;
  distanceToStopPct: number;
  actionBadge: string;
  actionTone: "danger" | "warn" | "good" | "neutral";
  advice: PositionRiskAdvice;
}

export function evaluatePaperPosition(
  pos: LocalPaperPosition,
  bars?: ChartBar[],
  marketCtx?: MarketRiskContext
): EvaluatedPosition {
  const isDayTrade = pos.trade_mode === "DAY_TRADE";
  const isShort = pos.side === "SHORT";
  const isInverse = isInverseEtf(pos.code, pos.name);
  const isEtf = isEtfCode(pos.code);
  const latest = bars && bars.length > 0 ? bars[bars.length - 1] : null;
  const prevBar = bars && bars.length >= 2 ? bars[bars.length - 2] : null;
  const hasNewBar = latest !== null && latest.time >= pos.entry_date;
  const currentPrice = latest ? latest.close : pos.entry_price;
  const prevClose = prevBar ? prevBar.close : pos.entry_price;
  const dayChangePct = prevClose > 0 ? currentPrice / prevClose - 1 : 0;
  const latestDate = latest ? latest.time : pos.entry_date;

  const holdDays = bars
    ? bars.filter((b) => b.time > pos.entry_date).length
    : 0;
  const postEntryBars = bars ? bars.filter((b) => b.time > pos.entry_date) : [];
  const peakHigh =
    postEntryBars.length > 0
      ? Math.max(pos.highest_price, ...postEntryBars.map((b) => b.high))
      : Math.max(pos.highest_price, currentPrice);
  const troughLow =
    postEntryBars.length > 0
      ? Math.min(pos.lowest_price ?? pos.entry_price, ...postEntryBars.map((b) => b.low))
      : Math.min(pos.lowest_price ?? pos.entry_price, currentPrice);

  let recStop = pos.current_stop;
  const riskUnit = Math.abs(pos.entry_price - pos.initial_stop);
  if (!isShort) {
    if (isInverse) {
      const invProfit = pos.entry_price > 0 ? currentPrice / pos.entry_price - 1 : 0;
      if (invProfit >= 0.03) {
        recStop = Math.max(recStop, floorTwTick(pos.entry_price * 1.003, true));
        if (latest?.ma10) {
          recStop = Math.max(recStop, floorTwTick(latest.ma10, true));
        }
      }
      const peakProfit = Math.max(currentPrice, peakHigh) / pos.entry_price - 1;
      if (peakProfit >= 0.08) {
        recStop = Math.max(recStop, floorTwTick(peakHigh * 0.96, true));
      }
    } else {
      if (riskUnit > 0 && currentPrice - pos.entry_price >= riskUnit) {
        recStop = Math.max(recStop, floorTwTick(pos.entry_price * (isDayTrade ? 1.004 : 1.01), isEtf));
      }
      const peakProfit = Math.max(currentPrice, peakHigh) / pos.entry_price - 1;
      if (peakProfit > (isDayTrade ? 0.045 : 0.3)) {
        const trailHigh = peakHigh * (isDayTrade ? 0.985 : 0.93);
        const ma5 = latest?.ma5 ?? trailHigh;
        recStop = Math.max(recStop, floorTwTick(isDayTrade ? trailHigh : Math.max(ma5, trailHigh), isEtf));
      }
    }
  } else {
    if (riskUnit > 0 && pos.entry_price - currentPrice >= riskUnit) {
      recStop = Math.min(recStop, Number((pos.entry_price * 0.996).toFixed(2)));
    }
  }

  const profitPct =
    pos.entry_price > 0
      ? isShort
        ? (pos.entry_price - currentPrice) / pos.entry_price
        : currentPrice / pos.entry_price - 1
      : 0;
  const distanceToStopPct =
    currentPrice > 0
      ? isShort
        ? (pos.current_stop - currentPrice) / currentPrice
        : (currentPrice - pos.current_stop) / currentPrice
      : 0;
  const isBear = Boolean(marketCtx?.bear);
  const isCaution = marketCtx?.globalRegime === "CAUTION";
  const belowMa5 =
    latest?.ma5 !== null && latest?.ma5 !== undefined && currentPrice < latest.ma5;
  const belowMa10 =
    latest?.ma10 !== null && latest?.ma10 !== undefined && currentPrice < latest.ma10;
  const belowMa20 =
    latest?.ma20 !== null && latest?.ma20 !== undefined && currentPrice < latest.ma20;
  const pullbackFromPeak = peakHigh > 0 ? (peakHigh - currentPrice) / peakHigh : 0;

  let actionBadge = isDayTrade
    ? "⚡ 當沖監控中"
    : isInverse
    ? isBear
      ? "🛡️ 反一空頭順風續抱"
      : "⚠️ 反一大盤偏多逆風"
    : "續抱監控中";
  let actionTone: EvaluatedPosition["actionTone"] = "neutral";
  let advice: PositionRiskAdvice = {
    action: "HOLD",
    riskLevel: isInverse ? (isBear ? "LOW" : "HIGH") : isBear || isCaution ? "MEDIUM" : "LOW",
    reducePct: 0,
    reduceShares: 0,
    addShares: 0,
    reason: isDayTrade
      ? `當沖${isShort ? "空單" : "多單"}監控中（證交稅減半 0.15%），請留意停損與 13:25 前收盤沖銷。`
      : isInverse
      ? isBear
        ? "大盤處於空頭格局對反向 ETF 順風，嚴守 MA10/停損線保護利潤（留意反一無須長抱耗損）。"
        : "大盤目前為多頭，持有反向 ETF 易承受逆風與期貨轉倉耗損，建議逢反彈出場。"
      : "趨勢與停損距離健康，維持原部位續抱觀察。",
  };

  const calcReduceShares = (pct: number) => {
    if (pct >= 100) return pos.shares;
    if (pct <= 0 || pos.shares <= 0) return 0;
    return Math.min(pos.shares, Math.max(1, Math.round((pos.shares * pct) / 100)));
  };

  // Fix same-day stop false-positive: on entry day itself, daily bar's low/high includes pre-entry ticks!
  // Only use full-bar low/high for strictly post-entry trading days (`latest.time > pos.entry_date`).
  const isStrictlyAfterEntryDay = latest !== null && latest.time > pos.entry_date;
  const checkLow = isStrictlyAfterEntryDay && latest ? Math.min(latest.low, currentPrice) : currentPrice;
  const checkHigh = isStrictlyAfterEntryDay && latest ? Math.max(latest.high, currentPrice) : currentPrice;
  const stopBreached = isShort ? checkHigh >= pos.current_stop : checkLow <= pos.current_stop;

  if (stopBreached) {
    actionBadge = "🔴 觸及停損！建議全數出場 (100%)";
    actionTone = "danger";
    advice = {
      action: "EXIT",
      riskLevel: "HIGH",
      reducePct: 100,
      reduceShares: pos.shares,
      addShares: 0,
      reason: isShort
        ? `盤中高點 ${checkHigh.toFixed(2)} 已突破空單停損線 ${pos.current_stop.toFixed(2)}，請立即回補出場！`
        : `盤中低點 ${checkLow.toFixed(2)} 已跌破停損線 ${pos.current_stop.toFixed(2)}，嚴守紀律全數出場保護本金。`,
    };
  } else if (isDayTrade) {
    const sess = getTaiwanMarketSession();
    const hitTp =
      pos.take_profit !== undefined &&
      pos.take_profit > 0 &&
      (isShort ? currentPrice <= pos.take_profit : currentPrice >= pos.take_profit);
    if (hitTp || profitPct >= 0.035) {
      actionBadge = `🎯 當沖達停利目標 (+${(profitPct * 100).toFixed(1)}%)！建議沖銷落袋`;
      actionTone = "good";
      advice = {
        action: "EXIT",
        riskLevel: "LOW",
        reducePct: 100,
        reduceShares: pos.shares,
        addShares: 0,
        reason: `當沖獲利已達 +${(profitPct * 100).toFixed(1)}%，建議分批或全數當沖沖銷鎖定利潤（享 0.15% 減半證交稅）。`,
      };
    } else if (holdDays >= 1 || (sess.isIntraday && sess.minutesTw >= 13 * 60 + 15)) {
      actionBadge = "⏰ 當沖尾盤提醒（13:25 前沖銷或轉波段）";
      actionTone = "warn";
      advice = {
        action: "EXIT",
        riskLevel: "MEDIUM",
        reducePct: 100,
        reduceShares: pos.shares,
        addShares: 0,
        reason: "現股當沖應於當日 13:25 收盤前完成反向沖銷，避免留倉交割違約或隔日跳空風險。",
      };
    }
  } else if (isInverse) {
    // Dedicated Inverse ETF (e.g., 00632R) wave rules — backtested PF=2.01 in bear markets
    if (!isBear && belowMa10) {
      actionBadge = "🔴 大盤轉多且反一破 10MA（建議全數出場）";
      actionTone = "danger";
      advice = {
        action: "EXIT",
        riskLevel: "HIGH",
        reducePct: 100,
        reduceShares: pos.shares,
        addShares: 0,
        reason: "大盤已脫離空頭保護期且反一跌破 10MA，續抱將承受趨勢逆風與期貨轉倉耗損，建議全數出場。",
      };
    } else if (!isBear) {
      const pct = 70;
      actionBadge = `🟠 大盤偏多逆風（反一建議減碼 ${pct}%）`;
      actionTone = "warn";
      advice = {
        action: "REDUCE",
        riskLevel: "HIGH",
        reducePct: pct,
        reduceShares: calcReduceShares(pct),
        addShares: 0,
        reason: "大盤目前非空頭格局，反向 ETF 長期勝率偏低，建議先減碼 70% 並緊守移動停損。",
      };
    } else if (profitPct >= 0.12) {
      const pct = 70;
      actionBadge = `🔥 反一獲利 +${(profitPct * 100).toFixed(1)}% 達超額恐慌區（建議減碼 ${pct}%）`;
      actionTone = "good";
      advice = {
        action: "REDUCE",
        riskLevel: "LOW",
        reducePct: pct,
        reduceShares: calcReduceShares(pct),
        addShares: 0,
        reason: `空頭反一波段獲利已逾 +12%，大盤急跌後常伴隨暴力反彈，建議先減碼 ${pct}% 鎖利並上移停損至 ${recStop.toFixed(2)}。`,
      };
    } else if (profitPct >= 0.08) {
      const pct = 50;
      actionBadge = `🎯 反一達 +8% 目標（建議先減碼 ${pct}% 鎖利）`;
      actionTone = "good";
      advice = {
        action: "REDUCE",
        riskLevel: "LOW",
        reducePct: pct,
        reduceShares: calcReduceShares(pct),
        addShares: 0,
        reason: `反一波段合理目標為 +8%（非個股 +20%），建議先落袋 ${pct}%，餘倉改以 10MA / ${recStop.toFixed(2)} 移動防守。`,
      };
    } else if (holdDays >= 6 && profitPct < 0.015) {
      actionBadge = `⚠️ 反一持有 ${holdDays} 日未發動（防耗損建議退場）`;
      actionTone = "warn";
      advice = {
        action: "EXIT",
        riskLevel: "MEDIUM",
        reducePct: 100,
        reduceShares: pos.shares,
        addShares: 0,
        reason: "反向 ETF 具備每日重設與期貨轉倉耗損，持有滿 6 日未達 +1.5% 建議收回現金避免盤整磨損。",
      };
    } else if (profitPct >= 0.03 && belowMa10) {
      const pct = 60;
      actionBadge = `🟡 反一獲利破 10MA（建議減碼 ${pct}% 鎖利）`;
      actionTone = "warn";
      advice = {
        action: "REDUCE",
        riskLevel: "MEDIUM",
        reducePct: pct,
        reduceShares: calcReduceShares(pct),
        addShares: 0,
        reason: `空頭反彈速度極快，反一跌破 10MA 建議先減碼 ${pct}% 鎖住獲利。`,
      };
    } else if (recStop > pos.current_stop) {
      actionBadge = `🛡️ 反一達 +3% 保本區（可上移停損至 ${recStop.toFixed(2)}）`;
      actionTone = "good";
      advice = {
        action: "HOLD",
        riskLevel: "LOW",
        reducePct: 0,
        reduceShares: 0,
        addShares: 0,
        reason: `獲利已達 +3% 以上，建議將停損上移至 ${recStop.toFixed(2)} 確保不虧損。`,
      };
    }
  } else if (holdDays >= 7 && profitPct < 0.03) {
    const pct = profitPct < -0.02 || isBear ? 100 : 60;
    actionBadge = `⚠️ 持有滿 ${holdDays} 日動能不足（AI 建議減碼 ${pct}%）`;
    actionTone = "warn";
    advice = {
      action: pct === 100 ? "EXIT" : "REDUCE",
      riskLevel: pct === 100 ? "HIGH" : "MEDIUM",
      reducePct: pct,
      reduceShares: calcReduceShares(pct),
      addShares: 0,
      reason: `持有 ${holdDays} 個交易日獲利僅 ${(profitPct * 100).toFixed(1)}% 未達 3%，資金效率偏低，建議減碼 ${pct}% 釋放資金。`,
    };
  } else if (belowMa20 && profitPct < 0.05) {
    const pct = isBear || distanceToStopPct < 0.03 ? 70 : 50;
    actionBadge = `🟠 跌破月線 20MA（AI 建議減碼 ${pct}%）`;
    actionTone = "warn";
    advice = {
      action: "REDUCE",
      riskLevel: "HIGH",
      reducePct: pct,
      reduceShares: calcReduceShares(pct),
      addShares: 0,
      reason: `收盤跌破 20MA 且獲利緩衝有限（距停損 ${(distanceToStopPct * 100).toFixed(1)}%），先減碼 ${pct}% 降低回撤風險。`,
    };
  } else if (profitPct >= 0.08 && belowMa10) {
    // Dynamic risk-based reduction instead of fixed 50%
    let riskPts = 0;
    if (isBear) riskPts += 2;
    if (isCaution) riskPts += 1;
    if (belowMa20) riskPts += 2;
    if (pullbackFromPeak >= 0.06) riskPts += 1;
    if (profitPct >= 0.22) riskPts += 1;
    if (dayChangePct <= -0.03) riskPts += 1;

    const pct =
      riskPts >= 5 ? 70 : riskPts >= 3 ? 50 : riskPts >= 2 ? 40 : 25;
    const riskLevel: PositionRiskAdvice["riskLevel"] =
      riskPts >= 4 ? "HIGH" : riskPts >= 2 ? "MEDIUM" : "LOW";
    actionBadge = `🟡 獲利 ${(profitPct * 100).toFixed(1)}% 跌破10MA（AI 建議減碼 ${pct}%）`;
    actionTone = "warn";
    advice = {
      action: "REDUCE",
      riskLevel,
      reducePct: pct,
      reduceShares: calcReduceShares(pct),
      addShares: 0,
      reason:
        riskLevel === "HIGH"
          ? `大盤偏弱或自高點回吐 ${(pullbackFromPeak * 100).toFixed(1)}%，AI 評估風險偏高，建議先鎖利減碼 ${pct}%。`
          : riskLevel === "MEDIUM"
          ? `短線跌破 10MA 但中期結構尚存，AI 建議分批減碼 ${pct}% 鎖定獲利並保留波段部位。`
          : `大盤偏多且仍守月線支撐，屬溫和拉回，AI 建議小幅減碼 ${pct}% 保留多數籌碼續拚波段。`,
    };
  } else if (profitPct >= 0.3) {
    const pct = belowMa5 || isBear ? 60 : 35;
    actionBadge = `🔥 已達 +30% 目標！（AI 建議分批減碼 ${pct}% 或緊守 ${recStop.toFixed(2)}）`;
    actionTone = "good";
    advice = {
      action: "REDUCE",
      riskLevel: belowMa5 || isBear ? "MEDIUM" : "LOW",
      reducePct: pct,
      reduceShares: calcReduceShares(pct),
      addShares: 0,
      reason: `帳面獲利已達 +${(profitPct * 100).toFixed(1)}%，建議先落袋減碼 ${pct}%，其餘部位以移動停損 ${recStop.toFixed(2)} 續抱。`,
    };
  } else if (profitPct >= 0.2) {
    const pct = belowMa5 || isBear ? 40 : 25;
    actionBadge = `🚀 已達 +20% 目標（AI 建議先減碼 ${pct}% 鎖利）`;
    actionTone = "good";
    advice = {
      action: "REDUCE",
      riskLevel: "LOW",
      reducePct: pct,
      reduceShares: calcReduceShares(pct),
      addShares: 0,
      reason: `已達短線 +20% 獲利區，建議先減碼 ${pct}% 鎖定部分利潤並上移停損保護。`,
    };
  } else if (
    !isBear &&
    !isCaution &&
    profitPct >= 0.05 &&
    profitPct < 0.18 &&
    !belowMa5 &&
    !belowMa10 &&
    dayChangePct >= 0.015 &&
    distanceToStopPct >= 0.04
  ) {
    const addSh = Math.max(1, Math.round(pos.shares * 0.25));
    actionBadge = `📈 多頭續強（AI 評估可小幅加碼約 ${addSh} 股）`;
    actionTone = "good";
    advice = {
      action: "ADD",
      riskLevel: "LOW",
      reducePct: 0,
      reduceShares: 0,
      addShares: addSh,
      reason: `已脫離成本區 (+${(profitPct * 100).toFixed(1)}%) 且站穩 5MA/10MA、今日走強 ${(dayChangePct * 100).toFixed(1)}%，可考慮加碼約 25% (${addSh}股) 並同步上移停損。`,
    };
  } else if (recStop > pos.current_stop) {
    actionBadge = `🛡️ 達標可上移停損至 ${recStop.toFixed(2)}`;
    actionTone = "good";
    advice = {
      action: "HOLD",
      riskLevel: "LOW",
      reducePct: 0,
      reduceShares: 0,
      addShares: 0,
      reason: `獲利已達 1R 以上，建議將停損上移至 ${recStop.toFixed(2)} 鎖定保本續抱。`,
    };
  } else if (isBear && profitPct < 0 && distanceToStopPct < 0.035) {
    const pct = 35;
    actionBadge = `⚠️ 空頭環境逼近停損（AI 建議先減碼 ${pct}%）`;
    actionTone = "warn";
    advice = {
      action: "REDUCE",
      riskLevel: "HIGH",
      reducePct: pct,
      reduceShares: calcReduceShares(pct),
      addShares: 0,
      reason: `大盤處於空頭保護期且距停損僅 ${(distanceToStopPct * 100).toFixed(1)}%，可先減碼 ${pct}% 降低單筆虧損衝擊。`,
    };
  }

  // Cathay Securities-style estimated net unrealized PnL (deducting buy 2.8折 fee + sell 2.8折 fee + sell tax!)
  const unrealizedPnl = estimateNetPnl(
    pos.entry_price,
    currentPrice,
    pos.shares,
    isDayTrade,
    pos.side ?? "LONG",
    pos.code
  );
  const netCostBase = estimateOrderCost(pos.entry_price, pos.shares);
  const netUnrealizedPct = netCostBase > 0 ? unrealizedPnl / netCostBase : profitPct;

  return {
    pos: { ...pos, highest_price: peakHigh, lowest_price: troughLow },
    currentPrice,
    prevClose,
    dayChangePct,
    latestDate,
    unrealizedPnl,
    unrealizedPct: netUnrealizedPct,
    holdDays,
    recommendedStop: recStop,
    distanceToStopPct,
    actionBadge,
    actionTone,
    advice,
  };
}

export function computeLocalTradeStats(trades: TradeRecord[]): TradeStats {
  const n = trades.length;
  if (n === 0) {
    return {
      total_trades: 0,
      wins: 0,
      losses: 0,
      win_rate: 0,
      gross_profit: 0,
      gross_loss: 0,
      profit_factor: 0,
      avg_win: 0,
      avg_loss: 0,
      payoff_ratio: 0,
      expectancy_ntd: 0,
      avg_r: 0,
      total_net_pnl: 0,
      total_fees_and_tax: 0,
      recent_win_rate: 0,
    };
  }
  const winList = trades.filter((t) => t.net_pnl > 0);
  const lossList = trades.filter((t) => t.net_pnl <= 0);
  const grossProfit = winList.reduce((s, t) => s + t.net_pnl, 0);
  const grossLoss = Math.abs(
    lossList.filter((t) => t.net_pnl < 0).reduce((s, t) => s + t.net_pnl, 0)
  );
  const avgWin = winList.length ? grossProfit / winList.length : 0;
  const avgLoss = lossList.length ? grossLoss / lossList.length : 0;
  const pf = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 99 : 0;
  const payoff = avgLoss > 0 ? avgWin / avgLoss : avgWin > 0 ? 99 : 0;
  const totalNet = trades.reduce((s, t) => s + t.net_pnl, 0);
  const rVals = trades
    .map((t) => t.r_multiple)
    .filter((r): r is number => r !== null);
  const avgR = rVals.length
    ? rVals.reduce((a, b) => a + b, 0) / rVals.length
    : 0;
  const recent = trades.slice(0, 10);
  const recentWr =
    recent.filter((t) => t.net_pnl > 0).length / recent.length;

  return {
    total_trades: n,
    wins: winList.length,
    losses: lossList.length,
    win_rate: winList.length / n,
    gross_profit: grossProfit,
    gross_loss: grossLoss,
    profit_factor: pf,
    avg_win: avgWin,
    avg_loss: avgLoss,
    payoff_ratio: payoff,
    expectancy_ntd: totalNet / n,
    avg_r: avgR,
    total_net_pnl: totalNet,
    total_fees_and_tax: trades.reduce(
      (s, t) => s + t.buy_fee + t.sell_fee + t.tax,
      0
    ),
    recent_win_rate: recentWr,
  };
}

export function recomputeInteractiveETF(
  basePlan: ETFPlan,
  s: UserBudgetSettings
): ETFPlan {
  const px6208 = basePlan.etf_006208.price;
  const px631l = basePlan.etf_00631l.price;
  const val6208 = s.held006208Shares * px6208;
  const val631l = s.held00631LShares * px631l;
  const totalCap = Math.max(1, s.existingCashBudget + val6208 + val631l);

  const useCustom = s.allocationMode === "CUSTOM";
  const c631 = Math.max(0, Math.min(0.8, s.customWeight00631L ?? 0.2));
  const cSwing = Math.max(0, Math.min(1 - c631, s.customWeightSwing ?? 0.5));
  const c6208 = Math.max(0, Number((1 - c631 - cSwing).toFixed(4)));

  const w6208 = useCustom ? c6208 : basePlan.etf_006208.target_weight;
  const w631l = useCustom ? c631 : basePlan.etf_00631l.target_weight;
  const wSwing = useCustom ? cSwing : Math.max(0, 1 - w6208 - w631l);

  const curW6208 = val6208 / totalCap;
  const curW631l = val631l / totalCap;

  const isBear = basePlan.is_bear_protection;
  const isOverheated =
    basePlan.bias_ma60 >= 0.1 || basePlan.rsi14 >= 78 || (!useCustom && curW631l > 0.24);
  const isDip = basePlan.drawdown_60d >= 0.08 || basePlan.rsi14 <= 30;

  let m6208Ratio = w6208;
  let m631lRatio = w631l;
  if (!useCustom) {
    if (isBear) {
      m6208Ratio = 0.6;
      m631lRatio = 0;
    } else if (isOverheated) {
      m6208Ratio = 0.35;
      m631lRatio = 0;
    } else if (isDip) {
      m6208Ratio = 0.45;
      m631lRatio = 0.2;
    }
  }

  const mNtd6208 = Math.round(s.monthlyNewBudget * m6208Ratio);
  const mNtd631l = Math.round(s.monthlyNewBudget * m631lRatio);
  const mNtdSwing = Math.max(0, Math.round(s.monthlyNewBudget) - mNtd6208 - mNtd631l);

  const delta6208 = px6208 > 0 ? Math.round((totalCap * w6208 - val6208) / px6208) : 0;
  let delta631l = px631l > 0 ? Math.round((totalCap * w631l - val631l) / px631l) : 0;
  let sig631l = basePlan.etf_00631l.signal;
  let sigLabel631l = basePlan.etf_00631l.signal_label;
  let reason631l = basePlan.etf_00631l.reason;

  if (!isBear && curW631l > 0.24) {
    sig631l = "SELL_HIGH_LOCK";
    sigLabel631l = "🟠 佔比超標減碼鎖利";
    reason631l = `目前正二佔總資產 ${(curW631l * 100).toFixed(1)}% 超過 24% 安全上限，建議高檔減碼鎖住獲利！`;
    if (delta631l >= 0 && s.held00631LShares > 0) {
      delta631l = -Math.max(1, Math.floor(s.held00631LShares * 0.2));
    }
  } else if (sig631l === "SELL_HIGH_LOCK") {
    reason631l = `大盤季線正乖離 ${(basePlan.bias_ma60 * 100).toFixed(1)}% / RSI ${basePlan.rsi14} 過熱（目前正二佔比 ${(curW631l * 100).toFixed(1)}%），建議逢高減碼鎖利！`;
  }

  // Compute concrete NT$ high/low trim & dip-buy reference prices (fallback if older snapshot.json lacks them)
  const taiexClose = basePlan.taiex_close || 0;
  const taiexMa60 = basePlan.taiex_ma60 || taiexClose;
  const dd60 = basePlan.drawdown_60d || 0;
  const peak60 = dd60 < 0.95 ? taiexClose / Math.max(0.05, 1 - dd60) : taiexClose;
  const taiexDipLevel = basePlan.etf_006208.taiex_dip_level ?? Math.round(peak60 * 0.92);
  const taiexOverheatLevel = basePlan.etf_006208.taiex_overheat_level ?? Math.round(taiexMa60 * 1.1);

  const calcEtfRefPrices = (px: number, beta: number, adv: ETFPlan["etf_006208"]) => {
    const retToDip = taiexClose > 0 ? taiexDipLevel / taiexClose - 1 : -0.08;
    const retToMa60 = taiexClose > 0 ? taiexMa60 / taiexClose - 1 : 0;
    const retToOverheat = taiexClose > 0 ? taiexOverheatLevel / taiexClose - 1 : 0.1;
    const dipPx =
      adv.dip_buy_price && adv.dip_buy_price > 0
        ? adv.dip_buy_price
        : floorTwTick(px * Math.max(0.5, 1 + beta * retToDip), true);
    const ma60Px =
      adv.ma60_ref_price && adv.ma60_ref_price > 0
        ? adv.ma60_ref_price
        : floorTwTick(px * Math.max(0.5, 1 + beta * retToMa60), true);
    const overheatPx =
      adv.overheat_sell_price && adv.overheat_sell_price > 0
        ? adv.overheat_sell_price
        : floorTwTick(px * Math.max(0.5, 1 + beta * retToOverheat), true);
    return {
      dip_buy_price: dipPx,
      ma60_ref_price: ma60Px,
      overheat_sell_price: overheatPx,
      taiex_dip_level: taiexDipLevel,
      taiex_overheat_level: taiexOverheatLevel,
    };
  };

  const ref6208 = calcEtfRefPrices(px6208, 1.0, basePlan.etf_006208);
  const ref631l = calcEtfRefPrices(px631l, 2.0, basePlan.etf_00631l);

  return {
    ...basePlan,
    total_capital: Math.round(totalCap),
    monthly_budget: Math.round(s.monthlyNewBudget),
    etf_pool_target_ntd: Math.round(totalCap * (w6208 + w631l)),
    swing_pool_target_ntd: Math.round(totalCap * wSwing),
    monthly_to_swing_ntd: mNtdSwing,
    etf_006208: {
      ...basePlan.etf_006208,
      ...ref6208,
      target_weight: w6208,
      current_shares: s.held006208Shares,
      current_value: Math.round(val6208),
      current_weight: curW6208,
      rebalance_delta_shares: delta6208,
      monthly_alloc_ntd: mNtd6208,
      monthly_buy_shares: px6208 > 0 ? Math.floor(mNtd6208 / px6208) : 0,
    },
    etf_00631l: {
      ...basePlan.etf_00631l,
      ...ref631l,
      target_weight: w631l,
      signal: sig631l,
      signal_label: sigLabel631l,
      reason:
        useCustom && isBear && w631l > 0.1
          ? `⚠️ 你自訂正二目標 ${(w631l * 100).toFixed(0)}%，但目前大盤處於空頭保護期，請留意正二波動耗損風險！`
          : reason631l,
      current_shares: s.held00631LShares,
      current_value: Math.round(val631l),
      current_weight: curW631l,
      rebalance_delta_shares: delta631l,
      monthly_alloc_ntd: mNtd631l,
      monthly_buy_shares: px631l > 0 ? Math.floor(mNtd631l / px631l) : 0,
    },
  };
}

export interface AutoOrderAdvice {
  code: string;
  refPrice: number;
  dayChangePct: number;
  atr14: number;
  ma20: number | null;
  vwap: number | null;
  tradeMode: TradeMode;
  side: TradeSide;
  suggestedEntry: number;
  suggestedStop: number;
  suggestedTakeProfit: number;
  suggestedShares: number;
  estCostNtd: number;
  estStopLossNtd: number;
  estTakeProfitNtd: number;
  taxLabel: string;
  signalBadge: string;
  signalTone: "buy" | "warn" | "sell";
  summary: string;
}

export function computeOrderSuggestion(params: {
  code: string;
  name?: string;
  tradeMode: TradeMode;
  side?: TradeSide;
  budget: number;
  availableCash?: number;
  bars?: ChartBar[];
  intradayBars?: IntradayBar[];
  candidate?: Candidate;
  surge?: SurgeRadarItem;
  fallbackPrice?: number;
  marketBear?: boolean;
}): AutoOrderAdvice | null {
  const {
    code,
    name,
    tradeMode,
    budget,
    availableCash,
    bars,
    intradayBars,
    candidate,
    surge,
    fallbackPrice,
    marketBear,
  } = params;
  const isDayTrade = tradeMode === "DAY_TRADE";
  const side: TradeSide = isDayTrade ? params.side ?? "LONG" : "LONG";
  const isEtf = isEtfCode(code);
  const isInverse = isInverseEtf(code, name);

  const lastIntra =
    intradayBars && intradayBars.length > 0
      ? intradayBars[intradayBars.length - 1]
      : null;
  const lastDaily = bars && bars.length > 0 ? bars[bars.length - 1] : null;
  const prevDaily = bars && bars.length >= 2 ? bars[bars.length - 2] : null;

  const refPrice =
    lastIntra?.close ??
    lastDaily?.close ??
    candidate?.close ??
    surge?.close ??
    fallbackPrice ??
    0;
  if (refPrice <= 0) return null;

  const prevClose = prevDaily?.close ?? refPrice;
  const dayChangePct =
    surge?.day_ret ?? (prevClose > 0 ? refPrice / prevClose - 1 : 0);

  // Estimate Wilder ATR14 from daily bars if available, else candidate/surge ATR or 3% of price
  let atr14 = candidate?.atr14 ?? surge?.atr14 ?? 0;
  if (atr14 <= 0 && bars && bars.length >= 5) {
    let acc = bars[0].high - bars[0].low;
    for (let i = 1; i < bars.length; i++) {
      const tr = Math.max(
        bars[i].high - bars[i].low,
        Math.abs(bars[i].high - bars[i - 1].close),
        Math.abs(bars[i].low - bars[i - 1].close)
      );
      acc = (acc * 13 + tr) / 14;
    }
    atr14 = acc;
  }
  if (atr14 <= 0) atr14 = Math.max(0.5, refPrice * 0.03);

  const ma20 = lastDaily?.ma20 ?? null;
  const ma60 = lastDaily?.ma60 ?? null;
  const vwap = lastIntra?.vwap ?? null;
  const dayLow =
    lastIntra && intradayBars
      ? Math.min(...intradayBars.map((b) => b.low))
      : lastDaily?.low ?? refPrice * 0.98;
  const dayHigh =
    lastIntra && intradayBars
      ? Math.max(...intradayBars.map((b) => b.high))
      : lastDaily?.high ?? refPrice * 1.02;

  let suggestedEntry = refPrice;
  let suggestedStop = refPrice * 0.95;
  let suggestedTakeProfit = refPrice * 1.2;

  if (!isDayTrade) {
    if (isInverse) {
      suggestedEntry = floorTwTick(refPrice + 0.35 * atr14, true);
      const rawStop = Math.max(
        refPrice - 1.8 * atr14,
        Math.min(dayLow, (ma20 ?? dayLow) * 0.985)
      );
      suggestedStop = floorTwTick(rawStop, true);
      if (suggestedStop >= suggestedEntry) {
        suggestedStop = floorTwTick(suggestedEntry * 0.96, true);
      }
      suggestedTakeProfit = floorTwTick(suggestedEntry * 1.08, true);
    } else {
      // Swing LONG: limit buy <= close + 0.5*ATR14; stop = max(close - 2*ATR14, min(low, ma20))
      suggestedEntry =
        candidate?.limit_buy_price ??
        surge?.limit_buy_price ??
        floorTwTick(refPrice + 0.5 * atr14, isEtf);
      const rawStop =
        candidate?.stop_trigger_price ??
        surge?.stop_trigger_price ??
        Math.max(refPrice - 2 * atr14, Math.min(dayLow, ma20 ?? dayLow));
      suggestedStop = floorTwTick(rawStop, isEtf);
      if (suggestedStop >= suggestedEntry) {
        suggestedStop = floorTwTick(suggestedEntry * 0.94, isEtf);
      }
      suggestedTakeProfit =
        candidate?.tp20_price ??
        surge?.tp20_price ??
        floorTwTick(suggestedEntry * 1.2, isEtf);
    }
  } else if (side === "LONG") {
    // Intraday Day-Trade LONG: buy near refPrice/VWAP, tight stop (<= 2.0%), >= 1.8R (+3.5%+) target
    suggestedEntry = floorTwTick(vwap && vwap < refPrice ? (refPrice + vwap) / 2 : refPrice, isEtf);
    const rawStop = Math.max(
      suggestedEntry * 0.98,
      Math.max(suggestedEntry - 0.8 * atr14, Math.min(dayLow, suggestedEntry * 0.985))
    );
    suggestedStop = floorTwTick(rawStop, isEtf);
    if (suggestedStop >= suggestedEntry) {
      suggestedStop = floorTwTick(suggestedEntry * 0.985, isEtf);
    }
    const risk = Math.max(twTickSize(suggestedEntry, isEtf), suggestedEntry - suggestedStop);
    suggestedTakeProfit = floorTwTick(
      Math.max(suggestedEntry + 1.8 * risk, suggestedEntry * 1.035),
      isEtf
    );
  } else {
    // Intraday Day-Trade SHORT (先賣後買): short near refPrice, tight stop (<= +2.0%), >= 1.8R (-3.5%+) target
    suggestedEntry = floorTwTick(refPrice, isEtf);
    const rawStop = Math.min(
      suggestedEntry * 1.02,
      Math.min(suggestedEntry + 0.8 * atr14, Math.max(dayHigh, suggestedEntry * 1.015))
    );
    suggestedStop = ceilTwTick(rawStop, isEtf);
    if (suggestedStop <= suggestedEntry) {
      suggestedStop = ceilTwTick(suggestedEntry * 1.015, isEtf);
    }
    const risk = Math.max(twTickSize(suggestedEntry, isEtf), suggestedStop - suggestedEntry);
    suggestedTakeProfit = floorTwTick(
      Math.max(twTickSize(suggestedEntry, isEtf), Math.min(suggestedEntry - 1.8 * risk, suggestedEntry * 0.965)),
      isEtf
    );
  }

  let suggestedShares = suggestShares(budget, suggestedEntry, suggestedStop, isDayTrade);
  if (isDayTrade) {
    // Strictly enforce whole 1,000-share lots (整張) for Taiwan day-trading!
    const cashLimit = availableCash !== undefined && availableCash > 0 ? availableCash : budget;
    const oneLotCost =
      suggestedEntry * DAY_TRADE_LOT_SIZE + brokerFee(suggestedEntry * DAY_TRADE_LOT_SIZE);
    while (
      suggestedShares >= DAY_TRADE_LOT_SIZE &&
      suggestedEntry * suggestedShares + brokerFee(suggestedEntry * suggestedShares) > cashLimit
    ) {
      suggestedShares -= DAY_TRADE_LOT_SIZE;
    }
    if (cashLimit < oneLotCost) {
      suggestedShares = 0;
    } else if (suggestedShares < DAY_TRADE_LOT_SIZE) {
      suggestedShares = DAY_TRADE_LOT_SIZE;
    }
  } else {
    if (availableCash !== undefined && availableCash > 0) {
      while (
        suggestedShares > 1 &&
        suggestedEntry * suggestedShares + brokerFee(suggestedEntry * suggestedShares) > availableCash
      ) {
        suggestedShares--;
      }
    }
    suggestedShares = Math.max(1, suggestedShares);
  }

  const estCostNtd = estimateOrderCost(suggestedEntry, suggestedShares);
  const estStopLossNtd = estimateNetPnl(
    suggestedEntry,
    suggestedStop,
    suggestedShares,
    isDayTrade,
    side,
    code
  );
  const estTakeProfitNtd = estimateNetPnl(
    suggestedEntry,
    suggestedTakeProfit,
    suggestedShares,
    isDayTrade,
    side,
    code
  );

  const uptrend = ma20 !== null && refPrice > ma20 && (ma60 === null || ma20 >= ma60);
  const bias20 = ma20 && ma20 > 0 ? refPrice / ma20 - 1 : 0;
  const aboveVwap = vwap === null || refPrice >= vwap;

  let signalBadge = "🟡 區間觀察 · 嚴守限價";
  let signalTone: AutoOrderAdvice["signalTone"] = "warn";
  let summary = "";

  if (!isDayTrade) {
    if (isInverse) {
      if (marketBear && ma20 !== null && refPrice > ma20 && bias20 <= 0.05) {
        signalBadge = "🟢 空頭順風反一波段 · 可限價布局";
        signalTone = "buy";
        summary = `大盤空頭保護期對反一順風，且 20MA 乖離 ${(bias20 * 100).toFixed(1)}%<=5% 未過熱。限價 <= ${suggestedEntry.toFixed(
          2
        )} 布局，停損 ${suggestedStop.toFixed(2)}，短波目標 +8% (${suggestedTakeProfit.toFixed(2)})。`;
      } else if (marketBear && bias20 > 0.05) {
        signalBadge = "🟠 反一乖離過熱 (>5%) · 切勿恐慌追高";
        signalTone = "warn";
        summary = `反一距 20MA 正乖離已達 ${(bias20 * 100).toFixed(1)}%，大盤急跌後易暴力反彈，建議等拉回月線再接，勿追高！`;
      } else {
        signalBadge = "🔴 大盤偏多逆風 · 反一不建議建倉";
        signalTone = "sell";
        summary = `目前大盤非空頭格局，反一長期受複利與期貨轉倉耗損（2024~2026 買抱虧 -64%），僅宜大盤跌破季線下彎時短波操作。`;
      }
    } else if (candidate?.verdict === "BUY" || (uptrend && dayChangePct < 0.075)) {
      signalBadge = "🟢 波段偏多 · 建議限價買進";
      signalTone = "buy";
      summary = `股價站穩 20MA${ma20 ? ` (${ma20.toFixed(2)})` : ""}，建議不追高於 ${suggestedEntry.toFixed(
        2
      )} 買進，跌破 ${suggestedStop.toFixed(2)} 停損，首波目標 ${suggestedTakeProfit.toFixed(2)}。`;
    } else if (dayChangePct >= 0.085) {
      signalBadge = "🟠 已近漲停 · 切勿市價追高";
      signalTone = "warn";
      summary = `當日漲幅已達 ${(dayChangePct * 100).toFixed(1)}%，隔日僅宜設限價 <= ${suggestedEntry.toFixed(
        2
      )} 承接，開盤跳空過高即放棄。`;
    } else {
      signalBadge = "🔴 均線偏弱 · 建議觀望或縮小股數";
      signalTone = "sell";
      summary = `目前位於月線下方，波段勝率偏低；若仍要試單務必嚴守 ${suggestedStop.toFixed(2)} 停損。`;
    }
  } else if (side === "LONG") {
    if (suggestedShares < DAY_TRADE_LOT_SIZE) {
      const needNtd = estimateOrderCost(suggestedEntry, DAY_TRADE_LOT_SIZE);
      signalBadge = "⚠️ 資金不足 1 張 (1,000股) · 零股不得當沖";
      signalTone = "sell";
      summary = `依台股規定，現股當沖必須以整張（1,000股）為單位，此標的 1 張需約 NT$${needNtd.toLocaleString()}，請追加模擬本金或改用波段零股。`;
    } else if (aboveVwap && dayChangePct >= 0.01 && dayChangePct < 0.08) {
      signalBadge = "⚡ 站上盤中均價 · 適合當沖做多（限整張）";
      signalTone = "buy";
      summary = `現價位於盤中均價線${vwap ? ` (${vwap.toFixed(2)})` : ""}之上，建議 ${suggestedEntry.toFixed(
        2
      )} 切入當沖做多（${suggestedShares / 1000} 張），破 ${suggestedStop.toFixed(2)} 停損、看 ${suggestedTakeProfit.toFixed(2)} 並於 13:25 前沖銷。`;
    } else {
      signalBadge = "🟡 當沖震盪 · 快進快出（限整張）";
      signalTone = "warn";
      summary = `當沖多單限整張（1,000股倍數），緊守 ${suggestedStop.toFixed(2)} 短停損（${isEtf ? "ETF 證交稅 0.10%" : "證交稅減半 0.15%"}），勿留倉過夜。`;
    }
  } else {
    if (suggestedShares < DAY_TRADE_LOT_SIZE) {
      const needNtd = estimateOrderCost(suggestedEntry, DAY_TRADE_LOT_SIZE);
      signalBadge = "⚠️ 資金不足 1 張 (1,000股) · 零股不得當沖放空";
      signalTone = "sell";
      summary = `依台股規定，先賣後買當沖必須以整張（1,000股）為單位，此標的 1 張需約 NT$${needNtd.toLocaleString()}。`;
    } else if (!aboveVwap || !uptrend) {
      signalBadge = "⚡ 跌破均價轉弱 · 適合當沖短空（限整張）";
      signalTone = "buy";
      summary = `走勢位於均價/月線下方偏弱，先賣後買參考 ${suggestedEntry.toFixed(
        2
      )}（${suggestedShares / 1000} 張），突破 ${suggestedStop.toFixed(2)} 立即回補停損，目標回補價 ${suggestedTakeProfit.toFixed(2)}。`;
    } else {
      signalBadge = "⚠️ 強勢股逆勢放空風險高";
      signalTone = "warn";
      summary = `標的目前偏強，逆勢當沖放空務必嚴守 ${suggestedStop.toFixed(2)} 強制回補停損，嚴防軋空鎖漲停！`;
    }
  }

  return {
    code,
    refPrice,
    dayChangePct,
    atr14,
    ma20,
    vwap,
    tradeMode,
    side,
    suggestedEntry,
    suggestedStop,
    suggestedTakeProfit,
    suggestedShares,
    estCostNtd,
    estStopLossNtd,
    estTakeProfitNtd,
    taxLabel: isEtf ? "ETF 證交稅 0.10%" : isDayTrade ? "當沖稅減半 0.15%" : "一般證交稅 0.30%",
    signalBadge,
    signalTone,
    summary,
  };
}

function ensurePositionLots(pos: LocalPaperPosition): PositionLot[] {
  if (pos.lots && pos.lots.length > 0) return [...pos.lots];
  return [
    {
      id: `lot-${pos.id}`,
      date: pos.entry_date,
      time: pos.entry_time,
      action: pos.side === "SHORT" ? "SHORT" : "BUY",
      price: Number(pos.entry_price.toFixed(2)),
      shares: pos.shares,
      fee: brokerFee(pos.entry_price * pos.shares),
      note: pos.note,
    },
  ];
}

/**
 * Merges a new simulated fill into an existing position with the same (code, trade_mode, side),
 * recalculating total shares & weighted average price while preserving full per-lot trade details.
 */
export function mergeIntoSimPositions(
  positions: LocalPaperPosition[],
  incoming: LocalPaperPosition
): LocalPaperPosition[] {
  const cleanCode = incoming.code.trim().toUpperCase();
  const inMode: TradeMode = incoming.trade_mode ?? "SWING";
  const inSide: TradeSide = incoming.side ?? "LONG";
  const inLots = ensurePositionLots(incoming);

  const idx = positions.findIndex(
    (p) =>
      p.code.trim().toUpperCase() === cleanCode &&
      (p.trade_mode ?? "SWING") === inMode &&
      (p.side ?? "LONG") === inSide
  );
  if (idx < 0) {
    return [{ ...incoming, code: cleanCode, lots: inLots }, ...positions];
  }

  const cur = positions[idx];
  const curLots = ensurePositionLots(cur);
  const totalShares = cur.shares + incoming.shares;
  const weightedAvg =
    totalShares > 0
      ? Number(((cur.entry_price * cur.shares + incoming.entry_price * incoming.shares) / totalShares).toFixed(2))
      : incoming.entry_price;

  const isEtf = isEtfCode(cleanCode);
  const curRisk = Math.abs(cur.entry_price - cur.current_stop);
  const inRisk = Math.abs(incoming.entry_price - incoming.current_stop);
  const blendedRisk =
    totalShares > 0
      ? (curRisk * cur.shares + inRisk * incoming.shares) / totalShares
      : inRisk;
  const nextStop =
    inSide === "SHORT"
      ? ceilTwTick(weightedAvg + Math.max(twTickSize(weightedAvg, isEtf), blendedRisk), isEtf)
      : floorTwTick(Math.max(0.01, weightedAvg - Math.max(twTickSize(weightedAvg, isEtf), blendedRisk)), isEtf);

  const nextTp =
    cur.take_profit && incoming.take_profit && totalShares > 0
      ? floorTwTick(
          (cur.take_profit * cur.shares + incoming.take_profit * incoming.shares) / totalShares,
          isEtf
        )
      : incoming.take_profit ?? cur.take_profit;

  const merged: LocalPaperPosition = {
    ...cur,
    code: cleanCode,
    entry_date: cur.entry_date <= incoming.entry_date ? cur.entry_date : incoming.entry_date,
    entry_price: weightedAvg,
    shares: totalShares,
    initial_shares: (cur.initial_shares || cur.shares) + incoming.shares,
    current_stop: nextStop,
    take_profit: nextTp,
    highest_price: Math.max(cur.highest_price, incoming.highest_price, weightedAvg),
    lowest_price: Math.min(cur.lowest_price ?? cur.entry_price, incoming.lowest_price ?? incoming.entry_price, weightedAvg),
    lots: [...curLots, ...inLots],
  };

  const next = [...positions];
  next[idx] = merged;
  return next;
}

/**
 * Consolidates any existing duplicate (code, trade_mode, side) positions into single
 * combined rows with weighted average price and preserved lot history.
 */
export function consolidateSimPositions(positions: LocalPaperPosition[]): LocalPaperPosition[] {
  if (!positions || positions.length <= 1) return positions;
  let out: LocalPaperPosition[] = [];
  // Process oldest first so entry_date & lot order are chronological
  for (let i = positions.length - 1; i >= 0; i--) {
    out = mergeIntoSimPositions(out, positions[i]);
  }
  return out;
}

export function reconcilePendingOrders(
  sim: AppSimPortfolio,
  chartsMap: Record<string, ChartBar[]>,
  intradayMap: Record<string, IntradayBar[]>
): { nextSim: AppSimPortfolio; filledEvents: string[] } {
  const pending = sim.pendingOrders ?? [];
  if (!pending.some((o) => o.status === "PENDING")) {
    return { nextSim: sim, filledEvents: [] };
  }
  let changed = false;
  let cash = sim.cash;
  let nextPositions = [...sim.stockPositions];
  const nextLogs = [...sim.logs];
  const filledEvents: string[] = [];

  const nextOrders = pending.map((od) => {
    if (od.status !== "PENDING") return od;
    const cleanCode = od.code.trim().toUpperCase();
    const intra = intradayMap[cleanCode];
    const daily = chartsMap[cleanCode];
    const latestIntra = intra && intra.length > 0 ? intra[intra.length - 1] : null;
    const matchedDaily =
      daily && daily.length > 0
        ? daily.find((b) => b.time === od.targetTradeDate) ??
          daily.find((b) => b.time >= od.targetTradeDate) ??
          null
        : null;

    const useIntra =
      latestIntra !== null &&
      latestIntra.date >= od.targetTradeDate &&
      (!matchedDaily || latestIntra.date <= matchedDaily.time);

    const barDate = useIntra
      ? latestIntra!.date
      : matchedDaily?.time ?? "";
    if (!barDate || barDate < od.targetTradeDate) {
      return od;
    }

    const barOpen = useIntra ? intra![0].open : matchedDaily!.open;
    const barLow = useIntra
      ? Math.min(...intra!.map((b) => b.low))
      : matchedDaily!.low;
    const barHigh = useIntra
      ? Math.max(...intra!.map((b) => b.high))
      : matchedDaily!.high;

    let fillPx: number | null = null;
    if (od.side === "LONG") {
      if (barOpen > 0 && barOpen <= od.limitPrice) fillPx = barOpen;
      else if (barLow > 0 && barLow <= od.limitPrice) fillPx = od.limitPrice;
    } else {
      if (barOpen > 0 && barOpen >= od.limitPrice) fillPx = barOpen;
      else if (barHigh > 0 && barHigh >= od.limitPrice) fillPx = od.limitPrice;
    }

    if (fillPx === null) return od;

    changed = true;
    const actualCost = fillPx * od.shares + brokerFee(fillPx * od.shares);
    // Cash had reservedCash deducted when queued; refund/adjust difference
    cash = Math.round(cash + od.reservedCash - actualCost);

    // Preserve the planned risk distance relative to actual fillPx so a better/lower fill
    // NEVER leaves stopPrice above or right next to fillPx!
    const isEtf = isEtfCode(cleanCode);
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

    const newPos: LocalPaperPosition = {
      id: `pos-${od.id}`,
      code: cleanCode,
      name: od.name,
      industry: od.industry,
      entry_date: barDate,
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
    const modeTag =
      od.tradeMode === "DAY_TRADE"
        ? `當沖${od.side === "SHORT" ? "空單" : "多單"}`
        : "波段多單";
    const logLine = `${barDate} [預約單自動成交] ${od.code} ${od.name} (${modeTag}) ${od.shares}股 @ ${fillPx.toFixed(2)}`;
    nextLogs.unshift(logLine);
    filledEvents.push(logLine);

    return {
      ...od,
      status: "FILLED" as const,
      execPrice: Number(fillPx.toFixed(2)),
      execTime: latestIntra?.label ?? barDate,
    };
  });

  if (!changed) return { nextSim: sim, filledEvents: [] };
  return {
    nextSim: {
      ...sim,
      cash,
      stockPositions: nextPositions,
      pendingOrders: nextOrders,
      logs: nextLogs.slice(0, 40),
    },
    filledEvents,
  };
}
