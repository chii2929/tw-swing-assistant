export type DividendFreq = "月配" | "季配" | "半年配" | "年配";

export interface DividendEtfPreset {
  code: string;
  name: string;
  freq: DividendFreq;
  freqPerYear: number;
  payMonths: string;
  category: string;
}

export const POPULAR_DIVIDEND_ETFS: DividendEtfPreset[] = [
  { code: "00919", name: "群益台灣精選高息", freq: "季配", freqPerYear: 4, payMonths: "3/6/9/12月", category: "高股息" },
  { code: "00918", name: "大華優利高填息30", freq: "季配", freqPerYear: 4, payMonths: "3/6/9/12月", category: "高股息" },
  { code: "00915", name: "凱基優選高股息30", freq: "季配", freqPerYear: 4, payMonths: "3/6/9/12月", category: "高股息" },
  { code: "00878", name: "國泰永續高股息", freq: "季配", freqPerYear: 4, payMonths: "2/5/8/11月", category: "高股息" },
  { code: "0056", name: "元大高股息", freq: "季配", freqPerYear: 4, payMonths: "1/4/7/10月", category: "高股息" },
  { code: "00713", name: "元大台灣高息低波", freq: "季配", freqPerYear: 4, payMonths: "3/6/9/12月", category: "低波高息" },
  { code: "00929", name: "復華台灣科技優息", freq: "月配", freqPerYear: 12, payMonths: "每月配息", category: "月配高息" },
  { code: "00940", name: "元大台灣價值高息", freq: "月配", freqPerYear: 12, payMonths: "每月配息", category: "月配高息" },
  { code: "00939", name: "統一台灣高息動能", freq: "月配", freqPerYear: 12, payMonths: "每月配息", category: "月配高息" },
  { code: "00937B", name: "群益ESG投等債20+", freq: "月配", freqPerYear: 12, payMonths: "每月配息", category: "債券月配" },
  { code: "006208", name: "富邦台50", freq: "半年配", freqPerYear: 2, payMonths: "7/11月", category: "市值型" },
  { code: "0050", name: "元大台灣50", freq: "半年配", freqPerYear: 2, payMonths: "1/7月", category: "市值型" },
];

export interface EtfDividendInfo {
  code: string;
  name: string;
  category: string;
  price: number;
  priceDate: string;
  freq: DividendFreq;
  freqPerYear: number;
  payMonths: string;
  latestExDate: string;
  latestCash: number;
  ttmCash: number;
  ttmCount: number;
  ttmYield: number; // e.g., 0.105 = 10.5%
  estAnnualYield: number; // latestCash * freqPerYear / price
  nextEstExMonth: string;
  recentEvents: { exDate: string; cash: number }[];
}

function isoDaysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

async function finmindQuery(
  dataset: string,
  params: Record<string, string>,
  token?: string
): Promise<Record<string, unknown>[]> {
  const q = new URLSearchParams({ dataset, ...params });
  const headers: Record<string, string> = {};
  if (token && token.trim()) {
    headers["Authorization"] = `Bearer ${token.trim()}`;
  }
  const res = await fetch(`https://api.finmindtrade.com/api/v4/data?${q.toString()}`, {
    headers,
  });
  if (!res.ok) throw new Error(`FinMind ${dataset} 失敗 (${res.status})`);
  const json = await res.json();
  return Array.isArray(json.data) ? json.data : [];
}

function estimateNextExMonth(latestExDate: string, freqPerYear: number): string {
  if (!latestExDate || latestExDate.length < 7) return "—";
  const [y, m] = latestExDate.split("-").map(Number);
  if (!y || !m) return "—";
  const stepMonths = Math.max(1, Math.round(12 / Math.max(1, freqPerYear)));
  let nextY = y;
  let nextM = m + stepMonths;
  const now = new Date();
  const curYm = now.getFullYear() * 12 + (now.getMonth() + 1);
  // Advance until it's >= current month
  for (let i = 0; i < 12; i++) {
    while (nextM > 12) {
      nextM -= 12;
      nextY += 1;
    }
    if (nextY * 12 + nextM >= curYm) break;
    nextM += stepMonths;
  }
  while (nextM > 12) {
    nextM -= 12;
    nextY += 1;
  }
  return `${nextY}/${String(nextM).padStart(2, "0")}月`;
}

function inferFrequency(count12m: number): { freq: DividendFreq; freqPerYear: number; payMonths: string } {
  if (count12m >= 9) return { freq: "月配", freqPerYear: 12, payMonths: "每月配息" };
  if (count12m >= 3) return { freq: "季配", freqPerYear: 4, payMonths: "每季配息" };
  if (count12m === 2) return { freq: "半年配", freqPerYear: 2, payMonths: "半年配息" };
  return { freq: "年配", freqPerYear: 1, payMonths: "每年配息" };
}

export async function fetchSingleEtfDividend(
  codeRaw: string,
  finmindToken?: string,
  fallbackName?: string
): Promise<EtfDividendInfo | null> {
  const code = codeRaw.trim().toUpperCase();
  if (!code) return null;
  const preset = POPULAR_DIVIDEND_ETFS.find((p) => p.code === code);
  const startDiv = isoDaysAgo(420);
  const startPx = isoDaysAgo(25);

  const [pxRows, divRows, infoRows] = await Promise.all([
    finmindQuery("TaiwanStockPrice", { data_id: code, start_date: startPx }, finmindToken).catch(() => []),
    finmindQuery("TaiwanStockDividend", { data_id: code, start_date: startDiv }, finmindToken).catch(() => []),
    preset
      ? Promise.resolve([])
      : finmindQuery("TaiwanStockInfo", { data_id: code }, finmindToken).catch(() => []),
  ]);

  if (!pxRows.length) return null;
  const sortedPx = [...pxRows].sort((a, b) => (String(a.date) < String(b.date) ? -1 : 1));
  const lastPx = sortedPx[sortedPx.length - 1];
  const price = Number(lastPx.close) || 0;
  const priceDate = String(lastPx.date || "");
  if (price <= 0) return null;

  const events: { exDate: string; cash: number }[] = [];
  for (const r of divRows) {
    const cash =
      (Number(r.CashEarningsDistribution) || 0) +
      (Number(r.CashStatutorySurplus) || 0);
    const exDate = String(r.CashExDividendTradingDate || r.date || "").trim();
    if (cash > 0 && exDate) {
      events.push({ exDate, cash: Number(cash.toFixed(4)) });
    }
  }
  // Deduplicate by exDate & sort descending (newest first)
  const byDate = new Map<string, number>();
  events.forEach((ev) => byDate.set(ev.exDate, (byDate.get(ev.exDate) || 0) + ev.cash));
  const deduped = Array.from(byDate.entries())
    .map(([exDate, cash]) => ({ exDate, cash: Number(cash.toFixed(4)) }))
    .sort((a, b) => (a.exDate < b.exDate ? 1 : -1));

  const cutoff365 = isoDaysAgo(365);
  const ttmEvents = deduped.filter((ev) => ev.exDate >= cutoff365);
  const ttmCash = Number(ttmEvents.reduce((s, e) => s + e.cash, 0).toFixed(4));
  const latest = deduped[0] ?? { exDate: "", cash: 0 };

  const inferred = inferFrequency(ttmEvents.length);
  const freq = preset?.freq ?? inferred.freq;
  const freqPerYear = preset?.freqPerYear ?? inferred.freqPerYear;
  const payMonths = preset?.payMonths ?? inferred.payMonths;
  const name =
    preset?.name ||
    String(infoRows[0]?.stock_name || fallbackName || code);
  const category = preset?.category || "自訂 ETF";

  const ttmYield = price > 0 ? ttmCash / price : 0;
  const estAnnualYield = price > 0 ? (latest.cash * freqPerYear) / price : 0;

  return {
    code,
    name,
    category,
    price: Number(price.toFixed(2)),
    priceDate,
    freq,
    freqPerYear,
    payMonths,
    latestExDate: latest.exDate || "—",
    latestCash: latest.cash,
    ttmCash,
    ttmCount: ttmEvents.length,
    ttmYield,
    estAnnualYield,
    nextEstExMonth: estimateNextExMonth(latest.exDate, freqPerYear),
    recentEvents: deduped.slice(0, 4),
  };
}

export async function fetchEtfDividendBatch(
  codes: string[],
  finmindToken?: string
): Promise<EtfDividendInfo[]> {
  const unique = Array.from(new Set(codes.map((c) => c.trim().toUpperCase()).filter(Boolean)));
  const results: EtfDividendInfo[] = [];
  // Batch in chunks of 4 to stay friendly with FinMind rate limits
  for (let i = 0; i < unique.length; i += 4) {
    const chunk = unique.slice(i, i + 4);
    const settled = await Promise.all(
      chunk.map((c) => fetchSingleEtfDividend(c, finmindToken).catch(() => null))
    );
    settled.forEach((item) => {
      if (item) results.push(item);
    });
  }
  return results;
}
