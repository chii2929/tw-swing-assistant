# tw-swing-assistant

台股投資輔助，同一個 repo 裡有兩個**互相獨立**的專案。先確認任務屬於哪一個，再只讀那一邊。回覆使用者一律用繁體中文。

| | 舊專案（方案一） | NEXUS-Swing（目前主力） |
|---|---|---|
| 用途 | 盤後選股、AI 排雷，不下單 | 雲端自動模擬操盤、Telegram 遙控、手機 App |
| 程式 | `backend/quant/`、`frontend/src/`、`cloudflare-worker/` | `nexus-swing/nexus/`、`nexus-swing/app/` |
| 設定 | `backend/config.yaml` | `nexus-swing/config.yaml` |
| 排程 | `.github/workflows/daily.yml`（也負責發布兩個 App 的網頁） | `.github/workflows/nexus-autopilot.yml` |

## NEXUS-Swing 交接（每次都要）

與 Antigravity 共用同一個 repo。開工前先 `git fetch origin` 後讀最新的 `HANDOFF.md`（可能在對方未合併的分支上，讀法寫在該檔開頭）；收工前更新自己那一節並推上自己的分支。沒輪到自己時不動工。

## 動手前先讀（需要時才讀）

- 改 NEXUS-Swing：`nexus-swing/AGENTS.md`（分工、資料格式、App 不能破壞的事）
- 改策略或看回測結論：`nexus-swing/ANALYSIS.md`；改當沖：`nexus-swing/APEX.md`；改長短線：`nexus-swing/APEX-SWING.md`
- 部署、實盤、Telegram 指令、加密：`nexus-swing/README.md`
- 改舊專案的量化邏輯：`.agent/rules/quant-rules.md`（只適用舊專案）

## 指令

NEXUS-Swing（在 `nexus-swing/`，Python 3.12）：

```bash
pip install -r requirements.txt pytest
python -m pytest -q              # 約 15 秒
python -m nexus serve            # 本機執行，App 在 :8050
python -m nexus research         # 回測與選參數，需要網路
rm -rf ../frontend/public/nexus && cp -r app ../frontend/public/nexus   # 改過 app/ 必做
```

舊專案：

```bash
cd backend && pip install -r requirements.txt && python -m pytest -q     # 較慢，先只跑相關檔案
cd backend && python -m quant.run_daily --mode mock --out /tmp/snapshot.json   # 不加 --out 會覆寫正式的 snapshot.json
cd frontend && npm ci && npm test && npm run build
```

## 規則

- **不要改舊專案的檔案**，除非使用者明確要求。
- Antigravity 負責 `nexus-swing/app/`（介面），Claude 負責引擎、策略、風控、部署。跨範圍的改動先說明。
- 從最新的 `main` 開 `claude/<主題>` 分支，不直接推 `main`；使用者要求才開 PR 或合併。
- 合併 `nexus-swing/` 的引擎改動會立刻觸發雲端引擎；盤中（台灣 09:00–13:30）避免合併。
- 不要碰 `nexus-state` 分支，那是雲端帳戶的唯一紀錄。
- repo 是公開的：不要 commit 金鑰、密碼、帳戶資料，Actions 日誌也不能印出交易內容。
- 當沖**模擬**帳戶由 Claude 決定進場與提早出場（使用者 2026-12-29 決定，`nexus/trader.py`，見 `nexus-swing/APEX.md`）。股數、停損、單日停損上限與收盤前平倉由程式強制，Claude 不能改。
- 其他帳戶與任何真實下單只用固定規則，不呼叫大模型；`nexus/ai.py` 只做盤前否決、覆盤與日記，不能買進或改參數。
- 實盤三道鎖不得放寬或繞過；實盤登入失敗時不可退回模擬。
- 策略判斷只能用當下已知的資料；回測必須扣稅費與滑價，結果不如 0050 也要照實寫。
- 需要子代理時，先說明用途和理由，使用者授權後才開。
- 改引擎行為要附測試；說「完成」之前先跑測試。
