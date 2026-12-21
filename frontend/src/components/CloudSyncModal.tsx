import React, { useState } from "react";
import {
  Cloud,
  CloudDownload,
  CloudUpload,
  KeyRound,
  LogOut,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { GithubSyncUser } from "../githubSync";
import { GoogleUserSession } from "../googleSync";
import { formatTaiwanDateTime } from "../timeUtils";

interface Props {
  open: boolean;
  onClose: () => void;
  // GitHub Permanent Gist Sync (Recommended — never expires every hour!)
  githubUser: GithubSyncUser | null;
  onConnectGithub: (token: string) => void;
  onDisconnectGithub: () => void;
  onPushGithub: () => void;
  onPullGithub: () => void;
  // Gmail Google Drive Sync (Optional)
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

function formatTwDateTime(raw?: string): string {
  return formatTaiwanDateTime(raw);
}

export function CloudSyncModal({
  open,
  onClose,
  githubUser,
  onConnectGithub,
  onDisconnectGithub,
  onPushGithub,
  onPullGithub,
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
  const [provider, setProvider] = useState<"GITHUB" | "GMAIL">(
    githubUser || !session ? "GITHUB" : "GMAIL"
  );
  const [ghTokenInput, setGhTokenInput] = useState("");
  const [showGhGuide, setShowGhGuide] = useState(!githubUser);
  const [showGmailGuide, setShowGmailGuide] = useState(!clientId);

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
              跨裝置雲端自動同步（手機 ⇄ 電腦）
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-400">
              同步你的真實帳本、自選觀察、模擬操盤倉、預約單、AI 當沖艙與資金設定；全程只存你自己的私人雲端。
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

        {/* Provider Switcher: GitHub Permanent Sync (Recommended) vs Gmail */}
        <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-800 bg-bgDeep p-1">
          <button
            type="button"
            onClick={() => setProvider("GITHUB")}
            className={`rounded-lg py-2 font-bold transition ${
              provider === "GITHUB"
                ? "bg-emerald-500 text-slate-950"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            🐙 GitHub 永久免重登（推薦）
          </button>
          <button
            type="button"
            onClick={() => setProvider("GMAIL")}
            className={`rounded-lg py-2 font-bold transition ${
              provider === "GMAIL"
                ? "bg-sky-500 text-slate-950"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            ☁️ Gmail 同步
          </button>
        </div>

        {/* Current Local Data Summary */}
        <div className="rounded-xl bg-panelSoft px-3 py-2 text-[11px] text-slate-300">
          📦 本機進度：真實帳本 <strong>{syncCounts.ledger}</strong> 筆 · 自選{" "}
          <strong>{syncCounts.watchlist}</strong> 檔 · 模擬持倉{" "}
          <strong>{syncCounts.simPositions}</strong> 檔 · 預約單{" "}
          <strong>{syncCounts.simPending}</strong> 筆
        </div>

        {/* ================================================================= */}
        {/* PROVIDER 1: GITHUB PRIVATE GIST PERMANENT SYNC (NO 1-HR EXPIRY!) */}
        {/* ================================================================= */}
        {provider === "GITHUB" && (
          <div className="space-y-3">
            {!githubUser ? (
              <>
                <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-emerald-200 flex items-center gap-1">
                      <KeyRound className="h-3.5 w-3.5" />
                      貼上 GitHub Token（一次綁定，永久免重新登入）
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowGhGuide((v) => !v)}
                      className="text-[11px] text-amber-300 hover:underline"
                    >
                      {showGhGuide ? "隱藏步驟" : "30秒取得教學"}
                    </button>
                  </div>
                  <input
                    type="password"
                    value={ghTokenInput}
                    onChange={(e) => setGhTokenInput(e.target.value)}
                    placeholder="貼上 ghp_xxxx...（勾選 gist 權限即可）"
                    className="w-full rounded-xl border border-slate-700 bg-bgDeep px-3 py-2 text-slate-100"
                  />
                  {showGhGuide && (
                    <div className="rounded-lg bg-bgDeep/80 p-2.5 text-[11px] text-slate-300 space-y-1 leading-relaxed">
                      <div className="font-semibold text-amber-300">
                        為什麼推薦 GitHub 同步？
                      </div>
                      <div>
                        • Google 網頁登入每 1 小時強制到期；GitHub 私密 Gist Token 可設<strong>「永不過期 (No expiration)」</strong>，手機／電腦貼上同一把 Token 後<strong>永遠自動雙向同步、零彈窗</strong>！
                      </div>
                      <div>
                        1. 點擊{" "}
                        <a
                          href="https://github.com/settings/tokens/new?scopes=gist&description=tw-swing-sync"
                          target="_blank"
                          rel="noreferrer"
                          className="text-emerald-400 underline font-semibold"
                        >
                          一鍵前往 GitHub 建立 gist Token 頁
                        </a>
                        （已自動幫你勾好 <code className="rounded bg-slate-800 px-1">gist</code> 權限）。
                      </div>
                      <div>
                        2. <strong>Expiration</strong> 選 <strong>No expiration</strong>（或 1 年）→ 滑到底點 <strong>Generate token</strong>。
                      </div>
                      <div>
                        3. 複製產生的 <code className="rounded bg-slate-800 px-1">ghp_...</code> 貼到上方欄位，另一台手機／電腦貼同一把即可永久跨裝置完全同步！
                      </div>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  disabled={syncing || !ghTokenInput.trim()}
                  onClick={() => {
                    onConnectGithub(ghTokenInput.trim());
                    setGhTokenInput("");
                  }}
                  className="w-full flex items-center justify-center gap-2 rounded-xl bg-emerald-500 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  {syncing ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <ShieldCheck className="h-4 w-4" />
                  )}
                  {syncing ? "驗證並同步中…" : "綁定 GitHub 並立即雙向同步"}
                </button>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3">
                  <div className="flex items-center gap-2.5">
                    {githubUser.avatarUrl && (
                      <img
                        src={githubUser.avatarUrl}
                        alt={githubUser.login}
                        className="h-8 w-8 rounded-full border border-emerald-400/50"
                      />
                    )}
                    <div>
                      <div className="flex items-center gap-1 font-bold text-emerald-200">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        @{githubUser.login}（永久免重登同步中）
                      </div>
                      <div className="text-[11px] text-slate-300">
                        私密 Gist：tw-swing-assistant-sync.json
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onDisconnectGithub}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                  >
                    <LogOut className="h-3 w-3" /> 解除
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded-xl bg-panelSoft p-2.5">
                    <div className="text-slate-400">本機最後更新（台灣時間）</div>
                    <div className="mt-0.5 font-semibold text-slate-200">
                      {localUpdatedAt ? formatTwDateTime(localUpdatedAt) : "尚無紀錄"}
                    </div>
                  </div>
                  <div className="rounded-xl bg-panelSoft p-2.5">
                    <div className="text-slate-400">雲端最後同步（台灣時間）</div>
                    <div className="mt-0.5 font-semibold text-emerald-300">
                      {cloudModifiedAt
                        ? formatTwDateTime(cloudModifiedAt)
                        : lastSyncedAt || "已連線"}
                    </div>
                  </div>
                </div>

                <label className="flex items-center justify-between rounded-xl bg-panelSoft px-3 py-2 cursor-pointer">
                  <span className="text-slate-200 font-medium">
                    🔄 每次開啟＆變更自動雙向同步
                  </span>
                  <input
                    type="checkbox"
                    checked={autoSync}
                    onChange={onToggleAutoSync}
                    className="accent-emerald-400 h-4 w-4"
                  />
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={onPushGithub}
                    className="flex items-center justify-center gap-1.5 rounded-xl bg-amber-500 py-2 font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                  >
                    <CloudUpload className="h-4 w-4" />
                    {syncing ? "同步中…" : "上傳本機到雲端"}
                  </button>
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={onPullGithub}
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-emerald-500/50 bg-emerald-500/15 py-2 font-bold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                  >
                    <CloudDownload className="h-4 w-4" />
                    從雲端拉取合併
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* PROVIDER 2: GMAIL GOOGLE DRIVE APPDATA SYNC                       */}
        {/* ================================================================= */}
        {provider === "GMAIL" && (
          <div className="space-y-3">
            <div className="rounded-xl border border-slate-800 bg-panelSoft p-3 space-y-2">
              <div className="flex items-center justify-between">
                <label className="font-semibold text-slate-200">
                  Google OAuth Client ID（多裝置須貼同一組）
                </label>
                <button
                  type="button"
                  onClick={() => setShowGmailGuide((v) => !v)}
                  className="text-[11px] text-sky-400 hover:underline"
                >
                  {showGmailGuide ? "隱藏步驟" : "申請步驟"}
                </button>
              </div>
              <input
                value={clientId}
                onChange={(e) => onChangeClientId(e.target.value)}
                placeholder="貼上 xxxxx.apps.googleusercontent.com"
                className="w-full rounded-xl border border-slate-700 bg-bgDeep px-3 py-2 text-slate-100"
              />
              {showGmailGuide && (
                <div className="rounded-lg bg-bgDeep/80 p-2.5 text-[11px] text-slate-300 space-y-1 leading-relaxed">
                  <div>
                    ⚠️ 注意：Google Drive `appDataFolder` 綁定 Client ID，手機與電腦必須使用<strong>完全相同的 Client ID</strong>才能讀到同一份同步檔（且 Google 規定網頁存取權杖每 1 小時到期；若想永久免重登建議切回上方「GitHub 永久免重登」）。
                  </div>
                  <div>
                    JavaScript 來源：
                    <code className="ml-1 rounded bg-slate-800 px-1.5 py-0.5 text-amber-200">
                      {currentOrigin}
                    </code>
                  </div>
                </div>
              )}
            </div>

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

                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded-xl bg-panelSoft p-2.5">
                    <div className="text-slate-400">本機最後更新（台灣時間）</div>
                    <div className="mt-0.5 font-semibold text-slate-200">
                      {localUpdatedAt ? formatTwDateTime(localUpdatedAt) : "尚無紀錄"}
                    </div>
                  </div>
                  <div className="rounded-xl bg-panelSoft p-2.5">
                    <div className="text-slate-400">雲端最後同步（台灣時間）</div>
                    <div className="mt-0.5 font-semibold text-sky-300">
                      {cloudModifiedAt
                        ? formatTwDateTime(cloudModifiedAt)
                        : lastSyncedAt || "已連線"}
                    </div>
                  </div>
                </div>

                {!tokenValid && (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-2 text-[11px] text-amber-200">
                    <div>
                      ⏰ Google 權杖已逾 1 小時（Google 安全限制），點下方一鍵續期，或切換上方「GitHub 永久免重登」徹底解決！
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
        )}
      </div>
    </div>
  );
}
