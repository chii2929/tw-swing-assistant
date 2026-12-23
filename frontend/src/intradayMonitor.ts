import { fetchLatestBarsForCode } from "./aiDoctor";
import { floorTwTick } from "./paperStore";
import { isEtfCode, isInverseEtf } from "./stockLookup";
import { getTaiwanTimeString } from "./timeUtils";
import {
  Candidate,
  ChartBar,
  IntradayBar,
  IntradayDataSource,
  StopLossAlertEvent,
  SurgeRadarItem,
  TradeMode,
  TradeSide,
} from "./types";

export interface IntradayQuoteSnapshot {
  code: string;
  date: string;
  lastTime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  prevClose: number;
  dayRet: number;
  volume: number;
  vwap: number;
  bars5m: IntradayBar[];
  oddLot?: import("./types").OddLotQuote;
  source?: IntradayDataSource;
  bestBid?: number;
  bestAsk?: number;
  delaySec?: number;
}

export interface AiIntradaySimItem {
  code: string;
  name: string;
  industry: string;
  price: number;
  dayRet: number;
  vwap: number;
  stopPrice: number;
  limitBuyPrice: number;
  suggestedShares: number;
  aiAction: "AI_BUY_BREAKOUT" | "AI_DAYTRADE_LONG" | "AI_HOLD" | "AI_STOP_OUT" | "AI_WAIT";
  aiLabel: string;
  aiTone: "buy" | "good" | "warn" | "danger";
  aiReason: string;
}

/**
 * Deterministic 5-minute intraday session bar builder anchored to real OHLCV
 * when running as a static GitHub Pages PWA without local FastAPI proxy.
 */
export function buildSession5mFromDailyBar(bar: ChartBar, codeSeed: string): IntradayBar[] {
  const [y, m, d] = bar.time.split("-").map(Number);
  if (!y || !m || !d) return [];
  const baseTs = Math.floor(Date.UTC(y, m - 1, d, 9, 0, 0) / 1000);
  const steps = 54; // 09:00 ~ 13:25 (54 x 5m = 270 mins)
  let seed = 0;
  for (let i = 0; i < codeSeed.length; i++) {
    seed = (seed * 31 + codeSeed.charCodeAt(i)) % 10007;
  }
  const bull = bar.close >= bar.open;
  const highIdx = bull ? 38 : 14;
  const lowIdx = bull ? 12 : 40;

  const closes: number[] = [];
  for (let k = 0; k < steps; k++) {
    let target = bar.open + ((bar.close - bar.open) * k) / (steps - 1);
    if (k <= lowIdx && !bull) {
      const w = Math.sin((Math.PI * k) / Math.max(1, lowIdx));
      target = target - (target - bar.low) * 0.45 * w;
    } else if (k <= highIdx && bull) {
      const w = Math.sin((Math.PI * k) / Math.max(1, highIdx));
      target = target + (bar.high - target) * 0.4 * w;
    }
    const wave = Math.sin((k + (seed % 11)) * 0.55) * (bar.high - bar.low) * 0.08;
    const clamped = Math.min(bar.high, Math.max(bar.low, target + wave));
    closes.push(k === steps - 1 ? bar.close : Number(clamped.toFixed(2)));
  }

  const out: IntradayBar[] = [];
  let cumPv = 0;
  let cumV = 0;
  const avgVol = Math.max(100, Math.round(bar.volume / steps));

  for (let k = 0; k < steps; k++) {
    const ts = baseTs + (k + 1) * 300;
    const dt = new Date(ts * 1000);
    const label = `${String(dt.getUTCHours()).padStart(2, "0")}:${String(dt.getUTCMinutes()).padStart(2, "0")}`;
    const o = k === 0 ? bar.open : closes[k - 1];
    const c = closes[k];
    let hi = Math.max(o, c) + (bar.high - bar.low) * 0.04;
    let lo = Math.min(o, c) - (bar.high - bar.low) * 0.04;
    if (k === highIdx) hi = bar.high;
    if (k === lowIdx) lo = bar.low;
    hi = Number(Math.min(bar.high, Math.max(hi, o, c)).toFixed(2));
    lo = Number(Math.max(bar.low, Math.min(lo, o, c)).toFixed(2));
    // U-shaped intraday volume profile (higher at open & close)
    const uFactor = k < 6 || k > 47 ? 1.7 : 0.8;
    const v = Math.round(avgVol * uFactor);
    cumPv += ((hi + lo + c) / 3) * v;
    cumV += v;
    const vwap = cumV > 0 ? Number((cumPv / cumV).toFixed(2)) : c;
    const sub5 = closes.slice(Math.max(0, k - 4), k + 1);
    const sub12 = closes.slice(Math.max(0, k - 11), k + 1);
    out.push({
      date: bar.time,
      ts,
      label,
      open: Number(o.toFixed(2)),
      high: hi,
      low: lo,
      close: c,
      volume: v,
      vwap,
      ma5: Number((sub5.reduce((a, b) => a + b, 0) / sub5.length).toFixed(2)),
      ma12: Number((sub12.reduce((a, b) => a + b, 0) / sub12.length).toFixed(2)),
      source: "SYNTHETIC",
    });
  }
  return out;
}

/**
 * Silent 5-minute batch fetcher:
 *  1. Queries `/api/intraday?codes=...` when local FastAPI backend is running (live Yahoo 5m bars).
 *  2. Gracefully falls back to FinMind daily bars + snapshot intraday_charts without throwing or spamming.
 */
export async function fetchSilentIntradayBatch(
  codes: string[],
  existingDaily: Record<string, ChartBar[]>,
  existingIntra: Record<string, IntradayBar[]>,
  finmindToken?: string,
  intradayProxyUrl?: string,
  fugleApiKey?: string
): Promise<{
  quotes: Record<string, IntradayQuoteSnapshot>;
  updatedDaily: Record<string, ChartBar[]>;
  updatedIntra: Record<string, IntradayBar[]>;
}> {
  const unique = Array.from(new Set(codes.map((c) => c.trim().toUpperCase()).filter(Boolean)));
  const quotes: Record<string, IntradayQuoteSnapshot> = {};
  const updatedDaily: Record<string, ChartBar[]> = {};
  const updatedIntra: Record<string, IntradayBar[]> = {};
  if (!unique.length) return { quotes, updatedDaily, updatedIntra };

  // 1. Try user's Cloudflare Worker live proxy (chunked by 25 codes so >30 stocks NEVER get dropped)
  //    OR local FastAPI `/api/intraday`
  const baseProxy = intradayProxyUrl?.trim().replace(/\/+$/, "");
  const codeChunks: string[][] = [];
  for (let i = 0; i < unique.length; i += 25) {
    codeChunks.push(unique.slice(i, i + 25));
  }
  const cacheBust = Date.now();
  await Promise.all(
    codeChunks.map(async (chunk) => {
      const intradayEndpoint = baseProxy
        ? `${baseProxy}?codes=${encodeURIComponent(chunk.join(","))}&t=${cacheBust}`
        : `/api/intraday?codes=${encodeURIComponent(chunk.join(","))}&t=${cacheBust}`;
      try {
        const reqHeaders: Record<string, string> = {};
        if (fugleApiKey && fugleApiKey.trim()) {
          reqHeaders["X-Fugle-Key"] = fugleApiKey.trim();
        }
        const res = await fetch(intradayEndpoint, { cache: "no-store", headers: reqHeaders });
        if (!res.ok) return;
        const contentType = res.headers.get("content-type") || "";
        if (!contentType.includes("application/json")) return;
        const payload = await res.json();
        const items = payload?.items || {};
        Object.entries(items).forEach(([code, raw]) => {
          const it = raw as {
            code: string;
            date: string;
            last_time: string;
            open: number;
            high: number;
            low: number;
            close: number;
            prev_close: number;
            day_ret: number;
            volume: number;
            vwap: number;
            bars_5m: IntradayBar[];
            source?: IntradayDataSource;
            best_bid?: number;
            best_ask?: number;
            delay_sec?: number;
            odd_lot?: {
              price: number;
              bid: number;
              ask: number;
              prev_close?: number;
              volume?: number;
              time?: string;
              source?: "TWSE_ODD_LIVE" | "FINMIND_ODD_EOD" | "ESTIMATED_SPREAD";
            };
          };
          const resolvedSource: IntradayDataSource = it.source ?? "MIS";
          const bars5m =
            it.bars_5m && it.bars_5m.length > 0
              ? it.bars_5m.map((b) => ({ ...b, source: b.source ?? resolvedSource }))
              : existingIntra[code] ?? [];
          if (bars5m.length > 0) updatedIntra[code] = bars5m;
          quotes[code] = {
            code,
            date: it.date,
            lastTime: it.last_time,
            open: it.open,
            high: it.high,
            low: it.low,
            close: it.close,
            prevClose: it.prev_close,
            dayRet: it.day_ret,
            volume: it.volume,
            vwap: it.vwap,
            bars5m,
            source: resolvedSource,
            bestBid: it.best_bid && it.best_bid > 0 ? it.best_bid : undefined,
            bestAsk: it.best_ask && it.best_ask > 0 ? it.best_ask : undefined,
            delaySec: typeof it.delay_sec === "number" ? it.delay_sec : undefined,
            oddLot: it.odd_lot
              ? {
                  price: it.odd_lot.price,
                  bid: it.odd_lot.bid,
                  ask: it.odd_lot.ask,
                  volume: it.odd_lot.volume ?? 0,
                  time: it.odd_lot.time,
                  source: it.odd_lot.source ?? "TWSE_ODD_LIVE",
                }
              : undefined,
          };

          // Immediately sync latest official/intraday close into daily bars so AppSimPanel & charts update on first click!
          const prevBars = existingDaily[code] ?? [];
          if (it.close > 0 && it.date) {
            const lastB = prevBars[prevBars.length - 1];
            if (lastB && lastB.time === it.date) {
              const nextBars = [...prevBars];
              nextBars[nextBars.length - 1] = {
                ...lastB,
                open: it.open > 0 ? it.open : lastB.open,
                high: Math.max(lastB.high, it.high, it.close),
                low: it.low > 0 ? Math.min(lastB.low, it.low, it.close) : lastB.low,
                close: it.close,
                volume: it.volume > 0 ? it.volume : lastB.volume,
              };
              updatedDaily[code] = nextBars;
            } else if (!lastB || it.date > lastB.time) {
              const appended: ChartBar = {
                time: it.date,
                open: it.open > 0 ? it.open : it.close,
                high: it.high > 0 ? it.high : it.close,
                low: it.low > 0 ? it.low : it.close,
                close: it.close,
                volume: it.volume,
                ma5: lastB?.ma5 ?? null,
                ma10: lastB?.ma10 ?? null,
                ma20: lastB?.ma20 ?? null,
                ma60: lastB?.ma60 ?? null,
              };
              updatedDaily[code] = [...prevBars, appended].slice(-80);
            }
          }
        });
      } catch {
        // Static GitHub Pages mode -> continue to FinMind fallback silently
      }
    })
  );

  // 2. Fetch daily bars via FinMind for any codes missing intraday quotes OR missing daily K-line history!
  const needDaily = unique.filter(
    (c) => !quotes[c] || !(existingDaily[c] && existingDaily[c].length > 0)
  );
  await Promise.all(
    needDaily.map(async (code) => {
      let daily = existingDaily[code] ?? [];
      try {
        const fresh = await fetchLatestBarsForCode(code, finmindToken);
        if (fresh.length > 0) {
          daily = fresh;
          updatedDaily[code] = fresh;
        }
      } catch {
        // Keep existing cached daily bars
      }
      if (!daily.length || quotes[code]) return;
      const last = daily[daily.length - 1];
      const prev = daily.length >= 2 ? daily[daily.length - 2] : last;
      const hadExistingRealIntra =
        existingIntra[code] &&
        existingIntra[code].length > 0 &&
        existingIntra[code].every((b) => b.source !== "SYNTHETIC");
      const bars5m = hadExistingRealIntra
        ? existingIntra[code]
        : buildSession5mFromDailyBar(last, code);
      updatedIntra[code] = bars5m;
      const vwap = bars5m.length > 0 ? bars5m[bars5m.length - 1].vwap : last.close;
      quotes[code] = {
        code,
        date: last.time,
        lastTime: bars5m.length > 0 ? bars5m[bars5m.length - 1].label : "13:30",
        open: last.open,
        high: last.high,
        low: last.low,
        close: last.close,
        prevClose: prev.close,
        dayRet: prev.close > 0 ? last.close / prev.close - 1 : 0,
        volume: last.volume,
        vwap,
        bars5m,
        source: hadExistingRealIntra ? "YAHOO" : "SYNTHETIC",
      };
    })
  );

  return { quotes, updatedDaily, updatedIntra };
}

const ALERT_DEDUP_KEY = "tw_swing_stoploss_alerted_v1";

function loadAlertedSet(): Set<string> {
  try {
    const raw = localStorage.getItem(ALERT_DEDUP_KEY);
    if (!raw) return new Set();
    return new Set(JSON.parse(raw));
  } catch {
    return new Set();
  }
}

function saveAlertedSet(set: Set<string>): void {
  try {
    localStorage.setItem(ALERT_DEDUP_KEY, JSON.stringify(Array.from(set).slice(-200)));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Sends notification ONLY when a tracked/held stock touches or breaches its stop-loss price.
 * Supports:
 *   1. Browser / PWA OS System Notification
 *   2. Direct Telegram Bot push (if user configured bot token + chat id in PWA)
 *   3. Backend `/api/notify/stop-loss` Telegram push (uses `.env` credentials)
 */
export async function dispatchStopLossAlertIfNeeded(params: {
  dateKey: string;
  code: string;
  name: string;
  source: string;
  tradeMode: TradeMode;
  side: TradeSide;
  currentPrice: number;
  intradayLow: number;
  intradayHigh: number;
  stopPrice: number;
  shares: number;
  telegramBotToken?: string;
  telegramChatId?: string;
  cloudAlertedKeys?: string[];
}): Promise<StopLossAlertEvent | null> {
  const {
    dateKey,
    code,
    name,
    source,
    tradeMode,
    side,
    currentPrice,
    intradayLow,
    intradayHigh,
    stopPrice,
    shares,
    telegramBotToken,
    telegramChatId,
    cloudAlertedKeys,
  } = params;
  if (stopPrice <= 0 || currentPrice <= 0) return null;

  const extreme = side === "SHORT" ? Math.max(currentPrice, intradayHigh) : Math.min(currentPrice, intradayLow);
  const breached = side === "SHORT" ? extreme >= stopPrice : extreme <= stopPrice;
  if (!breached) return null;

  // Unified dedup key matching backend `gist_cloud_monitor.py` (`{date}:{code}:{side}:{stop:.2f}`)
  const dedupId = `${dateKey}:${code}:${side}:${stopPrice.toFixed(2)}`;
  const alerted = loadAlertedSet();
  if (alerted.has(dedupId) || (cloudAlertedKeys ?? []).includes(dedupId)) {
    return null;
  }

  const modeLbl = tradeMode === "DAY_TRADE" ? "當沖" : "波段";
  const dirLbl = side === "SHORT" ? "突破空單停損" : "跌破多單停損";
  const title = `🚨 停損觸價警報：${code} ${name}`;
  const body = `[${source}·${modeLbl}] 現價 ${currentPrice.toFixed(2)} (極值 ${extreme.toFixed(
    2
  )}) 已${dirLbl} ${stopPrice.toFixed(2)}！`;

  // 1. OS / Browser Notification
  if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
    try {
      new Notification(title, { body });
    } catch {
      // ignore on unsupported mobile WebView
    }
  }

  // 2. Telegram Push (Backend API first, then direct client Bot API if user saved keys)
  let telegramSent = false;
  try {
    const r = await fetch("/api/notify/stop-loss", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code,
        name,
        current_price: currentPrice,
        intraday_low: extreme,
        stop_price: stopPrice,
        shares,
        trade_mode: tradeMode,
        side,
        bot_token: telegramBotToken || undefined,
        chat_id: telegramChatId || undefined,
      }),
    });
    if (r.ok) {
      const j = await r.json();
      telegramSent = Boolean(j?.sent);
    }
  } catch {
    // Fallback to direct browser -> Telegram Bot API when hosted on GitHub Pages
  }

  if (!telegramSent && telegramBotToken?.trim() && telegramChatId?.trim()) {
    try {
      const tgText =
        `🚨 停損觸價警報｜${code} ${name}${shares > 0 ? ` (${shares}股)` : ""}\n` +
        `• 來源：${source} (${modeLbl})\n` +
        `• 最新價：${currentPrice.toFixed(2)}（盤中極值 ${extreme.toFixed(2)}）\n` +
        `• 停損價：${stopPrice.toFixed(2)}\n` +
        `👉 已觸及防守停損線，請立即檢視處理！`;
      const tgRes = await fetch(
        `https://api.telegram.org/bot${telegramBotToken.trim()}/sendMessage`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: telegramChatId.trim(),
            text: tgText,
            disable_web_page_preview: true,
          }),
        }
      );
      if (tgRes.ok) telegramSent = true;
    } catch {
      // ignore network error; do not mark tg dedup so next cycle retries!
    }
  }

  // Always persist dedupId so this stop-loss alert fires at most ONCE per trading day
  alerted.add(dedupId);
  saveAlertedSet(alerted);

  const hhmmss = getTaiwanTimeString(new Date(), true);
  return {
    id: `${Date.now()}-${code}`,
    triggeredAt: hhmmss,
    code,
    name,
    source,
    tradeMode,
    side,
    currentPrice,
    extremePrice: extreme,
    stopPrice,
    shares,
    telegramSent,
  };
}

export async function sendTestTelegramStopLoss(
  botToken: string,
  chatId: string
): Promise<{ ok: boolean; error?: string }> {
  const tk = botToken.trim();
  const cid = chatId.trim();
  if (!tk || !cid) {
    return { ok: false, error: "請先填入 Telegram Bot Token 與 Chat ID" };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${tk}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: cid,
        text: "✅ 停損觸價警報測試成功！\n之後盤中只要你的模擬倉或自選股觸及停損價，系統會立即發送 Telegram 通知給你（非營業日不會打擾）。",
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { ok: false, error: String(err?.description || `HTTP ${res.status}`) };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "網路連線失敗" };
  }
}

/**
 * Runs simultaneously on every 5-minute refresh cycle:
 * Re-screens all monitored + AI-recommended stocks using live 5-min price, VWAP, and stop-loss rules.
 */
export function runAiIntradayScreen(params: {
  targets: {
    code: string;
    name: string;
    industry: string;
    stopPrice: number;
    limitBuyPrice: number;
    suggestedShares: number;
  }[];
  quotes: Record<string, IntradayQuoteSnapshot>;
  candidates: Candidate[];
  surgeList: SurgeRadarItem[];
  marketBear: boolean;
}): AiIntradaySimItem[] {
  const { targets, quotes, candidates, surgeList, marketBear } = params;
  const candMap = new Map(candidates.map((c) => [c.code, c]));
  const surgeMap = new Map(surgeList.map((s) => [s.code, s]));

  return targets.map((t) => {
    const isEtf = isEtfCode(t.code, t.industry);
    const isInv = isInverseEtf(t.code, t.name);
    const q = quotes[t.code];
    const price = q?.close ?? candMap.get(t.code)?.close ?? surgeMap.get(t.code)?.close ?? t.limitBuyPrice;
    const low = q?.low ?? price;
    const dayRet = q?.dayRet ?? surgeMap.get(t.code)?.day_ret ?? 0;
    const vwap = q?.vwap ?? price;
    const stop = t.stopPrice > 0 ? t.stopPrice : floorTwTick(price * (isInv ? 0.965 : 0.94), isEtf);
    const limitBuy = t.limitBuyPrice > 0 ? t.limitBuyPrice : floorTwTick(price * 1.015, isEtf);

    if (low <= stop) {
      return {
        code: t.code,
        name: t.name,
        industry: t.industry,
        price,
        dayRet,
        vwap,
        stopPrice: stop,
        limitBuyPrice: limitBuy,
        suggestedShares: t.suggestedShares,
        aiAction: "AI_STOP_OUT",
        aiLabel: "🔴 AI 盤中觸停損出場",
        aiTone: "danger",
        aiReason: `盤中低點 ${low.toFixed(2)} <= 停損 ${stop.toFixed(2)}，AI 模擬自動執行停損剔除。`,
      };
    }

    if (isInv) {
      if (marketBear && price >= vwap && dayRet >= 0.004 && dayRet < 0.045) {
        return {
          code: t.code,
          name: t.name,
          industry: t.industry,
          price,
          dayRet,
          vwap,
          stopPrice: stop,
          limitBuyPrice: limitBuy,
          suggestedShares: t.suggestedShares,
          aiAction: "AI_BUY_BREAKOUT",
          aiLabel: "🟢 AI 反一空頭順風達標",
          aiTone: "buy",
          aiReason: `大盤處於空頭順風期，反一守穩盤中均價線 VWAP (${vwap.toFixed(
            2
          )}) 且未過度追高，適合短波段避險/價差（ETF稅 0.1%）。`,
        };
      }
      if (!marketBear) {
        return {
          code: t.code,
          name: t.name,
          industry: t.industry,
          price,
          dayRet,
          vwap,
          stopPrice: stop,
          limitBuyPrice: limitBuy,
          suggestedShares: t.suggestedShares,
          aiAction: "AI_WAIT",
          aiLabel: "⚠️ 大盤多頭逆風（反一勿久抱）",
          aiTone: "warn",
          aiReason: `目前大盤位於多頭環境，反向 ETF 具波動與轉倉耗損，僅宜急跌短打或逢彈減碼。`,
        };
      }
    }

    if (!marketBear && price >= vwap && dayRet >= 0.025 && dayRet < 0.075 && price <= limitBuy * 1.01) {
      return {
        code: t.code,
        name: t.name,
        industry: t.industry,
        price,
        dayRet,
        vwap,
        stopPrice: stop,
        limitBuyPrice: limitBuy,
        suggestedShares: t.suggestedShares,
        aiAction: "AI_BUY_BREAKOUT",
        aiLabel: "🟢 AI 盤中突破達標 (波段/當沖)",
        aiTone: "buy",
        aiReason: `站穩均價線 VWAP (${vwap.toFixed(2)}) 且漲幅 +${(dayRet * 100).toFixed(
          1
        )}% 位於漲停前起漲甜蜜區，AI 模擬篩選通過！`,
      };
    }

    if (price >= vwap && dayRet >= 0.012 && dayRet < 0.075) {
      return {
        code: t.code,
        name: t.name,
        industry: t.industry,
        price,
        dayRet,
        vwap,
        stopPrice: stop,
        limitBuyPrice: limitBuy,
        suggestedShares: t.suggestedShares,
        aiAction: "AI_DAYTRADE_LONG",
        aiLabel: "⚡ AI 盤中當沖偏多",
        aiTone: "good",
        aiReason: `現價守穩盤中均價線 ${vwap.toFixed(2)} 之上，適合短線當沖（稅 0.15%）快進快出。`,
      };
    }

    if (dayRet >= 0.085) {
      return {
        code: t.code,
        name: t.name,
        industry: t.industry,
        price,
        dayRet,
        vwap,
        stopPrice: stop,
        limitBuyPrice: limitBuy,
        suggestedShares: t.suggestedShares,
        aiAction: "AI_HOLD",
        aiLabel: "🔥 高檔強勢鎖利（勿追高）",
        aiTone: "warn",
        aiReason: `漲幅已達 +${(dayRet * 100).toFixed(1)}% 逼近漲停，已持有者續抱防守，空手者不追高。`,
      };
    }

    return {
      code: t.code,
      name: t.name,
      industry: t.industry,
      price,
      dayRet,
      vwap,
      stopPrice: stop,
      limitBuyPrice: limitBuy,
      suggestedShares: t.suggestedShares,
      aiAction: "AI_WAIT",
      aiLabel: price >= vwap ? "🛡️ 守穩續抱觀察" : "⏳ 均價線下等待轉強",
      aiTone: "warn",
      aiReason:
        price >= vwap
          ? `守穩停損 ${stop.toFixed(2)} 與 VWAP ${vwap.toFixed(2)}，維持觀察續抱。`
          : `暫時低於盤中均價線 ${vwap.toFixed(2)}，AI 等待站回均價線再出手。`,
    };
  });
}
