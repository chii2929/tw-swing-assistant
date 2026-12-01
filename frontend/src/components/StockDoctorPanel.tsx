import React, { useState } from "react";
import {
  CheckCircle2,
  KeyRound,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  diagnoseStockOnDemand,
  WatchStockItem,
} from "../aiDoctor";
import { HoldingSummary } from "../ledger";
import { lookupStockSync } from "../stockLookup";
import { KLineChart } from "./KLineChart";

interface Props {
  watchlist: WatchStockItem[];
  ledgerHoldings: HoldingSummary[];
  swingBudget: number;
  finmindToken: string;
  geminiApiKey: string;
  stockDirectory?: Record<string, string[]>;
  onChangeWatchlist: (next: WatchStockItem[]) => void;
  onSaveKeys: (finmind: string, gemini: string) => void;
  notify: (msg: string) => void;
}

export function StockDoctorPanel({
  watchlist,
  ledgerHoldings,
  swingBudget,
  finmindToken,
  geminiApiKey,
  stockDirectory,
  onChangeWatchlist,
  onSaveKeys,
  notify,
}: Props) {
  const [code, setCode] = useState("");
  const [mode, setMode] = useState<"HOLDING" | "WATCHING">("WATCHING");
  const [shares, setShares] = useState("");
  const [avgPrice, setAvgPrice] = useState("");
  const [runningId, setRunningId] = useState<string | null>(null);
  const [showKeyBox, setShowKeyBox] = useState(false);
  const [fmKeyInput, setFmKeyInput] = useState(finmindToken);
  const [gmKeyInput, setGmKeyInput] = useState(geminiApiKey);
  const [openChartId, setOpenChartId] = useState<string | null>(null);

  const runDiagnosis = async (target: WatchStockItem, listSnapshot: WatchStockItem[]) => {
    setRunningId(target.id);
    try {
      const report = await diagnoseStockOnDemand(
        target,
        swingBudget,
        finmindToken,
        geminiApiKey
      );
      const updated = listSnapshot.map((w) =>
        w.id === target.id
          ? { ...w, name: report.name, lastReport: report }
          : w
      );
      onChangeWatchlist(updated);
      notify(`${report.code} ${report.name} 評估完成！`);
    } catch (e) {
      notify(e instanceof Error ? e.message : "評估失敗，請稍後再試");
    } finally {
      setRunningId(null);
    }
  };

  const handleAddAndDiagnose = async (e: React.FormEvent) => {
    e.preventDefault();
    const c = code.trim();
    if (!c) {
      notify("請輸入台股代號（例如 2330 或 2603）");
      return;
    }
    const qty = mode === "HOLDING" ? Math.max(1, Number(shares) || 0) : 0;
    const avg = mode === "HOLDING" ? Math.max(0, Number(avgPrice) || 0) : 0;
    if (mode === "HOLDING" && avg <= 0) {
      notify("已持有模式請填寫買進均價，以便計算保本與停損建議");
      return;
    }
    const item: WatchStockItem = {
      id: `${Date.now()}-${c}`,
      code: c,
      name: c,
      mode,
      shares: qty,
      avgPrice: avg,
    };
    const next = [item, ...watchlist.filter((w) => !(w.code === c && w.mode === mode))];
    onChangeWatchlist(next);
    setCode("");
    setShares("");
    setAvgPrice("");
    await runDiagnosis(item, next);
  };

  const handleImportFromLedger = async () => {
    if (!ledgerHoldings.length) {
      notify("目前個股實際帳本尚無未平倉持股");
      return;
    }
    const merged = [...watchlist];
    for (const h of ledgerHoldings) {
      const idx = merged.findIndex((w) => w.code === h.code && w.mode === "HOLDING");
      const item: WatchStockItem = {
        id: idx >= 0 ? merged[idx].id : `${Date.now()}-${h.code}`,
        code: h.code,
        name: h.name,
        mode: "HOLDING",
        shares: h.shares,
        avgPrice: Number(h.avgPrice.toFixed(2)),
        lastReport: idx >= 0 ? merged[idx].lastReport : undefined,
      };
      if (idx >= 0) merged[idx] = item;
      else merged.unshift(item);
    }
    onChangeWatchlist(merged);
    notify(`已同步 ${ledgerHoldings.length} 檔帳本持股，點擊「AI 評估」即可逐一健檢！`);
  };

  const toneMap = {
    buy: "border-red-500/40 bg-red-500/15 text-red-300",
    hold: "border-red-500/40 bg-red-500/15 text-red-300",
    warn: "border-amber-500/40 bg-amber-500/15 text-amber-300",
    sell: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  };

  return (
    <div className="rounded-2xl border border-amber-500/30 bg-panel p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
            <Sparkles className="h-4 w-4 text-amber-400" />
            自選＆目前持有個股 AI 風險評估診斷室
          </h2>
          <p className="mt-0.5 text-[11px] text-slate-400">
            輸入任何台股代號（持有中或想買進），即時抓取真實價量、法人籌碼與營收，評估該買進、續抱或停損。
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {ledgerHoldings.length > 0 && (
            <button
              type="button"
              onClick={handleImportFromLedger}
              className="rounded-xl border border-slate-700 px-2.5 py-1 text-[11px] text-amber-300 hover:bg-slate-800"
            >
              同步帳本持股 ({ledgerHoldings.length})
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowKeyBox((v) => !v)}
            className="flex items-center gap-1 rounded-xl border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
          >
            <KeyRound className="h-3.5 w-3.5 text-amber-400" />
            {geminiApiKey ? "AI金鑰已設" : "設定AI金鑰"}
          </button>
        </div>
      </div>

      {showKeyBox && (
        <div className="rounded-xl border border-slate-700 bg-panelSoft p-3 space-y-2 text-xs">
          <p className="text-[11px] text-slate-300">
            金鑰僅加密儲存於你這支 iPhone 本機瀏覽器（IndexedDB），不會上傳至任何公開網頁。未填亦可免費執行量化引擎即時診斷；填入 Gemini Key 可啟用 AI 深度語意評估。
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              type="password"
              value={gmKeyInput}
              onChange={(e) => setGmKeyInput(e.target.value)}
              placeholder="貼上 GEMINI_API_KEY（選填）"
              className="rounded-xl border border-slate-700 bg-bgDeep px-3 py-2 text-slate-100"
            />
            <input
              type="password"
              value={fmKeyInput}
              onChange={(e) => setFmKeyInput(e.target.value)}
              placeholder="貼上 FINMIND_TOKEN（選填，提高額度）"
              className="rounded-xl border border-slate-700 bg-bgDeep px-3 py-2 text-slate-100"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                onSaveKeys(fmKeyInput.trim(), gmKeyInput.trim());
                setShowKeyBox(false);
                notify("已保存本機金鑰設定！");
              }}
              className="rounded-xl bg-amber-500 px-3.5 py-1.5 font-semibold text-slate-950"
            >
              儲存於本機
            </button>
          </div>
        </div>
      )}

      {/* Add & Evaluate Form (auto-resolves name & industry from code!) */}
      <form onSubmit={handleAddAndDiagnose} className="space-y-2 text-xs">
        {(() => {
          const hintMeta = lookupStockSync(code, stockDirectory);
          return (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as "HOLDING" | "WATCHING")}
                className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
              >
                <option value="WATCHING">👀 我想觀察買進</option>
                <option value="HOLDING">📌 我目前持有中</option>
              </select>
              <div className="flex items-center gap-1.5">
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="輸入代號 (如 2330)"
                  className="w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
                />
                {hintMeta && (
                  <span className="shrink-0 rounded-lg bg-amber-500/15 px-2 py-1 text-[10px] font-medium text-amber-300">
                    {hintMeta.name}
                  </span>
                )}
              </div>
              {mode === "HOLDING" ? (
                <>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={shares}
                    onChange={(e) => setShares(e.target.value)}
                    placeholder="持有股數"
                    className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
                  />
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    value={avgPrice}
                    onChange={(e) => setAvgPrice(e.target.value)}
                    placeholder="買進均價"
                    className="rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-slate-100"
                  />
                </>
              ) : (
                <button
                  type="submit"
                  disabled={runningId !== null}
                  className="col-span-2 rounded-xl bg-red-500 py-2 font-semibold text-white hover:bg-red-600 disabled:opacity-50"
                >
                  {runningId ? "正在抓取資料與評估…" : "🤖 加入並立即評估該不該買"}
                </button>
              )}
            </div>
          );
        })()}
        {mode === "HOLDING" && (
          <button
            type="submit"
            disabled={runningId !== null}
            className="w-full rounded-xl bg-red-500 py-2 font-semibold text-white hover:bg-red-600 disabled:opacity-50"
          >
            {runningId ? "正在抓取資料與評估…" : "🤖 加入持股並立即診斷續抱/停損"}
          </button>
        )}
      </form>

      {/* Evaluated Watchlist / Holdings Cards */}
      {watchlist.length > 0 && (
        <div className="space-y-2.5 pt-1">
          {watchlist.map((w) => {
            const rep = w.lastReport;
            const isBusy = runningId === w.id;
            const showChart = openChartId === w.id;
            return (
              <div
                key={w.id}
                className="rounded-xl border border-slate-800 bg-panelSoft p-3.5 space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 mr-1.5">
                      {w.mode === "HOLDING"
                        ? `持有 ${w.shares}股 @ ${w.avgPrice}`
                        : "自選觀察"}
                    </span>
                    <strong className="text-sm text-slate-100">
                      {w.code} {rep?.name || w.name}
                    </strong>
                    {rep && (
                      <span className="ml-1.5 text-[11px] text-slate-400">
                        現價 {rep.close} ({rep.evaluatedAt})
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {rep && (
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                          toneMap[rep.verdictTone]
                        }`}
                      >
                        {rep.verdictBadge}
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => runDiagnosis(w, watchlist)}
                      title="重新評估最新市況"
                      className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onChangeWatchlist(watchlist.filter((x) => x.id !== w.id))
                      }
                      className="rounded-lg p-1.5 text-slate-500 hover:text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {rep && (
                  <>
                    <div className="rounded-lg bg-bgDeep/70 p-2.5 space-y-1">
                      <div className="text-[10px] text-amber-300">{rep.aiSource}</div>
                      <p className="text-slate-200">{rep.summary}</p>
                      <p className="font-medium text-amber-200">
                        👉 操作建議：{rep.actionPlan}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                      {rep.checks.map((ck, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg bg-bgDeep/50 px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="flex items-center gap-1 font-medium text-slate-200">
                            {ck.pass ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-red-400 shrink-0" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                            )}
                            {ck.label}
                          </div>
                          <div className="mt-0.5 text-[10px] text-slate-400 truncate">
                            {ck.detail}
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="flex items-center justify-between pt-0.5 text-[11px] text-slate-400">
                      <span>
                        參考不追高上限 <strong className="text-twUp">{rep.limitBuyPrice}</strong> ·
                        防守停損線 <strong className="text-twDown">{rep.stopPrice}</strong>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setOpenChartId(showChart ? null : w.id)
                        }
                        className="text-amber-400 hover:underline"
                      >
                        {showChart ? "收合 K 線" : "查看 K 線"}
                      </button>
                    </div>

                    {showChart && rep.bars.length > 0 && (
                      <KLineChart bars={rep.bars} stopPrice={rep.stopPrice} height={200} />
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
