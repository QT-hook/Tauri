import ApexCharts from "apexcharts/core";
import "apexcharts/area";
import "apexcharts/line";
import "apexcharts/radialBar";
import type { ApexOptions } from "apexcharts";
import { useCallback, useEffect, useId, useRef, useState, type PointerEvent, type RefObject } from "react";
import { bytes, percent } from "../../format";
import { CHART_REFRESH_MS, plotPoints, type HistoryRange, type TelemetrySample } from "../../telemetry";
import { historyOptions, radialOptions } from "./chartOptions";

export const historyTabs = { cpu: "CPU", memory: "内存", network: "网络" } as const;
export type HistoryMetric = keyof typeof historyTabs;
const networkLabels = ["下行 RX", "上行 TX"] as const;
const metrics = {
  cpu: [(point: TelemetrySample) => point.cpuTotalPct],
  memory: [(point: TelemetrySample) => percent(point.memUsedBytes, point.memTotalBytes)],
  network: [(point: TelemetrySample) => point.netRxBytesPerSec, (point: TelemetrySample) => point.netTxBytesPerSec],
};
let generation = 0;

function themeColor() {
  return getComputedStyle(document.documentElement).getPropertyValue("--color-base-content").trim();
}

function useChart(options: (id: string, color: string) => ApexOptions, theme: string) {
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<{ id: string; ready: Promise<unknown> } | null>(null);
  const prefix = useId();
  const initialColor = useRef("");
  useEffect(() => {
    const node = document.createElement("div");
    node.className = "chart-mount";
    container.current?.append(node);
    const id = `${prefix}-${++generation}`;
    initialColor.current = themeColor();
    const instance = new ApexCharts(node, options(id, initialColor.current));
    const ready = instance.render();
    void ready.catch(console.error);
    chart.current = { id, ready };
    return () => {
      chart.current = null;
      node.remove();
      void ready.catch(() => undefined).then(() => instance.destroy());
    };
  }, [options, prefix]);
  useEffect(() => {
    const current = chart.current;
    const color = themeColor();
    if (!current || color === initialColor.current) return;
    initialColor.current = color;
    const { series: _series, ...configuration } = options(current.id, color);
    void current.ready.then(() => {
      if (chart.current === current) return ApexCharts.exec(current.id, "updateOptions", configuration, false, false);
    }).catch(console.error);
  }, [options, theme]);
  return { container, chart };
}

function updateSeries(chart: RefObject<{ id: string; ready: Promise<unknown> } | null>, active: RefObject<boolean>, series: NonNullable<ApexOptions["series"]>) {
  const current = chart.current;
  if (!current || !active.current) return;
  return current.ready.then(() => {
    if (active.current && chart.current === current) return ApexCharts.exec(current.id, "updateSeries", series, false);
  }).catch(console.error);
}

const gaugeOptions = {
  cpu: (id: string, color: string) => radialOptions(id, true, color),
  memory: (id: string, color: string) => radialOptions(id, false, color),
};

export function TelemetryGauge({ kind, value, label, active, visible, theme }: {
  kind: keyof typeof gaugeOptions; value?: number; label: string; theme: string; active: RefObject<boolean>; visible: boolean;
}) {
  const { container, chart } = useChart(gaugeOptions[kind], theme);
  const rounded = value === undefined ? undefined : Math.round(Math.max(0, Math.min(100, value)));
  useEffect(() => {
    if (visible) void updateSeries(chart, active, [rounded ?? 0]);
  }, [active, chart, rounded, visible]);
  return <div className="telemetry-gauge numeric" role="meter" aria-label={label} aria-valuenow={rounded}>
    <div className="gauge-plot" ref={container} aria-hidden="true" />
    <strong aria-hidden="true">{rounded === undefined ? "—" : `${rounded}%`}</strong>
  </div>;
}

function labelsFor(metric: HistoryMetric) {
  return metric === "network" ? networkLabels : [historyTabs[metric]];
}
const percentLabel = (value: number) => `${Math.round(value)}%`;
const rateLabel = (value: number) => `${bytes(value)}/s`;
export function HistoryPlot({ metric, active, history, range, visible, theme }: {
  metric: HistoryMetric; active: RefObject<boolean>; history: RefObject<TelemetrySample[]>;
  range: HistoryRange; visible: boolean; theme: string;
}) {
  const labels = labelsFor(metric);
  const format = metric === "network" ? rateLabel : percentLabel;
  const options = useCallback((id: string, color: string) => (
    historyOptions(id, metric, labelsFor(metric), metric === "network" ? rateLabel : percentLabel, color, range)
  ), [metric, range]);
  const { container, chart } = useChart(options, theme);
  const frame = useRef<HTMLDivElement>(null);
  const pointsShown = useRef<TelemetrySample[]>([]);
  const [hover, setHover] = useState<{ point: TelemetrySample; x: number; y: number }>();
  const hovering = useRef(false);

  function showTooltip(event: PointerEvent<HTMLDivElement>) {
    const grid = container.current?.querySelector(".apexcharts-grid")?.getBoundingClientRect();
    const bounds = event.currentTarget.getBoundingClientRect();
    const points = pointsShown.current;
    if (!grid || grid.width <= 0 || !points.length || event.clientX < grid.left || event.clientX > grid.right ||
      event.clientY < grid.top || event.clientY > grid.bottom) {
      hovering.current = false;
      setHover(undefined);
      return;
    }
    const end = points[points.length - 1].timestampSec;
    const time = end - (grid.right - event.clientX) / grid.width * range * 60;
    const point = points.reduce((nearest, candidate) => (
      Math.abs(candidate.timestampSec - time) < Math.abs(nearest.timestampSec - time) ? candidate : nearest
    ));
    hovering.current = true;
    setHover({ point, x: Math.max(4, Math.min(event.clientX - bounds.left + 12, bounds.width - 172)),
      y: Math.max(4, Math.min(event.clientY - bounds.top + 12, bounds.height - 88)) });
  }

  useEffect(() => {
    pointsShown.current = [];
    hovering.current = false;
    setHover(undefined);
    if (!visible) return;
    let pending = false;
    let disposed = false;
    const refresh = async () => {
      if (!active.current || pending || hovering.current) return;
      const points = plotPoints(history.current, range);
      const previous = pointsShown.current;
      if (points.length === previous.length && points.every((point, index) => point === previous[index])) return;
      pending = true;
      try {
        await updateSeries(chart, active, metrics[metric].map((read, index) => ({
          name: labelsFor(metric)[index],
          data: points.map((point) => [point.timestampSec * 1000, read(point)]),
        })));
        if (disposed) return;
        pointsShown.current = points;
        if (!previous.length && points.length && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
          frame.current?.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
        }
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), CHART_REFRESH_MS);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [active, chart, history, metric, range, visible]);
  return <div className="chart-frame history-frame" ref={frame} aria-label={`${historyTabs[metric]}历史图`}
    onPointerMove={showTooltip} onPointerLeave={() => { hovering.current = false; setHover(undefined); }}>
    <div className="chart-mount" ref={container} />
    {hover && <div className="history-tooltip history-tooltip-overlay" style={{ left: hover.x, top: hover.y }}>
      <time>{new Date(hover.point.timestampSec * 1000).toLocaleString("zh-CN", { hour12: false })}</time>
      {metrics[metric].map((read, index) => <div className="history-tooltip-row" key={labels[index]}>
        <span><i />{labels[index]}</span><strong>{format(read(hover.point))}</strong>
      </div>)}
    </div>}
  </div>;
}
