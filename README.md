# AI 台股私人波段投資助理（iPhone PWA 版）

專為平日無法盯盤、小資（預設本金 NT$100,000）台股投資人設計的「盤後量化選股 + AI 質化排雷 + 動態出場狀態機 + 外部統計評估 + 雙軌模擬交易」系統。

> **免責聲明**：本系統僅供個人量化策略研究與決策輔助，不構成任何投資建議，亦不具備自動券商下單功能。

---

## 一、 系統四大分頁與雙軌模擬機制

1. **今日決策清單**：TAIEX 大盤多空濾網、美股/費半(SOX)/台積電 ADR/VIX 盤前環境分數、10 道還原價選股淘汰漏斗、Gemini AI 排雷評級（`BUY` / `WATCH` / 處置股強制 `REJECT`）、還原 K 線圖（紅漲綠跌 + 20/60MA + 停損線）、一鍵加入模擬倉。
2. **持倉風控監控**：即時依最新每日快照重算未實現損益、動態出場狀態機提示（停損 > 滿 7 日未達 3% 時間停損 > 10~20% 破 10MA 減碼一半 > 1R 保本 / >20% 波段追蹤停損上移）。
3. **策略健康度與外部評估（系統全自動跟單模擬）**：Sharpe / Profit Factor / MDD / 尾端動能四燈號、全自動按訊號隔日開盤跟單回測資金曲線、1,000 次蒙地卡羅重抽模擬與歷史跟單明細。
4. **模擬建倉與覆盤日誌（iPhone 本機持久化）**：透過瀏覽器 IndexedDB 在 iPhone 本機永久保存你的模擬建倉與平倉紀錄，精算最低手續費 NT$20 與賣出 0.3% 證交稅，自動統計你的**個人勝率、賺賠比、Profit Factor 與平均 R 倍數**，並支援 JSON 備份匯出/匯入。

---

## 二、 本機開發與測試

```powershell
# 1. 執行後端 65 項量化與防呆單元測試
cd backend
.\.venv\Scripts\python.exe -m pytest -v

# 2. 產出最新每日快照（未設定環境變數時自動使用 Mock 資料）
.\.venv\Scripts\python.exe -m quant.run_daily --mode auto --stage final

# 3. 啟動前端開發伺服器
cd ..\frontend
npm.cmd run dev
```

---

## 三、 免費申請三組金鑰（切換真實台股資料 + AI 審查 + 手機推播）

| 金鑰名稱 | 免費申請步驟 | 用途 |
|---|---|---|
| `FINMIND_TOKEN` | 前往 https://finmindtrade.com/ 註冊登入 → 個人頁面複製 API Token（免費版即可，系統已內建自算除權息還原價）。 | 抓取台股日 K、三大法人、月營收、除權息與處置股 |
| `GEMINI_API_KEY` | 前往 https://aistudio.google.com/ → 點選 **Get API key** 建立免費金鑰。 | Gemini Structured Outputs 新聞與法說利空質化排雷 |
| `TELEGRAM_BOT_TOKEN` & `TELEGRAM_CHAT_ID` | 1. 在 Telegram 搜尋 `@BotFather`，傳送 `/newbot` 取得 `TELEGRAM_BOT_TOKEN`。<br>2. 對你的新機器人隨便傳一句話，然後在瀏覽器開啟 `https://api.telegram.org/bot<你的TOKEN>/getUpdates`，複製結果中的 `"chat":{"id": 123456789}` 數字即為 `TELEGRAM_CHAT_ID`。 | 每個交易日 18:30 自動推播盤後選股與風控摘要到 iPhone |

---

## 四、 部署至 GitHub Pages 並在 iPhone 安裝為 App（免伺服器、零費用）

1. 在 GitHub 建立一個 Repository，將本資料夾推送上去。
2. 進入 GitHub Repo → **Settings → Secrets and variables → Actions → New repository secret**，填入上述 4 個變數：
   - `FINMIND_TOKEN`
   - `GEMINI_API_KEY`
   - `TELEGRAM_BOT_TOKEN`
   - `TELEGRAM_CHAT_ID`
3. 進入 **Settings → Pages → Build and deployment**，將 **Source** 設為 **GitHub Actions**。
4. 進入 **Actions** 分頁 → 點選 `Daily Taiwan Swing Assistant & PWA Deploy` → 點選 **Run workflow** 先手動乾跑一次（之後台灣時間每週一至週五 **15:45 初篩** 與 **18:30 定稿推播** 會自動執行）。
5. **在 iPhone 安裝**：
   - 用 iPhone 的 **Safari** 開啟部署好的 GitHub Pages 網址。
   - 點擊底部中間的 **「分享」圖示** → 往下滑點選 **「加入主畫面 (Add to Home Screen)」** → 點選右上角 **「新增」**。
   - 桌面即會出現深色 K 線圖示的 **「波段助理」App**，全螢幕獨立運行！

> **隱私提醒**：GitHub 免費帳號的公開 Pages 網址任何人知道連結都能瀏覽策略選股畫面（你的個人模擬建倉存在 iPhone 本機 IndexedDB，不會公開在網頁上）；若希望連選股畫面都加上密碼鎖，可改接免費的 Cloudflare Pages + Cloudflare Access Email OTP 驗證。
