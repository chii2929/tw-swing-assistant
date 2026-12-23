import React, { useMemo, useState } from "react";
import {
  CalendarClock,
  Coins,
  LineChart as LineChartIcon,
  Settings2,
  Tag,
} from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { computeTwrSeries, resolveSimCapitalFlows } from "../performance";
import { applyDividendCredit, DEFAULT_FEE_CONFIG } from "../simEngine";
import { AppSimPortfolio, BrokerFeeConfig, ForwardLive } from "../types";

interface Props {
  sim: AppSimPortfolio;
  forwardLive: ForwardLive;
  onChangeSim: (next: AppSimPortfolio) => void;
  notify: (msg: string) => void;
}

const STRATEGY_TAGS = ["帶量突破", "回測月線", "當沖動能", "大戶增持", "ETF存股", "題材消息"];
const MISTAKE_TAGS = ["嚴守紀律", "追高套牢", "凹單未停損", "提早賣飛", "部位過大", "衝動下單"];

export function SimAnalyticsPanel({ sim, forwardLive, onChangeSim, notify }: Props) {
  const [feeOpen, setFeeOpen] = useState(false);
  const feeCfg: BrokerFeeConfig = sim.feeConfig ?? DEFAULT_FEE_CONFIG;
  const [discountInput, setDiscountInput] = useState(String(feeCfg.discount));
  const [minBoardInput, setMinBoardInput] = useState(String(feeCfg.minFeeBoard));
  const [minOddInput, setMinOddInput] = useState(String(feeCfg.minFeeOdd));
  const [slippageEnabled, setSlippageEnabled] = useState(feeCfg.enableSlippage);

  const [divCode, setDivCode] = useState("");
  const [divCashPerShare, setDivCashPerShare] = useState("");
  const [divExDate, setDivExDate] = useState(new Date().toISOString().slice(0, 10));

  // Build Time-Weighted Return (TWR) comparison chart: Personal Sim vs AI Bot vs TAIEX
  // Excludes capital deposits from inflating or distorting historical returns!
  const twrSeries = useMemo(
    () =>
      computeTwrSeries(
        sim.equityHistory ?? [],
        resolveSimCapitalFlows(sim),
        sim.initialCapital
      ),
    [sim.equityHistory, sim.capitalFlows, sim.initialCapital, sim.inceptionDate, sim.logs]
  );

  const equityChartData = useMemo(() => {
    const aiHist = forwardLive.equity_curve ?? [];
    const aiMap = new Map(aiHist.map((p) => [p.trade_date, p.equity]));
    const aiBase = Math.max(1, forwardLive.allocated_budget);

    return twrSeries.map((pt) => {
      const aiEq = aiMap.get(pt.date);
      return {
        date: pt.date.slice(5),
        userRetPct: Number((pt.twrPct * 100).toFixed(2)),
        aiRetPct:
          aiEq !== undefined ? Number((((aiEq - aiBase) / aiBase) * 100).toFixed(2)) : undefined,
        benchRetPct:
          pt.benchmarkPct !== undefined ? Number((pt.benchmarkPct * 100).toFixed(2)) : undefined,
        equity: pt.equity,
        profitNtd: pt.profitNtd,
        ddPct: Number((-pt.drawdown * 100).toFixed(2)),
      };
    });
  }, [twrSeries, forwardLive]);

  const maxDrawdown = useMemo(() => {
    return twrSeries.reduce((m, p) => Math.max(m, p.drawdown), 0);
  }, [twrSeries]);

  // Review tag statistics
  const mistakeStats = useMemo(() => {
    const map = new Map<string, { count: number; pnl: number; wins: number }>();
    sim.closedTrades.forEach((tr) => {
      const key = tr.mistake_tag || "未標記";
      const cur = map.get(key) ?? { count: 0, pnl: 0, wins: 0 };
      cur.count += 1;
      cur.pnl += tr.net_pnl;
      if (tr.net_pnl > 0) cur.wins += 1;
      map.set(key, cur);
    });
    return Array.from(map.entries()).sort((a, b) => b[1].count - a[1].count);
  }, [sim.closedTrades]);

  const settlements = sim.settlementQueue ?? [];
  const dividends = sim.dividendCredits ?? [];
  const totalDivCash = dividends.reduce((s, d) => s + d.totalCash, 0);

  const handleSaveFee = () => {
    const disc = Math.max(0.1, Math.min(1, Number(discountInput) || 0.28));
    const minB = Math.max(1, Math.floor(Number(minBoardInput) || 1));
    const minO = Math.max(1, Math.floor(Number(minOddInput) || 1));
    onChangeSim({
      ...sim,
      feeConfig: {
        discount: disc,
        minFeeBoard: minB,
        minFeeOdd: minO,
        enableSlippage: slippageEnabled,
        slippageTicks: slippageEnabled ? 1 : 0,
      },
    });
    setFeeOpen(false);
    notify(`已更新券商費率：${(disc * 10).toFixed(1)} 折 · 整張低消 NT$${minB} · 零股低消 NT$${minO}`);
  };

  const handleCreditDividend = () => {
    const code = divCode.trim().toUpperCase();
    const cps = Number(divCashPerShare);
    if (!code || cps <= 0) {
      notify("請輸入持股代號與每股現金股利");
      return;
    }
    let shares = 0;
    let name = code;
    if (code === "006208") {
      shares = sim.shares006208;
      name = "富邦台50";
    } else if (code === "00631L") {
      shares = sim.shares00631L;
      name = "元大台灣50正2";
    } else {
      const hit = sim.stockPositions.find((p) => p.code.toUpperCase() === code);
      if (hit) {
        shares = hit.shares;
        name = hit.name;
      }
    }
    if (shares <= 0) {
      notify(`目前模擬倉未持有 ${code}，無法入帳除息`);
      return;
    }
    const { nextSim, credited } = applyDividendCredit(sim, {
      code,
      name,
      exDate: divExDate,
      shares,
      cashPerShare: cps,
    });
    if (!credited) {
      notify(`${code} 於 ${divExDate} 已入帳過除息`);
      return;
    }
    onChangeSim(nextSim);
    setDivCode("");
    setDivCashPerShare("");
    notify(`💰 除息入帳完成：${code} ${shares}股 × NT$${cps} = +NT$${Math.round(shares * cps).toLocaleString()}`);
  };

  const handleUpdateTradeTag = (idx: number, field: "strategy_tag" | "mistake_tag", val: string) => {
    const nextClosed = sim.closedTrades.map((t, i) => (i === idx ? { ...t, [field]: val } : t));
    onChangeSim({ ...sim, closedTrades: nextClosed });
  };

  return (
    <div className="space-y-4">
      {/* 1. Personal Equity Curve vs AI Bot */}
      <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
              <LineChartIcon className="h-4 w-4 text-amber-400" />
              個人模擬倉每日淨值曲線 vs AI 機器人（累積報酬率 %）
            </h3>
            <p className="text-[11px] text-slate-400">
              已記錄 {equityChartData.length} 個交易日快照 · 個人最大回撤 (MDD)：
              <strong className="text-twDown">-{(maxDrawdown * 100).toFixed(2)}%</strong> · 累積除息入帳：
              <strong className="text-amber-300">NT${totalDivCash.toLocaleString()}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={() => setFeeOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-panelSoft px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
          >
            <Settings2 className="h-3.5 w-3.5 text-amber-400" />
            券商費率設定 ({(feeCfg.discount * 10).toFixed(1)}折)
          </button>
        </div>

        {feeOpen && (
          <div className="rounded-xl border border-amber-500/30 bg-panelSoft p-3 space-y-2 text-xs">
            <div className="font-semibold text-amber-300">券商手續費折數與滑價設定</div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div>
                <label className="block text-[10px] text-slate-400 mb-0.5">手續費折數 (0.28=2.8折)</label>
                <input
                  type="number"
                  step="0.01"
                  value={discountInput}
                  onChange={(e) => setDiscountInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[10px] text-slate-400 mb-0.5">整張低消 (元)</label>
                <input
                  type="number"
                  value={minBoardInput}
                  onChange={(e) => setMinBoardInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-slate-100"
                />
              </div>
              <div>
                <label className="block text-[10px] text-slate-400 mb-0.5">零股低消 (元)</label>
                <input
                  type="number"
                  value={minOddInput}
                  onChange={(e) => setMinOddInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-slate-100"
                />
              </div>
              <div className="flex items-end">
                <label className="flex items-center gap-1.5 text-[11px] text-slate-200 pb-1">
                  <input
                    type="checkbox"
                    checked={slippageEnabled}
                    onChange={(e) => setSlippageEnabled(e.target.checked)}
                  />
                  啟用 1 檔滑價模擬
                </label>
              </div>
            </div>
            <button
              type="button"
              onClick={handleSaveFee}
              className="rounded-lg bg-amber-500 px-3 py-1 font-bold text-slate-950 hover:bg-amber-400"
            >
              儲存券商設定
            </button>
          </div>
        )}

        {equityChartData.length >= 2 ? (
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={equityChartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="date" tick={{ fill: "#94a3b8", fontSize: 10 }} />
                <YAxis tick={{ fill: "#94a3b8", fontSize: 10 }} unit="%" />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#0f172a",
                    borderColor: "#334155",
                    fontSize: "11px",
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="userRetPct"
                  name="我的模擬倉 TWR (%)"
                  stroke="#f59e0b"
                  strokeWidth={2.2}
                  dot={false}
                />
                <Line
                  type="monotone"
                  dataKey="aiRetPct"
                  name="AI 機器人 (%)"
                  stroke="#38bdf8"
                  strokeWidth={1.8}
                  dot={false}
                />
                <Line
                  type="monotone"
                  dataKey="benchRetPct"
                  name="加權指數基準 (%)"
                  stroke="#94a3b8"
                  strokeWidth={1.5}
                  strokeDasharray="4 4"
                  dot={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="rounded-xl bg-panelSoft p-4 text-center text-xs text-slate-400">
            系統每日開盤／刷新時會自動記錄你的模擬倉資產快照，累積滿 2 個交易日後將自動繪製與 AI 機器人的報酬對比曲線。
          </div>
        )}
      </div>

      {/* 2. T+2 Settlement Queue & Dividend Credit */}
      <div className="grid gap-3.5 sm:grid-cols-2">
        <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-2.5 text-xs">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
            <CalendarClock className="h-4 w-4 text-sky-400" />
            T+2 交割款明細（近期成交應收付）
          </h3>
          {settlements.length === 0 ? (
            <div className="text-slate-400">尚無近期 T+2 交割紀錄（預約單自動成交後將自動寫入）。</div>
          ) : (
            <div className="max-h-48 overflow-y-auto divide-y divide-slate-800">
              {settlements.slice(0, 12).map((s) => (
                <div key={s.id} className="flex items-center justify-between py-1.5">
                  <div>
                    <span className="font-bold text-slate-100">
                      {s.code} {s.name}
                    </span>{" "}
                    <span className="text-[10.5px] text-slate-400">· {s.detail}</span>
                    <div className="text-[10px] text-slate-500">
                      成交日 {s.tradeDate} → 交割日 <strong className="text-sky-300">{s.settleDate}</strong>
                    </div>
                  </div>
                  <span
                    className={`font-bold ${
                      s.direction === "RECEIVE" ? "text-twUp" : "text-twDown"
                    }`}
                  >
                    {s.direction === "RECEIVE" ? "+" : "-"}NT${s.amount.toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-2.5 text-xs">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
            <Coins className="h-4 w-4 text-amber-400" />
            模擬持股除息入帳
          </h3>
          <div className="grid grid-cols-3 gap-1.5">
            <input
              value={divCode}
              onChange={(e) => setDivCode(e.target.value)}
              placeholder="持股代號"
              className="rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-slate-100"
            />
            <input
              type="number"
              step="0.01"
              value={divCashPerShare}
              onChange={(e) => setDivCashPerShare(e.target.value)}
              placeholder="每股現金股利"
              className="rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-slate-100"
            />
            <input
              type="date"
              value={divExDate}
              onChange={(e) => setDivExDate(e.target.value)}
              className="rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-slate-100"
            />
          </div>
          <button
            type="button"
            onClick={handleCreditDividend}
            className="w-full rounded-lg bg-amber-500/20 border border-amber-500/40 py-1.5 font-semibold text-amber-300 hover:bg-amber-500/30"
          >
            💰 依目前持股數入帳現金股利
          </button>
          {dividends.length > 0 && (
            <div className="max-h-28 overflow-y-auto divide-y divide-slate-800 text-[11px]">
              {dividends.slice(0, 6).map((d) => (
                <div key={d.id} className="flex justify-between py-1">
                  <span>
                    {d.exDate} {d.code} ({d.shares}股 × {d.cashPerShare})
                  </span>
                  <span className="font-bold text-amber-300">+NT${d.totalCash.toLocaleString()}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 3. Trade Journal Strategy & Mistake Attribution */}
      {sim.closedTrades.length > 0 && (
        <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-3 text-xs">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
            <Tag className="h-4 w-4 text-emerald-400" />
            交易覆盤標籤與錯誤歸因統計
          </h3>
          <div className="flex flex-wrap gap-2">
            {mistakeStats.map(([label, st]) => (
              <div
                key={label}
                className="rounded-xl border border-slate-800 bg-panelSoft px-3 py-1.5 text-[11px]"
              >
                <span className="font-bold text-slate-100">{label}</span> · {st.count}筆 · 勝率{" "}
                {Math.round((st.wins / Math.max(1, st.count)) * 100)}% ·{" "}
                <span className={st.pnl >= 0 ? "text-twUp font-bold" : "text-twDown font-bold"}>
                  {st.pnl >= 0 ? "+" : ""}NT${Math.round(st.pnl).toLocaleString()}
                </span>
              </div>
            ))}
          </div>

          <div className="max-h-60 overflow-y-auto divide-y divide-slate-800">
            {sim.closedTrades.slice(0, 15).map((tr, idx) => (
              <div key={`${tr.code}-${tr.exit_date}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <span className="font-bold text-white">
                    {tr.code} {tr.name}
                  </span>{" "}
                  <span className="text-slate-400">
                    ({tr.exit_date} · {tr.shares}股{tr.is_odd_lot ? "零股" : ""})
                  </span>{" "}
                  <span className={tr.net_pnl >= 0 ? "font-bold text-twUp" : "font-bold text-twDown"}>
                    {tr.net_pnl >= 0 ? "+" : ""}NT${tr.net_pnl.toLocaleString()}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <select
                    value={tr.strategy_tag ?? ""}
                    onChange={(e) => handleUpdateTradeTag(idx, "strategy_tag", e.target.value)}
                    className="rounded-lg border border-slate-700 bg-bgDeep px-2 py-0.5 text-[11px] text-slate-200"
                  >
                    <option value="">進場策略…</option>
                    {STRATEGY_TAGS.map((tg) => (
                      <option key={tg} value={tg}>
                        {tg}
                      </option>
                    ))}
                  </select>
                  <select
                    value={tr.mistake_tag ?? ""}
                    onChange={(e) => handleUpdateTradeTag(idx, "mistake_tag", e.target.value)}
                    className="rounded-lg border border-slate-700 bg-bgDeep px-2 py-0.5 text-[11px] text-slate-200"
                  >
                    <option value="">覆盤歸因…</option>
                    {MISTAKE_TAGS.map((tg) => (
                      <option key={tg} value={tg}>
                        {tg}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
