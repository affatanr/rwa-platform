"use client";
import { useEffect, useRef } from "react";
import {
  createChart,
  LineSeries,
  ColorType,
  type UTCTimestamp,
  type LineData,
  type ISeriesApi,
} from "lightweight-charts";
import { useLocal } from "./state";
import { money, pct } from "@/lib/money";
import type { Point } from "@/lib/model";
export function Chart({
  points,
  spread = false,
  one = false,
  sync,
  unit,
}: {
  points: Point[];
  spread?: boolean;
  one?: boolean;
  sync?: string;
  unit?: string;
}) {
  const ref = useRef<HTMLDivElement>(null),
    tooltip = useRef<HTMLOutputElement>(null);
  const [theme] = useLocal("theme", "light");
  useEffect(() => {
    if (!ref.current || !points.length) return;
    const dark = theme === "dark",
      chart = createChart(ref.current, {
        autoSize: true,
        layout: {
          background: {
            type: ColorType.Solid,
            color: dark ? "#171c25" : "#ffffff",
          },
          textColor: dark ? "#a5b3c7" : "#586779",
        },
        grid: {
          vertLines: { visible: false },
          horzLines: { color: dark ? "#2b3441" : "#edf0f3" },
        },
        timeScale: { timeVisible: true, secondsVisible: false },
        handleScroll: false,
        handleScale: false,
      });
    const values = new Map(points.map((p) => [Math.floor(p.time / 1000), p]));
    let anchor: ISeriesApi<"Line"> | undefined;
    function add(key: "low" | "high" | "spread", color: string, title: string) {
      // Separate series keep an absent interval visibly empty, even between two valid prices.
      let segment: LineData<UTCTimestamp>[] = [];
      const finish = () => {
        if (!segment.length) return;
        const line = chart.addSeries(LineSeries, {
          color,
          lineWidth: 2,
          title,
          pointMarkersVisible: segment.length < 3,
          lastValueVisible: false,
          priceLineVisible: false,
        });
        line.setData(segment);
        anchor ??= line;
        segment = [];
      };
      for (const [time, point] of values) {
        const value = point[key];
        if (value === null) {
          finish();
          continue;
        }
        segment.push({ time: time as UTCTimestamp, value });
      }
      finish();
    }
    if (spread) add("spread", "#168553", "Spread %");
    else {
      add("low", "#e96612", one ? "Aggregate" : "First leg");
      if (!one) add("high", "#6366f1", "Second leg");
    }
    const event = "rwabit-crosshair-" + sync;
    function show(time: number) {
      const p = values.get(time);
      if (tooltip.current)
        tooltip.current.textContent = p
          ? new Date(time * 1000).toISOString().slice(11, 16) +
            " UTC · " +
            (spread
              ? pct(p.spread)
              : unit
                ? [p.low, p.high]
                    .map((v) =>
                      v === null
                        ? "—"
                        : v.toLocaleString("en-US", {
                            maximumSignificantDigits: 7,
                          }) +
                          " " +
                          unit,
                    )
                    .join(" / ")
                : money(p.low) + (one ? "" : " / " + money(p.high)))
          : "";
    }
    function follow(e: Event) {
      const time = (e as CustomEvent<number>).detail;
      show(time);
      const p = values.get(time);
      const value = spread ? p?.spread : p?.low;
      if (anchor && value != null)
        chart.setCrosshairPosition(value, time as UTCTimestamp, anchor);
      else chart.clearCrosshairPosition();
    }
    chart.subscribeCrosshairMove((e) => {
      if (!e.sourceEvent) return;
      const time = Number(e.time);
      show(time);
      if (sync) window.dispatchEvent(new CustomEvent(event, { detail: time }));
    });
    if (sync) window.addEventListener(event, follow);
    chart.timeScale().fitContent();
    return () => {
      if (sync) window.removeEventListener(event, follow);
      chart.remove();
    };
  }, [points, spread, one, theme, sync, unit]);
  return (
    <div>
      <div
        className="chart"
        ref={ref}
        role="img"
        aria-label={
          spread ? "Observed spread history" : "Observed price history"
        }
      />
      <output ref={tooltip} className="chartTip" />
    </div>
  );
}
