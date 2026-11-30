import React, { useMemo, useState } from "react";
import { NotebookPen, Trash2 } from "lucide-react";
import { LedgerEntry, LedgerKind, replayLedger } from "../ledger";

interface Props {
  kind: LedgerKind;
  title: string;
  hint: string;
  entries: LedgerEntry[]; // all entries (both kinds)
  today: string;
  latestPrices: Record<string, number>;
  onAdd: (entry: LedgerEntry) => void;
  onDelete: (id: string) => void;
  notify: (msg: string) => void;
}

const ETF_OPTIONS = [
  { code: "006208", name: "富邦台50" },
  { code: "00631L", name: "元大台灣50正2" },
];

function twColor(val: number): string {
  if (val > 0) return "text-twUp";
  if (val < 0) return "text-twDown";
  return "text-slate-300";
}

function fmtNtd(val: number): string {
  const sign = val > 0 ? "+" : "";
  return `${sign}NT$${Math.round(val).toLocaleString()}`;
}

export function LedgerPanel({
  kind,
  title,
  hint,
  entries,
  today,
  latestPrices,
  onAdd,
  onDelete,
  notify,
}: Props) {
  const mine = useMemo(() => entries.filter((e) => e.kind === kind), [entries, kind]);
  const replay = useMemo(() => replayLedger(mine), [mine]);

  const [date, setDate] = useState(today);
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [code, setCode] = useState(kind === "ETF" ? "006208" : "");
  const [name, setName] = useState("");
  const [industry, setIndustry] = useState("");
  const [shares, setShares] = useState("");
  const [price, setPrice] = useState("");
  const [note, setNote] = useState("");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const qty = Math.floor(Number(shares));
    const px = Number(price);
    const c = code.trim().toUpperCase();
    if (!c || !date || qty <= 0 || px <= 0) {
      notify("請完整填寫代號、日期、股數與成交價");
      return;
    }
    const etfName = ETF_OPTIONS.find((o) => o.code === c)?.name;
    const entry: LedgerEntry = {
      id: `${Date.now()}-${c}-${Math.random().toString(36).slice(2, 6)}`,
      kind,
      date,
      code: c,
      name: kind === "ETF" ? etfName ?? c : name.trim() || c,
      industry: kind === "ETF" ? "ETF" : industry.trim() || "未分類",
      side,
      shares: qty,
      price: px,
      note: note.trim(),
    };
    const test = replayLedger([...mine, entry]);
    if (test.errors.length > replay.errors.length) {
      notify(test.errors[test.errors.length - 1]);
      return;
    }
    onAdd(entry);
    setShares("");
    setPrice("");
    setNote("");
    notify(`已記錄 ${side === "BUY" ? "買進" : "賣出"} ${c} ${qty} 股 @ ${px}`);
  };

  const inputCls =
    "w-full rounded-xl border border-slate-700 bg-panelSoft px-3 py-2 text-xs text-slate-100";
  const sorted = [...mine].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  return (
    <div className="rounded-2xl border border-slate-800 bg-panel p-4 space-y-3">
      <div>
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          <NotebookPen className="h-4 w-4 text-amber-400" />
          {title}
        </h3>
        <p className="mt-0.5 text-[11px] text-slate-400">{hint}</p>
      </div>

      {/* Current holdings derived from ledger */}
      {replay.holdings.length > 0 && (
        <div className="space-y-1.5">
          {replay.holdings.map((h) => {
            const px = latestPrices[h.code];
            const unreal = px ? (px - h.avgPrice) * h.shares : null;
            return (
              <div
                key={h.code}
                className="flex flex-wrap items-center justify-between gap-1 rounded-xl bg-panelSoft px-3 py-2 text-xs"
              >
                <span>
                  <strong className="text-slate-100">{h.code}</strong> {h.name} ·{" "}
                  <strong>{h.shares.toLocaleString()} 股</strong> · 均價{" "}
                  {h.avgPrice.toFixed(2)}
                </span>
                <span className="text-slate-300">
                  {px ? `現價 ${px.toFixed(2)} ` : "無現價 "}
                  {unreal !== null && (
                    <strong className={twColor(unreal)}>{fmtNtd(unreal)}</strong>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Add form */}
      <form onSubmit={submit} className="space-y-2">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={inputCls}
          />
          <select
            value={side}
            onChange={(e) => setSide(e.target.value as "BUY" | "SELL")}
            className={inputCls}
          >
            <option value="BUY">買進</option>
            <option value="SELL">賣出</option>
          </select>
          {kind === "ETF" ? (
            <select
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className={`${inputCls} col-span-2`}
            >
              {ETF_OPTIONS.map((o) => (
                <option key={o.code} value={o.code}>
                  {o.code} {o.name}
                </option>
              ))}
            </select>
          ) : (
            <>
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="代號"
                className={inputCls}
              />
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="名稱"
                className={inputCls}
              />
            </>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {kind === "STOCK" && (
            <input
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              placeholder="產業"
              className={inputCls}
            />
          )}
          <input
            type="number"
            inputMode="numeric"
            value={shares}
            onChange={(e) => setShares(e.target.value)}
            placeholder="實際股數"
            className={inputCls}
          />
          <input
            type="number"
            inputMode="decimal"
            step="0.01"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="成交均價"
            className={inputCls}
          />
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="備註（選填）"
            className={inputCls}
          />
        </div>
        <button
          type="submit"
          className="w-full rounded-xl bg-red-500 py-2 text-xs font-semibold text-white hover:bg-red-600"
        >
          記錄這筆{side === "BUY" ? "買進" : "賣出"}
        </button>
      </form>

      {replay.errors.length > 0 && (
        <p className="rounded-xl bg-red-500/10 px-3 py-2 text-[11px] text-red-300">
          帳本異常：{replay.errors[0]}（請刪除有誤的紀錄）
        </p>
      )}

      {/* Entry list */}
      {sorted.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] text-slate-400">流水帳（新到舊，共 {sorted.length} 筆）</div>
          {sorted.map((e) => (
            <div
              key={e.id}
              className="flex items-center justify-between gap-2 rounded-xl bg-panelSoft px-3 py-2 text-xs"
            >
              <span>
                <span className="text-slate-400">{e.date}</span>{" "}
                <strong className={e.side === "BUY" ? "text-twUp" : "text-twDown"}>
                  {e.side === "BUY" ? "買" : "賣"}
                </strong>{" "}
                {e.code} {e.name} · {e.shares.toLocaleString()} 股 @ {e.price}
                {e.note ? <span className="block text-[11px] text-slate-500">{e.note}</span> : null}
              </span>
              <button
                onClick={() => onDelete(e.id)}
                aria-label="刪除"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-800 hover:text-red-400"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
