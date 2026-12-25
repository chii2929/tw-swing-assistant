"use strict";
// On GitHub Pages the engine's encrypted output lives on the nexus-state branch; self-hosted it is ./data/.
const gh = location.hostname.endsWith(".github.io")
  ? { owner: location.hostname.split(".")[0], repo: location.pathname.split("/")[1] } : null;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const n0 = (v) => Math.round(v || 0).toLocaleString("en-US");
const px = (v) => (+v).toLocaleString("en-US", { maximumFractionDigits: 2 });
const sg = (v) => (v > 0 ? "+" : "") + n0(v);
const pct = (v, d = 2) => (v > 0 ? "+" : "") + ((v || 0) * 100).toFixed(d) + "%";
const cls = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
const KIND = { swing: "波段", daytrade: "當沖" }, REG = { bull: "多頭", neutral: "震盪", bear: "空頭" };
const FACT = { technical: "技術", strength: "強弱", network: "關聯", flow: "量能", stability: "穩定" };
const NAMES = Object.assign({ "0050": "元大台灣50", t00: "加權指數" }, NET.anchors, ...Object.values(NET.clusters));
const RED = "#d23b34", GREEN = "#14875a", LINE = ["#2f5d8a", "#9aa0a6", "#c08a5a"];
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
let offline = false;
const store = () => (self.caches ? caches.open("nexus-app-data").catch(() => null) : null);
async function fetchRaw(name) {
  const urls = gh ? [
    [`https://api.github.com/repos/${gh.owner}/${gh.repo}/contents/${name}.enc?ref=nexus-state`, { headers: { Accept: "application/vnd.github.raw+json" } }],
    [`https://raw.githubusercontent.com/${gh.owner}/${gh.repo}/nexus-state/${name}.enc`, {}],
  ] : [[`data/${name}.enc`, {}], [`data/${name}.json`, {}]];
  // api.github.com is fresh but limited to 60 calls/hour, so big files go to the CDN first.
  if (gh && name !== "dashboard") urls.reverse();
  for (const [u, o] of urls) {
    try { const r = await fetch(u, { cache: "no-store", ...o }); if (r.ok) {
      const enc = u.includes(".enc"), buf = await r.arrayBuffer();
      if (name === "dashboard") offline = false;
      if (enc) (await store())?.put(`data-${name}`, new Response(buf.slice(0))).catch(() => {});      // still encrypted on the device
      return { enc, buf };
    } } catch {}
  }
  const old = await (await store())?.match(`data-${name}`);
  if (old && name === "dashboard") { offline = true; if (D) $("#state").textContent = "離線　" + D.updated.slice(5, 16); }
  return old ? { enc: true, buf: await old.arrayBuffer() } : null;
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
  $("#main").innerHTML = `<form class="lock"><h1>輸入密碼</h1><p>與 GitHub 上設定的 NEXUS_PASSPHRASE 相同，這台裝置只需輸入一次。</p><input id="pw" type="password" autocomplete="current-password" aria-label="密碼" required><button class="btn main">開啟</button><span id="pwe" class="warn" role="alert"></span></form>`;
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
const empty = (t) => `<p class="empty">${t}</p>`;
const chg = (c) => { const q = D?.quotes[c]; return q && q.prev ? q.price / q.prev - 1 : null; };
const tabs = (o) => `<div class="tabs" role="tablist">${Object.entries(o).map(([k, v]) => `<button role="tab" aria-selected="${k === seg[tab]}" data-seg="${k}">${v}</button>`).join("")}</div>`;
const legend = (names) => `<div class="legend">${names.map((n, i) => `<span><i style="background:${LINE[i]}"></i>${n}</span>`).join("")}</div>`;
const list = (o) => `<dl>${o.map(([k, v, c]) => `<div><dt>${k}</dt><dd class="${c || ""}">${v}</dd></div>`).join("")}</dl>`;
const two = (a, b = "", c = "") => `${a}<small class="${c}">${b}</small>`;
// Tables: first column is the stock (tap opens its chart); every other cell is right-aligned.
const table = (head, rows, foot) => `<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map(([code, ...td]) =>
  `<tr${code ? ` data-code="${esc(code)}"` : ""}>${td.map((t, i) => `<td>${i === 0 && code ? `<button class="cell">${t}</button>` : t}</td>`).join("")}</tr>`).join("")}</tbody>${foot ? `<tfoot><tr>${foot.map((t) => `<td>${t}</td>`).join("")}</tr></tfoot>` : ""}</table>`;
const mk = (el, o = {}) => {
  const c = LightweightCharts.createChart(el, {
    autoSize: true, layout: { background: { color: "transparent" }, textColor: "#63686d", fontSize: 12, fontFamily: "Plex Latin, Plex TC, sans-serif", attributionLogo: false },
    grid: { vertLines: { color: "#f1f2f3" }, horzLines: { color: "#f1f2f3" } }, crosshair: { mode: 0 },
    rightPriceScale: { borderColor: "#dfe1e3" }, timeScale: { borderColor: "#dfe1e3", ...o }, localization: { locale: "zh-TW", dateFormat: "yyyy-MM-dd" },
  });
  charts.push(c); return c;
};
function lines(el, dates, series) {
  const c = mk(el);
  c.applyOptions({ handleScroll: false, handleScale: false });
  series.forEach((v, i) => c.addLineSeries({ color: LINE[i], lineWidth: i ? 1 : 2, priceLineVisible: false, lastValueVisible: false, priceFormat: { type: "custom", formatter: (x) => pct(x, 1) } })
    .setData(dates.map((d, k) => ({ time: d, value: v[k] - 1 })).filter((p) => Number.isFinite(p.value))));
  c.timeScale().fitContent();
}

/* ---------- views ---------- */
const V = {
  home() {
    const k = seg.home, a = D.accounts[k], s = a.stats, p = D.plan, gain = a.equity - a.initial, pos = D.positions.filter((x) => x.kind === k);
    const wait = p.regime && !D.risk.exposure[p.regime], val = pos.reduce((t, x) => t + x.shares * x.price, 0), cost = pos.reduce((t, x) => t + x.cost, 0), pnl = pos.reduce((t, x) => t + x.pnl, 0);
    const alert = D.stopped ? "已停機，不會送出任何委託。在 Telegram 傳 /resume 恢復。" : D.blocked ? `目前不買進：${esc(D.blocked)}` : "";
    return `${tabs({ swing: "波段帳戶", daytrade: "當沖觀察" })}${alert ? `<p class="note">${alert}</p>` : ""}
    <section class="sum"><span>總資產</span><b>${n0(a.equity)}</b><p>本金 ${n0(a.initial)}，累計 <span class="${cls(gain)}">${sg(gain)}（${pct(gain / a.initial)}）</span>，今日 <span class="${cls(a.today)}">${sg(a.today)}</span></p>
      <div class="split" aria-hidden="true"><i style="width:${Math.min(100, (val / a.equity) * 100)}%"></i></div><p class="ends"><span>股票市值 ${n0(val)}</span><span>現金 ${n0(a.cash)}</span></p></section>
    <h2>持股</h2>${pos.length ? table(["股票", "股數", "投入", "損益"], pos.map((x) => [x.code, two(esc(x.name), x.exit ? "等待賣出" : x.code), two(n0(x.shares), "均價 " + px(x.entry)), two(n0(x.cost), "現價 " + px(x.price)), two(`<span class="${cls(x.pnl)}">${sg(x.pnl)}</span>`, pct(x.pnl / x.cost), cls(x.pnl))]),
      ["合計", "", n0(cost), `<span class="${cls(pnl)}">${sg(pnl)}</span>`]) : empty(k === "swing" && wait ? "大盤偏空，系統目前不持股。" : "目前沒有持股。")}
    ${a.curve.length > 1 ? `<h2>與 0050 比較</h2>${legend([KIND[k] + "帳戶", "0050"])}<div id="eq" class="eq"></div>` : ""}
    <h2>帳戶統計</h2>${list([["已平倉", `${s.n} 筆`], ["勝率", s.n ? (s.win_rate * 100).toFixed(0) + "%" : "尚無"], ["獲利因子", s.pf ?? "尚無"], ["目前回撤", (a.drawdown * 100).toFixed(1) + "%"], ["T+2 未交割", sg(a.unsettled)]])}`;
  },
  pick() {
    const p = D.plan, wait = p.regime && !D.risk.exposure[p.regime];
    const body = {
      advice() {
        const l = (p.picks || []).slice(0, D.risk.positions);
        return `${p.regime ? `<p class="lead">${wait ? `大盤${REG[p.regime]}，建議先不買。以下僅供觀察。` : `大盤${REG[p.regime]}，可依下表分批買進。`}</p><p class="dim">依 ${esc(p.asof)} 收盤計算，加權指數 ${n0(p.index)}（${pct(p.index_ret)}）。股數以目前模擬帳戶平均分配。</p>` : ""}
        ${l.length ? table(["股票", "買進上限", "股數", "約需金額"], l.map((x) => [x.code, two(esc(x.name), x.code), two(px(x.limit), "停損 " + px(x.stop)), x.veto ? "不買" : wait ? "—" : n0(x.shares), x.veto ? `<small class="wraps">${esc(x.veto)}</small>` : wait ? "—" : two(n0(x.amount), "評分 " + Math.round(x.score))])) : empty("沒有股票通過條件。")}`;
      },
      rank: () => table(["股票", "產業", "漲跌", "評分"], D.rank.map((x) => { const c = chg(x.code); return [x.code, two(esc(x.name), x.code), `<span class="dim">${esc(x.cluster)}</span>`, `<span class="${cls(c)}">${c == null ? "—" : pct(c)}</span>`, Math.round(x.score)]; })),
      news() {
        const im = Object.entries(p.impacts || {}), g = (f) => im.filter(([, v]) => f(v)).slice(0, 6).map(([c, v]) => `<button class="link" data-code="${c}">${esc(NAMES[c])} <span class="${cls(v)}">${v > 0 ? "+" : ""}${v}</span></button>`).join("");
        const good = g((v) => v > 0), bad = g((v) => v < 0);
        return `${good ? `<h2>可能受惠</h2><p class="links">${good}</p>` : ""}${bad ? `<h2>可能受害</h2><p class="links">${bad}</p>` : ""}<h2>新聞</h2>${D.news.slice(0, 50).map((x) => `<a class="item" href="${/^https:\/\//.test(x.url) ? esc(x.url) : "#"}" target="_blank" rel="noopener">${esc(x.title)}<small>${esc(x.time)}　${x.codes.map((c) => esc(NAMES[c])).join("、")}　<span class="${cls(x.score)}">${x.score > 0 ? "偏多" : x.score < 0 ? "偏空" : ""}</span></small></a>`).join("") || empty("尚無新聞。")}`;
      },
    }[seg.pick]();
    return tabs({ advice: "建議", rank: "排名", news: "新聞" }) + body;
  },
  log() {
    const body = {
      trades: () => D.trades.length && table(["股票", "股數", "買 → 賣", "損益"], D.trades.map((t) => [t.code, two(esc(t.name), `${esc(t.out.slice(5, 10))} ${KIND[t.kind]}`), two(n0(t.shares), "投入 " + n0(t.shares * t.entry)), two(`${px(t.entry)} → ${px(t.exit)}`, esc(t.why)), two(`<span class="${cls(t.pnl)}">${sg(t.pnl)}</span>`, pct(t.ret), cls(t.ret))])),
      fills: () => D.fills.length && table(["股票", "買賣", "股數", "金額"], D.fills.map((f) => [f.code, two(esc(f.name), esc(f.t.slice(5, 16))), f.side === "buy" ? "買進" : "賣出", two(n0(f.shares), "@ " + px(f.price)), n0(f.shares * f.price)])),
      diary: () => D.diary.map((d) => `<article><h3>${esc(d.date)}　${esc(d.kind)}</h3><pre>${esc(d.text)}</pre><small>${d.ai ? "由 AI 撰寫" : "由規則產生"}</small></article>`).join(""),
      journal: () => D.journal.map((j) => `<article><small>${esc(j.t.slice(5, 16))}　${esc(j.kind)}</small><pre>${esc(j.text)}</pre></article>`).join(""),
    }[seg.log]();
    return tabs({ trades: "已平倉", fills: "成交", diary: "日記", journal: "系統" }) + (body || empty("尚無紀錄。"));
  },
  more() {
    const body = {
      test() {
        if (!BT) return empty("尚未完成第一次回測，週三晚間與週末會自動執行。");
        const s = BT.swing, d = BT.daytrade, r = (n, m) => [null, n, pct(m.cagr, 1), m.sharpe, (m.max_drawdown * 100).toFixed(1) + "%"];
        return `<p class="lead">波段策略目前${s.oos.sharpe > s.benchmark_0050.sharpe ? "優於" : "沒有贏過"} 0050。</p><p class="dim">只計算選參數時沒看過的期間，已扣稅費與滑價。股票池是現在的熱門股，歷史報酬會偏高。</p>
        ${legend(["波段策略", "0050", "同股票池平均"])}<div id="bt" class="eq tall"></div>${table(["", "年化", "Sharpe", "最大回撤"], [r("波段策略", s.oos), r("0050", s.benchmark_0050), r("同池平均", s.equal_weight_universe)])}
        <h2>當沖觀察</h2>${list([["平均每筆淨利", pct(d.avg_ret), cls(d.avg_ret)], ["勝率", (d.win_rate * 100).toFixed(0) + "%"], ["筆數", `${d.trades}（近 ${d.days} 日）`], ["t 值", `${d.t_stat}，需達 2`]])}
        <h2>各區段報酬</h2>${list(s.segments.map((g) => [`${g.from}　${g.trades} 筆`, pct(g.ret, 1), cls(g.ret)]))}`;
      },
      live: () => `<p class="lead">${D.gate.passed ? "門檻已全部通過。" : "實盤鎖定中。"}</p><p class="dim">${D.gate.passed ? "仍需在主機端開啟實盤設定才會送出真實委託。" : "全部通過前，即使填了券商金鑰也只會模擬。"}</p>${list(D.gate.checks.map((c) => [esc(c.label), `${esc(c.value)}　${c.ok ? "通過" : "未達"}`, c.ok ? "" : "dim"]))}
        <h2>風險控管</h2>${list([["最多持股", D.risk.positions + " 檔"], ["同產業上限", D.risk.max_per_cluster + " 檔"], ["空頭時持股比重", D.risk.exposure.bear * 100 + "%"], ["單日虧損停手", (D.risk.daily_loss_halt * 100).toFixed(0) + "%"], ["回撤熔斷", `${(D.risk.dd_halt * 100).toFixed(0)}%，暫停 ${D.risk.halt_days} 個交易日`]])}`,
      set() {
        const u = D.ai_usage;
        return `${list([["交易模式", esc(D.broker)], ["報價來源", esc(D.feed)], ["AI 今日呼叫", (u?.calls || 0) + " 次"], ["AI 累計 Token", n0(u?.tokens_total)]])}
        <h2>Telegram 指令</h2>${list([["/status", "帳戶現況"], ["/advice", "投資建議"], ["/trades", "最近交易"], ["/review", "請 AI 覆盤"], ["/pause", "暫停買進，停損照常"], ["/stop", "完全停機，停損也會停"], ["/flat", "全部平倉並暫停"], ["/resume", "恢復運作"]])}
        <h2>秒級報價（選用）</h2><p class="dim">填入 Cloudflare Worker 網址後，個股頁每 5 秒更新一次。</p><input id="wk" type="url" aria-label="Worker 網址" placeholder="https://….workers.dev" value="${esc(localStorage.nexusWorker || "")}">
        ${key ? `<h2>隱私</h2><p class="dim">資料以密碼加密，只在這台裝置上解開。</p><button class="btn" id="forget">登出這台裝置</button>` : ""}
        <p class="dim foot">圖表使用 <a href="https://www.tradingview.com/" target="_blank" rel="noopener">TradingView</a> Lightweight Charts，字型為 IBM Plex Sans TC。</p>`;
      },
    }[seg.more]();
    return tabs({ test: "回測", live: "實盤門檻", set: "設定" }) + body;
  },
};
const I = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const NAV = {
  home: ["帳戶", I('<path d="M4 7h16v12H4zM4 7l11-3v3M15 13h2"/>')],
  pick: ["選股", I('<path d="M5 6h14M5 12h9M5 18h5"/>')],
  net: ["關聯圖", I('<circle cx="6" cy="7" r="2.5"/><circle cx="18" cy="9" r="2.5"/><circle cx="10" cy="18" r="2.5"/><path d="M8.4 7.4l7.2 1.2M7 9.3l2.2 6.3M16.4 10.9l-4.7 5.3"/>')],
  log: ["紀錄", I('<path d="M6 4h12v16H6zM9 9h6M9 13h6"/>')],
  more: ["更多", I('<path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="3"/>')],
};

/* ---------- network ---------- */
const SECTOR = [["#8ba0b4", "晶圓代工 IC設計 封測 半導體設備 記憶體"], ["#c2a596", "AI伺服器 散熱機殼 PCB載板 網通光通訊"], ["#a0ae9b", "蘋果光學 面板 電源重電"], ["#aaa1b6", "機器人軍工 航運"], ["#c9bb97", "金融 傳產內需"]];
let net = null, netMode = "sector";
const netData = () => Object.fromEntries(Object.keys(NAMES).map((c) => { const q = D.quotes[c]; return [c, { ret: NET.anchors[c] ? D.plan.anchors?.[c] ?? null : chg(c), turnover: q ? q.price * q.volume : 0 }]; }));
const paintMode = () => document.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-selected", b.dataset.mode === netMode));
function leaveNet() { net?.destroy(); net = null; $("#stage").hidden = true; $("#stage").innerHTML = ""; document.body.classList.remove("full"); }
async function enterNet() {
  const st = $("#stage"); st.hidden = false;
  st.innerHTML = `<div id="view"></div><div class="ntop"><input id="find" list="codes" placeholder="搜尋股票" aria-label="搜尋股票或代號" autocomplete="off"><datalist id="codes">${Object.entries(NAMES).filter(([c]) => c !== "t00" && c !== "0050").map(([c, n]) => `<option value="${c} ${esc(n)}">`).join("")}</datalist>
    <div class="pair" role="tablist" aria-label="顏色依據"><button role="tab" data-mode="sector">產業</button><button role="tab" data-mode="move">漲跌</button></div></div>
    <div class="nctl">${[["in", "放大", '<path d="M12 5v14M5 12h14"/>'], ["out", "縮小", '<path d="M5 12h14"/>'], ["reset", "回到全景", '<path d="M4 11l8-7 8 7M6 10v9h12v-9"/>'], ["full", "全螢幕", '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>']].map(([k, l, d]) => `<button class="ic" data-z="${k}" aria-label="${l}">${I(d)}</button>`).join("")}</div><div id="ncard"></div>`;
  paintMode();
  const groups = [{ name: "美股領先", core: true, color: "#7a7f84", members: Object.entries(NET.anchors).map(([code, name]) => ({ code, name })) },
    ...SECTOR.flatMap(([color, gs]) => gs.split(" ").map((name) => ({ name, color, members: Object.entries(NET.clusters[name]).map(([code, n]) => ({ code, name: n })) })))];
  try {
    const m = await import("./net3d.js");
    if (tab !== "net" || net || !$("#view")) return;
    net = m.mount($("#view"), { groups, edges: NET.edges, quotes: netData(), onSelect: card });
    net.update(netData(), netMode);
  } catch (e) { console.warn(e); if ($("#view")) $("#view").innerHTML = `<p class="lock">這台裝置無法顯示 3D 畫面，可用上方搜尋查看個股關聯。</p>`; }
}
function card(c) {
  const el = $("#ncard"); if (!el) return;
  if (!c) { el.innerHTML = ""; return; }
  const r = netData()[c]?.ret, q = D.quotes[c], names = (l) => l.map((x) => `<button class="link" data-n="${esc(x)}">${esc(NAMES[x])}</button>`).join("");
  const a = NET.edges.filter((e) => e[1] === c).map((e) => e[0]), b = NET.edges.filter((e) => e[0] === c).map((e) => e[1]);
  el.innerHTML = `<div class="ncard"><div class="nhead"><b>${esc(NAMES[c])}</b><span class="dim">${esc(c)}</span><span class="${cls(r)}">${q ? px(q.price) + "　" : ""}${r == null ? "" : pct(r)}</span><button class="ic" data-z="clear" aria-label="關閉">${I('<path d="M6 6l12 12M18 6L6 18"/>')}</button></div>
    ${a.length ? `<div class="rel"><small>上游／領先</small><p class="links">${names(a)}</p></div>` : ""}${b.length ? `<div class="rel"><small>受它影響</small><p class="links">${names(b)}</p></div>` : ""}
    ${NET.anchors[c] ? "" : `<button class="btn main" data-code="${esc(c)}">看 K 線</button>`}</div>`;
}

function render() {
  if ($("#pw") || document.activeElement?.id === "wk") return;
  $("#nav").innerHTML = Object.entries(NAV).map(([k, [t, i]]) => `<button data-tab="${k}" ${k === tab ? 'aria-current="page"' : ""}>${i}${t}</button>`).join("");
  $("#title").textContent = NAV[tab][0];
  if (!D) { $("#main").innerHTML = empty("正在讀取資料。若系統剛啟用，第一次執行完成後會自動出現。"); return; }
  $("#state").textContent = `${offline ? "離線" : D.stopped ? "已停機" : D.paused ? "暫停買進" : D.broker}　${D.updated.slice(5, 16)}`;
  if (tab === "net") { if (net) net.update(netData(), netMode); else if ($("#stage").hidden) { $("#main").innerHTML = ""; enterNet(); } return; }
  if ($("#stock").open) return;
  charts.forEach((c) => c.remove()); charts = [];
  $("#main").innerHTML = V[tab]();
  if ($("#eq")) {
    const a = D.accounts[seg.home], b0 = a.curve.find((e) => e.bench)?.bench;
    lines($("#eq"), a.curve.map((e) => e.date), [a.curve.map((e) => e.equity / a.initial), a.curve.map((e) => e.bench / b0)]);
  }
  if ($("#bt")) { const c = BT.swing.curve; lines($("#bt"), c.dates, [c.strategy, c.benchmark, c.universe]); }
}

/* ---------- stock page ---------- */
const MA = [[5, "#d08a2e"], [20, "#2f5d8a"], [60, "#8a5fa8"]], hist = {};
let liveTimer, kchart = null, vchart = null;
const lots = (v) => (v >= 1e4 ? (v / 1e4).toFixed(v >= 1e5 ? 0 : 1) + "萬張" : n0(v) + "張");
function dropK() { for (const c of [kchart, vchart]) if (c) c.remove(); charts = charts.filter((c) => c !== kchart && c !== vchart); kchart = vchart = null; }
function group(bars, unit) {          // daily bars -> weekly / monthly
  const out = [];
  let last = null;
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
  const bars = [...m.values()].sort((a, b) => (a.time < b.time ? -1 : 1)), q = D.quotes[code];
  if (q?.open && bars.length && q.date > bars.at(-1).time) bars.push({ time: q.date, open: q.open, high: q.high, low: q.low, close: q.price, v: q.volume });
  return view === "day" ? bars : group(bars, view);
}
function drawK(code, view) {
  const el = $("#k"); if (!el) return;
  dropK();
  el.innerHTML = $("#vol").innerHTML = "";
  const bars = barsOf(code, view);
  if (!bars.length) { el.innerHTML = empty(view === "min" ? "今天還沒有盤中資料。" : "尚無日線資料。"); $("#ohlc").innerHTML = $("#mas").innerHTML = ""; return; }
  const c = (kchart = mk(el, { timeVisible: view === "min", rightOffset: 4 }));
  const k = c.addCandlestickSeries({ priceFormat: { type: "custom", minMove: 0.01, formatter: px }, upColor: RED, borderUpColor: RED, wickUpColor: RED, downColor: GREEN, borderDownColor: GREEN, wickDownColor: GREEN });
  k.priceScale().applyOptions({ scaleMargins: { top: 0.06, bottom: 0.06 } });
  k.setData(bars);
  // Volume has its own chart below, so its lot scale is readable; both share zoom, scroll and crosshair.
  const vc = (vchart = mk($("#vol"), { timeVisible: view === "min", rightOffset: 4 }));
  const v = vc.addHistogramSeries({ priceLineVisible: false, priceFormat: { type: "custom", minMove: 1, formatter: lots } });
  v.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0 } });
  v.setData(bars.map((b) => ({ time: b.time, value: b.v / 1000, color: b.close >= b.open ? RED : GREEN })));
  c.applyOptions({ rightPriceScale: { minimumWidth: 74 }, timeScale: { visible: false } }); vc.applyOptions({ rightPriceScale: { minimumWidth: 74 } });
  let busy = false;
  for (const [x, y] of [[c, vc], [vc, c]]) x.timeScale().subscribeVisibleLogicalRangeChange((r) => { if (busy || !r) return; busy = true; y.timeScale().setVisibleLogicalRange(r); busy = false; });
  const ma = MA.map(([n, color]) => {
    let s = 0; const vals = bars.map((b, i) => { s += b.close - (i >= n ? bars[i - n].close : 0); return i >= n - 1 ? s / n : null; });
    c.addLineSeries({ color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }).setData(bars.map((b, i) => ({ time: b.time, value: vals[i] })).filter((x) => x.value != null));
    return vals;
  });
  const p = D.positions.find((x) => x.code === code);
  if (p) { k.createPriceLine({ price: p.entry, color: "#1b1d1f", lineStyle: 2, lineWidth: 1, title: "" }); k.createPriceLine({ price: p.stop, color: "#9aa0a6", lineStyle: 2, lineWidth: 1, title: "" }); }
  const slot = (f) => { const [d, t] = f.t.split(" "); return view === "min" ? Math.floor(Date.parse(`${d}T${t}Z`) / 3e5) * 300 : bars.filter((b) => b.time <= d).at(-1)?.time; };
  const mark = D.fills.filter((f) => f.code === code).map((f) => ({ time: slot(f), position: f.side === "buy" ? "belowBar" : "aboveBar", color: "#1b1d1f", shape: f.side === "buy" ? "arrowUp" : "arrowDown", text: `${f.side === "buy" ? "買" : "賣"} ${n0(f.shares)} 股` }))
    .filter((m) => m.time && m.time >= bars[0].time).reverse();
  if (mark.length > 4) mark.forEach((m) => (m.text = m.text[0]));      // crowded: share counts are listed below the chart
  if (mark.length) k.setMarkers(mark);
  const n = view === "min" ? bars.length : Math.min(bars.length, 80);
  c.timeScale().setVisibleLogicalRange({ from: bars.length - n, to: bars.length + 3 });
  const at = new Map(bars.map((b, i) => [String(b.time), i]));
  const show = (i) => {
    const b = bars[i], prev = bars[i - 1]?.close ?? b.open, r = b.close / prev - 1, t = view === "min" ? new Date(b.time * 1000).toISOString().slice(11, 16) : view === "month" ? b.time.slice(0, 7) : b.time.slice(2).replaceAll("-", "/");
    $("#ohlc").innerHTML = `<span>${t}</span>${[["開", b.open], ["高", b.high], ["低", b.low], ["收", b.close]].map(([a, x]) => `<span>${a} <b class="${cls(x - prev)}">${+x.toFixed(2)}</b></span>`).join("")}<span class="${cls(r)}">${pct(r)}</span>`;
    const five = bars.slice(Math.max(0, i - 4), i + 1);
    $("#vr").innerHTML = `<span class="${b.close >= b.open ? "up" : "down"}">${n0(b.v / 1000)} 張</span>　5 根均量 ${n0(five.reduce((x, o) => x + o.v, 0) / five.length / 1000)} 張`;
    $("#mas").innerHTML = MA.map(([m, col], j) => `<span style="color:${col}">MA${m} ${ma[j][i] == null ? "—" : px(ma[j][i])}</span>`).join("") + (p ? `<span class="hold"><i></i>成本 ${px(p.entry)}，${n0(p.shares)} 股</span><span class="hold s"><i></i>停損 ${px(p.stop)}</span>` : "");
  };
  show(bars.length - 1);
  const move = (o, series, val) => (e) => { const t = e.time && (typeof e.time === "object" ? `${e.time.year}-${String(e.time.month).padStart(2, "0")}-${String(e.time.day).padStart(2, "0")}` : e.time); const i = at.get(String(t)); show(i ?? bars.length - 1); if (e.sourceEvent || e.point) i == null ? o.clearCrosshairPosition() : o.setCrosshairPosition(val(bars[i]), bars[i].time, series); };
  c.subscribeCrosshairMove(move(vc, v, (b) => b.v / 1000)); vc.subscribeCrosshairMove(move(c, k, (b) => b.close));
}
function quoteHead(q) {
  if (!q) return "";
  const r = q.price / q.prev - 1;
  return `<b class="${cls(r)}">${px(q.price)}</b><span class="${cls(r)}">${px(q.price - q.prev) > "0" && r > 0 ? "+" : ""}${px(q.price - q.prev)}　${pct(r)}</span>`;
}
function book(q) {
  if (!q) return empty("尚無報價。");
  const mx = Math.max(1, ...q.asks.map((x) => x[1]), ...q.bids.map((x) => x[1])), rows = Array.from({ length: Math.max(1, Math.min(5, Math.max(q.asks.length, q.bids.length))) }, (_, i) => [q.bids[i], q.asks[i]]);
  const vol = (x, s) => `<td class="${s}">${x ? `<i style="width:${(x[1] / mx) * 100}%"></i><span>${n0(x[1])}</span>` : ""}</td>`, p = (x) => `<td class="${x ? cls(x[0] - q.prev) : ""}">${x ? px(x[0]) : "—"}</td>`;
  return `<table class="book"><thead><tr><th>買量（張）</th><th>買價</th><th>賣價</th><th>賣量（張）</th></tr></thead><tbody>${rows.map(([b, a]) => `<tr>${vol(b, "b")}${p(b)}${p(a)}${vol(a, "a")}</tr>`).join("")}</tbody></table>
    <p class="dim">${esc(q.source)}，${new Date(q.ts * 1000).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" })}</p>`;
}
async function openStock(code) {
  const s = $("#stock"), r = D.rank.find((x) => x.code === code), pos = D.positions.filter((x) => x.code === code), fills = D.fills.filter((f) => f.code === code);
  let view = "day";
  s.classList.remove("wide");
  s.innerHTML = `<div class="shead"><button class="ic" data-close aria-label="返回">${I('<path d="M15 5l-7 7 7 7"/>')}</button><div><b>${esc(NAMES[code] || code)}</b><small>${esc(code)}</small></div><div class="q" id="qh">${quoteHead(D.quotes[code])}</div></div>
    <div class="kbar"><div class="tabs" role="tablist">${[["min", "5 分"], ["day", "日"], ["week", "週"], ["month", "月"]].map(([k, t]) => `<button role="tab" data-v="${k}">${t}</button>`).join("")}</div><button class="ic" data-wide aria-label="放大圖表">${I('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>')}</button></div>
    <div id="ohlc" class="read"></div><div id="mas" class="read"></div><div id="k"></div><div class="read vh"><b>成交量</b><span id="vr"></span></div><div id="vol"></div>
    <div class="below">${pos.map((x) => `<h2>${KIND[x.kind]}持股</h2>${list([["持有股數", n0(x.shares) + " 股"], ["投入金額", n0(x.cost) + " 元"], ["買進均價", px(x.entry)], ["目前市值", n0(x.shares * x.price) + " 元"], ["未實現損益", `${sg(x.pnl)}（${pct(x.pnl / x.cost)}）`, cls(x.pnl)], ["停損價", px(x.stop)]])}`).join("")}
    <h2>委買委賣</h2><div id="bk">${book(D.quotes[code])}</div>
    ${fills.length ? `<h2>交易明細</h2>${table(["時間", "買賣", "股數", "金額"], fills.map((f) => [null, two(esc(f.t.slice(5, 10)), esc(f.t.slice(11, 16))), f.side === "buy" ? "買進" : "賣出", two(n0(f.shares), "@ " + px(f.price)), n0(f.shares * f.price)]))}` : ""}
    ${r ? `<h2>評分 ${r.score}</h2>${Object.entries(r.factors).map(([k, v]) => `<div class="fac"><span>${FACT[k]}</span><i><u style="width:${v}%"></u></i><span>${v}</span></div>`).join("")}` : ""}</div>`;
  if (!s.open) s.showModal();
  s.scrollTop = 0;
  const draw = () => { s.querySelectorAll("[data-v]").forEach((b) => b.setAttribute("aria-selected", b.dataset.v === view)); drawK(code, view); };
  s.onclick = (e) => {
    if (e.target.closest("[data-close]")) return s.classList.contains("wide") ? s.classList.remove("wide") : s.close();
    if (e.target.closest("[data-wide]")) return s.classList.toggle("wide");
    const b = e.target.closest("[data-v]"); if (b) { view = b.dataset.v; draw(); }
  };
  if (!daily) [daily, intra] = await Promise.all([load("daily"), load("intraday")]);
  draw();
  if (!hist[code]) { hist[code] = await load("k_" + code); if (hist[code] && s.open && view !== "min") draw(); }
  clearInterval(liveTimer);
  const w = localStorage.nexusWorker;
  if (w) {
    const tick = async () => {
      try {
        const it = (await (await fetch(`${w.replace(/\/+$/, "")}?codes=${code}`)).json()).items?.[code];
        if (!it || !s.open) return;
        const q = { ...(D.quotes[code] || {}), price: it.close, prev: it.prev_close, open: it.open, high: it.high, low: it.low, volume: it.volume, source: "即時 " + it.source, ts: Date.now() / 1000,
          bids: it.best_bid ? [[it.best_bid, 0]] : [], asks: it.best_ask ? [[it.best_ask, 0]] : [] };
        $("#qh").innerHTML = quoteHead(q); $("#bk").innerHTML = book(q);
      } catch {}
    };
    tick(); liveTimer = setInterval(tick, 5000);
  }
}
$("#stock").addEventListener("close", () => { clearInterval(liveTimer); dropK(); render(); });

document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-tab],[data-seg],[data-n],[data-z],[data-mode],#forget,#main [data-code],#stage [data-code]");
  if (!t) return;
  const d = t.dataset;
  if (d.tab) { if (d.tab !== tab) { if (tab === "net") leaveNet(); tab = d.tab; render(); scrollTo(0, 0); if (tab === "more" && !BT) { BT = await load("backtest"); render(); } } }
  else if (d.seg) { seg[tab] = d.seg; render(); }
  else if (d.n) net ? net.select(d.n) : card(d.n);
  else if (d.z === "full") document.body.classList.toggle("full");
  else if (d.z === "clear") net ? net.select(null) : card(null);
  else if (d.z === "reset") net ? net.reset() : card(null);
  else if (d.z) net?.zoom(d.z === "in" ? 0.68 : 1.47);
  else if (d.mode) { netMode = d.mode; paintMode(); net?.update(netData(), netMode); }
  else if (t.id === "forget") { await idb("readwrite", (s) => s.delete("key")); await self.caches?.delete("nexus-app-data"); location.reload(); }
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
  else if (d && !offline && $("#state").textContent.startsWith("離線")) render();
}
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
render(); refresh();
setInterval(refresh, 90000);
document.addEventListener("visibilitychange", refresh);
