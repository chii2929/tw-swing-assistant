import { PaperPortfolioData } from "./paperStore";

const GIST_FILENAME = "tw-swing-assistant-sync.json";
const GIST_DESCRIPTION = "AI 台股私人波段助理 - 跨裝置自動同步檔 (私密)";
const TOKEN_KEY = "tw_swing_github_sync_token_v1";
const USER_KEY = "tw_swing_github_sync_user_v1";
const GIST_ID_KEY = "tw_swing_github_sync_gist_id_v1";

export interface GithubSyncUser {
  login: string;
  avatarUrl?: string;
  token: string;
}

export interface GistBackupInfo {
  gistId: string;
  updatedAt: string;
  data: PaperPortfolioData;
}

export function loadSavedGithubSyncUser(): GithubSyncUser | null {
  try {
    const token = localStorage.getItem(TOKEN_KEY) || "";
    if (!token.trim()) return null;
    const rawUser = localStorage.getItem(USER_KEY);
    if (rawUser) {
      const parsed = JSON.parse(rawUser) as { login?: string; avatarUrl?: string };
      return {
        login: parsed.login || "GitHub",
        avatarUrl: parsed.avatarUrl,
        token: token.trim(),
      };
    }
    return { login: "GitHub", token: token.trim() };
  } catch {
    return null;
  }
}

export function saveGithubSyncUser(user: GithubSyncUser): void {
  try {
    localStorage.setItem(TOKEN_KEY, user.token.trim());
    localStorage.setItem(
      USER_KEY,
      JSON.stringify({ login: user.login, avatarUrl: user.avatarUrl })
    );
  } catch {
    // ignore storage errors
  }
}

export function clearGithubSyncUser(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(GIST_ID_KEY);
  } catch {
    // ignore
  }
}

function ghHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token.trim()}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

export async function verifyGithubToken(token: string): Promise<GithubSyncUser> {
  const clean = token.trim();
  if (!clean) throw new Error("請貼上 GitHub Personal Access Token（需勾選 gist 權限）");
  const res = await fetch("https://api.github.com/user", {
    headers: ghHeaders(clean),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`GitHub Token 驗證失敗 (${res.status})，請確認 Token 正確且未過期`);
  }
  const json = await res.json();
  const user: GithubSyncUser = {
    login: String(json.login || "GitHub"),
    avatarUrl: json.avatar_url ? String(json.avatar_url) : undefined,
    token: clean,
  };
  saveGithubSyncUser(user);
  return user;
}

async function findSyncGistId(token: string): Promise<string | null> {
  // Always list user's gists (newest first) to guarantee all devices find the EXACT SAME Gist
  const res = await fetch("https://api.github.com/gists?per_page=100", {
    headers: ghHeaders(token),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`無法讀取 GitHub Gists (${res.status})，請確認 Token 有勾選 gist 權限`);
  }
  const gists = (await res.json()) as Array<{
    id: string;
    updated_at: string;
    files?: Record<string, { filename?: string }>;
  }>;
  const matches = gists
    .filter((g) => g.files && Boolean(g.files[GIST_FILENAME]))
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
  if (matches.length > 0) {
    try {
      localStorage.setItem(GIST_ID_KEY, matches[0].id);
    } catch {
      // ignore
    }
    return matches[0].id;
  }
  return null;
}

export async function fetchGistBackup(token: string): Promise<GistBackupInfo | null> {
  const gistId = await findSyncGistId(token);
  if (!gistId) return null;

  const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
    headers: ghHeaders(token),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`讀取雲端 Gist 失敗 (${res.status})`);
  }
  const json = await res.json();
  const fileObj = json?.files?.[GIST_FILENAME];
  if (!fileObj) return null;

  let content = String(fileObj.content || "");
  if (fileObj.truncated && fileObj.raw_url) {
    const rawRes = await fetch(String(fileObj.raw_url), { cache: "no-store" });
    if (rawRes.ok) content = await rawRes.text();
  }
  const data = JSON.parse(content) as PaperPortfolioData;
  return {
    gistId,
    updatedAt: String(json.updated_at || data.updatedAt || ""),
    data,
  };
}

export async function uploadGistBackup(
  token: string,
  data: PaperPortfolioData,
  existingGistId?: string
): Promise<{ gistId: string; updatedAt: string }> {
  const payload: PaperPortfolioData = {
    ...data,
    updatedAt: data.updatedAt || new Date().toISOString(),
  };
  const body = JSON.stringify({
    description: GIST_DESCRIPTION,
    public: false,
    files: {
      [GIST_FILENAME]: {
        content: JSON.stringify(payload, null, 2),
      },
    },
  });

  let gistId = existingGistId;
  if (!gistId) {
    gistId = (await findSyncGistId(token)) || undefined;
  }

  const url = gistId
    ? `https://api.github.com/gists/${encodeURIComponent(gistId)}`
    : "https://api.github.com/gists";
  const method = gistId ? "PATCH" : "POST";

  const res = await fetch(url, {
    method,
    headers: {
      ...ghHeaders(token),
      "Content-Type": "application/json",
    },
    body,
  });
  if (!res.ok) {
    throw new Error(`上傳至 GitHub 雲端失敗 (${res.status})`);
  }
  const json = await res.json();
  const savedId = String(json.id || gistId || "");
  try {
    if (savedId) localStorage.setItem(GIST_ID_KEY, savedId);
  } catch {
    // ignore
  }
  return {
    gistId: savedId,
    updatedAt: String(json.updated_at || new Date().toISOString()),
  };
}
