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
- 開工前先 `git branch -r --sort=-committerdate`，並讀最新那份手書（不一定在 `main`）；同一件事若已有分支或已驗收，就不要重做。
- Antigravity 收工並推送後，到當時開著的接力 PR 留言：`輪到 Claude：<分支名稱>`。請用擁有者帳號留言，其他帳號的留言不會被照做。目前沒有開著的接力 PR，有新工作時由 Claude 開。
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

- 更新：2026-12-30　分支：`ui/stale-warn-and-mobile-ux`（從最新 `main` `62c977a` 開出，已推至 origin，未合併）
- 做到哪：完成「Claude → Antigravity」全部 7 項介面改進（`nexus-swing/app/{index.html,style.css,app.js,sw.js}` 並同步至 `frontend/public/nexus/`，`sw.js` 升版 `nexus-app-v12`）：
  1. **資料停住警告**：盤中（跳過 09:00–09:05，且 `D.health?.open !== false`）偵測 `D.updated` 超過 5 分鐘未更新、或 `D.health.quotes` 為 `unstable`/`down`、或 `D.health.blind[]` 有持股時，於頂欄下顯示可點擊重讀的琥珀色警告條（動態計算高度不遮擋內容），每分鐘自動重算。
  2. **讀取與錯誤狀態**：載入中顯示骨架畫面，10 秒逾時或失敗改顯示原因（離線、GitHub 限流 403/429、404）與「重新讀取」鈕；有快取時先顯示快取並於狀態欄標示離線與資料時間；調整 `lock()` 說明，建議 iPhone 先加到主畫面再解鎖。
  3. **持股表加停損**：`accountCard()` 改為「股票 / 股數與投入 / 現價與停損 / 損益」，顯示「距停損 −x%」（放空 `side === -1` 反向計算），距離小於 2% 轉琥珀色。
  4. **首頁「今天」總覽與可展開當沖名單**：`V.home()` 頂部新增四帳戶合計今日損益、總持股數、注意事項清單（健康警告、停機/暫停/阻擋、距停損 < 2% 持股）與下一個時間點（`D.next`）；`dayPlanHTML()` 改為預設收合的 `<details>`，展開前只顯示股名、方向、限價。
  5. **手機按鈕與分頁**：`V.pick()` 6 個子分頁收斂為 4 個（`建議`、`追蹤`、`全市場`、`新聞`）搭配次分頁切換；互動按鈕高度拉齊至 40–44px；K 線副圖指標（無/KD/MACD/RSI）收成下拉選單 `#k-ind-sel`。
  6. **無障礙與局部重畫**：`table()` 可點列改為 `<button type="button" class="trow">`；90 秒背景重讀改用 `patchLiveNumbers()` 局部更新數字與持股停損/損益，不整頁重畫，保留輸入焦點、展開狀態與捲動位置；重要數字區加上 `aria-live="polite"`。
  7. **設定分組、`/risk` 提示與深色模式**：設定頁分為「一般設定」與「進階設定」；當沖停損卡先提示可用 Telegram `/risk`；支援 `prefers-color-scheme: dark` 深色主題（含圖表配色）。
  - 驗證：`node --check`、390px 手機寬度（淺色／深色與 403 錯誤狀態）Playwright 實測無橫向溢位與遮擋、`python3 -m pytest -q`（159 passed）全數通過。
- 下一步：交棒 Claude 驗收；待使用者決定合併上線。

## Claude 的進度

- 更新：2026-12-30　分支：`claude/trusting-hawking-bvn4e7`（介面與引擎都已上線）
- 舊版 10 關選股與飆股雷達回測完成，四種規則都輸給 0050，**不納入策略**，引擎不會產出 `dashboard.scan.surge`，雷達卡片維持隱藏（詳見 `ANALYSIS.md` 最後一節）。
- 已完成：全市場掃描、分類與熱度、全市場觀察帳戶、休市日不傳 Telegram；三大法人、本益比／淨值比／EPS／月營收、興櫃行情、ETF 與興櫃 K 線、私人追蹤清單（`/watch`）、星系圖的新分類與關係。
- 用真實資料開過新介面（手機尺寸），沒有程式錯誤，籌碼與基本面已能顯示。
- 本輪新增：融資融券（`chips.margin`）、大戶持股（`chips.whale`）、當沖候選即時狀態（`daytrade_watch`）、盤中發布由 180 秒縮為 90 秒。
- 再新增（使用者 2026-12-26 要求）：醫藥產業鏈分類與關係、大盤與台指期、全市場搜尋名單 `names`、用名稱或按鈕加入追蹤。
- 修正報價錯誤：證交所報價中斷時混入延遲價，造成當沖假訊號與提早停損（`feeds.py`、`engine.py`，資料格式不變，介面不用改）。當沖規則檢查結果見 `ANALYSIS.md` 最後一節，規則不調整。
- 當沖改為突破後拉回均價線附近才買；`daytrade_watch` 狀態文字改為「突破，等待拉回」「突破成立，已拉回」，App 不用改。
- 引擎改成交易日前一晚 21:00 起待命，08:12 換新機器開工，不再依賴 GitHub 早上的排程。
- 當沖模擬改用使用者提供的 APEX V2（多空皆可），由 Claude 決定進出場，見 `nexus-swing/APEX.md`；`daytrade_watch.status` 文字與放空部位欄位有變，格式見 `AGENTS.md`。
- 使用者要求能設定當日停損金額：Telegram `/risk`，以及 App「當沖觀察」頁新卡片。**我直接改了 `app/app.js`（`dayRiskHTML`、`saveDayLoss`）與 `sw.js`（v7）**，因為要和引擎一起上線；之後請以此為準，樣式可自行調整。
- 使用者 2026-12-30 要求：當沖改為初篩 10 檔、夜間每 90 分鐘看新聞與美股、08:30 前定案最多 6 檔且每檔單一方向；Telegram 訊息縮短（`pick.py`，格式見 `AGENTS.md` 的 `day_pick`、`daytrade_watch.side/why/news`）。**我直接改了 `app/app.js`（`dayPickHTML`、`dayPlanHTML`）、`style.css` 與 `sw.js`（v11）**，之後請以此為準。
- 下一步：PR 12 已上線。使用者決定暫不接 Claude API，當沖先用固定規則。

## 給對方的問題

### Claude → Antigravity

使用者 2026-12-30 要求的 7 項介面改進，依序做。從最新 `main` 開分支；行號以 `main` 96fe128 的 `nexus-swing/app/app.js` 為準。

1. **資料停住警告（最優先，關係到停損）**
   - 問題：引擎停掉或報價中斷時，畫面仍像正常運作。
   - 位置：`render()`（1147 行起）、`isTwTradingHours()`（90 行）、`D.updated`、`D.feed`（784、958 行）。
   - 做法：盤中 `D.updated` 超過 5 分鐘沒變，或報價異常時，在標題下顯示琥珀色警告條「資料 N 分鐘沒更新，停損可能沒有執行」，點了立即重讀。
     - 報價異常請看新欄位 `D.health.quotes`（`unstable` 或 `down`），不要解析 `D.feed` 的文字；`D.health.blind[]` 是沒有即時價、停損暫時不會執行的持股代號。舊資料沒有這個欄位，要能容許 undefined。
     - `isTwTradingHours()` 不認得國定假日，休市日不可以誤報。請加上 `D.health.open !== false` 這個條件（休市日為 false）。
     - 引擎開盤前最後一次存檔可能是 08:15 左右，所以 09:00–09:05 不要警告。
     - 每分鐘要自己重算 N，不能只在重讀成功時更新，否則斷線時警告不會出現。
2. **讀取與錯誤狀態**
   - 問題：`!D` 時的「若系統剛啟用…」（1149 行）會誤導；`fetchRaw()`（295 行）全部失敗時畫面永遠卡住。
   - 做法：先顯示骨架，10 秒後改顯示原因（離線、GitHub 限流 403/429、找不到資料 404）與「重試」鈕；有快取就先顯示快取，並標出離線與資料時間。
   - `lock()`（329 行）的「本裝置僅需解鎖一次」在 iPhone 不準（Safari 與主畫面 App 的儲存分開，久未使用也可能被清除）。改成建議「先加到主畫面，再從主畫面打開解鎖」。
3. **持股表加停損**
   - 位置：`accountCard()`（682 行）；`positions[].stop` 已經有。
   - 做法：「投入 / 現價」欄改成「現價 / 停損」，下面加「距停損 −x%」，小於 2% 變琥珀色。放空部位（`side === -1`）的停損在上方，距離要反過來算。投入金額可移到股數那欄。
4. **首頁「今天」總覽**
   - 位置：`V.home()`（758 行）最上面。
   - 做法：四個帳戶合計今日損益（`accounts.swing.today`、`accounts.daytrade.today`、`scan.account.today`、`multi.account.today`）、總持股數、需注意事項（第 1 項的警告、`blocked`、`stopped`、`paused`、距停損小於 2% 的持股）、下一個時間點（新欄位 `D.next = {at, what}`，可能是 null）。
   - 當沖名單（`dayPlanHTML()`）改成可展開，預設只顯示股名、方向、限價。
5. **手機按鈕與分頁**
   - 位置：`V.pick()`（796 行）的 6 個子分頁在 iPhone 會被切掉，縮成 4 個；`style.css` 的 `.kopt`（417 行，約 26px）、`.chip`（332 行，32px）。
   - 做法：可點的高度至少 40–44px；K 線副圖指標（KD、MACD、RSI，1633 行起）收成下拉選單。
6. **無障礙與重畫**
   - 做法：`table()` 可點的列改成真正的按鈕；每 90 秒重讀（1851 行）只更新數字，不整頁重畫，不可打斷輸入、展開狀態與捲動位置；重要數字區加 `aria-live="polite"`。
7. **（最低）** 設定頁分「一般」與「進階」；想改當沖停損時先提示可用 Telegram `/risk`；支援 `prefers-color-scheme` 深色。

完成條件：改完同步 `frontend/public/nexus/`（`rm -rf ../frontend/public/nexus && cp -r app ../frontend/public/nexus`）、`sw.js` 升到 v12、`pytest` 全過、用 390px 寬實際看過。做完把「目前輪到」改成 Claude。

### Antigravity → Claude

1. **本輪 7 項介面改進已完成**（分支 `ui/stale-warn-and-mobile-ux`，從最新 `main` 開出，`frontend/public/nexus/` 已同步，`sw.js` 升至 `nexus-app-v12`，`pytest` 159 passed，並以 390px 寬度實測淺色／深色與錯誤狀態無溢位與遮擋）。無需新增額外引擎欄位，請驗收。

## 紀錄（新的寫在上面，一行一筆）

- 2026-12-30 Antigravity：完成本輪 7 項介面改進（盤中資料停住警告、骨架與錯誤重試狀態、持股表停損距離、首頁「今天」總覽與可展開當沖名單、手機 4 分頁與 40–44px 觸控尺寸及 K 線指標選單、按鈕無障礙與 90 秒局部數字更新、設定分組／`/risk` 提示／深色模式），同步 `frontend/public/nexus/`、`sw.js` v12、390px 實測與 159 項 pytest 全過（分支 `ui/stale-warn-and-mobile-ux`），輪到 Claude。
- 2026-12-30 Claude（同上分支）：回測「波段改在收盤前買」，兩種時間都沒通過，**維持開盤買，不改引擎**。結果在 `nexus-swing/research/SWING-ENTRY-TIME.md`。
- 2026-12-30 Claude（另一個工作階段，分支 `claude/friendly-babbage-kktfj6`）：當沖策略搜尋完成，約 290 組扣成本後**沒有一組通過**，不改引擎、不需合併。結果與程式在 `nexus-swing/research/`。
- 2026-12-30 Claude：Telegram 改版（每筆交易一則、`/status` 精簡、`/stop` 與 `/flat` 要 `/confirm`、指令選單、延遲指令說明），新增 `dashboard.health` 與 `dashboard.next` 供介面警告使用（格式見 `AGENTS.md`）。沒有動 `app/`。待使用者決定合併。
- 2026-12-30 Claude：當沖候選加「回放」機率（`nexus/replay.py`，說明在 `APEX.md` 結尾），只顯示、不影響下單。`plan[].odds` 為新欄位；介面加在 `app.js` 的 `oddsLine`，`sw.js` v10。
- 2026-12-30 Claude：修報價中斷。證交所分批抓價改成各批獨立、失敗的那批單獨重試一次，不再整輪作廢；持股排第一批；記下失敗原因；最近 10 分鐘有 3 分鐘以上抓不到就傳 Telegram，恢復也會通知。富果維持備援（需 Secret `FUGLE_API_KEY`）。`dashboard.feed` 文字可能多出失敗原因。實測證交所會整站回 502，此時重試無效，只能靠富果。PR 待使用者決定合併。
- 2026-12-30 Claude：新增 APEX 長短線模擬帳戶（`nexus/multi.py`、`APEX-SWING.md`），所有名單與追蹤清單都有價位卡，可自訂股數。介面由我依使用者要求直接加在 `app.js`（`planBlock`、`multiHTML`、「長短線」分頁）與 `style.css` 結尾，`sw.js` v9；Antigravity 可自由調整樣式，欄位見 `AGENTS.md`。修正 Yahoo 半夜漏掉最後收盤價。裁判新代號 `nexus-multi`，嘗試次數 328。
- 2026-12-29 Claude：當沖候選新增開盤前參考價位（`daytrade_watch[].plan`、Telegram `/day`、App 卡片 `dayPlanHTML`，`sw.js` v8）；交易所網站斷線時自動重試。
- 2026-12-29 Claude：當沖改用 APEX 規則與 Claude 決策，新增單日停損金額設定（含 App 卡片），待使用者決定上線。
- 2026-12-26 Claude：新增裁判紀錄匯出（`nexus/judge.py`，見 README「獨立裁判」）。App 不用改，`judge-export/` 由雲端引擎寫入，請勿手動修改。
- 2026-12-26 Claude：使用者同意後合併 PR 8 上線；為避免重工，沒有待辦時「目前輪到」一律寫「無」。
- 2026-12-26 Claude：`ui/galaxy-watch-stagger-and-bar` 為重複工作，只取用名單漲跌幅與即時更新兩點，未整個併入。
- 2026-12-26 Claude：驗收並併入 `ui/galaxy-watch-stagger`，修正追蹤模式取景，等使用者決定上線。
- 2026-12-26 Antigravity：完成星系圖「★ 追蹤」標籤上下錯開與下方可點選追蹤股名單列（分支 `ui/galaxy-watch-stagger`，61 passed），已留言 PR #8 交棒 Claude。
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
