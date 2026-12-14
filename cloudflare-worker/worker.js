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
        JSON.stringify({ ok: true, hint: "Pass ?codes=2330,00631L to fetch live 5m Taiwan quotes" }),
        { headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
      );
    }

    const settled = await Promise.all(codes.map((c) => fetchYahoo5m(c)));
    const items = {};
    for (const it of settled) {
      if (it) items[it.code] = it;
    }
    return new Response(JSON.stringify({ items }), {
      headers: { ...CORS_HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  },
};
