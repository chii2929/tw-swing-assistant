"use strict";
// On GitHub Pages the engine's encrypted output lives on the nexus-state branch; self-hosted it is ./data/.
const gh = location.hostname.endsWith(".github.io")
  ? { owner: location.hostname.split(".")[0], repo: location.pathname.split("/")[1] } : null;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const n0 = (v) => Math.round(v || 0).toLocaleString("en-US");
const px = (v) => (v == null || !Number.isFinite(+v) ? "—" : (+v).toLocaleString("en-US", { maximumFractionDigits: 2 }));
const sg = (v) => (v > 0 ? "+" : "") + n0(v);
const pct = (v, d = 2) => (v == null || !Number.isFinite(+v) ? "—" : (v > 0 ? "+" : "") + ((v || 0) * 100).toFixed(d) + "%");
const cls = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
const KIND = { swing: "波段", daytrade: "當沖", scan: "全市場", multi: "長短線" }, REG = { bull: "多頭", neutral: "震盪", bear: "空頭" };
const FACT = { technical: "技術", strength: "強弱", network: "關聯", flow: "量能", stability: "穩定" };
const NAMES = Object.assign({ "0050": "元大台灣50", t00: "加權指數", TWII: "加權指數", TXF: "台指期近月" }, NET.anchors, ...Object.values(NET.clusters));
const CLUSTER_OF = Object.fromEntries(Object.entries(NET.clusters).flatMap(([g, m]) => Object.keys(m).map((c) => [c, g])));
const RED = "#d63939", GREEN = "#0e8a5f", LINE = ["#1e3a5f", "#94a3b8", "#c08a5a"];
let D = null, daily = null, intra = null, BT = null, SCAN = null, scanTried = false, INFO = null, infoPromise = null, tab = "home", charts = [];
let NAMES_ALL = null, namesPromise = null, namesTried = false, marketQuery = "";
const seg = { home: "swing", pick: "advice", log: "trades", more: "test" };
let pickSub = { advice: "picks", scan: "list" }, setSub = "general";
let scanGroup = "全部", scanCat = "全部", scanQuery = "", rankFilter = "全部";
let daytradeTimer = null, daytradeLiveAt = "", netToastTimer = null;
const openFolds = new Set();
let dashLoad = { state: "loading", reason: "" }, dashTimeout = null;

/* ---------- encrypted loading & cross-device sync ---------- */
const GH_OWNER = "chii2929", SYNC_FILE = "nexus-sync.enc", SYNC_KIND = "nexus-sync", GH_API = "https://api.github.com";
let key = null, keySalt = "";
let ghTok = null, syncLocal = { kind: SYNC_KIND, v: 1, at: 0, watch: {}, settings: {} };
let syncLoaded = false, syncBusy = false, syncAgain = false, syncDirty = false, syncStatus = { at: 0, error: "", msg: "" };

const idb = (mode, fn) => new Promise((ok) => {
  const r = indexedDB.open("nexus", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("k");
  r.onerror = () => ok(null);
  r.onsuccess = () => { const q = fn(r.result.transaction("k", mode).objectStore("k")); q.onsuccess = () => ok(q.result); q.onerror = () => ok(null); };
});
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const hexToU8 = (h) => new Uint8Array((h.match(/.{2}/g) || []).map((x) => parseInt(x, 16)));
function u8ToB64(u8) {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64ToU8(b64) {
  const bin = atob(String(b64 || "").replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function derive(pass, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass.trim()), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function open(buf, k = key) {
  const b = new Uint8Array(buf);
  const gz = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(19, 31), additionalData: b.slice(0, 3) }, k, b.slice(31));
  return new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
}
async function seal(obj, k = key, saltHex = keySalt) {
  const magic = new TextEncoder().encode("NX1");
  const salt = hexToU8(saltHex);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const raw = new TextEncoder().encode(JSON.stringify(obj));
  const gz = await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: magic }, k, gz));
  const out = new Uint8Array(3 + 16 + 12 + ct.length);
  out.set(magic, 0); out.set(salt, 3); out.set(iv, 19); out.set(ct, 31);
  return out;
}
async function idbPutEnc(id, val) {
  if (!key) return;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const pt = new TextEncoder().encode(JSON.stringify(val));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, pt));
  await idb("readwrite", (t) => t.put({ iv, ct }, id));
}
async function idbGetEnc(id) {
  if (!key) return null;
  const rec = await idb("readonly", (t) => t.get(id));
  if (!rec?.iv || !rec?.ct) return null;
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: rec.iv }, key, rec.ct);
    return JSON.parse(new TextDecoder().decode(pt));
  } catch { return null; }
}
const idbDel = (id) => idb("readwrite", (t) => t.delete(id));

function getWorkerUrl() {
  const w = syncLocal?.settings?.worker;
  return typeof w === "string" && /^https:\/\/[^\s]+$/.test(w) ? w : "";
}
function twClockParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(now);
  const wd = parts.find((p) => p.type === "weekday")?.value || "";
  const hh = Number(parts.find((p) => p.type === "hour")?.value || 0);
  const mm = Number(parts.find((p) => p.type === "minute")?.value || 0);
  return { wd, mins: hh * 60 + mm };
}
// health.open is only about the day it was written: a holiday snapshot must not silence the warning on the next trading day.
function marketClosedToday(now = new Date()) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(now);
  return D?.health?.open === false && String(D.updated || "").slice(0, 10) === today;
}
function isTwTradingHours(now = new Date()) {
  if (marketClosedToday(now)) return false;
  const { wd, mins } = twClockParts(now);
  if (wd === "Sat" || wd === "Sun") return false;
  return mins >= 540 && mins <= 815; // 09:00 ~ 13:35 Asia/Taipei
}
function healthWarning(now = new Date()) {
  if (!D) return null;
  const h = D.health || {};
  const isOpenDay = !marketClosedToday(now);
  const { wd, mins } = twClockParts(now);
  // Skip 09:00-09:05 because engine's pre-open snapshot can be around 08:15
  const tradingAfter0905 = isOpenDay && wd !== "Sat" && wd !== "Sun" && mins >= 545 && mins <= 815;
  const updatedMs = Date.parse(String(D.updated || "").replace(" ", "T") + "+08:00");
  const staleMin = Number.isFinite(updatedMs) ? Math.max(0, Math.floor((now.getTime() - updatedMs) / 60000)) : null;
  const isStale = tradingAfter0905 && staleMin != null && staleMin >= 5;
  const hq = h.quotes;
  const quotesBad = tradingAfter0905 && !isStale && (hq === "unstable" || hq === "down");
  const blind = tradingAfter0905 && Array.isArray(h.blind) ? h.blind : [];
  if (!isStale && !quotesBad && !blind.length) return null;
  const parts = [];
  if (isStale) parts.push(`資料 ${staleMin < 120 ? staleMin + " 分鐘" : staleMin < 2880 ? Math.floor(staleMin / 60) + " 小時" : Math.floor(staleMin / 1440) + " 天"}沒更新，停損可能沒有執行`);
  else if (hq === "down") parts.push(`報價中斷${h.reason ? `（${h.reason}）` : ""}，停損可能沒有執行`);
  else if (hq === "unstable") parts.push(`報價不穩${h.reason ? `（${h.reason}）` : ""}，停損可能延遲`);
  if (blind.length) parts.push(`無即時價持股：${blind.map((c) => stockName(c)).join("、")}`);
  return { text: parts.join(" · "), severe: isStale || hq === "down" || blind.length > 0, staleMin, blind };
}
function paintStaleBar() {
  const bar = $("#stale-bar");
  if (!bar) return;
  const w = healthWarning();
  if (!w) {
    bar.hidden = true;
    bar.textContent = "";
    document.body.classList.remove("has-stale");
    document.documentElement.style.removeProperty("--stale-h");
    return;
  }
  bar.textContent = `⚠ ${w.text} · 點此重讀`;
  bar.classList.toggle("severe", w.severe);
  bar.hidden = false;
  document.body.classList.add("has-stale");
  document.documentElement.style.setProperty("--stale-h", `${Math.max(44, bar.offsetHeight)}px`);
}
function mergeSyncObj(a, b, patchSettings = null) {
  const wa = a?.watch || {}, wb = b?.watch || {}, watch = {};
  for (const c of new Set([...Object.keys(wa), ...Object.keys(wb)])) {
    const ea = wa[c], eb = wb[c];
    const pick = ea && (!eb || (ea.at || 0) >= (eb.at || 0)) ? ea : eb;
    if (pick) watch[c] = { on: Boolean(pick.on), at: Number(pick.at) || 0 };
  }
  // settings carry their own time: a watchlist edit on another phone must not bring back an old setting
  const older = (a?.settings_at || 0) <= (b?.settings_at || 0) ? a : b;
  const newer = older === a ? b : a;
  const settings = { ...(older?.settings || {}), ...(newer?.settings || {}), ...(patchSettings || {}) };
  return { kind: SYNC_KIND, v: 1, at: Math.max(Number(a?.at) || 0, Number(b?.at) || 0, Date.now()), settings_at: patchSettings ? Date.now() : Number(newer?.settings_at) || 0, watch, settings };
}
async function initSyncState() {
  if (syncLoaded || !key) return;
  syncLoaded = true;
  const [tok, loc, sh] = await Promise.all([idbGetEnc("gh_tok"), idbGetEnc("sync_local"), idbGetEnc("plan_shares")]);
  if (sh && typeof sh === "object") myShares = sh;
  if (tok && typeof tok === "object" && tok.token && tok.login === GH_OWNER) ghTok = tok;
  if (loc && typeof loc === "object" && loc.kind === SYNC_KIND) {
    syncLocal = { kind: SYNC_KIND, v: 1, at: Number(loc.at) || 0, settings_at: Number(loc.settings_at) || 0, watch: loc.watch || {}, settings: loc.settings || {} };
  }
  try {
    const legacy = localStorage.getItem("nexusWorker");
    if (legacy) {
      if (!syncLocal.settings.worker && /^https:\/\/[^\s]+$/.test(legacy.trim())) {
        syncLocal.settings.worker = legacy.trim();
        syncLocal.at = syncLocal.settings_at = Date.now();
        await idbPutEnc("sync_local", syncLocal);
      }
      localStorage.removeItem("nexusWorker");
    }
  } catch {}
  if (ghTok?.token) syncGist().catch(() => {});
}
async function syncGist(patch = null) {
  if (patch) {
    syncDirty = true;
    syncLocal = mergeSyncObj(syncLocal, {
      kind: SYNC_KIND, v: 1, at: Date.now(),
      watch: patch.watch || {},
      settings: patch.settings || {},
    }, patch.settings || null);
    await idbPutEnc("sync_local", syncLocal);
  }
  if (!ghTok?.token || !key || !keySalt) return { ok: false, localOnly: true };
  if (syncBusy) { syncAgain = true; return { ok: false, busy: true }; }      // the running sync goes round once more
  syncBusy = true; syncDirty = false;
  syncStatus = { ...syncStatus, error: "", msg: "同步中…" };
  if (tab === "more" && seg.more === "set" && !(document.activeElement?.dataset?.shares || ["wk", "gh-pat", "dl"].includes(document.activeElement?.id))) render();
  const headers = { Authorization: `Bearer ${ghTok.token}`, Accept: "application/vnd.github+json" };
  try {
    const lr = await fetch(`${GH_API}/gists?per_page=100`, { cache: "no-store", headers });
    if (!lr.ok) throw new Error(`GitHub 回應 ${lr.status}`);
    const gists = await lr.json();
    const mine = (Array.isArray(gists) ? gists : [])
      .filter((g) => g?.files && Object.prototype.hasOwnProperty.call(g.files, SYNC_FILE))
      .sort((a, b) => (a.updated_at < b.updated_at ? -1 : 1));
    let gistId = null;
    if (mine.length) {
      gistId = mine.at(-1).id;
      const gr = await fetch(`${GH_API}/gists/${encodeURIComponent(gistId)}`, { cache: "no-store", headers });
      if (!gr.ok) throw new Error(`讀取同步檔失敗 (${gr.status})`);
      const gj = await gr.json();
      const content = gj?.files?.[SYNC_FILE]?.content;
      if (content) {
        try {
          const remote = await open(b64ToU8(content).buffer);
          if (remote && remote.kind === SYNC_KIND) {
            syncLocal = mergeSyncObj(remote, syncLocal, patch?.settings || null);
          }
        } catch {}
      }
    }
    syncLocal.at = Date.now();
    await idbPutEnc("sync_local", syncLocal);
    const b64 = u8ToB64(await seal(syncLocal));
    const body = gistId
      ? { files: { [SYNC_FILE]: { content: b64 } } }
      : { description: "NEXUS-Swing encrypted sync", public: false, files: { [SYNC_FILE]: { content: b64 } } };
    const wr = await fetch(gistId ? `${GH_API}/gists/${encodeURIComponent(gistId)}` : `${GH_API}/gists`, {
      method: gistId ? "PATCH" : "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!wr.ok) throw new Error(`寫入同步檔失敗 (${wr.status})`);
    syncStatus = { at: syncLocal.at, error: "", msg: "已與 GitHub Gist 同步" };
    if (!["wk", "gh-pat", "dl", "market-q", "scan-q"].includes(document.activeElement?.id)) render();
    return { ok: true };
  } catch (err) {
    syncDirty = true;                                  // the 90 s refresh tries again
    syncStatus = { ...syncStatus, error: err?.message || "同步失敗", msg: "" };
    if (tab === "more" && seg.more === "set" && !(document.activeElement?.dataset?.shares || ["wk", "gh-pat", "dl"].includes(document.activeElement?.id))) render();
    return { ok: false, error: syncStatus.error };
  } finally {
    syncBusy = false;
    if (syncAgain) { syncAgain = false; syncGist().catch(() => {}); }
  }
}
function isWatched(code) {
  if (!code || code === "TWII" || code === "TXF") return false;
  const loc = syncLocal?.watch?.[code];
  const srv = D?.watch_at?.[code];
  if (loc && (!srv || (loc.at || 0) >= (srv.at || 0))) return Boolean(loc.on);
  if (srv) return Boolean(srv.on);
  return Boolean((D?.watchlist || []).some((x) => x.code === code));
}
function isWatchPending(code) {
  const loc = syncLocal?.watch?.[code];
  if (!loc) return false;
  const srvAt = D?.watch_at?.[code]?.at || 0;
  return (loc.at || 0) > srvAt;
}
function effectiveWatchlist() {
  const byCode = new Map();
  for (const x of D?.watchlist || []) byCode.set(x.code, { ...x });
  for (const [c, loc] of Object.entries(syncLocal?.watch || {})) {
    const srvAt = D?.watch_at?.[c]?.at || 0;
    if ((loc.at || 0) >= srvAt) {
      if (loc.on) {
        if (!byCode.has(c)) {
          const meta = NAMES_ALL?.[c];
          const sr = SCAN?.rows?.find((r) => r.code === c) || D?.scan?.picks?.find((r) => r.code === c);
          byCode.set(c, {
            code: c,
            name: stockName(c),
            market: "",
            cats: sr?.cats || (meta?.[1] ? [meta[1]] : []),
            ret5: sr?.ret5 ?? null,
            ret20: sr?.ret20 ?? null,
            score: sr?.score ?? null,
            restricted: null,
          });
        }
      } else {
        byCode.delete(c);
      }
    }
  }
  return [...byCode.values()];
}
async function toggleWatch(code) {
  if (!code || code === "TWII" || code === "TXF") return;
  const nextOn = !isWatched(code);
  const at = Date.now();
  const patch = { watch: { [code]: { on: nextOn, at } } };
  syncLocal = mergeSyncObj(syncLocal, { kind: SYNC_KIND, v: 1, at, watch: patch.watch, settings: {} });
  await idbPutEnc("sync_local", syncLocal);
  document.querySelectorAll(`[data-watch="${CSS.escape(code)}"]`).forEach((btn) => {
    btn.classList.toggle("on", nextOn);
    btn.textContent = nextOn ? "已追蹤" : "+ 追蹤";
  });
  if (tab === "pick" && seg.pick === "watch" && !$("#stock").open) render();
  if (tab === "net") paintWatchBar();
  if ($("#market-res") && marketQuery.trim()) $("#market-res").innerHTML = marketSearchHTML();
  syncGist(patch).catch(() => {});
}
async function ghLogin(rawPat) {
  const pat = String(rawPat || "").trim();
  const msgEl = $("#gh-msg");
  if (!pat) { if (msgEl) { msgEl.textContent = "請輸入 GitHub Token。"; msgEl.className = "sync-msg warn"; } return; }
  if (msgEl) { msgEl.textContent = "驗證中…"; msgEl.className = "sync-msg"; }
  try {
    const r = await fetch(`${GH_API}/user`, {
      cache: "no-store",
      headers: { Authorization: `Bearer ${pat}`, Accept: "application/vnd.github+json" },
    });
    if (!r.ok) {
      if (msgEl) { msgEl.textContent = `驗證失敗（HTTP ${r.status}），請確認 Token 是否有效。`; msgEl.className = "sync-msg warn"; }
      return;
    }
    const u = await r.json();
    if (u?.login !== GH_OWNER) {
      if (msgEl) { msgEl.textContent = "帳號不符，僅允許擁有者帳號登入。"; msgEl.className = "sync-msg warn"; }
      return;
    }
    ghTok = { token: pat, login: u.login };
    await idbPutEnc("gh_tok", ghTok);
    syncStatus = { at: 0, error: "", msg: "登入成功，正在同步…" };
    render();
    await syncGist();
  } catch {
    if (msgEl) { msgEl.textContent = "網路錯誤，無法連線至 GitHub。"; msgEl.className = "sync-msg warn"; }
  }
}
async function ghLogout() {
  ghTok = null;
  await idbDel("gh_tok");
  syncStatus = { at: 0, error: "", msg: "已中斷 GitHub 連線" };
  render();
}

let offline = false, lastDashErr = "";
const store = () => (self.caches ? caches.open("nexus-app-data").catch(() => null) : null);
async function fetchRaw(name) {
  const urls = gh ? [
    [`https://api.github.com/repos/${gh.owner}/${gh.repo}/contents/${name}.enc?ref=nexus-state`, { headers: { Accept: "application/vnd.github.raw+json" } }],
    [`https://raw.githubusercontent.com/${gh.owner}/${gh.repo}/nexus-state/${name}.enc`, {}],
  ] : [[`data/${name}.enc`, {}], [`data/${name}.json`, {}]];
  if (gh && name !== "dashboard") urls.reverse();
  let errReason = "";
  for (const [u, o] of urls) {
    try {
      const r = await fetch(u, { cache: "no-store", ...o });
      if (r.ok) {
        const enc = u.includes(".enc"), buf = await r.arrayBuffer();
        if (name === "dashboard") { offline = false; lastDashErr = ""; }
        if (enc) (await store())?.put(`data-${name}`, new Response(buf.slice(0))).catch(() => {});
        return { enc, buf };
      }
      if (r.status === 403 || r.status === 429) errReason = `GitHub 限流（${r.status}），請稍後再試`;
      else if (r.status === 404) errReason = errReason || "找不到資料檔（404），請確認雲端引擎已完成第一次執行";
      else errReason = errReason || `伺服器回應錯誤（HTTP ${r.status}）`;
    } catch {
      errReason = errReason || (navigator.onLine === false ? "目前離線，無法連線取得資料" : "網路連線失敗，請檢查連線後重試");
    }
  }
  const old = await (await store())?.match(`data-${name}`);
  if (name === "dashboard") {
    lastDashErr = errReason || "無法取得最新資料";
    if (old) {
      offline = true;
      if (D && $("#state")) $("#state").textContent = `離線 · 資料 ${D.updated.slice(5, 16)}`;
    }
  }
  return old ? { enc: true, buf: await old.arrayBuffer() } : null;
}
async function load(name) {
  const r = await fetchRaw(name);
  if (!r) return null;
  if (!r.enc) return JSON.parse(new TextDecoder().decode(r.buf));
  const salt = new Uint8Array(r.buf).slice(3, 19);
  if (!key) {
    const s = await idb("readonly", (t) => t.get("key"));
    if (s?.key && Array.isArray(s.key.usages) && s.key.usages.includes("encrypt")) {
      key = s.key; keySalt = s.salt;
      await initSyncState();
    }
  }
  if (key && keySalt === hex(salt)) { try { return await open(r.buf); } catch {} }
  if (name === "dashboard") lock(r.buf, salt);
  return null;
}
function lock(buf, salt) {
  if ($("#pw")) return;
  clearTimeout(dashTimeout);
  leaveNet(); document.body.classList.add("full");
  $("#main").innerHTML = `<form class="lock"><h1>解鎖 NEXUS</h1><p class="dim">請輸入與 GitHub 上設定相同的 NEXUS_PASSPHRASE。建議先加到主畫面，再從主畫面打開解鎖（iPhone 的 Safari 與主畫面儲存分開，久未使用也可能需重新解鎖）。</p><input id="pw" type="password" autocomplete="current-password" aria-label="密碼" placeholder="輸入密碼" required><button class="btn main">解鎖進入</button><span id="pwe" class="warn" role="alert"></span></form>`;
  $(".lock").onsubmit = async (e) => {
    e.preventDefault(); $("#pwe").textContent = "解密中…";
    try {
      const k = await derive($("#pw").value, salt); D = await open(buf, k);
      key = k; keySalt = hex(salt); await idb("readwrite", (t) => t.put({ key: k, salt: keySalt }, "key"));
      dashLoad = { state: "ready", reason: "" };
      syncLoaded = false;
      await initSyncState();
      document.body.classList.remove("full"); $("#main").innerHTML = ""; render();
    } catch { $("#pwe").textContent = "密碼不正確，請再試一次。"; }
  };
}

/* ---------- UI helpers ---------- */
function mergedGraph() {
  const clusters = {};
  const extraClusters = D?.graph?.clusters || {};
  const graphCodes = new Set();
  for (const m of Object.values(extraClusters)) {
    if (m && typeof m === "object") for (const c of Object.keys(m)) graphCodes.add(c);
  }
  for (const [g, m] of Object.entries(NET.clusters)) {
    const kept = {};
    for (const [c, n] of Object.entries(m)) if (!graphCodes.has(c)) kept[c] = n;
    if (Object.keys(kept).length) clusters[g] = kept;
  }
  for (const [g, m] of Object.entries(extraClusters)) {
    if (!m || typeof m !== "object") continue;
    clusters[g] = { ...(clusters[g] || {}), ...m };
  }
  const clusterOf = {};
  const names = { ...NAMES };
  for (const [g, m] of Object.entries(clusters)) {
    for (const [c, n] of Object.entries(m)) {
      clusterOf[c] = g;
      names[c] = n;
    }
  }
  const edgeMap = new Map();
  const edges = [];
  for (const e of NET.edges) {
    const rec = [e[0], e[1], e[2] ?? 0.7, e[3] || "", e[4] || ""];
    edgeMap.set(`${rec[0]}->${rec[1]}`, rec);
    edges.push(rec);
  }
  for (const l of D?.graph?.links || []) {
    if (!l?.from || !l?.to) continue;
    const k = `${l.from}->${l.to}`;
    const prev = edgeMap.get(k);
    if (prev) {
      if (l.kind) prev[3] = l.kind;
      if (l.note) prev[4] = l.note;
    } else {
      const rec = [l.from, l.to, 0.75, l.kind || "", l.note || ""];
      edgeMap.set(k, rec);
      edges.push(rec);
    }
  }
  return { clusters, clusterOf, names, edges };
}

const empty = (t) => `<p class="empty">${t}</p>`;
const stockName = (c) => NAMES[c]
  || mergedGraph().names[c]
  || NAMES_ALL?.[c]?.[0]
  || D?.watchlist?.find((r) => r.code === c)?.name
  || SCAN?.rows?.find((r) => r.code === c)?.name
  || D?.scan?.picks?.find((r) => r.code === c)?.name
  || INFO?.listed?.[c]?.[0]
  || D?.quotes?.[c]?.name
  || c;
const chg = (c) => { const q = D?.quotes?.[c]; return q && q.prev ? q.price / q.prev - 1 : null; };
const tabs = (o) => `<div class="tabs" role="tablist">${Object.entries(o).map(([k, v]) => `<button role="tab" aria-selected="${k === seg[tab]}" data-seg="${k}">${v}</button>`).join("")}</div>`;
const legend = (names) => `<div class="legend">${names.map((n, i) => `<span><i style="background:${LINE[i]}"></i>${n}</span>`).join("")}</div>`;
const list = (o) => `<dl>${o.map(([k, v, c]) => `<div><dt>${k}</dt><dd class="${c || ""}">${v}</dd></div>`).join("")}</dl>`;
const two = (a, b = "", c = "") => `${a}<small class="${c}">${b}</small>`;
const pill = (v, text) => `<span class="pill ${v > 0 ? "up" : v < 0 ? "down" : "flat"}">${text}</span>`;
const stockCell = (code, name, sub) => `<span class="cell-top">${esc(name)}</span><small>${esc(sub)}</small>`;
const table = (head, rows, foot) => {
  const hasClickable = rows.some((r) => r[0]);
  if (!hasClickable) {
    return `<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map(([, ...td]) =>
      `<tr>${td.map((t) => `<td>${t}</td>`).join("")}</tr>`).join("")}</tbody>${foot ? `<tfoot><tr>${foot.map((t) => `<td>${t}</td>`).join("")}</tr></tfoot>` : ""}</table>`;
  }
  const cols = head.length === 3 ? "minmax(0,1.4fr) repeat(2,minmax(0,1fr))" : `minmax(0,1.35fr) repeat(${Math.max(1, head.length - 1)},minmax(0,1fr))`;
  return `<div class="tbl" style="--cols:${cols}" role="table">
    <div class="tbl-h" role="row">${head.map((h) => `<span role="columnheader">${h}</span>`).join("")}</div>
    ${rows.map(([code, ...td]) => code
      ? `<button type="button" class="trow" data-code="${esc(code)}">${td.map((t) => `<span>${t}</span>`).join("")}</button>`
      : `<div class="trow" role="row">${td.map((t) => `<span role="cell">${t}</span>`).join("")}</div>`).join("")}
    ${foot ? `<div class="tbl-f" role="row">${foot.map((t) => `<span>${t}</span>`).join("")}</div>` : ""}
  </div>`;
};

const mk = (el, o = {}) => {
  const dark = Boolean(self.matchMedia?.("(prefers-color-scheme: dark)").matches);
  const c = LightweightCharts.createChart(el, {
    autoSize: true,
    layout: { background: { color: "transparent" }, textColor: dark ? "#94a3b8" : "#64748b", fontSize: 11.5, fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", "Noto Sans TC", sans-serif', attributionLogo: false },
    grid: { vertLines: { color: dark ? "rgba(148,163,184,0.09)" : "rgba(15,23,42,0.045)" }, horzLines: { color: dark ? "rgba(148,163,184,0.09)" : "rgba(15,23,42,0.045)" } },
    crosshair: { mode: 0, vertLine: { color: dark ? "rgba(147,197,253,0.45)" : "rgba(30,58,95,0.35)", labelBackgroundColor: dark ? "#1e3a5f" : "#1e3a5f" }, horzLine: { color: dark ? "rgba(147,197,253,0.45)" : "rgba(30,58,95,0.35)", labelBackgroundColor: dark ? "#1e3a5f" : "#1e3a5f" } },
    rightPriceScale: { borderColor: dark ? "rgba(148,163,184,0.16)" : "rgba(15,23,42,0.08)" },
    timeScale: { borderColor: dark ? "rgba(148,163,184,0.16)" : "rgba(15,23,42,0.08)", ...o },
    localization: { locale: "zh-TW", dateFormat: "yyyy-MM-dd" },
  });
  charts.push(c); return c;
};
function lines(el, dates, series) {
  const c = mk(el);
  c.applyOptions({ handleScroll: false, handleScale: false });
  series.forEach((v, i) => c.addLineSeries({ color: LINE[i], lineWidth: i ? 1.5 : 2.2, priceLineVisible: false, lastValueVisible: false, priceFormat: { type: "custom", formatter: (x) => pct(x, 1) } })
    .setData(dates.map((d, k) => ({ time: d, value: v[k] - 1 })).filter((p) => Number.isFinite(p.value))));
  c.timeScale().fitContent();
}

const ELEC_CLUSTERS = new Set(["晶圓代工", "IC設計", "封測", "半導體設備", "記憶體", "AI伺服器", "散熱機殼", "PCB載板", "網通光通訊", "蘋果光學", "面板"]);

async function ensureNames() {
  if (NAMES_ALL) return NAMES_ALL;
  if (!namesPromise) {
    namesPromise = load("names").then((res) => {
      namesTried = true;
      if (res && typeof res === "object") NAMES_ALL = res;
      if ($("#market-res") && marketQuery.trim()) $("#market-res").innerHTML = marketSearchHTML();
      return NAMES_ALL;
    }).catch(() => { namesTried = true; return null; });
  }
  return namesPromise;
}

function marketSearchHTML() {
  const q = marketQuery.trim().toLowerCase();
  if (!q) return "";
  if (!NAMES_ALL && !namesTried) {
    return `<div class="msearch-list"><div class="msearch-empty">載入全市場代號清單中…</div></div>`;
  }
  const source = NAMES_ALL || Object.fromEntries(
    Object.entries(mergedGraph().names)
      .filter(([c]) => !NET.anchors[c] && c !== "t00")
      .map(([c, n]) => [c, [n, mergedGraph().clusterOf[c] || "", D?.quotes?.[c]?.price ?? null, chg(c)]])
  );
  const hits = [];
  for (const [code, arr] of Object.entries(source)) {
    if (!Array.isArray(arr)) continue;
    const [name, cat, close, ret] = arr;
    const cl = code.toLowerCase(), nl = String(name || "").toLowerCase();
    if (!cl.includes(q) && !nl.includes(q)) continue;
    const rank = cl === q ? 0 : cl.startsWith(q) ? 1 : nl.startsWith(q) ? 2 : cl.includes(q) ? 3 : 4;
    hits.push({ code, name: name || code, cat: cat || "", close, ret, rank });
  }
  hits.sort((a, b) => a.rank - b.rank || (a.code < b.code ? -1 : 1));
  const top = hits.slice(0, 30);
  if (!top.length) return `<div class="msearch-list"><div class="msearch-empty">找不到符合「${esc(marketQuery.trim())}」的股票</div></div>`;
  return `<div class="msearch-list">${top.map((x) => {
    const w = isWatched(x.code);
    return `<div class="msearch-row">
      <button class="msearch-main" data-code="${esc(x.code)}">
        <span class="msearch-id">
          <span class="msearch-id-top"><b>${esc(x.name)}</b><span class="code">${esc(x.code)}</span>${x.cat ? `<span class="pill tag">${esc(x.cat)}</span>` : ""}</span>
        </span>
        <span class="msearch-price">
          <b>${px(x.close)}</b>
          ${x.ret != null ? `<small class="${cls(x.ret)}">${pct(x.ret, 1)}</small>` : `<small class="dim">—</small>`}
        </span>
      </button>
      <button class="watch-btn${w ? " on" : ""}" data-watch="${esc(x.code)}">${w ? "已追蹤" : "+ 追蹤"}</button>
    </div>`;
  }).join("")}</div>`;
}

async function ensureScan() {
  if (SCAN || scanTried) return;
  scanTried = true;
  const s = await load("scan");
  if (s && Array.isArray(s.rows)) {
    SCAN = s;
    for (const r of s.rows) if (!NAMES[r.code]) NAMES[r.code] = r.name;
    if (tab === "pick" && seg.pick === "scan") render();
  }
}

async function ensureInfo() {
  if (INFO) return INFO;
  if (!infoPromise) {
    infoPromise = load("info").then((res) => {
      if (res) {
        INFO = res;
        if (res.listed) {
          for (const [c, v] of Object.entries(res.listed)) {
            if (!NAMES[c] && Array.isArray(v) && v[0]) NAMES[c] = v[0];
          }
        }
      }
      return INFO;
    }).catch(() => null);
  }
  return infoPromise;
}

function getChips(code) {
  const d = D?.chips?.[code];
  if (d) return d.institutional || (d.total != null || d.foreign != null ? d : null);
  const i = INFO?.chips?.[code];
  if (i) return i.institutional || (i.total != null || i.foreign != null ? i : null);
  return null;
}

function getMargin(code) {
  return D?.chips?.[code]?.margin || INFO?.margin?.[code] || null;
}

function getWhale(code) {
  return D?.chips?.[code]?.whale || INFO?.whale?.[code] || null;
}

function getFund(code) {
  return D?.fundamentals?.[code] || INFO?.fundamentals?.[code] || null;
}

function marketBarHTML() {
  const twii = D?.quotes?.TWII;
  const txf = D?.quotes?.TXF;
  const night = D?.index_night;
  if (!twii && !txf && night == null) return "";
  const tiles = [];
  if (twii) {
    const r = twii.prev ? twii.price / twii.prev - 1 : null;
    const diff = twii.prev != null ? twii.price - twii.prev : null;
    tiles.push(`<button class="mkt-tile" data-code="TWII">
      <span class="mkt-tile-h"><b>加權指數</b><span>TWII</span></span>
      <span class="mkt-tile-v"><strong class="${cls(r)}">${px(twii.price)}</strong>${r != null ? pill(r, pct(r, 2)) : ""}</span>
      <span class="mkt-tile-sub"><span>${diff != null ? `${diff > 0 ? "+" : ""}${px(diff)}` : "—"}</span><span>${esc(twii.date || "")}</span></span>
    </button>`);
  }
  if (txf) {
    const r = txf.prev ? txf.price / txf.prev - 1 : null;
    tiles.push(`<button class="mkt-tile" data-code="TXF">
      <span class="mkt-tile-h"><b>台指期</b><span>每日收盤，非即時</span></span>
      <span class="mkt-tile-v"><strong class="${cls(r)}">${px(txf.price)}</strong>${r != null ? pill(r, pct(r, 2)) : ""}</span>
      <span class="mkt-tile-sub"><span>${txf.volume != null ? n0(txf.volume) + " 口" : "—"}</span><span>${esc(txf.date || "")}</span></span>
    </button>`);
  }
  if (night != null) {
    const diff = txf?.price != null ? night - txf.price : null;
    const r = txf?.price ? diff / txf.price : null;
    tiles.push(`<div class="mkt-tile">
      <span class="mkt-tile-h"><b>台指夜盤</b><span>收盤</span></span>
      <span class="mkt-tile-v"><strong class="${cls(diff)}">${px(night)}</strong>${r != null ? pill(r, pct(r, 2)) : ""}</span>
      <span class="mkt-tile-sub"><span>${diff != null ? `較日盤 ${diff > 0 ? "+" : ""}${px(diff)}` : "今晨夜盤收盤"}</span><span>TXF</span></span>
    </div>`);
  }
  return `<div class="mkt-bar">${tiles.join("")}</div>`;
}

function dayRiskHTML() {
  const r = D?.day_risk;
  if (!r) return "";
  const want = syncLocal?.settings?.day_loss, waiting = want && want.amount !== (r.auto ? null : r.limit) && want.at > Date.parse((D.updated || "").replace(" ", "T") + "+08:00");
  return `<section class="card">
    <div class="hero-label"><h2>單日停損上限</h2><span class="pill ${r.halted ? "down" : "tag"}">${r.halted ? "今日已停止" : r.auto ? "自動" : "自訂"}</span></div>
    ${list([["今天最多虧", n0(r.limit) + " 元"], ["每筆約冒", n0(r.per_trade) + " 元"], ["今日損益（含出場成本）", sg(r.today), cls(r.today)], ["進場決策", esc(r.decider)]])}
    <p class="dim" style="margin:10px 0 4px">小提醒：也可直接在 Telegram 傳送 <code>/risk 3000</code> 快速調整。</p>
    ${ghTok ? `<input id="dl" style="margin-top:6px" type="number" inputmode="numeric" min="${r.min}" max="${r.max}" step="100" aria-label="單日停損上限金額" placeholder="${n0(r.min)}–${n0(r.max)} 元">
    <div class="row-actions"><button class="btn main sm" id="dl-save">儲存金額</button><button class="btn sm" id="dl-auto">恢復自動</button></div>
    <p id="dl-msg" class="sync-msg">${waiting ? "已送出，等待引擎套用（約 1–2 分鐘）" : ""}</p>` : `<p class="dim">或到「更多 → 設定」登入 GitHub 後在這裡修改。</p>`}
    <p class="dim" style="margin-bottom:0">達上限就全部平倉並停止。跳空或無法成交時，實際虧損仍可能超過。</p>
  </section>`;
}

// Price plans: limit, stop, target, and the money at stake for the owner's own share count (blank = the system's).
const PLAN_KIND = { day: "當沖", short: "短線", medium: "中線", long: "長線" };
let myShares = {};
const planMoney = (code, r) => {
  const n = myShares[code] || r.shares;
  return n ? `<b>${n0(n)} 股</b> · 約 ${n0(n * r.limit)} 元<br><span class="up">賺 +${n0(r.win * n)}</span> <span class="down">賠 −${n0(r.loss * n)}</span>${r.kind === "day" && n % 1000 ? `<br><span class="warn">當沖只能買賣整張</span>` : ""}` : "資金太小，系統不會買";
};
function planCardsHTML(title, sub, stocks, note, collapsible = false, foldPrefix = "") {
  const l = stocks.filter((x) => x.plans?.length);
  if (!l.length) return "";
  const inner = (x) => `<div class="plan">
      <div class="plan-h"><button type="button" class="plan-n" data-code="${esc(x.code)}"><b>${esc(x.name || stockName(x.code))}</b><small>${esc(x.code)}${x.close ? " · 收盤 " + px(x.close) : ""}${x.why ? " · " + esc(x.why) : ""}</small></button>
        <input type="number" inputmode="numeric" min="1" max="10000000" step="1" data-shares="${esc(x.code)}" value="${myShares[x.code] || ""}" placeholder="系統股數" aria-label="${esc(x.name || x.code)} 自訂股數"></div>
      ${x.veto ? `<p class="warn">${esc(x.veto)}，不買</p>` : ""}
      ${(x.news || []).map((t) => `<p class="dim plan-t">📰 ${esc(t)}</p>`).join("")}
      ${x.plans.map((r, i) => `<div class="plan-r"><div class="plan-k">${r.kind ? PLAN_KIND[r.kind] + (r.kind === "day" ? (r.side > 0 ? "做多" : "放空") : "") : "計畫"}<small>${r.rr} 倍${r.over && !myShares[x.code] ? "<br>超過單筆上限" : ""}</small></div>
        <dl><div><dt>限價</dt><dd>${px(r.limit)}</dd></div><div><dt>停損</dt><dd>${px(r.stop)}</dd></div><div><dt>目標</dt><dd>${px(r.target)}</dd></div></dl>
        <p data-money="${esc(x.code)}:${i}">${planMoney(x.code, r)}</p>${oddsLine(r.odds)}</div>`).join("")}
    </div>`;
  const body = collapsible
    ? l.map((x) => {
        const r0 = x.plans[0], dir = r0.side < 0 ? "放空" : "做多", fk = `${foldPrefix}:${x.code}`;
        return `<details class="plan-fold" data-fold="${esc(fk)}"${openFolds.has(fk) ? " open" : ""}>
          <summary class="plan-sum">
            <span class="plan-sum-l"><b>${esc(x.name || stockName(x.code))}</b><span class="dim">${esc(x.code)}</span><span class="pill ${r0.side < 0 ? "down" : "up"}">${dir}</span></span>
            <span class="plan-sum-r"><span>限價 <b>${px(r0.limit)}</b></span><span class="plan-chev" aria-hidden="true">▾</span></span>
          </summary>
          ${inner(x)}
        </details>`;
      }).join("")
    : l.map(inner).join("");
  return `<section class="card flush">
    <div class="card-h"><h2>${title}</h2><span class="sub">${esc(sub)}</span></div>
    ${body}
    <p class="dim plan-f">右上角可填自己的股數，清空就用系統股數。盈虧已扣手續費、稅與滑價。${note}</p>
  </section>`;
}
// Replayed odds of the plan as a resting limit order (engine: nexus/replay.py). Average is per share.
const oddsLine = (o) => !o?.filled ? "" : `<p class="odds"><b>回放</b> 成交 ${pct0(o.fill)} · 停利 ${pct0(o.target)} · 停損 ${pct0(o.stop)}<br>平均每張 <span class="${cls(o.avg)}">${sg(Math.round(o.avg * 1000))}</span> 元${o.past?.filled ? `，過去實際 ${o.past.filled} 次平均 <span class="${cls(o.past.avg)}">${sg(Math.round(o.past.avg * 1000))}</span>` : ""}</p>`;
const pct0 = (v) => Math.round(v * 100) + "%";
const planSource = {};
function planBlock(id, title, sub, stocks, note = "", collapsible = false) { for (const x of stocks) planSource[x.code + "@" + id] = x; return planCardsHTML(title, sub, stocks, note, collapsible, id).replaceAll('data-money="', `data-money="${id}|`); }
function repriceShares(code) {
  document.querySelectorAll("[data-money]").forEach((el) => {
    const [id, rest] = el.dataset.money.split("|"), [c, i] = rest.split(":");
    if (c === code) el.innerHTML = planMoney(c, planSource[c + "@" + id].plans[i]);
  });
}

// Overnight narrowing (engine: nexus/pick.py): what the markets did since the close, and which stocks remain.
function dayPickHTML(p) {
  if (!p.at) return "";
  const name = (c) => (D.daytrade_watch || []).find((x) => x.code === c)?.name || (p.dropped || []).find((x) => x.code === c)?.name || stockName(c);
  const mk = Object.entries(p.market || {});
  return `<section class="card">
    <div class="hero-label"><h2>當沖篩選</h2><span class="pill ${p.final ? "up" : "tag"}">${p.final ? "已定案" : "篩選中"} ${esc(p.at)}</span></div>
    ${mk.length ? `<div class="mk-row">${mk.map(([k, v]) => `<span>${esc(k)} <b class="${cls(v)}">${pct(v)}</b></span>`).join("")}</div>` : `<p class="dim">收盤後的行情還沒抓到。</p>`}
    ${p.final ? "" : `<p class="dim">目前領先：${(p.codes || []).map((c) => esc(name(c))).join("、") || "沒有股票達標"}</p>`}
    ${p.dropped?.length && p.final ? `<p class="dim">剔除：${p.dropped.map((x) => esc(x.name)).join("、")}</p>` : ""}
    ${p.us_news?.length ? `<details data-fold="us-news"${openFolds.has("us-news") ? " open" : ""}><summary>美國消息</summary>${p.us_news.map((t) => `<p class="dim">${esc(t)}</p>`).join("")}</details>` : ""}
    ${p.news_ok === false ? `<p class="warn">新聞抓取失敗，這次只看行情。</p>` : ""}
    <p class="dim" style="margin-bottom:0">晚上每 90 分鐘看一次新聞、台指夜盤與美股，08:30 前定案。近 120 天檢查，這樣縮減沒有提高平均報酬，用途是聚焦。</p>
  </section>`;
}

function dayPlanHTML() {
  const l = (D?.daytrade_watch || []).map((x) => ({ ...x, plans: (x.plan || []).map((r) => (r.kind ? r : { ...r, kind: "day", win: r.win / 1000, loss: r.loss / 1000, shares: 1000 })) }));
  const p = D?.day_pick || {};
  return dayPickHTML(p) + planBlock("day", p.final ? "今日當沖名單" : "當沖初篩名單", p.final ? `定案 ${l.length} 檔 · 點列展開` : `${l.length} 檔，開盤前最多留 6 檔 · 點列展開`, l, "回放是用最近約 60 天走勢重播「直接掛限價」1 萬次，平均為負代表這樣掛不划算。這是參考，不是預掛單；實際等盤中型態成立才進場，停損停利會重算。", true);
}

function multiHTML() {
  const m = D.multi;
  if (!m?.asof) return "";
  const l = (m.picks || []).map((x) => ({ ...x, plans: x.plan ? [x.plan] : [] }));
  return `<section class="card"><p class="lead">APEX 長短線模擬</p><p class="dim" style="margin-bottom:0">短線 2–10 天、中線 2–12 週、長線 3 個月以上。只做多，隔天股價到限價才買。近四年回測輸給 0050，僅供觀察。</p></section>`
    + (planBlock("multi", "明日候選與價位", `依 ${m.asof} 收盤`, l, "移動停利啟動後，中長線可能超過目標價才賣。") || `<section class="card">${empty("今天沒有股票通過條件，保留現金。")}</section>`)
    + (m.shorts?.length ? `<section class="card flush"><div class="card-h"><h2>空方觀察</h2><span class="sub">只提醒，不放空</span></div>${table(["股票", "型態", "空方評分"], m.shorts.map((x) => [x.code, stockCell(x.code, x.name, x.code), esc(x.why), Math.round(x.score)]))}</section>` : "");
}

async function saveDayLoss(raw) {
  const r = D?.day_risk, v = raw === null ? null : Number(raw), msg = (t) => { if ($("#dl-msg")) $("#dl-msg").textContent = t; };
  if (!r || (v !== null && (!Number.isInteger(v) || v < r.min || v > r.max))) return msg(`請輸入 ${n0(r?.min)}–${n0(r?.max)} 的整數`);
  document.activeElement?.blur();
  const res = await syncGist({ settings: { day_loss: { amount: v, at: Date.now() } } });
  render();
  msg(syncStatus.error ? "同步失敗，稍後會重試：" + syncStatus.error : res?.localOnly ? "尚未登入，沒有送出" : "已送出，等待引擎套用（約 1–2 分鐘）");
}

function daytradeWatchHTML() {
  const listWatch = D?.daytrade_watch;
  if (!Array.isArray(listWatch) || !listWatch.length) return "";
  const stPill = (st) => {
    const s = String(st || "—");
    if (s.includes("型態成立") || s.includes("持有中")) return `<span class="pill up">${esc(s)}</span>`;
    return `<span class="pill flat">${esc(s)}</span>`;
  };
  return `<section class="card flush">
    <div class="card-h"><h2>盤中候選即時狀態</h2><span class="sub">${listWatch.length} 檔</span></div>
    ${table(["股票", "狀態", "區間高 / 均價", "量能倍數"], listWatch.map((x) => [
      x.code,
      stockCell(x.code, x.name || stockName(x.code), x.code),
      stPill(x.status),
      two(x.range_high != null ? px(x.range_high) : "—", x.vwap != null ? "均 " + px(x.vwap) : "—"),
      two(x.pace != null ? `${Number(x.pace).toFixed(1)}x` : "—", x.need_pace != null ? `門檻 ${Number(x.need_pace).toFixed(1)}x` : ""),
    ]))}
  </section>`;
}

function stopDist(x) {
  if (!x || !x.price || !x.stop) return null;
  return x.side === -1 ? (x.stop - x.price) / x.price : (x.price - x.stop) / x.price;
}

function accountCard(label, a, pos, noteText, extraMeta = "") {
  const s = a.stats, gain = a.equity - a.initial;
  const val = pos.reduce((t, x) => t + x.shares * (x.side === -1 ? 2 * x.entry - x.price : x.price), 0);
  const cost = pos.reduce((t, x) => t + x.cost, 0), pnl = pos.reduce((t, x) => t + x.pnl, 0);
  const pctStock = a.equity > 0 ? Math.min(100, (val / a.equity) * 100) : 0;
  return `${noteText ? `<p class="note">${noteText}</p>` : ""}
    <section class="card" aria-live="polite">
      <div class="hero-label"><span>${esc(label)}</span><span>本金 NT$ ${n0(a.initial)}${extraMeta ? " · " + esc(extraMeta) : ""}</span></div>
      <div class="hero-val" data-live="acct-eq"><span>NT$</span>${n0(a.equity)}</div>
      <div class="hero-row">
        <span>累計 <span data-live="acct-gain">${pill(gain, `${sg(gain)} (${pct(gain / a.initial)})`)}</span></span>
        <span>今日 <span data-live="acct-today">${pill(a.today, sg(a.today))}</span></span>
      </div>
      <div class="split" aria-hidden="true"><i style="width:${pctStock}%"></i></div>
      <p class="ends"><span>持股水位 <b>${n0(val)}</b>（${pctStock.toFixed(0)}%）</span><span>可用現金 <b>${n0(a.cash)}</b></span></p>
      <div class="kpi-grid">
        <div class="kpi"><span>已平倉</span><b>${s.n} 筆</b></div>
        <div class="kpi"><span>勝率</span><b>${s.n ? (s.win_rate * 100).toFixed(0) + "%" : "尚無"}</b></div>
        <div class="kpi"><span>獲利因子</span><b>${s.pf ?? "尚無"}</b></div>
        <div class="kpi"><span>目前回撤</span><b class="${a.drawdown > 0.05 ? "down" : ""}">${(a.drawdown * 100).toFixed(1)}%</b></div>
      </div>
    </section>
    <section class="card flush">
      <div class="card-h"><h2>目前持股</h2><span class="sub">${pos.length} 檔 · T+2 未交割 ${sg(a.unsettled)}</span></div>
      ${pos.length ? table(["股票", "股數 / 投入", "現價 / 停損", "損益"], pos.map((x) => {
        const d = stopDist(x);
        const near = d != null && d < 0.02;
        const stopSub = x.stop
          ? `停損 ${px(x.stop)}${d != null ? ` · 距停損 ${d >= 0 ? "−" : "已破 "}${(Math.abs(d) * 100).toFixed(1)}%` : ""}`
          : "無停損價";
        const nm = x.side === -1 && !String(x.name || "").includes("（空）") ? `${x.name}（空）` : x.name;
        return [
          x.code,
          stockCell(x.code, nm, x.exit ? "等待賣出" : `${x.code} · 均 ${px(x.entry)}`),
          two(n0(x.shares) + " 股", "投入 " + n0(x.cost)),
          `<span data-pos-price="${esc(x.code)}">${two(px(x.price), stopSub, near ? "stop-near" : "")}</span>`,
          `<span data-pos-pnl="${esc(x.code)}">${two(pill(x.pnl, sg(x.pnl)), pct(x.pnl / x.cost), cls(x.pnl))}</span>`,
        ];
      }),
        ["合計", n0(cost), "", `<span class="${cls(pnl)}">${sg(pnl)}</span>`]) : empty("目前沒有持股。")}
      ${pos.length && Math.round(val - cost - pnl) > 0 ? `<p class="dim" style="padding:0 18px 14px;margin:0">持股損益已先扣掉賣出時的手續費與稅（約 ${n0(val - cost - pnl)} 元），上方的累計還沒扣，所以兩個數字會不同。</p>` : ""}
    </section>
    ${a.curve?.length > 1 ? `<section class="card"><div class="hero-label"><h2>淨值曲線 vs 0050</h2></div>${legend([label, "0050"])}<div id="eq" class="eq"></div></section>` : ""}`;
}

function todayOverviewHTML() {
  const sumToday = (D.accounts?.swing?.today || 0)
    + (D.accounts?.daytrade?.today || 0)
    + (D.scan?.account?.today || 0)
    + (D.multi?.account?.today || 0);
  const allPos = [
    ...(D.positions || []),
    ...(D.scan?.positions || []),
    ...(D.multi?.positions || []),
  ];
  const alerts = [];
  const hw = healthWarning();
  if (hw) alerts.push({ sys: hw.text });
  if (D.stopped) alerts.push("已停機，不會送出委託（Telegram 傳 /resume 恢復）");
  else if (D.paused) alerts.push("暫停買進中，既有持股停損照常");
  if (D.blocked) alerts.push(`目前不買進：${D.blocked}`);
  for (const x of allPos) {
    const d = stopDist(x);
    if (d != null && d < 0.02) {
      const nm = x.side === -1 && !String(x.name || "").includes("（空）") ? `${x.name}（空）` : x.name;
      alerts.push(`${nm}（${x.code}）距停損 ${d >= 0 ? "−" : "已破 "}${(Math.abs(d) * 100).toFixed(1)}%`);
    }
  }
  let nextHTML = "";
  if (D.next?.at && D.next?.what) {
    const nextMs = Date.parse(String(D.next.at).replace(" ", "T") + "+08:00");
    if (Number.isFinite(nextMs) && nextMs > Date.now()) {
      nextHTML = `<div class="today-next"><span>下一個時間點</span><b>${esc(D.next.at.slice(5, 16))} · ${esc(D.next.what)}</b></div>`;
    }
  }
  return `<section class="card today-card" aria-live="polite">
    <div class="today-top">
      <div>
        <small>今天（四帳戶合計）</small>
        <div class="today-pnl ${cls(sumToday)}" data-live="today-sum">${sg(sumToday)} 元</div>
      </div>
      <div class="today-meta">
        <span>總持股 <b data-live="today-pos">${allPos.length} 檔</b></span>
        <span>${alerts.length ? `<span class="pill warn-tag">${alerts.length} 項提醒</span>` : `<span class="pill down">運作正常</span>`}</span>
      </div>
    </div>
    ${alerts.length ? `<div class="today-alerts">${alerts.slice(0, 6).map((a) => `<div class="today-alert${a.sys ? " sys" : ""}">⚠ ${esc(a.sys || a)}</div>`).join("")}</div>` : ""}
    ${nextHTML}
  </section>`;
}

function hotCardsHTML(items, clickableCat = false) {
  return `<div class="hot-grid">${items.map((h) => `<div class="hot-card">
    <div class="hot-top">
      <b>${clickableCat ? `<button data-goc="${esc(h.name)}">${esc(h.name)}</button>` : esc(h.name)}</b>
      <span class="pill ${h.heat >= 70 ? "up" : h.heat <= 30 ? "down" : "tag"}">熱度 ${h.heat ?? "—"}</span>
    </div>
    <div class="heat-bar"><i style="width:${Math.min(100, Math.max(4, h.heat || 0))}%"></i></div>
    <div class="hot-meta">
      <span>${h.n} 檔</span>
      <span>5日 <b class="${cls(h.ret5)}">${pct(h.ret5, 1)}</b></span>
      <span>20日 <b class="${cls(h.ret20)}">${pct(h.ret20, 1)}</b></span>
      <span>量能比 <b>${h.flow != null ? h.flow.toFixed(2) + "x" : "—"}</b></span>
    </div>
    ${h.top?.length ? `<div class="hot-stocks">${h.top.slice(0, 5).map((t) => `<button data-code="${esc(t.code)}">${esc(t.name)} <span class="${cls(t.ret20)}">${pct(t.ret20, 0)}</span></button>`).join("")}</div>` : ""}
  </div>`).join("")}</div>`;
}

function surgeCardHTML(items) {
  if (!Array.isArray(items) || !items.length) return "";
  const isLimit = (x) => x.track === "limit_up" || x.track === "momentum" || x.track === "強勢漲停延續" || (x.ret1 != null && x.ret1 >= 0.075);
  const pre = items.filter((x) => !isLimit(x));
  const lim = items.filter((x) => isLimit(x));
  const row = (x) => {
    const r = x.ret1 ?? x.ret5 ?? null;
    const sub = [x.code, x.vol_ratio != null ? `量比 ${Number(x.vol_ratio).toFixed(1)}x` : "", x.cats?.[0] || x.cluster || ""].filter(Boolean).join(" · ");
    return `<button class="surge-item" data-code="${esc(x.code)}">
      <span class="surge-item-l"><b>${esc(x.name || stockName(x.code))}</b><small>${esc(sub)}</small></span>
      <span class="surge-item-r">${r != null ? pill(r, pct(r, 1)) : ""}${x.score != null ? `<small>評分 ${Math.round(x.score)}</small>` : x.close != null ? `<small>${px(x.close)}</small>` : ""}</span>
    </button>`;
  };
  return `<section class="card flush">
    <div class="card-h"><h2>飆股雷達</h2><span class="sub">雙軌掃描 · ${items.length} 檔</span></div>
    <div class="surge-grid">
      <div class="surge-track">
        <div class="surge-track-h"><span>蓄勢起漲</span><span class="pill tag">${pre.length} 檔</span></div>
        ${pre.length ? pre.map(row).join("") : `<p class="dim" style="margin:4px 0;font-size:12.5px">本輪無符合標的</p>`}
      </div>
      <div class="surge-track">
        <div class="surge-track-h"><span>強勢漲停延續</span><span class="pill up">${lim.length} 檔</span></div>
        ${lim.length ? lim.map(row).join("") : `<p class="dim" style="margin:4px 0;font-size:12.5px">本輪無符合標的</p>`}
      </div>
    </div>
  </section>`;
}

/* ---------- main views ---------- */
const V = {
  home() {
    const k = seg.home;
    const today = todayOverviewHTML();
    const mkt = marketBarHTML();
    const headTabs = tabs({ swing: "波段帳戶", daytrade: "當沖觀察", scan: "全市場觀察", multi: "長短線" });
    if (k === "multi") return today + mkt + headTabs + (D.multi?.account ? multiHTML() + accountCard("長短線帳戶（模擬）", D.multi.account, D.multi.positions || [], "", "永遠模擬") : `<section class="card">${empty("長短線帳戶尚未啟用，引擎更新後會自動出現。")}</section>`);
    if (k === "scan") {
      const sc = D.scan;
      if (!sc?.account) {
        return today + mkt + headTabs + `<section class="card"><p class="lead">全市場掃描觀察帳戶（模擬）</p>${empty("目前線上尚未產生全市場掃描資料，待掃描引擎上線並完成首次盤後掃描後將自動顯示。")}</section>`;
      }
      const meta = sc.asof ? `${sc.asof} · ${sc.scored || 0}/${sc.listed || 0} 檔` : "永遠模擬";
      return today + mkt + headTabs + accountCard("全市場觀察帳戶（模擬）", sc.account, sc.positions || [], "", meta);
    }
    const a = D.accounts[k], p = D.plan, pos = D.positions.filter((x) => x.kind === k);
    const wait = p.regime && !D.risk.exposure[p.regime];
    const alert = D.stopped ? "已停機，不會送出任何委託。請至 Telegram 傳送 /resume 恢復。" : D.blocked ? `目前暫停買進：${esc(D.blocked)}` : (k === "swing" && wait && !pos.length ? "大盤偏空，系統目前保持空手防禦。" : "");
    let liveStrip = "", dtWatch = "";
    if (k === "daytrade") {
      const todayStr = (D.updated || "").slice(0, 10);
      const todayFills = (D.fills || []).filter((f) => f.kind === "daytrade" && (!todayStr || (f.t || "").startsWith(todayStr))).length;
      const hasWorker = Boolean(getWorkerUrl());
      const liveNow = hasWorker && isTwTradingHours();
      liveStrip = `<div class="live-strip">
        <div class="live-strip-left">
          <span class="live-dot${liveNow ? " polling" : ""}"></span>
          <b>盤中當沖監控</b>
          <span class="pill tag">${esc(D.feed || "—")}</span>
        </div>
        <div class="live-strip-meta">
          <span>今日成交 <b>${todayFills} 筆</b></span>
          <span>今日損益 <b class="${cls(a.today)}">${sg(a.today)}</b></span>
          <span id="dt-live-ts">${liveNow ? (daytradeLiveAt ? `即時 ${esc(daytradeLiveAt)}` : "20s 即時報價") : `更新 ${esc((D.updated || "").slice(11, 16) || "—")}`}</span>
        </div>
      </div>`;
      dtWatch = dayRiskHTML() + dayPlanHTML() + daytradeWatchHTML();
    }
    return today + mkt + headTabs + liveStrip + dtWatch + accountCard(KIND[k] + "總資產", a, pos, alert);
  },
  pick() {
    const p = D.plan, wait = p.regime && !D.risk.exposure[p.regime];
    const searchBar = `<div class="msearch-wrap">
      <input id="market-q" type="search" aria-label="全市場搜尋股票" placeholder="全市場搜尋代號或股名（上市櫃・ETF・興櫃）" value="${esc(marketQuery)}" autocomplete="off">
      <div id="market-res">${marketSearchHTML()}</div>
    </div>`;
    const body = {
      advice() {
        const sub = `<div class="subtabs" role="tablist"><button type="button" role="tab" data-psub="advice:picks" aria-selected="${pickSub.advice === "picks"}">波段建議</button><button type="button" role="tab" data-psub="advice:rank" aria-selected="${pickSub.advice === "rank"}">核心排名</button></div>`;
        if (pickSub.advice === "rank") {
          const filters = ["全部", "電子半導體", "AI伺服器", "機器人軍工", "金融", "生技醫療", "傳產內需"];
          const listData = (D.rank || []).filter((x) => {
            if (rankFilter === "全部") return true;
            if (rankFilter === "電子半導體") return ELEC_CLUSTERS.has(x.cluster);
            return (x.industry || x.cluster) === rankFilter;
          });
          return `${sub}<div class="chips">${filters.map((f) => `<button type="button" class="chip" data-rf="${f}" aria-pressed="${f === rankFilter}">${f}</button>`).join("")}</div>
          <section class="card flush">
            <div class="card-h"><h2>核心池量化排名</h2><span class="sub">${listData.length} 檔</span></div>
            ${listData.length ? table(["股票", "產業", "漲跌", "評分"], listData.map((x) => { const c = chg(x.code); return [x.code, stockCell(x.code, x.name, x.code), `<span class="pill tag">${esc(x.industry || x.cluster)}</span>`, c == null ? "—" : pill(c, pct(c)), `<b>${Math.round(x.score)}</b>`]; })) : empty("此分類尚無排名資料。")}
          </section>`;
        }
        const l = (p.picks || []).slice(0, D.risk.positions);
        return `${sub}${p.regime ? `<section class="card"><p class="lead">${wait ? `大盤${REG[p.regime]}，建議先觀望不買進。` : `大盤${REG[p.regime]}，可依以下上限分批建倉。`}</p><p class="dim" style="margin-bottom:0">依 ${esc(p.asof)} 收盤計算 · 加權指數 ${n0(p.index)}（<span class="${cls(p.index_ret)}">${pct(p.index_ret)}</span>）· 股數依模擬帳戶等權計算。</p></section>` : ""}
        <section class="card flush">
          <div class="card-h"><h2>本週選股建議</h2><span class="sub">最多 ${D.risk.positions} 檔</span></div>
          ${l.length ? table(["股票", "買進上限 / 停損", "股數", "約需金額"], l.map((x) => [x.code, stockCell(x.code, x.name, `${x.code} · ${CLUSTER_OF[x.code] || ""}`), two(px(x.limit), "停損 " + px(x.stop)), x.veto ? "不買" : wait ? "—" : n0(x.shares) + " 股", x.veto ? `<small class="wraps warn">${esc(x.veto)}</small>` : wait ? "—" : two(n0(x.amount), "評分 " + Math.round(x.score))])) : empty("目前沒有股票通過篩選條件。")}
        </section>${planBlock("adv", "價位與盈虧", "依前一日收盤", l.filter((x) => !x.veto).map((x) => ({ ...x, plans: x.plan ? [x.plan] : [] })), "目標是盈虧比 2 倍的位置；這個帳戶依輪動、季線與停損出場，不會在目標價自動賣。")}`;
      },
      watch() {
        const wl = effectiveWatchlist();
        if (!wl.length) {
          return `<section class="card">
            <p class="lead">個人追蹤清單</p>
            <p class="dim" style="margin-bottom:0">目前尚未設定追蹤標的。可透過上方全市場搜尋框、個股頁「+ 追蹤」按鈕或 Telegram <code>/watch</code> 新增追蹤（僅供觀察，不會自動下單）。</p>
          </section>`;
        }
        return `<section class="card flush">
          <div class="card-h"><h2>個人追蹤清單</h2><span class="sub">${wl.length} 檔 · ${ghTok ? "雲端同步" : "本機 / Telegram"}</span></div>
          ${table(["股票", "分類", "5日 / 20日", "評分"], wl.map((x) => {
            const badges = [
              isWatchPending(x.code) ? `<span class="pill warn-tag">等待雲端更新</span>` : "",
              x.market === "興櫃" ? `<span class="pill warn-tag">興櫃・報價非即時</span>` : "",
              x.restricted ? `<span class="pill restrict-tag">${typeof x.restricted === "string" ? esc(x.restricted) : "處置"}</span>` : "",
            ].filter(Boolean).join("");
            const nameCell = `<span class="cell-top">${esc(x.name || stockName(x.code))}</span><small>${esc(x.code)}${x.market && x.market !== "興櫃" ? " · " + esc(x.market) : ""}</small>${badges ? `<span class="badges" style="margin-top:3px">${badges}</span>` : ""}`;
            const catCell = (x.cats && x.cats.length)
              ? x.cats.slice(0, 2).map((c) => `<span class="pill tag">${esc(c)}</span>`).join(" ")
              : `<span class="dim">—</span>`;
            return [
              x.code,
              nameCell,
              catCell,
              two(`<span class="${cls(x.ret5)}">${pct(x.ret5, 1)}</span>`, pct(x.ret20, 1), cls(x.ret20)),
              x.score != null ? `<b>${Math.round(x.score)}</b>` : `<span class="dim">—</span>`,
            ];
          }))}
        </section>${planBlock("watch", "追蹤清單價位", "依前一日收盤", wl, "依支撐壓力計算的參考價，不是買賣建議，也不會自動下單。")}`;
      },
      scan() {
        const sub = `<div class="subtabs" role="tablist"><button type="button" role="tab" data-psub="scan:list" aria-selected="${pickSub.scan === "list"}">全市場篩選</button><button type="button" role="tab" data-psub="scan:hot" aria-selected="${pickSub.scan === "hot"}">熱門分類</button></div>`;
        const sc = D.scan;
        if (pickSub.scan === "hot") {
          if (!sc?.hot?.length && !sc?.groups?.length) {
            return `${sub}<section class="card"><p class="lead">熱門分類與大類資金流向</p>${empty("目前線上尚未有全市場掃描的熱門分類資料（電子大類、資安與強勢題材將於掃描引擎上線後自動更新）。")}</section>`;
          }
          return `${sub}${sc.groups?.length ? `<h2>五大類熱度（電子／軟體資訊／生技／金融／傳產）</h2>${hotCardsHTML(sc.groups, false)}` : ""}
            ${sc.hot?.length ? `<h2>熱門細分題材排行（點名稱篩選個股）</h2>${hotCardsHTML(sc.hot, true)}` : ""}`;
        }
        const rows = SCAN?.rows || sc?.picks || [];
        if (!sc && !rows.length) {
          return `${sub}<section class="card"><p class="lead">全市場掃描（電子大類・資安・熱門題材）</p>${empty("目前線上尚未有全市場 scan 資料。待掃描分支合併並完成盤後掃描後，此處將自動載入約 600 檔全市場標的，支援依電子、資安等分類篩選。")}</section>`;
        }
        const groups = ["全部", "電子", "軟體資訊", "生技醫療", "金融", "傳產其他"];
        const dynCats = (sc?.hot || []).map((h) => h.name);
        const cats = ["全部", ...new Set(["資安", "AI軟體雲端", "矽光子CPO", "先進封裝設備", "機器人", "軍工無人機", "重電電網", ...dynCats])];
        const q = scanQuery.trim().toLowerCase();
        const filtered = rows.filter((r) => {
          if (scanGroup !== "全部" && r.group !== scanGroup) return false;
          if (scanCat !== "全部" && !(r.cats || []).includes(scanCat) && r.cluster !== scanCat) return false;
          if (q && !r.code.toLowerCase().includes(q) && !(r.name || "").toLowerCase().includes(q)) return false;
          return true;
        });
        return `${sub}${sc?.surge?.length ? surgeCardHTML(sc.surge) : ""}
          ${sc?.picks?.length ? `<section class="card flush">
            <div class="card-h"><h2>全市場入選標的</h2><span class="sub">${esc(sc.asof || "")} · 共評分 ${sc.scored || rows.length} 檔</span></div>
            ${table(["股票", "分類", "20日報酬", "評分 / 買進上限"], sc.picks.map((x) => [x.code, stockCell(x.code, x.name, x.code), `<span class="pill tag">${esc((x.cats && x.cats[0]) || x.cluster || x.group || "")}</span>`, pill(x.ret20, pct(x.ret20, 1)), two(`<b>${Math.round(x.score)}</b>`, x.veto ? esc(x.veto) : "上限 " + px(x.limit), x.veto ? "warn" : "")]))}
          </section>${planBlock("scan", "入選股價位與盈虧", sc.asof || "", sc.picks.filter((x) => !x.veto).slice(0, 8).map((x) => ({ ...x, plans: x.plan ? [x.plan] : [] })), "目標是盈虧比 2 倍的位置；這個帳戶每月換股，不會在目標價自動賣。")}` : ""}
          <section class="card">
            <div class="hero-label"><h3>全市場篩選</h3><span class="dim">${SCAN ? `${filtered.length} / ${rows.length} 檔` : "讀取完整清單中…"}</span></div>
            <div style="margin:10px 0 8px"><input id="scan-q" type="search" placeholder="搜尋代號或股名（如 2330、資安、台積電）" value="${esc(scanQuery)}"></div>
            <div class="chips">${groups.map((g) => `<button type="button" class="chip" data-sg="${g}" aria-pressed="${g === scanGroup}">${g}</button>`).join("")}</div>
            <div class="chips" style="margin-bottom:0">${cats.slice(0, 12).map((c) => `<button type="button" class="chip" data-sc="${esc(c)}" aria-pressed="${c === scanCat}">${esc(c)}</button>`).join("")}</div>
          </section>
          <section class="card flush">
            ${filtered.length ? table(["股票", "主分類 / 大類", "5日 / 20日", "收盤 / 評分"], filtered.slice(0, 120).map((x) => [x.code, stockCell(x.code, x.name, x.code), two(`<span class="pill tag">${esc((x.cats && x.cats[0]) || x.cluster || "—")}</span>`, esc(x.group || "")), two(`<span class="${cls(x.ret5)}">${pct(x.ret5, 1)}</span>`, pct(x.ret20, 1), cls(x.ret20)), two(px(x.close), "評分 " + Math.round(x.score))])) : empty("沒有符合篩選條件的標的。")}
          </section>`;
      },
      news() {
        const im = Object.entries(p.impacts || {}), g = (f) => im.filter(([, v]) => f(v)).slice(0, 8).map(([c, v]) => `<button type="button" class="link" data-code="${c}">${esc(stockName(c))} <span class="${cls(v)}">${v > 0 ? "+" : ""}${v}</span></button>`).join("");
        const good = g((v) => v > 0), bad = g((v) => v < 0);
        return `${good || bad ? `<section class="card">${good ? `<h3>可能受惠</h3><div class="links" style="margin-bottom:12px">${good}</div>` : ""}${bad ? `<h3>可能受害</h3><div class="links">${bad}</div>` : ""}</section>` : ""}
        <section class="card flush">
          <div class="card-h"><h2>產業與個股新聞</h2><span class="sub">近 50 則</span></div>
          ${D.news.slice(0, 50).map((x) => `<a class="item" href="${/^https:\/\//.test(x.url) ? esc(x.url) : "#"}" target="_blank" rel="noopener"><div class="item-title">${esc(x.title)}</div><div class="item-meta"><span>${esc(x.time)}</span><span>${x.codes.map((c) => esc(stockName(c))).join("、")}</span>${x.score ? pill(x.score, x.score > 0 ? "偏多" : "偏空") : ""}</div></a>`).join("") || empty("尚無新聞。")}
        </section>`;
      },
    };
    if (!body[seg.pick]) seg.pick = "advice";
    return searchBar + tabs({ advice: "建議", watch: "追蹤", scan: "全市場", news: "新聞" }) + body[seg.pick]();
  },
  log() {
    const allTrades = [...(D.trades || []), ...(D.scan?.trades || []), ...(D.multi?.trades || [])].sort((a, b) => (a.out < b.out ? 1 : -1));
    const allFills = [...(D.fills || []), ...(D.scan?.fills || []), ...(D.multi?.fills || [])].sort((a, b) => (a.t < b.t ? 1 : -1));
    const body = {
      trades: () => allTrades.length && `<section class="card flush">${table(["股票", "股數 / 投入", "買 → 賣", "損益"], allTrades.map((t) => [t.code, stockCell(t.code, t.name, `${esc(t.out.slice(5, 10))} · ${KIND[t.kind] || t.kind}`), two(n0(t.shares) + " 股", "投入 " + n0(t.shares * t.entry)), two(`${px(t.entry)} → ${px(t.exit)}`, esc(t.why)), two(pill(t.pnl, sg(t.pnl)), pct(t.ret), cls(t.ret))]))}</section>`,
      fills: () => allFills.length && `<section class="card flush">${table(["股票", "買賣", "股數 / 價格", "金額"], allFills.map((f) => [f.code, stockCell(f.code, f.name, `${esc(f.t.slice(5, 16))} · ${KIND[f.kind] || f.kind}`), f.side === "buy" ? `<span class="pill up">買進</span>` : `<span class="pill down">賣出</span>`, two(n0(f.shares) + " 股", "@ " + px(f.price)), n0(f.shares * f.price)]))}</section>`,
      diary: () => D.diary.length && `<section class="card">${D.diary.map((d) => `<article><h3>${esc(d.date)}　${esc(d.kind)}</h3><pre>${esc(d.text)}</pre><small>${d.ai ? "由 AI 撰寫" : "由規則產生"}</small></article>`).join("")}</section>`,
      journal: () => D.journal.length && `<section class="card">${D.journal.map((j) => `<article><small>${esc(j.t.slice(5, 16))}　${esc(j.kind)}</small><pre>${esc(j.text)}</pre></article>`).join("")}</section>`,
    }[seg.log]();
    return tabs({ trades: "已平倉", fills: "成交", diary: "日記", journal: "系統" }) + (body || `<section class="card">${empty("尚無紀錄。")}</section>`);
  },
  more() {
    const body = {
      test() {
        if (!BT) return `<section class="card">${empty("尚未完成第一次回測，週三晚間與週末會自動執行。")}</section>`;
        const s = BT.swing, d = BT.daytrade, r = (n, m) => [null, n, pct(m.cagr, 1), m.sharpe, (m.max_drawdown * 100).toFixed(1) + "%"];
        return `<section class="card">
          <p class="lead">波段策略目前${s.oos.sharpe > s.benchmark_0050.sharpe ? "優於" : "沒有贏過"} 0050。</p>
          <p class="dim">僅採樣本外期間計算，已扣除手續費、證交稅與滑價。因股票池為現今標的，歷史報酬可能略偏高。</p>
          ${legend(["波段策略", "0050", "同股票池平均"])}<div id="bt" class="eq tall"></div>
        </section>
        <section class="card flush">${table(["策略比較", "年化報酬", "Sharpe", "最大回撤"], [r("波段策略", s.oos), r("0050", s.benchmark_0050), r("同池平均", s.equal_weight_universe)])}</section>
        <section class="card"><h2>當沖觀察</h2>${list([["平均每筆淨利", pct(d.avg_ret), cls(d.avg_ret)], ["勝率", (d.win_rate * 100).toFixed(0) + "%"], ["筆數", `${d.trades}（近 ${d.days} 日）`], ["t 值", `${d.t_stat}（檢定門檻 ≥ 2）`]])}</section>
        <section class="card"><h2>各區段報酬</h2>${list(s.segments.map((g) => [`${g.from}　${g.trades} 筆`, pct(g.ret, 1), cls(g.ret)]))}</section>`;
      },
      live: () => `<section class="card"><p class="lead">${D.gate.passed ? "實盤門檻已全部通過。" : "實盤三道鎖定中。"}</p><p class="dim">${D.gate.passed ? "仍需在主機端手動開啟實盤設定才會送出真實委託。" : "全部條件通過前，即使填入券商金鑰也僅會執行模擬交易。"}</p>${list(D.gate.checks.map((c) => [esc(c.label), `${esc(c.value)}　${c.ok ? "通過" : "未達"}`, c.ok ? "down" : "dim"]))}</section>
        <section class="card"><h2>風險控管參數</h2>${list([["最多持股", D.risk.positions + " 檔"], ["同產業上限", D.risk.max_per_cluster + " 檔"], ["空頭持股比重", D.risk.exposure.bear * 100 + "%"], ["單日虧損停手", (D.risk.daily_loss_halt * 100).toFixed(0) + "%"], ["回撤熔斷", `${(D.risk.dd_halt * 100).toFixed(0)}%，暫停 ${D.risk.halt_days} 個交易日`]])}</section>`,
      set() {
        const u = D.ai_usage, g = mergedGraph();
        const engSync = D.sync;
        const fmtTs = (ms) => ms ? new Date(ms).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
        const ghCard = ghTok
          ? `<section class="card">
              <div class="hero-label"><h3>GitHub 登入與跨裝置同步</h3><span class="pill down">已登入 @${esc(ghTok.login)}</span></div>
              <p class="dim">追蹤清單與 Worker 設定以本機金鑰加密儲存於私有 Gist（<code>${SYNC_FILE}</code>）。</p>
              ${list([
                ["本機上次同步", fmtTs(syncStatus.at || syncLocal.at)],
                ["雲端引擎讀取", engSync?.at ? fmtTs(typeof engSync.at === "number" ? engSync.at : Date.parse(engSync.at)) : "尚未讀取"],
                ...(engSync?.error ? [["引擎同步訊息", esc(engSync.error), "warn"]] : []),
              ])}
              <div class="row-actions">
                <button class="btn main sm" id="sync-now"${syncBusy ? " disabled" : ""}>${syncBusy ? "同步中…" : "立即同步"}</button>
                <button class="btn sm" id="gh-logout">中斷連線</button>
              </div>
              ${syncStatus.error ? `<p class="sync-msg warn">${esc(syncStatus.error)}</p>` : syncStatus.msg ? `<p class="sync-msg">${esc(syncStatus.msg)}</p>` : ""}
            </section>`
          : `<section class="card">
              <h3>GitHub 登入與跨裝置同步</h3>
              <p class="dim">填入具 <code>gist</code> 權限的 GitHub Personal Access Token（僅接受擁有者帳號），即可跨裝置加密同步追蹤清單與 Worker 網址。Token 僅加密存於本裝置 IndexedDB。</p>
              <input id="gh-pat" type="password" aria-label="GitHub Token" placeholder="ghp_…（需 gist 權限）" autocomplete="off">
              <div class="row-actions"><button class="btn main sm" id="gh-login">驗證並登入</button></div>
              <p id="gh-msg" class="sync-msg">${engSync?.error ? esc(engSync.error) : ""}</p>
            </section>`;
        const sub = `<div class="subtabs" role="tablist"><button type="button" role="tab" data-ssub="general" aria-selected="${setSub === "general"}">一般設定</button><button type="button" role="tab" data-ssub="advanced" aria-selected="${setSub === "advanced"}">進階設定</button></div>`;
        const bodySet = setSub === "general"
          ? `${ghCard}
            <section class="card"><h2>系統概況</h2>${list([["交易模式", esc(D.broker)], ["報價來源", esc(D.feed)], ["資料更新", esc(D.updated || "—")]])}</section>
            <section class="card"><h2>常用 Telegram 指令</h2>${list([["/status", "帳戶現況"], ["/advice", "投資建議"], ["/watch", "管理個人追蹤清單"], ["/day", "當沖候選與參考價位"], ["/risk 3000", "設定當沖單日停損金額"]])}</section>
            ${key ? `<section class="card"><h3>裝置隱私</h3><p class="dim">金鑰、GitHub Token 與離線快取僅保存在這台裝置。登出後將清除所有本機加密資料。</p><button class="btn" id="forget">登出並清除</button></section>` : ""}`
          : `<section class="card">
              <h3>Cloudflare Worker 網址（選用）</h3>
              <p class="dim">填入後將於台股盤中（週一至五 09:00–13:35）更新個股 5 秒報價、當沖 20 秒報價，並補抓冷門股日線。網址會加密同步於 <code>${SYNC_FILE}</code>。</p>
              <input id="wk" type="url" aria-label="Worker 網址" placeholder="https://….workers.dev" value="${esc(getWorkerUrl())}">
              <div class="row-actions"><button class="btn sm" id="wk-save">儲存網址</button><span id="wk-msg" class="dim" style="font-size:12.5px"></span></div>
            </section>
            <section class="card"><h2>引擎與模型統計</h2>${list([["星系圖節點", `${Object.keys(g.clusters).length} 類 · ${Object.keys(g.clusterOf).length} 檔`], ["全市場掃描", D.scan?.asof ? `${esc(D.scan.asof)}（${D.scan.scored || 0} 檔）` : "尚未啟用"], ["AI 今日呼叫", (u?.calls || 0) + " 次"], ...(u?.error ? [["AI 上次失敗原因", esc(u.error)]] : []), ["AI 累計 Token", n0(u?.tokens_total)]])}</section>
            <section class="card"><h2>完整 Telegram 遙控指令</h2>${list([["/status", "帳戶現況"], ["/advice", "投資建議"], ["/watch", "管理個人追蹤清單"], ["/trades", "最近交易"], ["/review", "請 AI 覆盤"], ["/day", "當沖候選與參考價位"], ["/multi", "長短線候選與價位"], ["/plan 2330 500", "用自己的股數換算價位"], ["/risk 3000", "當沖單日最多虧多少"], ["/pause", "暫停買進，停損照常"], ["/stop", "完全停機，停損也會停"], ["/flat", "全部平倉並暫停"], ["/resume", "恢復運作"]])}</section>`;
        return `${sub}${bodySet}<p class="dim foot">圖表使用 <a href="https://www.tradingview.com/" target="_blank" rel="noopener">TradingView</a> Lightweight Charts。</p>`;
      },
    }[seg.more]();
    return tabs({ test: "回測", live: "實盤門檻", set: "設定" }) + body;
  },
};

const I = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const NAV = {
  home: ["帳戶", I('<path d="M4 7h16v12H4zM4 7l11-3v3M15 13h2"/>')],
  pick: ["選股", I('<path d="M4 6h16M4 12h10M4 18h6"/><path d="M17 14l2 2 4-4"/>')],
  net: ["星系圖", I('<circle cx="12" cy="12" r="2.6"/><ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(-24 12 12)"/><circle cx="18.5" cy="8.5" r="1.4"/><circle cx="5.8" cy="15.5" r="1.4"/>')],
  log: ["紀錄", I('<path d="M6 4h12v16H6zM9 9h6M9 13h6"/>')],
  more: ["更多", I('<path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="3"/>')],
};

/* ---------- 3D Galaxy network ---------- */
const SECTOR = [
  ["#7aa7d9", "晶圓代工 IC設計 封測 半導體設備 記憶體"],
  ["#d49b7e", "AI伺服器 散熱機殼 PCB載板 網通光通訊"],
  ["#98b89b", "蘋果光學 面板 電源重電"],
  ["#b39cd0", "機器人軍工 航運"],
  ["#d4c08a", "金融 傳產內需"],
];
const EXTRA_PALETTE = ["#6cc4b8", "#8fb8de", "#c7a3d9", "#d9b08c", "#8dc49e"];
let net = null, netMode = "sector", netFilter = "all";
const netData = (g = mergedGraph()) => Object.fromEntries(Object.keys(g.names).map((c) => {
  const q = D?.quotes?.[c];
  return [c, { ret: NET.anchors[c] ? D?.plan?.anchors?.[c] ?? null : chg(c), turnover: q ? q.price * q.volume : 0 }];
}));
const paintMode = () => document.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-selected", b.dataset.mode === netMode));
function paintWatchBar() {
  const el = $("#nwatch");
  if (!el) return;
  const wl = effectiveWatchlist();
  if (netFilter !== "watch" || !wl.length) { el.hidden = true; el.innerHTML = ""; return; }
  const g = mergedGraph();
  el.hidden = false;
  el.innerHTML = wl.map((x) => {
    const r = chg(x.code);
    const attr = g.clusterOf[x.code] || NET.anchors[x.code] ? `data-n="${esc(x.code)}"` : `data-code="${esc(x.code)}"`;
    return `<button ${attr}><i class="${cls(r)}"></i>${esc(x.name || stockName(x.code))}${r != null ? `<b class="${cls(r)}">${pct(r)}</b>` : ""}</button>`;
  }).join("");
}
const paintFilter = () => { document.querySelectorAll("[data-nf]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.nf === netFilter)); paintWatchBar(); };
function showNetToast(msg) {
  const el = $("#ntoast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(netToastTimer);
  netToastTimer = setTimeout(() => { if ($("#ntoast")) $("#ntoast").hidden = true; }, 2600);
}
function leaveNet() { clearTimeout(netToastTimer); net?.destroy(); net = null; $("#stage").hidden = true; $("#stage").innerHTML = ""; document.body.classList.remove("full"); }

async function enterNet(focusCode = null) {
  const st = $("#stage"); st.hidden = false;
  const g = mergedGraph();
  const watchlist = effectiveWatchlist().map((x) => x.code);
  const held = (D?.positions || []).map((p) => p.code);
  if (netFilter === "watch" && !watchlist.length) netFilter = "all";
  const filters = [
    ["all", "全星系"],
    ...(watchlist.length ? [["watch", "★ 追蹤"]] : []),
    ["cyber", "資安"],
    ["pharma", "醫藥"],
    ["semi", "半導體"],
    ["ai", "AI 供應鏈"],
    ["elec", "電子大類"],
    ["trad", "機器人 / 金融傳產"],
  ];
  const datalistOpts = Object.entries(g.clusters)
    .flatMap(([, m]) => Object.entries(m))
    .concat(Object.entries(NET.anchors))
    .map(([c, n]) => `<option value="${esc(c)} ${esc(n)}">`)
    .join("");
  st.innerHTML = `<div id="view"></div>
    <div class="ntop">
      <div class="ntop-row">
        <input id="find" list="codes" placeholder="搜尋星系標的（代號或名稱）" aria-label="搜尋股票或代號" autocomplete="off">
        <datalist id="codes">${datalistOpts}</datalist>
        <div class="pair" role="tablist" aria-label="顏色依據"><button role="tab" data-mode="sector">產業</button><button role="tab" data-mode="move">漲跌</button></div>
      </div>
      <div class="nchips">${filters.map(([k, l]) => `<button class="nchip" data-nf="${k}" aria-pressed="${k === netFilter}">${l}</button>`).join("")}</div>
    </div>
    <div id="ntoast" class="ntoast" hidden></div>
    <div id="nwatch" class="nwatch-bar" hidden></div>
    <div class="nlegend"><span><i style="background:#93c5fd"></i>系統持股</span><span><i style="background:#fde68a"></i>追蹤</span><span><i style="background:#38bdf8"></i>帶動股</span><span><i style="background:#f59e0b"></i>連動股</span></div>
    <div class="nctl">${[["in", "放大", '<path d="M12 5v14M5 12h14"/>'], ["out", "縮小", '<path d="M5 12h14"/>'], ["reset", "回到全景", '<path d="M4 11l8-7 8 7M6 10v9h12v-9"/>'], ["full", "全螢幕", '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>']].map(([k, l, d]) => `<button class="ic" data-z="${k}" aria-label="${l}">${I(d)}</button>`).join("")}</div>
    <div id="ncard"></div>`;
  paintMode(); paintFilter();
  const known = new Set(SECTOR.flatMap(([, gs]) => gs.split(" ")));
  const extra = Object.keys(g.clusters).filter((k) => !known.has(k));
  const groups = [
    { name: "美股星核", core: true, color: "#cbd5e1", members: Object.entries(NET.anchors).map(([code, name]) => ({ code, name })) },
    ...SECTOR.flatMap(([color, gs]) => gs.split(" ").filter((name) => g.clusters[name]).map((name) => ({ name, color, members: Object.entries(g.clusters[name]).map(([code, n]) => ({ code, name: n })) }))),
    ...extra.map((name, i) => ({ name, color: EXTRA_PALETTE[i % EXTRA_PALETTE.length], members: Object.entries(g.clusters[name]).map(([code, n]) => ({ code, name: n })) })),
  ];
  const qMap = netData(g);
  try {
    const m = await import("./net3d.js");
    if (tab !== "net" || net || !$("#view")) return;
    net = m.mount($("#view"), { groups, edges: g.edges, quotes: qMap, watchlist, held, onSelect: card });
    net.update(qMap, netMode);
    if (focusCode) net.select(focusCode);
    else if (netFilter !== "all") {
      const cnt = net.filter(netFilter);
      if (cnt === 0) { netFilter = "all"; paintFilter(); showNetToast("目前尚無此分類資料"); }
    }
  } catch (e) { console.warn(e); if ($("#view")) $("#view").innerHTML = `<p class="lock">這台裝置無法顯示 3D 星系畫面，可用上方搜尋查看個股的連動關係。</p>`; }
}

function card(c) {
  const el = $("#ncard"); if (!el) return;
  if (!c) { el.innerHTML = ""; return; }
  const g = mergedGraph();
  const r = netData(g)[c]?.ret, q = D?.quotes?.[c], cl = g.clusterOf[c] || (NET.anchors[c] ? "美股領先" : "");
  const up = g.edges.filter((e) => e[1] === c);
  const dn = g.edges.filter((e) => e[0] === c);
  const relBtns = (edges, idx) => edges.map((e) => {
    const code = e[idx], kind = e[3], note = e[4];
    return `<button class="link" data-n="${esc(code)}"${note ? ` title="${esc(note)}"` : ""}>${esc(stockName(code))}${kind ? ` <span class="rel-kind">${esc(kind)}</span>` : ""}${note ? ` <span class="rel-note-inline">${esc(note)}</span>` : ""}</button>`;
  }).join("");
  el.innerHTML = `<div class="ncard">
    <div class="nhead">
      <b>${esc(stockName(c))}</b>
      <span class="dim">${esc(c)}</span>
      ${cl ? `<span class="pill tag" style="background:rgba(147,197,253,.16);color:#bfdbfe">${esc(cl)}</span>` : ""}
      <span class="nquote ${cls(r)}">${q ? px(q.price) + " " : ""}${r == null ? "" : pct(r)}</span>
      <button class="ic" data-z="clear" aria-label="關閉">${I('<path d="M6 6l12 12M18 6L6 18"/>')}</button>
    </div>
    ${up.length ? `<div class="rel"><small>會帶動它的公司</small><p class="links">${relBtns(up, 0)}</p></div>` : ""}
    ${dn.length ? `<div class="rel"><small>會跟著它動的公司</small><p class="links">${relBtns(dn, 1)}</p></div>` : ""}
    ${NET.anchors[c] ? "" : `<button class="btn main" data-code="${esc(c)}">查看完整 K 線、籌碼與報告</button>`}
  </div>`;
}

function stopDaytradePolling() {
  if (daytradeTimer) { clearInterval(daytradeTimer); daytradeTimer = null; }
}
function syncDaytradePolling() {
  stopDaytradePolling();
  const w = getWorkerUrl();
  if (!w || !D || document.hidden || !isTwTradingHours() || tab !== "home" || seg.home !== "daytrade" || $("#stock").open) return;
  const tick = async () => {
    if (document.hidden || !isTwTradingHours() || tab !== "home" || seg.home !== "daytrade" || $("#stock").open) { stopDaytradePolling(); return; }
    const pos = (D.positions || []).filter((x) => x.kind === "daytrade");
    const watchCodes = (D.daytrade_watch || []).map((x) => x.code);
    const codes = [...new Set([...watchCodes, ...pos.map((x) => x.code)])].slice(0, 10);
    if (!codes.length) return;
    try {
      const res = await (await fetch(`${w.replace(/\/+$/, "")}?codes=${encodeURIComponent(codes.join(","))}`)).json();
      const items = res?.items;
      if (!items || tab !== "home" || seg.home !== "daytrade") return;
      let changed = false;
      for (const [c, it] of Object.entries(items)) {
        if (!it || it.close == null) continue;
        D.quotes[c] = { ...(D.quotes[c] || {}), price: it.close, prev: it.prev_close ?? D.quotes[c]?.prev, open: it.open ?? D.quotes[c]?.open, high: it.high ?? D.quotes[c]?.high, low: it.low ?? D.quotes[c]?.low, volume: it.volume ?? D.quotes[c]?.volume, source: "即時 " + (it.source || "Worker"), ts: Date.now() / 1000 };
        const p = pos.find((x) => x.code === c);
        if (p && p.price !== it.close) {
          p.price = it.close;
          p.pnl = Math.round(p.shares * (p.side < 0 ? 2 * p.entry - p.price : p.price) - p.cost);
          changed = true;
        }
      }
      daytradeLiveAt = new Date().toLocaleTimeString("zh-TW", { timeZone: "Asia/Taipei", hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
      const tsEl = $("#dt-live-ts");
      if (tsEl) tsEl.textContent = `即時 ${daytradeLiveAt}`;
      if (changed && !$("#stock").open && document.activeElement?.tagName !== "INPUT") {
        $("#main").innerHTML = V.home();
      }
    } catch {}
  };
  tick();
  daytradeTimer = setInterval(tick, 20000);
}

function loadingHTML() {
  if (dashLoad.state === "error") {
    return `<section class="card err-card" role="alert">
      <h3>無法讀取資料</h3>
      <p>${esc(dashLoad.reason || "連線逾時，請檢查網路後重試。")}</p>
      <button type="button" class="btn main" id="retry-load">重新讀取</button>
    </section>`;
  }
  return `<section class="card skel-card" aria-busy="true" aria-label="載入中">
    <div class="skel sm"></div><div class="skel lg"></div><div class="skel"></div>
  </section>
  <section class="card skel-card" aria-hidden="true">
    <div class="skel row"></div><div class="skel row"></div><div class="skel row"></div>
  </section>`;
}

function patchHeader() {
  if (!D) return;
  const isSim = D.mode !== "live" || (tab === "home" && ["scan", "multi"].includes(seg.home));
  $("#sim-badge").hidden = !isSim;
  const stEl = $("#state");
  stEl.textContent = `${offline ? "離線 · 資料" : D.stopped ? "已停機" : D.paused ? "暫停買進" : D.broker} · ${(D.updated || "").slice(5, 16)}`;
  stEl.className = `state-pill${offline ? " off" : D.stopped ? " stop" : D.paused ? " warn-dot" : ""}`;
  paintStaleBar();
}

// Everything on the page that is more than a number. When it changes the page is drawn again; otherwise only numbers are patched.
function pageShape() {
  if (!D) return "";
  if (tab !== "home") return D.updated;
  const pos = [...(D.positions || []), ...(D.scan?.positions || []), ...(D.multi?.positions || [])];
  return JSON.stringify([pos.map((x) => [x.code, x.kind, x.shares, x.exit, x.stop]), pos.filter((x) => (stopDist(x) ?? 1) < 0.02).map((x) => x.code), D.stopped, D.paused, D.blocked, D.next,
    D.health?.quotes, D.health?.blind, D.day_pick?.at, D.day_risk, (D.daytrade_watch || []).map((x) => [x.code, x.status, x.side]), D.multi?.asof, D.plan?.asof, D.trades?.length, D.scan?.trades?.length, D.multi?.trades?.length]);
}
let drawnShape = "";

function patchLiveNumbers() {
  patchHeader();
  if (!D || tab !== "home") return;
  const sumToday = (D.accounts?.swing?.today || 0) + (D.accounts?.daytrade?.today || 0) + (D.scan?.account?.today || 0) + (D.multi?.account?.today || 0);
  const allPosCount = (D.positions?.length || 0) + (D.scan?.positions?.length || 0) + (D.multi?.positions?.length || 0);
  const tSum = document.querySelector('[data-live="today-sum"]');
  if (tSum) { tSum.textContent = `${sg(sumToday)} 元`; tSum.className = `today-pnl ${cls(sumToday)}`; }
  const tPos = document.querySelector('[data-live="today-pos"]');
  if (tPos) tPos.textContent = `${allPosCount} 檔`;
  const a = ["scan", "multi"].includes(seg.home) ? D[seg.home]?.account : D.accounts?.[seg.home];
  if (a) {
    const gain = a.equity - a.initial;
    const eqEl = document.querySelector('[data-live="acct-eq"]');
    if (eqEl) eqEl.innerHTML = `<span>NT$</span>${n0(a.equity)}`;
    const gEl = document.querySelector('[data-live="acct-gain"]');
    if (gEl) gEl.innerHTML = pill(gain, `${sg(gain)} (${pct(gain / a.initial)})`);
    const tdEl = document.querySelector('[data-live="acct-today"]');
    if (tdEl) tdEl.innerHTML = pill(a.today, sg(a.today));
  }
  const posList = seg.home === "scan" ? (D.scan?.positions || []) : seg.home === "multi" ? (D.multi?.positions || []) : (D.positions || []).filter((x) => x.kind === seg.home);
  for (const x of posList) {
    const pEl = document.querySelector(`[data-pos-price="${CSS.escape(x.code)}"]`);
    if (pEl) {
      const d = stopDist(x), near = d != null && d < 0.02;
      const stopSub = x.stop ? `停損 ${px(x.stop)}${d != null ? ` · 距停損 ${d >= 0 ? "−" : "已破 "}${(Math.abs(d) * 100).toFixed(1)}%` : ""}` : "無停損價";
      pEl.innerHTML = two(px(x.price), stopSub, near ? "stop-near" : "");
    }
    const pnlEl = document.querySelector(`[data-pos-pnl="${CSS.escape(x.code)}"]`);
    if (pnlEl) pnlEl.innerHTML = two(pill(x.pnl, sg(x.pnl)), pct(x.pnl / x.cost), cls(x.pnl));
  }
}

function render(preserveScroll = false) {
  if ($("#pw") || (document.activeElement?.dataset?.shares || ["wk", "gh-pat", "dl"].includes(document.activeElement?.id))) return;
  $("#nav").innerHTML = Object.entries(NAV).map(([k, [t, i]]) => `<button type="button" data-tab="${k}" ${k === tab ? 'aria-current="page"' : ""}>${i}${t}</button>`).join("");
  $("#title").textContent = NAV[tab][0];
  if (!D) { paintStaleBar(); $("#main").innerHTML = loadingHTML(); return; }
  patchHeader();
  if (tab === "net") { stopDaytradePolling(); if (net) net.update(netData(), netMode); else if ($("#stage").hidden) { $("#main").innerHTML = ""; enterNet(); } return; }
  if ($("#stock").open) { stopDaytradePolling(); return; }
  const sy = preserveScroll ? window.scrollY : null;
  charts.forEach((c) => c.remove()); charts = [];
  $("#main").innerHTML = V[tab]();
  if ($("#eq")) {
    const a = ["scan", "multi"].includes(seg.home) ? D[seg.home]?.account : D.accounts[seg.home];
    const b0 = a?.curve?.find((e) => e.bench)?.bench;
    if (a?.curve?.length > 1 && b0) {
      lines($("#eq"), a.curve.map((e) => e.date), [a.curve.map((e) => e.equity / a.initial), a.curve.map((e) => e.bench / b0)]);
    }
  }
  if ($("#bt")) { const c = BT.swing.curve; lines($("#bt"), c.dates, [c.strategy, c.benchmark, c.universe]); }
  if (tab === "pick" && seg.pick === "scan") ensureScan();
  drawnShape = pageShape();
  if (sy != null) window.scrollTo(0, sy);
  syncDaytradePolling();
}

/* ---------- Technical Indicators (client-side) ---------- */
function calcSMA(bars, n) {
  let s = 0;
  return bars.map((b, i) => { s += b.close - (i >= n ? bars[i - n].close : 0); return i >= n - 1 ? s / n : null; });
}
function calcEMA(vals, n) {
  const k = 2 / (n + 1), out = [];
  let prev = null;
  for (const v of vals) { prev = prev == null ? v : v * k + prev * (1 - k); out.push(prev); }
  return out;
}
function calcBOLL(bars, n = 20, mult = 2) {
  const mid = calcSMA(bars, n), up = [], dn = [];
  for (let i = 0; i < bars.length; i++) {
    if (i < n - 1) { up.push(null); dn.push(null); continue; }
    let ss = 0;
    for (let j = i - n + 1; j <= i; j++) ss += (bars[j].close - mid[i]) ** 2;
    const sd = Math.sqrt(ss / n);
    up.push(mid[i] + mult * sd); dn.push(mid[i] - mult * sd);
  }
  return { mid, up, dn };
}
function calcKD(bars, n = 9) {
  const K = [], Dd = [];
  let k = 50, d = 50;
  for (let i = 0; i < bars.length; i++) {
    const sl = bars.slice(Math.max(0, i - n + 1), i + 1);
    const hi = Math.max(...sl.map((b) => b.high)), lo = Math.min(...sl.map((b) => b.low));
    const rsv = hi === lo ? 50 : ((bars[i].close - lo) / (hi - lo)) * 100;
    k = (2 / 3) * k + (1 / 3) * rsv;
    d = (2 / 3) * d + (1 / 3) * k;
    K.push(i >= n - 1 ? k : null); Dd.push(i >= n - 1 ? d : null);
  }
  return { K, D: Dd };
}
function calcMACD(bars) {
  const closes = bars.map((b) => b.close);
  const ema12 = calcEMA(closes, 12), ema26 = calcEMA(closes, 26);
  const dif = closes.map((_, i) => ema12[i] - ema26[i]);
  const macd = calcEMA(dif, 9);
  const osc = dif.map((v, i) => v - macd[i]);
  return { dif, macd, osc };
}
function calcRSI(bars, n) {
  const out = [];
  let ag = 0, al = 0;
  for (let i = 0; i < bars.length; i++) {
    if (i === 0) { out.push(null); continue; }
    const diff = bars[i].close - bars[i - 1].close;
    const g = diff > 0 ? diff : 0, l = diff < 0 ? -diff : 0;
    if (i <= n) { ag += g / n; al += l / n; out.push(i === n ? (al === 0 ? 100 : 100 - 100 / (1 + ag / al)) : null); }
    else { ag = (ag * (n - 1) + g) / n; al = (al * (n - 1) + l) / n; out.push(al === 0 ? 100 : 100 - 100 / (1 + ag / al)); }
  }
  return out;
}

/* ---------- Full Securities Stock Page ---------- */
const MA = [[5, "#d97706"], [10, "#0284c7"], [20, "#2563eb"], [60, "#7c3aed"]], hist = {};
let liveTimer, kchart = null, vchart = null, ichart = null;
const lots = (v) => (v >= 1e4 ? (v / 1e4).toFixed(v >= 1e5 ? 0 : 1) + "萬張" : n0(v) + "張");
const contracts = (v) => (v >= 1e4 ? (v / 1e4).toFixed(v >= 1e5 ? 0 : 1) + "萬口" : n0(v) + "口");
function dropK() {
  for (const c of [kchart, vchart, ichart]) if (c) c.remove();
  charts = charts.filter((c) => c !== kchart && c !== vchart && c !== ichart);
  kchart = vchart = ichart = null;
}
function group(bars, unit) {
  const out = []; let last = null;
  for (const b of bars) {
    const t = new Date(b.time + "T00:00:00Z"), id = unit === "month" ? b.time.slice(0, 7) : Math.floor((t / 864e5 + 3) / 7), o = out.at(-1);
    if (id === last) { o.high = Math.max(o.high, b.high); o.low = Math.min(o.low, b.low); o.close = b.close; o.v += b.v; }
    else out.push({ ...b });
    last = id;
  }
  return out;
}
function barsOf(code, view) {
  if (view === "min") return (intra?.[code] || []).map((b) => ({ time: Date.parse(`${b.d}T${b.t}:00Z`) / 1000, open: b.o, high: b.h, low: b.l, close: b.c, v: b.v }));
  const m = new Map();
  for (const d of [hist[code], daily?.[code]]) d?.d.forEach((t, i) => m.set(t, { time: t, open: d.o[i], high: d.h[i], low: d.l[i], close: d.c[i], v: d.v[i] }));
  const bars = [...m.values()].sort((a, b) => (a.time < b.time ? -1 : 1)), q = D?.quotes?.[code];
  if (q?.open && bars.length && q.date > bars.at(-1).time) bars.push({ time: q.date, open: q.open, high: q.high, low: q.low, close: q.price, v: q.volume });
  return view === "day" ? bars : group(bars, view);
}
function parseWorkerDaily(res) {
  const src = res?.daily || res?.bars || res;
  if (src && Array.isArray(src.d) && Array.isArray(src.c) && src.d.length) return src;
  if (Array.isArray(src) && src.length) {
    const d = [], o = [], h = [], l = [], c = [], v = [];
    for (const b of src) {
      const dt = b.d || b.date || b.time;
      const cl = b.c ?? b.close;
      if (!dt || cl == null) continue;
      d.push(String(dt).slice(0, 10));
      o.push(Number(b.o ?? b.open ?? cl));
      h.push(Number(b.h ?? b.high ?? cl));
      l.push(Number(b.l ?? b.low ?? cl));
      c.push(Number(cl));
      v.push(Number(b.v ?? b.volume ?? 0));
    }
    if (d.length) return { d, o, h, l, c, v };
  }
  return null;
}

function drawK(code, view, overlay, subInd) {
  const el = $("#k"); if (!el) return;
  dropK();
  el.innerHTML = $("#vol").innerHTML = "";
  const indBox = $("#ind-wrap");
  if (indBox) indBox.hidden = subInd === "none";
  if ($("#ind")) $("#ind").innerHTML = "";

  const bars = barsOf(code, view);
  if (!bars.length) {
    el.innerHTML = empty(view === "min" ? "今天還沒有盤中 5 分 K 資料。" : "尚無此標的的日線資料（僅核心池、全市場入選、持股與追蹤標的會保存 K 線）。");
    $("#ohlc").innerHTML = $("#mas").innerHTML = $("#vr").innerHTML = "";
    return;
  }

  const isTxf = code === "TXF";
  const volDiv = isTxf ? 1 : 1000;
  const volUnit = isTxf ? "口" : "張";
  const volFmt = isTxf ? contracts : lots;

  const hasInd = subInd !== "none";
  const c = (kchart = mk(el, { timeVisible: view === "min", rightOffset: 4 }));
  const k = c.addCandlestickSeries({ priceFormat: { type: "custom", minMove: 0.01, formatter: px }, upColor: RED, borderUpColor: RED, wickUpColor: RED, downColor: GREEN, borderDownColor: GREEN, wickDownColor: GREEN });
  k.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.06 } });
  k.setData(bars);

  const vc = (vchart = mk($("#vol"), { timeVisible: view === "min", rightOffset: 4 }));
  const v = vc.addHistogramSeries({ priceLineVisible: false, priceFormat: { type: "custom", minMove: 1, formatter: volFmt } });
  v.priceScale().applyOptions({ scaleMargins: { top: 0.1, bottom: 0 } });
  v.setData(bars.map((b) => ({ time: b.time, value: (b.v || 0) / volDiv, color: b.close >= b.open ? "rgba(214,57,57,0.75)" : "rgba(14,138,95,0.75)" })));
  const vma5 = bars.map((_, i) => { const sl = bars.slice(Math.max(0, i - 4), i + 1); return sl.reduce((a, b) => a + (b.v || 0), 0) / sl.length / volDiv; });
  vc.addLineSeries({ color: "#d97706", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }).setData(bars.map((b, i) => ({ time: b.time, value: vma5[i] })));

  c.applyOptions({ rightPriceScale: { minimumWidth: 74 }, timeScale: { visible: false } });
  vc.applyOptions({ rightPriceScale: { minimumWidth: 74 }, timeScale: { visible: !hasInd } });

  let maVals = [], bollVals = null;
  if (overlay === "ma") {
    maVals = MA.map(([n, color]) => {
      const vals = calcSMA(bars, n);
      c.addLineSeries({ color, lineWidth: 1.2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }).setData(bars.map((b, i) => ({ time: b.time, value: vals[i] })).filter((x) => x.value != null));
      return vals;
    });
  } else {
    bollVals = calcBOLL(bars, 20, 2);
    for (const [arr, col, style] of [[bollVals.up, "#64748b", 2], [bollVals.mid, "#2563eb", 0], [bollVals.dn, "#64748b", 2]]) {
      c.addLineSeries({ color: col, lineWidth: 1.1, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }).setData(bars.map((b, i) => ({ time: b.time, value: arr[i] })).filter((x) => x.value != null));
    }
  }

  let indData = null, indSeries = null;
  if (hasInd && $("#ind")) {
    const ic = (ichart = mk($("#ind"), { timeVisible: view === "min", rightOffset: 4 }));
    ic.applyOptions({ rightPriceScale: { minimumWidth: 74 } });
    if (subInd === "kd") {
      indData = calcKD(bars, 9);
      indSeries = ic.addLineSeries({ color: "#d97706", lineWidth: 1.4, priceLineVisible: false, lastValueVisible: false });
      indSeries.setData(bars.map((b, i) => ({ time: b.time, value: indData.K[i] })).filter((x) => x.value != null));
      ic.addLineSeries({ color: "#2563eb", lineWidth: 1.4, priceLineVisible: false, lastValueVisible: false }).setData(bars.map((b, i) => ({ time: b.time, value: indData.D[i] })).filter((x) => x.value != null));
    } else if (subInd === "macd") {
      indData = calcMACD(bars);
      indSeries = ic.addHistogramSeries({ priceLineVisible: false, lastValueVisible: false });
      indSeries.setData(bars.map((b, i) => ({ time: b.time, value: indData.osc[i], color: indData.osc[i] >= 0 ? "rgba(214,57,57,0.65)" : "rgba(14,138,95,0.65)" })));
      ic.addLineSeries({ color: "#d97706", lineWidth: 1.3, priceLineVisible: false, lastValueVisible: false }).setData(bars.map((b, i) => ({ time: b.time, value: indData.dif[i] })));
      ic.addLineSeries({ color: "#2563eb", lineWidth: 1.3, priceLineVisible: false, lastValueVisible: false }).setData(bars.map((b, i) => ({ time: b.time, value: indData.macd[i] })));
    } else if (subInd === "rsi") {
      indData = { r6: calcRSI(bars, 6), r12: calcRSI(bars, 12) };
      indSeries = ic.addLineSeries({ color: "#d97706", lineWidth: 1.4, priceLineVisible: false, lastValueVisible: false });
      indSeries.setData(bars.map((b, i) => ({ time: b.time, value: indData.r6[i] })).filter((x) => x.value != null));
      ic.addLineSeries({ color: "#7c3aed", lineWidth: 1.4, priceLineVisible: false, lastValueVisible: false }).setData(bars.map((b, i) => ({ time: b.time, value: indData.r12[i] })).filter((x) => x.value != null));
    }
  }

  const panes = [c, vc, ...(ichart ? [ichart] : [])];
  let busy = false;
  for (const src of panes) {
    src.timeScale().subscribeVisibleLogicalRangeChange((r) => {
      if (busy || !r) return;
      busy = true;
      for (const dst of panes) if (dst !== src) dst.timeScale().setVisibleLogicalRange(r);
      busy = false;
    });
  }

  const p = [...(D.positions || []), ...(D.scan?.positions || [])].find((x) => x.code === code);
  if (p) {
    k.createPriceLine({ price: p.entry, color: "#0f172a", lineStyle: 2, lineWidth: 1, title: "成本" });
    k.createPriceLine({ price: p.stop, color: "#94a3b8", lineStyle: 2, lineWidth: 1, title: "停損" });
  }
  const slot = (f) => { const [d, t] = f.t.split(" "); return view === "min" ? Math.floor(Date.parse(`${d}T${t}Z`) / 3e5) * 300 : bars.filter((b) => b.time <= d).at(-1)?.time; };
  const allFills = [...(D.fills || []), ...(D.scan?.fills || []), ...(D.multi?.fills || [])];
  const mark = allFills.filter((f) => f.code === code).map((f) => ({ time: slot(f), position: f.side === "buy" ? "belowBar" : "aboveBar", color: "#0f172a", shape: f.side === "buy" ? "arrowUp" : "arrowDown", text: `${f.side === "buy" ? "買" : "賣"} ${n0(f.shares)} 股` }))
    .filter((m) => m.time && m.time >= bars[0].time).reverse();
  if (mark.length > 4) mark.forEach((m) => (m.text = m.text[0]));
  if (mark.length) k.setMarkers(mark);

  const n = view === "min" ? bars.length : Math.min(bars.length, 85);
  c.timeScale().setVisibleLogicalRange({ from: bars.length - n, to: bars.length + 3 });

  const at = new Map(bars.map((b, i) => [String(b.time), i]));
  const show = (i) => {
    const b = bars[i], prev = bars[i - 1]?.close ?? b.open, r = b.close / prev - 1;
    const t = view === "min" ? new Date(b.time * 1000).toISOString().slice(11, 16) : view === "month" ? b.time.slice(0, 7) : b.time.slice(2).replaceAll("-", "/");
    $("#ohlc").innerHTML = `<span>${t}</span>${[["開", b.open], ["高", b.high], ["低", b.low], ["收", b.close]].map(([a, x]) => `<span>${a} <b class="${cls(x - prev)}">${+x.toFixed(2)}</b></span>`).join("")}<span class="${cls(r)}">${pct(r)}</span>`;
    $("#vr").innerHTML = `<span class="${b.close >= b.open ? "up" : "down"}">${n0((b.v || 0) / volDiv)} ${volUnit}</span> · 5均量 ${n0(vma5[i])} ${volUnit}`;
    if (overlay === "ma") {
      $("#mas").innerHTML = MA.map(([m, col], j) => `<span style="color:${col}">MA${m} ${maVals[j][i] == null ? "—" : px(maVals[j][i])}</span>`).join("") + (p ? `<span class="hold"><i></i>成本 ${px(p.entry)}</span><span class="hold s"><i></i>停損 ${px(p.stop)}</span>` : "");
    } else {
      $("#mas").innerHTML = `<span style="color:#64748b">上軌 ${px(bollVals.up[i])}</span><span style="color:#2563eb">中軌 ${px(bollVals.mid[i])}</span><span style="color:#64748b">下軌 ${px(bollVals.dn[i])}</span>`;
    }
    if (hasInd && $("#ind-r")) {
      if (subInd === "kd") $("#ind-r").innerHTML = `<span style="color:#d97706">K9 ${indData.K[i] == null ? "—" : indData.K[i].toFixed(1)}</span> · <span style="color:#2563eb">D9 ${indData.D[i] == null ? "—" : indData.D[i].toFixed(1)}</span>`;
      else if (subInd === "macd") $("#ind-r").innerHTML = `<span style="color:#d97706">DIF ${indData.dif[i].toFixed(2)}</span> · <span style="color:#2563eb">MACD ${indData.macd[i].toFixed(2)}</span> · <span class="${cls(indData.osc[i])}">OSC ${indData.osc[i].toFixed(2)}</span>`;
      else if (subInd === "rsi") $("#ind-r").innerHTML = `<span style="color:#d97706">RSI6 ${indData.r6[i] == null ? "—" : indData.r6[i].toFixed(1)}</span> · <span style="color:#7c3aed">RSI12 ${indData.r12[i] == null ? "—" : indData.r12[i].toFixed(1)}</span>`;
    }
  };
  show(bars.length - 1);

  const syncCross = (srcChart) => (e) => {
    const t = e.time && (typeof e.time === "object" ? `${e.time.year}-${String(e.time.month).padStart(2, "0")}-${String(e.time.day).padStart(2, "0")}` : e.time);
    const i = at.get(String(t));
    show(i ?? bars.length - 1);
    if (!(e.sourceEvent || e.point)) return;
    const targets = [[c, k, (b) => b.close], [vc, v, (b) => (b.v || 0) / volDiv]];
    if (ichart && indSeries) targets.push([ichart, indSeries, () => 0]);
    for (const [tc, ts, fn] of targets) {
      if (tc === srcChart) continue;
      i == null ? tc.clearCrosshairPosition() : tc.setCrosshairPosition(fn(bars[i]), bars[i].time, ts);
    }
  };
  c.subscribeCrosshairMove(syncCross(c));
  vc.subscribeCrosshairMove(syncCross(vc));
  if (ichart) ichart.subscribeCrosshairMove(syncCross(ichart));
}

function quoteHead(q, scanRow) {
  if (!q) {
    if (scanRow?.close) return `<b>${px(scanRow.close)}</b><span class="dim">5日 ${pct(scanRow.ret5, 1)}</span>`;
    return `<b class="dim">—</b><span class="dim">尚無即時報價</span>`;
  }
  const diff = q.price - q.prev, r = q.prev ? diff / q.prev : 0;
  return `<b class="${cls(r)}">${px(q.price)}</b><span class="${cls(r)}">${diff > 0 ? "+" : ""}${px(diff)} (${pct(r)})</span>`;
}
function quoteStrip(q, code = "") {
  if (!q) return "";
  const amp = q.prev && q.high && q.low ? (q.high - q.low) / q.prev : null;
  if (code === "TXF") {
    const night = D?.index_night;
    const nightDiff = night != null && q.price != null ? night - q.price : null;
    return `<div class="qm"><span>開盤</span><b class="${cls(q.open - q.prev)}">${px(q.open)}</b></div>
      <div class="qm"><span>最高</span><b class="${cls(q.high - q.prev)}">${px(q.high)}</b></div>
      <div class="qm"><span>最低</span><b class="${cls(q.low - q.prev)}">${px(q.low)}</b></div>
      <div class="qm"><span>昨收</span><b>${px(q.prev)}</b></div>
      <div class="qm"><span>成交量</span><b>${q.volume != null ? contracts(q.volume) : "—"}</b></div>
      <div class="qm"><span>振幅</span><b>${amp == null ? "—" : (amp * 100).toFixed(2) + "%"}</b></div>
      ${night != null ? `<div class="qm"><span>夜盤收盤</span><b class="${cls(nightDiff)}">${px(night)}</b></div>` : ""}
      <div class="qm"><span>日期</span><b>${esc(q.date || "—")}</b></div>`;
  }
  if (code === "TWII") {
    const volText = q.volume ? (q.volume >= 1e8 ? (q.volume / 1e8).toFixed(0) + "億" : lots(q.volume / 1000)) : "—";
    return `<div class="qm"><span>開盤</span><b class="${cls(q.open - q.prev)}">${px(q.open)}</b></div>
      <div class="qm"><span>最高</span><b class="${cls(q.high - q.prev)}">${px(q.high)}</b></div>
      <div class="qm"><span>最低</span><b class="${cls(q.low - q.prev)}">${px(q.low)}</b></div>
      <div class="qm"><span>昨收</span><b>${px(q.prev)}</b></div>
      <div class="qm"><span>量能</span><b>${volText}</b></div>
      <div class="qm"><span>振幅</span><b>${amp == null ? "—" : (amp * 100).toFixed(2) + "%"}</b></div>
      <div class="qm"><span>日期</span><b>${esc(q.date || "—")}</b></div>
      <div class="qm"><span>來源</span><b>${esc(q.source || "—")}</b></div>`;
  }
  const valYi = q.price && q.volume ? ((q.price * q.volume) / 1e8).toFixed(2) + "億" : "—";
  const limHTML = (q.limit_up != null && q.limit_down != null)
    ? `<span class="up">${px(q.limit_up)}</span>/<span class="down">${px(q.limit_down)}</span>`
    : `<span class="dim">無限制</span>`;
  return `<div class="qm"><span>開盤</span><b class="${cls(q.open - q.prev)}">${px(q.open)}</b></div>
    <div class="qm"><span>最高</span><b class="${cls(q.high - q.prev)}">${px(q.high)}</b></div>
    <div class="qm"><span>最低</span><b class="${cls(q.low - q.prev)}">${px(q.low)}</b></div>
    <div class="qm"><span>昨收</span><b>${px(q.prev)}</b></div>
    <div class="qm"><span>總量</span><b>${lots((q.volume || 0) / 1000)}</b></div>
    <div class="qm"><span>成交額</span><b>${valYi}</b></div>
    <div class="qm"><span>振幅</span><b>${amp == null ? "—" : (amp * 100).toFixed(2) + "%"}</b></div>
    <div class="qm"><span>漲跌停</span><b>${limHTML}</b></div>`;
}
function book(q) {
  if (!q || (!q.asks?.length && !q.bids?.length)) return empty("尚無五檔報價（盤後或延遲報價來源）。");
  const mx = Math.max(1, ...q.asks.map((x) => x[1]), ...q.bids.map((x) => x[1]));
  const totB = q.bids.reduce((s, x) => s + x[1], 0), totA = q.asks.reduce((s, x) => s + x[1], 0), tot = Math.max(1, totB + totA);
  const rows = Array.from({ length: Math.max(1, Math.min(5, Math.max(q.asks.length, q.bids.length))) }, (_, i) => [q.bids[i], q.asks[i]]);
  const vol = (x, s) => `<td class="${s}">${x ? `<i style="width:${(x[1] / mx) * 100}%"></i><span>${n0(x[1])}</span>` : ""}</td>`;
  const p = (x) => `<td class="${x ? cls(x[0] - q.prev) : ""}">${x ? px(x[0]) : "—"}</td>`;
  return `<div class="book-ends"><span class="up">委買合計 ${n0(totB)} 張 (${((totB / tot) * 100).toFixed(0)}%)</span><span class="down">委賣合計 ${n0(totA)} 張 (${((totA / tot) * 100).toFixed(0)}%)</span></div>
    <div class="book-bar"><i class="bb" style="width:${(totB / tot) * 100}%"></i><i class="ba" style="width:${(totA / tot) * 100}%"></i></div>
    <table class="book"><thead><tr><th>買量(張)</th><th>買價</th><th>賣價</th><th>賣量(張)</th></tr></thead><tbody>${rows.map(([b, a]) => `<tr>${vol(b, "b")}${p(b)}${p(a)}${vol(a, "a")}</tr>`).join("")}</tbody></table>
    <p class="dim" style="padding:8px 18px 12px;margin:0;font-size:12px">來源：${esc(q.source)}${q.ts ? " · " + new Date(q.ts * 1000).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : ""}</p>`;
}

function chipsTabHTML(code, loadingInfo = false) {
  const inst = getChips(code);
  const margin = getMargin(code);
  const whale = getWhale(code);
  const extLinks = `<div class="ext-grid">
    <a class="ext-btn" href="https://goodinfo.tw/tw/ShowBuySaleChart.asp?STOCK_ID=${encodeURIComponent(code)}" target="_blank" rel="noopener"><b>Goodinfo 分點</b><span>券商進出與主力買賣</span></a>
    <a class="ext-btn" href="https://www.wantgoo.com/stock/${encodeURIComponent(code)}/major-investors/main-trend" target="_blank" rel="noopener"><b>玩股網主力</b><span>主力籌碼與集中度</span></a>
    <a class="ext-btn" href="https://www.cnyes.com/twstock/${encodeURIComponent(code)}/institution/investors" target="_blank" rel="noopener"><b>鉅亨網法人</b><span>三大法人與融資券</span></a>
    <a class="ext-btn" href="https://norway.twsthr.info/StockHolders.aspx?stock=${encodeURIComponent(code)}" target="_blank" rel="noopener"><b>神秘金字塔</b><span>千張大戶股權分散</span></a>
  </div>`;
  const instDate = inst?.date || D?.chips?.[code]?.date || "";
  const instCard = inst
    ? `<section class="card">
        <div class="hero-label"><h3>三大法人買賣超（張）</h3><span class="dim">${instDate ? esc(instDate) : "盤後更新"}</span></div>
        <div style="margin-top:8px">${list([
          ["外資", sg(inst.foreign || 0), cls(inst.foreign)],
          ["投信", sg(inst.trust || 0), cls(inst.trust)],
          ["自營商", sg(inst.dealer || 0), cls(inst.dealer)],
          ["合計", sg(inst.total || 0), cls(inst.total)],
        ])}</div>
      </section>`
    : `<section class="card">
        <h3>三大法人買賣超</h3>
        <p class="dim" style="margin-bottom:0">${loadingInfo ? "正在載入盤後法人資料…" : "目前尚無此標的的三大法人買賣超資料。"}</p>
      </section>`;
  const marginCard = margin
    ? `<section class="card">
        <div class="hero-label"><h3>融資融券（張）</h3><span class="dim">每日盤後</span></div>
        <div style="margin-top:8px">${list([
          ["融資餘額", `${n0(margin.balance)} 張`],
          ["融資增減", `${sg(margin.change || 0)} 張`, cls(margin.change)],
          ["融券餘額", `${n0(margin.short_balance)} 張`],
          ["融券增減", `${sg(margin.short_change || 0)} 張`, cls(margin.short_change)],
        ])}</div>
      </section>`
    : "";
  const whaleCard = whale
    ? `<section class="card">
        <div class="hero-label"><h3>大戶持股比例（每週）</h3><span class="dim">${whale.date ? esc(whale.date) : "每週更新"}</span></div>
        <div style="margin-top:8px">${list([
          ["400 張以上大戶", whale.pct_400 != null ? (whale.pct_400 * 100).toFixed(2) + "%" : "—"],
          ["1,000 張以上大戶", whale.pct_1000 != null ? (whale.pct_1000 * 100).toFixed(2) + "%" : "—"],
          ["千張大戶週增減", whale.diff_1000 != null ? pct(whale.diff_1000, 2) : "—", cls(whale.diff_1000)],
        ])}</div>
      </section>`
    : "";
  return `${instCard}${marginCard}${whaleCard}
    <section class="card">
      <h3>外部籌碼與分點查詢</h3>
      <p class="dim">券商分點進出請透過以下平台查詢：</p>
      ${extLinks}
    </section>`;
}

function reportsTabHTML(code, loadingInfo = false) {
  const name = stockName(code);
  const fund = getFund(code);
  const news = (D?.news || []).filter((x) => x.codes?.includes(code) || !(D.rank || []).some((r) => r.code === code) && x.title?.includes(name));
  const diary = (D?.diary || []).filter((d) => d.text?.includes(code) || d.text?.includes(name));
  const fundRows = fund ? [
    ["本益比 (PE)", px(fund.pe)],
    ["股價淨值比 (PB)", px(fund.pb)],
    ["近四季 EPS", px(fund.eps)],
    ["近月營收年增", pct(fund.rev_yoy), cls(fund.rev_yoy)],
    ["營收月份", fund.rev_month ? esc(fund.rev_month) : "—"],
    ...(fund.target != null ? [["法人目標價", px(fund.target)]] : []),
  ] : null;
  return `<section class="card">
      <div class="hero-label"><h3>基本面概況</h3>${D?.info_at ? `<span class="dim">${esc(D.info_at)}</span>` : ""}</div>
      <div style="margin-top:8px">${fundRows ? list(fundRows) : `<p class="dim" style="margin-bottom:4px">${loadingInfo ? "正在載入盤後基本面資料…" : "尚無此標的的基本面資料，可直接開啟以下外部平台查詢："}</p>`}</div>
      <div class="ext-grid">
        <a class="ext-btn" href="https://statementdog.com/analysis/${encodeURIComponent(code)}" target="_blank" rel="noopener"><b>財報狗</b><span>營收、EPS 與估值河流</span></a>
        <a class="ext-btn" href="https://www.cnyes.com/twstock/${encodeURIComponent(code)}/news/headline" target="_blank" rel="noopener"><b>鉅亨網新聞</b><span>個股公告與法人評析</span></a>
        <a class="ext-btn" href="https://goodinfo.tw/tw/StockDetail.asp?STOCK_ID=${encodeURIComponent(code)}" target="_blank" rel="noopener"><b>Goodinfo</b><span>基本面與歷年股利</span></a>
        <a class="ext-btn" href="https://mops.twse.com.tw/mops/web/t05st10_ifrs" target="_blank" rel="noopener"><b>公開資訊觀測站</b><span>官方重大訊息與財報</span></a>
      </div>
    </section>
    <section class="card flush">
      <div class="card-h"><h2>個股相關新聞</h2><span class="sub">${news.length} 則</span></div>
      ${news.length ? news.slice(0, 20).map((x) => `<a class="item" href="${/^https:\/\//.test(x.url) ? esc(x.url) : "#"}" target="_blank" rel="noopener"><div class="item-title">${esc(x.title)}</div><div class="item-meta"><span>${esc(x.time)}</span>${x.score ? pill(x.score, x.score > 0 ? "偏多" : "偏空") : ""}</div></a>`).join("") : empty("近期系統收錄新聞中尚無直接提及此標的。")}
    </section>
    ${diary.length ? `<section class="card"><h3>AI 覆盤紀錄</h3>${diary.slice(0, 5).map((d) => `<article><h3>${esc(d.date)} · ${esc(d.kind)}</h3><pre>${esc(d.text)}</pre></article>`).join("")}</section>` : ""}`;
}

function scoreTabHTML(code, scanRow) {
  const g = mergedGraph();
  const r = (D.rank || []).find((x) => x.code === code);
  const pos = [...(D.positions || []), ...(D.scan?.positions || [])].filter((x) => x.code === code);
  const fills = [...(D.fills || []), ...(D.scan?.fills || []), ...(D.multi?.fills || [])].filter((f) => f.code === code);
  const up = g.edges.filter((e) => e[1] === code);
  const dn = g.edges.filter((e) => e[0] === code);
  const inGraph = Boolean(g.clusterOf[code] || NET.anchors[code]);
  const renderRels = (edges, idx) => {
    const hasMeta = edges.some((e) => e[3] || e[4]);
    if (!hasMeta) {
      return `<div class="links">${edges.map((e) => `<button class="link" data-jump="${esc(e[idx])}">${esc(stockName(e[idx]))} <span class="dim">${esc(e[idx])}</span></button>`).join("")}</div>`;
    }
    return `<div class="rel-list">${edges.map((e) => {
      const target = e[idx], kind = e[3], note = e[4];
      return `<div class="rel-row">
        <button class="link" data-jump="${esc(target)}">${esc(stockName(target))} <span class="dim">${esc(target)}</span></button>
        ${kind ? `<span class="pill tag">${esc(kind)}</span>` : ""}
        ${note ? `<span class="rel-note">${esc(note)}</span>` : ""}
      </div>`;
    }).join("")}</div>`;
  };
  return `${pos.map((x) => `<section class="card"><h3>${KIND[x.kind] || x.kind}持股明細</h3>${list([["持有股數", n0(x.shares) + " 股"], ["投入金額", n0(x.cost) + " 元"], ["買進均價", px(x.entry)], ["目前市值", n0(x.shares * x.price) + " 元"], ["未實現損益", `${sg(x.pnl)}（${pct(x.pnl / x.cost)}）`, cls(x.pnl)], ["系統停損價", px(x.stop)]])}</section>`).join("")}
    ${r ? `<section class="card"><div class="hero-label"><h3>NEXUS 量化評分</h3><span class="pill tag">總分 ${Math.round(r.score)}</span></div>${Object.entries(r.factors).map(([k, v]) => `<div class="fac"><span>${FACT[k]}</span><i><u style="width:${v}%"></u></i><span>${v}</span></div>`).join("")}<div style="margin-top:10px">${list([["建議買進上限", px(r.limit)], ["ATR 停損參考", px(r.stop)]])}</div></section>`
      : scanRow ? `<section class="card"><div class="hero-label"><h3>全市場掃描評分</h3><span class="pill tag">總分 ${Math.round(scanRow.score)}</span></div>${list([["大類", esc(scanRow.group || "—")], ["所屬分類", esc((scanRow.cats || []).join("、") || scanRow.cluster || "—")], ["5日 / 20日報酬", `${pct(scanRow.ret5, 1)} / ${pct(scanRow.ret20, 1)}`], ["買進上限", px(scanRow.limit)], ["停損參考", px(scanRow.stop)]])}</section>`
      : `<section class="card">${empty("此標的目前無量化因子評分。")}</section>`}
    <section class="card">
      <div class="hero-label"><h3>產業連動關係</h3>${inGraph ? `<button class="btn sm" data-galaxy="${esc(code)}">在 3D 星系中定位</button>` : ""}</div>
      ${up.length ? `<p class="dim" style="margin-top:10px">會帶動它的公司（龍頭、客戶、供應商或母公司）</p>${renderRels(up, 0)}` : ""}
      ${dn.length ? `<p class="dim" style="margin-top:12px">會跟著它動的公司</p>${renderRels(dn, 1)}` : ""}
      ${!up.length && !dn.length ? empty("此標的尚未建立連動關係資料。") : ""}
    </section>
    ${fills.length ? `<section class="card flush"><div class="card-h"><h2>歷史成交明細</h2></div>${table(["時間", "買賣", "股數", "金額"], fills.map((f) => [null, two(esc(f.t.slice(5, 10)), esc(f.t.slice(11, 16))), f.side === "buy" ? `<span class="pill up">買進</span>` : `<span class="pill down">賣出</span>`, two(n0(f.shares) + " 股", "@ " + px(f.price)), n0(f.shares * f.price)]))}</section>` : ""}`;
}

async function openStock(code) {
  stopDaytradePolling();
  const s = $("#stock"), q = D?.quotes?.[code];
  const isIndex = code === "TWII" || code === "TXF";
  const isTxf = code === "TXF";
  const g = mergedGraph();
  const scanRow = SCAN?.rows?.find((x) => x.code === code) || D?.scan?.picks?.find((x) => x.code === code);
  const wlRow = (D?.watchlist || []).find((x) => x.code === code);
  const cl = g.clusterOf[code] || (wlRow?.cats && wlRow.cats[0]) || (scanRow?.cats && scanRow.cats[0]) || scanRow?.group || NAMES_ALL?.[code]?.[1] || "";
  const needInfo = !isIndex && !INFO && (!D?.chips?.[code] || !D?.fundamentals?.[code] || !D?.chips?.[code]?.margin || !D?.chips?.[code]?.whale);
  const headBadges = [
    cl ? `<span class="pill tag">${esc(cl)}</span>` : "",
    isTxf ? `<span class="pill warn-tag">每日收盤，非即時</span>` : "",
    wlRow?.market === "興櫃" ? `<span class="pill warn-tag">興櫃・報價非即時</span>` : "",
    wlRow?.restricted ? `<span class="pill restrict-tag">${typeof wlRow.restricted === "string" ? esc(wlRow.restricted) : "處置"}</span>` : "",
  ].filter(Boolean).join("");
  const watched = !isIndex && isWatched(code);
  const showBook = !isIndex || Boolean(q?.asks?.length || q?.bids?.length);
  const stockTabs = isIndex
    ? [["kline", "K線走勢"], ["score", "關聯與資訊"]]
    : [["kline", "K線與五檔"], ["chips", "籌碼分點"], ["reports", "基本面與新聞"], ["score", "評分與持股"]];
  let view = "day", overlay = "ma", subInd = "kd", stab = "kline";
  s.dataset.code = code;
  s.classList.remove("wide");
  s.innerHTML = `<div class="shead-sticky">
      <div class="shead">
        <button class="ic" data-close aria-label="返回">${I('<path d="M15 5l-7 7 7 7"/>')}</button>
        <div class="shead-id">
          <b>${esc(stockName(code))}</b>
          <small class="badges"><span>${esc(code)}</span>${headBadges}</small>
        </div>
        ${!isIndex ? `<button class="watch-btn${watched ? " on" : ""}" data-watch="${esc(code)}">${watched ? "已追蹤" : "+ 追蹤"}</button>` : ""}
        <div class="q" id="qh" aria-live="polite">${quoteHead(q, scanRow)}</div>
      </div>
      <div class="qstrip" id="qs">${quoteStrip(q, code)}</div>
    </div>
    <div class="stabs-wrap"><div class="tabs" role="tablist">${stockTabs.map(([k, t]) => `<button type="button" role="tab" data-st="${k}" aria-selected="${k === stab}">${t}</button>`).join("")}</div></div>
    <div class="sbody">
      <div id="sp-kline">
        <div class="kcard">
          <div class="kbar">
            <div class="kbar-left" role="tablist">${[["min", "5分"], ["day", "日K"], ["week", "週K"], ["month", "月K"]].map(([k, t]) => `<button type="button" class="ktab" role="tab" data-v="${k}">${t}</button>`).join("")}</div>
            <div class="kbar-right">
              <button type="button" class="kopt" data-ov="ma" aria-pressed="true">均線</button>
              <button type="button" class="kopt" data-ov="boll" aria-pressed="false">布林</button>
              <select id="k-ind-sel" class="kselect" aria-label="副圖指標">
                <option value="none">副圖：無</option>
                <option value="kd" selected>副圖：KD</option>
                <option value="macd">副圖：MACD</option>
                <option value="rsi">副圖：RSI</option>
              </select>
              <button type="button" class="ic" data-wide aria-label="全螢幕圖表">${I('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>')}</button>
            </div>
          </div>
          <div id="ohlc" class="read"></div><div id="mas" class="read"></div><div id="k"></div>
          <div class="vh"><b>成交量</b><span id="vr"></span></div><div id="vol"></div>
          <div id="ind-wrap"><div class="vh"><b id="ind-t">KD (9,3,3)</b><span id="ind-r"></span></div><div id="ind"></div></div>
        </div>
        ${showBook ? `<section class="card flush below"><div class="card-h"><h2>即時五檔委買委賣</h2></div><div id="bk">${book(q)}</div></section>` : ""}
      </div>
      ${!isIndex ? `<div id="sp-chips" hidden>${chipsTabHTML(code, needInfo)}</div>
      <div id="sp-reports" hidden>${reportsTabHTML(code, needInfo)}</div>` : ""}
      <div id="sp-score" hidden>${scoreTabHTML(code, scanRow)}</div>
    </div>`;

  if (!s.open) s.showModal();
  s.scrollTop = 0;
  const IND_TITLE = { kd: "KD (9,3,3)", macd: "MACD (12,26,9)", rsi: "RSI (6,12)", none: "" };
  const draw = () => {
    s.querySelectorAll("[data-v]").forEach((b) => b.setAttribute("aria-selected", b.dataset.v === view));
    s.querySelectorAll("[data-ov]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.ov === overlay));
    const sel = $("#k-ind-sel");
    if (sel) sel.value = subInd;
    if ($("#ind-t")) $("#ind-t").textContent = IND_TITLE[subInd] || "";
    drawK(code, view, overlay, subInd);
  };
  const setTab = (t) => {
    stab = t;
    s.querySelectorAll("[data-st]").forEach((b) => b.setAttribute("aria-selected", b.dataset.st === stab));
    for (const k of ["kline", "chips", "reports", "score"]) {
      const pane = $(`#sp-${k}`);
      if (pane) pane.hidden = k !== stab;
    }
    if (stab === "kline") draw();
  };

  s.onchange = (e) => {
    if (e.target.id === "k-ind-sel") { subInd = e.target.value; draw(); }
  };
  s.onclick = (e) => {
    if (e.target.closest("[data-close]")) return s.classList.contains("wide") ? s.classList.remove("wide") : s.close();
    if (e.target.closest("[data-wide]")) return s.classList.toggle("wide");
    const st = e.target.closest("[data-st]"); if (st) return setTab(st.dataset.st);
    const vBtn = e.target.closest("[data-v]"); if (vBtn) { view = vBtn.dataset.v; return draw(); }
    const ovBtn = e.target.closest("[data-ov]"); if (ovBtn) { overlay = ovBtn.dataset.ov; return draw(); }
    const jmp = e.target.closest("[data-jump]"); if (jmp && !NET.anchors[jmp.dataset.jump]) return openStock(jmp.dataset.jump);
    const gal = e.target.closest("[data-galaxy]");
    if (gal) {
      const target = gal.dataset.galaxy;
      s.close(); tab = "net"; $("#main").innerHTML = "";
      render();
      if (net) net.select(target); else enterNet(target);
    }
  };

  if (needInfo) {
    ensureInfo().then(() => {
      if (s.open && s.dataset.code === code) {
        if ($("#sp-chips")) $("#sp-chips").innerHTML = chipsTabHTML(code, false);
        if ($("#sp-reports")) $("#sp-reports").innerHTML = reportsTabHTML(code, false);
      }
    });
  }

  if (!daily) [daily, intra] = await Promise.all([load("daily"), load("intraday")]);
  if (s.open && s.dataset.code === code) draw();
  if (!hist[code]) {
    hist[code] = await load("k_" + code);
    if (hist[code] && s.open && s.dataset.code === code && stab === "kline" && view !== "min") draw();
  }
  const w = getWorkerUrl();
  if (!barsOf(code, "day").length && w && s.open && s.dataset.code === code) {
    try {
      const wr = await fetch(`${w.replace(/\/+$/, "")}?daily=${encodeURIComponent(code)}`);
      if (wr.ok) {
        const parsed = parseWorkerDaily(await wr.json());
        if (parsed) {
          hist[code] = parsed;
          if (s.open && s.dataset.code === code && stab === "kline" && view !== "min") draw();
        }
      }
    } catch {}
  }
  clearInterval(liveTimer);
  if (w && !isTxf && !document.hidden && isTwTradingHours()) {
    const tick = async () => {
      if (document.hidden || !isTwTradingHours() || !s.open || s.dataset.code !== code) {
        clearInterval(liveTimer);
        return;
      }
      try {
        const it = (await (await fetch(`${w.replace(/\/+$/, "")}?codes=${encodeURIComponent(code)}`)).json()).items?.[code];
        if (!it || !s.open || s.dataset.code !== code) return;
        const nq = { ...(D.quotes[code] || {}), price: it.close, prev: it.prev_close, open: it.open, high: it.high, low: it.low, volume: it.volume, source: "即時 " + it.source, ts: Date.now() / 1000,
          bids: it.best_bid ? [[it.best_bid, 0]] : [], asks: it.best_ask ? [[it.best_ask, 0]] : [] };
        $("#qh").innerHTML = quoteHead(nq, scanRow);
        $("#qs").innerHTML = quoteStrip(nq, code);
        if ($("#bk")) $("#bk").innerHTML = book(nq);
      } catch {}
    };
    tick(); liveTimer = setInterval(tick, 5000);
  }
}
$("#stock").addEventListener("close", () => { clearInterval(liveTimer); dropK(); render(); });

async function saveWorkerUrl(raw) {
  const v = String(raw || "").trim();
  const msgEl = $("#wk-msg");
  if (v && !/^https:\/\/[^\s]+$/.test(v)) {
    if (msgEl) msgEl.textContent = "請輸入有效的 https:// 網址";
    return;
  }
  await syncGist({ settings: { worker: v } });
  if (msgEl) msgEl.textContent = v ? "已加密儲存" : "已清除";
}

/* ---------- global events ---------- */
document.addEventListener("click", async (e) => {
  const watchBtn = e.target.closest("[data-watch]");
  if (watchBtn) {
    e.stopPropagation();
    await toggleWatch(watchBtn.dataset.watch);
    return;
  }
  const t = e.target.closest("[data-tab],[data-seg],[data-psub],[data-ssub],[data-rf],[data-sg],[data-sc],[data-goc],[data-nf],[data-n],[data-z],[data-mode],#stale-bar,#retry-load,#forget,#gh-login,#gh-logout,#sync-now,#wk-save,#dl-save,#dl-auto,#main [data-code],#stage [data-code]");
  if (!t) return;
  const d = t.dataset;
  if (t.id === "stale-bar") { t.textContent = "重讀最新資料中…"; await refresh(true); return; }
  if (t.id === "retry-load") { dashLoad = { state: "loading", reason: "" }; render(); startDashTimeout(); await refresh(true); return; }
  if (d.tab) {
    if (d.tab !== tab) {
      if (tab === "net") leaveNet();
      tab = d.tab; render(); scrollTo(0, 0);
      if (tab === "more" && !BT) { BT = await load("backtest"); render(); }
    }
  } else if (d.seg) { seg[tab] = d.seg; render(); }
  else if (d.psub) { const [k, v] = d.psub.split(":"); pickSub[k] = v; render(); }
  else if (d.ssub) { setSub = d.ssub; render(); }
  else if (d.rf) { rankFilter = d.rf; render(); }
  else if (d.sg) { scanGroup = d.sg; render(); }
  else if (d.sc) { scanCat = d.sc; render(); }
  else if (d.goc) { scanGroup = "全部"; scanCat = d.goc; seg.pick = "scan"; pickSub.scan = "list"; render(); scrollTo(0, 0); }
  else if (d.nf) {
    const prevFilter = netFilter;
    const cnt = net?.filter(d.nf);
    if (cnt === 0) {
      netFilter = prevFilter;
      paintFilter();
      showNetToast("目前尚無此分類資料");
    } else {
      netFilter = d.nf;
      paintFilter();
      if ($("#ntoast")) $("#ntoast").hidden = true;
    }
  }
  else if (d.n) net ? net.select(d.n) : card(d.n);
  else if (d.z === "full") document.body.classList.toggle("full");
  else if (d.z === "clear") net ? net.select(null) : card(null);
  else if (d.z === "reset") { netFilter = "all"; paintFilter(); if ($("#ntoast")) $("#ntoast").hidden = true; net ? net.reset() : card(null); }
  else if (d.z) net?.zoom(d.z === "in" ? 0.68 : 1.47);
  else if (d.mode) { netMode = d.mode; paintMode(); net?.update(netData(), netMode); }
  else if (t.id === "gh-login") { await ghLogin($("#gh-pat")?.value); }
  else if (t.id === "gh-logout") { await ghLogout(); }
  else if (t.id === "sync-now") { await syncGist(); }
  else if (t.id === "dl-save") { await saveDayLoss($("#dl")?.value || NaN); }
  else if (t.id === "dl-auto") { await saveDayLoss(null); }
  else if (t.id === "wk-save") { await saveWorkerUrl($("#wk")?.value); }
  else if (t.id === "forget") {
    await Promise.all([idbDel("key"), idbDel("gh_tok"), idbDel("sync_local"), idbDel("plan_shares")]);
    await self.caches?.delete("nexus-app-data");
    location.reload();
  }
  else openStock(d.code);
});

document.addEventListener("toggle", (e) => {
  const el = e.target;
  if (el?.dataset?.fold) {
    if (el.open) openFolds.add(el.dataset.fold);
    else openFolds.delete(el.dataset.fold);
  }
}, true);

document.addEventListener("input", (e) => {
  if (e.target.dataset?.shares) {
    const c = e.target.dataset.shares, n = Math.floor(Number(e.target.value));
    if (n > 0 && n <= 1e7) myShares[c] = n; else delete myShares[c];
    document.querySelectorAll(`[data-shares="${CSS.escape(c)}"]`).forEach((x) => { if (x !== e.target) x.value = e.target.value; });
    repriceShares(c);
    idbPutEnc("plan_shares", myShares).catch(() => {});
    return;
  }
  if (e.target.id === "market-q") {
    marketQuery = e.target.value;
    if (marketQuery.trim()) ensureNames();
    const box = $("#market-res");
    if (box) box.innerHTML = marketSearchHTML();
    return;
  }
  if (e.target.id === "scan-q") {
    scanQuery = e.target.value;
    const pos = e.target.selectionStart;
    render(true);
    const inp = $("#scan-q");
    if (inp) { inp.focus(); inp.setSelectionRange(pos, pos); }
    return;
  }
  if (e.target.id !== "find") return;
  const g = mergedGraph();
  const v = e.target.value.trim(), c = v.split(" ")[0].toUpperCase();
  const hit = g.names[c] ? c : Object.keys(g.names).find((k) => g.names[k] === v);
  if (hit && hit !== "t00" && hit !== "0050") { e.target.value = ""; e.target.blur(); net ? net.select(hit) : card(hit); }
});
document.addEventListener("change", (e) => {
  if (e.target.id !== "wk") return;
  saveWorkerUrl(e.target.value);
});

function startDashTimeout() {
  clearTimeout(dashTimeout);
  dashTimeout = setTimeout(() => {
    if (!D && !$("#pw")) {
      dashLoad = { state: "error", reason: lastDashErr || "連線逾時（超過 10 秒），請檢查網路或稍後重試。" };
      render();
    }
  }, 10000);
}

async function refresh(force = false) {
  if (document.hidden || $("#pw")) { stopDaytradePolling(); return; }
  const d = await load("dashboard");
  if (syncDirty && ghTok?.token && !syncBusy) syncGist().catch(() => {});
  if (!d) {
    if (!D && !$("#pw")) {
      clearTimeout(dashTimeout);
      dashLoad = { state: "error", reason: lastDashErr || "無法取得資料，請檢查網路後重試。" };
      render();
    } else {
      paintStaleBar();
    }
    return;
  }
  clearTimeout(dashTimeout);
  dashLoad = { state: "ready", reason: "" };
  const firstLoad = !D;
  const changed = d.updated !== D?.updated;
  if (changed) {
    D = d;
    daily = intra = SCAN = INFO = null;
    scanTried = false;
    infoPromise = null;
    if (tab === "more") BT = (await load("backtest")) || BT;
    const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
    if (firstLoad || force) {
      render(!firstLoad);
    } else {
      if (tab !== "net" && !typing && pageShape() !== drawnShape) render(true);
      else patchLiveNumbers();
      if (tab === "net" && net && !typing && !$("#stock").open) net.update(netData(), netMode);
    }
  } else if (!offline && $("#state")?.textContent.startsWith("離線")) {
    patchHeader();
  } else {
    paintStaleBar();
    syncDaytradePolling();
  }
}
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
render();
startDashTimeout();
refresh();
setInterval(() => refresh(false), 90000);
setInterval(() => { paintStaleBar(); if (tab === "home" && !!healthWarning() !== !!$(".today-alert.sys")) $("#main") && !$("#pw") && D && !$("#stock").open && render(true); }, 60000);
document.addEventListener("visibilitychange", () => refresh(false));
