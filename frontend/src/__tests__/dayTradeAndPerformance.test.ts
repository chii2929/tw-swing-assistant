import { describe, expect, it } from "vitest";
import {
  actualProfitNtd,
  actualReturnPct,
  computeTradeBasedProfitAndCapital,
  computeTwrSeries,
  mergeCapitalFlows,
  migrateCapitalFlows,
  netContributed,
} from "../performance";
import {
  buildBidirectionalDayTradeSignals,
  recalculateHistoricalFalseStopDayTrades,
  runAiDayTradeCycle,
  stepDayTradePosition,
} from "../dayTradeEngine";
import { AiDayTradeSimState, IntradayBar, LocalPaperPosition } from "../types";
import { AiIntradaySimItem, IntradayQuoteSnapshot } from "../intradayMonitor";

function makeBar(hh: number, mm: number, o: number, h: number, l: number, c: number): IntradayBar {
  const ts = Math.floor(Date.UTC(2026, 11, 23, hh, mm, 0) / 1000);
  return {
    date: "2026-12-23",
    ts,
    label: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`,
    open: o,
    high: h,
    low: l,
    close: c,
    volume: 10000,
    vwap: (h + l + c) / 3,
    ma5: c,
    ma12: c,
    source: "FUGLE",
  };
}

describe("performance.ts (exclude added capital from profit & TWR)", () => {
  it("excludes capital top-ups from actual profit and keeps TWR flat on deposit day", () => {
    const flows = [
      { id: "init", date: "2026-12-03", amount: 40000, kind: "INITIAL" as const },
      { id: "top1", date: "2026-12-10", amount: 1000000, kind: "TOPUP" as const },
    ];
    expect(netContributed(flows)).toBe(1040000);
    // Suppose equity is 1,078,526 after adding 1,000,000 to 40,000 -> real profit is +38,526, NOT +1,038,526!
    expect(actualProfitNtd(1078526, flows)).toBe(38526);
    expect(actualReturnPct(1078526, flows)).toBeCloseTo(38526 / 1040000, 4);

    // TWR series: Day 1 = 40,000 (0%); Day 2 = 42,000 (+5%); Day 3 deposit +1,000,000 -> equity 1,042,000 (still +5%!)
    const series = computeTwrSeries(
      [
        { date: "2026-12-03", equity: 40000, cash: 40000, marketValue: 0, drawdown: 0, benchmarkClose: 42000 },
        { date: "2026-12-09", equity: 42000, cash: 42000, marketValue: 0, drawdown: 0, benchmarkClose: 41000 },
        { date: "2026-12-10", equity: 1042000, cash: 1042000, marketValue: 0, drawdown: 0, benchmarkClose: 41000 },
      ],
      flows,
      40000
    );
    expect(series[1].twrPct).toBeCloseTo(0.05, 4);
    expect(series[2].twrPct).toBeCloseTo(0.05, 4); // Deposit day MUST NOT create a fake return jump!
    expect(series[2].profitNtd).toBe(2000);
    expect(series[2].drawdown).toBe(0);
  });

  it("migrates legacy top-up logs and deduplicates merged capital flows", () => {
    const migrated = migrateCapitalFlows(140000, "2026-12-03", [
      "2026-12-10 [手動新增本金] 入金 +NT$100,000（總投入本金 NT$140,000）",
    ]);
    expect(netContributed(migrated)).toBe(140000);
    expect(migrated.length).toBe(2);
    expect(migrated[0].amount).toBe(40000);
    expect(migrated[1].amount).toBe(100000);

    const merged = mergeCapitalFlows(migrated, migrated);
    expect(merged.length).toBe(2);
  });

  it("never counts cross-device added capital as profit even when initialCapital is stale ($350k vs $1.15M equity)", () => {
    // Reproduces user's exact screenshot: totalEquity = 1,155,904, stale initialCapital = 350,000,
    // closedTrades net = -2,000, unrealized net = +15,000 -> REAL profit MUST be +13,000, NOT +805,904!
    const perf = computeTradeBasedProfitAndCapital({
      totalEquity: 1155904,
      closedTrades: [{ net_pnl: 3000 }, { net_pnl: -5000 }],
      stockUnrealizedPnl: 15000,
      etfUnrealizedPnl: 0,
      dividendCash: 0,
      fallbackContributed: 350000,
    });
    expect(perf.realizedPnl).toBe(-2000);
    expect(perf.unrealizedPnl).toBe(15000);
    expect(perf.actualProfit).toBe(13000);
    expect(perf.trueContributed).toBe(1142904);
    expect(perf.actualReturnPct).toBeCloseTo(13000 / 1142904, 5);
  });
});

describe("dayTradeEngine.ts (fix Bug 1-4 & bidirectional LONG/SHORT)", () => {
  it("Regression Bug 1: morning low BEFORE entry_ts MUST NOT stop out a newly opened LONG position", () => {
    const entryBar = makeBar(11, 0, 100, 101, 99.5, 100.5);
    const bars: IntradayBar[] = [
      makeBar(9, 5, 95, 97, 94, 96), // Morning low 94 is BELOW stop 98!
      entryBar,
      makeBar(11, 5, 100.5, 102, 100, 101.5), // Post-entry stays above stop 98
    ];
    const pos: LocalPaperPosition = {
      id: "p1",
      code: "2330",
      name: "台積電",
      industry: "半導體",
      entry_date: "2026-12-23",
      entry_ts: entryBar.ts,
      entry_price: 100.5,
      shares: 1000,
      initial_shares: 1000,
      initial_stop: 98,
      current_stop: 98,
      take_profit: 104,
      highest_price: 100.5,
      lowest_price: 100.5,
      partial_exit_done: false,
      breakeven_done: false,
      note: "",
      trade_mode: "DAY_TRADE",
      side: "LONG",
    };

    const res = stepDayTradePosition(pos, bars, 101.5, 11 * 60 + 5, true);
    expect(res.exited).toBe(false);
  });

  it("handles SHORT stop-loss and take-profit strictly on post-entry bars with conservative stop-first tie-break", () => {
    const entryBar = makeBar(10, 0, 50, 50.5, 49.5, 50);
    const pos: LocalPaperPosition = {
      id: "s1",
      code: "3481",
      name: "群創",
      industry: "光電",
      entry_date: "2026-12-23",
      entry_ts: entryBar.ts,
      entry_price: 50,
      shares: 1000,
      initial_shares: 1000,
      initial_stop: 51,
      current_stop: 51,
      take_profit: 48,
      highest_price: 50,
      lowest_price: 50,
      partial_exit_done: false,
      breakeven_done: false,
      note: "",
      trade_mode: "DAY_TRADE",
      side: "SHORT",
    };

    // Bar touches BOTH stop (51.2 >= 51) and TP (47.5 <= 48) -> conservative STOP wins
    const bothBar = makeBar(10, 5, 50, 51.2, 47.5, 48.5);
    const resBoth = stepDayTradePosition(pos, [entryBar, bothBar], 48.5, 10 * 60 + 5, true);
    expect(resBoth.exited).toBe(true);
    expect(resBoth.reason).toBe("AI_DT_STOP");
    expect(resBoth.exitPrice).toBe(51);

    // Clean SHORT take-profit
    const tpBar = makeBar(10, 5, 49.5, 50.0, 47.8, 48.0);
    const resTp = stepDayTradePosition(pos, [entryBar, tpBar], 48.0, 10 * 60 + 5, true);
    expect(resTp.exited).toBe(true);
    expect(resTp.reason).toBe("AI_DT_TP");
    expect(resTp.exitPrice).toBe(48);
  });

  it("blocks SYNTHETIC quotes and generates SHORT signals during bear market", () => {
    const item: AiIntradaySimItem = {
      code: "3481",
      name: "群創",
      industry: "光電",
      price: 30,
      dayRet: -0.025,
      vwap: 30.8,
      stopPrice: 31,
      limitBuyPrice: 30,
      suggestedShares: 1000,
      aiAction: "AI_WAIT",
      aiLabel: "",
      aiTone: "warn",
      aiReason: "",
    };

    // 1. Synthetic quote MUST be rejected
    const synthQuote: IntradayQuoteSnapshot = {
      code: "3481",
      date: "2026-12-23",
      lastTime: "10:00",
      open: 31,
      high: 31.2,
      low: 29.9,
      close: 30,
      prevClose: 30.8,
      dayRet: -0.026,
      volume: 50000,
      vwap: 30.8,
      bars5m: [{ ...makeBar(10, 0, 30.3, 30.4, 29.9, 30), source: "SYNTHETIC" }],
      source: "SYNTHETIC",
    };
    expect(
      buildBidirectionalDayTradeSignals({
        items: [item],
        quotes: { "3481": synthQuote },
        dailyCharts: {},
        marketBear: true,
      })
    ).toHaveLength(0);

    // 2. Live FUGLE quote in bear market generates SHORT signal
    const liveQuote: IntradayQuoteSnapshot = {
      ...synthQuote,
      bars5m: [makeBar(10, 0, 30.3, 30.4, 29.9, 30)],
      source: "FUGLE",
      bestBid: 29.95,
      bestAsk: 30.0,
    };
    const sigs = buildBidirectionalDayTradeSignals({
      items: [item],
      quotes: { "3481": liveQuote },
      dailyCharts: {},
      marketBear: true,
    });
    expect(sigs).toHaveLength(1);
    expect(sigs[0].side).toBe("SHORT");
    expect(sigs[0].entryPrice).toBe(29.95);
    expect(sigs[0].stopPrice).toBeGreaterThan(sigs[0].entryPrice);
    expect(sigs[0].takeProfitPrice).toBeLessThan(sigs[0].entryPrice);
  });

  it("enforces same-day cooldown after stop-out so AI cannot repeatedly re-enter a stopped stock", () => {
    const state: AiDayTradeSimState = {
      enabled: true,
      initialCapital: 100000,
      cash: 100000,
      positions: [],
      closedTrades: [
        {
          code: "3481",
          name: "群創",
          entry_date: "2026-12-23",
          exit_date: "2026-12-23",
          entry_price: 30,
          exit_price: 30.6,
          shares: 1000,
          gross_pnl: -600,
          buy_fee: 12,
          sell_fee: 12,
          tax: 45,
          net_pnl: -669,
          r_multiple: -1.1,
          hold_days: 0,
          exit_reason: "AI_DT_STOP",
        },
      ],
      logs: [],
    };
    const res = runAiDayTradeCycle({
      state,
      todayTw: "2026-12-23",
      nowTimeStr: "10:15:00",
      minutesTw: 10 * 60 + 15,
      isIntraday: true,
      forceScan: false,
      aiItems: [
        {
          code: "3481",
          name: "群創",
          industry: "光電",
          price: 30,
          dayRet: -0.025,
          vwap: 30.8,
          stopPrice: 31,
          limitBuyPrice: 30,
          suggestedShares: 1000,
          aiAction: "AI_WAIT",
          aiLabel: "",
          aiTone: "warn",
          aiReason: "",
        },
      ],
      quotes: {
        "3481": {
          code: "3481",
          date: "2026-12-23",
          lastTime: "10:15",
          open: 31,
          high: 31.2,
          low: 29.9,
          close: 30,
          prevClose: 30.8,
          dayRet: -0.026,
          volume: 50000,
          vwap: 30.8,
          bars5m: [makeBar(10, 15, 30.3, 30.4, 29.9, 30)],
          source: "FUGLE",
          bestBid: 29.95,
        },
      },
      dailyCharts: {},
      marketBear: true,
    });
    expect(res.nextState.positions).toHaveLength(0);
  });

  it("recalculates legacy false AI_DT_STOP trades (e.g. 6418 12/24 short 39.95 -> close 39.65) and restores cash", () => {
    const state: AiDayTradeSimState = {
      enabled: true,
      initialCapital: 180000,
      cash: 167297,
      positions: [],
      closedTrades: [
        {
          code: "6418",
          name: "詠昇",
          entry_date: "2026-12-24",
          exit_date: "2026-12-24",
          entry_price: 39.95,
          exit_price: 40.75,
          shares: 1000,
          gross_pnl: -800,
          buy_fee: 16,
          sell_fee: 15,
          tax: 59,
          net_pnl: -890,
          r_multiple: -1.1,
          hold_days: 0,
          exit_reason: "AI_DT_STOP",
          side: "SHORT",
        },
      ],
      logs: [],
    };
    const res = recalculateHistoricalFalseStopDayTrades(state, {
      "6418": [
        {
          time: "2026-12-24",
          open: 42.1,
          high: 42.1,
          low: 39.25,
          close: 39.65,
          volume: 500000,
          ma5: null,
          ma10: null,
          ma20: null,
          ma60: null,
        },
      ],
    });
    expect(res.fixedCount).toBe(1);
    expect(res.nextState.closedTrades[0].exit_price).toBe(39.65);
    expect(res.nextState.closedTrades[0].exit_reason).toBe("AI_DT_EOD_RECALC");
    expect(res.nextState.closedTrades[0].net_pnl).toBeGreaterThan(200);
    expect(res.pnlDeltaNtd).toBe(res.nextState.closedTrades[0].net_pnl - -890);
    expect(res.nextState.cash).toBe(167297 + res.pnlDeltaNtd);
  });

  it("opens 5-minute AI SWING odd-lot entries with exact HH:mm:ss entry_time and holds past 13:20 EOD", () => {
    const state: AiDayTradeSimState = {
      accountId: "ai-swing-test",
      accountName: "AI 波段5分K測試",
      strategyMode: "SWING_ONLY",
      enabled: true,
      initialCapital: 50000,
      cash: 50000,
      positions: [],
      closedTrades: [],
      logs: [],
    };
    const bar10 = makeBar(10, 0, 198, 201, 197.5, 200);
    const opened = runAiDayTradeCycle({
      state,
      todayTw: "2026-12-24",
      nowTimeStr: "10:05:12",
      minutesTw: 10 * 60 + 5,
      isIntraday: true,
      forceScan: false,
      aiItems: [
        {
          code: "2330",
          name: "台積電",
          industry: "半導體",
          price: 200,
          dayRet: 0.03,
          vwap: 199,
          stopPrice: 192,
          limitBuyPrice: 202,
          suggestedShares: 50,
          aiAction: "AI_BUY_BREAKOUT",
          aiLabel: "突破",
          aiTone: "buy",
          aiReason: "5分K突破均價線",
        },
      ],
      quotes: {
        "2330": {
          code: "2330",
          date: "2026-12-24",
          lastTime: "10:05",
          open: 196,
          high: 201,
          low: 195,
          close: 200,
          prevClose: 194,
          dayRet: 0.0309,
          volume: 500000,
          vwap: 199,
          bars5m: [bar10],
          source: "FUGLE",
          bestAsk: 200.5,
        },
      },
      dailyCharts: {},
      marketBear: false,
    });
    expect(opened.nextState.positions).toHaveLength(1);
    const swingPos = opened.nextState.positions[0];
    expect(swingPos.trade_mode).toBe("SWING");
    expect(swingPos.entry_time).toBe("10:05:12");

    // At 13:25 EOD, SWING position MUST NOT be force-offset!
    const eodRes = stepDayTradePosition(swingPos, [bar10], 201, 13 * 60 + 25, true);
    expect(eodRes.exited).toBe(false);
  });
});
