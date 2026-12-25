"use strict";
// On GitHub Pages the engine's encrypted output lives on the nexus-state branch; self-hosted it is ./data/.
const gh = location.hostname.endsWith(".github.io")
  ? { owner: location.hostname.split(".")[0], repo: location.pathname.split("/")[1] } : null;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const n0 = (v) => Math.round(v || 0).toLocaleString("en-US");
const sg = (v) => (v > 0 ? "+" : "") + n0(v);
const pct = (v, d = 2) => (v > 0 ? "+" : "") + ((v || 0) * 100).toFixed(d) + "%";
const cls = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
const KIND = { swing: "波段", daytrade: "當沖" }, REG = { bull: "多頭", neutral: "震盪", bear: "空頭" };
const FACT = { technical: "技術", strength: "強弱", network: "聯絡網", flow: "量能", stability: "穩定" };
const NAMES = Object.assign({ "0050": "元大台灣50", t00: "加權指數" }, NET.anchors, ...Object.values(NET.clusters));
const LINE = ["#d2bd90", "#7f9fc4", "#74b798"];
let D = null, daily = null, intra = null, BT = null, tab = "home", charts = [];
const seg = { home: "swing", pick: "advice", log: "trades", more: "test" };

/* ---------- encrypted loading ---------- */
let key = null, keySalt = "";
const idb = (mode, fn) => new Promise((ok) => {
  const r = indexedDB.open("nexus", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("k");
  r.onerror = () => ok(null);
  r.onsuccess = () => { const q = fn(r.result.transaction("k", mode).objectStore("k")); q.onsuccess = () => ok(q.result); q.onerror = () => ok(null); };
});
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
async function derive(pass, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass.trim()), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
}
async function open(buf, k = key) {
  const b = new Uint8Array(buf);
  const gz = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(19, 31), additionalData: b.slice(0, 3) }, k, b.slice(31));
  return new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
}
async function fetchRaw(name) {
  const urls = gh ? [
    [`https://api.github.com/repos/${gh.owner}/${gh.repo}/contents/${name}.enc?ref=nexus-state`, { headers: { Accept: "application/vnd.github.raw+json" } }],
    [`https://raw.githubusercontent.com/${gh.owner}/${gh.repo}/nexus-state/${name}.enc`, {}],
  ] : [[`data/${name}.enc`, {}], [`data/${name}.json`, {}]];
  // api.github.com is fresh but limited to 60 calls/hour, so big files go to the CDN first.
  if (gh && name !== "dashboard") urls.reverse();
  for (const [u, o] of urls) {
    try { const r = await fetch(u, { cache: "no-store", ...o }); if (r.ok) return { enc: u.includes(".enc"), buf: await r.arrayBuffer() }; } catch {}
  }
  return null;
}
async function load(name) {
  const r = await fetchRaw(name);
  if (!r) return null;
  if (!r.enc) return JSON.parse(new TextDecoder().decode(r.buf));
  const salt = new Uint8Array(r.buf).slice(3, 19);
  if (!key) { const s = await idb("readonly", (t) => t.get("key")); if (s) { key = s.key; keySalt = s.salt; } }
  if (key && keySalt === hex(salt)) { try { return await open(r.buf); } catch {} }
  if (name === "dashboard") lock(r.buf, salt);
  return null;
}
function lock(buf, salt) {
  if ($("#pw")) return;
  leaveNet(); document.body.classList.add("full");
  $("#main").innerHTML = `<form class="lock"><h1>輸入密碼</h1><span class="dim">與 GitHub 上設定的 NEXUS_PASSPHRASE 相同。這台裝置只需輸入一次。</span><input id="pw" type="password" autocomplete="current-password" aria-label="密碼" required><button class="btn main">解鎖</button><span id="pwe" class="up" role="alert"></span></form>`;
  $(".lock").onsubmit = async (e) => {
    e.preventDefault(); $("#pwe").textContent = "解密中…";
    try {
      const k = await derive($("#pw").value, salt); D = await open(buf, k);
      key = k; keySalt = hex(salt); await idb("readwrite", (t) => t.put({ key: k, salt: keySalt }, "key"));
      document.body.classList.remove("full"); $("#main").innerHTML = ""; render();
    } catch { $("#pwe").textContent = "密碼不正確，請再試一次。"; }
  };
}

/* ---------- pieces ---------- */
const row = (code, left, right) => `<button class="row" data-code="${esc(code)}"><span>${left}</span><span>${right}</span></button>`;
const line = (a, b, c = "") => `<div class="row ${c}"><span>${a}</span><span>${b}</span></div>`;
const empty = (t) => `<p class="dim">${t}</p>`;
const chg = (c) => { const q = D?.quotes[c]; return q && q.prev ? q.price / q.prev - 1 : null; };
const tabs = (o) => `<div class="seg" role="tablist">${Object.entries(o).map(([k, v]) => `<button role="tab" aria-selected="${k === seg[tab]}" data-seg="${k}" class="${k === seg[tab] ? "on" : ""}">${v}</button>`).join("")}</div>`;
const legend = (names) => `<div class="legend">${names.map((n, i) => `<span><i style="background:${LINE[i]}"></i>${n}</span>`).join("")}</div>`;
const kv = (o) => `<div class="kv">${o.map(([k, v, c]) => `<div class="${c || ""}"><small>${k}</small>${v}</div>`).join("")}</div>`;
const mk = (el, o = {}) => {
  const c = LightweightCharts.createChart(el, {
    autoSize: true, layout: { background: { color: "transparent" }, textColor: "#a09f9a", fontSize: 11 },
    grid: { vertLines: { visible: false }, horzLines: { color: "#22252a" } },
    rightPriceScale: { borderVisible: false }, timeScale: { borderColor: "#282b31", ...o }, localization: { locale: "zh-TW", dateFormat: "yyyy-MM-dd" },
  });
  charts.push(c); return c;
};
function lines(el, dates, series) {
  const c = mk(el);
  series.forEach((v, i) => c.addLineSeries({ color: LINE[i], lineWidth: 2, priceLineVisible: false, priceFormat: { type: "custom", formatter: (x) => pct(x, 1) } })
    .setData(dates.map((d, k) => ({ time: d, value: v[k] - 1 })).filter((p) => Number.isFinite(p.value))));
  c.timeScale().fitContent();
}

/* ---------- views ---------- */
const V = {
  home() {
    const k = seg.home, a = D.accounts[k], s = a.stats, p = D.plan, tot = a.equity / a.initial - 1, pos = D.positions.filter((x) => x.kind === k), hold = p.regime && !D.risk.exposure[p.regime];
    const alert = D.stopped ? "已停機，不會送出任何委託。在 Telegram 傳 /resume 恢復。" : D.blocked ? `目前不買進：${esc(D.blocked)}` : "";
    return `${alert ? `<div class="note up">${alert}</div>` : ""}${tabs({ swing: "波段", daytrade: "當沖觀察" })}
    <section class="hero"><span class="dim">總權益（NT$）</span><b>${n0(a.equity)}</b><span class="${cls(tot)}">${sg(a.equity - a.initial)}　${pct(tot)}</span><span class="dim">　今日 </span><span class="${cls(a.today)}">${sg(a.today)}</span></section>
    ${a.curve.length > 1 ? `<div id="eq" class="eq"></div>${legend([KIND[k], "0050"])}` : ""}
    ${kv([["現金", n0(a.cash)], ["持股比重", (a.exposure * 100).toFixed(0) + "%"], ["目前回撤", (a.drawdown * 100).toFixed(1) + "%"], ["勝率", s.n ? (s.win_rate * 100).toFixed(0) + "%" : "—"], ["獲利因子", s.pf ?? "—"], ["T+2 未交割", sg(a.unsettled)]])}
    <h2>持倉</h2>${pos.map((x) => row(x.code, `${esc(x.name)}<small>${n0(x.shares)} 股，成本 ${(+x.entry).toFixed(2)}，停損 ${(+x.stop).toFixed(2)}</small>${x.exit ? `<small>等待出場：${esc(x.exit)}</small>` : ""}`, `<span class="${cls(x.pnl)}">${sg(x.pnl)}</span><small class="${cls(x.pnl)}">${x.price}　${pct(x.pnl / x.cost)}</small>`)).join("") || empty(k === "swing" && hold ? "大盤偏空，系統空手等待。" : "目前空手。")}`;
  },
  pick() {
    const p = D.plan, hold = p.regime && !D.risk.exposure[p.regime];
    const body = {
      advice: () => `${p.regime ? `<div class="note"><b>大盤${REG[p.regime]}</b>，${hold ? "建議空手。以下是觀察名單，現在不買。" : "可依下列清單布局，每週第一個交易日換股。"}<br><span class="dim">加權 ${n0(p.index)}　${pct(p.index_ret)}，依 ${esc(p.asof)} 收盤計算</span></div>` : ""}
        ${(p.picks || []).slice(0, D.risk.positions).map((x) => row(x.code, `${esc(x.name)}<span class="tag">${x.code} ${esc(x.cluster)}</span><small>${x.veto ? `不買：${esc(x.veto)}` : `${x.limit} 以下可買，停損 ${x.stop}`}</small>`, `<span class="score">${Math.round(x.score)}</span>`)).join("") || empty("沒有股票通過條件，建議觀望。")}`,
      rank: () => D.rank.slice(0, 40).map((x) => { const c = chg(x.code); return row(x.code, `${esc(x.name)}<span class="tag">${x.code}</span><small>${esc(x.cluster)}</small>`, `<span class="score">${Math.round(x.score)}</span><small class="${cls(c)}">${c == null ? "" : pct(c)}</small>`); }).join(""),
      news: () => {
        const im = Object.entries(p.impacts || {}), list = (f) => im.filter(([, v]) => f(v)).slice(0, 6).map(([c, v]) => `<button class="chip" data-code="${c}">${esc(NAMES[c])} <span class="${cls(v)}">${v > 0 ? "+" : ""}${v}</span></button>`).join("");
        const good = list((v) => v > 0), bad = list((v) => v < 0);
        return `${good ? `<h2>利多擴散</h2><div class="chips" style="margin:0">${good}</div>` : ""}${bad ? `<h2>利空警戒</h2><div class="chips" style="margin:0">${bad}</div>` : ""}<h2>最新消息</h2>
        ${D.news.slice(0, 50).map((x) => `<a class="row" href="${/^https:\/\//.test(x.url) ? esc(x.url) : "#"}" target="_blank" rel="noopener"><span>${esc(x.title)}<small>${esc(x.time)}　${x.codes.map((c) => esc(NAMES[c])).join("、")}</small></span><span class="${cls(x.score)}">${x.score > 0 ? "利多" : x.score < 0 ? "利空" : ""}</span></a>`).join("") || empty("尚無新聞。")}`;
      },
    }[seg.pick]();
    return tabs({ advice: "建議", rank: "排名", news: "消息" }) + body;
  },
  log() {
    const body = {
      trades: () => D.trades.map((t) => row(t.code, `${esc(t.name)}<span class="tag">${KIND[t.kind]}</span><small>${esc(t.out.slice(5, 16))}，${esc(t.why)}</small><small>${n0(t.shares)} 股，${t.entry} → ${t.exit}</small>`, `<span class="${cls(t.pnl)}">${sg(t.pnl)}</span><small class="${cls(t.ret)}">${pct(t.ret)}</small>`)).join(""),
      fills: () => D.fills.map((f) => row(f.code, `<span class="${f.side === "buy" ? "up" : "down"}">${f.side === "buy" ? "買" : "賣"}</span> ${esc(f.name)}<small>${esc(f.t.slice(5))}</small><small>${esc(f.why)}</small>`, `${f.price}<small>${n0(f.shares)} 股</small>`)).join(""),
      diary: () => D.diary.map((d) => `<div class="row"><span>${esc(d.date)}　${esc(d.kind)}<span class="tag">${d.ai ? "AI 撰寫" : "規則摘要"}</span><pre>${esc(d.text)}</pre></span></div>`).join(""),
      journal: () => D.journal.map((j) => `<div class="row"><span><small>${esc(j.t.slice(5))}　${esc(j.kind)}</small><pre>${esc(j.text)}</pre></span></div>`).join(""),
    }[seg.log]();
    return tabs({ trades: "平倉", fills: "成交", diary: "日記", journal: "系統" }) + (body || empty("尚無紀錄。"));
  },
  more() {
    const body = {
      test() {
        if (!BT) return empty("尚未完成第一次回測，週三晚間與週末會自動執行。");
        const s = BT.swing, d = BT.daytrade, r = (n, m) => `<tr><td>${n}</td><td>${pct(m.cagr, 1)}</td><td>${m.sharpe}</td><td>${(m.max_drawdown * 100).toFixed(1)}%</td></tr>`, win = s.oos.sharpe > s.benchmark_0050.sharpe;
        return `<div class="note"><b>${win ? "波段策略目前優於 0050" : "波段策略目前沒有贏過 0050"}</b><br><span class="dim">只計算選參數時沒看過的期間，已扣稅費與滑價。股票池是現在的熱門股，歷史報酬會偏高。</span></div>
        ${legend(["波段策略", "0050", "同股票池平均"])}<div id="bt" class="chart"></div>
        <div class="scroll"><table><tr><th></th><th>年化</th><th>Sharpe</th><th>最大回撤</th></tr>${r("波段策略", s.oos)}${r("0050", s.benchmark_0050)}${r("同股票池平均", s.equal_weight_universe)}</table></div>
        <h2>當沖觀察</h2>${kv([["每筆淨利", pct(d.avg_ret), cls(d.avg_ret)], ["勝率", (d.win_rate * 100).toFixed(0) + "%"], ["筆數", d.trades]])}<p class="dim">近 ${d.days} 個交易日。每筆淨利為正且 t 值達 2（目前 ${d.t_stat}）才會開放實盤當沖。</p>
        <h2>各區段報酬</h2><div class="scroll"><table>${s.segments.map((g) => `<tr><td>${g.from}</td><td>${g.trades} 筆</td><td class="${cls(g.ret)}">${pct(g.ret, 1)}</td></tr>`).join("")}</table></div>`;
      },
      live: () => `<div class="note"><b>${D.gate.passed ? "門檻已全部通過" : "實盤鎖定中"}</b><br><span class="dim">${D.gate.passed ? "仍需在主機端開啟實盤設定才會送出真實委託。" : "全部通過前，即使填了券商金鑰也只會模擬。"}</span></div>${D.gate.checks.map((c) => line(esc(c.label), `<span class="${c.ok ? "" : "dim"}">${esc(c.value)}　${c.ok ? "通過" : "未達"}</span>`)).join("")}
        <h2>風控</h2>${kv([["波段檔數", D.risk.positions], ["同產業上限", D.risk.max_per_cluster], ["空頭持股", D.risk.exposure.bear * 100 + "%"], ["單日停手", "-" + (D.risk.daily_loss_halt * 100).toFixed(0) + "%"], ["熔斷回撤", (D.risk.dd_halt * 100).toFixed(0) + "%"], ["熔斷天數", D.risk.halt_days]])}`,
      set() {
        const u = D.ai_usage;
        return `${line("交易模式", esc(D.broker))}${line("報價來源", esc(D.feed), "wrap")}${line("AI 今日呼叫", (u?.calls || 0) + " 次")}${line("AI 累計 Token", n0(u?.tokens_total))}
        <h2>Telegram 遙控</h2>${[["/status", "帳戶現況"], ["/advice", "投資建議"], ["/trades", "最近交易"], ["/review", "請 AI 覆盤"], ["/pause", "暫停買進，停損照常"], ["/stop", "完全停機，停損也會停"], ["/flat", "全部平倉並暫停"], ["/resume", "恢復運作"]].map(([a, b]) => line(a, `<span class="dim">${b}</span>`)).join("")}
        <h2>秒級報價（選用）</h2><p class="dim">填入 Cloudflare Worker 網址後，個股頁每 5 秒更新一次。</p><input id="wk" type="url" aria-label="Worker 網址" placeholder="https://….workers.dev" value="${esc(localStorage.nexusWorker || "")}">
        ${key ? `<h2>隱私</h2><p class="dim">資料以密碼加密，只在這台裝置上解開。</p><button class="btn" id="forget">登出這台裝置</button>` : ""}`;
      },
    }[seg.more]();
    return tabs({ test: "回測", live: "實盤門檻", set: "設定" }) + body;
  },
};
const I = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const NAV = {
  home: ["總覽", I('<path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>')],
  pick: ["選股", I('<path d="M4 19V9M10 19V5M16 19v-7M21 19H3"/>')],
  net: ["聯絡網", I('<circle cx="12" cy="12" r="2.6"/><circle cx="5" cy="6" r="1.8"/><circle cx="19" cy="7" r="1.8"/><circle cx="7" cy="19" r="1.8"/><circle cx="18" cy="18" r="1.8"/><path d="M6.4 7.2l3.6 3M17.4 8l-3.2 2.4M8 17.4l2.4-3.2M16.7 16.7l-2.8-2.8"/>')],
  log: ["紀錄", I('<path d="M6 4h12v16H6zM9 9h6M9 13h6M9 17h3"/>')],
  more: ["更多", I('<path d="M5 7h14M5 12h14M5 17h14"/>')],
};

/* ---------- network ---------- */
const SECTOR = [["半導體", "#8ea6bf", "晶圓代工 IC設計 封測 半導體設備 記憶體"], ["AI 硬體", "#c2a08d", "AI伺服器 散熱機殼 PCB載板 網通光通訊"], ["電子零組件", "#9db196", "蘋果光學 面板 電源重電"], ["工業運輸", "#a99cbc", "機器人軍工 航運"], ["金融內需", "#c6b685", "金融 傳產內需"]];
let net = null, netMode = "sector";
const netData = () => Object.fromEntries(Object.keys(NAMES).map((c) => { const q = D.quotes[c]; return [c, { ret: NET.anchors[c] ? D.plan.anchors?.[c] ?? null : chg(c), turnover: q ? q.price * q.volume : 0 }]; }));
function leaveNet() { net?.destroy(); net = null; $("#stage").hidden = true; $("#stage").innerHTML = ""; document.body.classList.remove("full"); }
async function enterNet() {
  const st = $("#stage"); st.hidden = false;
  st.innerHTML = `<div id="view"></div><div class="ntop"><input id="find" list="codes" placeholder="搜尋股票或代號" aria-label="搜尋股票或代號" autocomplete="off"><datalist id="codes">${Object.entries(NAMES).filter(([c]) => c !== "t00" && c !== "0050").map(([c, n]) => `<option value="${c} ${esc(n)}">`).join("")}</datalist>
    <div class="chips"><button class="chip" data-mode></button><button class="chip" data-g="美股領先"><i style="background:#e6dcc6"></i>美股領先</button>${SECTOR.map(([, c, gs]) => gs.split(" ").map((g) => `<button class="chip" data-g="${g}"><i style="background:${c}"></i>${g}</button>`).join("")).join("")}</div></div>
    <div class="nctl">${[["in", "放大", '<path d="M12 5v14M5 12h14"/>'], ["out", "縮小", '<path d="M5 12h14"/>'], ["reset", "回到全景", '<path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v4.5h4.5"/>'], ["full", "全螢幕", '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>']].map(([k, l, d]) => `<button class="ic" data-z="${k}" aria-label="${l}">${I(d)}</button>`).join("")}</div><div id="ncard"></div>`;
  const groups = [{ name: "美股領先", core: true, color: "#e6dcc6", members: Object.entries(NET.anchors).map(([code, name]) => ({ code, name })) },
    ...SECTOR.flatMap(([, color, gs]) => gs.split(" ").map((name) => ({ name, color, members: Object.entries(NET.clusters[name]).map(([code, n]) => ({ code, name: n })) })))];
  $("[data-mode]").textContent = netMode === "sector" ? "顏色：產業" : "顏色：漲跌";
  try {
    const m = await import("./net3d.js");
    if (tab !== "net" || net || !$("#view")) return;
    net = m.mount($("#view"), { groups, edges: NET.edges, onSelect: card });
    net.update(netData(), netMode);
  } catch (e) { if ($("#view")) $("#view").innerHTML = `<p class="lock dim">這台裝置無法顯示 3D 畫面，可用上方搜尋查看個股關聯。</p>`; }
}
function card(c) {
  const el = $("#ncard"); if (!el) return;
  if (!c) { el.innerHTML = ""; return; }
  const r = netData()[c]?.ret, q = D.quotes[c], chips = (l) => `<div class="chips">${l.map((x) => `<button class="chip" data-n="${esc(x)}">${esc(NAMES[x])}</button>`).join("")}</div>`;
  const a = NET.edges.filter((e) => e[1] === c).map((e) => e[0]), b = NET.edges.filter((e) => e[0] === c).map((e) => e[1]);
  el.innerHTML = `<div class="ncard"><div class="head"><span>${esc(NAMES[c])} <span class="tag">${esc(c)}</span></span><span class="${cls(r)}">${q ? q.price + "　" : ""}${r == null ? "" : pct(r)}</span></div>
    ${a.length ? `<small class="dim">領先它的</small>${chips(a)}` : ""}${b.length ? `<small class="dim">受它影響的</small>${chips(b)}` : ""}
    <div style="display:flex;gap:8px;margin-top:12px">${NET.anchors[c] ? "" : `<button class="btn main" style="flex:1" data-code="${esc(c)}">K 線與五檔</button>`}<button class="btn" data-z="reset">回到全景</button></div></div>`;
}

function render() {
  if ($("#pw") || document.activeElement?.id === "wk") return;
  $("#nav").innerHTML = Object.entries(NAV).map(([k, [t, i]]) => `<button data-tab="${k}" class="${k === tab ? "on" : ""}" ${k === tab ? 'aria-current="page"' : ""}>${i}${t}</button>`).join("");
  $("#title").textContent = NAV[tab][0];
  if (!D) { $("#main").innerHTML = empty("正在讀取資料。若系統剛啟用，第一次執行完成後會自動出現。"); return; }
  const old = (Date.now() - Date.parse(D.updated.replace(" ", "T") + "+08:00")) / 60000;
  $("#state").innerHTML = `<b>${D.stopped ? "已停機" : D.paused ? "暫停買進" : esc(D.broker)}</b><br>${esc(D.updated.slice(5, 16))}${old > 60 ? " 更新" : ""}`;
  if (tab === "net") { if (net) net.update(netData(), netMode); else if ($("#stage").hidden) { $("#main").innerHTML = ""; enterNet(); } return; }
  if ($("#sheet").open) return;
  charts.forEach((c) => c.remove()); charts = [];
  $("#main").innerHTML = V[tab]();
  if ($("#eq")) {
    const a = D.accounts[seg.home], b0 = a.curve.find((e) => e.bench)?.bench;
    lines($("#eq"), a.curve.map((e) => e.date), [a.curve.map((e) => e.equity / a.initial), a.curve.map((e) => e.bench / b0)]);
  }
  if ($("#bt")) { const c = BT.swing.curve; lines($("#bt"), c.dates, [c.strategy, c.benchmark, c.universe]); }
}

function drawK(code, view) {
  const el = $("#k"); el.innerHTML = "";
  let bars;
  if (view === "day") {
    const d = daily?.[code]; if (!d) return (el.innerHTML = empty("尚無日線資料"));
    bars = d.d.map((t, i) => ({ time: t, open: d.o[i], high: d.h[i], low: d.l[i], close: d.c[i], v: d.v[i] }));
    const q = D.quotes[code];
    if (q && q.open && q.date > bars.at(-1).time) bars.push({ time: q.date, open: q.open, high: q.high, low: q.low, close: q.price, v: q.volume });
  } else {
    const d = intra?.[code]; if (!d?.length) return (el.innerHTML = empty("今日尚無盤中資料"));
    bars = d.map((b) => ({ time: Date.parse(`${b.d}T${b.t}:00Z`) / 1000, open: b.o, high: b.h, low: b.l, close: b.c, v: b.v }));
  }
  const c = mk(el, { timeVisible: view !== "day" });
  const k = c.addCandlestickSeries({ upColor: "#ef4444", borderUpColor: "#ef4444", wickUpColor: "#ef4444", downColor: "#22c55e", borderDownColor: "#22c55e", wickDownColor: "#22c55e" });
  k.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.28 } });
  k.setData(bars);
  const v = c.addHistogramSeries({ priceScaleId: "v", priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false });
  c.priceScale("v").applyOptions({ scaleMargins: { top: 0.78, bottom: 0 } });
  v.setData(bars.map((b) => ({ time: b.time, value: b.v / 1000, color: b.close >= b.open ? "#ef444488" : "#22c55e88" })));
  const ma = (n, color) => c.addLineSeries({ color, lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false })
    .setData(bars.map((b, i) => (i < n - 1 ? null : { time: b.time, value: bars.slice(i - n + 1, i + 1).reduce((s, x) => s + x.close, 0) / n })).filter(Boolean));
  if (view === "day") { ma(20, "#d2bd90"); ma(60, "#7f9fc4"); } else ma(12, "#d2bd90");
  const p = D.positions.find((x) => x.code === code);
  if (p) { k.createPriceLine({ price: p.entry, color: "#94a3b8", lineStyle: 2, title: "成本" }); k.createPriceLine({ price: p.stop, color: "#d2bd90", lineStyle: 2, title: "停損" }); }
  const mark = D.fills.filter((f) => f.code === code).map((f) => {
    const [d, t] = f.t.split(" ");
    const time = view === "day" ? d : Math.floor(Date.parse(`${d}T${t}Z`) / 3e5) * 300;
    return { time, position: f.side === "buy" ? "belowBar" : "aboveBar", color: f.side === "buy" ? "#ef4444" : "#22c55e", shape: f.side === "buy" ? "arrowUp" : "arrowDown", text: (f.side === "buy" ? "買 " : "賣 ") + f.price };
  }).filter((m) => m.time >= bars[0].time).reverse();
  if (mark.length > 4) mark.forEach((m) => (m.text = ""));     // crowded: arrows only, prices are in 紀錄
  if (mark.length) k.setMarkers(mark);
}

let liveTimer;
function book(q) {
  if (!q) return empty("尚無報價");
  const mx = Math.max(1, ...q.asks.map((x) => x[1]), ...q.bids.map((x) => x[1]));
  const side = (l, c, t) => `<div><small class="dim">${t}（張）</small>${l.slice(0, 5).map(([p, n]) => `<div><em style="background:var(--${c});width:${(n / mx) * 100}%"></em><span class="${c}">${p}</span><span>${n0(n)}</span></div>`).join("") || empty("—")}</div>`;
  const r = q.price / q.prev - 1;
  return `<div class="px ${cls(r)}">${q.price} <small>${pct(r)}</small></div>
    <p class="dim" style="margin:0 0 8px">開 ${q.open}　高 ${q.high}　低 ${q.low}　量 ${n0(q.volume / 1000)} 張<br>${esc(q.source)}　${new Date(q.ts * 1000).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false })}</p>
    <div class="book">${side(q.bids, "up", "委買")}${side(q.asks, "down", "委賣")}</div>`;
}
async function openStock(code) {
  const s = $("#sheet"), r = D.rank.find((x) => x.code === code);
  let view = intra?.[code]?.length && D.quotes[code]?.date === new Date(Date.now() + 288e5).toISOString().slice(0, 10) ? "min" : "day";
  s.innerHTML = `<div class="head"><span>${esc(NAMES[code] || code)} <span class="tag">${esc(code)}</span></span><button class="btn" data-close>關閉</button></div>
    <div id="bk">${book(D.quotes[code])}</div><div class="seg" style="margin:16px 0 8px;background:var(--bg)"><button data-v="day">日 K</button><button data-v="min">5 分 K</button></div>
    <div class="legend" id="lg"></div><div id="k" class="chart"></div>
    ${r ? `<h2>五因子評分 ${r.score}</h2>${Object.entries(r.factors).map(([k, v]) => `<div class="fac">${FACT[k]}<div class="bar"><i style="width:${v}%"></i></div><span>${v}</span></div>`).join("")}` : ""}`;
  if (!s.open) s.showModal();
  const draw = () => {
    s.querySelectorAll("[data-v]").forEach((b) => b.classList.toggle("on", b.dataset.v === view));
    $("#lg").innerHTML = view === "day" ? `<span><i style="background:#d2bd90"></i>20 日均線</span><span><i style="background:#7f9fc4"></i>60 日均線</span><span>下方為成交量（張）</span>` : `<span><i style="background:#d2bd90"></i>1 小時均線</span><span>下方為成交量（張）</span>`;
    drawK(code, view);
  };
  s.onclick = (e) => { if (e.target === s || e.target.closest("[data-close]")) s.close(); const b = e.target.closest("[data-v]"); if (b) { view = b.dataset.v; draw(); } };
  if (!daily) [daily, intra] = await Promise.all([load("daily"), load("intraday")]);
  draw();
  clearInterval(liveTimer);
  const w = localStorage.nexusWorker;
  if (w) {
    const tick = async () => {
      try {
        const it = (await (await fetch(`${w.replace(/\/+$/, "")}?codes=${code}`)).json()).items?.[code];
        if (!it || !s.open) return;
        const old = D.quotes[code] || { asks: [], bids: [], ts: 0 };
        $("#bk").innerHTML = book({ ...old, price: it.close, prev: it.prev_close, open: it.open, high: it.high, low: it.low, volume: it.volume, source: "即時 " + it.source, ts: Date.now() / 1000,
          bids: it.best_bid ? [[it.best_bid, 0]] : [], asks: it.best_ask ? [[it.best_ask, 0]] : [] });
      } catch {}
    };
    tick(); liveTimer = setInterval(tick, 5000);
  }
}
$("#sheet").addEventListener("close", () => { clearInterval(liveTimer); render(); });

document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-tab],[data-seg],[data-n],[data-g],[data-z],[data-mode],#forget,#main [data-code],#stage [data-code]");
  if (!t) return;
  const d = t.dataset;
  if (d.tab) { if (d.tab !== tab) { if (tab === "net") leaveNet(); tab = d.tab; render(); scrollTo(0, 0); } }
  else if (d.seg) { seg[tab] = d.seg; render(); if (d.seg === "test" && !BT) { BT = await load("backtest"); render(); } }
  else if (d.n) net ? net.select(d.n) : card(d.n);
  else if (d.g) net?.group(d.g);
  else if (d.z === "full") document.body.classList.toggle("full");
  else if (d.z === "reset") net ? net.reset() : card(null);
  else if (d.z) net?.zoom(d.z === "in" ? 0.68 : 1.47);
  else if ("mode" in d) { netMode = netMode === "sector" ? "move" : "sector"; t.textContent = netMode === "sector" ? "顏色：產業" : "顏色：漲跌"; net?.update(netData(), netMode); }
  else if (t.id === "forget") { await idb("readwrite", (s) => s.delete("key")); location.reload(); }
  else openStock(d.code);
});
document.addEventListener("input", (e) => {
  if (e.target.id !== "find") return;
  const v = e.target.value.trim(), c = v.split(" ")[0].toUpperCase();
  const hit = NAMES[c] ? c : Object.keys(NAMES).find((k) => NAMES[k] === v);
  if (hit && hit !== "t00" && hit !== "0050") { e.target.value = ""; e.target.blur(); net ? net.select(hit) : card(hit); }
});
document.addEventListener("change", (e) => {
  if (e.target.id !== "wk") return;
  const v = e.target.value.trim();
  if (!v) localStorage.removeItem("nexusWorker"); else if (/^https:\/\/[^\s]+$/.test(v)) localStorage.nexusWorker = v; else e.target.value = "";
});

async function refresh() {
  if (document.hidden || $("#pw")) return;
  const d = await load("dashboard");
  if (d && d.updated !== D?.updated) { D = d; daily = intra = null; if (tab === "more") BT = (await load("backtest")) || BT; render(); }
}
render(); refresh();
setInterval(refresh, 90000);
document.addEventListener("visibilitychange", refresh);
