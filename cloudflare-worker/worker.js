/**
 * Free Cloudflare Worker: Real-Time Taiwan Stock & ETF 5-Minute Intraday Quote Proxy
 * Free tier: 100,000 requests/day (more than enough for 5-min intraday polling!).
 *
 * Deploy in 2 minutes:
 *   1. https://dash.cloudflare.com -> Workers & Pages -> Create Worker
 *   2. Paste this entire file and click "Deploy"
 *   3. Copy your Worker URL (e.g. https://tw-stock-live.yourname.workers.dev)
 *      and paste it into the PWA -> 「盤中盯盤」->「停損通知設定」->「盤中即時報價 Proxy URL」
 */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

async function fetchYahoo5m(code) {
  const clean = String(code || "").trim().toUpperCase();
  if (!clean) return null;
  for (const suffix of [".TW", ".TWO"]) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(clean + suffix)}?interval=5m&range=1d`;
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0" },
        cf: { cacheTtl: 15 },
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
      const last = bars5m[bars5m.length - 1];
      const prevClose = Number(meta.chartPreviousClose || meta.previousClose || bars5m[0].open);
      const dayOpen = bars5m[0].open;
      const dayHigh = Math.max(...bars5m.map((b) => b.high));
      const dayLow = Math.min(...bars5m.map((b) => b.low));
      const totalVol = bars5m.reduce((s, b) => s + b.volume, 0);

      return {
        code: clean,
        date: last.date,
        last_time: last.label,
        open: dayOpen,
        high: dayHigh,
        low: dayLow,
        close: last.close,
        prev_close: Number(prevClose.toFixed(2)),
        day_ret: prevClose > 0 ? Number((last.close / prevClose - 1).toFixed(4)) : 0,
        volume: totalVol,
        vwap: last.vwap,
        bars_5m: bars5m,
      };
    } catch {
      continue;
    }
  }
  return null;
}

function parseTwseFirstPrice(raw) {
  if (!raw || typeof raw !== "string") return 0;
  const first = raw.split("_").find((p) => p && p !== "-" && Number(p) > 0);
  return first ? Number(Number(first).toFixed(2)) : 0;
}

async function fetchTwseOddLots(codes) {
  const out = {};
  if (!codes.length) return out;
  const channels = [];
  for (const c of codes) {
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
      cf: { cacheTtl: 10 },
    });
    if (!res.ok) return out;
    const json = await res.json();
    const list = Array.isArray(json?.msgArray) ? json.msgArray : [];
    for (const row of list) {
      const code = String(row?.c || "").trim().toUpperCase();
      if (!code) continue;
      const lastPx = row?.z && row.z !== "-" ? Number(row.z) : 0;
      const bestBid = parseTwseFirstPrice(row?.b);
      const bestAsk = parseTwseFirstPrice(row?.a);
      const refPx = row?.y && row.y !== "-" ? Number(row.y) : 0;
      const vol = row?.v && row.v !== "-" ? Math.round(Number(row.v)) : 0;
      const price = lastPx > 0 ? lastPx : bestBid > 0 && bestAsk > 0 ? Number(((bestBid + bestAsk) / 2).toFixed(2)) : bestBid || bestAsk;
      if (price > 0) {
        out[code] = {
          price: Number(price.toFixed(2)),
          bid: bestBid > 0 ? bestBid : Number(price.toFixed(2)),
          ask: bestAsk > 0 ? bestAsk : Number(price.toFixed(2)),
          prev_close: refPx > 0 ? Number(refPx.toFixed(2)) : 0,
          volume: vol,
          time: String(row?.t || ""),
          source: "TWSE_ODD_LIVE",
        };
      }
    }
  } catch {
    // Gracefully ignore if TWSE MIS is unreachable or outside session
  }
  return out;
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    const url = new URL(request.url);
    const rawCodes = url.searchParams.get("codes") || "";
    const codes = Array.from(
      new Set(
        rawCodes
          .split(",")
          .map((c) => c.trim().toUpperCase())
          .filter(Boolean)
      )
    ).slice(0, 30);

    if (!codes.length) {
      return new Response(
        JSON.stringify({ ok: true, hint: "Pass ?codes=2330,00631L to fetch live 5m Taiwan quotes + odd-lot prices" }),
        { headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
      );
    }

    const [settled, oddLotMap] = await Promise.all([
      Promise.all(codes.map((c) => fetchYahoo5m(c))),
      fetchTwseOddLots(codes),
    ]);
    const items = {};
    for (const it of settled) {
      if (it) {
        if (oddLotMap[it.code]) {
          it.odd_lot = oddLotMap[it.code];
        }
        items[it.code] = it;
      }
    }
    return new Response(JSON.stringify({ items, odd_lots: oddLotMap }), {
      headers: { ...CORS_HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  },
};
