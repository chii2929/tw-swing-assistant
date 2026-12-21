import { useEffect, useMemo, useRef, useState } from "react";
import { ColorType, createChart, LineStyle, UTCTimestamp } from "lightweight-charts";
import { formatShiftedTwTimestamp } from "../timeUtils";
import { ChartBar, IntradayBar } from "../types";

interface Props {
  bars: ChartBar[];
  intradayBars?: IntradayBar[];
  defaultView?: "daily" | "intraday";
  stopPrice?: number;
  entryPrice?: number;
  targetPrice?: number;
  height?: number;
}

function isValidNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

export function KLineChart({
  bars,
  intradayBars,
  defaultView = "daily",
  stopPrice,
  entryPrice,
  targetPrice,
  height = 230,
}: Props) {
  // Sanitize, deduplicate & sort ascending so lightweight-charts NEVER throws on duplicate/NaN/unsorted bars
  const cleanDaily = useMemo(() => {
    const map = new Map<string, ChartBar>();
    for (const b of bars ?? []) {
      if (!b || !b.time) continue;
      if (!isValidNum(b.open) || !isValidNum(b.high) || !isValidNum(b.low) || !isValidNum(b.close)) {
        continue;
      }
      const key = String(b.time).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
      map.set(key, {
        ...b,
        time: key,
        high: Math.max(b.open, b.high, b.low, b.close),
        low: Math.min(b.open, b.high, b.low, b.close),
      });
    }
    return Array.from(map.values()).sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  }, [bars]);

  const cleanIntra = useMemo(() => {
    const map = new Map<number, IntradayBar>();
    for (const b of intradayBars ?? []) {
      if (!b || !Number.isFinite(b.ts) || b.ts <= 0) continue;
      if (!isValidNum(b.open) || !isValidNum(b.high) || !isValidNum(b.low) || !isValidNum(b.close)) {
        continue;
      }
      const tsKey = Math.floor(b.ts);
      map.set(tsKey, {
        ...b,
        ts: tsKey,
        high: Math.max(b.open, b.high, b.low, b.close),
        low: Math.min(b.open, b.high, b.low, b.close),
      });
    }
    return Array.from(map.values()).sort((a, b) => a.ts - b.ts);
  }, [intradayBars]);

  const hasDaily = cleanDaily.length > 0;
  const hasIntra = cleanIntra.length > 0;
  const [view, setView] = useState<"daily" | "intraday">(
    defaultView === "intraday" && hasIntra
      ? "intraday"
      : hasDaily
      ? "daily"
      : hasIntra
      ? "intraday"
      : "daily"
  );
  const [showPriceLines, setShowPriceLines] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (view === "intraday" && !hasIntra && hasDaily) {
      setView("daily");
    } else if (view === "daily" && !hasDaily && hasIntra) {
      setView("intraday");
    } else if (defaultView === "intraday" && hasIntra && !hasDaily) {
      setView("intraday");
    }
  }, [hasIntra, hasDaily, defaultView, view]);

  const isIntra = (view === "intraday" && hasIntra) || (!hasDaily && hasIntra);
  const latestDate = isIntra
    ? `${cleanIntra[cleanIntra.length - 1].date} ${cleanIntra[cleanIntra.length - 1].label}`
    : hasDaily
    ? cleanDaily[cleanDaily.length - 1].time
    : "";

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (!isIntra && !hasDaily) return;
    if (isIntra && !hasIntra) return;

    const initWidth = Math.max(240, el.clientWidth || el.parentElement?.clientWidth || 320);
    const chart = createChart(el, {
      width: initWidth,
      height,
      localization: {
        locale: "zh-TW",
        dateFormat: "yyyy-MM-dd",
        timeFormatter: (time: unknown) => {
          if (typeof time === "number") {
            return formatShiftedTwTimestamp(time).full;
          }
          if (typeof time === "string") {
            return time;
          }
          if (time && typeof time === "object" && "year" in time && "month" in time && "day" in time) {
            const t = time as { year: number; month: number; day: number };
            return `${t.year}-${String(t.month).padStart(2, "0")}-${String(t.day).padStart(2, "0")}`;
          }
          return "";
        },
      },
      layout: {
        background: { type: ColorType.Solid, color: "#0b1120" },
        textColor: "#94a3b8",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: "#1e293b" },
        horzLines: { color: "#1e293b" },
      },
      rightPriceScale: {
        borderColor: "#1e293b",
      },
      timeScale: {
        borderColor: "#1e293b",
        timeVisible: isIntra,
        secondsVisible: false,
        tickMarkFormatter: (time: unknown) => {
          if (isIntra && typeof time === "number") {
            return formatShiftedTwTimestamp(time).time;
          }
          if (typeof time === "string") {
            const parts = time.split("-");
            if (parts.length === 3) return `${parts[1]}/${parts[2]}`;
            return time;
          }
          if (time && typeof time === "object" && "month" in time && "day" in time) {
            const t = time as { month: number; day: number };
            return `${String(t.month).padStart(2, "0")}/${String(t.day).padStart(2, "0")}`;
          }
          return "";
        },
      },
    });

    // Taiwan Market Convention: Red = Up (#ef4444), Green = Down (#22c55e)
    const candleSeries = chart.addCandlestickSeries({
      upColor: "#ef4444",
      downColor: "#22c55e",
      borderUpColor: "#ef4444",
      borderDownColor: "#22c55e",
      wickUpColor: "#ef4444",
      wickDownColor: "#22c55e",
    });

    // Reserve top 72% for candlesticks & bottom 24% for volume histogram bars
    candleSeries.priceScale().applyOptions({
      scaleMargins: {
        top: 0.08,
        bottom: 0.28,
      },
    });

    const volumeSeries = chart.addHistogramSeries({
      priceFormat: {
        type: "volume",
      },
      priceScaleId: "vol",
    });
    chart.priceScale("vol").applyOptions({
      scaleMargins: {
        top: 0.76,
        bottom: 0,
      },
    });

    try {
      if (isIntra && hasIntra) {
        candleSeries.setData(
          cleanIntra.map((b) => ({
            time: b.ts as UTCTimestamp,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
          }))
        );

        volumeSeries.setData(
          cleanIntra.map((b) => ({
            time: b.ts as UTCTimestamp,
            value: Number.isFinite(b.volume) ? Math.max(0, b.volume) : 0,
            color:
              b.close >= b.open
                ? "rgba(239, 68, 68, 0.52)"
                : "rgba(34, 197, 94, 0.52)",
          }))
        );

        const vwapPoints = cleanIntra
          .filter((b) => isValidNum(b.vwap))
          .map((b) => ({
            time: b.ts as UTCTimestamp,
            value: b.vwap,
          }));
        if (vwapPoints.length > 0) {
          const vwapSeries = chart.addLineSeries({
            color: "#f59e0b",
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: false,
          });
          vwapSeries.setData(vwapPoints);
        }

        const ma12Points = cleanIntra
          .filter((b) => isValidNum(b.ma12))
          .map((b) => ({
            time: b.ts as UTCTimestamp,
            value: b.ma12 as number,
          }));
        if (ma12Points.length > 0) {
          const ma12Series = chart.addLineSeries({
            color: "#38bdf8",
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: false,
          });
          ma12Series.setData(ma12Points);
        }
      } else if (hasDaily) {
        candleSeries.setData(
          cleanDaily.map((b) => ({
            time: b.time,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
          }))
        );

        volumeSeries.setData(
          cleanDaily.map((b) => ({
            time: b.time,
            value: Number.isFinite(b.volume) ? Math.max(0, b.volume) : 0,
            color:
              b.close >= b.open
                ? "rgba(239, 68, 68, 0.52)"
                : "rgba(34, 197, 94, 0.52)",
          }))
        );

        const ma20Points = cleanDaily
          .filter((b) => isValidNum(b.ma20))
          .map((b) => ({ time: b.time, value: b.ma20 as number }));
        if (ma20Points.length > 0) {
          const ma20Series = chart.addLineSeries({
            color: "#f59e0b",
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: false,
          });
          ma20Series.setData(ma20Points);
        }

        const ma60Points = cleanDaily
          .filter((b) => isValidNum(b.ma60))
          .map((b) => ({ time: b.time, value: b.ma60 as number }));
        if (ma60Points.length > 0) {
          const ma60Series = chart.addLineSeries({
            color: "#38bdf8",
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: false,
          });
          ma60Series.setData(ma60Points);
        }
      }
    } catch {
      // Prevent lightweight-charts assertion errors from blanking the UI
    }

    if (showPriceLines) {
      if (entryPrice && entryPrice > 0) {
        candleSeries.createPriceLine({
          price: entryPrice,
          color: "rgba(245, 158, 11, 0.75)",
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: "買價",
        });
      }

      if (targetPrice && targetPrice > 0) {
        candleSeries.createPriceLine({
          price: targetPrice,
          color: "rgba(239, 68, 68, 0.7)",
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: "目標",
        });
      }

      if (stopPrice && stopPrice > 0) {
        candleSeries.createPriceLine({
          price: stopPrice,
          color: "rgba(34, 197, 94, 0.8)",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: "停損",
        });
      }
    }

    chart.timeScale().fitContent();

    const applyWidth = () => {
      if (containerRef.current && containerRef.current.clientWidth > 0) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    };
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && containerRef.current) {
      ro = new ResizeObserver(applyWidth);
      ro.observe(containerRef.current);
    }
    window.addEventListener("resize", applyWidth);
    const rafId = window.requestAnimationFrame(applyWidth);
    return () => {
      window.cancelAnimationFrame(rafId);
      if (ro) ro.disconnect();
      window.removeEventListener("resize", applyWidth);
      chart.remove();
    };
  }, [cleanDaily, cleanIntra, hasDaily, hasIntra, isIntra, stopPrice, entryPrice, targetPrice, height, showPriceLines]);

  const hasAnyPriceLine = Boolean(
    (entryPrice && entryPrice > 0) ||
      (stopPrice && stopPrice > 0) ||
      (targetPrice && targetPrice > 0)
  );

  return (
    <div className="rounded-xl border border-slate-800 bg-[#0b1120] p-2">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 px-1">
        <div className="flex items-center gap-2">
          {hasIntra && hasDaily && (
            <div className="inline-flex rounded-lg border border-slate-700 bg-slate-900 p-0.5 text-[10.5px]">
              <button
                type="button"
                onClick={() => setView("intraday")}
                className={`rounded-md px-2 py-0.5 font-semibold transition ${
                  isIntra
                    ? "bg-amber-500 text-slate-950"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                ⚡ 盤中 5分K
              </button>
              <button
                type="button"
                onClick={() => setView("daily")}
                className={`rounded-md px-2 py-0.5 font-semibold transition ${
                  !isIntra
                    ? "bg-red-500 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                📅 還原日K
              </button>
            </div>
          )}
          <span>
            {isIntra ? "盤中 5 分鐘 K 棒" : "還原日 K"}
            {latestDate ? ` · 最新 ${latestDate}` : ""}
          </span>
        </div>
        <span className="flex flex-wrap items-center gap-2">
          {isIntra ? (
            <>
              <span className="text-amber-400">━ 均價線</span>
              <span className="text-sky-400">━ 60分MA</span>
            </>
          ) : (
            <>
              <span className="text-amber-400">━ 20MA</span>
              <span className="text-sky-400">━ 60MA</span>
            </>
          )}
          <span className="text-slate-400">▊ 成交量</span>
          {hasAnyPriceLine && (
            <button
              type="button"
              onClick={() => setShowPriceLines((v) => !v)}
              className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold transition ${
                showPriceLines
                  ? "border-amber-500/50 bg-amber-500/20 text-amber-200"
                  : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500"
              }`}
            >
              {showPriceLines ? "📏 隱藏價位線" : "📏 顯示價位線"}
            </button>
          )}
        </span>
      </div>
      {hasAnyPriceLine && (
        <div className="mb-1.5 flex flex-wrap items-center gap-2 px-1 text-[10.5px]">
          {entryPrice && entryPrice > 0 ? (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300">
              參考買價 {entryPrice.toFixed(2)}
            </span>
          ) : null}
          {stopPrice && stopPrice > 0 ? (
            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
              停損 {stopPrice.toFixed(2)}
            </span>
          ) : null}
          {targetPrice && targetPrice > 0 ? (
            <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-red-300">
              目標停利 {targetPrice.toFixed(2)}
            </span>
          ) : null}
        </div>
      )}
      {hasDaily || hasIntra ? (
        <div ref={containerRef} className="w-full" />
      ) : (
        <div className="flex h-36 items-center justify-center text-xs text-slate-500">
          暫無 K 線資料，請點擊上方「刷新即時報價」載入最新走勢
        </div>
      )}
    </div>
  );
}
