import { floorTwTick, suggestShares } from "./paperStore";
import { isEtfCode, isInverseEtf, lookupStockSync } from "./stockLookup";
import { ChartBar } from "./types";

function preferChineseName(code: string, ...candidates: (string | undefined | null)[]): string {
  const cleanList = candidates
    .map((s) => String(s || "").trim())
    .filter((s) => s.length > 0 && s.toUpperCase() !== code.toUpperCase());
  const cjk = cleanList.find((s) => /[\u4e00-\u9fff]/.test(s));
  return cjk || cleanList[0] || code;
}

export interface WatchStockItem {
  id: string;
  code: string;
  name: string;
  mode: "HOLDING" | "WATCHING";
  shares: number;
  avgPrice: number;
  lastReport?: StockDiagnosisReport;
}

export interface StockDiagnosisReport {
  evaluatedAt: string;
  code: string;
  name: string;
  industry: string;
  close: number;
  dayChangePct?: number;
  ma10: number;
  ma20: number;
  ma60: number;
  atr14: number;
  ret20: number;
  volRatio5: number;
  chipBuyDays5: number;
  chipRatio5: number;
  revenueYoY: number | null;
  isDisposition: boolean;
  limitBuyPrice: number;
  stopPrice: number;
  suggestedShares: number;
  suggestedAction?: "BUY" | "HOLD" | "ADD" | "REDUCE" | "EXIT" | "WAIT";
  suggestedReducePct?: number; // 0..100 AI risk-based reduction recommendation
  verdictBadge: string;
  verdictTone: "buy" | "hold" | "warn" | "sell";
  aiSource: string;
  summary: string;
  actionPlan: string;
  checks: { label: string; pass: boolean; detail: string }[];
  bars: ChartBar[];
}

/**
 * Backward-adjusts OHLC arrays for unadjusted ETF splits/reverse-splits
 * (e.g. 00632R 1:7 reverse split, 00631L 1:22 split) so MAs/ATR stay continuous.
 */
function adjustSplitsBackward(
  opens: number[],
  highs: number[],
  lows: number[],
  closes: number[]
): void {
  const n = closes.length;
  for (let i = 1; i < n; i++) {
    const prev = closes[i - 1];
    const curr = opens[i] > 0 ? opens[i] : closes[i];
    if (prev > 0 && curr > 0) {
      const ratio = curr / prev;
      if (ratio >= 1.8 || ratio <= 0.55) {
        for (let j = 0; j < i; j++) {
          opens[j] *= ratio;
          highs[j] *= ratio;
          lows[j] *= ratio;
          closes[j] *= ratio;
        }
      }
    }
  }
}

async function finmindFetch(
  dataset: string,
  params: Record<string, string>,
  token?: string
): Promise<Record<string, unknown>[]> {
  const q = new URLSearchParams({ dataset, ...params });
  const headers: Record<string, string> = {};
  if (token && token.trim()) {
    headers["Authorization"] = `Bearer ${token.trim()}`;
  }
  const res = await fetch(`https://api.finmindtrade.com/api/v4/data?${q.toString()}`, {
    headers,
  });
  if (!res.ok) throw new Error(`FinMind 查詢失敗 (${res.status})`);
  const json = await res.json();
  return Array.isArray(json.data) ? json.data : [];
}

function isoDaysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

function rollingMean(arr: number[], idx: number, win: number): number | null {
  if (idx + 1 < win) return null;
  let sum = 0;
  for (let i = idx - win + 1; i <= idx; i++) sum += arr[i];
  return sum / win;
}

export async function diagnoseStockOnDemand(
  item: WatchStockItem,
  swingBudget: number,
  finmindToken?: string,
  geminiApiKey?: string,
  marketBear?: boolean,
  intradayProxyUrl?: string,
  stockDirectory?: Record<string, string[]>
): Promise<StockDiagnosisReport> {
  const code = item.code.trim().toUpperCase();
  const isEtf = isEtfCode(code);
  const startPx = isoDaysAgo(165);
  const startRev = isoDaysAgo(430);
  const startInst = isoDaysAgo(25);

  const [infoRows, rawPxRows, instRows, revRows] = await Promise.all([
    finmindFetch("TaiwanStockInfo", { data_id: code }, finmindToken).catch(() => []),
    finmindFetch("TaiwanStockPrice", { data_id: code, start_date: startPx }, finmindToken).catch(() => []),
    isEtf
      ? Promise.resolve([])
      : finmindFetch(
          "TaiwanStockInstitutionalInvestorsBuySell",
          { data_id: code, start_date: startInst },
          finmindToken
        ).catch(() => []),
    isEtf
      ? Promise.resolve([])
      : finmindFetch(
          "TaiwanStockMonthRevenue",
          { data_id: code, start_date: startRev },
          finmindToken
        ).catch(() => []),
  ]);

  let pxRows = rawPxRows;
  let workerName = "";

  // Emerging Stock Board (興櫃) fallback: FinMind TaiwanStockPrice does not cover 興櫃 stocks!
  // Fetch 6-month daily bars via Cloudflare Worker (?daily=CODE -> Yahoo .TWO/.TW).
  if (!pxRows.length && intradayProxyUrl && intradayProxyUrl.trim()) {
    try {
      const base = intradayProxyUrl.trim().replace(/\/+$/, "");
      const wRes = await fetch(`${base}?daily=${encodeURIComponent(code)}&t=${Date.now()}`, {
        cache: "no-store",
      });
      if (wRes.ok) {
        const wJson = await wRes.json();
        const wData = wJson?.data;
        if (wData && Array.isArray(wData.bars) && wData.bars.length > 0) {
          workerName = String(wData.name || "");
          pxRows = wData.bars.map((b: Record<string, unknown>) => ({
            date: b.date,
            open: b.open,
            max: b.high,
            min: b.low,
            close: b.close,
            Trading_Volume: b.volume ?? 0,
            Trading_money: Number(b.close ?? 0) * Number(b.volume ?? 0),
          }));
        }
      }
    } catch {
      // continue to graceful fallback
    }
  }

  const info = infoRows[0] || {};
  const isEmerging = String(info.type || "").toLowerCase() === "emerging";
  const dirMeta = lookupStockSync(code, stockDirectory);

  if (!pxRows.length) {
    if (isEmerging || info.stock_name || dirMeta?.name || item.avgPrice > 0) {
      // Allow Emerging (興櫃) stock to be added & tracked even when proxy isn't configured yet
      const stockName = preferChineseName(code, String(info.stock_name || ""), dirMeta?.name, item.name, workerName);
      const refPx = item.avgPrice > 0 ? item.avgPrice : 0;
      return {
        evaluatedAt: new Date().toISOString().slice(0, 10),
        code,
        name: stockName,
        industry: isEmerging ? "興櫃股票" : String(info.industry_category || "興櫃/台股"),
        close: refPx,
        dayChangePct: 0,
        ma10: refPx,
        ma20: refPx,
        ma60: refPx,
        atr14: refPx > 0 ? Number((refPx * 0.04).toFixed(2)) : 0,
        ret20: 0,
        volRatio5: 1,
        chipBuyDays5: 0,
        chipRatio5: 0,
        revenueYoY: null,
        isDisposition: false,
        limitBuyPrice: refPx,
        stopPrice: refPx > 0 ? floorTwTick(refPx * 0.92, false) : 0,
        suggestedShares: refPx > 0 ? suggestShares(swingBudget, refPx, refPx * 0.92, false) : 0,
        suggestedAction: "WAIT",
        verdictBadge: "🟡 興櫃自選追蹤中",
        verdictTone: "warn",
        aiSource: "興櫃追蹤模式",
        summary:
          "已將此興櫃標的加入自選追蹤！請於「盤中盯盤 → 停損通知設定」貼上最新版 Cloudflare Worker Proxy URL，即可自動載入興櫃 6 個月日 K 與盤中即時報價。",
        actionPlan: "興櫃無漲跌幅限制且流動性較低，建議分批限價操作並設定停損。",
        checks: [{ label: "興櫃股票辨識", pass: true, detail: `${stockName}（已納入自選追蹤）` }],
        bars: [],
      };
    }
    throw new Error(`查無代號 ${code} 的台股價格資料，請確認股票或 ETF 代號是否正確`);
  }

  let dispRows: Record<string, unknown>[] = [];
  if (!isEtf) {
    try {
      dispRows = await finmindFetch(
        "TaiwanStockDispositionSecuritiesPeriod",
        { data_id: code, start_date: isoDaysAgo(25) },
        finmindToken
      );
    } catch {
      dispRows = [];
    }
  }
  const isDisposition = dispRows.length > 0;

  const stockName = preferChineseName(code, String(info.stock_name || ""), dirMeta?.name, item.name, workerName);
  const isInverse = isInverseEtf(code, stockName);
  const industry = isInverse
    ? "反向型 ETF"
    : isEtf
    ? "台股 ETF"
    : isEmerging
    ? `興櫃·${String(info.industry_category || "興櫃股票")}`
    : String(info.industry_category || "台股個股");

  const sortedPx = [...pxRows].sort((a, b) =>
    String(a.date) < String(b.date) ? -1 : 1
  );
  const closes = sortedPx.map((r) => Number(r.close));
  const highs = sortedPx.map((r) => Number(r.max));
  const lows = sortedPx.map((r) => Number(r.min));
  const opens = sortedPx.map((r) => Number(r.open));
  const vols = sortedPx.map((r) => Number(r.Trading_Volume));
  const turns = sortedPx.map((r) => Number(r.Trading_money));

  // Auto backward-adjust for splits/reverse-splits (e.g. 00632R 7x, 00631L 1:22)
  adjustSplitsBackward(opens, highs, lows, closes);

  const n = closes.length;
  if (n < 25) {
    throw new Error(`${code} 歷史交易日不足，無法計算均線與 ATR`);
  }

  const bars: ChartBar[] = sortedPx.map((r, i) => ({
    time: String(r.date),
    open: Number(opens[i].toFixed(2)),
    high: Number(highs[i].toFixed(2)),
    low: Number(lows[i].toFixed(2)),
    close: Number(closes[i].toFixed(2)),
    volume: Math.round(vols[i]),
    ma5: rollingMean(closes, i, 5),
    ma10: rollingMean(closes, i, 10),
    ma20: rollingMean(closes, i, 20),
    ma60: rollingMean(closes, i, 60),
  }));

  // Wilder ATR14
  let atr = highs[0] - lows[0];
  for (let i = 1; i < n; i++) {
    const tr = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
    atr = (atr * 13 + tr) / 14;
  }

  const lastIdx = n - 1;
  const close = closes[lastIdx];
  const prevClose = lastIdx >= 1 ? closes[lastIdx - 1] : close;
  const dayChangePct = prevClose > 0 ? close / prevClose - 1 : 0;
  const low = lows[lastIdx];
  const ma5 = rollingMean(closes, lastIdx, 5) ?? close;
  const ma10 = rollingMean(closes, lastIdx, 10) ?? close;
  const ma20 = rollingMean(closes, lastIdx, 20) ?? close;
  const ma20Prev = rollingMean(closes, lastIdx - 1, 20) ?? ma20;
  const ma60 = rollingMean(closes, lastIdx, 60) ?? ma20;
  const ret20 = n > 20 ? close / closes[lastIdx - 20] - 1 : 0;
  const avgTurn20 = rollingMean(turns, lastIdx, 20) ?? turns[lastIdx];
  const priorVol5 =
    lastIdx >= 5
      ? vols.slice(lastIdx - 5, lastIdx).reduce((a, b) => a + b, 0) / 5
      : vols[lastIdx];
  const volRatio5 = priorVol5 > 0 ? vols[lastIdx] / priorVol5 : 1;

  // Institutional last 5 trading dates
  const last5Dates = sortedPx.slice(-5).map((r) => String(r.date));
  const netByDate = new Map<string, number>();
  last5Dates.forEach((d) => netByDate.set(d, 0));
  instRows.forEach((r) => {
    const d = String(r.date);
    const nm = String(r.name || "");
    if (
      netByDate.has(d) &&
      (nm.includes("Foreign_Investor") || nm.includes("Investment_Trust"))
    ) {
      netByDate.set(
        d,
        (netByDate.get(d) || 0) + (Number(r.buy) - Number(r.sell))
      );
    }
  });
  const dailyNets = Array.from(netByDate.values());
  const chipBuyDays5 = dailyNets.filter((v) => v > 0).length;
  const volSum5 = vols.slice(-5).reduce((a, b) => a + b, 0);
  const chipRatio5 =
    volSum5 > 0 ? dailyNets.reduce((a, b) => a + b, 0) / volSum5 : 0;

  // Announced monthly revenue YoY
  let revenueYoY: number | null = null;
  if (revRows.length >= 13) {
    const todayStr = String(sortedPx[lastIdx].date);
    const visible = revRows.filter((r) => {
      const yr = Number(r.revenue_year);
      const mo = Number(r.revenue_month);
      const annYr = mo === 12 ? yr + 1 : yr;
      const annMo = mo === 12 ? 1 : mo + 1;
      const annDate = `${annYr}-${String(annMo).padStart(2, "0")}-10`;
      return annDate <= todayStr;
    });
    if (visible.length > 0) {
      const latestRev = visible[visible.length - 1];
      const yr = Number(latestRev.revenue_year);
      const mo = Number(latestRev.revenue_month);
      const prev = visible.find(
        (x) => Number(x.revenue_year) === yr - 1 && Number(x.revenue_month) === mo
      );
      if (prev && Number(prev.revenue) > 0) {
        revenueYoY = Number(latestRev.revenue) / Number(prev.revenue) - 1;
      }
    }
  }

  const rawInitStop = isInverse
    ? Math.max(close - 1.8 * atr, Math.min(low, ma20 * 0.985))
    : Math.max(close - 2 * atr, Math.min(low, ma20));
  let stopPrice = floorTwTick(rawInitStop, isEtf);
  if (stopPrice >= close) {
    stopPrice = floorTwTick(close * (isInverse ? 0.96 : 0.95), isEtf);
  }
  const limitBuyPrice = floorTwTick(close + (isInverse ? 0.35 : 0.5) * atr, isEtf);
  const suggestedShares = suggestShares(swingBudget, limitBuyPrice, stopPrice);

  // If HOLDING: compute dynamic stop relative to avgPrice
  let holdStop = stopPrice;
  let holdPnlPct = 0;
  if (item.mode === "HOLDING" && item.avgPrice > 0) {
    holdPnlPct = close / item.avgPrice - 1;
    if (isInverse) {
      if (holdPnlPct >= 0.03) {
        holdStop = Math.max(holdStop, floorTwTick(item.avgPrice * 1.003, true), floorTwTick(ma10, true));
      }
      if (holdPnlPct >= 0.08) {
        holdStop = Math.max(holdStop, floorTwTick(close * 0.96, true));
      }
    } else {
      const baseRisk = Math.max(item.avgPrice * 0.04, 2 * atr);
      if (close - item.avgPrice >= baseRisk) {
        holdStop = Math.max(holdStop, floorTwTick(item.avgPrice * 1.01, isEtf));
      }
      if (holdPnlPct > 0.3) {
        holdStop = Math.max(holdStop, floorTwTick(Math.max(ma5, close * 0.93), isEtf));
      }
    }
  }

  const trendPass = close > ma20 && ma20 > ma60 && ma20 > ma20Prev;
  const invTrendPass = close > ma20 && ma20 >= ma20Prev;
  const bias20 = ma20 > 0 ? close / ma20 - 1 : 0;
  const liqPass = avgTurn20 >= 50_000_000;
  const chipPass = chipBuyDays5 >= 2 && chipRatio5 >= 0.015;
  const revPass = revenueYoY !== null && revenueYoY >= 0.10;

  const checks = isInverse
    ? [
        {
          label: "大盤空頭順風",
          pass: Boolean(marketBear),
          detail: marketBear
            ? "大盤處於空頭保護期（反一順風可短波操作）"
            : "大盤目前非空頭，持有反一易承受趨勢逆風與轉倉耗損",
        },
        {
          label: "反一均線結構",
          pass: invTrendPass,
          detail: `收 ${close.toFixed(2)} / 10MA ${ma10.toFixed(2)} / 20MA ${ma20.toFixed(2)}`,
        },
        {
          label: "20MA 乖離不追高",
          pass: bias20 <= 0.05,
          detail: `乖離 ${(bias20 * 100).toFixed(1)}% (反一門檻 <= 5.0% 防暴力反彈)`,
        },
        {
          label: "流動性與稅率優勢",
          pass: liqPass,
          detail: `均成交值 ${Math.round(avgTurn20 / 1e6).toLocaleString()}M · ETF 證交稅 0.10%`,
        },
      ]
    : isEtf
    ? [
        {
          label: "ETF 多頭均線趨勢",
          pass: trendPass,
          detail: `收 ${close.toFixed(2)} / 20MA ${ma20.toFixed(2)} / 60MA ${ma60.toFixed(2)}`,
        },
        {
          label: "20日均成交值",
          pass: liqPass,
          detail: `${Math.round(avgTurn20 / 1e6).toLocaleString()} 百萬元 (門檻 >=50M)`,
        },
        {
          label: "20MA 乖離控制",
          pass: bias20 <= 0.08,
          detail: `距 20MA 乖離 ${(bias20 * 100).toFixed(1)}% (<= 8% 較安全)`,
        },
        {
          label: "ETF 交易特性",
          pass: true,
          detail: "指數型 ETF 不看單月營收/法人套利，享 0.10% 優惠證交稅",
        },
      ]
    : [
        {
          label: "多頭均線趨勢",
          pass: trendPass,
          detail: `收 ${close.toFixed(1)} / 20MA ${ma20.toFixed(1)} / 60MA ${ma60.toFixed(1)}`,
        },
        {
          label: "20日均成交值",
          pass: liqPass,
          detail: `${Math.round(avgTurn20 / 1e6).toLocaleString()} 百萬元 (門檻 >=50M)`,
        },
        {
          label: "外資+投信籌碼",
          pass: chipPass,
          detail: `近5日買超 ${chipBuyDays5} 天 (>=2天)，佔量 ${(chipRatio5 * 100).toFixed(1)}%`,
        },
        {
          label: "單月營收 YoY",
          pass: revPass,
          detail:
            revenueYoY !== null
              ? `${(revenueYoY * 100).toFixed(1)}% (門檻 >=10%)`
              : "查無近期營收",
        },
      ];

  // Baseline deterministic quant diagnosis (dynamic risk-based reduction instead of fixed 50%)
  let verdictBadge = "🟡 觀望等待";
  let verdictTone: StockDiagnosisReport["verdictTone"] = "warn";
  let suggestedAction: StockDiagnosisReport["suggestedAction"] = "WAIT";
  let suggestedReducePct = 0;
  let summary = "";
  let actionPlan = "";

  if (isDisposition) {
    verdictBadge = "🔴 處置股強制避開";
    verdictTone = "sell";
    suggestedAction = item.mode === "HOLDING" ? "EXIT" : "WAIT";
    suggestedReducePct = item.mode === "HOLDING" ? 100 : 0;
    summary = "目前處於證交所處置分盤交易期間，流動性受限且波動風險極高。";
    actionPlan =
      item.mode === "HOLDING"
        ? "禁止加碼，嚴守停損線，若跌破支撐建議優先大幅減碼或全數退場。"
        : "系統硬性規則強制剔除（REJECT），絕對不新建倉。";
  } else if (isInverse) {
    if (item.mode === "HOLDING" && item.avgPrice > 0) {
      if (close <= holdStop || (!marketBear && close < ma10)) {
        verdictBadge = "🔴 反一破線/大盤轉多（建議全數出場）";
        verdictTone = "sell";
        suggestedAction = "EXIT";
        suggestedReducePct = 100;
        summary = `收盤 ${close.toFixed(2)} 觸及防守價 ${holdStop.toFixed(2)} 或大盤已轉強（帳面 ${(holdPnlPct * 100).toFixed(1)}%）。`;
        actionPlan = "反向 ETF 具備每日重設與期貨轉倉耗損，破線或大盤轉多請嚴守紀律全數出場。";
      } else if (!marketBear) {
        suggestedReducePct = 70;
        verdictBadge = "🟠 大盤偏多逆風（建議減碼 70%）";
        verdictTone = "warn";
        suggestedAction = "REDUCE";
        summary = `目前大盤非空頭格局，反一帳面 ${(holdPnlPct * 100).toFixed(1)}%，逆勢持有易被磨損。`;
        actionPlan = `建議先減碼 70%，剩餘部位防守線緊守 ${holdStop.toFixed(2)} 元。`;
      } else if (holdPnlPct >= 0.08) {
        suggestedReducePct = holdPnlPct >= 0.12 ? 70 : 50;
        verdictBadge = `🎯 反一達 +8% 目標（建議先減碼 ${suggestedReducePct}% 鎖利）`;
        verdictTone = "hold";
        suggestedAction = "REDUCE";
        summary = `空頭反一波段已獲利 +${(holdPnlPct * 100).toFixed(1)}%，大盤急跌後易反彈，宜逢恐慌分批落袋。`;
        actionPlan = `建議先減碼 ${suggestedReducePct}% 鎖利，剩餘部位改以 10MA (${ma10.toFixed(2)}) / ${holdStop.toFixed(2)} 移動防守。`;
      } else {
        verdictBadge = "🟢 空頭順風續抱（守 10MA/停損）";
        verdictTone = "hold";
        suggestedAction = "HOLD";
        summary = `大盤空頭保護期對反一順風（帳面 ${(holdPnlPct * 100).toFixed(1)}%），結構維持健康。`;
        actionPlan = `續抱並將防守價設於 ${holdStop.toFixed(2)} 元，達 +8% 分批鎖利、避免長抱耗損。`;
      }
    } else {
      if (marketBear && invTrendPass && bias20 <= 0.05 && liqPass) {
        verdictBadge = "🟢 空頭順風反一波段（可限價布局）";
        verdictTone = "buy";
        suggestedAction = "BUY";
        summary = `大盤空頭順風、反一站上 20MA 且乖離 ${(bias20 * 100).toFixed(1)}%<=5% 未過熱（回測 PF=2.01）。`;
        actionPlan = `建議限價 <= ${limitBuyPrice.toFixed(2)} 元買進 ${suggestedShares} 股，停損 ${stopPrice.toFixed(2)} 元，短波目標 +8%。`;
      } else if (marketBear && bias20 > 0.05) {
        verdictBadge = "🟠 反一乖離過熱 (>5%) · 勿恐慌追高";
        verdictTone = "warn";
        suggestedAction = "WAIT";
        summary = `反一距月線乖離已達 ${(bias20 * 100).toFixed(1)}%，此時追高極易挨大盤暴力反彈耳光。`;
        actionPlan = `暫不追價，等待拉回 10MA (${ma10.toFixed(2)}) ~ 20MA (${ma20.toFixed(2)}) 附近再評估。`;
      } else {
        verdictBadge = "🔴 大盤偏多逆風 · 反一不建議建倉";
        verdictTone = "sell";
        suggestedAction = "WAIT";
        summary = `目前大盤非空頭格局，反一長期受複利與期貨轉倉耗損，勝率偏低。`;
        actionPlan = "空手觀望，僅於大盤跌破季線下彎（空頭保護期）且反一站上 20MA 時短波進場。";
      }
    }
  } else if (item.mode === "HOLDING" && item.avgPrice > 0) {
    const atrPct = close > 0 ? atr / close : 0.03;
    if (close <= holdStop || close < ma20 * 0.985) {
      verdictBadge = "🔴 破線建議停損/出場";
      verdictTone = "sell";
      suggestedAction = "EXIT";
      suggestedReducePct = 100;
      summary = `目前收盤 ${close.toFixed(2)} 已跌破月線或動態防守價 ${holdStop.toFixed(2)}（帳面 ${(holdPnlPct * 100).toFixed(1)}%）。`;
      actionPlan = `建議嚴守紀律於反彈或次日開盤全數出場 (100%)，收回資金保護本金。`;
    } else if (holdPnlPct >= 0.08 && close < ma10) {
      // Risk-based dynamic reduction percentage (25% ~ 70%)
      let riskPts = 0;
      if (close < ma20) riskPts += 2;
      if (atrPct >= 0.04) riskPts += 1;
      if (chipBuyDays5 <= 1) riskPts += 1;
      if (dayChangePct <= -0.03) riskPts += 1;
      if (holdPnlPct >= 0.25) riskPts += 1;
      suggestedReducePct = riskPts >= 4 ? 65 : riskPts >= 3 ? 50 : riskPts >= 2 ? 35 : 25;
      const trimSh = Math.max(1, Math.round((item.shares * suggestedReducePct) / 100));
      verdictBadge = `🟡 跌破10MA建議減碼 ${suggestedReducePct}%`;
      verdictTone = "warn";
      suggestedAction = "REDUCE";
      summary = `帳面獲利 ${(holdPnlPct * 100).toFixed(1)}% 但短線跌破 10MA (${ma10.toFixed(2)})，依波動與籌碼風險評估建議減碼 ${suggestedReducePct}%。`;
      actionPlan = `建議先減碼 ${suggestedReducePct}%（約 ${trimSh} 股）鎖住部分獲利，剩餘部位防守線設 ${holdStop.toFixed(2)} 元。`;
    } else if (holdPnlPct >= 0.2 && close >= ma10) {
      suggestedReducePct = holdPnlPct >= 0.3 ? 35 : 25;
      const trimSh = Math.max(1, Math.round((item.shares * suggestedReducePct) / 100));
      verdictBadge = `🚀 獲利達標建議先減碼 ${suggestedReducePct}% 鎖利`;
      verdictTone = "hold";
      suggestedAction = "REDUCE";
      summary = `帳面已獲利 +${(holdPnlPct * 100).toFixed(1)}% 且維持多頭，適合分批落袋並拉高移動停損。`;
      actionPlan = `可先減碼 ${suggestedReducePct}%（約 ${trimSh} 股）鎖利，剩餘部位以 ${holdStop.toFixed(2)} 元移動防守。`;
    } else if (holdPnlPct >= 0.05 && trendPass && chipPass && dayChangePct >= 0.015) {
      verdictBadge = "🟢 強勢續攻（可評估小幅加碼）";
      verdictTone = "hold";
      suggestedAction = "ADD";
      suggestedReducePct = 0;
      summary = `股價脫離成本區（+${(holdPnlPct * 100).toFixed(1)}%）且均線多頭、法人近5日買超 ${chipBuyDays5} 天。`;
      actionPlan = `趨勢強勁，可續抱或小幅加碼約 25%（不追高於 ${limitBuyPrice.toFixed(2)}），停損上移至 ${holdStop.toFixed(2)} 元。`;
    } else {
      verdictBadge = "🟢 趨勢正常續抱";
      verdictTone = "hold";
      suggestedAction = "HOLD";
      suggestedReducePct = 0;
      summary = `股價守穩月線支撐之上（帳面 ${(holdPnlPct * 100).toFixed(1)}%），法人近5日買超 ${chipBuyDays5} 天。`;
      actionPlan = `建議續抱，並將移動停損/保本線設定於 ${holdStop.toFixed(2)} 元（只升不降）。`;
    }
  } else {
    if (trendPass && chipPass && liqPass) {
      verdictBadge = "🟢 趨勢籌碼俱佳（可掛單）";
      verdictTone = "buy";
      suggestedAction = "BUY";
      summary = `均線呈多頭排列（收盤 > 20MA > 60MA），且外資投信近5日買超 ${chipBuyDays5} 天（佔量 ${(chipRatio5 * 100).toFixed(1)}%）。`;
      actionPlan = `若大盤允許進場，建議盤中零股限價 <= ${limitBuyPrice.toFixed(2)} 元買進 ${suggestedShares} 股（不追高），成交後停損設 ${stopPrice.toFixed(2)} 元。`;
    } else if (close > ma60 && close >= ma20 * 0.98) {
      verdictBadge = "🟡 多頭整理（等轉強/拉回）";
      verdictTone = "warn";
      suggestedAction = "WAIT";
      summary = `長線仍在季線之上，但短線籌碼或營收尚未全面共振。`;
      actionPlan = `暫不追價，可觀察拉回 20MA（約 ${ma20.toFixed(2)} 元）止跌且法人轉買時再行布局。`;
    } else {
      verdictBadge = "🔴 趨勢偏弱不建議買進";
      verdictTone = "sell";
      suggestedAction = "WAIT";
      summary = `股價位於月線/季線下方或均線下彎，買盤動能不足，容易陷入盤跌耗損。`;
      actionPlan = `建議空手觀望，等待重新站穩 20MA (${ma20.toFixed(2)} 元) 且放量轉強再評估。`;
    }
  }

  let aiSource = "量化引擎即時診斷";

  // Optional Gemini qualitative enhancement if user pasted key on iPhone
  if (geminiApiKey && geminiApiKey.trim() && !isDisposition) {
    try {
      const rolePrompt =
        item.mode === "HOLDING"
          ? `使用者目前持有此股 ${item.shares} 股，買進均價 ${item.avgPrice} 元（帳面 ${(holdPnlPct * 100).toFixed(1)}%），動態防守價 ${holdStop} 元。請依波動、籌碼、均線風險評估該續抱(HOLD)、加碼(ADD)、減碼(REDUCE)還是出場(EXIT)，若建議減碼請給出最適當的減倉百分比 suggested_reduce_pct (例如 20~70，不要死板固定 50%)。`
          : `使用者尚未持有，正在觀察是否買進。系統算出的不追高限價上限為 ${limitBuyPrice} 元、初始停損 ${stopPrice} 元、建議 ${suggestedShares} 股。請評估現在是否適合進場。`;

      const prompt = isInverse
        ? `你是專業台股反向型 ETF 波段風控顧問，請針對 ${code} ${stockName} (${industry}) 給出精準繁體中文診斷（注意：反向 ETF 無營收、法人買賣多為造市套利，大盤空頭=${marketBear ? "是(順風)" : "否(逆風)"}，且具期貨轉倉與複利耗損、合理波段目標 +8%、不追高 20MA 乖離 <=5%）：
- 最新收盤：${close}（日漲跌 ${(dayChangePct * 100).toFixed(2)}%）｜10MA：${ma10.toFixed(2)}｜20MA：${ma20.toFixed(2)}（乖離 ${(bias20 * 100).toFixed(1)}%）｜ATR14：${atr.toFixed(2)}
- 情境：${rolePrompt}

請只回傳 JSON 格式：{"badge":"簡短結論","tone":"buy或hold或warn或sell","action":"BUY或HOLD或ADD或REDUCE或EXIT或WAIT","suggested_reduce_pct":0到100整數,"summary":"60字內反向ETF空頭趨勢與耗損分析","action_plan":"65字內具體操作價位、減碼比例與紀律建議"}`
        : `你是專業台股波段風控顧問，請針對 ${code} ${stockName} (${industry}) 給出精準繁體中文診斷：
- 最新收盤：${close}（日漲跌 ${(dayChangePct * 100).toFixed(2)}%）｜10MA：${ma10.toFixed(2)}｜20MA：${ma20.toFixed(2)}｜60MA：${ma60.toFixed(2)}｜ATR14：${atr.toFixed(2)}
- 近20日報酬：${(ret20 * 100).toFixed(1)}%｜當日量比：${volRatio5.toFixed(2)}x
- 外資+投信近5日買超天數：${chipBuyDays5}/5 天（累計佔量 ${(chipRatio5 * 100).toFixed(2)}%）
- 最新已公布單月營收 YoY：${revenueYoY !== null ? (revenueYoY * 100).toFixed(1) + "%" : "未知"}
- 情境：${rolePrompt}

請只回傳 JSON 格式：{"badge":"簡短結論(如🟢 續抱上移停損 / 🟡 建議減碼30% / 🟢 可限價布局 / 🔴 破線建議停損)","tone":"buy或hold或warn或sell","action":"BUY或HOLD或ADD或REDUCE或EXIT或WAIT","suggested_reduce_pct":0到100整數,"summary":"60字內技術與籌碼風險綜合分析","action_plan":"65字內具體操作價位、減碼比例與紀律建議"}`;

      const models = [
        "gemini-4-neon",
        "gemini-4-hydrogen",
        "gemini-3.8-flash",
        "gemini-3.7-flash",
      ];
      for (const modelName of models) {
        const gRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(
            geminiApiKey.trim()
          )}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: {
                responseMimeType: "application/json",
                temperature: 0.15,
              },
            }),
          }
        );
        if (gRes.ok) {
          const gData = await gRes.json();
          const rawText =
            gData?.candidates?.[0]?.content?.parts?.[0]?.text || "";
          const parsed = JSON.parse(rawText);
          if (parsed.badge && parsed.summary && parsed.action_plan) {
            verdictBadge = String(parsed.badge);
            if (["buy", "hold", "warn", "sell"].includes(parsed.tone)) {
              verdictTone = parsed.tone;
            }
            if (["BUY", "HOLD", "ADD", "REDUCE", "EXIT", "WAIT"].includes(parsed.action)) {
              suggestedAction = parsed.action;
            }
            if (typeof parsed.suggested_reduce_pct === "number" && !Number.isNaN(parsed.suggested_reduce_pct)) {
              suggestedReducePct = Math.max(0, Math.min(100, Math.round(parsed.suggested_reduce_pct)));
            }
            summary = String(parsed.summary);
            actionPlan = String(parsed.action_plan);
            aiSource = `${modelName} AI 深度診斷`;
            break;
          }
        }
      }
    } catch {
      // Gracefully keep deterministic quantitative report on network/503 spike
    }
  }

  return {
    evaluatedAt: sortedPx[lastIdx].date as string,
    code,
    name: stockName,
    industry,
    close: Number(close.toFixed(2)),
    dayChangePct: Number(dayChangePct.toFixed(4)),
    ma10: Number(ma10.toFixed(2)),
    ma20: Number(ma20.toFixed(2)),
    ma60: Number(ma60.toFixed(2)),
    atr14: Number(atr.toFixed(2)),
    ret20,
    volRatio5,
    chipBuyDays5,
    chipRatio5,
    revenueYoY,
    isDisposition,
    limitBuyPrice,
    stopPrice: item.mode === "HOLDING" ? holdStop : stopPrice,
    suggestedShares,
    suggestedAction,
    suggestedReducePct,
    verdictBadge,
    verdictTone,
    aiSource,
    summary,
    actionPlan,
    checks,
    bars: bars.slice(-60),
  };
}

/** Lightweight OHLCV bar fetcher for live price updates on custom simulated positions */
export async function fetchLatestBarsForCode(
  code: string,
  finmindToken?: string
): Promise<ChartBar[]> {
  const clean = code.trim().toUpperCase();
  if (!clean) return [];
  const pxRows = await finmindFetch(
    "TaiwanStockPrice",
    { data_id: clean, start_date: isoDaysAgo(105) },
    finmindToken
  );
  if (!pxRows.length) return [];
  const sorted = [...pxRows].sort((a, b) =>
    String(a.date) < String(b.date) ? -1 : 1
  );
  const opens = sorted.map((r) => Number(r.open));
  const highs = sorted.map((r) => Number(r.max));
  const lows = sorted.map((r) => Number(r.min));
  const closes = sorted.map((r) => Number(r.close));
  adjustSplitsBackward(opens, highs, lows, closes);
  return sorted
    .map((r, i) => ({
      time: String(r.date),
      open: Number(opens[i].toFixed(2)),
      high: Number(highs[i].toFixed(2)),
      low: Number(lows[i].toFixed(2)),
      close: Number(closes[i].toFixed(2)),
      volume: Math.round(Number(r.Trading_Volume)),
      ma5: rollingMean(closes, i, 5),
      ma10: rollingMean(closes, i, 10),
      ma20: rollingMean(closes, i, 20),
      ma60: rollingMean(closes, i, 60),
    }))
    .slice(-60);
}
