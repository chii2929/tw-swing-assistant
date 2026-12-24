import { AppSimPortfolio, CapitalFlow, SimEquityPoint } from "./types";

export function netContributed(
  flows?: CapitalFlow[],
  fallbackInitial = 0
): number {
  if (!flows || flows.length === 0) {
    return Math.max(0, Math.round(fallbackInitial));
  }
  const total = flows.reduce((s, f) => {
    const amt = Number.isFinite(f.amount) ? f.amount : 0;
    return s + (f.kind === "WITHDRAW" ? -Math.abs(amt) : amt);
  }, 0);
  return Math.max(0, Math.round(total));
}

export function totalTopUpsOnly(flows?: CapitalFlow[]): number {
  if (!flows || flows.length === 0) return 0;
  return Math.round(
    flows
      .filter((f) => f.kind === "TOPUP")
      .reduce((s, f) => s + (Number.isFinite(f.amount) ? Math.abs(f.amount) : 0), 0)
  );
}

/**
 * Actual net profit in NTD: strictly `equity - totalContributedCapital`.
 * Additional capital deposits NEVER inflate profit!
 */
export function actualProfitNtd(
  equity: number,
  flows?: CapitalFlow[],
  fallbackInitial = 0
): number {
  const contrib = netContributed(flows, fallbackInitial);
  return Math.round(equity - contrib);
}

/**
 * Simple net return on total contributed capital (excludes deposits from numerator).
 */
export function actualReturnPct(
  equity: number,
  flows?: CapitalFlow[],
  fallbackInitial = 0
): number {
  const contrib = netContributed(flows, fallbackInitial);
  if (contrib <= 0) return 0;
  return (equity - contrib) / contrib;
}

/**
 * Bulletproof trade-based accounting identity:
 *   Actual Profit = Realized Net PnL (closed trades) + Unrealized Net PnL (open stocks & ETFs) + Dividends
 *   True Contributed Capital = Total Equity - Actual Profit
 *
 * Guarantees that capital top-ups (even added across multiple devices like phone + PC
 * with out-of-sync `initialCapital`) can NEVER be counted as profit!
 */
export function computeTradeBasedProfitAndCapital(params: {
  totalEquity: number;
  closedTrades: { net_pnl: number }[];
  stockUnrealizedPnl: number;
  etfUnrealizedPnl?: number;
  dividendCash?: number;
  fallbackContributed?: number;
}): {
  realizedPnl: number;
  unrealizedPnl: number;
  dividendCash: number;
  actualProfit: number;
  trueContributed: number;
  actualReturnPct: number;
} {
  const {
    totalEquity,
    closedTrades,
    stockUnrealizedPnl,
    etfUnrealizedPnl = 0,
    dividendCash = 0,
    fallbackContributed = 0,
  } = params;
  const realizedPnl = Math.round(
    closedTrades.reduce((s, t) => s + (Number.isFinite(t.net_pnl) ? t.net_pnl : 0), 0)
  );
  const unrealizedPnl = Math.round(
    (Number.isFinite(stockUnrealizedPnl) ? stockUnrealizedPnl : 0) +
      (Number.isFinite(etfUnrealizedPnl) ? etfUnrealizedPnl : 0)
  );
  const divCash = Math.round(Number.isFinite(dividendCash) ? dividendCash : 0);
  const actualProfit = realizedPnl + unrealizedPnl + divCash;
  const impliedContrib = Math.round(totalEquity - actualProfit);
  const trueContributed =
    impliedContrib > 0
      ? impliedContrib
      : Math.max(0, Math.round(fallbackContributed));
  const retPct = trueContributed > 0 ? actualProfit / trueContributed : 0;

  return {
    realizedPnl,
    unrealizedPnl,
    dividendCash: divCash,
    actualProfit,
    trueContributed,
    actualReturnPct: retPct,
  };
}

/**
 * Deduplicates and merges two capital flow lists by `id`, sorted chronologically.
 */
export function mergeCapitalFlows(
  a?: CapitalFlow[],
  b?: CapitalFlow[]
): CapitalFlow[] {
  const map = new Map<string, CapitalFlow>();
  for (const f of [...(a ?? []), ...(b ?? [])]) {
    if (!f || !f.id || !Number.isFinite(f.amount) || f.amount === 0) continue;
    map.set(f.id, f);
  }
  return Array.from(map.values()).sort((x, y) =>
    x.date < y.date ? -1 : x.date > y.date ? 1 : x.id.localeCompare(y.id)
  );
}

/**
 * Reconstructs `CapitalFlow[]` for legacy portfolios that only stored `initialCapital`
 * and text log lines like `2026-12-10 [手動新增本金] 入金 +NT$100,000...`
 * or `2026-12-10 [追加當沖本金] +NT$50,000`.
 */
export function migrateCapitalFlows(
  initialCapital: number,
  inceptionDate: string,
  logs: string[] = []
): CapitalFlow[] {
  const cap = Math.max(0, Math.round(initialCapital));
  if (cap <= 0) return [];

  const parsedTopUps: CapitalFlow[] = [];
  const topUpRegex =
    /^(\d{4}-\d{2}-\d{2})\s+.*?(?:手動新增本金|追加當沖本金|追加本金).*?\+NT\$([\d,]+)/;

  logs.forEach((line, idx) => {
    const m = line.match(topUpRegex);
    if (!m) return;
    const date = m[1];
    const amt = Math.round(Number(m[2].replace(/,/g, "")) || 0);
    if (amt > 0) {
      parsedTopUps.push({
        id: `migrated-topup-${date}-${amt}-${idx}`,
        date,
        amount: amt,
        kind: "TOPUP",
        note: "由歷史紀錄自動還原之追加本金",
      });
    }
  });

  const topUpSum = parsedTopUps.reduce((s, f) => s + f.amount, 0);
  const initAmt = Math.max(0, cap - topUpSum);

  // If parsed top-ups exceed `initialCapital` (e.g. after a reset), fall back cleanly to single INITIAL flow
  if (topUpSum > cap) {
    return [
      {
        id: `init-${inceptionDate || "start"}`,
        date: inceptionDate || "2026-01-01",
        amount: cap,
        kind: "INITIAL",
        note: "初始本金",
      },
    ];
  }

  const out: CapitalFlow[] = [];
  if (initAmt > 0) {
    out.push({
      id: `init-${inceptionDate || "start"}`,
      date: inceptionDate || "2026-01-01",
      amount: initAmt,
      kind: "INITIAL",
      note: "初始本金",
    });
  }
  out.push(...parsedTopUps);
  return out.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
}

export function resolveSimCapitalFlows(sim: Pick<AppSimPortfolio, "capitalFlows" | "initialCapital" | "inceptionDate" | "logs">): CapitalFlow[] {
  if (sim.capitalFlows && sim.capitalFlows.length > 0) {
    return sim.capitalFlows;
  }
  return migrateCapitalFlows(sim.initialCapital, sim.inceptionDate, sim.logs);
}

export interface TwrPoint {
  date: string;
  equity: number;
  contributed: number;
  profitNtd: number;
  index: number; // Base 100
  twrPct: number; // e.g. 0.052 = +5.2%
  drawdown: number; // 0..1 from TWR peak
  benchmarkClose?: number;
  benchmarkPct?: number;
}

/**
 * Computes Time-Weighted Return (TWR) series so capital deposits on day `t`
 * neither create artificial profit spikes nor distort historical returns.
 *
 * Formula for day t > 0:
 *   r_t = E_t / (E_{t-1} + F_t) - 1
 *   Index_t = Index_{t-1} * (1 + r_t)
 */
export function computeTwrSeries(
  history: SimEquityPoint[],
  flows: CapitalFlow[],
  fallbackInitial = 0
): TwrPoint[] {
  if (!history || history.length === 0) return [];
  const sortedHist = [...history].sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0
  );
  const sortedFlows = [...flows].sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0
  );

  // Sum net flows strictly by date
  const flowByDate = new Map<string, number>();
  for (const f of sortedFlows) {
    const signed = f.kind === "WITHDRAW" ? -Math.abs(f.amount) : f.amount;
    flowByDate.set(f.date, (flowByDate.get(f.date) ?? 0) + signed);
  }

  const firstDate = sortedHist[0].date;
  let cumContrib = 0;
  for (const f of sortedFlows) {
    if (f.date <= firstDate) {
      cumContrib += f.kind === "WITHDRAW" ? -Math.abs(f.amount) : f.amount;
    }
  }
  if (cumContrib <= 0) {
    cumContrib = fallbackInitial > 0 ? fallbackInitial : sortedHist[0].equity;
  }

  const firstBench = sortedHist.find(
    (p) => typeof p.benchmarkClose === "number" && p.benchmarkClose > 0
  )?.benchmarkClose;

  const out: TwrPoint[] = [];
  let index = 100;
  let peakIndex = 100;

  for (let i = 0; i < sortedHist.length; i++) {
    const pt = sortedHist[i];
    if (i === 0) {
      const r0 = cumContrib > 0 ? pt.equity / cumContrib - 1 : 0;
      index = 100 * (1 + r0);
    } else {
      const prev = sortedHist[i - 1];
      // Sum any flows occurring in (prev.date, pt.date]
      let periodFlow = 0;
      for (const [d, amt] of flowByDate.entries()) {
        if (d > prev.date && d <= pt.date) {
          periodFlow += amt;
        }
      }
      cumContrib += periodFlow;
      const denom = prev.equity + periodFlow;
      const r = denom > 0 ? pt.equity / denom - 1 : 0;
      index = index * (1 + r);
    }

    peakIndex = Math.max(peakIndex, index);
    const dd = peakIndex > 0 ? Math.max(0, (peakIndex - index) / peakIndex) : 0;
    const benchPct =
      firstBench && pt.benchmarkClose && pt.benchmarkClose > 0
        ? pt.benchmarkClose / firstBench - 1
        : undefined;

    out.push({
      date: pt.date,
      equity: pt.equity,
      contributed: Math.round(cumContrib),
      profitNtd: Math.round(pt.equity - cumContrib),
      index: Number(index.toFixed(2)),
      twrPct: Number((index / 100 - 1).toFixed(4)),
      drawdown: Number(dd.toFixed(4)),
      benchmarkClose: pt.benchmarkClose,
      benchmarkPct: benchPct !== undefined ? Number(benchPct.toFixed(4)) : undefined,
    });
  }

  return out;
}

export function computeAlphaVsBenchmark(
  twrSeries: TwrPoint[]
): { portfolioRet: number; benchmarkRet: number | null; alpha: number | null } {
  if (!twrSeries.length) {
    return { portfolioRet: 0, benchmarkRet: null, alpha: null };
  }
  const last = twrSeries[twrSeries.length - 1];
  const portfolioRet = last.twrPct;
  const benchmarkRet = last.benchmarkPct ?? null;
  const alpha = benchmarkRet !== null ? Number((portfolioRet - benchmarkRet).toFixed(4)) : null;
  return { portfolioRet, benchmarkRet, alpha };
}
