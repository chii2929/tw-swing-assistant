import React, { useMemo, useState } from "react";
import { FastForward, Play, RotateCcw, ShieldCheck, Trophy } from "lucide-react";
import { brokerFee, sellTax } from "../paperStore";
import { ChartBar } from "../types";
import { KLineChart } from "./KLineChart";

interface Props {
  charts: Record<string, ChartBar[]>;
  stockDirectory?: Record<string, string[]>;
}

interface ReplayTrade {
  entryIdx: number;
  exitIdx: number;
  entryPx: number;
  exitPx: number;
  shares: number;
  netPnl: number;
  reason: string;
}

export function ReplayGymPanel({ charts, stockDirectory }: Props) {
  const eligibleCodes = useMemo(
    () => Object.keys(charts).filter((c) => (charts[c]?.length ?? 0) >= 35),
    [charts]
  );

  const [sessionSeed, setSessionSeed] = useState(0);
  const [selectedCode, setSelectedCode] = useState<string>(() => eligibleCodes[0] ?? "");
  const [cursor, setCursor] = useState(20);
  const [cash, setCash] = useState(100000);
  const [pos, setPos] = useState<{
    entryIdx: number;
    entryPx: number;
    shares: number;
    stopPx: number;
  } | null>(null);
  const [trades, setTrades] = useState<ReplayTrade[]>([]);
  const [revealed, setRevealed] = useState(false);

  const activeCode = selectedCode && charts[selectedCode] ? selectedCode : eligibleCodes[0] ?? "";
  const fullBars = charts[activeCode] ?? [];
  const visibleBars = fullBars.slice(0, Math.min(fullBars.length, cursor));
  const curBar = visibleBars[visibleBars.length - 1];
  const isFinished = fullBars.length > 0 && cursor >= fullBars.length;

  const startRandomSession = () => {
    if (!eligibleCodes.length) return;
    const nextIdx = (eligibleCodes.indexOf(activeCode) + 1 + sessionSeed) % eligibleCodes.length;
    setSelectedCode(eligibleCodes[nextIdx]);
    setSessionSeed((s) => s + 1);
    setCursor(20);
    setCash(100000);
    setPos(null);
    setTrades([]);
    setRevealed(false);
  };

  const stepForward = (steps = 1) => {
    if (!fullBars.length || isFinished) return;
    let nextC = cursor;
    let curPos = pos;
    let curCash = cash;
    const newTrades = [...trades];

    for (let s = 0; s < steps; s++) {
      if (nextC >= fullBars.length) break;
      const bar = fullBars[nextC];
      nextC += 1;
      // Auto stop-loss trigger on next bar's real low
      if (curPos && bar.low <= curPos.stopPx) {
        const exitPx = bar.open <= curPos.stopPx ? bar.open : curPos.stopPx;
        const buyAmt = curPos.entryPx * curPos.shares;
        const sellAmt = exitPx * curPos.shares;
        const net = Math.round(sellAmt - buyAmt - brokerFee(buyAmt) - brokerFee(sellAmt) - sellTax(sellAmt, false, activeCode));
        curCash = Math.round(curCash + sellAmt - brokerFee(sellAmt) - sellTax(sellAmt, false, activeCode));
        newTrades.push({
          entryIdx: curPos.entryIdx,
          exitIdx: nextC - 1,
          entryPx: curPos.entryPx,
          exitPx: Number(exitPx.toFixed(2)),
          shares: curPos.shares,
          netPnl: net,
          reason: "觸及自動停損",
        });
        curPos = null;
      }
    }

    setCursor(nextC);
    setPos(curPos);
    setCash(curCash);
    setTrades(newTrades);
    if (nextC >= fullBars.length) setRevealed(true);
  };

  const handleBuy = () => {
    if (!curBar || pos || isFinished) return;
    const entryPx = curBar.close;
    const stopPx = Number((entryPx * 0.94).toFixed(2));
    const shares = Math.max(1, Math.floor((cash * 0.4) / entryPx));
    const cost = Math.round(entryPx * shares + brokerFee(entryPx * shares));
    if (cost > cash || shares <= 0) return;
    setCash((c) => Math.round(c - cost));
    setPos({ entryIdx: cursor - 1, entryPx, shares, stopPx });
  };

  const handleSell = () => {
    if (!curBar || !pos) return;
    const exitPx = curBar.close;
    const buyAmt = pos.entryPx * pos.shares;
    const sellAmt = exitPx * pos.shares;
    const net = Math.round(sellAmt - buyAmt - brokerFee(buyAmt) - brokerFee(sellAmt) - sellTax(sellAmt, false, activeCode));
    setCash((c) => Math.round(c + sellAmt - brokerFee(sellAmt) - sellTax(sellAmt, false, activeCode)));
    setTrades((t) => [
      ...t,
      {
        entryIdx: pos.entryIdx,
        exitIdx: cursor - 1,
        entryPx: pos.entryPx,
        exitPx,
        shares: pos.shares,
        netPnl: net,
        reason: "手動獲利/停損出場",
      },
    ]);
    setPos(null);
  };

  const equity = cash + (pos && curBar ? pos.shares * curBar.close : 0);
  const retPct = ((equity - 100000) / 100000) * 100;
  const stockName = stockDirectory?.[activeCode]?.[0] ?? activeCode;

  if (!eligibleCodes.length) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-panel p-6 text-center text-xs text-slate-400">
        目前快照 K 線歷史長度不足 35 根，無法啟動盲測重播訓練。
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-indigo-500/35 bg-panel p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-indigo-300">
            <Trophy className="h-4 w-4" />
            歷史 K 線盲測重播訓練場（Bar-by-Bar Replay Gym）
          </h3>
          <p className="text-[11px] text-slate-400">
            隱藏股名與日期，一根一根 K 線練習買進、停損與出場紀律，5 分鐘練完兩個月波段！
          </p>
        </div>
        <div className="flex items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={startRandomSession}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-panelSoft px-3 py-1.5 font-semibold text-slate-200 hover:bg-slate-800"
          >
            <RotateCcw className="h-3.5 w-3.5" /> 換一檔盲測
          </button>
        </div>
      </div>

      {/* Status Bar */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 rounded-xl bg-panelSoft p-2.5 text-xs">
        <div>
          <div className="text-[10px] text-slate-400">盲測標的</div>
          <div className="font-bold text-white">
            {revealed ? `${activeCode} ${stockName}` : "🔒 匿名訓練股"}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-400">進度</div>
          <div className="font-bold text-slate-100">
            第 {cursor} / {fullBars.length} 根 K 棒
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-400">模擬總資產</div>
          <div className={`font-bold ${retPct >= 0 ? "text-twUp" : "text-twDown"}`}>
            NT${Math.round(equity).toLocaleString()} ({retPct >= 0 ? "+" : ""}
            {retPct.toFixed(2)}%)
          </div>
        </div>
        <div>
          <div className="text-[10px] text-slate-400">目前狀態</div>
          <div className="font-bold text-amber-300">
            {pos ? `持倉 ${pos.shares}股 @ ${pos.entryPx} (損 ${pos.stopPx})` : "空手觀望"}
          </div>
        </div>
      </div>

      {/* Blind Chart */}
      {visibleBars.length > 0 && (
        <KLineChart
          bars={visibleBars}
          entryPrice={pos?.entryPx}
          stopPrice={pos?.stopPx}
          height={230}
        />
      )}

      {/* Action Controls */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          disabled={isFinished}
          onClick={() => stepForward(1)}
          className="inline-flex items-center gap-1 rounded-xl bg-indigo-500 px-3.5 py-2 font-bold text-white hover:bg-indigo-400 disabled:opacity-40"
        >
          <Play className="h-3.5 w-3.5" /> 下一根 K 棒 (+1日)
        </button>
        <button
          type="button"
          disabled={isFinished}
          onClick={() => stepForward(5)}
          className="inline-flex items-center gap-1 rounded-xl border border-indigo-500/40 bg-indigo-500/15 px-3 py-2 font-semibold text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-40"
        >
          <FastForward className="h-3.5 w-3.5" /> 快轉 5 日
        </button>
        {!pos ? (
          <button
            type="button"
            disabled={isFinished}
            onClick={handleBuy}
            className="rounded-xl bg-red-500 px-4 py-2 font-bold text-white hover:bg-red-600 disabled:opacity-40"
          >
            📈 買進建倉 (40%資金·自動設-6%停損)
          </button>
        ) : (
          <button
            type="button"
            onClick={handleSell}
            className="rounded-xl bg-emerald-600 px-4 py-2 font-bold text-white hover:bg-emerald-500"
          >
            💰 現價平倉 ({curBar?.close.toFixed(2)})
          </button>
        )}
        {!revealed && (
          <button
            type="button"
            onClick={() => setRevealed(true)}
            className="ml-auto rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-300 hover:text-white"
          >
            揭曉股名
          </button>
        )}
      </div>

      {trades.length > 0 && (
        <div className="rounded-xl bg-bgDeep/70 p-2.5 text-[11px] space-y-1">
          <div className="font-semibold text-slate-300 flex items-center gap-1">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            本輪盲測成交明細（共 {trades.length} 筆）
          </div>
          {trades.map((tr, i) => (
            <div key={i} className="flex justify-between text-slate-300">
              <span>
                #{i + 1} 買 {tr.entryPx} → 賣 {tr.exitPx} ({tr.shares}股 · {tr.reason})
              </span>
              <span className={tr.netPnl >= 0 ? "font-bold text-twUp" : "font-bold text-twDown"}>
                {tr.netPnl >= 0 ? "+" : ""}NT${tr.netPnl.toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
