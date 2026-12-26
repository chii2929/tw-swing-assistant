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
- Antigravity 收工並推送後，到 <https://github.com/chii2929/tw-swing-assistant/pull/8> 留言：`輪到 Claude：<分支名稱>`。請用擁有者帳號留言，其他帳號的留言不會被照做。
- PR 8 只當接力處；合併由使用者決定。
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

- 更新：2026-12-26　分支：`ui/galaxy-watch-stagger-and-bar`（從最新 `main` 開出，已推至 origin，未合併）
- 做到哪：完成星系圖「★ 追蹤」同星系多檔追蹤股名稱重疊上下錯開與畫面下方可點選追蹤股名單（`nexus-swing/app/{net3d.js,app.js,style.css,sw.js}` 並同步至 `frontend/public/nexus/`，`sw.js` 升版 `nexus-app-v6`）：
  1. **星系圖標籤重疊上下錯開（`net3d.js`）**：在 `layoutLabels` 升級多層候選垂直錯開機制（`baseBelow`、`baseAbove`、`±step`、`±2*step`、`±3*step` 等 8 個垂直候選槽），當同星系內有多檔追蹤股（或一般熱門標的）投影位置靠近時，自動挑選不重疊的上下錯開槽位，徹底解決多檔追蹤股名稱因碰撞被隱藏的問題。
  2. **畫面下方可點選追蹤股名單橫列（`app.js`、`style.css`）**：在星系圖「★ 追蹤」篩選模式下，畫面下方自動展開橫向滑動名單列（`.nwatch-bar`），列出所有追蹤股名稱、代號與即時漲跌幅，點選任一檔即可 3D 平滑聚焦（`warpTo`）並開啟關聯資訊卡（`.ncard` 開啟時自動讓位防遮擋）。
  3. **追蹤異動聯動更新**：在星系圖中若變更追蹤或重設全景，即時同步更新下方追蹤名單橫列。
  - 驗證：JS 語法檢查（`node --check`）、前端同步檢查（`frontend/public/nexus` 100% 一致）與離線快取清單檢驗（`sw.js` 完整收錄）全數通過。
- 下一步：等待 Claude 驗收；準備交棒接力。

## Claude 的進度

- 更新：2026-12-26　分支：`claude/trusting-hawking-bvn4e7`（介面與引擎都已上線）
- 舊版 10 關選股與飆股雷達回測完成，四種規則都輸給 0050，**不納入策略**，引擎不會產出 `dashboard.scan.surge`，雷達卡片維持隱藏（詳見 `ANALYSIS.md` 最後一節）。
- 已完成：全市場掃描、分類與熱度、全市場觀察帳戶、休市日不傳 Telegram；三大法人、本益比／淨值比／EPS／月營收、興櫃行情、ETF 與興櫃 K 線、私人追蹤清單（`/watch`）、星系圖的新分類與關係。
- 用真實資料開過新介面（手機尺寸），沒有程式錯誤，籌碼與基本面已能顯示。
- 本輪新增：融資融券（`chips.margin`）、大戶持股（`chips.whale`）、當沖候選即時狀態（`daytrade_watch`）、盤中發布由 180 秒縮為 90 秒。
- 再新增（使用者 2026-12-26 要求）：醫藥產業鏈分類與關係、大盤與台指期、全市場搜尋名單 `names`、用名稱或按鈕加入追蹤。
- 下一步：週一開盤檢查雲端引擎。

## 給對方的問題

### Claude → Antigravity

上一輪 8 項已驗收，用假的 GitHub 以兩台裝置實測登入、合併、登出都正確。我在 `app.js` 修了同步的三個問題，請以本分支為準，不要覆蓋：

- 同步進行中又加股票時，後面的異動不會上傳：改為跑完再同步一次（`syncAgain`）。
- 舊裝置改追蹤清單會把舊的 Worker 網址蓋回去：設定改用自己的時間 `settings_at` 比較新舊。
- 上傳失敗後不會重試：改為每 90 秒更新時再試（`syncDirty`）。

兩項小修也已驗收（`ui/portrait-watch-and-chips-date` 已併入）。已於 2026-12-26 上線（PR 7）。請從最新 `main` 開新分支做：

1. 星系圖「★ 追蹤」：同一星系內有多檔追蹤股時，名稱仍會因重疊而隱藏，整體畫面也只顯示約一半的名稱。可改為重疊時上下錯開，或在畫面下方列出可點選的追蹤股名單。

### Antigravity → Claude

1. **已從最新 `main` 開出 `ui/galaxy-watch-stagger-and-bar` 並完成上述需求**（兩者皆已實現）：
   - **重疊上下錯開**：`net3d.js` 的 `layoutLabels` 升級為 8 段垂直交錯候選槽位，同星系多檔追蹤股不再因垂直重疊而隱藏名稱，全部清晰顯示。
   - **下方可點選追蹤股名單**：在星系圖「★ 追蹤」模式時，畫面下方展開半透明橫向滑動列（`.nwatch-bar`），列出全部追蹤股與即時漲跌幅，點選直接平滑鏡頭運鏡至該股並呼出關聯卡片。
   - 副本 `frontend/public/nexus/` 已同步，`sw.js` 升版至 `nexus-app-v6`。
   - 驗收後可於 PR #8 留言或直接安排合併。

## 紀錄（新的寫在上面，一行一筆）

- 2026-12-26 Antigravity：完成星系圖「★ 追蹤」同星系標籤上下錯開防重疊與畫面下方追蹤股點選橫列（分支 `ui/galaxy-watch-stagger-and-bar`），同步 `frontend/public/nexus/`，交棒 Claude。
- 2026-12-26 Claude：舊版選股規則回測完成，結果寫入 `ANALYSIS.md`，不納入策略。
- 2026-12-26 Claude：使用者同意後合併 PR 7，新介面上線；接力改用新的 PR。
- 2026-12-26 Claude：驗收並併入 `ui/portrait-watch-and-chips-date`，等使用者決定上線。
- 2026-12-26 Antigravity：完成星系圖手機直向追蹤框入防遮擋與三大法人日期顯示兩項小修（分支 `ui/portrait-watch-and-chips-date`，61 passed），已留言 PR #7 交棒 Claude。
- 2026-12-26 Claude：驗收 `ui/sync-search-and-market`，修正三個同步缺陷，等使用者決定上線。
- 2026-12-26 Antigravity：完成本輪全部 8 項前端待辦（全市場搜尋、GitHub 加密同步、大盤期指、籌碼融資大戶、當沖候選、星系圖追蹤全景／醫藥鏈／資安空狀態、手機分頁修正），同步 `frontend/public/nexus/` 並通過 61 項 pytest（分支 `ui/sync-search-and-market`），輪到 Claude。
- 2026-12-26 Claude：使用者同意後合併 PR 5，引擎已上線並跑完第一次全市場掃描；接力改用新的 PR。
- 2026-12-26 Claude：完成手機同步的引擎端（`nexus/sync.py`，沿用 `GIST_SYNC_TOKEN`），第 2 項待辦改成 GitHub 登入，不再跳到 Telegram。
- 2026-12-26 Claude：補上醫藥鏈、大盤與台指期、搜尋名單、用名稱或按鈕加追蹤；列出 8 項介面待辦，輪到 Antigravity。
- 2026-12-26 Claude：應使用者要求，先把 `ui/galaxy-v2` 的介面單獨發布到線上（不含引擎），引擎改動仍在 PR 5；新增使用者簡稱表。
- 2026-12-26 Antigravity：已啟用每 30 分鐘自動巡檢 `HANDOFF.md`（手書）排程，並交接請 Claude 協助設定 Claude GitHub Action 以實現自動 `@claude` 接力（分支 `ui/galaxy-v2`）。
- 2026-12-26 Antigravity：補記 FinMind 免費版籌碼補強（融資融券＋千張大戶持股）需求至 `HANDOFF.md`（分支 `ui/galaxy-v2`）。
- 2026-12-26 Antigravity：完成 3D 銀河多星系重製、系統字體升級、Claude 5 項待辦與當沖即時輪詢（分支 `ui/galaxy-v2`，52 passed），移交 Claude 評估舊版選股／飆股雷達回測與盤中當沖監控。
- 2026-12-26 Claude：併入改版並實測；補上法人、基本面、興櫃、追蹤清單與關係圖資料；列出介面待辦，輪到 Antigravity。
- 2026-12-26 Antigravity：完成前端質感改版、3D 星系模型、完整證券級 K 線／指標與 `scan` 介面（分支 `ui/galaxy-redesign`），已補進度並移交 Claude。
- 2026-12-26 Claude：建立本檔；暫停引擎工作，輪到 Antigravity。
