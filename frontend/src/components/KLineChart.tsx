import { useEffect, useRef } from "react";
import { ColorType, createChart, LineStyle } from "lightweight-charts";
import { ChartBar } from "../types";

interface Props {
  bars: ChartBar[];
  stopPrice?: number;
  height?: number;
}

export function KLineChart({ bars, stopPrice, height = 230 }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const latestDate = bars.length > 0 ? bars[bars.length - 1].time : "";

  useEffect(() => {
    const el = containerRef.current;
    if (!el || bars.length === 0) return;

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
        tickMarkFormatter: (time: unknown) => {
          if (typeof time === "string") {
            // "YYYY-MM-DD" -> always show Taiwan unambiguous "MM/DD" (e.g. "12/03", never "12/26" month/year)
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

    candleSeries.setData(
      bars.map((b) => ({
        time: b.time,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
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

    if (stopPrice && stopPrice > 0) {
      candleSeries.createPriceLine({
        price: stopPrice,
        color: "#22c55e",
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: "停損",
      });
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
  }, [bars, stopPrice, height]);

  return (
    <div className="rounded-xl border border-slate-800 bg-[#0b1120] p-2">
      <div className="mb-1.5 flex items-center justify-between text-[11px] text-slate-400 px-1">
        <span>還原日 K（紅漲綠跌{latestDate ? ` · 最新 ${latestDate}` : ""}）</span>
        <span className="flex items-center gap-3">
          <span className="text-amber-400">━ 20MA</span>
          <span className="text-sky-400">━ 60MA</span>
          {stopPrice ? <span className="text-emerald-400">┄ 停損線</span> : null}
        </span>
      </div>
      <div ref={containerRef} className="w-full" />
    </div>
  );
}
