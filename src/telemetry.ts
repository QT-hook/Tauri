import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";

export interface TelemetrySample {
  timestampSec: number;
  cpuTotalPct: number;
  cpuCoresPct: number[];
  memUsedBytes: number;
  memTotalBytes: number;
  swapUsedBytes: number;
  netRxBytesPerSec: number;
  netRxPeakBytesPerSec?: number;
  netTxBytesPerSec: number;
  maxTempCelsius: number | null;
}

export interface HostInfo {
  hostname: string;
  osName: string;
  kernelVersion: string;
  cpuBrand: string;
  physicalCores: number;
  logicalCores: number;
  uptimeSec: number;
  disks: {
    name: string;
    mountPoint: string;
    fileSystem: string;
    totalBytes: number;
    availableBytes: number;
  }[];
}

export type HistoryRange = 5 | 60 | 1440;
export const CHART_REFRESH_MS = 2000;
const MAX_PLOT_POINTS = 60;

// A channel belongs to the webview. Reuse it across React remounts and tray visits.
const receivers = new Set<(sample: TelemetrySample) => void>();
let subscription: Promise<void> | undefined;
function subscribe(receiver: (sample: TelemetrySample) => void) {
  receivers.add(receiver);
  subscription ??= invoke<void>("subscribe_telemetry", {
    onSample: new Channel<TelemetrySample>((sample) => {
      for (const receive of receivers) receive(sample);
    }),
  }).catch((error: unknown) => {
    subscription = undefined;
    throw error;
  });
  return subscription;
}

export function plotPoints(samples: TelemetrySample[], range: HistoryRange) {
  const end = Date.now() / 1000;
  const start = end - range * 60;
  const bucketWidth = (end - start) / MAX_PLOT_POINTS;
  const buckets = new Map<number, TelemetrySample>();
  for (const sample of samples) {
    if (!Number.isFinite(sample.timestampSec) || sample.timestampSec < start) continue;
    const bucket = Math.floor(sample.timestampSec / bucketWidth);
    buckets.set(bucket, sample);
  }
  return [...buckets.values()].slice(-MAX_PLOT_POINTS);
}

export function useTelemetry(range: HistoryRange) {
  const [sample, setSample] = useState<TelemetrySample>();
  const [host, setHost] = useState<HostInfo>();
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [peak, setPeak] = useState<number>();
  const [historyState, setHistoryState] = useState<"loading" | "ready" | "error">("loading");
  const active = useRef(false);
  const history = useRef<TelemetrySample[]>([]);
  const latest = useRef<TelemetrySample | undefined>(undefined);

  useEffect(() => {
    let disposed = false;
    let nativeVisible = !isTauri();
    let revision = 0;
    const cleanup: (() => void)[] = [];
    const sync = () => {
      if (disposed) return;
      active.current = nativeVisible && document.visibilityState === "visible";
      setVisible(active.current);
    };
    const readNative = async () => {
      const stamp = ++revision;
      try {
        const window = getCurrentWindow();
        const showing = await window.isVisible() && !(await window.isMinimized());
        if (stamp === revision) {
          nativeVisible = showing;
          sync();
        }
      } catch {
        if (stamp === revision) sync();
      }
    };
    const observe = (task: Promise<() => void>) => {
      void task.then((unlisten) => disposed ? unlisten() : cleanup.push(unlisten)).catch(() => {});
    };
    const refresh = () => {
      sync();
      if (isTauri()) void readNative();
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    if (isTauri()) {
      observe(listen<boolean>("dashboard-visibility", ({ payload }) => {
        revision += 1;
        nativeVisible = payload;
        sync();
      }));
      observe(getCurrentWindow().onFocusChanged(() => void readNative()));
    }
    refresh();
    return () => {
      disposed = true;
      active.current = false;
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      cleanup.forEach((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    history.current = [];
    if (!visible || !isTauri()) return;
    let disposed = false;
    let loading = false;
    let hostLoading = false;
    let lastReceived = Date.now();
    let live = latest.current ? [latest.current] : [];
    const updatePeak = () => {
      const cutoff = Date.now() / 1000 - range * 60;
      live = live.filter((point) => point.timestampSec >= Math.max(cutoff, Date.now() / 1000 - 300));
      let maximum: number | undefined;
      for (const points of [history.current, live]) {
        for (const point of points) {
          if (point.timestampSec < cutoff) continue;
          const value = point.netRxPeakBytesPerSec ?? point.netRxBytesPerSec;
          maximum = Math.max(maximum ?? value, value);
        }
      }
      setPeak(maximum);
    };
    const receive = (next: TelemetrySample) => {
      if (disposed || !active.current) return;
      lastReceived = Date.now();
      latest.current = next;
      setSample(next);
      setStale(false);
      setError("");
      if (range === 5) {
        history.current = [...history.current, next].slice(-300);

      }
      live.push(next);
      updatePeak();
    };
    const reload = async () => {
      if (loading || !active.current) return;
      loading = true;
      try {
        const recent = range === 5 ? undefined : invoke<TelemetrySample[]>("get_recent_history", { rangeMinutes: 5 })
          .catch(() => []);
        const points = await invoke<TelemetrySample[]>("get_recent_history", { rangeMinutes: range });
        const buffered = await recent;
        if (disposed || !active.current) return;
        const last = points[points.length - 1];
        const pending = range === 5 ? history.current.filter((point) => point.timestampSec > (last?.timestampSec ?? 0)) : [];
        history.current = [...points, ...pending];
        if (range === 5 && last && (!latest.current || last.timestampSec > latest.current.timestampSec)) {
          receive(last);
          history.current = [...points, ...pending];
        }
        if (buffered?.length) {
          const lastBuffered = buffered[buffered.length - 1].timestampSec;
          live = [...buffered, ...live.filter((point) => point.timestampSec > lastBuffered)];
        }
        updatePeak();
        setHistoryState("ready");
      } catch {
        if (!disposed && active.current) setHistoryState("error");
      } finally {
        loading = false;
      }
    };
    const refreshHost = async () => {
      if (!active.current || hostLoading) return;
      hostLoading = true;
      try {
        const info = await invoke<HostInfo>("get_host_info");
        if (!disposed && active.current) setHost(info);
      } catch {
        if (!disposed && active.current) setHost(undefined);
      } finally {
        hostLoading = false;
      }
    };
    const connect = () => {
      if (!active.current) return;
      void subscribe(receive).catch(() => {
        if (!disposed && active.current) setError("无法连接采集进程，正在重试");
      });
    };
    setHistoryState("loading");
    updatePeak();
    connect();
    void reload();
    void refreshHost();
    const historyTimer = window.setInterval(reload, 60_000);
    const hostTimer = window.setInterval(refreshHost, 30_000);
    const healthTimer = window.setInterval(() => {
      if (!active.current) return;
      setStale(Date.now() - lastReceived > 5000);
      if (!subscription) connect();
    }, 2000);
    return () => {
      disposed = true;
      receivers.delete(receive);
      window.clearInterval(historyTimer);
      window.clearInterval(hostTimer);
      window.clearInterval(healthTimer);
    };
  }, [range, visible]);

  return { sample, host, visible, active, history, latest, historyState, peak, stale, error };
}
