# NEXUS-Swing 台股自主操盤

電腦關機也能運作的台股模擬操盤系統：雲端盯盤與下單、Telegram 雙向遙控、手機 App 看盤。獨立專案，不引用也不修改本 repo 其他程式。取捨與回測結果見 [ANALYSIS.md](ANALYSIS.md)。

## 每天做什麼（台灣時間）

| 時間 | 動作 | 大模型 |
|---|---|---|
| 盤前 | 更新行情、選股、推播建議 | 1 次，只能否決 |
| 09:00–13:30 | 每 20 秒巡檢：停損、換股、當沖觀察 | 0 |
| 收盤 | 結算並推播 | 0 |
| 16:30 後 | 次日建議、覆盤日記 | 1 次 |
| 週三晚、週末 | 回測、挑選參數、策略檢討日記 | 1 次 |

每日最多呼叫 5 次。大模型不能下單、不能改參數、不能把股票加進買進名單。

## 啟用

1. 合併到 `main`。合併會自動啟動第一次執行，並把 App 發布到 `https://<帳號>.github.io/<repo>/nexus/`。
2. 沿用既有 Secrets：`TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID`、`GEMINI_API_KEY`。選用 `FUGLE_API_KEY`。
3. 用手機瀏覽器開啟網址並「加入主畫面」。

手動執行：Actions → NEXUS Autopilot → Run workflow，`phase` 可填 `auto`、`plan`、`report`、`research`、`test-telegram`。

## Telegram 指令

`/status` 帳戶　`/advice` 建議　`/trades` 紀錄　`/review` AI 覆盤
`/pause` 暫停買進，停損照常
`/stop` 完全停機，**停損也不會執行**
`/flat` 全部平倉並暫停　`/resume` 恢復

盤中約 20 秒內回應；其他時間要等下一次喚醒，可能超過 30 分鐘。

## 已知限制

- App 的帳戶資料約每 3 分鐘更新。要秒級報價，在「實盤」頁填入 Cloudflare Worker 網址。
- 本 repo 是公開的，`nexus-state` 分支上的模擬交易紀錄任何人都看得到。實盤前請改用私人環境。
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

改過 `app/` 後要同步發布副本：`cp app/* ../frontend/public/nexus/`

本系統輸出為模型結果，非投資顧問建議，不保證獲利。
