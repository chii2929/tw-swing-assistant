import { describe, expect, it } from "vitest";
import {
  addTaiwanTradingDays,
  applyDividendCredit,
  buildExitPendingOrder,
  buildOcoExitOrders,
  calcBrokerFee,
  checkPreTradeRisk,
  getLockedSharesForPosition,
  isBarLimitLocked,
  isOddLotShares,
  reconcileAllPendingOrders,
  resolveExecutionQuote,
} from "../simEngine";
import { recommendBestAction } from "../strategyRecommender";
import { AppSimPortfolio, ChartBar, LocalPaperPosition } from "../types";

const samplePos: LocalPaperPosition = {
  id: "pos-1",
  code: "2330",
  name: "台積電",
  industry: "半導體業",
  entry_date: "2026-12-10",
  entry_price: 1000,
  shares: 100,
  initial_shares: 100,
  initial_stop: 950,
  current_stop: 950,
  take_profit: 1200,
  highest_price: 1020,
  lowest_price: 990,
  partial_exit_done: false,
  breakeven_done: false,
  note: "test",
  trade_mode: "SWING",
  side: "LONG",
};

describe("simEngine: odd-lot pricing, real-hours exit orders, OCO & limit locks", () => {
  it("uses live odd-lot ask/bid for odd-lot orders and board price for whole lots", () => {
    expect(isOddLotShares(100)).toBe(true);
    expect(isOddLotShares(1000)).toBe(false);

    const oddBuy = resolveExecutionQuote({
      code: "2330",
      shares: 100,
      action: "BUY",
      boardPrice: 1000,
      liveOddQuote: { price: 1005, bid: 1000, ask: 1005, volume: 5000, source: "TWSE_ODD_LIVE" },
    });
    expect(oddBuy.isOddLot).toBe(true);
    expect(oddBuy.price).toBe(1005);
    expect(oddBuy.source).toBe("TWSE_ODD_LIVE");

    const oddSellFallback = resolveExecutionQuote({
      code: "2330",
      shares: 100,
      action: "SELL",
      boardPrice: 1000,
    });
    expect(oddSellFallback.isOddLot).toBe(true);
    expect(oddSellFallback.price).toBe(995); // -1 tick (5.0 at >=1000)
    expect(oddSellFallback.source).toBe("ESTIMATED_SPREAD");

    const boardBuy = resolveExecutionQuote({
      code: "2330",
      shares: 1000,
      action: "BUY",
      boardPrice: 1000,
    });
    expect(boardBuy.isOddLot).toBe(false);
    expect(boardBuy.price).toBe(1000);
  });

  it("queues after-hours CLOSE order and fills on next trading day open, blocking double-sell", () => {
    const exitOd = buildExitPendingOrder({
      pos: samplePos,
      intent: "CLOSE",
      shares: 100,
      priceType: "MARKET",
      limitPrice: 1020,
      targetTradeDate: "2026-12-14",
      note: "預約平倉",
    });

    expect(getLockedSharesForPosition([exitOd], samplePos.id)).toBe(100);

    const sim: AppSimPortfolio = {
      inceptionDate: "2026-12-01",
      initialCapital: 200000,
      cash: 100000,
      shares006208: 0,
      avg006208: 0,
      shares00631L: 0,
      avg00631L: 0,
      stockPositions: [samplePos],
      pendingOrders: [exitOd],
      closedTrades: [],
      logs: [],
    };

    // Before target date -> must NOT fill!
    const earlyBar: ChartBar[] = [
      { time: "2026-12-11", open: 1010, high: 1020, low: 1005, close: 1015, volume: 10000, ma5: 1000, ma10: 995, ma20: 980, ma60: 950 },
    ];
    const rEarly = reconcileAllPendingOrders(sim, { "2330": earlyBar }, {}, {}, "2026-12-11", false);
    expect(rEarly.filledEvents.length).toBe(0);
    expect(rEarly.nextSim.stockPositions.length).toBe(1);

    // On target trading day -> fills at real open (adjusted for odd-lot)!
    const nextDayBars: ChartBar[] = [
      ...earlyBar,
      { time: "2026-12-14", open: 1030, high: 1040, low: 1020, close: 1035, volume: 12000, ma5: 1010, ma10: 1000, ma20: 985, ma60: 952 },
    ];
    const rFill = reconcileAllPendingOrders(
      sim,
      { "2330": nextDayBars },
      {},
      { "2330": { price: 1028, bid: 1028, ask: 1030, volume: 2000, source: "TWSE_ODD_LIVE" } },
      "2026-12-14",
      true
    );
    expect(rFill.filledEvents.length).toBe(1);
    expect(rFill.nextSim.stockPositions.length).toBe(0);
    expect(rFill.nextSim.closedTrades.length).toBe(1);
    expect(rFill.nextSim.closedTrades[0].exit_price).toBe(1028);
    expect(rFill.nextSim.closedTrades[0].is_odd_lot).toBe(true);
    expect((rFill.nextSim.settlementQueue ?? []).length).toBe(1);
  });

  it("cancels OCO sibling order when stop-loss triggers", () => {
    const oco = buildOcoExitOrders({
      pos: samplePos,
      stopPrice: 950,
      takeProfitPrice: 1200,
      targetTradeDate: "2026-12-14",
    });
    expect(oco.length).toBe(2);

    const sim: AppSimPortfolio = {
      inceptionDate: "2026-12-01",
      initialCapital: 200000,
      cash: 100000,
      shares006208: 0,
      avg006208: 0,
      shares00631L: 0,
      avg00631L: 0,
      stockPositions: [samplePos],
      pendingOrders: oco,
      closedTrades: [],
      logs: [],
    };
    const dropBars: ChartBar[] = [
      { time: "2026-12-11", open: 1000, high: 1005, low: 990, close: 995, volume: 10000, ma5: 1000, ma10: 995, ma20: 980, ma60: 950 },
      { time: "2026-12-14", open: 970, high: 975, low: 940, close: 945, volume: 15000, ma5: 980, ma10: 985, ma20: 975, ma60: 950 },
    ];
    const res = reconcileAllPendingOrders(sim, { "2330": dropBars }, {}, {}, "2026-12-14", true);
    expect(res.nextSim.stockPositions.length).toBe(0);
    expect(res.nextSim.pendingOrders?.filter((o) => o.status === "FILLED").length).toBe(1);
    expect(res.nextSim.pendingOrders?.filter((o) => o.status === "CANCELLED").length).toBe(1);
  });

  it("detects limit-up / limit-down lock, custom broker fees, T+2 dates, dividends & risk guard", () => {
    expect(isBarLimitLocked(100, { open: 110, high: 110, low: 110, close: 110 }, "BUY")).toBe(true);
    expect(isBarLimitLocked(100, { open: 90, high: 90, low: 90, close: 90 }, "SELL")).toBe(true);
    expect(calcBrokerFee(100000, 1000, { discount: 0.28, minFeeBoard: 20, minFeeOdd: 1, enableSlippage: false, slippageTicks: 0 })).toBe(39);
    expect(calcBrokerFee(5000, 50, { discount: 0.28, minFeeBoard: 20, minFeeOdd: 1, enableSlippage: false, slippageTicks: 0 })).toBe(1);
    expect(addTaiwanTradingDays("2026-12-18", 2)).toBe("2026-12-22");

    const risk = checkPreTradeRisk({
      code: "2330",
      industry: "半導體業",
      tradeMode: "DAY_TRADE",
      side: "LONG",
      entryPrice: 100,
      stopPrice: 98,
      shares: 500,
      totalEquity: 100000,
      availableCash: 100000,
      existingPositions: [],
    });
    expect(risk.passed).toBe(false);

    const sim: AppSimPortfolio = {
      inceptionDate: "2026-12-01",
      initialCapital: 100000,
      cash: 50000,
      shares006208: 100,
      avg006208: 110,
      shares00631L: 0,
      avg00631L: 0,
      stockPositions: [],
      closedTrades: [],
      logs: [],
    };
    const divRes = applyDividendCredit(sim, { code: "006208", name: "富邦台50", exDate: "2026-11-16", shares: 100, cashPerShare: 1.5 });
    expect(divRes.credited).toBe(true);
    expect(divRes.nextSim.cash).toBe(50150);
  });

  it("recommends intuitive best action automatically without manual mode switching", () => {
    const bullBars: ChartBar[] = [
      { time: "2026-12-10", open: 98, high: 101, low: 97, close: 100, volume: 1000, ma5: 99, ma10: 97, ma20: 95, ma60: 90 },
      { time: "2026-12-11", open: 100, high: 103, low: 99.5, close: 102.5, volume: 1600, ma5: 100, ma10: 98, ma20: 96, ma60: 90.5 },
    ];
    const rec = recommendBestAction({
      code: "2330",
      bars: bullBars,
      marketBear: false,
      whaleDelta1w: 0.6,
    });
    expect(rec.bias).toBe("BULLISH");
    expect(rec.bestAction).toBe("SWING_LONG");
  });
});
