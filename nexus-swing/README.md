# NEXUS-Swing 台股自主操盤

電腦關機也能運作的台股模擬操盤系統：雲端盯盤與下單、Telegram 雙向遙控、手機 App 看盤。獨立專案，不引用也不修改本 repo 其他程式。取捨與回測結果見 [ANALYSIS.md](ANALYSIS.md)。

## 每天做什麼（台灣時間）

| 時間 | 動作 | 大模型 |
|---|---|---|
| 盤前 | 更新行情、選股、推播建議 | 1 次，只能否決 |
| 09:00–13:30 | 每 20 秒巡檢：停損、換股；當沖模擬 | 當沖有型態成立或檢視持倉時（Claude，每日上限 30 次） |
| 收盤 | 結算並推播 | 0 |
| 16:30 後 | 次日建議、覆盤日記 | 1 次 |
| 週三晚、週末 | 回測、挑選參數、策略檢討日記 | 1 次 |

Gemini 每日最多 5 次，不能下單、改參數或把股票加進買進名單。當沖模擬帳戶由 Claude 決定進出場，風控由程式強制，見 [APEX.md](APEX.md)；其他帳戶與真實下單不使用大模型。

## 啟用

1. 合併到 `main`。合併會自動啟動第一次執行，並把 App 發布到 `https://<帳號>.github.io/<repo>/nexus/`。
2. 沿用既有 Secrets：`TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID`、`GEMINI_API_KEY`。建議加 `FUGLE_API_KEY`：證交所報價斷線時補持股與候選股（最多 12 檔）。
   要讓 Claude 操盤當沖模擬，另加 Secret `ANTHROPIC_API_KEY` 與 Variable `CLAUDE_MODEL`；沒有設定時用固定規則。
   要和舊專案分開通知，另建一個 Telegram 機器人，把 token 存成 `NEXUS_TELEGRAM_BOT_TOKEN`，並先在新機器人按「開始」。沒設定時沿用舊機器人。
3. 安裝到手機：iPhone 用 Safari 開啟網址 → 分享 → 加入主畫面；Android 用 Chrome → 選單 → 安裝應用程式。之後從主畫面圖示開啟就是獨立 App，沒有網址列，離線時會顯示最後一次的資料。

手動執行：Actions → NEXUS Autopilot → Run workflow，`phase` 可填 `auto`、`plan`、`report`、`research`、`test-telegram`。

## Telegram 指令

`/status` 帳戶　`/advice` 建議　`/trades` 紀錄　`/scan` 全市場與熱門分類
`/watch 2330 00685L` 加入追蹤　`/unwatch 2330` 移除　`/watch` 查看（代號或完整名稱都可以，可放上市櫃、興櫃、ETF，只顯示不交易；清單存在加密資料裡）　`/review` AI 覆盤
`/day` 當沖名單（初篩 10 檔，08:30 前定案最多 6 檔）　`/multi` 長短線候選與價位　`/plan` 追蹤清單價位，`/plan 2330 500` 用 500 股換算　`/risk 3000` 當沖單日最多虧多少

休市日（週末與證交所公告的假日）不主動傳訊息，只回覆指令；期間的紀錄留到下一個交易日早上一次送出。
`/stop`（完全停機，連停損都停）與 `/flat`（全部平倉）會先問一次，10 分鐘內傳 `/confirm` 才執行；`/pause` 不用確認。
每筆交易只在成交時傳一則（🔴 買進、🟢 放空、✅ 賺、❌ 賠）；委託超過 1 分鐘沒成交才另外通知。
引擎沒在跑的時候（收盤後到 21:00、假日）沒有程式能回覆，指令要等下一次啟動（排程每 30 分鐘一次，但 GitHub 有時會延遲數小時）；啟動後會先說明收到的是幾點傳的指令。
推播只有重點：盤後一則（帳戶、初篩名單）、盤前一則（定案名單與價位），完整清單用指令看；檢討日記只放在 App。
`/pause` 暫停買進，停損照常
`/stop` 完全停機，**停損也不會執行**
`/flat` 全部平倉並暫停　`/resume` 恢復

盤中約 20 秒內回應，交易日前一晚 21:00 後約 30 秒；其他時間要等下一次喚醒，可能要數小時。

## 已知限制

- 證交所報價中斷時，延遲報價只用來估值，不會觸發買進、停損或停利；恢復後若期間有漏掉成交，會等到新的成交價才動作。
- App 的帳戶資料約每 3 分鐘更新。要秒級報價，在「實盤」頁填入 Cloudflare Worker 網址。
- 本 repo 是公開的，所以 `nexus-state` 分支只存加密檔，見下方「隱私」。
- GitHub Actions 不保證準時，條款也不鼓勵拿來長時間跑與軟體開發無關的工作。實盤請改用 Docker 主機。

## 自己的主機（準時、私密，實盤建議）

```bash
cp .env.example .env && docker compose up -d
```

App 在 `http://主機:8050`，沒有登入機制，請放在 VPN 或反向代理後面。

## 實盤

三道鎖全開才會送出真實委託：變數 `TRADING_MODE=live`、`LIVE_TRADING_CONFIRMED=true`、App「實盤」頁門檻全部通過。券商為永豐金 Shioaji，需要 `SHIOAJI_API_KEY`、`SHIOAJI_SECRET_KEY`、`SHIOAJI_CA_BASE64`、`SHIOAJI_CA_PASSWORD`。

**下單轉接器只用模擬物件測過，從未連過真實券商。** 請先用 `TRADING_MODE=sandbox` 走永豐金測試環境。先把 `config.yaml` 的 `initial_cash` 改成實際要投入的金額，`fees` 改成你的實際費率。

## 開發

```bash
pip install -r requirements.txt pytest && python -m pytest -q
```

改過 `app/` 後要同步發布副本：`rm -rf ../frontend/public/nexus && cp -r app ../frontend/public/nexus`

介面與引擎的分工、資料格式見 [AGENTS.md](AGENTS.md)。

本系統輸出為模型結果，非投資顧問建議，不保證獲利。

## 隱私：公開 repo 也看不到你的交易

引擎寫出的所有資料（帳戶、交易、日記、建議）都會先壓縮，再用 AES-256-GCM 加密成 `.enc` 才推到 `nexus-state` 分支。金鑰由你的密碼經 PBKDF2（60 萬次）產生，解密只發生在你的手機上。Actions 日誌只印事件種類，不印內容。

1. 想一組 12 字以上、別處沒用過的密碼。檔案任何人都能下載後離線猜，所以密碼越長越好，例如四個以上不相關的詞。
2. GitHub → Settings → Secrets and variables → Actions → New repository secret，名稱 `NEXUS_PASSPHRASE`。
3. 手機 App 第一次開啟時輸入同一組密碼。

- 沒設密碼時，雲端排程會拒絕執行，不會退回明文。
- 忘記密碼就無法還原紀錄。要換密碼需先刪除 `nexus-state` 分支，帳戶會重新開始。
- 仍然公開的部分：程式碼、策略參數、檔案大小與更新時間。

## 獨立裁判

- 裁判在另一個 repo，由另外的人維護。這裡只負責交紀錄，不看也不改它的評分程式。
- 每週五盤後（最晚週六中午前）把 `nexus-swing`、`nexus-scan` 與當沖共三個模擬帳戶的完整交易與每日淨值加密，由雲端引擎提交到 `main` 的 `judge-export/`。只有裁判的私鑰能解密，不用設定任何新的 Secret。
- 當沖每週都要準時交，漏交會使那個帳戶整份紀錄無法評分（裁判只拿得到約 30 天的盤中資料）。
- 模擬單的買進與賣出不會落在同一分鐘；實盤停損不受這條限制。
- 當沖規則在 2026-12-29 更改，舊紀錄 `nexus-daytrade` 停在更改前並照常附上，新紀錄從更改後的現金起算：`nexus-daytrade-2` 是 APEX 固定規則，`nexus-daytrade-3` 是 Claude 操盤（沒有啟用過）。
- 2026-12-31 起當沖改為開盤前定案最多 6 檔、每檔單一方向，紀錄改用 `nexus-daytrade-4`（Claude 操盤則是 `-5`），`prior_trials` 由 328 改為 334。
- 2026-12-31 用歷史資料比較時間停損與固定 8% 停損（7 組，沒有採用），`prior_trials` 改為 341。
- 紀錄只能往後加，不得修改。改了策略規則就要換新的 id，並增加 `config.yaml` 的 `judge.prior_trials`。
- 每次策略檢討會自動把看過績效的組數加進 `trials`。
