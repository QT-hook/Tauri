import { ArrowDown, ArrowUp, Clock3, Cpu, HardDrive, MemoryStick, Moon, Sun, Settings2, Thermometer } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { QTHook_Icon } from "./components/icons/QTHookIcon";
import { HistoryPlot, TelemetryGauge, historyTabs, type HistoryMetric } from "./components/charts/TelemetryCharts";
import AutostartSetting from "./components/layout/AutostartSetting";
import UpdateBanner from "./components/layout/UpdateBanner";
import { bytes, percent, uptime } from "./format";
import { CHART_REFRESH_MS, useTelemetry, type HistoryRange } from "./telemetry";
import "./App.css";

const ranges = [[5, "5m"], [60, "1h"], [1440, "24h"]] as const;
type Theme = "light" | "dark";
const themeStorageKey = "qt-hook-theme-override";
const tone = (value: number) => value >= 85 ? "error" : value >= 65 ? "warning" : "primary";

function Metric({ title, icon, detail, children }: { title: string; icon: ReactNode; detail?: ReactNode; children: ReactNode }) {
  return <section className="panel metric card">
    <header className="metric-heading"><span>{icon}{title}</span>{detail}</header>
    <div className="metric-body">{children}</div>
  </section>;
}

function SeriesLegend({ labels }: { labels: readonly [string, string] }) {
  return <div className="series-legend" aria-label="图例">
    <span><i />{labels[0]}</span><span><i />{labels[1]}</span>
  </div>;
}

export default function App() {
  const [range, setRange] = useState<HistoryRange>(5);
  const settings = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const menu = settings.current;
      if (menu?.open && !event.composedPath().includes(menu)) menu.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);
  const [theme, setTheme] = useState<Theme>(() => document.documentElement.dataset.theme === "light" ? "light" : "dark");
  useEffect(() => {
    const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
    const syncTheme = () => {
      let override: string | null = null;
      try { override = localStorage.getItem(themeStorageKey); } catch { /* Use the system preference. */ }
      if (override === "light" || override === "dark") return;
      const value = systemTheme.matches ? "dark" : "light";
      document.documentElement.dataset.theme = value;
      setTheme(value);
    };
    syncTheme();
    systemTheme.addEventListener("change", syncTheme);
    return () => systemTheme.removeEventListener("change", syncTheme);
  }, []);
  const { sample, host, visible, active, history, historyState, peak, stale, error } = useTelemetry(range);
  const [historyMetric, setHistoryMetric] = useState<HistoryMetric>("cpu");
  const running = Boolean(sample) && !stale && !error;
  const historyMessage = historyState === "error" ? "历史数据读取失败" : historyState === "loading" ? "正在读取历史…" : undefined;

  function toggleTheme() {
    const value = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = value;
    setTheme(value);
    try { localStorage.setItem(themeStorageKey, value); } catch { /* The theme still applies for this session. */ }
  }

  return <div className="dashboard">
    <header className="dashboard-header navbar">
      <div className="brand"><span className="brand-mark"><QTHook_Icon width={23} height={18} /></span><h1>QT-Hook <span>Monitor</span></h1></div>
      <div className={`badge badge-soft ${running ? "badge-success" : "badge-warning"} daemon numeric`} role="status">
        <span className="status-stack" aria-hidden="true">
          {running && <span className="status status-success motion-safe:animate-ping" />}
          <span className={`status ${running ? "status-success" : "status-warning"}`} />
        </span>
        {error || (stale ? "等待新样本" : running ? `采集中 · ${CHART_REFRESH_MS / 1000}s` : "等待采集")}
      </div>
      {host && <div className="host-line" title={`${host.hostname} · ${host.osName} · ${host.kernelVersion} · ${host.cpuBrand}`}>
        {[host.osName, host.cpuBrand].filter(Boolean).join(" · ")}
      </div>}
      <div className="toolbar">
        <div className="join ranges" role="group" aria-label="历史时间范围">
          {ranges.map(([value, label]) => <button key={value} type="button" className={`btn btn-sm join-item numeric ${range === value ? "btn-primary" : "btn-ghost"}`}
            aria-pressed={range === value} onClick={() => setRange(value)}>{label}</button>)}
        </div>
        <button className="btn btn-sm btn-ghost btn-square" type="button" onClick={toggleTheme}
          aria-label={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
          title={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}>
          {theme === "dark" ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
        </button>
        <details ref={settings} className="dropdown dropdown-end settings" onKeyDown={(event) => {
          if (event.key === "Escape" && event.currentTarget.open) {
            event.currentTarget.open = false;
            event.currentTarget.querySelector("summary")?.focus();
          }
        }}>
          <summary className="btn btn-sm btn-ghost btn-square" aria-label="设置" title="设置"><Settings2 size={18} aria-hidden="true" /></summary>
          <div className="dropdown-content panel settings-panel">
            <h2>设置</h2>
            <AutostartSetting />
            <UpdateBanner />
          </div>
        </details>
      </div>
    </header>

    <main className="dashboard-main">
      <div className="metrics-grid">
        <Metric title="CPU 总负载" icon={<Cpu />} detail={sample?.maxTempCelsius != null &&
          <span className="badge badge-sm badge-soft badge-warning numeric"><Thermometer size={12} />{Math.round(sample.maxTempCelsius)}°C</span>}>
          <TelemetryGauge kind="cpu" value={sample?.cpuTotalPct} label="CPU 总负载" active={active} visible={visible} theme={theme} />
          <div className="metric-summary"><strong className="numeric core-count">{host ? `${host.physicalCores || "—"} 核 / ${host.logicalCores} 线程` : "—"}</strong><small>物理核心 / 逻辑线程</small></div>
        </Metric>
        <Metric title="物理内存占用" icon={<MemoryStick />}>
          <TelemetryGauge kind="memory" value={sample && percent(sample.memUsedBytes, sample.memTotalBytes)} label="物理内存占用" active={active} visible={visible} theme={theme} />
          <div className="metric-summary"><strong className="numeric">{sample ? bytes(sample.memUsedBytes) : "—"}</strong><small className="numeric">{sample ? `/ ${bytes(sample.memTotalBytes)}` : "总容量 —"}</small></div>
        </Metric>
        <Metric title="实时下行速率" icon={<ArrowDown className="text-primary" />}>
          <div className="metric-summary"><strong className="metric-rate numeric">{sample ? `${bytes(sample.netRxBytesPerSec, 2)}/s` : "—"}</strong><small className="numeric">窗口峰值 {peak === undefined ? "—" : `${bytes(peak)}/s`}</small></div>
        </Metric>
        <Metric title="实时上行速率" icon={<ArrowUp className="text-base-content" />}>
          <div className="metric-summary"><strong className="metric-rate numeric">{sample ? `${bytes(sample.netTxBytesPerSec, 2)}/s` : "—"}</strong><small className="numeric">Swap {sample ? bytes(sample.swapUsedBytes) : "—"}</small></div>
        </Metric>
      </div>

      <section className="panel chart-panel card">
        <header className="panel-heading">
          <h2>历史趋势</h2>
          <div className="join history-tabs" role="group" aria-label="历史指标">
            {(Object.keys(historyTabs) as HistoryMetric[]).map((metric) => (
              <button key={metric} type="button" className={`btn btn-xs join-item ${historyMetric === metric ? "btn-primary" : "btn-ghost"}`}
                aria-pressed={historyMetric === metric} onClick={() => setHistoryMetric(metric)}>{historyTabs[metric]}</button>
            ))}
          </div>
          {historyMetric === "network" && <SeriesLegend labels={["下行 RX", "上行 TX"]} />}
        </header>
        {historyMessage && <span className="history-message" role="status">{historyMessage}</span>}
        <HistoryPlot metric={historyMetric} active={active} history={history} range={range} visible={visible} theme={theme} />
      </section>
      <section className="panel side-panel card">
        <header className="panel-heading"><h2>逻辑核心实时负载</h2><Cpu size={16} aria-hidden="true" /></header>
        <div className="panel-scroll core-grid">
          {sample?.cpuCoresPct.length ? sample.cpuCoresPct.map((load, index) => {
            const name = `C${String(index).padStart(2, "0")}`;
            return <div className="core-row numeric" key={index}>
              <span>{name}</span><progress className={`progress progress-${tone(load)}`} aria-label={`${name} 负载`} value={load} max={100} />
              <span>{Math.round(load)}%</span>
            </div>;
          }) : <p className="empty">暂无核心数据</p>}
        </div>
      </section>
      <section className="panel side-panel card">
        <header className="panel-heading"><h2>存储卷</h2><HardDrive size={16} aria-hidden="true" /></header>
        <div className="panel-scroll disk-list">
          {host?.disks.length ? host.disks.map((disk, index) => {
            const used = Math.max(0, disk.totalBytes - disk.availableBytes);
            const usage = percent(used, disk.totalBytes);
            return <div className="disk" key={`${disk.mountPoint}-${index}`}>
              <div className="disk-heading"><span className="disk-name" title={`${disk.mountPoint} · ${disk.name} · ${disk.fileSystem}`}>
                <strong>{disk.mountPoint}</strong><small>{disk.name}</small></span>
                <span className="numeric">{bytes(used)} / {bytes(disk.totalBytes)}</span></div>
              <progress className={`progress progress-${tone(usage)}`} aria-label={`${disk.mountPoint} 使用率`} value={usage} max={100} />
            </div>;
          }) : <p className="empty">暂无存储数据</p>}
        </div>
        <footer className="uptime"><Clock3 size={14} aria-hidden="true" />系统运行时间 <strong className="numeric">{host ? uptime(host.uptimeSec) : "—"}</strong></footer>
      </section>
    </main>
    {isTauri() && <div className="window-resize-grip" title="拖动调整窗口大小" aria-hidden="true"
      onPointerDown={(event) => {
        if (event.button === 0) void getCurrentWindow().startResizeDragging("SouthEast").catch(console.error);
      }} />}
  </div>;
}
