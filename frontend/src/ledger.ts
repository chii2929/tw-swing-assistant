import { brokerFee } from "./paperStore";
import { TradeRecord } from "./types";

export type LedgerKind = "ETF" | "STOCK";

export interface LedgerEntry {
  id: string;
  kind: LedgerKind;
  date: string; // YYYY-MM-DD
  code: string;
  name: string;
  industry: string;
  side: "BUY" | "SELL";
  shares: number;
  price: number;
  note: string;
}

export interface HoldingSummary {
  code: string;
  name: string;
  industry: string;
  shares: number;
  avgPrice: number; // pure average price (excl. fees)
  openDate: string;
  buyFeesPaid: number;
}

export interface LedgerReplay {
  holdings: HoldingSummary[];
  realized: TradeRecord[]; // chronological (oldest first)
  errors: string[];
}

const ETF_SELL_TAX = 0.001;
const STOCK_SELL_TAX = 0.003;

function sellTaxFor(kind: LedgerKind, amount: number): number {
  const rate = kind === "ETF" ? ETF_SELL_TAX : STOCK_SELL_TAX;
  return amount > 0 ? Math.floor(amount * rate + 0.5) : 0;
}

function daysBetween(a: string, b: string): number {
  const ms = new Date(b).getTime() - new Date(a).getTime();
  return Math.max(0, Math.round(ms / 86400000));
}

/** Replay entries chronologically using moving-average cost. Rejects oversells. */
export function replayLedger(entries: LedgerEntry[]): LedgerReplay {
  const ordered = entries
    .map((e, i) => ({ e, i }))
    .sort((x, y) =>
      x.e.date === y.e.date ? x.i - y.i : x.e.date < y.e.date ? -1 : 1
    )
    .map((x) => x.e);

  const book = new Map<string, HoldingSummary>();
  const realized: TradeRecord[] = [];
  const errors: string[] = [];

  for (const e of ordered) {
    const cur = book.get(e.code);
    if (e.side === "BUY") {
      const fee = brokerFee(e.price * e.shares);
      if (!cur || cur.shares === 0) {
        book.set(e.code, {
          code: e.code,
          name: e.name || e.code,
          industry: e.industry,
          shares: e.shares,
          avgPrice: e.price,
          openDate: e.date,
          buyFeesPaid: fee,
        });
      } else {
        const totalShares = cur.shares + e.shares;
        const avg =
          (cur.avgPrice * cur.shares + e.price * e.shares) / totalShares;
        book.set(e.code, {
          ...cur,
          name: e.name || cur.name,
          shares: totalShares,
          avgPrice: avg,
          buyFeesPaid: cur.buyFeesPaid + fee,
        });
      }
    } else {
      if (!cur || cur.shares < e.shares) {
        errors.push(
          `${e.date} ${e.code} 賣出 ${e.shares} 股超過當時持有 ${cur?.shares ?? 0} 股`
        );
        continue;
      }
      const portion = e.shares / cur.shares;
      const buyFeePortion = Math.round(cur.buyFeesPaid * portion);
      const sellAmt = e.price * e.shares;
      const sellFee = brokerFee(sellAmt);
      const tax = sellTaxFor(e.kind, sellAmt);
      const gross = (e.price - cur.avgPrice) * e.shares;
      const net = gross - buyFeePortion - sellFee - tax;
      realized.push({
        code: e.code,
        name: cur.name,
        entry_date: cur.openDate,
        exit_date: e.date,
        entry_price: Number(cur.avgPrice.toFixed(2)),
        exit_price: e.price,
        shares: e.shares,
        gross_pnl: Math.round(gross),
        buy_fee: buyFeePortion,
        sell_fee: sellFee,
        tax,
        net_pnl: Math.round(net),
        r_multiple: null,
        hold_days: daysBetween(cur.openDate, e.date),
        exit_reason: "REAL_SELL",
        note: e.note,
      });
      const remain = cur.shares - e.shares;
      if (remain === 0) {
        book.delete(e.code);
      } else {
        book.set(e.code, {
          ...cur,
          shares: remain,
          buyFeesPaid: cur.buyFeesPaid - buyFeePortion,
        });
      }
    }
  }

  return { holdings: Array.from(book.values()), realized, errors };
}
