import { DEFAULT_AI_DAY_TRADE_SIM, DEFAULT_USER_SETTINGS, PaperPortfolioData } from "./paperStore";
import { mergeCapitalFlows } from "./performance";

const GIS_SCRIPT_SRC = "https://accounts.google.com/gsi/client";
const SYNC_FILE_NAME = "tw-swing-assistant-sync.json";
const SESSION_STORAGE_KEY = "tw_swing_google_session_v1";
const SCOPES =
  "https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile";

export interface GoogleUserSession {
  accessToken: string;
  email: string;
  name: string;
  picture?: string;
  expiresAt: number;
}

export interface CloudBackupInfo {
  fileId: string;
  modifiedTime: string;
  data: PaperPortfolioData;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            hint?: string;
            callback: (resp: {
              access_token?: string;
              expires_in?: number;
              error?: string;
              error_description?: string;
            }) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => {
            requestAccessToken: (opts?: { prompt?: string; hint?: string }) => void;
          };
          revoke?: (token: string, done?: () => void) => void;
        };
      };
    };
  }
}

let gisLoadPromise: Promise<void> | null = null;

function ensureGisLoaded(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gisLoadPromise) return gisLoadPromise;
  gisLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${GIS_SCRIPT_SRC}"]`);
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () => reject(new Error("無法載入 Google 登入服務，請檢查網路連線")),
        { once: true }
      );
      return;
    }
    const script = document.createElement("script");
    script.src = GIS_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisLoadPromise = null;
      reject(new Error("無法載入 Google 登入服務（accounts.google.com）"));
    };
    document.head.appendChild(script);
  });
  return gisLoadPromise;
}

export function getDefaultGoogleClientId(): string {
  const envId = (import.meta as unknown as { env?: Record<string, string> }).env
    ?.VITE_GOOGLE_CLIENT_ID;
  if (envId && envId.trim()) return envId.trim();
  try {
    return localStorage.getItem("tw_swing_google_client_id") || "";
  } catch {
    return "";
  }
}

export function saveLocalGoogleClientId(clientId: string): void {
  try {
    localStorage.setItem("tw_swing_google_client_id", clientId.trim());
  } catch {
    // ignore storage errors
  }
}

export function loadSavedGoogleSession(): GoogleUserSession | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GoogleUserSession;
    if (parsed && parsed.email && parsed.accessToken) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveGoogleSession(sess: GoogleUserSession): void {
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(sess));
  } catch {
    // ignore
  }
}

export function clearSavedGoogleSession(): void {
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function isSessionTokenValid(sess: GoogleUserSession | null): boolean {
  return Boolean(sess && sess.accessToken && sess.expiresAt > Date.now() + 30_000);
}

export async function signInWithGmail(
  clientId: string,
  opts?: { silent?: boolean; loginHint?: string }
): Promise<GoogleUserSession> {
  const cid = clientId.trim();
  if (!cid) {
    throw new Error("請先填入 Google OAuth Client ID（只需設定一次，永久保存於裝置）");
  }
  await ensureGisLoaded();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error("Google Identity Services 尚未就緒，請重新整理後再試");
  }

  const silent = Boolean(opts?.silent);
  const loginHint = opts?.loginHint?.trim() || undefined;

  const tokenResp = await new Promise<{ access_token: string; expires_in: number }>(
    (resolve, reject) => {
      const client = oauth2.initTokenClient({
        client_id: cid,
        scope: SCOPES,
        hint: loginHint,
        callback: (resp) => {
          if (resp.error || !resp.access_token) {
            reject(
              new Error(
                resp.error_description || resp.error || "Google 授權取消或失敗"
              )
            );
            return;
          }
          resolve({
            access_token: resp.access_token,
            expires_in: Number(resp.expires_in) || 3500,
          });
        },
        error_callback: (err) => {
          reject(new Error(err?.message || err?.type || "無法開啟 Google 登入視窗"));
        },
      });
      client.requestAccessToken({
        prompt: silent ? "none" : loginHint ? "" : "select_account",
        hint: loginHint,
      });
    }
  );

  // Fetch signed-in Gmail profile
  const profileRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${tokenResp.access_token}` },
  });
  if (!profileRes.ok) {
    throw new Error("已取得授權但無法讀取 Gmail 帳號資訊");
  }
  const profile = await profileRes.json();

  const session: GoogleUserSession = {
    accessToken: tokenResp.access_token,
    email: String(profile.email || loginHint || "Gmail 使用者"),
    name: String(profile.name || profile.email || "Gmail 使用者"),
    picture: profile.picture ? String(profile.picture) : undefined,
    expiresAt: Date.now() + Math.max(60, tokenResp.expires_in - 60) * 1000,
  };
  saveGoogleSession(session);
  return session;
}

export function signOutGmail(accessToken?: string): void {
  clearSavedGoogleSession();
  if (accessToken && window.google?.accounts?.oauth2?.revoke) {
    try {
      window.google.accounts.oauth2.revoke(accessToken);
    } catch {
      // ignore
    }
  }
}

async function findSyncFile(
  accessToken: string
): Promise<{ id: string; modifiedTime: string } | null> {
  const q = encodeURIComponent(`name='${SYNC_FILE_NAME}' and trashed=false`);
  const url = `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&orderBy=modifiedTime%20desc&fields=files(id,name,modifiedTime)&q=${q}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new Error(`無法讀取 Google Drive 雲端空間 (${res.status})`);
  }
  const json = await res.json();
  const files = Array.isArray(json.files) ? json.files : [];
  if (!files.length) return null;
  return {
    id: String(files[0].id),
    modifiedTime: String(files[0].modifiedTime || ""),
  };
}

export async function fetchCloudBackup(
  accessToken: string
): Promise<CloudBackupInfo | null> {
  const found = await findSyncFile(accessToken);
  if (!found) return null;
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(found.id)}?alt=media`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) {
    throw new Error(`無法下載雲端同步檔 (${res.status})`);
  }
  const data = (await res.json()) as PaperPortfolioData;
  return {
    fileId: found.id,
    modifiedTime: found.modifiedTime,
    data,
  };
}

export async function uploadCloudBackup(
  accessToken: string,
  data: PaperPortfolioData,
  existingFileId?: string
): Promise<{ fileId: string; modifiedTime: string }> {
  const payload: PaperPortfolioData = {
    ...data,
    updatedAt: data.updatedAt || new Date().toISOString(),
  };

  let fileId = existingFileId;
  if (!fileId) {
    const found = await findSyncFile(accessToken);
    fileId = found?.id;
  }

  if (fileId) {
    const res = await fetch(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
        fileId
      )}?uploadType=media&fields=id,modifiedTime`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      }
    );
    if (!res.ok) {
      throw new Error(`更新雲端備份失敗 (${res.status})`);
    }
    const json = await res.json();
    return {
      fileId: String(json.id || fileId),
      modifiedTime: String(json.modifiedTime || new Date().toISOString()),
    };
  }

  // Create new file inside private appDataFolder using multipart upload
  const boundary = "-------twSwingSyncBoundary314159";
  const metadata = {
    name: SYNC_FILE_NAME,
    parents: ["appDataFolder"],
  };
  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json\r\n\r\n` +
    `${JSON.stringify(payload)}\r\n` +
    `--${boundary}--`;

  const res = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
  if (!res.ok) {
    throw new Error(`建立雲端同步檔失敗 (${res.status})`);
  }
  const json = await res.json();
  return {
    fileId: String(json.id),
    modifiedTime: String(json.modifiedTime || new Date().toISOString()),
  };
}

/**
 * Smart union-merge of local and cloud PaperPortfolioData so NOTHING is dropped
 * when syncing across phone and computer (merges ledger, watchlist, appSim,
 * aiDayTradeSim, aiCapitalTopUp, settings, and API keys).
 */
export function mergePortfolioData(
  local: PaperPortfolioData,
  cloud: PaperPortfolioData
): PaperPortfolioData {
  const localTs = local.updatedAt || "";
  const cloudTs = cloud.updatedAt || "";
  const cloudIsNewer = !localTs || (cloudTs !== "" && cloudTs >= localTs);

  const primary = cloudIsNewer ? cloud : local;
  const secondary = cloudIsNewer ? local : cloud;

  // 1. Real Ledger: union by id
  const ledgerMap = new Map<string, NonNullable<PaperPortfolioData["ledger"]>[number]>();
  for (const e of [...(secondary.ledger ?? []), ...(primary.ledger ?? [])]) {
    ledgerMap.set(e.id, e);
  }
  const mergedLedger = Array.from(ledgerMap.values());

  // 2. Watchlist: union by (code + mode), preferring the one with newer lastReport
  const wlMap = new Map<string, NonNullable<PaperPortfolioData["watchlist"]>[number]>();
  for (const w of [...(secondary.watchlist ?? []), ...(primary.watchlist ?? [])]) {
    const key = `${w.code.trim().toUpperCase()}::${w.mode}`;
    const prev = wlMap.get(key);
    if (!prev) {
      wlMap.set(key, w);
    } else {
      const prevDt = prev.lastReport?.evaluatedAt || "";
      const curDt = w.lastReport?.evaluatedAt || "";
      wlMap.set(key, curDt >= prevDt ? w : prev);
    }
  }
  const mergedWatchlist = Array.from(wlMap.values());

  // 3. AppSim: use the newer active snapshot as coherent ledger (NEVER resurrect closed positions
  // from the stale device without deducting cash, which previously inflated equity & fake +200% returns!).
  const pSim = primary.appSim;
  const sSim = secondary.appSim;
  const pSimActive = Boolean(
    pSim &&
      (pSim.stockPositions.length > 0 ||
        (pSim.pendingOrders?.length ?? 0) > 0 ||
        pSim.closedTrades.length > 0 ||
        pSim.shares006208 > 0 ||
        pSim.shares00631L > 0 ||
        pSim.logs.length > 0)
  );
  const baseSim = pSimActive ? pSim : sSim ?? pSim;
  const otherSim = baseSim === pSim ? sSim : pSim;
  let mergedAppSim = baseSim;
  if (baseSim && otherSim) {
    const trKey = (t: PaperPortfolioData["closedTrades"][number]) =>
      `${t.code}|${t.entry_date}|${t.exit_date}|${t.shares}|${t.exit_price}`;
    const trMap = new Map(otherSim.closedTrades.map((t) => [trKey(t), t]));
    baseSim.closedTrades.forEach((t) => trMap.set(trKey(t), t));

    const mergedFlows =
      baseSim.capitalFlows?.length || otherSim.capitalFlows?.length
        ? mergeCapitalFlows(otherSim.capitalFlows, baseSim.capitalFlows)
        : undefined;

    // If the secondary device had TOPUP flows not yet present in baseSim, credit them to cash & initialCapital!
    const baseFlowIds = new Set((baseSim.capitalFlows ?? []).map((f) => f.id));
    const extraOtherTopUp = (otherSim.capitalFlows ?? [])
      .filter((f) => f.kind === "TOPUP" && !baseFlowIds.has(f.id) && f.amount > 0)
      .reduce((s, f) => s + f.amount, 0);

    mergedAppSim = {
      ...baseSim,
      cash: Math.round(baseSim.cash + extraOtherTopUp),
      initialCapital: Math.round(baseSim.initialCapital + extraOtherTopUp),
      // Keep baseSim.stockPositions & baseSim.cash & baseSim.pendingOrders coherent!
      closedTrades: Array.from(trMap.values()),
      capitalFlows: mergedFlows,
      logs: Array.from(new Set([...baseSim.logs, ...otherSim.logs])).slice(0, 60),
    };
  }

  // 4. AI Day-Trade Sim: pick whichever has newer scan or activity
  const pDt = primary.aiDayTradeSim ?? DEFAULT_AI_DAY_TRADE_SIM;
  const sDt = secondary.aiDayTradeSim ?? DEFAULT_AI_DAY_TRADE_SIM;
  const pDtScore = pDt.positions.length + pDt.closedTrades.length + pDt.logs.length;
  const sDtScore = sDt.positions.length + sDt.closedTrades.length + sDt.logs.length;
  const pScan = pDt.lastScanAt || "";
  const sScan = sDt.lastScanAt || "";
  const mergedAiDt =
    sDtScore > 0 && (pDtScore === 0 || sScan > pScan)
      ? sDt
      : pDt;

  // 5. Legacy positions & closedTrades: union
  const legPosMap = new Map((secondary.positions ?? []).map((p) => [p.id, p]));
  (primary.positions ?? []).forEach((p) => legPosMap.set(p.id, p));

  return {
    positions: Array.from(legPosMap.values()),
    closedTrades: primary.closedTrades?.length ? primary.closedTrades : secondary.closedTrades ?? [],
    settings: {
      ...DEFAULT_USER_SETTINGS,
      ...(secondary.settings || {}),
      ...(primary.settings || {}),
    },
    ledger: mergedLedger,
    watchlist: mergedWatchlist,
    hiddenWatchlistIds: primary.hiddenWatchlistIds ?? secondary.hiddenWatchlistIds,
    appSim: mergedAppSim,
    simAccounts: primary.simAccounts ?? secondary.simAccounts,
    activeSimAccountId: primary.activeSimAccountId ?? secondary.activeSimAccountId,
    aiDayTradeSim: mergedAiDt,
    aiDayTradeAccounts: primary.aiDayTradeAccounts ?? secondary.aiDayTradeAccounts,
    activeAiDayTradeAccountId:
      primary.activeAiDayTradeAccountId ?? secondary.activeAiDayTradeAccountId,
    aiCapitalTopUp: primary.aiCapitalTopUp ?? secondary.aiCapitalTopUp ?? 0,
    radarOrder: primary.radarOrder ?? secondary.radarOrder,
    radarHiddenCodes: primary.radarHiddenCodes ?? secondary.radarHiddenCodes,
    cloudStopAlerted: Array.from(
      new Set([...(secondary.cloudStopAlerted ?? []), ...(primary.cloudStopAlerted ?? [])])
    ).slice(-100),
    updatedAt: new Date().toISOString(),
    googleClientId: primary.googleClientId || secondary.googleClientId || "",
    finmindToken: primary.finmindToken || secondary.finmindToken || "",
    geminiApiKey: primary.geminiApiKey || secondary.geminiApiKey || "",
    telegramBotToken: primary.telegramBotToken || secondary.telegramBotToken || "",
    telegramChatId: primary.telegramChatId || secondary.telegramChatId || "",
    intradayProxyUrl: primary.intradayProxyUrl || secondary.intradayProxyUrl || "",
    fugleApiKey: primary.fugleApiKey || secondary.fugleApiKey || "",
  };
}
