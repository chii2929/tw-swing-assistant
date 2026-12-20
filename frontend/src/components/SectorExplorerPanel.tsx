import React, { useMemo, useState } from "react";
import { BarChart3, Eye, Filter, Layers, Loader2, PlusCircle, Search, TrendingDown, TrendingUp } from "lucide-react";
import { fetchLatestBarsForCode } from "../aiDoctor";
import {
  ChartBar,
  SectorExplorerPayload,
  SectorStockItem,
  TradeMode,
  TradeSide,
  WhaleABReport,
  WhaleRadarItem,
} from "../types";
import { KLineChart } from "./KLineChart";

interface Props {
  sectorExplorer?: SectorExplorerPayload;
  whaleRadar?: WhaleRadarItem[];
  whaleAbReport?: WhaleABReport;
  charts: Record<string, ChartBar[]>;
  finmindToken?: string;
  onAddToWatchlist?: (code: string, name: string) => void;
  onQuickSimOrder?: (order: {
    code: string;
    name: string;
    industry: string;
    tradeMode: TradeMode;
    side: TradeSide;
    entryPrice: number;
    stopPrice: number;
    takeProfitPrice?: number;
    note: string;
  }) => void;
}

function twColor(v: number): string {
  if (v > 0) return "text-twUp";
  if (v < 0) return "text-twDown";
  return "text-slate-300";
}

function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return `${v > 0 ? "+" : ""}${(v * 100).toFixed(digits)}%`;
}

export function SectorExplorerPanel({
  sectorExplorer,
  whaleRadar = [],
  whaleAbReport,
  charts,
  finmindToken,
  onAddToWatchlist,
  onQuickSimOrder,
}: Props) {
  const [subTab, setSubTab] = useState<"SECTORS" | "WHALES">("SECTORS");
  const sectors = sectorExplorer?.sectors ?? [];
  const allStocks = sectorExplorer?.stocks ?? [];

  const [selectedSectorId, setSelectedSectorId] = useState<string>("ALL");
  const [biasFilter, setBiasFilter] = useState<"ALL" | "BULLISH" | "BEARISH" | "NEUTRAL">("ALL");
  const [sortBy, setSortBy] = useState<"buy_score" | "day_ret" | "vol_ratio" | "whale" | "inst">("buy_score");
  const [searchQuery, setSearchQuery] = useState("");
  const [pageLimit, setPageLimit] = useState(30);
  const [openChartCode, setOpenChartCode] = useState<string | null>(null);
  const [onDemandCharts, setOnDemandCharts] = useState<Record<string, ChartBar[]>>({});
  const [loadingChartCode, setLoadingChartCode] = useState<string | null>(null);

  const handleToggleChart = async (code: string) => {
    if (openChartCode === code) {
      setOpenChartCode(null);
      return;
    }
    setOpenChartCode(code);
    const clean = code.replace(/^w-/, "");
    if ((charts[clean]?.length ?? 0) > 0 || (onDemandCharts[clean]?.length ?? 0) > 0) {
      return;
    }
    setLoadingChartCode(clean);
    try {
      const fetched = await fetchLatestBarsForCode(clean, finmindToken);
      if (fetched.length > 0) {
        setOnDemandCharts((prev) => ({ ...prev, [clean]: fetched }));
      }
    } catch {
      // ignore fetch error
    } finally {
      setLoadingChartCode((cur) => (cur === clean ? null : cur));
    }
  };

  const filteredStocks = useMemo(() => {
    let list: SectorStockItem[] = allStocks;
    if (selectedSectorId !== "ALL") {
      if (selectedSectorId.startsWith("ind_")) {
        const indName = selectedSectorId.slice(4);
        list = list.filter((s) => s.industry === indName);
      } else {
        list = list.filter((s) => s.themes.includes(selectedSectorId));
      }
    }
    if (biasFilter !== "ALL") {
      list = list.filter((s) => s.bias === biasFilter);
    }
    const q = searchQuery.trim().toUpperCase();
    if (q) {
      list = list.filter(
        (s) => s.code.toUpperCase().includes(q) || s.name.toUpperCase().includes(q)
      );
    }
    return [...list].sort((a, b) => {
      if (sortBy === "buy_score") {
        const diff = (b.buy_score ?? 50) - (a.buy_score ?? 50);
        return diff !== 0 ? diff : b.day_ret - a.day_ret;
      }
      if (sortBy === "vol_ratio") return b.vol_ratio - a.vol_ratio;
      if (sortBy === "whale") return (b.whale_delta_1w ?? -99) - (a.whale_delta_1w ?? -99);
      if (sortBy === "inst") return b.inst_net_5d - a.inst_net_5d;
      return b.day_ret - a.day_ret;
    });
  }, [allStocks, selectedSectorId, biasFilter, searchQuery, sortBy]);

  const visibleStocks = filteredStocks.slice(0, pageLimit);

  const themeSectors = sectors.filter((s) => s.kind === "THEME");
  const industrySectors = sectors.filter((s) => s.kind === "INDUSTRY");

  return (
    <div className="space-y-4">
      {/* Top Mode Switcher: Sector Taxonomy vs Whale Holding Tracker & A/B Backtest */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-panel p-3.5">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
            <Layers className="h-4 w-4 text-amber-400" />
            產業主題分類篩選 ＆ 大戶籌碼增持回測
          </h2>
          <p className="text-[11px] text-slate-400">
            依熱門概念（資安、生技醫療、AI、重電等）與證交所產業快速檢視漲幅、量能、K線與多空方向；並驗證大戶持股比例增加的回測效益。
          </p>
        </div>
        <div className="inline-flex rounded-xl border border-slate-700 bg-bgDeep p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setSubTab("SECTORS")}
            className={`rounded-lg px-3 py-1.5 font-semibold transition ${
              subTab === "SECTORS" ? "bg-amber-500 text-slate-950" : "text-slate-300 hover:text-white"
            }`}
          >
            🏷️ 產業／主題分類 ({allStocks.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab("WHALES")}
            className={`rounded-lg px-3 py-1.5 font-semibold transition ${
              subTab === "WHALES" ? "bg-amber-500 text-slate-950" : "text-slate-300 hover:text-white"
            }`}
          >
            🐋 大戶增持＆A/B回測 ({whaleRadar.length})
          </button>
        </div>
      </div>

      {subTab === "SECTORS" ? (
        <div className="space-y-3">
          {/* Theme Pills */}
          <div className="rounded-2xl border border-slate-800 bg-panel p-3.5 space-y-2.5">
            <div className="text-[11px] font-semibold text-amber-300">熱門概念主題</div>
            <div className="flex flex-wrap gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => setSelectedSectorId("ALL")}
                className={`rounded-xl px-3 py-1.5 font-semibold transition ${
                  selectedSectorId === "ALL"
                    ? "bg-red-500 text-white"
                    : "border border-slate-700 bg-panelSoft text-slate-300 hover:bg-slate-800"
                }`}
              >
                全部標的 ({allStocks.length})
              </button>
              {themeSectors.map((sec) => (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => setSelectedSectorId(sec.id)}
                  className={`rounded-xl px-2.5 py-1.5 font-semibold transition ${
                    selectedSectorId === sec.id
                      ? "bg-amber-500 text-slate-950"
                      : "border border-slate-700 bg-panelSoft text-slate-200 hover:border-amber-500/40"
                  }`}
                >
                  {sec.label} ({sec.count}){" "}
                  <span className={selectedSectorId === sec.id ? "text-slate-900" : twColor(sec.avg_ret)}>
                    {fmtPct(sec.avg_ret, 1)}
                  </span>
                </button>
              ))}
            </div>

            {industrySectors.length > 0 && (
              <>
                <div className="pt-1 text-[11px] font-semibold text-slate-400">證交所產業別</div>
                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  {industrySectors.map((sec) => (
                    <button
                      key={sec.id}
                      type="button"
                      onClick={() => setSelectedSectorId(sec.id)}
                      className={`rounded-lg px-2.5 py-1 font-medium transition ${
                        selectedSectorId === sec.id
                          ? "bg-sky-500 text-slate-950 font-bold"
                          : "border border-slate-800 bg-bgDeep text-slate-300 hover:border-sky-500/40"
                      }`}
                    >
                      {sec.label} ({sec.count})
                    </button>
                  ))}
                </div>
              </>
            )}

            {/* Direction & Sort Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <Filter className="h-3.5 w-3.5 text-slate-400" />
                {[
                  { k: "ALL" as const, l: "全部方向" },
                  { k: "BULLISH" as const, l: "🔴 看多" },
                  { k: "BEARISH" as const, l: "🟢 看空" },
                  { k: "NEUTRAL" as const, l: "🟡 震盪" },
                ].map((b) => (
                  <button
                    key={b.k}
                    type="button"
                    onClick={() => setBiasFilter(b.k)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold ${
                      biasFilter === b.k
                        ? "bg-slate-200 text-slate-950"
                        : "border border-slate-700 bg-panelSoft text-slate-300"
                    }`}
                  >
                    {b.l}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1.5 h-3 w-3 text-slate-500" />
                  <input
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setPageLimit(30);
                    }}
                    placeholder="搜尋代號/股名"
                    className="w-28 rounded-lg border border-slate-700 bg-bgDeep py-1 pl-6 pr-2 text-slate-100 placeholder:text-slate-500"
                  />
                </div>
                <span>排序：</span>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                  className="rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-slate-100"
                >
                  <option value="buy_score">⭐ 購買推薦順序（預設）</option>
                  <option value="day_ret">漲跌幅由高到低</option>
                  <option value="vol_ratio">量比倍數由高到低</option>
                  <option value="whale">大戶持股週增由高到低</option>
                  <option value="inst">法人5日買超由高到低</option>
                </select>
              </div>
            </div>
          </div>

          {/* Filtered Stock Cards (Sorted by Buy Recommendation Priority by default) */}
          {filteredStocks.length === 0 ? (
            <div className="rounded-2xl border border-slate-800 bg-panel p-6 text-center text-xs text-slate-400">
              此分類目前無符合條件的個股（請調整分類或重新執行每日資料更新）。
            </div>
          ) : (
            <div className="space-y-3">
              <div className="text-[11px] text-slate-400 flex items-center justify-between px-1">
                <span>
                  共篩選出 <strong className="text-slate-100">{filteredStocks.length}</strong> 檔（目前顯示前{" "}
                  {visibleStocks.length} 檔 · 依{" "}
                  <strong className="text-amber-300">
                    {sortBy === "buy_score"
                      ? "⭐ 購買推薦順序"
                      : sortBy === "day_ret"
                      ? "漲跌幅"
                      : sortBy === "vol_ratio"
                      ? "量比"
                      : sortBy === "whale"
                      ? "大戶週增"
                      : "法人5日買超"}
                  </strong>{" "}
                  排列）
                </span>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {visibleStocks.map((st, idx) => {
                  const bars = charts[st.code] ?? onDemandCharts[st.code] ?? [];
                  const isOpen = openChartCode === st.code;
                  const isLoadingChart = loadingChartCode === st.code;
                  const stopEst = Number(Math.max(0.01, st.close - 2 * st.atr14).toFixed(2));
                  const tpEst = Number((st.close * 1.2).toFixed(2));
                  const scoreVal = st.buy_score ?? 50;
                  return (
                    <div
                      key={st.code}
                      className="rounded-2xl border border-slate-800 bg-panel p-3.5 space-y-2 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {sortBy === "buy_score" && idx < 3 && (
                              <span className="rounded-md bg-amber-500 px-1.5 py-0.5 text-[10px] font-extrabold text-slate-950">
                                #{idx + 1}
                              </span>
                            )}
                            <span className="text-sm font-extrabold text-white">{st.code}</span>
                            <span className="font-bold text-slate-100">{st.name}</span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {st.industry}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                scoreVal >= 70
                                  ? "bg-red-500/20 text-red-300 border border-red-500/35"
                                  : scoreVal >= 55
                                  ? "bg-amber-500/20 text-amber-300 border border-amber-500/35"
                                  : "bg-slate-800 text-slate-400"
                              }`}
                            >
                              ⭐ 推薦 {scoreVal}分
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-bold ${
                                st.bias === "BULLISH"
                                  ? "bg-red-500/20 text-red-300 border border-red-500/30"
                                  : st.bias === "BEARISH"
                                  ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                                  : "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                              }`}
                            >
                              {st.bias === "BULLISH" ? (
                                <TrendingUp className="h-3 w-3" />
                              ) : st.bias === "BEARISH" ? (
                                <TrendingDown className="h-3 w-3" />
                              ) : null}
                              {st.best_action}
                            </span>
                          </div>
                        </div>
                        <div className="text-right">
                          <div className={`text-base font-extrabold ${twColor(st.day_ret)}`}>
                            {st.close.toFixed(2)}
                          </div>
                          <div className={`text-[11px] font-bold ${twColor(st.day_ret)}`}>
                            {fmtPct(st.day_ret)}
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-panelSoft p-2 text-[11px]">
                        <div>
                          <div className="text-[10px] text-slate-400">成交量 / 量比</div>
                          <div className="font-semibold text-slate-100">
                            {Math.round(st.volume / 1000).toLocaleString()}張
                            {st.has_full_history !== false ? ` · ${st.vol_ratio.toFixed(1)}x` : ""}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-400">5日法人淨買賣</div>
                          <div className={`font-semibold ${twColor(st.inst_net_5d)}`}>
                            {st.has_full_history !== false
                              ? `${st.inst_net_5d > 0 ? "+" : ""}${Math.round(st.inst_net_5d / 1000).toLocaleString()}張`
                              : "按需載入"}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-400">大戶(≥400張)週變</div>
                          <div className={`font-semibold ${twColor(st.whale_delta_1w ?? 0)}`}>
                            {st.whale_delta_1w !== null
                              ? `${st.whale_delta_1w > 0 ? "+" : ""}${st.whale_delta_1w.toFixed(2)}%`
                              : "—"}
                          </div>
                        </div>
                      </div>

                      <div className="text-[11px] text-slate-400">{st.reason}</div>

                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => void handleToggleChart(st.code)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-panelSoft px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                        >
                          {isLoadingChart && <Loader2 className="h-3 w-3 animate-spin text-amber-400" />}
                          {isOpen
                            ? "收合 K 線"
                            : bars.length > 0
                            ? `📊 展開 K 線 (${bars.length})`
                            : "📊 載入 K 線"}
                        </button>
                        {onAddToWatchlist && (
                          <button
                            type="button"
                            onClick={() => onAddToWatchlist(st.code, st.name)}
                            className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-300"
                          >
                            <Eye className="h-3 w-3" /> +自選
                          </button>
                        )}
                        {onQuickSimOrder && (
                          <button
                            type="button"
                            onClick={() =>
                              onQuickSimOrder({
                                code: st.code,
                                name: st.name,
                                industry: st.industry,
                                tradeMode: "SWING",
                                side: "LONG",
                                entryPrice: st.close,
                                stopPrice: stopEst,
                                takeProfitPrice: tpEst,
                                note: `分類探索(${st.industry})模擬下單`,
                              })
                            }
                            className="ml-auto inline-flex items-center gap-1 rounded-lg bg-red-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-600"
                          >
                            <PlusCircle className="h-3 w-3" /> 模擬買進
                          </button>
                        )}
                      </div>

                      {isOpen && (
                        isLoadingChart ? (
                          <div className="rounded-xl bg-bgDeep/70 p-4 text-center text-[11px] text-slate-400">
                            正在即時載入 {st.code} {st.name} 近期 60 日 K 線…
                          </div>
                        ) : bars.length > 0 ? (
                          <KLineChart
                            bars={bars}
                            entryPrice={st.close}
                            stopPrice={stopEst}
                            targetPrice={tpEst}
                            height={185}
                          />
                        ) : (
                          <div className="rounded-xl bg-bgDeep/70 p-3 text-center text-[11px] text-slate-400">
                            暫無歷史 K 線資料（請確認網路或 FinMind Token）。
                          </div>
                        )
                      )}
                    </div>
                  );
                })}
              </div>

              {visibleStocks.length < filteredStocks.length && (
                <button
                  type="button"
                  onClick={() => setPageLimit((n) => n + 30)}
                  className="w-full rounded-xl border border-amber-500/35 bg-panel py-2.5 text-center text-xs font-semibold text-amber-300 hover:bg-amber-500/10"
                >
                  載入更多個股（還有 {filteredStocks.length - visibleStocks.length} 檔）
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {/* Whale A/B Backtest Verification Report */}
          {whaleAbReport && (
            <div className="rounded-2xl border border-amber-500/35 bg-panel p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-bold text-amber-300">
                    <BarChart3 className="h-4 w-4" />
                    大戶持股增加條件 · 嚴格無未來函數 A/B 回測報告
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    {whaleAbReport.tier_label} · 資料來源：{whaleAbReport.data_source}（截至 {whaleAbReport.as_of}）
                  </p>
                </div>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-bold ${
                    whaleAbReport.verdict === "IMPROVED"
                      ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                      : whaleAbReport.verdict === "MIXED"
                      ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                      : "bg-slate-700 text-slate-200"
                  }`}
                >
                  {whaleAbReport.verdict === "IMPROVED"
                    ? "✅ 回測驗證有效提升"
                    : whaleAbReport.verdict === "MIXED"
                    ? "⚖️ 降回撤／減交易數（宜加權排序）"
                    : "ℹ️ 建議僅供籌碼追蹤觀察"}
                </span>
              </div>

              <div className="rounded-xl bg-panelSoft p-3 text-xs text-slate-200 leading-relaxed">
                {whaleAbReport.summary}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 text-[11px] text-slate-400">
                    <tr>
                      <th className="py-2 pr-2">策略組別</th>
                      <th className="py-2 px-2 text-right">總報酬</th>
                      <th className="py-2 px-2 text-right">CAGR</th>
                      <th className="py-2 px-2 text-right">Sharpe</th>
                      <th className="py-2 px-2 text-right">最大回撤</th>
                      <th className="py-2 px-2 text-right">勝率</th>
                      <th className="py-2 px-2 text-right">PF</th>
                      <th className="py-2 pl-2 text-right">交易數</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {[whaleAbReport.baseline, whaleAbReport.hard_filter, whaleAbReport.weighted_rank].map(
                      (row, idx) => (
                        <tr key={idx} className={idx === 0 ? "text-slate-300" : "text-slate-100 font-semibold"}>
                          <td className="py-2 pr-2">{row.label}</td>
                          <td className={`py-2 px-2 text-right ${twColor(row.total_return)}`}>
                            {fmtPct(row.total_return, 1)}
                          </td>
                          <td className="py-2 px-2 text-right">{fmtPct(row.cagr, 1)}</td>
                          <td className="py-2 px-2 text-right">{row.sharpe.toFixed(2)}</td>
                          <td className="py-2 px-2 text-right text-twDown">
                            -{(row.max_drawdown * 100).toFixed(1)}%
                          </td>
                          <td className="py-2 px-2 text-right">{(row.win_rate * 100).toFixed(1)}%</td>
                          <td className="py-2 px-2 text-right">{row.profit_factor.toFixed(2)}</td>
                          <td className="py-2 pl-2 text-right">{row.total_trades}</td>
                        </tr>
                      )
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Whale Holding Increasing Radar List */}
          <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-3">
            <h3 className="text-sm font-bold text-slate-100">
              🐋 大戶持股比例增加追蹤榜（≥400 張 ＆ ≥1,000 張雙軌）
            </h3>
            {whaleRadar.length === 0 ? (
              <div className="text-xs text-slate-400">暫無大戶增持資料，請等待最新週集保資料更新。</div>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {whaleRadar.map((w) => {
                  const bars = charts[w.code] ?? [];
                  const isOpen = openChartCode === `w-${w.code}`;
                  return (
                    <div
                      key={w.code}
                      className="rounded-xl border border-slate-800 bg-panelSoft p-3 space-y-2 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="font-extrabold text-white">{w.code}</span>
                            <span className="font-bold text-slate-100">{w.name}</span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {w.industry}
                            </span>
                            {w.consec_up_weeks >= 2 && (
                              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                                連增 {w.consec_up_weeks} 週
                              </span>
                            )}
                          </div>
                          <div className="mt-1 text-[11px] text-slate-300">
                            ≥400張：<strong>{w.whale_pct_400.toFixed(1)}%</strong>（週{" "}
                            <span className={twColor(w.whale_delta_1w)}>
                              {w.whale_delta_1w > 0 ? "+" : ""}
                              {w.whale_delta_1w.toFixed(2)}%
                            </span>{" "}
                            · 4週{" "}
                            <span className={twColor(w.whale_delta_4w)}>
                              {w.whale_delta_4w > 0 ? "+" : ""}
                              {w.whale_delta_4w.toFixed(2)}%
                            </span>
                            ）
                          </div>
                          {w.whale_pct_1000 !== undefined && (
                            <div className="text-[10.5px] text-slate-400">
                              ≥1,000張：{w.whale_pct_1000.toFixed(1)}%（週{" "}
                              <span className={twColor(w.whale_delta_1w_1000 ?? 0)}>
                                {(w.whale_delta_1w_1000 ?? 0) > 0 ? "+" : ""}
                                {(w.whale_delta_1w_1000 ?? 0).toFixed(2)}%
                              </span>
                              ）
                            </div>
                          )}
                        </div>
                        <div className="text-right">
                          <div className={`font-extrabold ${twColor(w.day_ret)}`}>{w.close.toFixed(2)}</div>
                          <div className={`text-[11px] font-bold ${twColor(w.day_ret)}`}>
                            {fmtPct(w.day_ret)}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setOpenChartCode(isOpen ? null : `w-${w.code}`)}
                          className="rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-[10.5px] text-slate-300"
                        >
                          {isOpen ? "收合K線" : "📊 K線"}
                        </button>
                        {onAddToWatchlist && (
                          <button
                            type="button"
                            onClick={() => onAddToWatchlist(w.code, w.name)}
                            className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[10.5px] text-sky-300"
                          >
                            +自選盯盤
                          </button>
                        )}
                      </div>

                      {isOpen && bars.length > 0 && <KLineChart bars={bars} height={175} />}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
