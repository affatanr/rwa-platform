"use client";
import { useEffect, useRef } from "react";
import {
  createChart,
  LineSeries,
  ColorType,
  type UTCTimestamp,
  type LineData,
  type WhitespaceData,
  type LogicalRange,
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
  labels,
}: {
  points: Point[];
  spread?: boolean;
  one?: boolean;
  sync?: string;
  unit?: string;
  labels?: [string, string];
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
        handleScroll: {
          mouseWheel: false,
          pressedMouseMove: true,
          horzTouchDrag: true,
          vertTouchDrag: false,
        },
        handleScale: {
          axisPressedMouseMove: false,
          mouseWheel: true,
          pinch: true,
        },
      });
    const values = new Map(points.map((p) => [Math.floor(p.time / 1000), p]));
    let anchor: ISeriesApi<"Line"> | undefined;
    function add(key: "low" | "high" | "spread", color: string, title: string) {
      const line = chart.addSeries(LineSeries, {
        color,
        lineWidth: 2,
        lastValueVisible: false,
        priceLineVisible: false,
        crosshairMarkerVisible: true,
        title,
      });
      const data: (LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>)[] =
        [];
      let previous: LineData<UTCTimestamp> | undefined;
      for (const [stamp, point] of values) {
        const time = stamp as UTCTimestamp,
          value = point[key];
        if (value === null) {
          data.push({ time });
          if (previous) previous.color = "transparent";
          continue;
        }
        previous = { time, value };
        data.push(previous);
      }
      line.setData(data);
      anchor ??= line;
    }
    if (spread) add("spread", "#168553", "");
    else {
      add("low", "#e96612", "");
      if (!one) add("high", "#6366f1", "");
    }
    const event = "rwabit-crosshair-" + sync;
    function show(time: number) {
      const p = values.get(time);
      if (tooltip.current)
        tooltip.current.textContent = p
          ? new Date(time * 1000).toISOString().slice(5, 19).replace("T", " ") +
            " UTC · " +
            (spread
              ? pct(p.spread)
              : unit
                ? (one ? [p.low] : [p.low, p.high])
                    .map((v, i) =>
                      v === null
                        ? "—"
                        : v.toLocaleString("en-US", {
                            maximumSignificantDigits: 7,
                          }) +
                          " " +
                          unit +
                          ((i ? p.highTime : p.lowTime)
                            ? " @ " +
                              new Date((i ? p.highTime : p.lowTime)!)
                                .toISOString()
                                .slice(11, 19) +
                              " UTC"
                            : ""),
                    )
                    .join(" / ")
                : money(p.low) + (one ? "" : " / " + money(p.high)))
          : "";
    }
    function follow(e: Event) {
      const time = (e as CustomEvent<number>).detail;
      show(time);
      const p = values.get(time);
      const value = spread ? p?.spread : (p?.low ?? p?.high);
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
    const scale = chart.timeScale(),
      rangeEvent = event + "-range";
    function followRange(e: Event) {
      const { source, range } = (
        e as CustomEvent<{ source: object; range: LogicalRange }>
      ).detail;
      if (source === chart) return;
      const current = scale.getVisibleLogicalRange();
      if (
        !current ||
        Math.abs(current.from - range.from) > 0.001 ||
        Math.abs(current.to - range.to) > 0.001
      )
        scale.setVisibleLogicalRange(range);
    }
    scale.fitContent();
    if (sync) {
      window.addEventListener(rangeEvent, followRange);
      scale.subscribeVisibleLogicalRangeChange((range) => {
        if (range)
          window.dispatchEvent(
            new CustomEvent(rangeEvent, { detail: { source: chart, range } }),
          );
      });
    }
    return () => {
      if (sync) window.removeEventListener(event, follow);
      window.removeEventListener(rangeEvent, followRange);
      chart.remove();
    };
  }, [points, spread, one, theme, sync, unit]);
  return (
    <div>
      {labels && (
        <div className="chartLegend">
          {labels.map((label, i) => (
            <span key={i} style={{ borderColor: i ? "#6366f1" : "#e96612" }}>
              {label}
            </span>
          ))}
        </div>
      )}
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
