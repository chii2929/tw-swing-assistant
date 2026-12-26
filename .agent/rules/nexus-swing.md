# NEXUS-Swing 規則

只適用於 `nexus-swing/`、`frontend/public/nexus/` 與 `.github/workflows/nexus-autopilot.yml`。

- 動手前先讀 `nexus-swing/AGENTS.md`：分工、流程、資料格式與介面要求都在裡面。
- Antigravity 只改 `nexus-swing/app/` 和它的副本 `frontend/public/nexus/`。引擎、策略、風控、部署與 `config.yaml` 由 Claude 負責。
- `quant-rules.md` 的參數與持倉上限是舊專案的，不套用到 NEXUS-Swing；它的設定在 `nexus-swing/config.yaml`。
- 不要直接推 `main`，合併由使用者決定。
- repo 是公開的，不要寫入金鑰、帳戶資料，或使用者持有、追蹤哪些股票。

## 與 Claude 的交接流程（HANDOFF.md）

在 `tw-swing-assistant` 做 NEXUS-Swing 的工作時，與 Claude 用根目錄的 `HANDOFF.md` 協調，不要請使用者傳話。

**開工前先執行，並照內容做**：

```bash
git fetch origin '+refs/heads/*:refs/remotes/origin/*'
git show "$(git log --remotes=origin -1 --format=%H -- HANDOFF.md):HANDOFF.md"
```

（這份檔案可能在 Claude 還沒合併的分支上，所以不要只看自己的工作目錄。）

**收工前**：

1. 照檔案開頭「規定」的步驟，先取最新版，再更新「Antigravity 的進度」：日期、分支、做到哪、下一步。
2. 回答 Claude 留的問題。需要的資料或欄位，寫進「Antigravity → Claude」。
3. 全部做完時，把「目前輪到」改成 Claude。
4. 提交並推到自己的分支。沒推上去，Claude 就看不到。
