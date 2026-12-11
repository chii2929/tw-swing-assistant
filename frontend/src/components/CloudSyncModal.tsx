import React, { useState } from "react";
import {
  Cloud,
  CloudDownload,
  CloudUpload,
  LogOut,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { GoogleUserSession } from "../googleSync";

interface Props {
  open: boolean;
  onClose: () => void;
  session: GoogleUserSession | null;
  tokenValid: boolean;
  clientId: string;
  autoSync: boolean;
  syncing: boolean;
  lastSyncedAt: string;
  cloudModifiedAt: string;
  localUpdatedAt?: string;
  syncCounts: {
    ledger: number;
    watchlist: number;
    simPositions: number;
    simPending: number;
  };
  onChangeClientId: (next: string) => void;
  onToggleAutoSync: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
  onPushCloud: () => void;
  onPullCloud: () => void;
}

export function CloudSyncModal({
  open,
  onClose,
  session,
  tokenValid,
  clientId,
  autoSync,
  syncing,
  lastSyncedAt,
  cloudModifiedAt,
  localUpdatedAt,
  syncCounts,
  onChangeClientId,
  onToggleAutoSync,
  onSignIn,
  onSignOut,
  onPushCloud,
  onPullCloud,
}: Props) {
  const [showGuide, setShowGuide] = useState(!clientId);
  if (!open) return null;

  const currentOrigin =
    typeof window !== "undefined" ? window.location.origin : "https://chii2929.github.io";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="w-full max-w-md rounded-2xl border border-sky-500/40 bg-panel p-5 space-y-3.5 text-xs shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
              <Cloud className="h-4 w-4 text-sky-400" />
              Gmail 跨裝置雲端同步（Google Drive 私人空間）
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-400">
              同步你的真實帳本、自選觀察、模擬操盤倉、AI 當沖艙與資金設定；資料加密存放於你自己 Gmail 的私人隱藏空間（appDataFolder），不經第三方伺服器。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Client ID configuration */}
        <div className="rounded-xl border border-slate-800 bg-panelSoft p-3 space-y-2">
          <div className="flex items-center justify-between">
            <label className="font-semibold text-slate-200">
              Google OAuth Client ID
            </label>
            <button
              type="button"
              onClick={() => setShowGuide((v) => !v)}
              className="text-[11px] text-sky-400 hover:underline"
            >
              {showGuide ? "隱藏申請步驟" : "如何免費取得？(3步驟)"}
            </button>
          </div>
          <input
            value={clientId}
            onChange={(e) => onChangeClientId(e.target.value)}
            placeholder="貼上 xxxxx.apps.googleusercontent.com"
            className="w-full rounded-xl border border-slate-700 bg-bgDeep px-3 py-2 text-slate-100"
          />
          {showGuide && (
            <div className="rounded-lg bg-bgDeep/80 p-2.5 text-[11px] text-slate-300 space-y-1 leading-relaxed">
              <div className="font-semibold text-amber-300">
                免費設定一次即可永久跨手機／電腦同步：
              </div>
              <div>
                1. 開啟{" "}
                <a
                  href="https://console.cloud.google.com/apis/credentials"
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-400 underline"
                >
                  Google Cloud Console 憑證頁
                </a>
                ，啟用 <strong>Google Drive API</strong>。
              </div>
              <div>
                2. 建立 <strong>OAuth 用戶端 ID（網頁應用程式）</strong>，在「已授權的 JavaScript 來源」填入：
                <code className="ml-1 rounded bg-slate-800 px-1.5 py-0.5 text-amber-200">
                  {currentOrigin}
                </code>
              </div>
              <div>
                3. 複製產生的 Client ID 貼到上方欄位（或存成 GitHub Repo Variable{" "}
                <code className="rounded bg-slate-800 px-1 text-slate-200">
                  VITE_GOOGLE_CLIENT_ID
                </code>{" "}
                自動帶入所有裝置）。
              </div>
            </div>
          )}
        </div>

        {/* Signed-in state vs Sign-in CTA */}
        {!session ? (
          <button
            type="button"
            disabled={syncing}
            onClick={onSignIn}
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-sky-500 py-2.5 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
          >
            {syncing ? (
              <RefreshCw className="h-4 w-4 animate-spin" />
            ) : (
              <Cloud className="h-4 w-4" />
            )}
            {syncing ? "正在登入並同步…" : "使用 Gmail 帳號登入並同步"}
          </button>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3">
              <div className="flex items-center gap-2.5">
                {session.picture && (
                  <img
                    src={session.picture}
                    alt={session.name}
                    className="h-8 w-8 rounded-full border border-emerald-400/50"
                  />
                )}
                <div>
                  <div className="flex items-center gap-1 font-bold text-emerald-200">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {session.name}
                  </div>
                  <div className="text-[11px] text-slate-300">{session.email}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={onSignOut}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                <LogOut className="h-3 w-3" /> 登出
              </button>
            </div>

            <div className="rounded-xl bg-panelSoft px-3 py-2 text-[11px] text-slate-300">
              📦 同步項目：真實帳本 <strong>{syncCounts.ledger}</strong> 筆 · 自選{" "}
              <strong>{syncCounts.watchlist}</strong> 檔 · 模擬持倉{" "}
              <strong>{syncCounts.simPositions}</strong> 檔 · 預約單{" "}
              <strong>{syncCounts.simPending}</strong> 筆（含資金設定與金鑰）
            </div>

            {!tokenValid && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-2 text-[11px] text-amber-200">
                <div>
                  ⏰ Google 存取權杖每 1 小時到期（為 Google 安全規範）；已記住你的帳號{" "}
                  <strong>{session.email}</strong>，點下方一鍵快速續期並雙向合併同步！
                </div>
                <button
                  type="button"
                  disabled={syncing}
                  onClick={onSignIn}
                  className="w-full rounded-lg bg-amber-500 py-1.5 font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  {syncing ? "續期同步中…" : "🔄 一鍵快速續期並同步"}
                </button>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-slate-400">本機最後更新</div>
                <div className="mt-0.5 font-semibold text-slate-200">
                  {localUpdatedAt ? localUpdatedAt.slice(0, 19).replace("T", " ") : "尚無紀錄"}
                </div>
              </div>
              <div className="rounded-xl bg-panelSoft p-2.5">
                <div className="text-slate-400">雲端最後備份</div>
                <div className="mt-0.5 font-semibold text-sky-300">
                  {cloudModifiedAt
                    ? cloudModifiedAt.slice(0, 19).replace("T", " ")
                    : lastSyncedAt || "尚未上傳"}
                </div>
              </div>
            </div>

            <label className="flex items-center justify-between rounded-xl bg-panelSoft px-3 py-2 cursor-pointer">
              <span className="text-slate-200 font-medium">
                🔄 變更時自動背景同步至 Gmail 雲端
              </span>
              <input
                type="checkbox"
                checked={autoSync}
                onChange={onToggleAutoSync}
                className="accent-sky-400 h-4 w-4"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={syncing}
                onClick={onPushCloud}
                className="flex items-center justify-center gap-1.5 rounded-xl bg-amber-500 py-2 font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
              >
                <CloudUpload className="h-4 w-4" />
                {syncing ? "同步中…" : "上傳本機到雲端"}
              </button>
              <button
                type="button"
                disabled={syncing}
                onClick={onPullCloud}
                className="flex items-center justify-center gap-1.5 rounded-xl border border-sky-500/50 bg-sky-500/15 py-2 font-bold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
              >
                <CloudDownload className="h-4 w-4" />
                從雲端還原到本機
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
