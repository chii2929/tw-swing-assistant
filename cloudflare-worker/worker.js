/**
 * Free Cloudflare Worker: Real-Time Taiwan Stock, ETF, Odd-Lot & Emerging (興櫃) Quote Proxy
 * Free tier: 100,000 requests/day.
 *
 * Endpoints:
 *   - GET ?codes=2330,00631L       -> Live 5m K-bars + official TWSE/TPEX MIS real-time/closing price + exact odd-lot quotes
 *   - GET ?daily=6919              -> 6-month daily OHLCV bars via Yahoo (.TW / .TWO) — supports 興櫃 (Emerging) stocks!
 */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Fugle-Key",
};

function parseNum(raw) {
  if (raw === null || raw === undefined) return 0;
  const s = String(raw).replace(/,/g, "").trim();
  if (!s || s === "-" || s === "--" || s === "N/A") return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function parseTwseFirstPrice(raw) {
  if (!raw || typeof raw !== "string") return 0;
  const first = raw.split("_").find((p) => p && p !== "-" && Number(p) > 0);
  return first ? Number(Number(first).toFixed(2)) : 0;
}

function chunkArray(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const cur = idx++;
      results[cur] = await fn(items[cur]);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Official TWSE/TPEX MIS real-time & exact 13:30 closing quotes (chunked by 8 codes = 16 channels
 * so MIS never truncates or rejects oversized ex_ch queries).
 */
async function fetchTwseOfficialBatch(codes) {
  const out = {};
  const chunks = chunkArray(codes, 8);
  await Promise.all(
    chunks.map(async (group) => {
      const channels = [];
      for (const c of group) {
        channels.push(`tse_${c}.tw`);
        channels.push(`otc_${c}.tw`);
      }
      const url = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(channels.join("|"))}&json=1&delay=0`;
      try {
        const res = await fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0",
            Referer: "https://mis.twse.com.tw/stock/fibest.jsp",
          },
          cf: { cacheTtl: 5 },
        });
        if (!res.ok) return;
        const json = await res.json();
        const list = Array.isArray(json?.msgArray) ? json.msgArray : [];
        for (const row of list) {
          const code = String(row?.c || "").trim().toUpperCase();
          const name = String(row?.n || "").trim();
          const prevClose = parseNum(row?.y);
          // Skip phantom empty channel (e.g. otc_2330.tw when 2330 is tse)
          if (!code || !name || prevClose <= 0) continue;

          const lastTrade = parseNum(row?.z);
          const trialPx = parseNum(row?.pz);
          const bestBid = parseTwseFirstPrice(row?.b);
          const bestAsk = parseTwseFirstPrice(row?.a);
          const close = lastTrade > 0 ? lastTrade : trialPx > 0 ? trialPx : bestBid || bestAsk || prevClose;
          const open = parseNum(row?.o) || close;
          const high = parseNum(row?.h) || Math.max(open, close);
          const low = parseNum(row?.l) || Math.min(open, close);
          // MIS `v` for board lots is in 張 (lots of 1,000 shares)
          const volLots = parseNum(row?.v);
          const rawDate = String(row?.d || "");
          const dateStr =
            rawDate.length === 8
              ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
              : "";
          const timeStr = String(row?.t || "").slice(0, 5);

          out[code] = {
            code,
            name,
            date: dateStr,
            last_time: timeStr || "13:30",
            open: Number(open.toFixed(2)),
            high: Number(high.toFixed(2)),
            low: Number(low.toFixed(2)),
            close: Number(close.toFixed(2)),
            prev_close: Number(prevClose.toFixed(2)),
            day_ret: prevClose > 0 ? Number((close / prevClose - 1).toFixed(4)) : 0,
            volume: Math.round(volLots * 1000),
            best_bid: bestBid > 0 ? bestBid : 0,
            best_ask: bestAsk > 0 ? bestAsk : 0,
          };
        }
      } catch {
        // gracefully ignore MIS timeout
      }
    })
  );
  return out;
}

/**
 * Official TWSE/TPEX MIS Odd-Lot quotes (`getOddInfo.jsp`), chunked by 8 codes and filtering
 * phantom channels so odd-lot price, best bid, best ask & volume are always accurate.
 */
async function fetchTwseOddLots(codes) {
  const out = {};
  if (!codes.length) return out;
  const chunks = chunkArray(codes, 8);
  await Promise.all(
    chunks.map(async (group) => {
      const channels = [];
      for (const c of group) {
        channels.push(`tse_${c}.tw`);
        channels.push(`otc_${c}.tw`);
      }
      const url = `https://mis.twse.com.tw/stock/api/getOddInfo.jsp?ex_ch=${encodeURIComponent(channels.join("|"))}&json=1&delay=0`;
      try {
        const res = await fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0",
            Referer: "https://mis.twse.com.tw/stock/odd.jsp",
          },
          cf: { cacheTtl: 5 },
        });
        if (!res.ok) return;
        const json = await res.json();
        const list = Array.isArray(json?.msgArray) ? json.msgArray : [];
        for (const row of list) {
          const code = String(row?.c || "").trim().toUpperCase();
          const name = String(row?.n || "").trim();
          const refPx = parseNum(row?.y);
          if (!code || !name || refPx <= 0) continue;

          const lastPx = parseNum(row?.z);
          const trialPx = parseNum(row?.pz);
          const bestBid = parseTwseFirstPrice(row?.b);
          const bestAsk = parseTwseFirstPrice(row?.a);
          const vol = Math.round(parseNum(row?.v));
          const price =
            lastPx > 0
              ? lastPx
              : trialPx > 0
              ? trialPx
              : bestBid > 0 && bestAsk > 0
              ? Number(((bestBid + bestAsk) / 2).toFixed(2))
              : bestBid || bestAsk;
          if (price > 0) {
            out[code] = {
              price: Number(price.toFixed(2)),
              bid: bestBid > 0 ? bestBid : Number(price.toFixed(2)),
              ask: bestAsk > 0 ? bestAsk : Number(price.toFixed(2)),
              prev_close: Number(refPx.toFixed(2)),
              volume: vol,
              time: String(row?.t || ""),
              source: "TWSE_ODD_LIVE",
            };
          }
        }
      } catch {
        // gracefully ignore
      }
    })
  );
  return out;
}

async function fetchYahoo5m(code) {
  const clean = String(code || "").trim().toUpperCase();
  if (!clean) return null;
  for (const suffix of [".TW", ".TWO"]) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(clean + suffix)}?interval=5m&range=1d`;
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0" },
        cf: { cacheTtl: 10 },
      });
      if (!res.ok) continue;
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result) continue;

      const meta = result.meta || {};
      const tsList = result.timestamp || [];
      const q = result.indicators?.quote?.[0] || {};
      const opens = q.open || [];
      const highs = q.high || [];
      const lows = q.low || [];
      const closes = q.close || [];
      const vols = q.volume || [];

      const bars5m = [];
      let cumPv = 0;
      let cumV = 0;
      const closeHist = [];

      for (let i = 0; i < tsList.length; i++) {
        const c = closes[i];
        const o = opens[i] ?? c;
        const h = highs[i] ?? c;
        const l = lows[i] ?? c;
        const v = vols[i] ?? 0;
        if (c == null || c <= 0) continue;

        const twDate = new Date((tsList[i] + 8 * 3600) * 1000);
        const dateStr = twDate.toISOString().slice(0, 10);
        const hh = String(twDate.getUTCHours()).padStart(2, "0");
        const mm = String(twDate.getUTCMinutes()).padStart(2, "0");
        const typ = (h + l + c) / 3;
        cumPv += typ * Math.max(1, v);
        cumV += Math.max(1, v);
        const vwap = Number((cumPv / cumV).toFixed(2));
        closeHist.push(c);
        const ma5 =
          closeHist.length >= 5
            ? Number((closeHist.slice(-5).reduce((a, b) => a + b, 0) / 5).toFixed(2))
            : null;
        const ma12 =
          closeHist.length >= 12
            ? Number((closeHist.slice(-12).reduce((a, b) => a + b, 0) / 12).toFixed(2))
            : null;

        bars5m.push({
          date: dateStr,
          ts: tsList[i] + 8 * 3600,
          label: `${hh}:${mm}`,
          open: Number(o.toFixed(2)),
          high: Number(h.toFixed(2)),
          low: Number(l.toFixed(2)),
          close: Number(c.toFixed(2)),
          volume: Math.round(v),
          vwap,
          ma5,
          ma12,
        });
      }

      if (!bars5m.length) continue;
      // Keep only the latest Taiwan trading day's 5m bars to prevent cross-day axis glitches
      const latestDay = bars5m[bars5m.length - 1].date;
      const dayBars = bars5m.filter((b) => b.date === latestDay);
      const last = dayBars[dayBars.length - 1];
      const prevClose = Number(meta.chartPreviousClose || meta.previousClose || dayBars[0].open);
      const dayOpen = dayBars[0].open;
      const dayHigh = Math.max(...dayBars.map((b) => b.high));
      const dayLow = Math.min(...dayBars.map((b) => b.low));
      const totalVol = dayBars.reduce((s, b) => s + b.volume, 0);
      const liveMetaPx = Number(meta.regularMarketPrice || 0);
      const finalClose = liveMetaPx > 0 ? Number(liveMetaPx.toFixed(2)) : last.close;

      return {
        code: clean,
        date: last.date,
        last_time: last.label,
        open: dayOpen,
        high: Math.max(dayHigh, finalClose),
        low: Math.min(dayLow, finalClose),
        close: finalClose,
        prev_close: Number(prevClose.toFixed(2)),
        day_ret: prevClose > 0 ? Number((finalClose / prevClose - 1).toFixed(4)) : 0,
        volume: totalVol,
        vwap: last.vwap,
        bars_5m: dayBars,
      };
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Fetches 6-month daily OHLCV bars via Yahoo Finance (.TWO & .TW) — enables full K-line & AI diagnosis
 * for Emerging Stock Board (興櫃) stocks that FinMind TaiwanStockPrice does not cover!
 */
async function fetchYahooDaily(code) {
  const clean = String(code || "").trim().toUpperCase();
  if (!clean) return null;
  for (const suffix of [".TWO", ".TW"]) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(clean + suffix)}?interval=1d&range=6mo`;
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0" },
        cf: { cacheTtl: 60 },
      });
      if (!res.ok) continue;
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result) continue;

      const meta = result.meta || {};
      const tsList = result.timestamp || [];
      const q = result.indicators?.quote?.[0] || {};
      const opens = q.open || [];
      const highs = q.high || [];
      const lows = q.low || [];
      const closes = q.close || [];
      const vols = q.volume || [];
      const bars = [];
      for (let i = 0; i < tsList.length; i++) {
        const c = closes[i];
        if (c == null || c <= 0) continue;
        const twDate = new Date((tsList[i] + 8 * 3600) * 1000);
        const dateStr = twDate.toISOString().slice(0, 10);
        const o = opens[i] ?? c;
        const h = highs[i] ?? Math.max(o, c);
        const l = lows[i] ?? Math.min(o, c);
        bars.push({
          date: dateStr,
          open: Number(o.toFixed(2)),
          high: Number(h.toFixed(2)),
          low: Number(l.toFixed(2)),
          close: Number(c.toFixed(2)),
          volume: Math.round(vols[i] ?? 0),
        });
      }
      if (bars.length > 0) {
        return {
          code: clean,
          name: meta.shortName || meta.longName || clean,
          symbol: clean + suffix,
          bars,
        };
      }
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Optional Fugle (富果) MarketData v1.0 official intraday 5m candles provider.
 * Free tier: 60 req/min REST. Gracefully returns null on 429/error so caller falls back to MIS + Yahoo.
 */
async function fetchFugle5m(code, apiKey) {
  const clean = String(code || "").trim().toUpperCase();
  if (!clean || !apiKey) return null;
  const url = `https://api.fugle.tw/marketdata/v1.0/stock/intraday/candles/${encodeURIComponent(clean)}?timeframe=5`;
  try {
    const res = await fetch(url, {
      headers: { "X-API-KEY": apiKey, Accept: "application/json" },
      cf: { cacheTtl: 20 },
    });
    if (!res.ok) return null;
    const json = await res.json();
    const rawBars = Array.isArray(json?.data) ? json.data : [];
    if (!rawBars.length) return null;

    const bars5m = [];
    let cumPv = 0;
    let cumV = 0;
    const closeHist = [];

    for (const row of rawBars) {
      const c = Number(row?.close ?? 0);
      if (!Number.isFinite(c) || c <= 0) continue;
      const o = Number(row?.open ?? c) || c;
      const h = Number(row?.high ?? Math.max(o, c)) || Math.max(o, c);
      const l = Number(row?.low ?? Math.min(o, c)) || Math.min(o, c);
      const v = Math.round(Number(row?.volume ?? 0) || 0);
      const dtMs = Date.parse(String(row?.date || ""));
      if (!Number.isFinite(dtMs)) continue;
      const twSec = Math.floor(dtMs / 1000) + 8 * 3600;
      const twDate = new Date(twSec * 1000);
      const dateStr = twDate.toISOString().slice(0, 10);
      const hh = String(twDate.getUTCHours()).padStart(2, "0");
      const mm = String(twDate.getUTCMinutes()).padStart(2, "0");

      const typ = (h + l + c) / 3;
      cumPv += typ * Math.max(1, v);
      cumV += Math.max(1, v);
      const vwap = Number((cumPv / cumV).toFixed(2));
      closeHist.push(c);
      const ma5 =
        closeHist.length >= 5
          ? Number((closeHist.slice(-5).reduce((a, b) => a + b, 0) / 5).toFixed(2))
          : null;
      const ma12 =
        closeHist.length >= 12
          ? Number((closeHist.slice(-12).reduce((a, b) => a + b, 0) / 12).toFixed(2))
          : null;

      bars5m.push({
        date: dateStr,
        ts: twSec,
        label: `${hh}:${mm}`,
        open: Number(o.toFixed(2)),
        high: Number(h.toFixed(2)),
        low: Number(l.toFixed(2)),
        close: Number(c.toFixed(2)),
        volume: v,
        vwap,
        ma5,
        ma12,
        source: "FUGLE",
      });
    }

    if (!bars5m.length) return null;
    const latestDay = bars5m[bars5m.length - 1].date;
    const dayBars = bars5m.filter((b) => b.date === latestDay);
    const last = dayBars[dayBars.length - 1];
    const dayOpen = dayBars[0].open;
    const dayHigh = Math.max(...dayBars.map((b) => b.high));
    const dayLow = Math.min(...dayBars.map((b) => b.low));
    const totalVol = dayBars.reduce((s, b) => s + b.volume, 0);

    return {
      code: clean,
      date: last.date,
      last_time: last.label,
      open: dayOpen,
      high: dayHigh,
      low: dayLow,
      close: last.close,
      prev_close: dayOpen,
      day_ret: dayOpen > 0 ? Number((last.close / dayOpen - 1).toFixed(4)) : 0,
      volume: totalVol,
      vwap: last.vwap,
      bars_5m: dayBars,
      source: "FUGLE",
    };
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    const url = new URL(request.url);

    // Mode 1: Daily 6-month K-line for any TWSE/TPEX/Emerging (興櫃) stock
    const dailyCode = (url.searchParams.get("daily") || "").trim().toUpperCase();
    if (dailyCode) {
      const data = await fetchYahooDaily(dailyCode);
      return new Response(JSON.stringify({ ok: Boolean(data), data }), {
        headers: { ...CORS_HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    }

    // Mode 2: Live intraday + exact closing batch quotes + odd-lot quotes
    const rawCodes = url.searchParams.get("codes") || "";
    const codes = Array.from(
      new Set(
        rawCodes
          .split(",")
          .map((c) => c.trim().toUpperCase())
          .filter(Boolean)
      )
    ).slice(0, 60);

    if (!codes.length) {
      return new Response(
        JSON.stringify({
          ok: true,
          version: "v2-mis-odd-emerging",
          hint: "Pass ?codes=2330,00631L (MIS + 5m + odd-lot) or ?daily=6919 (興櫃日K)",
        }),
        { headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
      );
    }

    const fugleKey = (
      request.headers.get("X-Fugle-Key") ||
      (env && env.FUGLE_API_KEY) ||
      ""
    ).trim();

    const [misMap, oddLotMap, fugleSettled] = await Promise.all([
      fetchTwseOfficialBatch(codes),
      fetchTwseOddLots(codes),
      fugleKey ? runPool(codes.slice(0, 25), 3, (c) => fetchFugle5m(c, fugleKey)) : Promise.resolve([]),
    ]);

    const fugleMap = {};
    for (const it of fugleSettled) {
      if (it) fugleMap[it.code] = it;
    }

    // Only call Yahoo for codes not served by Fugle
    const yahooNeeded = codes.filter((c) => !fugleMap[c]);
    const yahooSettled = await runPool(yahooNeeded, 5, (c) => fetchYahoo5m(c));

    const yahooMap = {};
    for (const it of yahooSettled) {
      if (it) yahooMap[it.code] = it;
    }

    const items = {};
    for (const c of codes) {
      const f = fugleMap[c];
      const y = f || yahooMap[c];
      const m = misMap[c];
      if (!y && !m) continue;

      const resolvedSource = f ? "FUGLE" : m && m.close > 0 ? "MIS" : "YAHOO";

      // Prefer official TWSE/TPEX MIS for exact latest/closing price, high, low, bid/ask & day_ret!
      const merged = y
        ? {
            ...y,
            source: resolvedSource,
            ...(m && m.close > 0
              ? {
                  date: m.date || y.date,
                  last_time: m.last_time || y.last_time,
                  open: m.open > 0 ? m.open : y.open,
                  high: Math.max(y.high, m.high),
                  low: m.low > 0 ? Math.min(y.low, m.low) : y.low,
                  close: m.close,
                  prev_close: m.prev_close > 0 ? m.prev_close : y.prev_close,
                  day_ret: m.day_ret,
                  volume: m.volume > 0 ? m.volume : y.volume,
                  best_bid: m.best_bid || 0,
                  best_ask: m.best_ask || 0,
                }
              : {}),
          }
        : {
            code: c,
            date: m.date || new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10),
            last_time: m.last_time,
            open: m.open,
            high: m.high,
            low: m.low,
            close: m.close,
            prev_close: m.prev_close,
            day_ret: m.day_ret,
            volume: m.volume,
            vwap: m.close,
            best_bid: m.best_bid || 0,
            best_ask: m.best_ask || 0,
            bars_5m: [],
            source: "MIS",
          };

      // Sync the last 5m bar's close with official MIS closing price if MIS is fresher
      if (m && m.close > 0 && merged.bars_5m && merged.bars_5m.length > 0) {
        const lastBar = merged.bars_5m[merged.bars_5m.length - 1];
        merged.bars_5m[merged.bars_5m.length - 1] = {
          ...lastBar,
          close: m.close,
          high: Math.max(lastBar.high, m.close),
          low: Math.min(lastBar.low, m.close),
        };
      }

      if (oddLotMap[c]) {
        merged.odd_lot = oddLotMap[c];
      }
      items[c] = merged;
    }

    return new Response(JSON.stringify({ items, odd_lots: oddLotMap }), {
      headers: { ...CORS_HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  },
};
