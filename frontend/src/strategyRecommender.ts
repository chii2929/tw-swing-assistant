import { DAY_TRADE_LOT_SIZE, estimateOrderCost } from "./paperStore";
import { isInverseEtf } from "./stockLookup";
import {
  BestActionRecommendation,
  Candidate,
  ChartBar,
  IntradayBar,
  RegulatoryAlert,
  SurgeRadarItem,
} from "./types";

/**
 * Evaluates a stock across Swing Long, Intraday Day-Trade Long, Intraday Day-Trade Short,
 * and Wait/Avoid, returning a single intuitive directional bias & best-action recommendation
 * so the user doesn't have to manually toggle modes to figure out what fits best.
 */
export function recommendBestAction(params: {
  code: string;
  name?: string;
  bars?: ChartBar[];
  intradayBars?: IntradayBar[];
  candidate?: Candidate;
  surge?: SurgeRadarItem;
  fallbackPrice?: number;
  marketBear?: boolean;
  availableCash?: number;
  regulatoryAlert?: RegulatoryAlert;
  whaleDelta1w?: number | null;
}): BestActionRecommendation {
  const {
    code,
    name = "",
    bars,
    intradayBars,
    candidate,
    surge,
    fallbackPrice,
    marketBear = false,
    availableCash,
    regulatoryAlert,
    whaleDelta1w,
  } = params;

  const isInverse = isInverseEtf(code, name);
  const lastIntra =
    intradayBars && intradayBars.length > 0
      ? intradayBars[intradayBars.length - 1]
      : null;
  const lastDaily = bars && bars.length > 0 ? bars[bars.length - 1] : null;
  const prevDaily = bars && bars.length >= 2 ? bars[bars.length - 2] : null;

  const price =
    lastIntra?.close ??
    lastDaily?.close ??
    candidate?.close ??
    surge?.close ??
    fallbackPrice ??
    0;

  if (price <= 0) {
    return {
      bias: "NEUTRAL",
      biasLabel: "⚪ 暫無報價",
      bestAction: "WAIT",
      actionLabel: "⏸️ 等待報價更新",
      score: 0,
      tone: "neutral",
      recommendedMode: "SWING",
      recommendedSide: "LONG",
      reason: "尚未取得最新 K 線報價，請先刷新行情。",
      scores: { swingLong: 0, dayLong: 0, dayShort: 0 },
    };
  }

  // Hard disposition block (Quant Rule #21)
  if (candidate?.is_disposition || regulatoryAlert?.level === "DISPOSITION") {
    return {
      bias: "NEUTRAL",
      biasLabel: "🚨 處置股警戒",
      bestAction: "WAIT",
      actionLabel: "⛔ 處置股建議觀望",
      score: 15,
      tone: "sell",
      recommendedMode: "SWING",
      recommendedSide: "LONG",
      reason: "標的處於處置分盤交易期間，流動性受限且須預收款券，建議迴避。",
      scores: { swingLong: 10, dayLong: 0, dayShort: 0 },
    };
  }

  const prevClose = prevDaily?.close ?? price;
  const dayRet = surge?.day_ret ?? (prevClose > 0 ? price / prevClose - 1 : 0);
  const ma5 = lastDaily?.ma5 ?? null;
  const ma10 = lastDaily?.ma10 ?? null;
  const ma20 = lastDaily?.ma20 ?? null;
  const ma60 = lastDaily?.ma60 ?? null;
  const vwap = lastIntra?.vwap ?? null;

  const aboveMa20 = ma20 !== null && price > ma20;
  const aboveMa60 = ma60 !== null && price > ma60;
  const bullAlign = aboveMa20 && (ma60 === null || ma20! >= ma60);
  const bearAlign = ma20 !== null && price < ma20 && (ma60 === null || price < ma60);
  const bias20 = ma20 && ma20 > 0 ? price / ma20 - 1 : 0;
  const aboveVwap = vwap !== null ? price >= vwap : dayRet >= 0;

  // Inverse ETF dedicated logic
  if (isInverse) {
    if (marketBear && aboveMa20 && bias20 <= 0.05) {
      return {
        bias: "BULLISH",
        biasLabel: "🛡️ 空頭避險偏多",
        bestAction: "INVERSE_HEDGE",
        actionLabel: "🛡️ 最適合：反一短波避險",
        score: 78,
        tone: "buy",
        recommendedMode: "SWING",
        recommendedSide: "LONG",
        reason: `大盤空頭保護期順風且反一站上月線（乖離 ${(bias20 * 100).toFixed(1)}%），適合短波避險。`,
        scores: { swingLong: 78, dayLong: 45, dayShort: 10 },
      };
    }
    return {
      bias: "BEARISH",
      biasLabel: "🔴 逆風耗損",
      bestAction: "WAIT",
      actionLabel: "⏸️ 建議觀望（大盤非空頭）",
      score: 20,
      tone: "sell",
      recommendedMode: "SWING",
      recommendedSide: "LONG",
      reason: "大盤目前非空頭格局，反向 ETF 長抱具轉倉耗損風險，建議觀望。",
      scores: { swingLong: 20, dayLong: 15, dayShort: 10 },
    };
  }

  // Check if user can afford 1 whole lot (1,000 shares) for day-trading
  const oneLotCost = estimateOrderCost(price, DAY_TRADE_LOT_SIZE);
  const canAffordDayTrade = availableCash === undefined || availableCash >= oneLotCost;

  // --- Score 1: SWING LONG (0..100) ---
  let swingScore = 40;
  if (candidate?.verdict === "BUY") swingScore += 32;
  else if (candidate?.verdict === "WATCH") swingScore += 12;
  if (bullAlign) swingScore += 20;
  else if (aboveMa20) swingScore += 10;
  else if (bearAlign) swingScore -= 28;
  if (aboveMa60) swingScore += 6;
  if (ma5 !== null && price >= ma5) swingScore += 5;
  if (ma10 !== null && price >= ma10) swingScore += 4;
  if (whaleDelta1w !== null && whaleDelta1w !== undefined) {
    if (whaleDelta1w >= 0.3) swingScore += 10;
    else if (whaleDelta1w > 0) swingScore += 5;
    else if (whaleDelta1w <= -0.5) swingScore -= 8;
  }
  if (dayRet >= 0.085 || bias20 > 0.14) swingScore -= 24; // Avoid chasing limit-up / overheated
  if (marketBear) swingScore -= 18;
  swingScore = Math.max(0, Math.min(100, Math.round(swingScore)));

  // --- Score 2: DAY TRADE LONG (0..100) ---
  let dayLongScore = 35;
  if (aboveVwap) dayLongScore += 20;
  else dayLongScore -= 15;
  if (dayRet >= 0.015 && dayRet <= 0.07) dayLongScore += 22;
  else if (dayRet > 0.085) dayLongScore -= 25; // Near limit-up, hard to chase
  else if (dayRet < -0.01) dayLongScore -= 20;
  if (surge && surge.vol_ratio >= 1.4) dayLongScore += 15;
  if (aboveMa20) dayLongScore += 8;
  if (!canAffordDayTrade) dayLongScore = Math.min(dayLongScore, 35);
  dayLongScore = Math.max(0, Math.min(100, Math.round(dayLongScore)));

  // --- Score 3: DAY TRADE SHORT (0..100) ---
  let dayShortScore = 30;
  if (!aboveVwap) dayShortScore += 22;
  else dayShortScore -= 18;
  if (bearAlign) dayShortScore += 22;
  else if (!aboveMa20) dayShortScore += 12;
  else dayShortScore -= 15;
  if (dayRet <= -0.015 && dayRet >= -0.07) dayShortScore += 18;
  else if (dayRet >= 0.02) dayShortScore -= 25;
  if (marketBear) dayShortScore += 10;
  if (!canAffordDayTrade) dayShortScore = Math.min(dayShortScore, 35);
  dayShortScore = Math.max(0, Math.min(100, Math.round(dayShortScore)));

  // Determine overall directional bias
  let bias: BestActionRecommendation["bias"] = "NEUTRAL";
  let biasLabel = "🟡 震盪觀望";
  if (swingScore >= 60 || (bullAlign && dayRet >= 0)) {
    bias = "BULLISH";
    biasLabel = "🔴 偏多格局";
  } else if (bearAlign || dayShortScore >= 62 || (!aboveMa20 && dayRet <= -0.02)) {
    bias = "BEARISH";
    biasLabel = "🟢 偏空格局";
  }

  // Pick single best action
  const maxScore = Math.max(swingScore, dayLongScore, dayShortScore);

  if (dayRet >= 0.088 && !bearAlign) {
    return {
      bias: "BULLISH",
      biasLabel: "🔴 強勢近漲停",
      bestAction: "WAIT",
      actionLabel: "⏸️ 建議觀望（勿追漲停）",
      score: swingScore,
      tone: "warn",
      recommendedMode: "SWING",
      recommendedSide: "LONG",
      reason: `今日已大漲 +${(dayRet * 100).toFixed(1)}% 逼近漲停，短線風險報酬比不佳，建議等拉回或設限價不追高。`,
      scores: { swingLong: swingScore, dayLong: dayLongScore, dayShort: dayShortScore },
    };
  }

  if (maxScore < 55) {
    return {
      bias,
      biasLabel,
      bestAction: "WAIT",
      actionLabel: "⏸️ 最適合：觀望等待",
      score: maxScore,
      tone: "neutral",
      recommendedMode: "SWING",
      recommendedSide: "LONG",
      reason: !canAffordDayTrade && (dayRet >= 0.015 || dayRet <= -0.015)
        ? `趨勢不明確或可用資金不足當沖 1 張（需 NT$${oneLotCost.toLocaleString()}），建議先觀望。`
        : "目前缺乏明確多空優勢或均線糾結，建議觀望等待表態。",
      scores: { swingLong: swingScore, dayLong: dayLongScore, dayShort: dayShortScore },
    };
  }

  if (swingScore >= dayLongScore && swingScore >= dayShortScore) {
    return {
      bias: "BULLISH",
      biasLabel: "🔴 看多強勢",
      bestAction: "SWING_LONG",
      actionLabel: `📈 最適合：波段做多 (${swingScore}分)`,
      score: swingScore,
      tone: "buy",
      recommendedMode: "SWING",
      recommendedSide: "LONG",
      reason: `${bullAlign ? "均線多頭排列且站穩月線" : "站上關鍵支撐"}${
        whaleDelta1w && whaleDelta1w > 0 ? `、大戶週增 +${whaleDelta1w.toFixed(2)}%` : ""
      }，適合依限價與停損紀律布局波段多單。`,
      scores: { swingLong: swingScore, dayLong: dayLongScore, dayShort: dayShortScore },
    };
  }

  if (dayLongScore >= dayShortScore) {
    return {
      bias: "BULLISH",
      biasLabel: "🔴 盤中偏多",
      bestAction: "DAY_LONG",
      actionLabel: `⚡ 最適合：當沖做多 (${dayLongScore}分)`,
      score: dayLongScore,
      tone: "buy",
      recommendedMode: "DAY_TRADE",
      recommendedSide: "LONG",
      reason: `現價站上盤中均價(VWAP)且動能強勁 (+${(dayRet * 100).toFixed(1)}%)，適合整張當沖快進快出。`,
      scores: { swingLong: swingScore, dayLong: dayLongScore, dayShort: dayShortScore },
    };
  }

  return {
    bias: "BEARISH",
    biasLabel: "🟢 看空偏弱",
    bestAction: "DAY_SHORT",
    actionLabel: `🔻 最適合：當沖放空 (${dayShortScore}分)`,
    score: dayShortScore,
    tone: "sell",
    recommendedMode: "DAY_TRADE",
    recommendedSide: "SHORT",
    reason: `跌破月線與盤中均價轉弱 (${(dayRet * 100).toFixed(1)}%)，僅宜整張短空並嚴守停損防軋空。`,
    scores: { swingLong: swingScore, dayLong: dayLongScore, dayShort: dayShortScore },
  };
}
