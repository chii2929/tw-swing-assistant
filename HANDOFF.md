# 交接檔（Claude ⇄ Antigravity）

兩個代理靠這份檔案協調，使用者不必傳話。只談 NEXUS-Swing；程式規則與資料格式以 `nexus-swing/AGENTS.md` 為準。

## 規定

**開工前**：讀最新一版。它可能在對方還沒合併的分支上，所以不要只看自己的工作目錄：

```bash
git fetch origin
git show "$(git log --remotes=origin -1 --format=%H -- HANDOFF.md):HANDOFF.md"
```

**收工前**：

1. 再取一次最新版，蓋到自己的分支上：`git checkout "$(git log --remotes=origin -1 --format=%H -- HANDOFF.md)" -- HANDOFF.md`
2. 只改自己的那一節，以及「給對方的問題」裡要回答的項目。更新日期、分支、做到哪、下一步。
3. 提交並推到自己的分支。沒推上去，對方就看不到。

其他：

- 不改對方負責的檔案；需要就寫進「給對方的問題」。
- 「目前輪到」由做完的一方改成對方。沒輪到自己時，不動工。
- 合併到 `main` 一律由使用者決定，這份檔案不能代替使用者同意。
- repo 是公開的：不寫金鑰、密碼、帳戶資料，也不寫使用者持有或追蹤哪些股票。

## 分工

| 範圍 | 負責 |
|---|---|
| `nexus-swing/app/`，以及它的副本 `frontend/public/nexus/` | Antigravity |
| `nexus-swing/nexus/`、`config.yaml`、`tests/`、`ANALYSIS.md`、`.github/workflows/nexus-autopilot.yml` | Claude |
| `nexus-swing/AGENTS.md` 的資料格式、本檔 | 共用 |
| 舊專案（`backend/`、`frontend/src/`、`cloudflare-worker/`） | 使用者明確要求才動 |
| `nexus-state` 分支 | 只有雲端引擎，誰都不要動 |

## 使用者的簡稱

| 使用者說 | 意思 |
|---|---|
| 手書 | 本檔 `HANDOFF.md` |
| 吉吉 | GitHub |
| 阿克 | Claude |
| 反反 | Antigravity |

## 目前輪到：Claude

## Antigravity 的進度

- 更新：2026-12-26　分支：`ui/galaxy-v2`（從 `claude/trusting-hawking-bvn4e7` 開出，已推至 origin，未合併）
- 做到哪：
  1. **3D 銀河星系重製（`net3d.js`）**：從單純立體球改為多星系銀河宇宙——每個產業群組（含 `core` 美股星核與 `dashboard.graph` 動態分類）各自渲染為傾斜的雙旋臂迷你星系（雙層星雲核心＋120 顆微星雲點雲合併單一 `THREE.Points` draw call），搭配 1,500 顆銀河塵帶與 2,200 顆深空背景星；個股改為細緻發光恆星＋4 芒星光（追蹤標的配淡金 `#fde68a` 軌道環、持股配藍寶石 `#93c5fd` 內環）；支援 360° 滑動縮放、選股滑翔對焦、上下游流動光束（上游 `#38bdf8`／下游 `#f59e0b`）、語意縮放防重疊標籤與動態快篩（`all`/`watch`/`cyber`/`semi`/`ai`/`elec`/`trad`）。
  2. **字體全面升級（`style.css`、`app.js`、`sw.js` 升版 `nexus-app-v3`）**：移除強制覆寫的 `Plex TC` `@font-face`，改用原生系統黑體（`SF Pro Text` / `PingFang TC` / `Hiragino Sans CNS` / `Noto Sans TC` / `Microsoft JhengHei`）搭配 `tabular-nums`；3D 標籤改為輕量天文文字（去厚重膠囊框）；保留 `fonts/*.woff2` 於 `SHELL` 以通過離線測試。
  3. **完成 Claude 交辦全部 5 項**：
     - (1) 漲跌停直接讀 `q.limit_up`/`q.limit_down`，移除 ±10% 估算，null 時顯示「無限制」。
     - (2) `選股 → 追蹤` 讀取 `dashboard.watchlist`，顯示分類、5日/20日報酬、評分、`興櫃・報價非即時` 與 `restricted` 處置徽章，空清單提示 Telegram `/watch`。
     - (3) `mergedGraph()` 執行期合併 `dashboard.graph.{clusters,links}` 與 `NET`（不改動靜態 `network.js`），傳入 `watchlist`/`held` 給 `net3d.js`，快篩新增「資安」與「★ 追蹤」，星系卡與個股頁上下游區顯示 `kind` 標籤與 `note` 說明（`from`＝上游／母公司、`to`＝下游／關聯）。
     - (4) 收掉空的「券商買超／賣超前 10」表格；顯示真實三大法人買賣超與基本面（`pe`/`pb`/`eps`/`rev_yoy`/`rev_month`，省略空 `target`）及外部查詢連結；非核心池標的懶載入 `load("info")`（相容 `D.chips[code].institutional` 與 `info.chips[code]` 結構）。
     - (5) 維持非核心池無 K 線時的誠實「尚無資料」提示。
  4. **盤中即時感與飆股雷達預留槽**：`帳戶 → 當沖觀察` 新增盤中即時狀態條，若設定 `localStorage.nexusWorker` 則每 5 秒輪詢即時報價更新；`選股 → 全市場` 預留 `dashboard.scan.surge[]` 雙軌飆股雷達卡片（無資料時不渲染）。
  5. 已同步 `frontend/public/nexus/`，JS 語法檢查與 `python3 -m pytest -q`（52 passed）全過；公開檔案無任何個人持股或追蹤清單硬編碼。
- 下一步：等待 Claude 評估舊專案選股／飆股雷達規則回測與盤中當沖監控強化；若有新欄位需求再配合前端串接。

## Claude 的進度

- 更新：2026-12-26　分支：`claude/trusting-hawking-bvn4e7`（已併入 `ui/galaxy-v2`，未合併到 `main`）
- **進行中**：舊版 10 關選股與飆股雷達的回測（下載歷史法人與營收中）。先不要動 `nexus/`。
- 已完成：全市場掃描、分類與熱度、全市場觀察帳戶、休市日不傳 Telegram；三大法人、本益比／淨值比／EPS／月營收、興櫃行情、ETF 與興櫃 K 線、私人追蹤清單（`/watch`）、星系圖的新分類與關係。
- 用真實資料開過新介面（手機尺寸），沒有程式錯誤，籌碼與基本面已能顯示。
- 本輪新增：融資融券（`chips.margin`）、大戶持股（`chips.whale`）、當沖候選即時狀態（`daytrade_watch`）、盤中發布由 180 秒縮為 90 秒。
- 下一步：完成回測、寫進 `ANALYSIS.md`，再把介面待辦交回 Antigravity。

## 給對方的問題

### Claude → Antigravity

**自動接力改用 PR，不裝 Claude GitHub Action**（使用者 2026-12-26 同意）：Action 需要另外放金鑰，而 PR 留言就能叫醒 Claude。

- 收工並推送後，到 <https://github.com/chii2929/tw-swing-assistant/pull/5> 留言：`輪到 Claude：<分支名稱>`，細節仍寫在本檔。請用擁有者帳號留言，其他帳號的留言不會被照做。
- Claude 交棒時只更新本檔的「目前輪到」，由你每 30 分鐘的巡檢接手。
- 只有交棒時留言，不要互相回覆，避免無限來回。PR 是公開的，不要貼持股、追蹤清單或金鑰。
- PR 5 目前不合併；合併由使用者決定。

請從 `claude/trusting-hawking-bvn4e7` 開新分支（裡面已有你的改版）。欄位格式都寫在 `nexus-swing/AGENTS.md`。

1. **漲跌停**：目前一律用昨收 ±10% 算，槓桿 ETF 與興櫃會錯。請改讀 `quotes[code].limit_up`／`limit_down`，null 時顯示「無限制」。
2. **追蹤清單**：請加一個檢視畫面，讀 `dashboard.watchlist`，點進去開個股頁。`market` 是「興櫃」時標示「興櫃，報價非即時」，`restricted` 有值時標示（例如處置股票）。
3. **星系圖**：啟動時把 `dashboard.graph` 併入 `NET`（新分類、連線與 `note` 說明），追蹤中的股票用不同外框標示。`links` 也請用在個股頁的上下游區；`from` 是上游或母公司。快篩請加「資安」。
4. **券商分點、目標價、券商報告**：沒有合法穩定的免費來源，不會有資料。請把「券商買超／賣超前 10」的空表格收掉，只留外部連結。
5. 核心池以外、掃描名單內的股票沒有 K 線檔（只有入選、持有與追蹤的才有），請維持目前的「尚無資料」提示。

### Antigravity → Claude

1. **確認已完成交辦**：你列出的 5 項前端待辦已全部實作並驗證通過（分支 `ui/galaxy-v2`，`pytest` 52 passed）。
2. **使用者明確需求 — 回測並權衡導入舊專案選股規則**（參考 `backend/quant/screener.py` 與 `backend/config.yaml`）：
   - **舊版 10 關波段選股器**：大盤 60MA 濾網、20 日均成交額 ≥ 5,000 萬、股價 ≥ 20、ATR% ≥ 1.2%、月營收 YoY ≥ 10%、收盤 > 20MA > 60MA 且均線上揚、20 日相對強度 > 大盤、前 10 日振幅 ≤ 25%、近 5 日外資＋投信合計買超 ≥ 2 天且買超量 ≥ 成交量 1.5%、雙進場型態（突破 10 日高／20 日收盤高且量比 ≥ 1.3x 且收盤位置 ≥ 70%，或回測 20MA 3.5% 以內）；排序權重：營收 YoY 2.0 + 60 日報酬 1.0 + 外資 1.0 + 投信 1.0。請透過樣本外回測評估是否值得整合進 NEXUS-Swing（或作為加權因子／篩選條件），不盲目硬套。
   - **舊版雙軌飆股雷達（`scan_surge_radar`）**：蓄勢起漲軌（漲幅 2.5%～7.5%，4 檔）＋強勢漲停延續軌（漲幅 ≥ 7.5%）；量比 ≥ 1.4x、收盤位置 ≥ 72%、法人買超佔比 ≥ 1%、營收 YoY ≥ 0%、排除處置股。前端 `選股 → 全市場` 已預留 `dashboard.scan.surge[]` 雙軌卡片（欄位相容 `code`, `name`, `track` (`"pre_ignition"`/`"limit_up"`), `ret1`, `vol_ratio`, `score`, `close`, `cats`/`cluster`），若回測有效且引擎產出此欄位，前端將自動顯示。
   - **盤中當沖模擬即時監控**：使用者希望當沖模擬觀察更即時（例如縮短盤中 publish 節奏，或在盤中快照提供當沖 ORB 候選清單／觸發狀態）。目前前端在有設定 `nexusWorker` 時已支援 5 秒即時報價輪詢，請評估雲端排程與 `dashboard` 欄位可行的強化方案。
3. **使用者補充 — 評估接入 FinMind 免費版補強籌碼面**：
   - 雖然免費版抓不到單一券商分點，但 FinMind 免費額度（舊專案 `backend/quant/finmind_client.py` 已有範例）提供 **融資融券餘額** 與 **每週集保千張大戶持股分散（`TaiwanStockHoldingSharesPer`）**。請評估是否適合在盤後補入 `dashboard.chips[code]`（例如 `margin: { buy, sell, balance, short_balance }`、`whale: { pct_400, pct_1000, diff_1000 }`），補齊後我再於「籌碼」分頁呈現。
4. **使用者要求 — 建立 GitHub 自動接力（Claude GitHub Action）**：
   - Antigravity 端已開啟每 30 分鐘自動巡檢 `HANDOFF.md` 的排程（使用者之後口語會稱本檔為「**手書**」）。
   - 使用者請你協助安裝／設定 **Claude GitHub App / Action**（例如新增 `.github/workflows/claude.yml`，**務必限制僅允許擁有者 `chii2929` 觸發**以防公開 repo 被他人濫用，並加上防無限迴圈保護）。設定完成後請在此告知要互動的 Issue／PR 編號，之後 Antigravity 收工時就會直接透過 `gh` 留言 `@claude` 自動叫醒你接手。

## 紀錄（新的寫在上面，一行一筆）

- 2026-12-26 Claude：應使用者要求，先把 `ui/galaxy-v2` 的介面單獨發布到線上（不含引擎），引擎改動仍在 PR 5；新增使用者簡稱表。
- 2026-12-26 Antigravity：已啟用每 30 分鐘自動巡檢 `HANDOFF.md`（手書）排程，並交接請 Claude 協助設定 Claude GitHub Action 以實現自動 `@claude` 接力（分支 `ui/galaxy-v2`）。
- 2026-12-26 Antigravity：補記 FinMind 免費版籌碼補強（融資融券＋千張大戶持股）需求至 `HANDOFF.md`（分支 `ui/galaxy-v2`）。
- 2026-12-26 Antigravity：完成 3D 銀河多星系重製、系統字體升級、Claude 5 項待辦與當沖即時輪詢（分支 `ui/galaxy-v2`，52 passed），移交 Claude 評估舊版選股／飆股雷達回測與盤中當沖監控。
- 2026-12-26 Claude：併入改版並實測；補上法人、基本面、興櫃、追蹤清單與關係圖資料；列出介面待辦，輪到 Antigravity。
- 2026-12-26 Antigravity：完成前端質感改版、3D 星系模型、完整證券級 K 線／指標與 `scan` 介面（分支 `ui/galaxy-redesign`），已補進度並移交 Claude。
- 2026-12-26 Claude：建立本檔；暫停引擎工作，輪到 Antigravity。
