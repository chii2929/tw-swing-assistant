import {
  AppSimPortfolio,
  ChartBar,
  ETFPlan,
  LocalPaperPosition,
  TradeRecord,
  TradeStats,
  UserBudgetSettings,
} from "./types";

const DB_NAME = "tw_swing_paper_db";
const DB_VERSION = 1;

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
  appSim?: AppSimPortfolio;
  finmindToken?: string;
  geminiApiKey?: string;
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

// Exact Taiwan fee/tax rules matching backend/quant/fees.py (Cathay 2.8折 = 0.399‰, no NT$20 min fee)
export function brokerFee(amount: number): number {
  if (amount <= 0) return 0;
  return Math.max(1, Math.floor(amount * 0.001425 * 0.28 + 0.5));
}

export function sellTax(amount: number): number {
  if (amount <= 0) return 0;
  return Math.floor(amount * 0.003 + 0.5);
}

export function suggestShares(
  capital: number,
  entry: number,
  stop: number
): number {
  if (entry <= 0 || stop >= entry || capital < entry) return 0;
  const byRisk = Math.floor((capital * 0.015) / (entry - stop));
  const byCap = Math.floor((capital * 0.3) / entry);
  return Math.max(1, Math.min(Math.max(1, byRisk), Math.max(1, byCap)));
}

export function estimateOrderCost(entryPrice: number, shares: number): number {
  if (entryPrice <= 0 || shares <= 0) return 0;
  const amt = entryPrice * shares;
  return Math.round(amt + brokerFee(amt));
}

export function estimateNetPnl(
  entryPrice: number,
  exitPrice: number,
  shares: number
): number {
  if (entryPrice <= 0 || exitPrice <= 0 || shares <= 0) return 0;
  const buyAmt = entryPrice * shares;
  const sellAmt = exitPrice * shares;
  return Math.round(
    sellAmt - buyAmt - brokerFee(buyAmt) - brokerFee(sellAmt) - sellTax(sellAmt)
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
  note?: string
): TradeRecord {
  const totalBuyFee = brokerFee(pos.entry_price * pos.initial_shares);
  const priorClosed = pos.initial_shares - pos.shares;
  const buyFee = isFinal
    ? totalBuyFee -
      (priorClosed > 0
        ? Math.round((totalBuyFee * priorClosed) / pos.initial_shares)
        : 0)
    : Math.round((totalBuyFee * closedShares) / pos.initial_shares);

  const sellAmt = exitPrice * closedShares;
  const sf = brokerFee(sellAmt);
  const tax = sellTax(sellAmt);
  const gross = (exitPrice - pos.entry_price) * closedShares;
  const net = gross - buyFee - sf - tax;
  const riskUnit = pos.entry_price - pos.initial_stop;
  const rMult = riskUnit > 0 ? net / (riskUnit * closedShares) : null;

  return {
    code: pos.code,
    name: pos.name,
    entry_date: pos.entry_date,
    exit_date: exitDate,
    entry_price: pos.entry_price,
    exit_price: exitPrice,
    shares: closedShares,
    gross_pnl: Math.round(gross),
    buy_fee: buyFee,
    sell_fee: sf,
    tax,
    net_pnl: Math.round(net),
    r_multiple: rMult !== null ? Number(rMult.toFixed(2)) : null,
    hold_days: holdDays,
    exit_reason: reason,
    note: note ?? pos.note,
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
  const latest = bars && bars.length > 0 ? bars[bars.length - 1] : null;
  const prevBar = bars && bars.length >= 2 ? bars[bars.length - 2] : null;
  const hasNewBar = latest !== null && latest.time > pos.entry_date;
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

  let recStop = pos.current_stop;
  const riskUnit = pos.entry_price - pos.initial_stop;
  if (riskUnit > 0 && currentPrice - pos.entry_price >= riskUnit) {
    recStop = Math.max(recStop, Number((pos.entry_price * 1.01).toFixed(2)));
  }
  const peakProfit = Math.max(currentPrice, peakHigh) / pos.entry_price - 1;
  if (peakProfit > 0.3) {
    const trailHigh = peakHigh * 0.93;
    const ma5 = latest?.ma5 ?? trailHigh;
    recStop = Math.max(recStop, Number(Math.max(ma5, trailHigh).toFixed(2)));
  }

  const profitPct = pos.entry_price > 0 ? currentPrice / pos.entry_price - 1 : 0;
  const distanceToStopPct =
    currentPrice > 0 ? (currentPrice - pos.current_stop) / currentPrice : 0;
  const isBear = Boolean(marketCtx?.bear);
  const isCaution = marketCtx?.globalRegime === "CAUTION";
  const belowMa5 =
    latest?.ma5 !== null && latest?.ma5 !== undefined && currentPrice < latest.ma5;
  const belowMa10 =
    latest?.ma10 !== null && latest?.ma10 !== undefined && currentPrice < latest.ma10;
  const belowMa20 =
    latest?.ma20 !== null && latest?.ma20 !== undefined && currentPrice < latest.ma20;
  const pullbackFromPeak = peakHigh > 0 ? (peakHigh - currentPrice) / peakHigh : 0;

  let actionBadge = "續抱監控中";
  let actionTone: EvaluatedPosition["actionTone"] = "neutral";
  let advice: PositionRiskAdvice = {
    action: "HOLD",
    riskLevel: isBear || isCaution ? "MEDIUM" : "LOW",
    reducePct: 0,
    reduceShares: 0,
    addShares: 0,
    reason: "趨勢與停損距離健康，維持原部位續抱觀察。",
  };

  const calcReduceShares = (pct: number) => {
    if (pct >= 100) return pos.shares;
    if (pct <= 0 || pos.shares <= 0) return 0;
    return Math.min(pos.shares, Math.max(1, Math.round((pos.shares * pct) / 100)));
  };

  const checkLow = hasNewBar && latest ? latest.low : currentPrice;
  if (checkLow <= pos.current_stop) {
    actionBadge = "🔴 觸及停損！建議全數出場 (100%)";
    actionTone = "danger";
    advice = {
      action: "EXIT",
      riskLevel: "HIGH",
      reducePct: 100,
      reduceShares: pos.shares,
      addShares: 0,
      reason: `盤中低點 ${checkLow.toFixed(2)} 已跌破停損線 ${pos.current_stop.toFixed(2)}，嚴守紀律全數出場保護本金。`,
    };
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

  const unrealizedPnl = Math.round((currentPrice - pos.entry_price) * pos.shares);

  return {
    pos: { ...pos, highest_price: peakHigh },
    currentPrice,
    prevClose,
    dayChangePct,
    latestDate,
    unrealizedPnl,
    unrealizedPct: profitPct,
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

  return {
    ...basePlan,
    total_capital: Math.round(totalCap),
    monthly_budget: Math.round(s.monthlyNewBudget),
    etf_pool_target_ntd: Math.round(totalCap * (w6208 + w631l)),
    swing_pool_target_ntd: Math.round(totalCap * wSwing),
    monthly_to_swing_ntd: mNtdSwing,
    etf_006208: {
      ...basePlan.etf_006208,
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
