import { PaperPortfolioData } from "./paperStore";

const GIS_SCRIPT_SRC = "https://accounts.google.com/gsi/client";
const SYNC_FILE_NAME = "tw-swing-assistant-sync.json";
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
            callback: (resp: {
              access_token?: string;
              expires_in?: number;
              error?: string;
              error_description?: string;
            }) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => {
            requestAccessToken: (opts?: { prompt?: string }) => void;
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

export async function signInWithGmail(clientId: string): Promise<GoogleUserSession> {
  const cid = clientId.trim();
  if (!cid) {
    throw new Error("請先填入 Google OAuth Client ID（只需設定一次，永久保存於裝置）");
  }
  await ensureGisLoaded();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error("Google Identity Services 尚未就緒，請重新整理後再試");
  }

  const tokenResp = await new Promise<{ access_token: string; expires_in: number }>(
    (resolve, reject) => {
      const client = oauth2.initTokenClient({
        client_id: cid,
        scope: SCOPES,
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
      client.requestAccessToken({ prompt: "select_account" });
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

  return {
    accessToken: tokenResp.access_token,
    email: String(profile.email || "Gmail 使用者"),
    name: String(profile.name || profile.email || "Gmail 使用者"),
    picture: profile.picture ? String(profile.picture) : undefined,
    expiresAt: Date.now() + Math.max(60, tokenResp.expires_in - 60) * 1000,
  };
}

export function signOutGmail(accessToken?: string): void {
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
  const url = `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&fields=files(id,name,modifiedTime)&q=${q}`;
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
