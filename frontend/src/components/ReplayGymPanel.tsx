import React, { useMemo, useState } from "react";
import {
  Award,
  BookOpen,
  CheckCircle2,
  FastForward,
  Lightbulb,
  Play,
  RotateCcw,
  ShieldCheck,
  Trophy,
  XCircle,
} from "lucide-react";
import { brokerFee, floorTwTick, sellTax } from "../paperStore";
import { isEtfCode } from "../stockLookup";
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
  stopPx: number;
  maxHighDuringHold: number;
  netPnl: number;
  reason: string;
}

interface TradeCritique {
  verdict: "GOOD" | "WARN" | "MISTAKE";
  tag: string;
  whatHappened: string;
  howToImprove: string;
  scoreDelta: number;
}

function critiqueReplayTrade(
  tr: ReplayTrade,
  fullBars: ChartBar[]
): TradeCritique {
  const entryBar = fullBars[tr.entryIdx];
  const exitBar = fullBars[tr.exitIdx];
  const ma20Entry = entryBar?.ma20 ?? null;
  const ma60Entry = entryBar?.ma60 ?? null;
  const ma10Exit = exitBar?.ma10 ?? null;
  const retPct = tr.entryPx > 0 ? (tr.exitPx - tr.entryPx) / tr.entryPx : 0;
  const maxGainPct =
    tr.entryPx > 0 ? (tr.maxHighDuringHold - tr.entryPx) / tr.entryPx : 0;

  // Look ahead 5 bars after exit to check if user sold too early during a strong trend
  const afterBars = fullBars.slice(tr.exitIdx + 1, tr.exitIdx + 6);
  const maxAfterExit =
    afterBars.length > 0 ? Math.max(...afterBars.map((b) => b.high)) : tr.exitPx;
  const missedUpsidePct =
    tr.exitPx > 0 ? (maxAfterExit - tr.exitPx) / tr.exitPx : 0;

  // 1. Counter-trend knife catching: bought below MA20 & below MA60
  if (
    ma20Entry !== null &&
    tr.entryPx < ma20Entry * 0.99 &&
    (ma60Entry === null || tr.entryPx < ma60Entry)
  ) {
    return {
      verdict: "MISTAKE",
      tag: "❌ 逆勢接刀（破月線買進）",
      whatHappened: `買進價 ${tr.entryPx} 位於月線 20MA (${ma20Entry.toFixed(2)}) 下方，屬空頭或整理弱勢區進場。`,
      howToImprove:
        "正確判斷：先確認「收盤站上 20MA 且 20MA 上彎」再考慮出手，不要因為跌深看起來便宜就逆勢接刀。",
      scoreDelta: -15,
    };
  }

  // 2. Chasing overextended price (> 12% above MA20)
  if (ma20Entry !== null && tr.entryPx > ma20Entry * 1.12) {
    return {
      verdict: "MISTAKE",
      tag: "❌ 乖離過大追高",
      whatHappened: `買進時股價高於月線 +${((tr.entryPx / ma20Entry - 1) * 100).toFixed(1)}%，短線追高風險報酬比不佳。`,
      howToImprove:
        "正確判斷：距 20MA 正乖離超過 10~12% 時容易遇獲利回吐，應改掛限價等拉回 5MA/10MA 支撐再接。",
      scoreDelta: -12,
    };
  }

  // 3. Gave back big gain (was up >= +8% but ended in a loss -> failed to move stop to breakeven!)
  if (maxGainPct >= 0.08 && tr.netPnl <= 0) {
    return {
      verdict: "MISTAKE",
      tag: "❌ 獲利未移保本（由盈轉虧）",
      whatHappened: `持有期間一度大漲 +${(maxGainPct * 100).toFixed(1)}%，但未上移停損保護利潤，最終反虧 NT$${Math.abs(tr.netPnl).toLocaleString()}。`,
      howToImprove:
        "正確判斷：當帳面獲利達 +6%~+8%（1R 以上）時，務必按「🛡️ 移至保本停損」，把停損上移至成本上方，絕不讓大賺變虧錢。",
      scoreDelta: -15,
    };
  }

  // 4. Sold too early while still holding above 10MA and rallied > +6% right after
  if (
    retPct > 0 &&
    retPct < 0.08 &&
    missedUpsidePct >= 0.06 &&
    (ma10Exit === null || tr.exitPx >= ma10Exit)
  ) {
    return {
      verdict: "WARN",
      tag: "⚠️ 提早賣飛波段",
      whatHappened: `小賺 +${(retPct * 100).toFixed(1)}% 就急著平倉（當時仍守 10MA），賣出後 5 日內又續漲 +${(missedUpsidePct * 100).toFixed(1)}%。`,
      howToImprove:
        "正確判斷：強勢股只要未跌破 10MA（或高點回檔 7%），可用移動停損續抱，把「小賺」養成「大波段」才能拉高賺賠比。",
      scoreDelta: -6,
    };
  }

  // 5. Disciplined stop-loss (cut loss quickly as planned)
  if (tr.reason === "觸及自動停損" && retPct > -0.09) {
    return {
      verdict: "GOOD",
      tag: "✅ 嚴守停損紀律",
      whatHappened: `走勢不如預期時依計畫於 ${tr.exitPx} 執行停損，將單筆虧損控制在 ${(retPct * 100).toFixed(1)}%。`,
      howToImprove:
        "維持好習慣！交易本來就有勝有負，只要順勢進場＋小虧即出，長期期望值就會是正的。",
      scoreDelta: +5,
    };
  }

  // 6. Strong trend winner
  if (tr.netPnl > 0 && retPct >= 0.06) {
    return {
      verdict: "GOOD",
      tag: "🏆 標準順勢波段好球",
      whatHappened: `順勢買進並抱出 +${(retPct * 100).toFixed(1)}% 波段獲利（實賺 +NT$${tr.netPnl.toLocaleString()}）。`,
      howToImprove:
        "非常標準！進場有均線支撐、出場有耐心抱住波段，可記錄這次 K 線型態作為你的招牌打法。",
      scoreDelta: +12,
    };
  }

  return {
    verdict: tr.netPnl >= 0 ? "GOOD" : "WARN",
    tag: tr.netPnl >= 0 ? "✅ 穩健獲利出場" : "🟡 小虧試單出場",
    whatHappened: `買 ${tr.entryPx} → 賣 ${tr.exitPx}（${retPct >= 0 ? "+" : ""}${(retPct * 100).toFixed(1)}%），${tr.reason}。`,
    howToImprove:
      "建議進場前同時觀察「是否站穩 20MA」與「成交量是否放大 1.3 倍以上」，勝率會更集中。",
    scoreDelta: tr.netPnl >= 0 ? +4 : -2,
  };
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
  const [allocPct, setAllocPct] = useState<25 | 50 | 100>(50);
  const [stopPct, setStopPct] = useState<4 | 6 | 8>(6);
  const [showHints, setShowHints] = useState(true);
  const [pos, setPos] = useState<{
    entryIdx: number;
    entryPx: number;
    shares: number;
    stopPx: number;
    maxHigh: number;
  } | null>(null);
  const [trades, setTrades] = useState<ReplayTrade[]>([]);
  const [revealed, setRevealed] = useState(false);

  const activeCode = selectedCode && charts[selectedCode] ? selectedCode : eligibleCodes[0] ?? "";
  const fullBars = charts[activeCode] ?? [];
  const visibleBars = fullBars.slice(0, Math.min(fullBars.length, cursor));
  const curBar = visibleBars[visibleBars.length - 1];
  const prevBar = visibleBars.length >= 2 ? visibleBars[visibleBars.length - 2] : null;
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
    let curPos = pos ? { ...pos } : null;
    let curCash = cash;
    const newTrades = [...trades];

    for (let s = 0; s < steps; s++) {
      if (nextC >= fullBars.length) break;
      const bar = fullBars[nextC];
      nextC += 1;
      if (curPos) {
        curPos.maxHigh = Math.max(curPos.maxHigh, bar.high);
        if (bar.low <= curPos.stopPx) {
          const exitPx = bar.open <= curPos.stopPx ? bar.open : curPos.stopPx;
          const buyAmt = curPos.entryPx * curPos.shares;
          const sellAmt = exitPx * curPos.shares;
          const net = Math.round(
            sellAmt - buyAmt - brokerFee(buyAmt) - brokerFee(sellAmt) - sellTax(sellAmt, false, activeCode)
          );
          curCash = Math.round(
            curCash + sellAmt - brokerFee(sellAmt) - sellTax(sellAmt, false, activeCode)
          );
          newTrades.push({
            entryIdx: curPos.entryIdx,
            exitIdx: nextC - 1,
            entryPx: curPos.entryPx,
            exitPx: Number(exitPx.toFixed(2)),
            shares: curPos.shares,
            stopPx: curPos.stopPx,
            maxHighDuringHold: curPos.maxHigh,
            netPnl: net,
            reason: "觸及自動停損",
          });
          curPos = null;
        }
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
    const stopPx = floorTwTick(entryPx * (1 - stopPct / 100), isEtfCode(activeCode));
    const shares = Math.max(1, Math.floor((cash * (allocPct / 100)) / entryPx));
    const cost = Math.round(entryPx * shares + brokerFee(entryPx * shares));
    if (cost > cash || shares <= 0) return;
    setCash((c) => Math.round(c - cost));
    setPos({
      entryIdx: cursor - 1,
      entryPx,
      shares,
      stopPx,
      maxHigh: curBar.high,
    });
  };

  const handleMoveStopBreakeven = () => {
    if (!pos || !curBar) return;
    const beStop = floorTwTick(pos.entryPx * 1.006, isEtfCode(activeCode));
    if (curBar.close > beStop && beStop > pos.stopPx) {
      setPos({ ...pos, stopPx: beStop });
    }
  };

  const handleSell = () => {
    if (!curBar || !pos) return;
    const exitPx = curBar.close;
    const buyAmt = pos.entryPx * pos.shares;
    const sellAmt = exitPx * pos.shares;
    const net = Math.round(
      sellAmt - buyAmt - brokerFee(buyAmt) - brokerFee(sellAmt) - sellTax(sellAmt, false, activeCode)
    );
    setCash((c) => Math.round(c + sellAmt - brokerFee(sellAmt) - sellTax(sellAmt, false, activeCode)));
    setTrades((t) => [
      ...t,
      {
        entryIdx: pos.entryIdx,
        exitIdx: cursor - 1,
        entryPx: pos.entryPx,
        exitPx,
        shares: pos.shares,
        stopPx: pos.stopPx,
        maxHighDuringHold: Math.max(pos.maxHigh, curBar.high),
        netPnl: net,
        reason: "手動獲利/停損出場",
      },
    ]);
    setPos(null);
  };

  const equity = cash + (pos && curBar ? pos.shares * curBar.close : 0);
  const retPct = ((equity - 100000) / 100000) * 100;
  const stockName = stockDirectory?.[activeCode]?.[0] ?? activeCode;

  // Buy & Hold benchmark from bar 20 to current bar
  const startBenchPx = fullBars[19]?.close ?? 1;
  const bhRetPct = curBar && startBenchPx > 0 ? ((curBar.close - startBenchPx) / startBenchPx) * 100 : 0;

  // Live technical coach hint (optional toggle)
  const liveHint = useMemo(() => {
    if (!curBar) return "";
    const above20 = curBar.ma20 !== null && curBar.close > curBar.ma20;
    const bullMa = above20 && (curBar.ma60 === null || curBar.ma20! >= curBar.ma60);
    const bias20 = curBar.ma20 ? (curBar.close / curBar.ma20 - 1) * 100 : 0;
    const dayChg = prevBar && prevBar.close > 0 ? ((curBar.close / prevBar.close - 1) * 100) : 0;
    if (pos) {
      const unrPct = ((curBar.close - pos.entryPx) / pos.entryPx) * 100;
      if (unrPct >= 6 && pos.stopPx < pos.entryPx) {
        return `💡 教練提示：目前帳面已賺 +${unrPct.toFixed(1)}%，建議立刻點「🛡️ 移至保本停損」鎖定不虧損！`;
      }
      if (curBar.ma10 && curBar.close < curBar.ma10 && unrPct > 3) {
        return `💡 教練提示：短線跌破 10MA (${curBar.ma10})，可考慮獲利了結或收緊停損。`;
      }
      return `💡 教練提示：持倉中 (${unrPct >= 0 ? "+" : ""}${unrPct.toFixed(1)}%)，嚴守停損線 ${pos.stopPx}，未破趨勢前保持耐心。`;
    }
    if (bullMa && bias20 <= 8 && dayChg >= 0) {
      return `💡 教練提示：均線多頭排列且距 20MA 乖離 +${bias20.toFixed(1)}% 健康，屬順勢偏多環境。`;
    }
    if (bias20 > 12) {
      return `💡 教練提示：距 20MA 乖離已達 +${bias20.toFixed(1)}% 偏熱，此時追買風險高，建議等拉回。`;
    }
    if (!above20) {
      return `💡 教練提示：目前股價在月線 20MA 下方偏弱，空手觀望比硬接刀更安全。`;
    }
    return "💡 教練提示：區間震盪整理中，等待紅 K 帶量突破或站穩均線再出手。";
  }, [curBar, prevBar, pos]);

  // Post-Session AI Coach Critique & Discipline Grade
  const coachReview = useMemo(() => {
    if (!revealed && !isFinished) return null;
    const critiques = trades.map((tr) => ({ tr, c: critiqueReplayTrade(tr, fullBars) }));
    let score = 70;
    critiques.forEach(({ c }) => {
      score += c.scoreDelta;
    });
    if (trades.length === 0) {
      score = bhRetPct < -3 ? 82 : 60;
    }
    if (retPct > bhRetPct) score += 8;
    score = Math.max(20, Math.min(100, Math.round(score)));
    const grade =
      score >= 90 ? "S" : score >= 80 ? "A" : score >= 68 ? "B" : score >= 55 ? "C" : "D";

    const mistakes = critiques.filter((x) => x.c.verdict === "MISTAKE");
    const warns = critiques.filter((x) => x.c.verdict === "WARN");
    const keyTakeaways: string[] = [];
    if (mistakes.some((m) => m.c.tag.includes("逆勢接刀"))) {
      keyTakeaways.push("1. 戒掉破月線接刀：只做「站上 20MA 且均線上彎」的順勢盤。");
    }
    if (mistakes.some((m) => m.c.tag.includes("乖離過大"))) {
      keyTakeaways.push("2. 遠離過熱追高：乖離 > 10% 時寧願錯過也不要追在高點。");
    }
    if (mistakes.some((m) => m.c.tag.includes("未移保本"))) {
      keyTakeaways.push("3. 獲利達 +6%~+8% 立刻上移停損至成本，杜絕大賺變倒虧。");
    }
    if (warns.some((w) => w.c.tag.includes("提早賣飛"))) {
      keyTakeaways.push("4. 學會抱波段：未跌破 10MA 前讓獲利奔跑，賺賠比才會大於 2。");
    }
    if (keyTakeaways.length === 0) {
      keyTakeaways.push(
        trades.length === 0
          ? "本輪全程空手避開風險；下次可在站穩 20MA 出現紅 K 突破時嘗試小部位進場練習。"
          : "本輪紀律表現優秀！繼續保持「順勢進場、小虧即停、獲利移動停損」的三步驟。"
      );
    }
    return { score, grade, critiques, keyTakeaways };
  }, [revealed, isFinished, trades, fullBars, retPct, bhRetPct]);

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
            歷史 K 線盲測訓練場（附 AI 教練結算檢討）
          </h3>
          <p className="text-[11px] text-slate-400">
            隱藏股名與日期，一根一根 K 線練習進出場與停損紀律，結束後逐筆抓出操作錯誤並教你如何判斷！
          </p>
        </div>
        <div className="flex items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setShowHints((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 font-semibold ${
              showHints
                ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                : "border-slate-700 bg-panelSoft text-slate-400"
            }`}
          >
            <Lightbulb className="h-3.5 w-3.5" />
            {showHints ? "教練提示 ON" : "純盲測 OFF"}
          </button>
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

      {/* Optional Live Coach Hint */}
      {showHints && liveHint && (
        <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-[11.5px] text-amber-200">
          {liveHint}
        </div>
      )}

      {/* Blind Chart */}
      {visibleBars.length > 0 && (
        <KLineChart
          bars={visibleBars}
          entryPrice={pos?.entryPx}
          stopPrice={pos?.stopPx}
          height={230}
        />
      )}

      {/* Buy Config + Action Controls */}
      {!pos && !isFinished && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-bgDeep/70 px-3 py-2 text-[11px] text-slate-300">
          <span>投入倉位：</span>
          {([25, 50, 100] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setAllocPct(p)}
              className={`rounded-lg px-2 py-0.5 font-semibold ${
                allocPct === p ? "bg-amber-500 text-slate-950" : "border border-slate-700 bg-panelSoft"
              }`}
            >
              {p}%
            </button>
          ))}
          <span className="ml-2">停損幅度：</span>
          {([4, 6, 8] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStopPct(s)}
              className={`rounded-lg px-2 py-0.5 font-semibold ${
                stopPct === s ? "bg-red-500 text-white" : "border border-slate-700 bg-panelSoft"
              }`}
            >
              -{s}%
            </button>
          ))}
        </div>
      )}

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
            📈 買進建倉 ({allocPct}%資金 · -{stopPct}%停損)
          </button>
        ) : (
          <>
            {curBar && curBar.close > pos.entryPx * 1.03 && pos.stopPx < pos.entryPx && (
              <button
                type="button"
                onClick={handleMoveStopBreakeven}
                className="rounded-xl border border-amber-400/50 bg-amber-500/20 px-3 py-2 font-bold text-amber-200 hover:bg-amber-500/30"
              >
                🛡️ 移至保本停損
              </button>
            )}
            <button
              type="button"
              onClick={handleSell}
              className="rounded-xl bg-emerald-600 px-4 py-2 font-bold text-white hover:bg-emerald-500"
            >
              💰 現價平倉 ({curBar?.close.toFixed(2)})
            </button>
          </>
        )}
        {!revealed && (
          <button
            type="button"
            onClick={() => setRevealed(true)}
            className="ml-auto rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 font-semibold text-amber-300 hover:bg-amber-500/20"
          >
            📋 結束並看教練檢討
          </button>
        )}
      </div>

      {/* Post-Session AI Coach Scorecard & Trade-by-Trade Critique */}
      {coachReview && (
        <div className="rounded-2xl border border-amber-500/40 bg-bgDeep/90 p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
            <div className="flex items-center gap-2">
              <Award className="h-5 w-5 text-amber-400" />
              <div>
                <div className="text-sm font-extrabold text-amber-300">
                  AI 教練結算檢討 · {activeCode} {stockName}
                </div>
                <div className="text-[11px] text-slate-400">
                  你的報酬{" "}
                  <strong className={retPct >= 0 ? "text-twUp" : "text-twDown"}>
                    {retPct >= 0 ? "+" : ""}
                    {retPct.toFixed(2)}%
                  </strong>{" "}
                  vs 同期買進持有{" "}
                  <strong className={bhRetPct >= 0 ? "text-twUp" : "text-twDown"}>
                    {bhRetPct >= 0 ? "+" : ""}
                    {bhRetPct.toFixed(2)}%
                  </strong>
                </div>
              </div>
            </div>
            <div className="rounded-xl border border-amber-400/50 bg-amber-500/15 px-3 py-1.5 text-center">
              <div className="text-[10px] text-amber-200">紀律評分</div>
              <div className="text-base font-extrabold text-amber-300">
                {coachReview.grade} 級 ({coachReview.score}分)
              </div>
            </div>
          </div>

          {/* Key Coaching Takeaways */}
          <div className="rounded-xl bg-panelSoft p-3 space-y-1">
            <div className="flex items-center gap-1 font-bold text-sky-300">
              <BookOpen className="h-3.5 w-3.5" /> 🎯 本輪最該記住的判斷心法
            </div>
            {coachReview.keyTakeaways.map((tip, i) => (
              <div key={i} className="text-[11.5px] text-slate-200">
                {tip}
              </div>
            ))}
          </div>

          {/* Trade-by-Trade Diagnosis */}
          {coachReview.critiques.length > 0 && (
            <div className="space-y-2">
              <div className="font-semibold text-slate-300 flex items-center gap-1">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                逐筆交易診斷（共 {coachReview.critiques.length} 筆）
              </div>
              {coachReview.critiques.map(({ tr, c }, i) => (
                <div
                  key={i}
                  className={`rounded-xl border p-2.5 space-y-1 ${
                    c.verdict === "MISTAKE"
                      ? "border-red-500/40 bg-red-500/10"
                      : c.verdict === "WARN"
                      ? "border-amber-500/40 bg-amber-500/10"
                      : "border-emerald-500/35 bg-emerald-500/10"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-bold text-slate-100 flex items-center gap-1">
                      {c.verdict === "MISTAKE" ? (
                        <XCircle className="h-3.5 w-3.5 text-red-400" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      )}
                      #{i + 1} {c.tag}
                    </span>
                    <span className={tr.netPnl >= 0 ? "font-bold text-twUp" : "font-bold text-twDown"}>
                      買 {tr.entryPx} → 賣 {tr.exitPx} ({tr.netPnl >= 0 ? "+" : ""}NT$
                      {tr.netPnl.toLocaleString()})
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-300">{c.whatHappened}</div>
                  <div className="text-[11px] font-semibold text-amber-200">{c.howToImprove}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
