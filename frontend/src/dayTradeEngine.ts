import { AiIntradaySimItem, IntradayQuoteSnapshot } from "./intradayMonitor";
import {
  brokerFee,
  buildClosedTrade,
  ceilTwTick,
  DAY_TRADE_LOT_SIZE,
  estimateOrderCost,
  floorTwTick,
  sellTax,
  suggestShares,
  twTickSize,
} from "./paperStore";
import { isEtfCode, isInverseEtf } from "./stockLookup";
import {
  AiDayTradeSimState,
  ChartBar,
  IntradayBar,
  LocalPaperPosition,
  RegulatoryAlert,
  TradeRecord,
  TradeSide,
} from "./types";

export interface DayTradeEngineConfig {
  maxConcurrentPositions: number;
  maxTradesPerDay: number;
  dailyLossCapPct: number; // e.g. 0.02 = stop opening new trades if daily realized loss >= 2% of capital
  minRewardToCostMultiple: number; // require expected TP >= 3x round-trip fee+tax
  earliestEntryMinutes: number; // 09:15 = 555
  latestEntryMinutes: number; // 13:00 = 780
  eodOffsetMinutes: number; // 13:20 = 800
  rollingPauseWindow: number; // 20 trades
}

export const DEFAULT_DAY_TRADE_CONFIG: DayTradeEngineConfig = {
  maxConcurrentPositions: 2,
  maxTradesPerDay: 3,
  dailyLossCapPct: 0.02,
  minRewardToCostMultiple: 3.0,
  earliestEntryMinutes: 9 * 60 + 15,
  latestEntryMinutes: 13 * 60,
  eodOffsetMinutes: 13 * 60 + 20,
  rollingPauseWindow: 20,
};

export interface StepPositionOutcome {
  exited: boolean;
  exitPrice?: number;
  reason?: "AI_DT_STOP" | "AI_DT_TP" | "AI_DT_EOD_OFFSET";
  updatedPosition?: LocalPaperPosition;
}

/**
 * Evaluates an open AI day-trade position strictly against 5-minute bars occurring
 * AFTER `pos.entry_ts` (fixes the critical bug where morning low before entry
 * immediately stopped out newly opened positions!).
 *
 * Conservative tie-breaker: if a single bar touches both stop and take-profit,
 * STOP_LOSS is assumed to trigger first.
 */
export function stepDayTradePosition(
  pos: LocalPaperPosition,
  bars5m: IntradayBar[] | undefined,
  currentPrice: number,
  minutesTw: number,
  isIntraday: boolean,
  cfg: DayTradeEngineConfig = DEFAULT_DAY_TRADE_CONFIG
): StepPositionOutcome {
  const isShort = pos.side === "SHORT";
  const isEtf = isEtfCode(pos.code);
  const tick = twTickSize(currentPrice > 0 ? currentPrice : pos.entry_price, isEtf);
  const entryTs = pos.entry_ts ?? 0;

  // Strictly only bars AFTER entry timestamp!
  const postEntryBars = (bars5m ?? [])
    .filter((b) => b && Number.isFinite(b.ts) && b.ts > entryTs)
    .sort((a, b) => a.ts - b.ts);

  let highest = pos.highest_price || pos.entry_price;
  let lowest = pos.lowest_price ?? pos.entry_price;

  for (const b of postEntryBars) {
    highest = Math.max(highest, b.high);
    lowest = Math.min(lowest, b.low);

    const hitStop = isShort ? b.high >= pos.current_stop : b.low <= pos.current_stop;
    const hitTp =
      pos.take_profit !== undefined &&
      pos.take_profit > 0 &&
      (isShort ? b.low <= pos.take_profit : b.high >= pos.take_profit);

    // Conservative priority: STOP before TP if both touched within same 5m bar
    if (hitStop) {
      const gapFill = isShort
        ? Math.max(b.open, pos.current_stop)
        : Math.min(b.open, pos.current_stop);
      return {
        exited: true,
        exitPrice: Number(gapFill.toFixed(2)),
        reason: "AI_DT_STOP",
      };
    }
    if (hitTp && pos.take_profit) {
      const tpFill = isShort
        ? Math.min(b.open, pos.take_profit)
        : Math.max(b.open, pos.take_profit);
      return {
        exited: true,
        exitPrice: Number(tpFill.toFixed(2)),
        reason: "AI_DT_TP",
      };
    }
  }

  // Fallback live-price check if current quote itself has breached (never uses pre-entry day low/high!)
  if (currentPrice > 0 && postEntryBars.length === 0 && entryTs > 0) {
    const liveStopHit = isShort
      ? currentPrice >= pos.current_stop
      : currentPrice <= pos.current_stop;
    if (liveStopHit) {
      return {
        exited: true,
        exitPrice: Number(currentPrice.toFixed(2)),
        reason: "AI_DT_STOP",
      };
    }
    if (
      pos.take_profit !== undefined &&
      pos.take_profit > 0 &&
      (isShort ? currentPrice <= pos.take_profit : currentPrice >= pos.take_profit)
    ) {
      return {
        exited: true,
        exitPrice: Number(currentPrice.toFixed(2)),
        reason: "AI_DT_TP",
      };
    }
  }

  // 13:20 EOD mandatory offset applies ONLY to DAY_TRADE positions (SWING holds overnight!)
  const isSwing = pos.trade_mode === "SWING";
  if (!isSwing && isIntraday && minutesTw >= cfg.eodOffsetMinutes) {
    const rawClose =
      postEntryBars.length > 0
        ? postEntryBars[postEntryBars.length - 1].close
        : currentPrice > 0
        ? currentPrice
        : pos.entry_price;
    const slipped = isShort
      ? ceilTwTick(rawClose + tick, isEtf)
      : Math.max(tick, floorTwTick(rawClose - tick, isEtf));
    return {
      exited: true,
      exitPrice: slipped,
      reason: "AI_DT_EOD_OFFSET",
    };
  }

  return {
    exited: false,
    updatedPosition: {
      ...pos,
      highest_price: highest,
      lowest_price: lowest,
    },
  };
}

export interface DayTradeCandidateSignal {
  code: string;
  name: string;
  industry: string;
  side: TradeSide;
  entryPrice: number;
  stopPrice: number;
  takeProfitPrice: number;
  entryTs: number;
  reason: string;
  score: number;
}

/**
 * Generates bidirectional (LONG + SHORT) intraday candidates from LIVE quotes only.
 * Strictly blocks SYNTHETIC quotes, disposition stocks, and limit-locked stocks.
 */
export function buildBidirectionalDayTradeSignals(params: {
  items: AiIntradaySimItem[];
  quotes: Record<string, IntradayQuoteSnapshot>;
  dailyCharts: Record<string, ChartBar[]>;
  marketBear: boolean;
  regulatoryAlerts?: Record<string, RegulatoryAlert>;
  cfg?: DayTradeEngineConfig;
}): DayTradeCandidateSignal[] {
  const {
    items,
    quotes,
    dailyCharts,
    marketBear,
    regulatoryAlerts = {},
    cfg = DEFAULT_DAY_TRADE_CONFIG,
  } = params;

  const signals: DayTradeCandidateSignal[] = [];

  for (const item of items) {
    const code = item.code.trim().toUpperCase();
    const q = quotes[code];
    // Data quality gate: NEVER trade on missing or synthetic 5m bars!
    if (!q || q.source === "SYNTHETIC" || !q.bars5m || q.bars5m.length === 0) {
      continue;
    }
    if (q.bars5m.some((b) => b.source === "SYNTHETIC")) {
      continue;
    }

    // TWSE rule: Disposition stocks cannot be day-traded
    if (regulatoryAlerts[code]?.level === "DISPOSITION") {
      continue;
    }

    const lastBar = q.bars5m[q.bars5m.length - 1];
    const price = q.close > 0 ? q.close : lastBar.close;
    const vwap = q.vwap > 0 ? q.vwap : lastBar.vwap;
    const dayRet = q.dayRet;
    if (price <= 0 || vwap <= 0) continue;

    const isEtf = isEtfCode(code, item.industry);
    const isInv = isInverseEtf(code, item.name);
    const tick = twTickSize(price, isEtf);

    // Estimate ATR14 from daily bars for stop width sanity
    const dBars = dailyCharts[code] ?? [];
    let atr14 = price * 0.03;
    if (dBars.length >= 6) {
      let acc = dBars[0].high - dBars[0].low;
      for (let i = 1; i < dBars.length; i++) {
        const tr = Math.max(
          dBars[i].high - dBars[i].low,
          Math.abs(dBars[i].high - dBars[i - 1].close),
          Math.abs(dBars[i].low - dBars[i - 1].close)
        );
        acc = (acc * 13 + tr) / 14;
      }
      if (acc > 0) atr14 = acc;
    }

    // 1) LONG signal (non-bear market OR inverse ETF in bear market)
    const allowLong = !marketBear || isInv;
    if (
      allowLong &&
      price >= vwap &&
      dayRet >= (isInv ? 0.006 : 0.012) &&
      dayRet < 0.075 &&
      lastBar.close >= lastBar.open
    ) {
      // Realistic buy fill: best ask if available, else close + 1 tick slippage
      const rawEntry = q.bestAsk && q.bestAsk > 0 ? q.bestAsk : price + tick;
      const entry = ceilTwTick(rawEntry, isEtf);
      const stopRaw = Math.max(entry * 0.98, entry - 0.75 * atr14);
      let stop = floorTwTick(stopRaw, isEtf);
      if (stop >= entry) stop = floorTwTick(entry * 0.985, isEtf);
      const risk = Math.max(tick, entry - stop);
      const tp = ceilTwTick(Math.max(entry + 1.8 * risk, entry * 1.035), isEtf);

      // Expected reward must cover at least 3x round-trip transaction cost
      const buyAmt = entry * DAY_TRADE_LOT_SIZE;
      const sellAmt = tp * DAY_TRADE_LOT_SIZE;
      const rtCost =
        brokerFee(buyAmt) + brokerFee(sellAmt) + sellTax(sellAmt, true, code);
      const grossReward = (tp - entry) * DAY_TRADE_LOT_SIZE;
      if (grossReward >= cfg.minRewardToCostMultiple * rtCost) {
        signals.push({
          code,
          name: item.name,
          industry: item.industry,
          side: "LONG",
          entryPrice: entry,
          stopPrice: stop,
          takeProfitPrice: tp,
          entryTs: lastBar.ts,
          reason: `順勢做多：站穩 VWAP(${vwap.toFixed(2)}) · 漲幅 +${(dayRet * 100).toFixed(1)}% · 紅K動能`,
          score: dayRet * 100 + (price / vwap - 1) * 50,
        });
      }
      continue;
    }

    // 2) SHORT signal (bear market or weak breakdown below VWAP; skip ETFs/inverse ETFs & limit-down locked)
    if (
      !isEtf &&
      !isInv &&
      price <= vwap &&
      dayRet <= (marketBear ? -0.012 : -0.02) &&
      dayRet > -0.075 &&
      lastBar.close <= lastBar.open
    ) {
      // Realistic short fill: best bid if available, else close - 1 tick slippage
      const rawEntry = q.bestBid && q.bestBid > 0 ? q.bestBid : Math.max(tick, price - tick);
      const entry = floorTwTick(rawEntry, false);
      const stopRaw = Math.min(entry * 1.02, Math.max(vwap + tick, entry + 0.75 * atr14));
      let stop = ceilTwTick(stopRaw, false);
      if (stop <= entry) stop = ceilTwTick(entry * 1.015, false);
      const risk = Math.max(tick, stop - entry);
      const tp = floorTwTick(
        Math.max(tick, Math.min(entry - 1.8 * risk, entry * 0.965)),
        false
      );

      const sellAmt = entry * DAY_TRADE_LOT_SIZE;
      const buyAmt = tp * DAY_TRADE_LOT_SIZE;
      const rtCost =
        brokerFee(sellAmt) + brokerFee(buyAmt) + sellTax(sellAmt, true, code);
      const grossReward = (entry - tp) * DAY_TRADE_LOT_SIZE;
      if (grossReward >= cfg.minRewardToCostMultiple * rtCost) {
        signals.push({
          code,
          name: item.name,
          industry: item.industry,
          side: "SHORT",
          entryPrice: entry,
          stopPrice: stop,
          takeProfitPrice: tp,
          entryTs: lastBar.ts,
          reason: `空頭順勢放空：跌破 VWAP(${vwap.toFixed(2)}) · 跌幅 ${(dayRet * 100).toFixed(1)}% · 黑K轉弱`,
          score: Math.abs(dayRet) * 100 + (1 - price / vwap) * 50 + (marketBear ? 5 : 0),
        });
      }
    }
  }

  return signals.sort((a, b) => b.score - a.score);
}

export function checkRollingAutoPause(
  closedTrades: TradeRecord[],
  window = DEFAULT_DAY_TRADE_CONFIG.rollingPauseWindow
): string | undefined {
  if (closedTrades.length < window) return undefined;
  const recent = closedTrades.slice(0, window);
  const totalNet = recent.reduce((s, t) => s + t.net_pnl, 0);
  if (totalNet < 0) {
    const avg = Math.round(totalNet / window);
    return `近 ${window} 筆當沖平均期望值為負（合計 NT$${Math.round(totalNet).toLocaleString()}，每筆平均 NT$${avg.toLocaleString()}），已自動暫停開新倉`;
  }
  return undefined;
}

export interface RunAiDayTradeCycleResult {
  nextState: AiDayTradeSimState;
  changed: boolean;
  skippedExpensiveCount: number;
  blockedBySynthetic: boolean;
}

export function runAiDayTradeCycle(params: {
  state: AiDayTradeSimState;
  todayTw: string;
  nowTimeStr: string;
  minutesTw: number;
  isIntraday: boolean;
  forceScan: boolean;
  aiItems: AiIntradaySimItem[];
  quotes: Record<string, IntradayQuoteSnapshot>;
  dailyCharts: Record<string, ChartBar[]>;
  marketBear: boolean;
  regulatoryAlerts?: Record<string, RegulatoryAlert>;
  cfg?: DayTradeEngineConfig;
}): RunAiDayTradeCycleResult {
  const {
    state,
    todayTw,
    nowTimeStr,
    minutesTw,
    isIntraday,
    forceScan,
    aiItems,
    quotes,
    dailyCharts,
    marketBear,
    regulatoryAlerts,
    cfg = DEFAULT_DAY_TRADE_CONFIG,
  } = params;

  let dtCash = state.cash;
  const dtClosed = [...state.closedTrades];
  const dtLogs = [...state.logs];

  // 1. Check exits for open positions using strictly post-entry 5m bars
  const remaining: LocalPaperPosition[] = [];
  for (const p of state.positions) {
    const q = quotes[p.code];
    const px = q?.close ?? p.entry_price;
    const isSynthetic = !q || q.source === "SYNTHETIC";

    // On synthetic quotes we only allow EOD offset, never synthetic stop-outs
    const outcome = stepDayTradePosition(
      p,
      isSynthetic ? [] : q?.bars5m,
      isSynthetic ? p.entry_price : px,
      minutesTw,
      isIntraday,
      cfg
    );

    if (outcome.exited && outcome.exitPrice && outcome.reason) {
      const tr = buildClosedTrade(
        p,
        todayTw,
        outcome.exitPrice,
        p.shares,
        0,
        outcome.reason,
        true,
        p.note,
        nowTimeStr
      );
      const entryFeePaid = brokerFee(p.entry_price * p.shares);
      dtCash = Math.round(
        dtCash + p.entry_price * p.shares + entryFeePaid + tr.net_pnl
      );
      dtClosed.unshift(tr);
      const isSwingPos = p.trade_mode === "SWING";
      const sideLbl = isSwingPos
        ? "波段平倉"
        : p.side === "SHORT"
        ? "當沖空單回補"
        : "當沖多單平倉";
      const qtyLbl = isSwingPos ? `${p.shares}股` : `${p.shares / 1000}張`;
      dtLogs.unshift(
        `${todayTw} ${nowTimeStr} [AI 5分K·${sideLbl} ${outcome.reason}] ${p.code} ${p.name} ${qtyLbl} @ ${outcome.exitPrice.toFixed(
          2
        )} (${tr.net_pnl >= 0 ? "+" : ""}NT$${Math.round(tr.net_pnl).toLocaleString()})`
      );
    } else {
      remaining.push(outcome.updatedPosition ?? p);
    }
  }

  let dtPositions = remaining;

  // 2. Daily risk guards (cooldown, max trades/day, daily loss cap, rolling auto-pause)
  const todayClosed = dtClosed.filter((t) => t.exit_date === todayTw);
  const stoppedToday = new Set(
    todayClosed
      .filter((t) => t.exit_reason === "AI_DT_STOP")
      .map((t) => t.code.trim().toUpperCase())
  );
  const todayRealizedPnl = todayClosed.reduce((s, t) => s + t.net_pnl, 0);
  const dailyLossLimit = Math.round(state.initialCapital * cfg.dailyLossCapPct);
  const hitDailyLossCap =
    dailyLossLimit > 0 && todayRealizedPnl <= -dailyLossLimit;
  const hitMaxTrades = todayClosed.length + dtPositions.length >= cfg.maxTradesPerDay;

  const autoPausedReason = forceScan
    ? undefined
    : checkRollingAutoPause(dtClosed, cfg.rollingPauseWindow);

  const hasAnyLiveQuote = Object.values(quotes).some(
    (q) => q && q.source !== "SYNTHETIC" && (q.bars5m?.length ?? 0) > 0
  );
  const blockedBySynthetic = !hasAnyLiveQuote && Object.keys(quotes).length > 0;

  // 3. Open new bidirectional positions if guards pass
  const inEntryWindow =
    forceScan ||
    (isIntraday &&
      minutesTw >= cfg.earliestEntryMinutes &&
      minutesTw < cfg.latestEntryMinutes);

  let skippedExpensiveCount = 0;
  const strategyMode = state.strategyMode ?? "BOTH";
  const allowDayTrade = strategyMode === "BOTH" || strategyMode === "DAY_TRADE_ONLY";
  const allowSwing = strategyMode === "BOTH" || strategyMode === "SWING_ONLY";
  const maxPosLimit = strategyMode === "BOTH" ? Math.max(cfg.maxConcurrentPositions, 4) : cfg.maxConcurrentPositions;

  if (
    inEntryWindow &&
    !hitDailyLossCap &&
    !hitMaxTrades &&
    !autoPausedReason &&
    dtPositions.length < maxPosLimit
  ) {
    // 3a. 5-Minute Intraday Swing Stock Entries (odd-lot capable on live AI_BUY_BREAKOUT signals)
    if (allowSwing) {
      const breakoutItems = aiItems.filter((x) => x.aiAction === "AI_BUY_BREAKOUT");
      for (const item of breakoutItems) {
        if (dtPositions.length >= maxPosLimit) break;
        const code = item.code.trim().toUpperCase();
        if (stoppedToday.has(code)) continue;
        if (regulatoryAlerts?.[code]?.level === "DISPOSITION") continue;
        if (dtPositions.some((p) => p.code.trim().toUpperCase() === code)) continue;
        const q = quotes[code];
        if (!q || q.source === "SYNTHETIC" || !q.bars5m || q.bars5m.length === 0) continue;

        const isEtf = isEtfCode(code, item.industry);
        const tick = twTickSize(q.close > 0 ? q.close : item.price, isEtf);
        const entry = ceilTwTick(q.bestAsk && q.bestAsk > 0 ? q.bestAsk : (q.close || item.price) + tick, isEtf);
        const stop =
          item.stopPrice > 0 && item.stopPrice < entry
            ? floorTwTick(item.stopPrice, isEtf)
            : floorTwTick(entry * 0.94, isEtf);
        if (stop >= entry || (entry - stop) / entry > 0.08) continue;
        const tp = ceilTwTick(entry * 1.15, isEtf);

        let qty = suggestShares(Math.max(dtCash, state.initialCapital * 0.5), entry, stop, false);
        while (qty > 0 && estimateOrderCost(entry, qty) > dtCash) qty--;
        if (qty <= 0) {
          skippedExpensiveCount++;
          continue;
        }
        const cost = estimateOrderCost(entry, qty);
        dtCash = Math.round(dtCash - cost);
        const lastBar = q.bars5m[q.bars5m.length - 1];
        dtPositions = [
          {
            id: `aiswing-${Date.now()}-${code}`,
            code,
            name: item.name,
            industry: item.industry,
            entry_date: todayTw,
            entry_time: nowTimeStr,
            entry_ts: lastBar.ts,
            entry_price: entry,
            shares: qty,
            initial_shares: qty,
            initial_stop: stop,
            current_stop: stop,
            take_profit: tp,
            highest_price: entry,
            lowest_price: entry,
            partial_exit_done: false,
            breakeven_done: false,
            session: "INTRADAY",
            trade_mode: "SWING",
            side: "LONG",
            note: `AI 5分K波段突破進場：${item.aiReason}`,
          },
          ...dtPositions,
        ];
        dtLogs.unshift(
          `${todayTw} ${nowTimeStr} [AI 5分K波段開倉] ${code} ${item.name} ${qty}股 @ ${entry.toFixed(
            2
          )} (停損 ${stop.toFixed(2)} · 目標 ${tp.toFixed(2)})`
        );
      }
    }

    // 3b. 5-Minute Bidirectional Day-Trade Entries (LONG + SHORT, 1,000-share lots)
    const signals = allowDayTrade
      ? buildBidirectionalDayTradeSignals({
          items: aiItems,
          quotes,
          dailyCharts,
          marketBear,
          regulatoryAlerts,
          cfg,
        })
      : [];

    for (const sig of signals) {
      if (dtPositions.length >= maxPosLimit) break;
      if (todayClosed.length + dtPositions.length >= cfg.maxTradesPerDay + (allowSwing ? 2 : 0)) break;
      if (stoppedToday.has(sig.code)) continue;
      if (dtPositions.some((p) => p.code.trim().toUpperCase() === sig.code)) continue;

      const qty = DAY_TRADE_LOT_SIZE;
      const cost = estimateOrderCost(sig.entryPrice, qty);
      if (cost > dtCash) {
        skippedExpensiveCount++;
        continue;
      }

      dtCash = Math.round(dtCash - cost);
      dtPositions = [
        {
          id: `aidt-${Date.now()}-${sig.code}-${sig.side}`,
          code: sig.code,
          name: sig.name,
          industry: sig.industry,
          entry_date: todayTw,
          entry_time: nowTimeStr,
          entry_ts: sig.entryTs,
          entry_price: sig.entryPrice,
          shares: qty,
          initial_shares: qty,
          initial_stop: sig.stopPrice,
          current_stop: sig.stopPrice,
          take_profit: sig.takeProfitPrice,
          highest_price: sig.entryPrice,
          lowest_price: sig.entryPrice,
          partial_exit_done: false,
          breakeven_done: false,
          session: "INTRADAY",
          trade_mode: "DAY_TRADE",
          side: sig.side,
          note: `AI雙向當沖(${sig.side === "SHORT" ? "放空" : "做多"})：${sig.reason}`,
        },
        ...dtPositions,
      ];
      dtLogs.unshift(
        `${todayTw} ${nowTimeStr} [AI 5分K當沖·${sig.side === "SHORT" ? "放空" : "做多"}] ${
          sig.code
        } ${sig.name} 1張 @ ${sig.entryPrice.toFixed(2)} (停損 ${sig.stopPrice.toFixed(
          2
        )} · 目標 ${sig.takeProfitPrice.toFixed(2)})`
      );
    }

    if (
      forceScan &&
      skippedExpensiveCount > 0 &&
      dtPositions.length === state.positions.length
    ) {
      dtLogs.unshift(
        `${todayTw} ${nowTimeStr} [AI當沖掃描] 有 ${skippedExpensiveCount} 檔訊號但 1 張 (1,000股) 成本超過可用現金 NT$${Math.round(
          dtCash
        ).toLocaleString()}`
      );
    }
  } else if (forceScan && blockedBySynthetic) {
    dtLogs.unshift(
      `${todayTw} ${nowTimeStr} [AI當沖保護] 偵測目前僅有合成資料（非盤中即時），已禁止 AI 當沖開倉以防失真`
    );
  }

  const changed =
    dtPositions.length !== state.positions.length ||
    dtClosed.length !== state.closedTrades.length ||
    dtCash !== state.cash ||
    autoPausedReason !== state.autoPausedReason;

  return {
    nextState: {
      ...state,
      cash: dtCash,
      positions: dtPositions,
      closedTrades: dtClosed.slice(0, 80),
      logs: dtLogs.slice(0, 40),
      lastScanAt: `${todayTw} ${nowTimeStr}`,
      autoPausedReason,
    },
    changed,
    skippedExpensiveCount,
    blockedBySynthetic,
  };
}

/**
 * Audits historical `AI_DT_STOP` trades on or before `cutoffDate` (default "2026-12-24",
 * when the legacy full-day high/low bug existed) against actual daily closing prices.
 * Whenever a SHORT closed BELOW entry_price (or a LONG closed ABOVE entry_price),
 * recalculates the trade at the real closing price with exact fees & 0.15% tax and
 * restores the exact net PnL delta to `state.cash`.
 */
export function recalculateHistoricalFalseStopDayTrades(
  state: AiDayTradeSimState,
  dailyBarsByCode: Record<string, ChartBar[]>,
  cutoffDate = "2026-12-24"
): {
  nextState: AiDayTradeSimState;
  fixedCount: number;
  pnlDeltaNtd: number;
  details: string[];
} {
  let fixedCount = 0;
  let pnlDeltaNtd = 0;
  const details: string[] = [];

  const nextClosed = state.closedTrades.map((tr) => {
    if (tr.exit_reason !== "AI_DT_STOP" || tr.exit_date > cutoffDate) {
      return tr;
    }
    const code = tr.code.trim().toUpperCase();
    const bars = dailyBarsByCode[code] ?? [];
    const bar = bars.find((b) => b.time === tr.exit_date);
    if (!bar || !Number.isFinite(bar.close) || bar.close <= 0) {
      return tr;
    }
    const side: TradeSide = tr.side === "SHORT" ? "SHORT" : "LONG";
    const closedInProfit =
      side === "SHORT" ? bar.close < tr.entry_price : bar.close > tr.entry_price;
    if (!closedInProfit) {
      return tr;
    }

    const exitPx = Number(bar.close.toFixed(2));
    const shares = tr.shares;
    const entryAmt = tr.entry_price * shares;
    const exitAmt = exitPx * shares;
    const buyAmt = side === "SHORT" ? exitAmt : entryAmt;
    const sellAmt = side === "SHORT" ? entryAmt : exitAmt;
    const buyFee = brokerFee(buyAmt);
    const sellFee = brokerFee(sellAmt);
    const tax = sellTax(sellAmt, true, code);
    const gross =
      side === "SHORT"
        ? (tr.entry_price - exitPx) * shares
        : (exitPx - tr.entry_price) * shares;
    const newNet = Math.round(gross - buyFee - sellFee - tax);
    const delta = newNet - tr.net_pnl;

    fixedCount += 1;
    pnlDeltaNtd += delta;
    details.push(
      `${tr.exit_date} ${code} ${side === "SHORT" ? "空" : "多"} ${tr.entry_price}→收盤${exitPx} (${
        tr.net_pnl >= 0 ? "+" : ""
      }${tr.net_pnl} → ${newNet >= 0 ? "+" : ""}${newNet})`
    );

    return {
      ...tr,
      exit_price: exitPx,
      gross_pnl: Math.round(gross),
      buy_fee: buyFee,
      sell_fee: sellFee,
      tax,
      net_pnl: newNet,
      exit_reason: "AI_DT_EOD_RECALC",
      note: `${tr.note || "AI當沖"}（已依真實收盤價校正舊版誤判停損）`,
    };
  });

  if (fixedCount === 0) {
    return { nextState: state, fixedCount: 0, pnlDeltaNtd: 0, details: [] };
  }

  const nextLogs = [
    `[歷史當沖校正] 已依實際收盤價修正 ${fixedCount} 筆舊版誤判停損單，回補淨損益 ${
      pnlDeltaNtd >= 0 ? "+" : ""
    }NT$${Math.round(pnlDeltaNtd).toLocaleString()}`,
    ...state.logs,
  ].slice(0, 40);

  return {
    nextState: {
      ...state,
      cash: Math.round(state.cash + pnlDeltaNtd),
      closedTrades: nextClosed,
      logs: nextLogs,
      autoPausedReason: checkRollingAutoPause(nextClosed),
    },
    fixedCount,
    pnlDeltaNtd: Math.round(pnlDeltaNtd),
    details,
  };
}
