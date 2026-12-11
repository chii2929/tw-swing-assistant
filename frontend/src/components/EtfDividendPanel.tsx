import React, { useEffect, useMemo, useState } from "react";
import { Calendar, Coins, Crown, Eye, PlusCircle, RefreshCw } from "lucide-react";
import {
  EtfDividendInfo,
  fetchEtfDividendBatch,
  fetchSingleEtfDividend,
  POPULAR_DIVIDEND_ETFS,
} from "../etfDividends";

interface Props {
  finmindToken?: string;
  heldEtfCodes?: string[];
  onAddToWatchlist?: (code: string, name: string) => void;
  notify: (msg: string) => void;
}

type PriceBand = "ALL" | "UNDER_20" | "20_TO_40" | "OVER_40";
type SortBy = "TTM_YIELD" | "EST_ANNUAL" | "PRICE_ASC";

export function EtfDividendPanel({
  finmindToken,
  heldEtfCodes = [],
  onAddToWatchlist,
  notify,
}: Props) {
  const [items, setItems] = useState<EtfDividendInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [priceBand, setPriceBand] = useState<PriceBand>("ALL");
  const [freqFilter, setFreqFilter] = useState<"ALL" | "月配" | "季配" | "半年配">("ALL");
  const [sortBy, setSortBy] = useState<SortBy>("TTM_YIELD");
  const [budgetInput, setBudgetInput] = useState("10000");
  const [customCode, setCustomCode] = useState("");
  const [addingCustom, setAddingCustom] = useState(false);

  const loadAll = async (silent = false) => {
    if (loading) return;
    setLoading(true);
    try {
      const baseCodes = [
        ...POPULAR_DIVIDEND_ETFS.map((p) => p.code),
        ...heldEtfCodes,
      ];
      const fetched = await fetchEtfDividendBatch(baseCodes, finmindToken);
      setItems(fetched);
      if (!silent) {
        notify(`已更新 ${fetched.length} 檔配息 ETF 最新除息日與年化配息率！`);
      }
    } catch {
      if (!silent) notify("抓取配息資料失敗，請稍後再試或檢查 FinMind Token");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (items.length === 0) {
      void loadAll(true);
    }
  }, []);

  const handleAddCustomEtf = async (e: React.FormEvent) => {
    e.preventDefault();
    const c = customCode.trim().toUpperCase();
    if (!c) return;
    if (items.some((x) => x.code === c)) {
      notify(`${c} 已在下方配息排行榜中`);
      setCustomCode("");
      return;
    }
    setAddingCustom(true);
    try {
      const res = await fetchSingleEtfDividend(c, finmindToken);
      if (!res) {
        notify(`查無 ${c} 的股價或配息資料，請確認 ETF 代號`);
        return;
      }
      setItems((prev) => [res, ...prev]);
      setCustomCode("");
      notify(`已加入 ${res.code} ${res.name} 進行同價位配息率比較！`);
    } finally {
      setAddingCustom(false);
    }
  };

  const budgetNtd = Math.max(1000, Number(budgetInput) || 10000);

  const filtered = useMemo(() => {
    return items
      .filter((it) => {
        if (priceBand === "UNDER_20" && it.price > 20) return false;
        if (priceBand === "20_TO_40" && (it.price <= 20 || it.price > 40)) return false;
        if (priceBand === "OVER_40" && it.price <= 40) return false;
        if (freqFilter !== "ALL" && it.freq !== freqFilter) return false;
        return true;
      })
      .sort((a, b) => {
        if (sortBy === "EST_ANNUAL") return b.estAnnualYield - a.estAnnualYield;
        if (sortBy === "PRICE_ASC") return a.price - b.price;
        return b.ttmYield - a.ttmYield;
      });
  }, [items, priceBand, freqFilter, sortBy]);

  const champion = filtered.length > 0 ? filtered[0] : null;

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-amber-500/35 bg-panel p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
              <Coins className="h-4 w-4 text-amber-400" />
              💰 配息 ETF 除息時間、金額 ＆ 同價位配息率排行榜
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-400">
              即時抓取 FinMind 真實除息紀錄與最新收盤價，幫你比較「同價位／同預算誰配息率最高、何時除息、一年實領多少股息」。
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => loadAll(false)}
            className="inline-flex items-center gap-1 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            {loading ? "抓取配息中…" : "重新抓取配息"}
          </button>
        </div>

        {/* Same-Price Band Filter + Frequency Filter + Same-Budget Calculator */}
        <div className="space-y-2 rounded-xl bg-panelSoft p-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-400 mr-1">同價位區間：</span>
            {(
              [
                { key: "ALL", label: "全部價位" },
                { key: "UNDER_20", label: "銅板價 ≤20元" },
                { key: "20_TO_40", label: "中價位 20~40元" },
                { key: "OVER_40", label: "高價位 >40元" },
              ] as const
            ).map((b) => (
              <button
                key={b.key}
                type="button"
                onClick={() => setPriceBand(b.key)}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                  priceBand === b.key
                    ? "bg-amber-500 text-slate-950"
                    : "border border-slate-700 bg-bgDeep text-slate-300 hover:border-slate-500"
                }`}
              >
                {b.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-800">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-400">配息頻率：</span>
              {(["ALL", "月配", "季配", "半年配"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFreqFilter(f)}
                  className={`rounded-lg px-2 py-0.5 text-[11px] font-semibold ${
                    freqFilter === f
                      ? "bg-red-500 text-white"
                      : "border border-slate-700 bg-bgDeep text-slate-300"
                  }`}
                >
                  {f === "ALL" ? "全部" : f}
                </button>
              ))}
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortBy)}
                className="ml-1 rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-[11px] text-slate-200"
              >
                <option value="TTM_YIELD">排序：近12月真實配息率 ↓</option>
                <option value="EST_ANNUAL">排序：最新單次推估年化 ↓</option>
                <option value="PRICE_ASC">排序：股價由低到高 ↑</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-slate-400">同金額試算 NT$</span>
              <input
                type="number"
                min={1000}
                step={1000}
                value={budgetInput}
                onChange={(e) => setBudgetInput(e.target.value)}
                className="w-24 rounded-lg border border-slate-700 bg-bgDeep px-2 py-1 text-slate-100 font-semibold"
              />
            </div>
          </div>

          {/* Add Custom ETF to Compare */}
          <form onSubmit={handleAddCustomEtf} className="flex items-center gap-1.5 pt-1 border-t border-slate-800">
            <input
              value={customCode}
              onChange={(e) => setCustomCode(e.target.value)}
              placeholder="新增任意配息 ETF 一起比（如 00900 / 00936 / 00679B）"
              className="flex-1 rounded-xl border border-slate-700 bg-bgDeep px-3 py-1.5 text-slate-100"
            />
            <button
              type="submit"
              disabled={addingCustom}
              className="inline-flex items-center gap-1 rounded-xl bg-red-500 px-3 py-1.5 font-semibold text-white hover:bg-red-600 disabled:opacity-50"
            >
              <PlusCircle className="h-3.5 w-3.5" />
              {addingCustom ? "查詢中…" : "加入比較"}
            </button>
          </form>
        </div>

        {/* Highlight Champion in Current Filter */}
        {champion && (
          <div className="rounded-xl border border-amber-400/50 bg-amber-500/10 p-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Crown className="h-5 w-5 text-amber-400 shrink-0" />
              <div>
                <div className="font-bold text-amber-200">
                  👑 當前條件配息率冠軍：{champion.code} {champion.name}（現價 {champion.price} 元 · {champion.freq}）
                </div>
                <div className="text-[11px] text-slate-300">
                  近 12 月累計配息 <strong>{champion.ttmCash.toFixed(2)} 元</strong>（年化{" "}
                  <strong className="text-twUp">{(champion.ttmYield * 100).toFixed(2)}%</strong>）·
                  投入 NT${budgetNtd.toLocaleString()}（約 {Math.floor(budgetNtd / champion.price)} 股）一年約領{" "}
                  <strong className="text-amber-300">
                    NT${Math.round(Math.floor(budgetNtd / champion.price) * champion.ttmCash).toLocaleString()}
                  </strong>
                </div>
              </div>
            </div>
            <span className="rounded-full bg-amber-500/20 px-2.5 py-1 text-[11px] font-bold text-amber-200">
              預估下次除息：{champion.nextEstExMonth}
            </span>
          </div>
        )}

        {/* Leaderboard Cards */}
        {loading && items.length === 0 ? (
          <div className="py-8 text-center text-slate-400">
            正在從 FinMind 即時抓取熱門配息 ETF 的除息日期與金額…
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-6 text-center text-slate-400">
            此價位／頻率條件下尚無符合的 ETF，請切換篩選條件或輸入代號加入比較。
          </div>
        ) : (
          <div className="space-y-2">
            {filtered.map((it, idx) => {
              const estShares = it.price > 0 ? Math.floor(budgetNtd / it.price) : 0;
              const estAnnualIncome = Math.round(estShares * it.ttmCash);
              const isHeld = heldEtfCodes.includes(it.code);
              return (
                <div
                  key={it.code}
                  className={`rounded-xl border p-3 space-y-2 ${
                    idx === 0
                      ? "border-amber-500/45 bg-panelSoft"
                      : "border-slate-800 bg-panelSoft"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-extrabold ${
                          idx === 0
                            ? "bg-amber-400 text-slate-950"
                            : idx === 1
                            ? "bg-slate-300 text-slate-950"
                            : idx === 2
                            ? "bg-amber-700 text-white"
                            : "bg-slate-800 text-slate-300"
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <strong className="text-sm text-slate-100">
                        {it.code} {it.name}
                      </strong>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                        {it.freq} · {it.payMonths}
                      </span>
                      {isHeld && (
                        <span className="rounded bg-emerald-500/20 border border-emerald-500/40 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                          已持有
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-slate-300">
                        現價 <strong className="text-slate-100">{it.price.toFixed(2)}</strong>
                      </span>
                      <span className="rounded-full bg-red-500/20 border border-red-500/40 px-2.5 py-0.5 font-bold text-twUp">
                        年化 {(it.ttmYield * 100).toFixed(2)}%
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-[11px]">
                    <div className="rounded-lg bg-bgDeep/70 p-2">
                      <div className="text-slate-400 flex items-center gap-1">
                        <Calendar className="h-3 w-3 text-sky-400" /> 最近除息日 (單次)
                      </div>
                      <div className="mt-0.5 font-semibold text-slate-100">
                        {it.latestExDate} ·{" "}
                        <span className="text-amber-300">${it.latestCash.toFixed(2)}</span>
                      </div>
                    </div>
                    <div className="rounded-lg bg-bgDeep/70 p-2">
                      <div className="text-slate-400">近12月累計配息 ({it.ttmCount}次)</div>
                      <div className="mt-0.5 font-semibold text-slate-100">
                        ${it.ttmCash.toFixed(2)} / 股
                      </div>
                    </div>
                    <div className="rounded-lg bg-bgDeep/70 p-2">
                      <div className="text-slate-400">最新單次推估年化</div>
                      <div className="mt-0.5 font-semibold text-twUp">
                        {(it.estAnnualYield * 100).toFixed(2)}%{" "}
                        <span className="text-[10px] text-slate-400">({it.nextEstExMonth})</span>
                      </div>
                    </div>
                    <div className="rounded-lg bg-bgDeep/70 p-2">
                      <div className="text-slate-400">
                        投入 ${budgetNtd.toLocaleString()} ({estShares}股)
                      </div>
                      <div className="mt-0.5 font-bold text-amber-300">
                        年領約 NT${estAnnualIncome.toLocaleString()}
                      </div>
                    </div>
                  </div>

                  {onAddToWatchlist && (
                    <div className="flex items-center justify-between pt-0.5 text-[10.5px] text-slate-400">
                      <span>
                        近期配息紀錄：
                        {it.recentEvents.length > 0
                          ? it.recentEvents
                              .map((ev) => `${ev.exDate.slice(2)}(${ev.cash})`)
                              .join(" · ")
                          : "查無近一年除息"}
                      </span>
                      <button
                        type="button"
                        onClick={() => onAddToWatchlist(it.code, it.name)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-amber-300 hover:bg-amber-500/20"
                      >
                        <Eye className="h-3 w-3" /> +自選追蹤
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
