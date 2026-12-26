# NEXUS-Swing 規則

只適用於 `nexus-swing/`、`frontend/public/nexus/` 與 `.github/workflows/nexus-autopilot.yml`。

- 每次開工前先 `git fetch origin` 後讀最新的 `HANDOFF.md`（可能在對方未合併的分支上，讀法寫在該檔開頭）；收工前更新自己那一節並推上自己的分支。沒輪到自己時不動工。
- 動手前先讀 `nexus-swing/AGENTS.md`：分工、流程、資料格式與介面要求都在裡面。
- Antigravity 負責 `nexus-swing/app/`（介面）。引擎、策略、風控與部署由 Claude 負責。
- `quant-rules.md` 的參數與持倉上限是舊專案的，不套用到 NEXUS-Swing；它的設定在 `nexus-swing/config.yaml`。
