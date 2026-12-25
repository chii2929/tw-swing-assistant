"use strict";
// On GitHub Pages the engine's output lives on the nexus-state branch; on a self-hosted server it is ./data/.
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
let D = null, daily = null, intra = null, BT = null, tab = "home", sub = "trades", charts = [];

async function load(name) {
  const urls = gh ? [
    [`https://api.github.com/repos/${gh.owner}/${gh.repo}/contents/${name}?ref=nexus-state`, { headers: { Accept: "application/vnd.github.raw+json" } }],
    [`https://raw.githubusercontent.com/${gh.owner}/${gh.repo}/nexus-state/${name}`, {}],
  ] : [[`data/${name}`, {}]];
  // api.github.com is fresh but limited to 60 calls/hour, so big files go to the CDN first.
  if (gh && name !== "dashboard.json") urls.reverse();
  for (const [u, o] of urls) {
    try { const r = await fetch(u, { cache: "no-store", ...o }); if (r.ok) return await r.json(); } catch {}
  }
  return null;
}

const row = (code, left, right) => `<button class="row" data-code="${esc(code)}"><span>${left}</span><span>${right}</span></button>`;
const empty = (t) => `<p class="dim">${t}</p>`;
const chg = (c) => { const q = D.quotes[c]; return q && q.prev ? q.price / q.prev - 1 : null; };
const mk = (el, o = {}) => {
  const c = LightweightCharts.createChart(el, {
    autoSize: true, layout: { background: { color: "transparent" }, textColor: "#94a3b8", fontSize: 11 },
    grid: { vertLines: { color: "#1b2536" }, horzLines: { color: "#1b2536" } },
    rightPriceScale: { borderColor: "#243044" }, timeScale: { borderColor: "#243044", ...o }, localization: { locale: "zh-TW", dateFormat: "yyyy-MM-dd" },
  });
  charts.push(c); return c;
};
const LINE = ["#338ced", "#e76624", "#00a888"];
function lines(el, dates, series) {
  const c = mk(el);
  series.forEach(([, v], i) => c.addLineSeries({ color: LINE[i], lineWidth: 2, priceLineVisible: false, priceFormat: { type: "custom", formatter: (x) => pct(x, 1) } })
    .setData(dates.map((d, k) => ({ time: d, value: v[k] - 1 })).filter((p) => Number.isFinite(p.value))));
  c.timeScale().fitContent();
}
const legend = (names) => `<div class="legend">${names.map((n, i) => `<span><i style="background:${LINE[i]}"></i>${n}</span>`).join("")}</div>`;

const V = {
  home() {
    const p = D.plan, alert = D.stopped ? "已停機，不會送出任何委託。Telegram 傳 /resume 恢復" : D.blocked ? "目前不開新倉：" + D.blocked : "";
    const acct = (k, title) => {
      const a = D.accounts[k], s = a.stats, tot = a.equity / a.initial - 1;
      return `<div class="card hero"><span class="dim">${title} NT$</span><b>${n0(a.equity)}</b><span class="${cls(tot)}">${sg(a.equity - a.initial)}（${pct(tot)}）</span>
      <span class="dim">　今日 </span><span class="${cls(a.today)}">${sg(a.today)}</span>
      <div class="kv"><div><small>現金</small>${n0(a.cash)}</div><div><small>T+2 未交割</small>${sg(a.unsettled)}</div><div><small>持股比重</small>${(a.exposure * 100).toFixed(0)}%</div>
      <div><small>勝率</small>${s.n ? (s.win_rate * 100).toFixed(0) + "%" : "—"}</div><div><small>獲利因子</small>${s.pf ?? "—"}</div><div><small>目前回撤</small>${(a.drawdown * 100).toFixed(1)}%</div></div></div>`;
    };
    return `${alert ? `<div class="card warn">⚠️ ${esc(alert)}</div>` : ""}${acct("swing", "波段帳戶")}${acct("daytrade", "當沖觀察帳戶")}
    ${D.accounts.swing.curve.length > 1 ? `<h2>累計報酬</h2><div class="card">${legend(["波段", "0050", "當沖觀察"])}<div id="eq" class="eq"></div></div>` : ""}
    <h2>持倉 ${D.positions.length} 檔</h2><div class="card">${D.positions.map((x) => row(x.code, `${esc(x.name)} ${x.code} <span class="chip">${KIND[x.kind]}</span><small>${n0(x.shares)} 股｜成本 ${x.entry}｜停損 ${(+x.stop).toFixed(2)}${x.exit ? "｜待出場：" + esc(x.exit) : ""}</small>`,
      `${x.price}<small class="${cls(x.pnl)}">${sg(x.pnl)}（${pct(x.pnl / x.cost)}）</small>`)).join("") || empty("目前空手")}</div>
    <h2>投資建議</h2><div class="card">${p.regime ? `<p style="margin:0 0 6px">大盤<b>${REG[p.regime]}</b>｜加權 ${n0(p.index)} <span class="${cls(p.index_ret)}">${pct(p.index_ret)}</span><br><span class="dim">依 ${esc(p.asof)} 收盤計算，每週第一個交易日換股</span>${D.risk.exposure[p.regime] ? "" : "<br>大盤偏空，建議空手。以下只是觀察名單，現在不買。"}</p>` : ""}
      ${(p.picks || []).slice(0, 8).map((x) => row(x.code, `${x.veto ? "⛔" : D.risk.exposure[p.regime] ? "✅" : "👀"} ${esc(x.name)} ${x.code}<small>${x.veto ? "否決：" + esc(x.veto) : `買進上限 ${x.limit}｜停損 ${x.stop}`}</small>`, `${x.score}<small>${esc(x.cluster)}</small>`)).join("") || empty("沒有股票通過條件，建議觀望。")}</div>
    <h2>全部排名</h2><div class="card">${D.rank.slice(0, 30).map((x) => { const c = chg(x.code); return row(x.code, `${esc(x.name)} ${x.code}<small>${Object.entries(x.factors).map(([k, v]) => FACT[k] + v).join("　")}</small>`,
      `${x.score}<small class="${cls(c)}">${c == null ? x.close : pct(c)}</small>`); }).join("") || empty("尚未產生")}</div>`;
  },
  net() {
    const W = 860, H = 900, pos = {}, cl = Object.entries(NET.clusters);
    cl.forEach(([k, m], i) => {
      const cx = 120 + (i % 4) * 207, cy = 175 + Math.floor(i / 4) * 200, ks = Object.keys(m);
      pos["_" + k] = [cx, cy];
      ks.forEach((c, j) => { const t = (j / ks.length) * 2 * Math.PI - Math.PI / 2; pos[c] = [cx + 66 * Math.cos(t), cy + 66 * Math.sin(t)]; });
    });
    Object.keys(NET.anchors).forEach((a, i) => (pos[a] = [60 + i * 92, 34]));
    const col = (c) => { const r = NET.anchors[c] ? D.plan.anchors?.[c] : chg(c); return r == null ? "#475569" : r > 0.0005 ? "var(--up)" : r < -0.0005 ? "var(--down)" : "#94a3b8"; };
    return `<p class="dim">線條代表供應鏈領先關係，點股票可標示它的上下游。上排為美股夜盤領先指標。紅漲綠跌。</p><div class="card scroll"><svg id="net" viewBox="0 0 ${W} ${H}" style="min-width:720px;width:100%">
      ${NET.edges.map(([a, b, w]) => `<line data-e="${a} ${b}" x1="${pos[a][0]}" y1="${pos[a][1]}" x2="${pos[b][0]}" y2="${pos[b][1]}" stroke="#94a3b8" stroke-width="${w}" opacity=".16"/>`).join("")}
      ${cl.map(([k]) => `<text x="${pos["_" + k][0]}" y="${pos["_" + k][1] + 4}" text-anchor="middle" style="fill:#94a3b8">${k}</text>`).join("")}
      ${Object.keys(pos).filter((c) => c[0] !== "_").map((c) => `<g class="n" data-n="${c}"><circle cx="${pos[c][0]}" cy="${pos[c][1]}" r="16" fill="transparent"/><circle cx="${pos[c][0]}" cy="${pos[c][1]}" r="7" fill="${col(c)}" stroke="var(--card)" stroke-width="2"/><text x="${pos[c][0]}" y="${pos[c][1] + 19}" text-anchor="middle">${esc(NAMES[c])}</text></g>`).join("")}</svg></div><div id="nodeinfo"></div>`;
  },
  news() {
    const im = Object.entries(D.plan.impacts || {});
    const list = (f, t) => `<h2>${t}</h2><div class="card">${im.filter(([, v]) => f(v)).slice(0, 8).map(([c, v]) => row(c, `${esc(NAMES[c])} ${c}`, `<span class="${cls(v)}">${v > 0 ? "+" : ""}${v}</span>`)).join("") || empty("無")}</div>`;
    return `<p class="dim">新聞標題以財經詞庫判讀，再沿供應鏈往下游擴散兩層。</p>${list((v) => v > 0, "利多擴散")}${list((v) => v < 0, "利空警戒")}
    <h2>最新消息</h2><div class="card">${D.news.slice(0, 50).map((x) => `<a class="row" href="${/^https:\/\//.test(x.url) ? esc(x.url) : "#"}" target="_blank" rel="noopener"><span>${esc(x.title)}<small>${esc(x.time)}${x.codes.length ? "｜" + x.codes.map((c) => esc(NAMES[c])).join("、") : ""}</small></span><span class="${cls(x.score)}">${x.score > 0 ? "利多" : x.score < 0 ? "利空" : "中性"}</span></a>`).join("") || empty("尚無新聞")}</div>`;
  },
  test() {
    if (!BT) return empty("尚未完成第一次回測。週三晚間與週末會自動執行。");
    const s = BT.swing, d = BT.daytrade, r = (n, m) => `<tr><td>${n}</td><td class="${cls(m.cagr)}">${pct(m.cagr, 1)}</td><td>${m.sharpe}</td><td>${(m.max_drawdown * 100).toFixed(1)}%</td></tr>`;
    return `<p class="dim">只計算「選參數時沒看過」的期間，已扣手續費、稅與滑價。股票池是現在的熱門股，歷史報酬會偏高，請同時對照 0050 與「同股票池平均」。</p>
    <div class="card">${legend(["波段策略", "0050", "同股票池平均"])}<div id="bt" class="chart"></div></div>
    <div class="card scroll"><table><tr><th>${s.period.join("～")}</th><th>年化</th><th>Sharpe</th><th>最大回撤</th></tr>${r("波段策略", s.oos)}${r("0050", s.benchmark_0050)}${r("同股票池平均", s.equal_weight_universe)}</table>
    <p class="dim">交易 ${s.oos.trades} 筆｜勝率 ${(s.oos.win_rate * 100).toFixed(0)}%｜獲利因子 ${s.oos.profit_factor ?? "—"}</p></div>
    <h2>各區段表現</h2><div class="card scroll"><table><tr><th>期間</th><th>報酬</th><th>筆數</th><th>汰弱分數</th><th>停損ATR</th></tr>${s.segments.map((g) => `<tr><td>${g.from}</td><td class="${cls(g.ret)}">${pct(g.ret, 1)}</td><td>${g.trades}</td><td>${g.params.keep_score}</td><td>${g.params.atr_stop}</td></tr>`).join("")}</table></div>
    <h2>當沖（近 ${d.days} 個交易日）</h2><div class="card"><div class="kv" style="margin:0"><div><small>筆數</small>${d.trades}</div><div><small>勝率</small>${(d.win_rate * 100).toFixed(0)}%</div><div><small>每筆淨利</small><span class="${cls(d.avg_ret)}">${pct(d.avg_ret)}</span></div><div><small>獲利因子</small>${d.profit_factor ?? "—"}</div><div><small>t 值</small>${d.t_stat}</div></div>
    <p class="dim">實盤只有在每筆淨利為正且 t 值達 2 時才會啟用當沖，否則只在觀察帳戶模擬。</p></div><p class="dim">更新於 ${esc(BT.at)}</p>`;
  },
  log() {
    const tabs = { trades: "平倉", fills: "成交明細", diary: "更新日記", journal: "系統紀錄" };
    const body = {
      trades: () => D.trades.map((t) => row(t.code, `${esc(t.name)} ${t.code} <span class="chip">${KIND[t.kind]}</span><small>${esc(t.in.slice(5, 16))} → ${esc(t.out.slice(5, 16))}<br>${n0(t.shares)} 股｜${t.entry} → ${t.exit}｜${esc(t.why)}</small>`, `<span class="${cls(t.pnl)}">${sg(t.pnl)}</span><small class="${cls(t.ret)}">${pct(t.ret)}</small>`)).join(""),
      fills: () => D.fills.map((f) => row(f.code, `${f.side === "buy" ? "買進" : "賣出"} ${esc(f.name)} ${f.code}<small>${esc(f.t)}｜${esc(f.why)}｜${esc(f.source)}</small>`, `${f.price}<small>${n0(f.shares)} 股</small>`)).join(""),
      diary: () => D.diary.map((d) => `<div class="row"><span><b>${esc(d.date)} ${esc(d.kind)}</b> <span class="chip">${d.ai ? "AI" : "規則版"}</span><pre>${esc(d.text)}</pre></span></div>`).join(""),
      journal: () => D.journal.map((j) => `<div class="row"><span><small>${esc(j.t)}｜${esc(j.kind)}</small><pre>${esc(j.text)}</pre></span></div>`).join(""),
    }[sub]();
    return `<div class="seg">${Object.entries(tabs).map(([k, v]) => `<button data-sub="${k}" class="${k === sub ? "on" : ""}">${v}</button>`).join("")}</div><div class="card">${body || empty("尚無紀錄")}</div>`;
  },
  live() {
    const u = D.ai_usage;
    return `<h2>實盤解鎖門檻</h2><div class="card">${D.gate.checks.map((c) => `<div class="row"><span>${c.ok ? "✅" : "❌"} ${esc(c.label)}</span><span>${esc(c.value)}</span></div>`).join("")}<p class="dim">${D.gate.passed ? "已全部通過。" : "未全部通過前，就算填了券商金鑰也只會模擬交易。"}</p></div>
    <h2>系統狀態</h2><div class="card"><div class="row"><span>交易模式</span><span>${esc(D.broker)}</span></div><div class="row"><span>報價來源</span><span style="white-space:normal">${esc(D.feed)}</span></div><div class="row"><span>AI 今日呼叫／累計 Token</span><span>${u ? u.calls + "／" + n0(u.tokens_total) : "0／0"}</span></div></div>
    <h2>風控設定</h2><div class="card"><div class="kv" style="margin:0"><div><small>波段檔數</small>${D.risk.positions}</div><div><small>同產業上限</small>${D.risk.max_per_cluster}</div><div><small>單日停手</small>-${(D.risk.daily_loss_halt * 100).toFixed(0)}%</div><div><small>熔斷回撤</small>${(D.risk.dd_halt * 100).toFixed(0)}%</div><div><small>熔斷天數</small>${D.risk.halt_days}</div><div><small>空頭持股</small>${D.risk.exposure.bear * 100}%</div></div></div>
    <h2>Telegram 遙控</h2><div class="card"><pre>/status 帳戶　/advice 建議　/trades 紀錄
/review AI 覆盤
/pause 暫停買進（停損照常）
/stop 完全停機（不送任何單）
/flat 全部平倉並暫停
/resume 恢復</pre></div>
    <h2>即時報價代理（選用）</h2><div class="card"><label for="wk" class="dim">填入你的 Cloudflare Worker 網址，個股頁每 5 秒更新一次；留空則使用雲端快照。</label><input id="wk" inputmode="url" placeholder="https://….workers.dev" value="${esc(localStorage.nexusWorker || "")}"></div>`;
  },
};

const NAV = { home: "總覽", net: "聯絡網", news: "消息", test: "回測", log: "紀錄", live: "實盤" };
function render() {
  if (document.activeElement?.id === "wk") return;
  if (!$("#sheet").open) { charts.forEach((c) => c.remove()); charts = []; }
  $("#nav").innerHTML = Object.entries(NAV).map(([k, v]) => `<button data-tab="${k}" class="${k === tab ? "on" : ""}">${v}</button>`).join("");
  if (!D) { $("#main").innerHTML = `<div class="card">還沒有資料。第一次執行完成後會自動出現。</div>`; return; }
  const old = (Date.now() - Date.parse(D.updated.replace(" ", "T") + "+08:00")) / 60000;
  $("#stamp").textContent = `資料時間 ${D.updated.slice(5, 16)}${old > 60 ? "（非即時）" : ""}`;
  $("#mode").textContent = D.stopped ? "已停機" : D.paused ? "暫停中" : D.broker;
  $("#main").innerHTML = V[tab]();
  if (tab === "home" && $("#eq")) {
    const w = D.accounts.swing.curve, b0 = w.find((e) => e.bench)?.bench, dt = Object.fromEntries(D.accounts.daytrade.curve.map((e) => [e.date, e.equity / D.accounts.daytrade.initial]));
    lines($("#eq"), w.map((e) => e.date), [["", w.map((e) => e.equity / D.accounts.swing.initial)], ["", w.map((e) => e.bench / b0)], ["", w.map((e) => dt[e.date])]]);
  }
  if (tab === "test" && $("#bt")) { const c = BT.swing.curve; lines($("#bt"), c.dates, [["", c.strategy], ["", c.benchmark], ["", c.universe]]); }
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
  if (view === "day") { ma(20, "#d28e05"); ma(60, "#338ced"); } else ma(12, "#d28e05");
  const p = D.positions.find((x) => x.code === code);
  if (p) { k.createPriceLine({ price: p.entry, color: "#94a3b8", lineStyle: 2, title: "成本" }); k.createPriceLine({ price: p.stop, color: "#d28e05", lineStyle: 2, title: "停損" }); }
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
  return `<div style="font-size:26px;font-weight:700" class="${cls(r)}">${q.price} <span style="font-size:16px">${pct(r)}</span></div>
    <p class="dim" style="margin:0 0 8px">開 ${q.open}　高 ${q.high}　低 ${q.low}　量 ${n0(q.volume / 1000)} 張<br>${esc(q.source)}　${new Date(q.ts * 1000).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false })}</p>
    <div class="book">${side(q.bids, "up", "委買")}${side(q.asks, "down", "委賣")}</div>`;
}
async function openStock(code) {
  const s = $("#sheet"), r = D.rank.find((x) => x.code === code);
  let view = intra?.[code]?.length && D.quotes[code]?.date === new Date(Date.now() + 288e5).toISOString().slice(0, 10) ? "min" : "day";
  s.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:18px">${esc(NAMES[code] || code)} ${esc(code)}</b><button class="btn" data-close>關閉</button></div>
    <div id="bk">${book(D.quotes[code])}</div><div class="seg" style="margin:12px 0 6px"><button data-v="day">日 K</button><button data-v="min">5 分 K</button></div>
    <div class="legend" id="lg"></div><div id="k" class="chart"></div>
    ${r ? `<h2>五因子評分 ${r.score}</h2><div class="card">${Object.entries(r.factors).map(([k, v]) => `<div style="display:grid;grid-template-columns:56px 1fr 32px;gap:10px;align-items:center;padding:4px 0">${FACT[k]}<div class="bar"><i style="width:${v}%"></i></div><span>${v}</span></div>`).join("")}</div>` : ""}`;
  if (!s.open) s.showModal();
  const draw = () => {
    s.querySelectorAll("[data-v]").forEach((b) => b.classList.toggle("on", b.dataset.v === view));
    $("#lg").innerHTML = view === "day" ? `<span><i style="background:#d28e05"></i>20 日均線</span><span><i style="background:#338ced"></i>60 日均線</span><span>下方為成交量（張）</span>` : `<span><i style="background:#d28e05"></i>1 小時均線</span><span>下方為成交量（張）</span>`;
    drawK(code, view);
  };
  s.onclick = (e) => { if (e.target === s || e.target.closest("[data-close]")) s.close(); const b = e.target.closest("[data-v]"); if (b) { view = b.dataset.v; draw(); } };
  if (!daily) [daily, intra] = await Promise.all([load("daily.json"), load("intraday.json")]);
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

document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-tab],[data-sub],[data-n],#main [data-code]");
  if (!t) return;
  if (t.dataset.tab) { tab = t.dataset.tab; render(); scrollTo(0, 0); }
  else if (t.dataset.sub) { sub = t.dataset.sub; render(); }
  else if (t.dataset.n) {
    const c = t.dataset.n;
    document.querySelectorAll("#net line").forEach((l) => { const on = l.dataset.e.split(" ").includes(c); l.setAttribute("opacity", on ? 1 : 0.05); l.setAttribute("stroke", on ? "#338ced" : "#94a3b8"); });
    const nm = (l) => l.map((x) => esc(NAMES[x])).join("、") || "無";
    $("#nodeinfo").innerHTML = `<div class="card"><b>${esc(NAMES[c])} ${esc(c)}</b><br>領先它的：${nm(NET.edges.filter((x) => x[1] === c).map((x) => x[0]))}<br>受它影響：${nm(NET.edges.filter((x) => x[0] === c).map((x) => x[1]))}${NET.anchors[c] ? "" : `<br><button class="btn" style="margin-top:8px" data-code="${esc(c)}">看 K 線與五檔</button>`}</div>`;
  } else openStock(t.dataset.code);
});
document.addEventListener("change", (e) => {
  if (e.target.id !== "wk") return;
  const v = e.target.value.trim();
  if (!v) localStorage.removeItem("nexusWorker"); else if (/^https:\/\/[^\s]+$/.test(v)) localStorage.nexusWorker = v; else e.target.value = "";
});

async function refresh() {
  if (document.hidden) return;
  const d = await load("dashboard.json");
  if (d && d.updated !== D?.updated) { D = d; daily = intra = null; }
  if (!BT || Math.random() < 0.05) BT = (await load("backtest.json")) || BT;
  render();
}
render(); refresh();
setInterval(refresh, 90000);
document.addEventListener("visibilitychange", refresh);
