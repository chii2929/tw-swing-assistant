# 協作規則（Antigravity、Claude 共用）

NEXUS-Swing 由兩個代理一起維護。**介面設計由 Antigravity 負責；引擎、策略、風控、資料與部署由 Claude 負責。**

| 範圍 | 負責 |
|---|---|
| `app/`（畫面、樣式、圖表、3D 關聯圖、圖示、`sw.js`） | Antigravity |
| `nexus/`、`config.yaml`、`tests/`、`nexus-autopilot.yml`、`ANALYSIS.md` | Claude |
| 本檔的「資料格式」 | 改之前兩邊都要同意，並同時更新 `tests/test_contract.py` |

需要對方範圍內的改動時，寫進根目錄的 `HANDOFF.md`，不要直接改。每次開工前先讀它，收工前更新。

## 流程

1. 先 `git fetch`，從最新的 `main` 開自己的分支：`ui/<主題>` 或 `claude/<主題>`。不要直接推 `main`，不要 force-push 別人的分支。
2. 改過 `app/` 後同步發布副本（測試會檢查兩者一致）：
   `rm -rf ../frontend/public/nexus && cp -r app ../frontend/public/nexus`
3. `python -m pytest -q` 全過才開 PR，由使用者合併。
4. `nexus-state` 分支只有雲端引擎能寫，任何人都不要動。

只改 `app/` 或 `.md` 的合併不會觸發交易引擎，但會觸發舊專案的 `daily.yml` 來發布網頁。

## 本機預覽

`cp .env.example .env` 後執行 `python -m nexus serve`，開 http://localhost:8050 。沒有資料時先跑 `python -m nexus plan`（需要網路）。

## App 不能破壞的事

- 純靜態檔，沒有建置步驟；路徑一律相對（部署在 `/<repo>/nexus/`）。新增檔案時加進 `sw.js` 的 `SHELL`。
- **資料外洩防線**：`app.js` 的「encrypted loading」區塊負責解密，金鑰只存在裝置的 IndexedDB 且不可匯出。不要把密碼、解密後的資料寫進 localStorage、網址、日誌或第三方服務，也不要加入外部腳本或分析工具。
- `sw.js` 只能刪除 `nexus-app-` 開頭的快取，同網域還有舊 App。
- App 只能看，不能下單。控制一律走 Telegram。
- 外部文字（新聞、AI 日記、股票名稱）輸出前都要經過 `esc()`。
- 圖表需保留 TradingView 標示（Lightweight Charts 授權要求）。

## 使用者對介面的要求

- 乾淨、直觀、好操作；不要黑底金色、超大獲利數字這類「投資詐騙 App」的樣子。
- 台股慣例：紅漲綠跌。
- 完整 K 線（5 分／日／週／月），正下方必須有對齊的成交量長條並標張數。
- 持股、建議、交易紀錄都要看得到股數與投入金額。
- 關聯圖是 3D 空間、低飽和的立體球，可以放大。
- 模擬交易要清楚標示；不要隱藏「沒有贏過 0050」或當沖虧損這類結果。

## 資料格式

`load(名稱)` 會讀取並解密。金額為元，`shares` 與 `volume` 為**股**（1 張 = 1,000 股），比率為小數（0.05 = 5%），時間為台灣時間。

| 名稱 | 內容 |
|---|---|
| `dashboard` | 主資料，盤中約每 3 分鐘更新，欄位見下 |
| `k_<代號>` | 約 5 年日 K：`d` 日期、`o h l c` 價格、`v` 成交股數，皆為等長陣列。每月重寫一次 |
| `daily` | `{代號: 同上格式}`，最近 40 日。與 `k_` 依日期合併，以 `daily` 為準 |
| `intraday` | `{代號: [{d,t,o,h,l,c,v}]}`，當日 5 分 K |
| `scan` | 全市場掃描結果 `{asof, rows[]}`，約 600 檔，欄位同 `scan.picks[]`，可依 `cats`、`group` 篩選；入選與持有的股票另有 `k_` 與 `daily` |
| （gist）`nexus-sync.enc` | 手機寫、引擎只讀。內容是 base64，解開後與其他 `.enc` 同格式（`NX1`＋salt 16＋nonce 12＋密文，gzip JSON，AAD 為 `NX1`），金鑰也用同一組。JSON：`{kind:"nexus-sync", v:1, at:毫秒, watch:{代號:{on:bool,at:毫秒}}, settings:{…}}`。引擎只採用 `watch`，每檔以時間較新者為準；`settings` 只供手機之間同步 |
| `names` | 搜尋用：`{代號:[名稱,分類,收盤價,漲跌幅]}`，包含上市櫃、ETF、興櫃，約 0.12 MB |
| `info` | 全部上市櫃的 `chips`（格式為 `{代號:{foreign,trust,dealer,total}}`）、`margin`、`whale`（格式同上，直接以代號為鍵）、`fundamentals`、`listed{代號:[名稱,產業代碼]}`、`emerging`（興櫃行情）。約 0.5 MB，需要核心池以外的股票時再載入 |
| `backtest` | `swing`、`daytrade` 回測結果 |

`dashboard` 欄位：

- `updated` `mode` `broker` `feed`、`paused` `stopped` `blocked`（不買進的原因或 null）
- `accounts.swing`、`accounts.daytrade`：`equity initial cash unsettled exposure drawdown today`、`stats{n,win_rate,pnl,pf}`、`curve[{date,equity,bench}]`
- `positions[]`：`code name kind shares entry cost stop price pnl exit why opened`（`cost` 是含手續費的投入金額，`pnl` 已扣預估賣出費用）
- `trades[]`：`code name kind shares entry exit in out pnl ret why`
- `fills[]`：`t side code name shares price kind why source`
- `plan`：`asof regime index index_ret anchors impacts`、`picks[{code,name,cluster,score,limit,stop,veto,shares,amount}]`
- `rank[]`：`code name cluster score factors limit stop`
- `quotes{代號}`：`name price prev open high low volume asks bids limit_up limit_down date ts source`；`limit_up`、`limit_down` 為 null 代表沒有漲跌幅限制（興櫃），不要自行用 10% 推算（槓桿 ETF 是 20%）（`asks`、`bids` 為 `[價格, 張數]`）
- `scan`（全市場觀察帳戶，永遠是模擬；第一次掃描前只有帳戶欄位）：`asof made listed scored`、`account`（同 `accounts.swing`）、`positions[]` `trades[]` `fills[]`（同上，`kind` 為 `scan`）、
  `hot[{name,n,ret5,ret20,flow,heat,top[{code,name,ret20}]}]` 熱門分類、`groups[]` 電子／軟體資訊／金融／生技醫療／傳產其他（同 `hot` 格式）、
  `picks[{code,name,cluster,cats,group,score,close,limit,stop,ret5,ret20,veto}]`
- `chips{代號}`：`institutional{foreign,trust,dealer,total}`（張，每日盤後）；`top_buy`、`top_sell` 目前永遠是空陣列，券商分點沒有可用的官方來源
  - `margin{balance,change,short_balance,short_change}`：融資餘額、比前一日增減、融券餘額、比前一日增減（張，每日），可能為 null
  - `whale{date,pct_400,pct_1000,diff_1000}`：400 張以上、1,000 張以上大戶持股比例（小數，每週），`diff_1000` 為比前一週增減，第一週為 null；整個欄位可能為 null
- `daytrade_watch[]`：當沖候選的即時狀態，`code name status need_pace`，有資料時另有 `bar range_high range_low vwap pace`。`status` 是可直接顯示的中文（等待開盤資料、建立開盤區間、觀察：做多／放空、型態成立：名稱（分數）、持有中、今日已出場、已過進場時間）；`short_ok` 為可否先賣後買；`side` 為選定方向（1 做多、-1 放空），`why` 是理由（可能是空字串），`news[]` 最多 2 則標題；定案後只剩最多 6 檔；`close` 為前一日收盤，`plan[{side,limit,stop,target,win,loss,rr,gap}]` 為開盤前參考價位（`win`、`loss` 是一張的淨盈虧金額，`gap` 是限價離收盤的比例），可能是空陣列。`plan[].odds`（可能沒有）是回放結果：`n filled fill target stop time green avg days past`，比例以成交者為分母，`avg` 是每股淨損益，`past` 是同規則過去真實結果（`filled` 為 0 時沒有其他欄位）。每列都是一張
- `health{open, quotes, missing, blind[], reason}`：`open` 今天是否開市；`quotes` 為 `ok`、`unstable`（最近一直抓不到或有持股沒有即時價）、`down`（10 分鐘內累計 3 分鐘以上抓不到且還沒恢復）、`idle`（非盤中）；`blind[]` 是沒有即時價的持股代號，停損暫時不會執行。引擎整個停掉時這些欄位不會更新，要另外看 `updated`
- `next{at("YYYY-MM-DD HH:MM"), what}`：下一個時間點，可能為 null；`at` 已過就不要顯示
- `day_pick`（第一輪篩選前是空物件）：`at final codes[] market{名稱: 台股收盤後漲跌比例} news_ok dropped[{code,name,why}] us_news[] rounds[{at,codes}]`
- `multi`（APEX 長短線帳戶，永遠是模擬）：`asof made`、`picks[{code,name,why,horizon,score,known,close,cluster,veto,plan}]`、`shorts[{code,name,why,score}]`（只觀察）、`account positions[] trades[] fills[]`（同 `scan`，`kind` 為 `multi`）。第一次掃描前只有帳戶欄位
- 價位卡：`plan.picks[].plan`、`scan.picks[].plan`、`multi.picks[].plan`、`watchlist[].plans[]`，格式 `{kind(day|short|medium|long，可能沒有), side, limit, stop, target, win, loss, rr, shares, over}`。`win`、`loss` 是**每股**淨盈虧，乘上股數就是金額；`shares` 是系統預設股數，0 代表資金太小；可能為 null 或空陣列。自訂股數只加密存在手機
- `day_risk`：當沖單日停損上限，`limit auto min max per_trade today halted decider`（元；`decider` 為 Claude 或固定規則）。App 修改時寫入同步檔 `settings.day_loss{amount(整數或 null＝自動), at(毫秒)}`，引擎檢查範圍後套用
- 放空部位：`positions[].side` 為 -1（沒有這欄或 1 為做多），名稱後面加「（空）」，市值為 `股數 × (2 × 進價 − 現價)`；`fills` 先賣後買
- `fundamentals{代號}`：`pe pb eps rev_yoy rev_month target`；虧損公司的 `pe`、`eps` 為 null，`eps` 為近四季（收盤價 ÷ 本益比），`target` 永遠是 null（沒有來源）
- `watchlist[]`：使用者用 Telegram `/watch` 設定，只顯示、不交易。`code name market(上市櫃|興櫃|ETF) cats ret5 ret20 score restricted`（可為 null）。這是私人資料，不得寫進 repo
- `graph`：`clusters{分類:{代號:名稱}}`、`links[{from,to,kind,note}]`（`kind`：供應、集團、合作、同業、追蹤、成分），要併入 `network.js` 的核心池一起畫。只收有公開來源的關係，不影響策略
- `quotes.TWII`（加權指數，盤中即時）、`quotes.TXF`（台指期近月，`volume` 單位是口、只有每日收盤、`ts` 為 null）；K 線在 `k_TWII`、`k_TXF`。台指期換月沒有還原，換月日會有跳空
- `index_night`：台指期當日早上結束的夜盤收盤價，可能為 null
- `bot`：Telegram 機器人帳號名稱，可能為 null。`https://t.me/<bot>?start=watch_2330` 會打開對話，使用者按「開始」就加入追蹤；`unwatch_2330` 是移除；多檔用底線相連（總長 64 字元內）
- `watch_at{代號:{on,at}}`：引擎目前採用的每檔最後一次異動（毫秒時間），手機用它和自己的紀錄比新舊
- `sync`：`{at, error}`，引擎最近讀到的手機同步時間與錯誤訊息
- `info_at`：以上盤後資料的更新時間
- `news` `journal` `diary` `gate` `risk` `params` `ai_usage`
