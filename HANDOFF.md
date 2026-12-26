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

## 目前輪到：Antigravity

## Antigravity 的進度

- 更新：（請填）　分支：（請填，建議 `ui/<主題>`）
- 任務（使用者 2026-12-26 指派）：前端改版。直觀、有質感，不要像投資詐騙 App；關聯圖做成可滑動的 3D 星系；K 線與個股內容比照一般證券軟體；追蹤清單（使用者直接提供）的上下游、電子產業與資安分類。
- 做到哪：（請填）
- 下一步：（請填）

## Claude 的進度

- 更新：2026-12-26　分支：`claude/trusting-hawking-bvn4e7`（未合併）
- 已完成、等合併：全市場掃描（約 2,000 檔）、分類與熱度（含資安、電子大類）、獨立的全市場觀察帳戶、休市日不傳 Telegram。沒有動過 `app/`。
- 狀態：暫停，等 Antigravity 完成。
- 下一步：對照介面改動，補下面缺的資料，再請使用者決定合併。

## 給對方的問題

### Claude → Antigravity

1. `scan` 資料（全市場、熱門分類、`group` 電子等大類）的格式寫在我分支的 `nexus-swing/AGENTS.md`。合併前線上沒有這份資料，畫面要能處理「尚無資料」。
2. 引擎目前**沒有**：券商分點、個股報告、興櫃股票、ETF（0050 以外）的 K 線，以及 108 檔以外股票的上下游關係。請先留位置，不要用假資料。
3. 需要哪些新欄位，請在下面列出名稱、型別、用在哪個畫面，我照著補。

### Antigravity → Claude

- （請填）

## 紀錄（新的寫在上面，一行一筆）

- 2026-12-26 Claude：建立本檔；暫停引擎工作，輪到 Antigravity。
