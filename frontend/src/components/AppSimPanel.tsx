import React, { useMemo, useState } from "react";
import { Bot, RefreshCw, Zap } from "lucide-react";
import {
  brokerFee,
  buildClosedTrade,
  computeLocalTradeStats,
  evaluatePaperPosition,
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
  etfPlan: ETFPlan;
  forwardLive: ForwardLive;
  candidates: Candidate[];
  charts: Record<string, ChartBar[]>;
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

export function AppSimPanel({
  tradeDate,
  etfPlan,
  forwardLive,
  candidates,
  charts,
  stockDirectory,
  finmindToken,
  allocationMode,
  appSim,
  onChangeSim,
  onGoETF,
  notify,
}: Props) {
  const defaultSim: AppSimPortfolio = {
    inceptionDate: tradeDate,
    initialCapital: 100000,
    cash: 100000,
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

  const px6208 = etfPlan.etf_006208.price;
  const px631l = etfPlan.etf_00631l.price;
  const w6208 = etfPlan.etf_006208.target_weight;
  const w631l = etfPlan.etf_00631l.target_weight;
  const wSwing = Math.max(0, Number((1 - w6208 - w631l).toFixed(4)));

  const evalStocks = useMemo(
    () => sim.stockPositions.map((p) => evaluatePaperPosition(p, charts[p.code])),
    [sim.stockPositions, charts]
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

  // Rebalance simulated 006208 + 00631L according to current AI or Custom ratio!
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
      logs.unshift(`${tradeDate} 模擬減碼 00631L ${sellN}股 @ ${px631l}`);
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
      logs.unshift(`${tradeDate} 模擬減碼 006208 ${sellN}股 @ ${px6208}`);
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
        logs.unshift(`${tradeDate} 模擬買入 006208 ${buyN}股 @ ${px6208}`);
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
        logs.unshift(`${tradeDate} 模擬買入 00631L ${buyN}股 @ ${px631l}`);
      }
    }

    onChangeSim({
      ...sim,
      cash: Math.round(cash),
      shares006208: s6208,
      avg006208: Number(avg6208.toFixed(2)),
      shares00631L: s631l,
      avg00631L: Number(avg631l.toFixed(2)),
      logs: logs.slice(0, 25),
    });
    notify(
      `已依${allocationMode === "CUSTOM" ? "自訂" : "AI建議"}比例 (${Math.round(
        w6208 * 100
      )}% / ${Math.round(w631l * 100)}% / ${Math.round(wSwing * 100)}%) 模擬配倉 ETF！`
    );
  };

  const handleResetCapital = () => {
    const cap = Math.max(10000, Number(capInput) || 100000);
    onChangeSim({
      ...defaultSim,
      inceptionDate: tradeDate,
      initialCapital: cap,
      cash: cap,
      logs: [`${tradeDate} 重設模擬本金 NT$${cap.toLocaleString()}（勝率歸零重新起算）`],
    });
    notify(`已重設 App 模擬本金為 NT$${cap.toLocaleString()}`);
  };

  const handleSimBuyCandidate = (c: Candidate, session: "PRE_OPEN" | "MIDDAY") => {
    const px = session === "PRE_OPEN" ? c.limit_buy_price : c.close;
    const stop = c.stop_trigger_price;
    let qty = suggestShares(
      swingTargetBudget * forwardLive.defense.risk_scale,
      px,
      stop
    );
    while (qty > 0 && qty * px + brokerFee(qty * px) > sim.cash) qty--;
    if (qty <= 0) {
      notify("模擬可用現金或波段比例額度不足");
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
      note: session === "PRE_OPEN" ? "08:23 盤前模擬買進" : "12:51 盤中尾盤模擬買進",
    };
    onChangeSim({
      ...sim,
      cash: Math.round(sim.cash - cost),
      stockPositions: [newPos, ...sim.stockPositions],
      logs: [
        `${tradeDate} [${session === "PRE_OPEN" ? "盤前" : "盤中12:51"}] 模擬買進 ${c.code} ${c.name} ${qty}股 @ ${px}`,
        ...sim.logs,
      ].slice(0, 25),
    });
    notify(`模擬買進成功：${c.code} ${c.name} ${qty} 股`);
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
      swingTargetBudget * forwardLive.defense.risk_scale,
      entry,
      stop
    );
    let qty = simQty ? Math.floor(Number(simQty)) : autoQ;
    while (qty > 0 && qty * entry + brokerFee(qty * entry) > sim.cash) qty--;
    if (qty <= 0) {
      notify("模擬現金不足以買進該股數");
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
      note: simSession === "PRE_OPEN" ? "盤前委託模擬" : "盤中尾盤模擬",
    };
    onChangeSim({
      ...sim,
      cash: Math.round(sim.cash - cost),
      stockPositions: [newPos, ...sim.stockPositions],
      logs: [
        `${tradeDate} [${simSession === "PRE_OPEN" ? "盤前" : "盤中"}] 模擬買進 ${c} ${meta.name} ${qty}股 @ ${entry}`,
        ...sim.logs,
      ].slice(0, 25),
    });
    setSimCode("");
    setSimQty("");
    notify(`已模擬買進 ${c} ${meta.name} (${meta.industry}) ${qty} 股`);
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
        `${tradeDate} 模擬平倉 ${pos.code} ${pos.name} ${pos.shares}股 @ ${exitPx} (${fmtNtd(tr.net_pnl)})`,
        ...sim.logs,
      ].slice(0, 25),
    });
    notify(`模擬平倉 ${pos.code}，淨損益 ${fmtNtd(tr.net_pnl)}`);
  };

  const codeHint = lookupStockSync(simCode, stockDirectory);

  return (
    <div className="space-y-4">
      {/* Unified App Simulated Portfolio Header */}
      <div className="rounded-2xl border border-red-500/30 bg-panel p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-1.5 text-sm font-bold">
              <Bot className="h-4 w-4 text-red-400" />
              App 雙池合一模擬操盤艙（{sim.inceptionDate} 起算 · 零過去歷史偷看）
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-400">
              同步套用你的「{allocationMode === "CUSTOM" ? "🎛️ 自訂比例" : "🤖 AI 建議比例"}」：
              006208 {(w6208 * 100).toFixed(0)}% · 正二 {(w631l * 100).toFixed(0)}% · 個股波段{" "}
              {(wSwing * 100).toFixed(0)}%
            </p>
          </div>
          <button
            type="button"
            onClick={onGoETF}
            className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300"
          >
            調整比例設定 →
          </button>
        </div>

        {/* Capital & Total Return KPIs */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 text-xs">
          <div className="rounded-xl bg-panelSoft p-2.5">
            <div className="text-[11px] text-slate-400">模擬總資產 (報酬率)</div>
            <div className={`mt-1 text-base font-bold ${twColor(totalRet)}`}>
              NT${Math.round(totalEquity).toLocaleString()} ({(totalRet * 100).toFixed(2)}%)
            </div>
          </div>
          <div className="rounded-xl bg-panelSoft p-2.5">
            <div className="text-[11px] text-slate-400">可用現金餘額</div>
            <div className="mt-1 text-base font-bold text-slate-100">
              NT${Math.round(sim.cash).toLocaleString()}
            </div>
          </div>
          <div className="rounded-xl bg-panelSoft p-2.5">
            <div className="text-[11px] text-slate-400">ETF 模擬市值 (6208/正二)</div>
            <div className="mt-1 font-semibold text-amber-300">
              ${Math.round(val6208).toLocaleString()} / ${Math.round(val631l).toLocaleString()}
            </div>
          </div>
          <div className="rounded-xl bg-panelSoft p-2.5">
            <div className="text-[11px] text-slate-400">上線後個股模擬勝率</div>
            <div className="mt-1 text-base font-bold text-twUp">
              {simStats.total_trades === 0
                ? "0勝0敗 (剛起算)"
                : `${(simStats.win_rate * 100).toFixed(1)}% (${simStats.wins}勝${simStats.losses}敗)`}
            </div>
          </div>
        </div>

        {/* One-Click ETF Allocation & Capital Reset */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2.5 text-xs">
          <button
            type="button"
            onClick={handleRebalanceETF}
            className="flex items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2 font-semibold text-slate-950 hover:bg-amber-400"
          >
            <Zap className="h-3.5 w-3.5" />
            依目前比例一鍵模擬買賣/再平衡 ETF（006208:{sim.shares006208}股 / 正二:{sim.shares00631L}股）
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
      </div>

      {/* Dual-Session (08:23 Pre-Open & 12:51 Midday) Stock Simulation Order Box */}
      <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-3">
        <div className="text-xs font-semibold text-slate-200">
          🌅 盤前 (08:23) ＆ 🕛 盤中尾盤 (12:51) 個股模擬下單（波段池額度 NT$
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

        <form onSubmit={handleSimManualOrder} className="grid grid-cols-2 gap-2 sm:grid-cols-5 text-xs">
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
          <button
            type="submit"
            className="col-span-2 sm:col-span-1 rounded-xl bg-red-500 py-2 font-semibold text-white hover:bg-red-600"
          >
            執行模擬買進
          </button>
        </form>

        {/* Active Simulated Stock Positions */}
        {evalStocks.length > 0 && (
          <div className="space-y-2 pt-1 text-xs">
            <div className="text-[11px] text-slate-400">模擬持倉中個股：</div>
            {evalStocks.map((ev) => (
              <div
                key={ev.pos.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-panelSoft p-3"
              >
                <div>
                  <strong>
                    {ev.pos.code} {ev.pos.name}
                  </strong>{" "}
                  <span className="text-slate-400">
                    ({ev.pos.industry} · {ev.pos.shares}股 @ {ev.pos.entry_price})
                  </span>
                  <div className="text-[11px] text-slate-400">
                    停損 {ev.pos.current_stop} · 狀態：{ev.actionBadge}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`font-bold ${twColor(ev.unrealizedPnl)}`}>
                    {fmtNtd(ev.unrealizedPnl)}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const raw = window.prompt(
                        `輸入 ${ev.pos.code} 模擬平倉成交價：`,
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
            ))}
          </div>
        )}

        {/* Recent Simulation Execution Log */}
        {sim.logs.length > 0 && (
          <div className="border-t border-slate-800 pt-2 text-[11px] text-slate-400 space-y-1">
            <div>近期模擬操盤紀錄：</div>
            {sim.logs.slice(0, 6).map((lg, idx) => (
              <div key={idx}>• {lg}</div>
            ))}
          </div>
        )}
      </div>

      {/* Cloud Auto-Bot Reference */}
      <div className="rounded-2xl border border-slate-800 bg-panel p-4 text-xs space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-slate-200">
            ☁️ 雲端每日排程全自動參考艙（{forwardLive.inception_date} 起算）
          </span>
          <span className="text-slate-400">{forwardLive.defense.label}</span>
        </div>
        <p className="text-[11px] text-slate-400">
          雲端自動佇列委託：{forwardLive.orders.length} 筆 · 已平倉勝率：
          {forwardLive.stats.total_trades === 0
            ? "尚無平倉 (0勝0敗)"
            : `${(forwardLive.stats.win_rate * 100).toFixed(1)}%`}
        </p>
      </div>
    </div>
  );
}
