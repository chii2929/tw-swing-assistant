import React, { useMemo, useState } from "react";
import { Bot, Eye, Hand, RefreshCw, ShieldCheck, Trophy, Zap } from "lucide-react";
import { WatchStockItem } from "../aiDoctor";
import {
  brokerFee,
  buildClosedTrade,
  computeLocalTradeStats,
  evaluatePaperPosition,
  MarketRiskContext,
  suggestShares,
} from "../paperStore";
import { lookupStockAsync, lookupStockSync } from "../stockLookup";
import {
  AppSimPortfolio,
  Candidate,
  ChartBar,
  ETFPlan,
  ForwardLive,
  LocalPaperPosition,
} from "../types";

interface Props {
  tradeDate: string;
  aiEtfPlan: ETFPlan;
  etfPlan: ETFPlan;
  forwardLive: ForwardLive;
  candidates: Candidate[];
  watchlist: WatchStockItem[];
  marketContext: MarketRiskContext;
  charts: Record<string, ChartBar[]>;
  liveCharts?: Record<string, ChartBar[]>;
  refreshingCharts?: boolean;
  onRefreshLiveCharts?: (codes: string[]) => void;
  onAddToWatchlist?: (code: string, name: string) => void;
  stockDirectory?: Record<string, string[]>;
  finmindToken?: string;
  allocationMode: "AI_AUTO" | "CUSTOM";
  appSim?: AppSimPortfolio;
  onChangeSim: (next: AppSimPortfolio) => void;
  onGoETF: () => void;
  notify: (msg: string) => void;
}

function twColor(val: number): string {
  if (val > 0) return "text-twUp";
  if (val < 0) return "text-twDown";
  return "text-slate-300";
}

function fmtNtd(val: number): string {
  const sign = val > 0 ? "+" : "";
  return `${sign}NT$${Math.round(val).toLocaleString()}`;
}

function actionBadgeStyle(action: string): { label: string; cls: string } {
  switch (action) {
    case "ETF_BUY":
      return {
        label: "ETF買進",
        cls: "bg-red-500/20 text-red-300 border border-red-500/30",
      };
    case "ETF_SELL":
      return {
        label: "ETF減碼",
        cls: "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30",
      };
    case "STOCK_BUY":
      return {
        label: "個股買進",
        cls: "bg-amber-500/20 text-amber-300 border border-amber-500/30",
      };
    case "STOCK_SELL":
      return {
        label: "個股出場",
        cls: "bg-sky-500/20 text-sky-300 border border-sky-500/30",
      };
    default:
      return {
        label: action,
        cls: "bg-slate-700 text-slate-200",
      };
  }
}

export function AppSimPanel({
  tradeDate,
  aiEtfPlan,
  etfPlan,
  forwardLive,
  candidates,
  watchlist,
  marketContext,
  charts,
  liveCharts,
  refreshingCharts,
  onRefreshLiveCharts,
  onAddToWatchlist,
  stockDirectory,
  finmindToken,
  allocationMode,
  appSim,
  onChangeSim,
  onGoETF,
  notify,
}: Props) {
  const [simTrack, setSimTrack] = useState<"AI_BOT" | "USER_MANUAL">("AI_BOT");

  const defaultSim: AppSimPortfolio = {
    inceptionDate: tradeDate,
    initialCapital: 40000,
    cash: 40000,
    shares006208: 0,
    avg006208: 0,
    shares00631L: 0,
    avg00631L: 0,
    stockPositions: [],
    closedTrades: [],
    logs: [],
  };

  const sim = appSim ?? defaultSim;
  const [capInput, setCapInput] = useState(String(sim.initialCapital));
  const [simCode, setSimCode] = useState("");
  const [simSession, setSimSession] = useState<"PRE_OPEN" | "MIDDAY">("PRE_OPEN");
  const [simEntry, setSimEntry] = useState("");
  const [simStop, setSimStop] = useState("");
  const [simQty, setSimQty] = useState("");
  const [etfManualCode, setEtfManualCode] = useState<"006208" | "00631L">("006208");
  const [etfManualSide, setEtfManualSide] = useState<"BUY" | "SELL">("BUY");
  const [etfManualShares, setEtfManualShares] = useState("");

  const px6208 = etfPlan.etf_006208.price;
  const px631l = etfPlan.etf_00631l.price;
  const w6208 = etfPlan.etf_006208.target_weight;
  const w631l = etfPlan.etf_00631l.target_weight;
  const wSwing = Math.max(0, Number((1 - w6208 - w631l).toFixed(4)));

  const aiW6208 = aiEtfPlan.etf_006208.target_weight;
  const aiW631l = aiEtfPlan.etf_00631l.target_weight;
  const aiWSwing = Math.max(0, Number((1 - aiW6208 - aiW631l).toFixed(4)));

  const evalStocks = useMemo(
    () =>
      sim.stockPositions.map((p) =>
        evaluatePaperPosition(p, liveCharts?.[p.code] ?? charts[p.code], marketContext)
      ),
    [sim.stockPositions, charts, liveCharts, marketContext]
  );

  const val6208 = sim.shares006208 * px6208;
  const val631l = sim.shares00631L * px631l;
  const valStocks = evalStocks.reduce(
    (s, x) => s + x.currentPrice * x.pos.shares,
    0
  );
  const totalEquity = sim.cash + val6208 + val631l + valStocks;
  const totalRet =
    sim.initialCapital > 0 ? totalEquity / sim.initialCapital - 1 : 0;
  const swingTargetBudget = totalEquity * wSwing;
  const simStats = useMemo(
    () => computeLocalTradeStats(sim.closedTrades),
    [sim.closedTrades]
  );

  const aiEtfHoldings = forwardLive.etf_holdings ?? [];
  const aiLedgerLogs = forwardLive.ledger_logs ?? [];
  const aiEtfMktVal =
    forwardLive.etf_market_value ??
    aiEtfHoldings.reduce((s, h) => s + h.market_value, 0);
  const aiStockMktVal =
    forwardLive.stock_market_value ??
    Math.max(0, forwardLive.market_value - aiEtfMktVal);
  const aiRet = forwardLive.total_return ?? 0;
  const diffRet = totalRet - aiRet;

  // Manual Sim: Rebalance simulated 006208 + 00631L according to current AI or Custom ratio
  const handleRebalanceETF = () => {
    let cash = sim.cash;
    let s6208 = sim.shares006208;
    let avg6208 = sim.avg006208;
    let s631l = sim.shares00631L;
    let avg631l = sim.avg00631L;
    const logs = [...sim.logs];

    const targetSh6208 = px6208 > 0 ? Math.floor((totalEquity * w6208) / px6208) : 0;
    const targetSh631l = px631l > 0 ? Math.floor((totalEquity * w631l) / px631l) : 0;

    // 1. Process sells first to free cash
    const diff631 = targetSh631l - s631l;
    if (diff631 < 0) {
      const sellN = Math.abs(diff631);
      const amt = sellN * px631l;
      const fee = brokerFee(amt);
      const tax = Math.floor(amt * 0.001 + 0.5);
      cash += amt - fee - tax;
      s631l -= sellN;
      if (s631l === 0) avg631l = 0;
      logs.unshift(`${tradeDate} 手動模擬減碼 00631L ${sellN}股 @ ${px631l}`);
    }

    const diff6208 = targetSh6208 - s6208;
    if (diff6208 < 0) {
      const sellN = Math.abs(diff6208);
      const amt = sellN * px6208;
      const fee = brokerFee(amt);
      const tax = Math.floor(amt * 0.001 + 0.5);
      cash += amt - fee - tax;
      s6208 -= sellN;
      if (s6208 === 0) avg6208 = 0;
      logs.unshift(`${tradeDate} 手動模擬減碼 006208 ${sellN}股 @ ${px6208}`);
    }

    // 2. Process buys within available cash
    if (diff6208 > 0 && px6208 > 0) {
      let buyN = diff6208;
      while (buyN > 0 && buyN * px6208 + brokerFee(buyN * px6208) > cash) buyN--;
      if (buyN > 0) {
        const cost = buyN * px6208 + brokerFee(buyN * px6208);
        avg6208 = (avg6208 * s6208 + px6208 * buyN) / (s6208 + buyN);
        s6208 += buyN;
        cash -= cost;
        logs.unshift(`${tradeDate} 手動模擬買入 006208 ${buyN}股 @ ${px6208}`);
      }
    }

    if (diff631 > 0 && px631l > 0) {
      let buyN = diff631;
      while (buyN > 0 && buyN * px631l + brokerFee(buyN * px631l) > cash) buyN--;
      if (buyN > 0) {
        const cost = buyN * px631l + brokerFee(buyN * px631l);
        avg631l = (avg631l * s631l + px631l * buyN) / (s631l + buyN);
        s631l += buyN;
        cash -= cost;
        logs.unshift(`${tradeDate} 手動模擬買入 00631L ${buyN}股 @ ${px631l}`);
      }
    }

    onChangeSim({
      ...sim,
      cash: Math.round(cash),
      shares006208: s6208,
      avg006208: Number(avg6208.toFixed(2)),
      shares00631L: s631l,
      avg00631L: Number(avg631l.toFixed(2)),
      logs: logs.slice(0, 30),
    });
    notify(
      `手動模擬倉已依${allocationMode === "CUSTOM" ? "自訂" : "AI建議"}比例 (${Math.round(
        w6208 * 100
      )}% / ${Math.round(w631l * 100)}% / ${Math.round(wSwing * 100)}%) 配倉 ETF！`
    );
  };

  const handleManualEtfTrade = (e: React.FormEvent) => {
    e.preventDefault();
    const sh = Math.floor(Number(etfManualShares));
    if (!sh || sh <= 0) {
      notify("請輸入大於 0 的 ETF 股數");
      return;
    }
    const is6208 = etfManualCode === "006208";
    const px = is6208 ? px6208 : px631l;
    if (px <= 0) return;

    let cash = sim.cash;
    let s6208 = sim.shares006208;
    let avg6208 = sim.avg006208;
    let s631l = sim.shares00631L;
    let avg631l = sim.avg00631L;

    if (etfManualSide === "BUY") {
      const fee = brokerFee(sh * px);
      const cost = sh * px + fee;
      if (cost > cash) {
        notify("手動模擬倉現金不足以買進該 ETF 股數");
        return;
      }
      cash -= cost;
      if (is6208) {
        avg6208 = (avg6208 * s6208 + px * sh) / (s6208 + sh);
        s6208 += sh;
      } else {
        avg631l = (avg631l * s631l + px * sh) / (s631l + sh);
        s631l += sh;
      }
    } else {
      const curHeld = is6208 ? s6208 : s631l;
      if (sh > curHeld) {
        notify(`目前手動模擬僅持有 ${curHeld} 股 ${etfManualCode}`);
        return;
      }
      const amt = sh * px;
      const fee = brokerFee(amt);
      const tax = Math.floor(amt * 0.001 + 0.5);
      cash += amt - fee - tax;
      if (is6208) {
        s6208 -= sh;
        if (s6208 === 0) avg6208 = 0;
      } else {
        s631l -= sh;
        if (s631l === 0) avg631l = 0;
      }
    }

    onChangeSim({
      ...sim,
      cash: Math.round(cash),
      shares006208: s6208,
      avg006208: Number(avg6208.toFixed(2)),
      shares00631L: s631l,
      avg00631L: Number(avg631l.toFixed(2)),
      logs: [
        `${tradeDate} 手動模擬${etfManualSide === "BUY" ? "買入" : "賣出"} ${etfManualCode} ${sh}股 @ ${px}`,
        ...sim.logs,
      ].slice(0, 30),
    });
    setEtfManualShares("");
    notify(`手動模擬${etfManualSide === "BUY" ? "買入" : "賣出"} ${etfManualCode} ${sh} 股成功`);
  };

  const handleResetCapital = () => {
    const cap = Math.max(10000, Number(capInput) || 100000);
    onChangeSim({
      ...defaultSim,
      inceptionDate: tradeDate,
      initialCapital: cap,
      cash: cap,
      logs: [`${tradeDate} 重設手動模擬本金 NT$${cap.toLocaleString()}（勝率歸零重新起算）`],
    });
    notify(`已重設手動模擬本金為 NT$${cap.toLocaleString()}`);
  };

  const handleSimBuyCandidate = (c: Candidate, session: "PRE_OPEN" | "MIDDAY") => {
    const px = session === "PRE_OPEN" ? c.limit_buy_price : c.close;
    const stop = c.stop_trigger_price;
    let qty = suggestShares(
      Math.max(20000, swingTargetBudget) * forwardLive.defense.risk_scale,
      px,
      stop
    );
    while (qty > 0 && qty * px + brokerFee(qty * px) > sim.cash) qty--;
    if (qty <= 0) {
      notify("手動模擬可用現金或波段比例額度不足");
      return;
    }
    const cost = qty * px + brokerFee(qty * px);
    const newPos: LocalPaperPosition = {
      id: `${Date.now()}-${c.code}`,
      code: c.code,
      name: c.name,
      industry: c.industry,
      entry_date: tradeDate,
      entry_price: px,
      shares: qty,
      initial_shares: qty,
      initial_stop: stop,
      current_stop: stop,
      highest_price: px,
      partial_exit_done: false,
      breakeven_done: false,
      session,
      note: session === "PRE_OPEN" ? "08:23 盤前手動模擬買進" : "12:51 盤中手動模擬買進",
    };
    onChangeSim({
      ...sim,
      cash: Math.round(sim.cash - cost),
      stockPositions: [newPos, ...sim.stockPositions],
      logs: [
        `${tradeDate} [${session === "PRE_OPEN" ? "盤前" : "盤中12:51"}] 手動模擬買進 ${c.code} ${c.name} ${qty}股 @ ${px}`,
        ...sim.logs,
      ].slice(0, 30),
    });
    notify(`手動模擬買進成功：${c.code} ${c.name} ${qty} 股`);
  };

  const handleSimManualOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    const c = simCode.trim().toUpperCase();
    const entry = Number(simEntry);
    const stop = Number(simStop);
    if (!c || entry <= 0 || stop <= 0 || stop >= entry) {
      notify("請輸入代號，並確認進場價大於停損價");
      return;
    }
    const meta = await lookupStockAsync(c, stockDirectory, finmindToken);
    const autoQ = suggestShares(
      Math.max(20000, swingTargetBudget) * forwardLive.defense.risk_scale,
      entry,
      stop
    );
    let qty = simQty ? Math.floor(Number(simQty)) : autoQ;
    while (qty > 0 && qty * entry + brokerFee(qty * entry) > sim.cash) qty--;
    if (qty <= 0) {
      notify("手動模擬現金不足以買進該股數");
      return;
    }
    const cost = qty * entry + brokerFee(qty * entry);
    const newPos: LocalPaperPosition = {
      id: `${Date.now()}-${c}`,
      code: c,
      name: meta.name,
      industry: meta.industry,
      entry_date: tradeDate,
      entry_price: entry,
      shares: qty,
      initial_shares: qty,
      initial_stop: stop,
      current_stop: stop,
      highest_price: entry,
      partial_exit_done: false,
      breakeven_done: false,
      session: simSession,
      note: simSession === "PRE_OPEN" ? "盤前手動模擬" : "盤中手動模擬",
    };
    onChangeSim({
      ...sim,
      cash: Math.round(sim.cash - cost),
      stockPositions: [newPos, ...sim.stockPositions],
      logs: [
        `${tradeDate} [${simSession === "PRE_OPEN" ? "盤前" : "盤中"}] 手動模擬買進 ${c} ${meta.name} ${qty}股 @ ${entry}`,
        ...sim.logs,
      ].slice(0, 30),
    });
    setSimCode("");
    setSimQty("");
    notify(`已手動模擬買進 ${c} ${meta.name} (${meta.industry}) ${qty} 股`);
  };

  const handleSimCloseStock = (pos: LocalPaperPosition, exitPx: number) => {
    const tr = buildClosedTrade(
      pos,
      tradeDate,
      exitPx,
      pos.shares,
      1,
      exitPx <= pos.current_stop ? "STOP_LOSS" : "SIM_EXIT",
      true,
      pos.note
    );
    const proceeds = exitPx * pos.shares - tr.sell_fee - tr.tax;
    onChangeSim({
      ...sim,
      cash: Math.round(sim.cash + proceeds),
      stockPositions: sim.stockPositions.filter((x) => x.id !== pos.id),
      closedTrades: [tr, ...sim.closedTrades],
      logs: [
        `${tradeDate} 手動模擬平倉 ${pos.code} ${pos.name} ${pos.shares}股 @ ${exitPx} (${fmtNtd(tr.net_pnl)})`,
        ...sim.logs,
      ].slice(0, 30),
    });
    notify(`手動模擬平倉 ${pos.code}，淨損益 ${fmtNtd(tr.net_pnl)}`);
  };

  const handleSimBuyWatchlist = (w: WatchStockItem) => {
    const rep = w.lastReport;
    const bars = liveCharts?.[w.code] ?? charts[w.code];
    const latestClose = rep?.close ?? (bars?.length ? bars[bars.length - 1].close : w.avgPrice);
    if (!latestClose || latestClose <= 0) {
      notify(`${w.code} 尚未有報價，請先至「今日決策」自選診斷室評估一次`);
      return;
    }
    const px = latestClose;
    const stop = rep?.stopPrice && rep.stopPrice < px ? rep.stopPrice : Number((px * 0.94).toFixed(2));
    let qty = suggestShares(
      Math.max(20000, swingTargetBudget) * forwardLive.defense.risk_scale,
      px,
      stop
    );
    while (qty > 0 && qty * px + brokerFee(qty * px) > sim.cash) qty--;
    if (qty <= 0) {
      notify("手動模擬可用現金不足以買進該自選股");
      return;
    }
    const cost = qty * px + brokerFee(qty * px);
    const newPos: LocalPaperPosition = {
      id: `${Date.now()}-${w.code}`,
      code: w.code,
      name: rep?.name || w.name,
      industry: rep?.industry || lookupStockSync(w.code, stockDirectory)?.industry || "自選觀察",
      entry_date: tradeDate,
      entry_price: px,
      shares: qty,
      initial_shares: qty,
      initial_stop: stop,
      current_stop: stop,
      highest_price: px,
      partial_exit_done: false,
      breakeven_done: false,
      session: "MIDDAY",
      note: "自選觀察轉模擬下單",
    };
    onChangeSim({
      ...sim,
      cash: Math.round(sim.cash - cost),
      stockPositions: [newPos, ...sim.stockPositions],
      logs: [
        `${tradeDate} [自選轉模擬] 買進 ${w.code} ${newPos.name} ${qty}股 @ ${px}`,
        ...sim.logs,
      ].slice(0, 30),
    });
    notify(`已從自選模擬買進 ${w.code} ${newPos.name} ${qty} 股 @ ${px}`);
  };

  const handleSimReduceStock = (
    pos: LocalPaperPosition,
    sellQty: number,
    exitPx: number,
    reasonLabel: string
  ) => {
    const qty = Math.min(pos.shares, Math.max(1, Math.floor(sellQty)));
    if (qty >= pos.shares) {
      handleSimCloseStock(pos, exitPx);
      return;
    }
    const tr = buildClosedTrade(
      pos,
      tradeDate,
      exitPx,
      qty,
      1,
      "PARTIAL_EXIT",
      false,
      reasonLabel
    );
    const proceeds = exitPx * qty - tr.sell_fee - tr.tax;
    onChangeSim({
      ...sim,
      cash: Math.round(sim.cash + proceeds),
      stockPositions: sim.stockPositions.map((x) =>
        x.id === pos.id
          ? { ...x, shares: x.shares - qty, partial_exit_done: true }
          : x
      ),
      closedTrades: [tr, ...sim.closedTrades],
      logs: [
        `${tradeDate} ${reasonLabel} ${pos.code} ${pos.name} 賣出 ${qty}股 @ ${exitPx} (${fmtNtd(tr.net_pnl)})`,
        ...sim.logs,
      ].slice(0, 30),
    });
    notify(`已減碼 ${pos.code} ${qty} 股（剩 ${pos.shares - qty} 股），淨損益 ${fmtNtd(tr.net_pnl)}`);
  };

  const handleSimAddStock = (pos: LocalPaperPosition, addQty: number, buyPx: number) => {
    let qty = Math.floor(addQty);
    if (qty <= 0 || buyPx <= 0) return;
    while (qty > 0 && qty * buyPx + brokerFee(qty * buyPx) > sim.cash) qty--;
    if (qty <= 0) {
      notify("手動模擬可用現金不足以加碼");
      return;
    }
    const cost = qty * buyPx + brokerFee(qty * buyPx);
    const newShares = pos.shares + qty;
    const newAvg = Number(((pos.entry_price * pos.shares + buyPx * qty) / newShares).toFixed(2));
    onChangeSim({
      ...sim,
      cash: Math.round(sim.cash - cost),
      stockPositions: sim.stockPositions.map((x) =>
        x.id === pos.id
          ? {
              ...x,
              shares: newShares,
              initial_shares: x.initial_shares + qty,
              entry_price: newAvg,
              highest_price: Math.max(x.highest_price, buyPx),
            }
          : x
      ),
      logs: [
        `${tradeDate} 手動模擬加碼 ${pos.code} ${pos.name} +${qty}股 @ ${buyPx}（均價 ${newAvg}）`,
        ...sim.logs,
      ].slice(0, 30),
    });
    notify(`已加碼 ${pos.code} +${qty} 股（新均價 ${newAvg}）`);
  };

  const handleSimRaiseStop = (posId: string, newStop: number) => {
    onChangeSim({
      ...sim,
      stockPositions: sim.stockPositions.map((x) =>
        x.id === posId && newStop > x.current_stop
          ? { ...x, current_stop: newStop, breakeven_done: true }
          : x
      ),
      logs: [`${tradeDate} 上移模擬停損至 ${newStop.toFixed(2)}`, ...sim.logs].slice(0, 30),
    });
    notify(`已上移停損至 ${newStop.toFixed(2)}（停損只升不降）`);
  };

  const codeHint = lookupStockSync(simCode, stockDirectory);

  return (
    <div className="space-y-4">
      {/* Top Side-by-Side PK Banner + Dual-Track Switcher */}
      <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
            <Trophy className="h-4 w-4 text-amber-400" />
            雙軌模擬操盤對決（零過去歷史偷看 · 已含手續費與證交稅）
          </div>
          <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[11px] text-slate-300">
            手動 vs AI 差距:{" "}
            <strong className={twColor(diffRet)}>
              {diffRet >= 0 ? "+" : ""}
              {(diffRet * 100).toFixed(2)}%
            </strong>
          </span>
        </div>

        {/* 2-Card PK Scoreboard / Mode Switcher */}
        <div className="grid grid-cols-2 gap-2.5 text-left">
          <button
            type="button"
            onClick={() => setSimTrack("AI_BOT")}
            className={`rounded-2xl border p-3 transition text-left ${
              simTrack === "AI_BOT"
                ? "border-red-500 bg-red-500/10 shadow-sm"
                : "border-slate-800 bg-panelSoft hover:border-slate-700"
            }`}
          >
            <div className="flex items-center justify-between text-xs font-bold text-slate-100">
              <span className="flex items-center gap-1">
                <Bot className="h-3.5 w-3.5 text-red-400" />
                AI 全自動模擬倉
              </span>
              {simTrack === "AI_BOT" && (
                <span className="rounded bg-red-500 px-1.5 py-0.5 text-[10px] text-white">
                  檢視中
                </span>
              )}
            </div>
            <div className={`mt-1.5 text-base font-extrabold ${twColor(aiRet)}`}>
              NT${Math.round(forwardLive.equity).toLocaleString()}{" "}
              <span className="text-xs">
                ({aiRet >= 0 ? "+" : ""}
                {(aiRet * 100).toFixed(2)}%)
              </span>
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-400">
              免按鍵 · 雲端 AI 依自身建議自動買賣
            </div>
          </button>

          <button
            type="button"
            onClick={() => setSimTrack("USER_MANUAL")}
            className={`rounded-2xl border p-3 transition text-left ${
              simTrack === "USER_MANUAL"
                ? "border-amber-500 bg-amber-500/10 shadow-sm"
                : "border-slate-800 bg-panelSoft hover:border-slate-700"
            }`}
          >
            <div className="flex items-center justify-between text-xs font-bold text-slate-100">
              <span className="flex items-center gap-1">
                <Hand className="h-3.5 w-3.5 text-amber-400" />
                我的手動模擬倉
              </span>
              {simTrack === "USER_MANUAL" && (
                <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] text-slate-950 font-bold">
                  操作中
                </span>
              )}
            </div>
            <div className={`mt-1.5 text-base font-extrabold ${twColor(totalRet)}`}>
              NT${Math.round(totalEquity).toLocaleString()}{" "}
              <span className="text-xs">
                ({totalRet >= 0 ? "+" : ""}
                {(totalRet * 100).toFixed(2)}%)
              </span>
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-400">
              由你自由模擬下單 ETF ＆ 個股
            </div>
          </button>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* TRACK A: 🤖 AI 100% AUTONOMOUS CLOUD BOT (READ-ONLY)                  */}
      {/* ===================================================================== */}
      {simTrack === "AI_BOT" && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-red-500/30 bg-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
                  <Bot className="h-4 w-4 text-red-400" />
                  AI 全自動模擬倉（{forwardLive.inception_date} 起算 · 全程免人工點擊）
                </h2>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  AI 每日於雲端排程（09:00 開盤 / 12:51 盤中 / 18:26 盤後）完全依照自身產出建議自動買賣：
                  目前目標配置 006208 {(aiW6208 * 100).toFixed(0)}% · 正二 {(aiW631l * 100).toFixed(0)}% · 波段個股池{" "}
                  {(aiWSwing * 100).toFixed(0)}%
                </p>
              </div>
              <span className="flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
                <ShieldCheck className="h-3.5 w-3.5" />
                唯讀監控 · AI 自動執行中
              </span>
            </div>

            {/* AI Account KPIs */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 text-xs">
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">
                  AI 模擬總資產（初始 NT${Math.round(forwardLive.allocated_budget).toLocaleString()}）
                </div>
                <div className={`mt-1 text-base font-bold ${twColor(aiRet)}`}>
                  NT${Math.round(forwardLive.equity).toLocaleString()} (
                  {aiRet >= 0 ? "+" : ""}
                  {(aiRet * 100).toFixed(2)}%)
                </div>
              </div>
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">AI 可用現金餘額</div>
                <div className="mt-1 text-base font-bold text-slate-100">
                  NT${Math.round(forwardLive.cash).toLocaleString()}
                </div>
              </div>
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">AI 持倉市值 (ETF / 個股)</div>
                <div className="mt-1 font-semibold text-amber-300">
                  ${Math.round(aiEtfMktVal).toLocaleString()} / $
                  {Math.round(aiStockMktVal).toLocaleString()}
                </div>
              </div>
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">AI 上線後個股已平倉勝率</div>
                <div className="mt-1 text-base font-bold text-twUp">
                  {forwardLive.stats.total_trades === 0
                    ? "0勝0敗 (剛起算)"
                    : `${(forwardLive.stats.win_rate * 100).toFixed(1)}% (${forwardLive.stats.wins}勝${forwardLive.stats.losses}敗)`}
                </div>
              </div>
            </div>

            {/* AI Auto-Held ETF Positions */}
            <div className="space-y-2 border-t border-slate-800 pt-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-200">
                  📦 AI 自動持有 ETF 部位（權重偏離 ≥ 4% 時 AI 自動買賣再平衡）
                </span>
                <span className="text-[11px] text-slate-400">含手續費與 0.1% ETF 證交稅</span>
              </div>
              {aiEtfHoldings.length === 0 ? (
                <div className="rounded-xl bg-panelSoft p-3 text-slate-400">
                  目前 AI 尚未持有 ETF 部位。
                </div>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {aiEtfHoldings.map((eh) => (
                    <div
                      key={eh.code}
                      className="flex items-center justify-between rounded-xl bg-panelSoft p-3"
                    >
                      <div>
                        <div className="font-bold text-slate-100">
                          {eh.code} {eh.name}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          持有 {eh.shares} 股 · 均價 {eh.avg_price.toFixed(2)} · 現價{" "}
                          {eh.current_price.toFixed(2)}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-semibold text-slate-100">
                          NT${Math.round(eh.market_value).toLocaleString()}
                        </div>
                        <div className={`text-[11px] font-bold ${twColor(eh.unrealized_pnl)}`}>
                          {fmtNtd(eh.unrealized_pnl)} ({(eh.unrealized_pct * 100).toFixed(2)}%)
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* AI Auto-Held Swing Stock Positions */}
            <div className="space-y-2 border-t border-slate-800 pt-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-200">
                  📈 AI 自動持有波段個股（觸及停損/移動停利/時間停損 AI 自動出場）
                </span>
                <span className="text-[11px] text-slate-400">{forwardLive.defense.label}</span>
              </div>
              {forwardLive.active_positions.length === 0 ? (
                <div className="rounded-xl bg-panelSoft p-3 text-[11px] text-slate-400">
                  目前 AI 個股空手觀望中（當大盤允許進場且出現 BUY 標的時，AI 會於隔日開盤或 12:51 盤中自動買進）。
                </div>
              ) : (
                <div className="space-y-2">
                  {forwardLive.active_positions.map((pos) => (
                    <div
                      key={pos.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-panelSoft p-3"
                    >
                      <div>
                        <strong>
                          {pos.code} {pos.name}
                        </strong>{" "}
                        <span className="text-slate-400">
                          ({pos.industry} · {pos.shares}股 @ {pos.entry_price.toFixed(2)})
                        </span>
                        <div className="text-[11px] text-slate-400">
                          進場日 {pos.entry_date} · 現價 {pos.current_price.toFixed(2)} · 防守停損{" "}
                          {pos.current_stop.toFixed(2)}
                        </div>
                      </div>
                      <div className={`font-bold ${twColor(pos.unrealized_pnl)}`}>
                        {fmtNtd(pos.unrealized_pnl)} ({(pos.unrealized_pct * 100).toFixed(2)}%)
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* AI Pending / Executed Order Queue */}
          <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-2.5 text-xs">
            <div className="font-semibold text-slate-200">
              📋 AI 個股自動委託佇列（隔日開盤限價單 ＆ 12:51 盤中即時單）
            </div>
            {forwardLive.orders.length === 0 ? (
              <p className="text-[11px] text-slate-400">
                目前尚無待執行個股委託單（空頭保護或無量化十關 BUY 訊號時 AI 不亂出手）。
              </p>
            ) : (
              <div className="space-y-1.5">
                {forwardLive.orders.slice(0, 12).map((od) => (
                  <div
                    key={od.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-panelSoft px-3 py-2"
                  >
                    <div>
                      <span className="font-bold text-slate-100">
                        {od.code} {od.name}
                      </span>{" "}
                      <span className="text-[11px] text-slate-400">
                        ({od.signal_date} 訊號 · 限價 {od.limit_price} · 停損 {od.stop_price})
                      </span>
                      <div className="text-[11px] text-slate-400">{od.detail}</div>
                    </div>
                    <span
                      className={`rounded-lg px-2 py-0.5 text-[10.5px] font-bold ${
                        od.status === "FILLED"
                          ? "bg-red-500/20 text-red-300"
                          : od.status === "PENDING"
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-slate-700 text-slate-300"
                      }`}
                    >
                      {od.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* AI Autonomous Trade Execution Audit Log */}
          <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200">
                🧾 AI 全自動下單與交易流水帳（真實模擬扣費紀錄）
              </span>
              <span className="text-[11px] text-slate-400">共 {aiLedgerLogs.length} 筆</span>
            </div>
            {aiLedgerLogs.length === 0 ? (
              <p className="text-[11px] text-slate-400">尚無自動成交紀錄。</p>
            ) : (
              <div className="space-y-1.5">
                {aiLedgerLogs.slice(0, 20).map((lg) => {
                  const badge = actionBadgeStyle(lg.action);
                  return (
                    <div
                      key={lg.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-panelSoft px-3 py-2"
                    >
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${badge.cls}`}>
                            {badge.label}
                          </span>
                          <span className="font-bold text-slate-100">
                            {lg.code} {lg.name}
                          </span>
                          <span className="text-slate-300">
                            {lg.shares}股 @ {lg.price.toFixed(2)}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {lg.exec_date} [{lg.session}] · {lg.detail}
                        </div>
                      </div>
                      <div className="text-[11px] text-slate-400">
                        稅費 NT${lg.fee_tax}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TRACK B: 🖐️ USER MANUAL SIMULATION PORTFOLIO                         */}
      {/* ===================================================================== */}
      {simTrack === "USER_MANUAL" && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-amber-500/30 bg-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
                  <Hand className="h-4 w-4 text-amber-400" />
                  我的手動模擬倉（{sim.inceptionDate} 起算 · 儲存在手機本機）
                </h2>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  套用你的「{allocationMode === "CUSTOM" ? "🎛️ 自訂比例" : "🤖 AI 建議比例"}」：
                  006208 {(w6208 * 100).toFixed(0)}% · 正二 {(w631l * 100).toFixed(0)}% · 個股波段{" "}
                  {(wSwing * 100).toFixed(0)}%（不會影響 AI 全自動模擬倉與真實帳本）
                </p>
              </div>
              <button
                type="button"
                onClick={onGoETF}
                className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300"
              >
                調整我的比例拉桿 →
              </button>
            </div>

            {/* User Sim KPIs */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 text-xs">
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">手動模擬總資產 (報酬率)</div>
                <div className={`mt-1 text-base font-bold ${twColor(totalRet)}`}>
                  NT${Math.round(totalEquity).toLocaleString()} (
                  {totalRet >= 0 ? "+" : ""}
                  {(totalRet * 100).toFixed(2)}%)
                </div>
              </div>
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">手動模擬可用現金</div>
                <div className="mt-1 text-base font-bold text-slate-100">
                  NT${Math.round(sim.cash).toLocaleString()}
                </div>
              </div>
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">ETF 模擬市值 (6208/正二)</div>
                <div className="mt-1 font-semibold text-amber-300">
                  ${Math.round(val6208).toLocaleString()} ({sim.shares006208}股) / $
                  {Math.round(val631l).toLocaleString()} ({sim.shares00631L}股)
                </div>
              </div>
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-[11px] text-slate-400">手動個股模擬勝率</div>
                <div className="mt-1 text-base font-bold text-twUp">
                  {simStats.total_trades === 0
                    ? "0勝0敗 (剛起算)"
                    : `${(simStats.win_rate * 100).toFixed(1)}% (${simStats.wins}勝${simStats.losses}敗)`}
                </div>
              </div>
            </div>

            {/* One-Click Ratio Rebalance + Custom ETF Manual Buy/Sell + Capital Reset */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2.5 text-xs">
              <button
                type="button"
                onClick={handleRebalanceETF}
                className="flex items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2 font-semibold text-slate-950 hover:bg-amber-400"
              >
                <Zap className="h-3.5 w-3.5" />
                依我的設定比例一鍵模擬買賣 ETF
              </button>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  value={capInput}
                  onChange={(e) => setCapInput(e.target.value)}
                  className="w-28 rounded-xl border border-slate-700 bg-panelSoft px-2.5 py-1.5 text-slate-100"
                />
                <button
                  type="button"
                  onClick={handleResetCapital}
                  className="flex items-center gap-1 rounded-xl border border-slate-700 px-2.5 py-1.5 text-slate-300 hover:bg-slate-800"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> 重設本金
                </button>
              </div>
            </div>

            {/* Manual Custom ETF Share Order Form */}
            <form
              onSubmit={handleManualEtfTrade}
              className="grid grid-cols-2 gap-2 border-t border-slate-800 pt-2.5 sm:grid-cols-4 text-xs"
            >
              <select
                value={etfManualCode}
                onChange={(e) => setEtfManualCode(e.target.value as "006208" | "00631L")}
                className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
              >
                <option value="006208">006208 富邦台50 (現價 {px6208})</option>
                <option value="00631L">00631L 台灣50正2 (現價 {px631l})</option>
              </select>
              <select
                value={etfManualSide}
                onChange={(e) => setEtfManualSide(e.target.value as "BUY" | "SELL")}
                className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
              >
                <option value="BUY">模擬買進 ETF</option>
                <option value="SELL">模擬賣出 ETF</option>
              </select>
              <input
                type="number"
                value={etfManualShares}
                onChange={(e) => setEtfManualShares(e.target.value)}
                placeholder="輸入模擬股數 (如100)"
                className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
              />
              <button
                type="submit"
                className="rounded-xl border border-amber-500/40 bg-amber-500/15 py-2 font-semibold text-amber-300 hover:bg-amber-500/25"
              >
                自訂股數模擬下單 ETF
              </button>
            </form>
          </div>

          {/* User Manual Stock Simulation Order Box */}
          <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-3">
            <div className="text-xs font-semibold text-slate-200">
              🌅 盤前 (08:23) ＆ 🕛 盤中尾盤 (12:51) 個股手動模擬下單（波段池參考額度 NT$
              {Math.round(swingTargetBudget).toLocaleString()}）
            </div>

            {candidates.filter((c) => c.verdict === "BUY").length > 0 && (
              <div className="space-y-1.5">
                {candidates
                  .filter((c) => c.verdict === "BUY")
                  .map((c) => (
                    <div
                      key={c.code}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-panelSoft px-3 py-2 text-xs"
                    >
                      <span>
                        <strong>
                          {c.code} {c.name}
                        </strong>{" "}
                        · 限價 {c.limit_buy_price} · 停損 {c.stop_trigger_price}
                      </span>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleSimBuyCandidate(c, "PRE_OPEN")}
                          className="rounded-lg bg-red-500 px-2.5 py-1 text-[11px] font-semibold text-white"
                        >
                          模擬盤前買進
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSimBuyCandidate(c, "MIDDAY")}
                          className="rounded-lg border border-red-500/40 bg-red-500/15 px-2.5 py-1 text-[11px] font-semibold text-red-300"
                        >
                          模擬12:51尾盤買
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            )}

            {watchlist.length > 0 && (
              <div className="space-y-1.5 border-t border-slate-800 pt-2.5">
                <div className="flex items-center gap-1 text-[11px] font-semibold text-amber-300">
                  <Eye className="h-3.5 w-3.5" />
                  從我的自選觀察清單一鍵模擬下單（{watchlist.length} 檔）：
                </div>
                {watchlist.map((w) => {
                  const rep = w.lastReport;
                  return (
                    <div
                      key={w.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-panelSoft px-3 py-2 text-xs"
                    >
                      <div>
                        <strong>
                          {w.code} {rep?.name || w.name}
                        </strong>{" "}
                        {rep ? (
                          <span className="text-[11px] text-slate-400">
                            · 現價 {rep.close}
                            {typeof rep.dayChangePct === "number" && (
                              <span className={`ml-1 ${twColor(rep.dayChangePct)}`}>
                                ({rep.dayChangePct >= 0 ? "+" : ""}
                                {(rep.dayChangePct * 100).toFixed(1)}%)
                              </span>
                            )}{" "}
                            · 建議 {rep.suggestedShares}股 · 停損 {rep.stopPrice}
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">· 尚無報價（點擊買進前請先診斷）</span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSimBuyWatchlist(w)}
                        className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
                      >
                        自選模擬買進
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <form
              onSubmit={handleSimManualOrder}
              className="grid grid-cols-2 gap-2 sm:grid-cols-6 text-xs"
            >
              <select
                value={simSession}
                onChange={(e) => setSimSession(e.target.value as "PRE_OPEN" | "MIDDAY")}
                className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
              >
                <option value="PRE_OPEN">🌅 盤前開盤單</option>
                <option value="MIDDAY">🕛 12:51 盤中單</option>
              </select>
              <div className="flex items-center gap-1">
                <input
                  value={simCode}
                  onChange={(e) => setSimCode(e.target.value)}
                  placeholder="輸入代號 (如2330)"
                  className="w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
                />
                {codeHint && (
                  <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-1 text-[10px] text-amber-300">
                    {codeHint.name}
                  </span>
                )}
              </div>
              <input
                type="number"
                step="0.01"
                value={simEntry}
                onChange={(e) => setSimEntry(e.target.value)}
                placeholder="模擬買進價"
                className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
              />
              <input
                type="number"
                step="0.01"
                value={simStop}
                onChange={(e) => setSimStop(e.target.value)}
                placeholder="停損價"
                className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
              />
              <input
                type="number"
                value={simQty}
                onChange={(e) => setSimQty(e.target.value)}
                placeholder="股數(空白自動算)"
                className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
              />
              <button
                type="submit"
                className="rounded-xl bg-red-500 py-2 font-semibold text-white hover:bg-red-600"
              >
                執行手動模擬買進
              </button>
            </form>

            {/* Active Manual Simulated Stock Positions */}
            {evalStocks.length > 0 && (
              <div className="space-y-2.5 pt-2 text-xs border-t border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-200">
                    我的手動模擬持倉中個股（自動追蹤漲跌 ＆ AI 風險加減碼建議）：
                  </span>
                  {onRefreshLiveCharts && (
                    <button
                      type="button"
                      disabled={refreshingCharts}
                      onClick={() =>
                        onRefreshLiveCharts(sim.stockPositions.map((p) => p.code))
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3 w-3 ${refreshingCharts ? "animate-spin" : ""}`} />
                      {refreshingCharts ? "更新報價中…" : "刷新即時報價"}
                    </button>
                  )}
                </div>
                {evalStocks.map((ev) => {
                  const inWatchlist = watchlist.some((w) => w.code === ev.pos.code);
                  const riskBadgeCls =
                    ev.advice.riskLevel === "HIGH"
                      ? "bg-red-500/20 text-red-300 border-red-500/40"
                      : ev.advice.riskLevel === "MEDIUM"
                      ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
                      : "bg-emerald-500/20 text-emerald-300 border-emerald-500/40";
                  return (
                    <div
                      key={ev.pos.id}
                      className="rounded-xl border border-slate-800 bg-panelSoft p-3 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <strong className="text-sm text-slate-100">
                            {ev.pos.code} {ev.pos.name}
                          </strong>{" "}
                          <span className="text-slate-400">
                            ({ev.pos.industry} · {ev.pos.shares}股 @ {ev.pos.entry_price})
                          </span>
                          <div className="mt-0.5 text-[11px] text-slate-300">
                            現價 <strong>{ev.currentPrice.toFixed(2)}</strong>{" "}
                            <span className={`font-semibold ${twColor(ev.dayChangePct)}`}>
                              (日 {ev.dayChangePct >= 0 ? "+" : ""}
                              {(ev.dayChangePct * 100).toFixed(2)}%)
                            </span>{" "}
                            · 停損 <strong className="text-twDown">{ev.pos.current_stop.toFixed(2)}</strong> · 更新{" "}
                            {ev.latestDate}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className={`text-sm font-bold ${twColor(ev.unrealizedPnl)}`}>
                            {fmtNtd(ev.unrealizedPnl)} ({ev.unrealizedPct >= 0 ? "+" : ""}
                            {(ev.unrealizedPct * 100).toFixed(2)}%)
                          </div>
                          <span
                            className={`inline-block mt-0.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${riskBadgeCls}`}
                          >
                            {ev.actionBadge}
                          </span>
                        </div>
                      </div>

                      <div className="rounded-lg bg-bgDeep/70 px-2.5 py-1.5 text-[11px] text-slate-300">
                        🤖 AI 風險建議：{ev.advice.reason}
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        {ev.recommendedStop > ev.pos.current_stop && (
                          <button
                            type="button"
                            onClick={() => handleSimRaiseStop(ev.pos.id, ev.recommendedStop)}
                            className="rounded-lg bg-amber-500/20 border border-amber-500/40 px-2.5 py-1 text-[11px] font-semibold text-amber-300"
                          >
                            上移停損 {ev.recommendedStop.toFixed(2)}
                          </button>
                        )}
                        {ev.advice.action === "REDUCE" &&
                          ev.advice.reducePct > 0 &&
                          ev.advice.reducePct < 100 &&
                          ev.pos.shares >= 2 && (
                            <button
                              type="button"
                              onClick={() =>
                                handleSimReduceStock(
                                  ev.pos,
                                  ev.advice.reduceShares,
                                  ev.currentPrice,
                                  `AI依風險建議減碼 ${ev.advice.reducePct}%`
                                )
                              }
                              className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
                            >
                              依AI減碼 {ev.advice.reducePct}% ({ev.advice.reduceShares}股)
                            </button>
                          )}
                        {ev.advice.action === "ADD" && ev.advice.addShares > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              handleSimAddStock(ev.pos, ev.advice.addShares, ev.currentPrice)
                            }
                            className="rounded-lg bg-red-500/20 border border-red-500/40 px-2.5 py-1 text-[11px] font-semibold text-red-300"
                          >
                            依AI加碼 +{ev.advice.addShares}股
                          </button>
                        )}
                        {ev.pos.shares >= 2 && (
                          <button
                            type="button"
                            onClick={() => {
                              const raw = window.prompt(
                                `輸入 ${ev.pos.code} 減碼比例 %（例如 30 代表減碼 30%，目前持有 ${ev.pos.shares} 股）：`,
                                String(ev.advice.reducePct > 0 && ev.advice.reducePct < 100 ? ev.advice.reducePct : 30)
                              );
                              const pct = Number(raw);
                              if (pct > 0 && pct < 100) {
                                const qty = Math.max(1, Math.round((ev.pos.shares * pct) / 100));
                                handleSimReduceStock(
                                  ev.pos,
                                  qty,
                                  ev.currentPrice,
                                  `自訂減碼 ${pct}%`
                                );
                              }
                            }}
                            className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                          >
                            自訂減碼%
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const raw = window.prompt(
                              `輸入 ${ev.pos.code} 模擬加碼股數（現價 ${ev.currentPrice.toFixed(2)}）：`,
                              String(Math.max(1, Math.round(ev.pos.shares * 0.25)))
                            );
                            const q = Math.floor(Number(raw));
                            if (q > 0) {
                              handleSimAddStock(ev.pos, q, ev.currentPrice);
                            }
                          }}
                          className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                        >
                          +加碼
                        </button>
                        {!inWatchlist && onAddToWatchlist && (
                          <button
                            type="button"
                            onClick={() => onAddToWatchlist(ev.pos.code, ev.pos.name)}
                            className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] text-sky-300"
                          >
                            +自選追蹤
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const raw = window.prompt(
                              `輸入 ${ev.pos.code} 手動模擬平倉成交價：`,
                              String(ev.currentPrice)
                            );
                            if (raw && Number(raw) > 0) {
                              handleSimCloseStock(ev.pos, Number(raw));
                            }
                          }}
                          className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                        >
                          平倉結算
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Recent User Manual Simulation Execution Log */}
            {sim.logs.length > 0 && (
              <div className="border-t border-slate-800 pt-2 text-[11px] text-slate-400 space-y-1">
                <div>我的手動模擬操盤紀錄：</div>
                {sim.logs.slice(0, 8).map((lg, idx) => (
                  <div key={idx}>• {lg}</div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
