import type { ApexOptions } from "apexcharts";

// Adapted from daisyUI Charts 2.0.0 Line One, Area One and Area Three.
export function historyOptions(
  id: string,
  metric: "cpu" | "memory" | "network",
  labels: readonly string[],
  format: (value: number) => string,
  foreground: string,
  range: number,
): ApexOptions {
  const color = foreground;
  const cpu = metric === "cpu";
  const network = metric === "network";
  const colors = network ? [color, `color-mix(in srgb, ${color}, transparent 50%)`] : [color];
  const labelStyle = { colors: Array<string>(12).fill(color), fontSize: "11px", fontWeight: 400 };
  return {
    chart: {
      id,
      height: "100%",
      type: cpu ? "line" : "area",
      dropShadow: { enabled: false },
      toolbar: { show: false },
      zoom: { enabled: false },
      animations: { enabled: false },
      fontFamily: "ui-monospace, monospace",
      redrawOnParentResize: true,
      parentHeightOffset: 0,
    },
    tooltip: { enabled: false },
    fill: {
      type: "gradient",
      gradient: cpu ? {
        type: "horizontal",
        colorStops: [0, 10, 90, 100].map((offset) => ({ offset, color, opacity: offset === 0 || offset === 100 ? 0 : 1 })),
      } : { opacityFrom: network ? 0.45 : 0.55, opacityTo: 0, gradientToColors: colors },
    },
    dataLabels: { enabled: false },
    stroke: { width: cpu ? 4 : 2, curve: "smooth" },
    grid: { show: true, borderColor: `color-mix(in srgb, ${color}, transparent 90%)`, padding: { top: 0, right: 14, bottom: 0, left: 4 } },
    colors,
    legend: { show: false },
    series: labels.map((name) => ({ name, data: [] })),
    xaxis: {
      type: "datetime",
      range: range * 60_000,
      axisBorder: { show: false },
      axisTicks: { show: false },
      labels: { style: labelStyle, datetimeUTC: false },
      tooltip: { enabled: false },
    },
    yaxis: {
      min: 0,
      max: network ? undefined : 100,
      tickAmount: 4,
      labels: { formatter: format, minWidth: 59, style: labelStyle },
    },
    noData: { text: "暂无数据", style: { color } },
  };
}

// Adapted from daisyUI Charts 2.0.0 Radial Four and Radial Five.
export function radialOptions(id: string, dashed: boolean, color: string): ApexOptions {
  return {
    chart: { id, type: "radialBar", width: 88, height: 88, sparkline: { enabled: true },
      toolbar: { show: false }, animations: { enabled: false }, parentHeightOffset: 0 },
    series: [0],
    states: { hover: { filter: { type: "none" } } },
    stroke: dashed ? { dashArray: 4 } : { lineCap: "round" },
    colors: [color],
    fill: dashed ? { type: "solid" } : {
      type: "gradient", gradient: { opacityFrom: 1, opacityTo: 0, gradientToColors: [color] },
    },
    plotOptions: { radialBar: {
      startAngle: -90, endAngle: 90,
      hollow: { size: "56%" },
      track: { background: `color-mix(in oklab, ${color}, transparent 80%)`, margin: 0 },
      dataLabels: { show: false },
    } },
  };
}
