import { suggestShares } from "./paperStore";
import { ChartBar } from "./types";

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
  verdictBadge: string;
  verdictTone: "buy" | "hold" | "warn" | "sell";
  aiSource: string;
  summary: string;
  actionPlan: string;
  checks: { label: string; pass: boolean; detail: string }[];
  bars: ChartBar[];
}

function floorTwTick(price: number): number {
  if (price <= 0) return 0;
  const tick =
    price < 10
      ? 0.01
      : price < 50
      ? 0.05
      : price < 100
      ? 0.1
      : price < 500
      ? 0.5
      : price < 1000
      ? 1.0
      : 5.0;
  return Number((Math.floor((price + 1e-9) / tick) * tick).toFixed(2));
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
  geminiApiKey?: string
): Promise<StockDiagnosisReport> {
  const code = item.code.trim();
  const startPx = isoDaysAgo(165);
  const startRev = isoDaysAgo(430);
  const startInst = isoDaysAgo(25);

  const [infoRows, pxRows, instRows, revRows] = await Promise.all([
    finmindFetch("TaiwanStockInfo", { data_id: code }, finmindToken).catch(() => []),
    finmindFetch("TaiwanStockPrice", { data_id: code, start_date: startPx }, finmindToken),
    finmindFetch(
      "TaiwanStockInstitutionalInvestorsBuySell",
      { data_id: code, start_date: startInst },
      finmindToken
    ).catch(() => []),
    finmindFetch(
      "TaiwanStockMonthRevenue",
      { data_id: code, start_date: startRev },
      finmindToken
    ).catch(() => []),
  ]);

  if (!pxRows.length) {
    throw new Error(`查無代號 ${code} 的台股價格資料，請確認四碼股票代號是否正確`);
  }

  let dispRows: Record<string, unknown>[] = [];
  try {
    dispRows = await finmindFetch(
      "TaiwanStockDispositionSecuritiesPeriod",
      { data_id: code, start_date: isoDaysAgo(25) },
      finmindToken
    );
  } catch {
    dispRows = [];
  }
  const isDisposition = dispRows.length > 0;

  const info = infoRows[0] || {};
  const stockName = String(info.stock_name || item.name || code);
  const industry = String(info.industry_category || "台股個股");

  const sortedPx = [...pxRows].sort((a, b) =>
    String(a.date) < String(b.date) ? -1 : 1
  );
  const closes = sortedPx.map((r) => Number(r.close));
  const highs = sortedPx.map((r) => Number(r.max));
  const lows = sortedPx.map((r) => Number(r.min));
  const opens = sortedPx.map((r) => Number(r.open));
  const vols = sortedPx.map((r) => Number(r.Trading_Volume));
  const turns = sortedPx.map((r) => Number(r.Trading_money));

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

  const rawInitStop = Math.max(close - 2 * atr, Math.min(low, ma20));
  let stopPrice = floorTwTick(rawInitStop);
  if (stopPrice >= close) {
    stopPrice = floorTwTick(close * 0.95);
  }
  const limitBuyPrice = floorTwTick(close + 0.5 * atr);
  const suggestedShares = suggestShares(swingBudget, limitBuyPrice, stopPrice);

  // If HOLDING: compute dynamic stop relative to avgPrice
  let holdStop = stopPrice;
  let holdPnlPct = 0;
  if (item.mode === "HOLDING" && item.avgPrice > 0) {
    holdPnlPct = close / item.avgPrice - 1;
    const baseRisk = Math.max(item.avgPrice * 0.04, 2 * atr);
    if (close - item.avgPrice >= baseRisk) {
      holdStop = Math.max(holdStop, floorTwTick(item.avgPrice * 1.01));
    }
    if (holdPnlPct > 0.3) {
      holdStop = Math.max(holdStop, floorTwTick(Math.max(ma5, close * 0.93)));
    }
  }

  const trendPass = close > ma20 && ma20 > ma60 && ma20 > ma20Prev;
  const liqPass = avgTurn20 >= 50_000_000;
  const chipPass = chipBuyDays5 >= 3 && chipRatio5 >= 0.015;
  const revPass = revenueYoY !== null && revenueYoY >= 0.15;

  const checks = [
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
      detail: `近5日買超 ${chipBuyDays5} 天，佔量 ${(chipRatio5 * 100).toFixed(1)}%`,
    },
    {
      label: "單月營收 YoY",
      pass: revPass,
      detail:
        revenueYoY !== null
          ? `${(revenueYoY * 100).toFixed(1)}% (門檻 >=15%)`
          : "查無近期營收",
    },
  ];

  // Baseline deterministic quant diagnosis
  let verdictBadge = "🟡 觀望等待";
  let verdictTone: StockDiagnosisReport["verdictTone"] = "warn";
  let summary = "";
  let actionPlan = "";

  if (isDisposition) {
    verdictBadge = "🔴 處置股強制避開";
    verdictTone = "sell";
    summary = "目前處於證交所處置分盤交易期間，流動性受限且波動風險極高。";
    actionPlan =
      item.mode === "HOLDING"
        ? "禁止加碼，嚴守停損線，若跌破支撐建議優先減碼退場。"
        : "系統硬性規則強制剔除（REJECT），絕對不新建倉。";
  } else if (item.mode === "HOLDING" && item.avgPrice > 0) {
    if (close <= holdStop || close < ma20 * 0.985) {
      verdictBadge = "🔴 破線建議停損/出場";
      verdictTone = "sell";
      summary = `目前收盤 ${close.toFixed(2)} 已跌破月線或動態防守價 ${holdStop.toFixed(2)}（帳面 ${(holdPnlPct * 100).toFixed(1)}%）。`;
      actionPlan = `建議嚴守紀律於反彈或次日開盤執行停損/停利出場，收回資金保護本金。`;
    } else if (holdPnlPct >= 0.08 && holdPnlPct <= 0.3 && close < ma10) {
      verdictBadge = "🟡 跌破10MA建議減碼一半";
      verdictTone = "warn";
      summary = `帳面獲利 ${(holdPnlPct * 100).toFixed(1)}% 但短線跌破 10MA (${ma10.toFixed(2)})。`;
      actionPlan = `建議先減碼賣出一半（約 ${Math.floor(item.shares / 2)} 股）鎖住獲利，剩餘部位防守線設 ${holdStop.toFixed(2)} 元。`;
    } else {
      verdictBadge = "🟢 趨勢正常續抱";
      verdictTone = "hold";
      summary = `股價守穩月線支撐之上（帳面 ${(holdPnlPct * 100).toFixed(1)}%），法人近5日買超 ${chipBuyDays5} 天。`;
      actionPlan = `建議續抱，並將移動停損/保本線設定於 ${holdStop.toFixed(2)} 元（只升不降）。`;
    }
  } else {
    if (trendPass && chipPass && liqPass) {
      verdictBadge = "🟢 趨勢籌碼俱佳（可掛單）";
      verdictTone = "buy";
      summary = `均線呈多頭排列（收盤 > 20MA > 60MA），且外資投信近5日買超 ${chipBuyDays5} 天（佔量 ${(chipRatio5 * 100).toFixed(1)}%）。`;
      actionPlan = `若大盤允許進場，建議盤中零股限價 <= ${limitBuyPrice.toFixed(2)} 元買進 ${suggestedShares} 股（不追高），成交後停損設 ${stopPrice.toFixed(2)} 元。`;
    } else if (close > ma60 && close >= ma20 * 0.98) {
      verdictBadge = "🟡 多頭整理（等轉強/拉回）";
      verdictTone = "warn";
      summary = `長線仍在季線之上，但短線籌碼或營收尚未全面共振。`;
      actionPlan = `暫不追價，可觀察拉回 20MA（約 ${ma20.toFixed(2)} 元）止跌且法人轉買時再行布局。`;
    } else {
      verdictBadge = "🔴 趨勢偏弱不建議買進";
      verdictTone = "sell";
      summary = `股價位於月線/季線下方或均線下彎，買盤動能不足，容易陷入盤跌耗損。`;
      actionPlan = `建議空手觀望，等待重新站穩 20MA (${ma20.toFixed(2)} 元) 且放量轉強再評估。`;
    }
  }

  let aiSource = "量化引擎即時診斷";

  // Optional Gemini 3.8 Flash qualitative enhancement if user pasted key on iPhone
  if (geminiApiKey && geminiApiKey.trim() && !isDisposition) {
    try {
      const rolePrompt =
        item.mode === "HOLDING"
          ? `使用者目前持有此股 ${item.shares} 股，買進均價 ${item.avgPrice} 元（帳面 ${(holdPnlPct * 100).toFixed(1)}%），動態防守價 ${holdStop} 元。請評估該續抱、減碼還是出場。`
          : `使用者尚未持有，正在觀察是否買進。系統算出的不追高限價上限為 ${limitBuyPrice} 元、初始停損 ${stopPrice} 元、建議 ${suggestedShares} 股。請評估現在是否適合進場。`;

      const prompt = `你是專業台股波段風控顧問，請針對 ${code} ${stockName} (${industry}) 給出精準繁體中文診斷：
- 最新收盤：${close}｜10MA：${ma10.toFixed(2)}｜20MA：${ma20.toFixed(2)}｜60MA：${ma60.toFixed(2)}｜ATR14：${atr.toFixed(2)}
- 近20日報酬：${(ret20 * 100).toFixed(1)}%｜當日量比：${volRatio5.toFixed(2)}x
- 外資+投信近5日買超天數：${chipBuyDays5}/5 天（累計佔量 ${(chipRatio5 * 100).toFixed(2)}%）
- 最新已公布單月營收 YoY：${revenueYoY !== null ? (revenueYoY * 100).toFixed(1) + "%" : "未知"}
- 情境：${rolePrompt}

請只回傳 JSON 格式：{"badge":"簡短結論(如🟢 續抱上移停損 / 🟢 可限價布局 / 🟡 等拉回月線 / 🔴 破線建議停損)","tone":"buy或hold或warn或sell","summary":"60字內技術與籌碼風險綜合分析","action_plan":"60字內具體操作價位與紀律建議"}`;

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
    verdictBadge,
    verdictTone,
    aiSource,
    summary,
    actionPlan,
    checks,
    bars: bars.slice(-60),
  };
}
