import { useEffect, useRef, useState } from "react";
import { ColorType, createChart, LineStyle, UTCTimestamp } from "lightweight-charts";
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

export function KLineChart({
  bars,
  intradayBars,
  defaultView = "daily",
  stopPrice,
  entryPrice,
  targetPrice,
  height = 230,
}: Props) {
  const hasIntra = Boolean(intradayBars && intradayBars.length > 0);
  const [view, setView] = useState<"daily" | "intraday">(
    defaultView === "intraday" && hasIntra ? "intraday" : "daily"
  );
  const [showPriceLines, setShowPriceLines] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (defaultView === "intraday" && hasIntra) {
      setView("intraday");
    } else if (view === "intraday" && !hasIntra) {
      setView("daily");
    }
  }, [hasIntra, defaultView]);

  const isIntra = view === "intraday" && hasIntra;
  const latestDate = isIntra
    ? `${intradayBars![intradayBars!.length - 1].date} ${intradayBars![intradayBars!.length - 1].label}`
    : bars.length > 0
    ? bars[bars.length - 1].time
    : "";

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (!isIntra && bars.length === 0) return;
    if (isIntra && (!intradayBars || intradayBars.length === 0)) return;

    const chart = createChart(el, {
      width: el.clientWidth,
      height,
      localization: {
        locale: "zh-TW",
        dateFormat: "yyyy-MM-dd",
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
            const dt = new Date(time * 1000);
            const hh = String(dt.getUTCHours()).padStart(2, "0");
            const mm = String(dt.getUTCMinutes()).padStart(2, "0");
            return `${hh}:${mm}`;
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

    if (isIntra && intradayBars) {
      // Deduplicate and sort strictly ascending timestamps for lightweight-charts
      const seen = new Set<number>();
      const cleanIntra = [...intradayBars]
        .sort((a, b) => a.ts - b.ts)
        .filter((b) => {
          if (seen.has(b.ts)) return false;
          seen.add(b.ts);
          return true;
        });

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
          value: Math.max(0, b.volume || 0),
          color:
            b.close >= b.open
              ? "rgba(239, 68, 68, 0.52)"
              : "rgba(34, 197, 94, 0.52)",
        }))
      );

      const vwapSeries = chart.addLineSeries({
        color: "#f59e0b",
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      vwapSeries.setData(
        cleanIntra.map((b) => ({
          time: b.ts as UTCTimestamp,
          value: b.vwap,
        }))
      );

      const ma12Series = chart.addLineSeries({
        color: "#38bdf8",
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      ma12Series.setData(
        cleanIntra
          .filter((b) => b.ma12 !== null)
          .map((b) => ({
            time: b.ts as UTCTimestamp,
            value: b.ma12 as number,
          }))
      );
    } else {
      candleSeries.setData(
        bars.map((b) => ({
          time: b.time,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
        }))
      );

      volumeSeries.setData(
        bars.map((b) => ({
          time: b.time,
          value: Math.max(0, b.volume || 0),
          color:
            b.close >= b.open
              ? "rgba(239, 68, 68, 0.52)"
              : "rgba(34, 197, 94, 0.52)",
        }))
      );

      const ma20Series = chart.addLineSeries({
        color: "#f59e0b",
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      ma20Series.setData(
        bars
          .filter((b) => b.ma20 !== null)
          .map((b) => ({ time: b.time, value: b.ma20 as number }))
      );

      const ma60Series = chart.addLineSeries({
        color: "#38bdf8",
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      ma60Series.setData(
        bars
          .filter((b) => b.ma60 !== null)
          .map((b) => ({ time: b.time, value: b.ma60 as number }))
      );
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

    const onResize = () => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      chart.remove();
    };
  }, [bars, intradayBars, isIntra, stopPrice, entryPrice, targetPrice, height, showPriceLines]);

  const hasAnyPriceLine = Boolean(
    (entryPrice && entryPrice > 0) ||
      (stopPrice && stopPrice > 0) ||
      (targetPrice && targetPrice > 0)
  );

  return (
    <div className="rounded-xl border border-slate-800 bg-[#0b1120] p-2">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 px-1">
        <div className="flex items-center gap-2">
          {hasIntra && (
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
      <div ref={containerRef} className="w-full" />
    </div>
  );
}
