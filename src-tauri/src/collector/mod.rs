use std::{
    collections::{HashSet, VecDeque},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use sysinfo::{Components, Disks, Networks, System};
use tauri::{AppHandle, Manager, State, ipc::Channel};
use tokio::sync::broadcast;

const SAMPLE_INTERVAL: Duration = Duration::from_secs(2);
const RING_CAPACITY: usize = (5 * 60) / SAMPLE_INTERVAL.as_secs() as usize;
const ARCHIVE_INTERVAL: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetrySample {
    pub timestamp_sec: f64,
    pub cpu_total_pct: f32,
    pub cpu_cores_pct: Vec<f32>,
    pub mem_used_bytes: u64,
    pub mem_total_bytes: u64,
    pub swap_used_bytes: u64,
    pub net_rx_bytes_per_sec: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub net_rx_peak_bytes_per_sec: Option<u64>,
    pub net_tx_bytes_per_sec: u64,
    pub max_temp_celsius: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStaticInfo {
    pub hostname: String,
    pub os_name: String,
    pub kernel_version: String,
    pub cpu_brand: String,
    pub physical_cores: usize,
    pub logical_cores: usize,
    pub uptime_sec: u64,
    pub disks: Vec<DiskSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskSummary {
    pub name: String,
    pub mount_point: String,
    pub file_system: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
}

#[derive(Clone)]
pub struct CollectorState(Arc<Inner>);
struct Inner {
    app: AppHandle,
    history: Mutex<VecDeque<TelemetrySample>>,
    tx: broadcast::Sender<TelemetrySample>,
    db_path: PathBuf,
}

impl CollectorState {
    pub fn start(app: &AppHandle) -> Result<Self, String> {
        let db_path = app
            .path()
            .app_data_dir()
            .map_err(|e| e.to_string())?
            .join("metrics.db");
        std::fs::create_dir_all(db_path.parent().ok_or("invalid database path")?)
            .map_err(|e| e.to_string())?;
        init_db(&db_path)?;
        let (tx, _) = broadcast::channel(64);
        let state = Self(Arc::new(Inner {
            app: app.clone(),
            history: Mutex::new(VecDeque::with_capacity(RING_CAPACITY)),
            tx,
            db_path,
        }));
        let worker = state.clone();
        tauri::async_runtime::spawn(async move {
            worker_loop(worker).await;
        });
        Ok(state)
    }
}

fn init_db(path: &PathBuf) -> Result<(), String> {
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA synchronous=NORMAL;
         PRAGMA temp_store=MEMORY;
         CREATE TABLE IF NOT EXISTS metrics_1m (
           ts_min INTEGER PRIMARY KEY, cpu_avg REAL NOT NULL, cpu_max REAL NOT NULL,
           mem_avg REAL NOT NULL, mem_total INTEGER NOT NULL, swap_avg INTEGER NOT NULL,
           net_rx_avg INTEGER NOT NULL, net_tx_avg INTEGER NOT NULL, temp_max REAL,
           net_rx_peak INTEGER
         );",
    )
    .map_err(|error| error.to_string())?;
    let has_peak: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('metrics_1m') WHERE name = 'net_rx_peak')",
        [], |row| row.get(0),
    ).map_err(|error| error.to_string())?;
    if !has_peak {
        conn.execute("ALTER TABLE metrics_1m ADD COLUMN net_rx_peak INTEGER", [])
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

async fn worker_loop(state: CollectorState) {
    let mut sys = System::new();
    let mut networks = Networks::new_with_refreshed_list();
    let mut components = Components::new_with_refreshed_list();
    sys.refresh_cpu_usage();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let mut interval = tokio::time::interval(SAMPLE_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut previous = Instant::now();
    networks.refresh(true);
    let mut aggregate: Vec<TelemetrySample> =
        Vec::with_capacity((ARCHIVE_INTERVAL.as_secs() / SAMPLE_INTERVAL.as_secs()) as usize);
    let mut last_cleanup = None::<Instant>;
    loop {
        interval.tick().await;
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        networks.refresh(true);
        components.refresh(true);
        let now = Instant::now();
        let elapsed = now.duration_since(previous).as_secs_f64().max(0.001);
        previous = now;
        let (rx, tx) = networks
            .iter()
            .filter(|(name, _)| {
                !matches!(name.as_str(), "lo" | "lo0") && !name.starts_with("Loopback")
            })
            .fold((0u64, 0u64), |(r, t), (_, n)| {
                (
                    r.saturating_add(n.received()),
                    t.saturating_add(n.transmitted()),
                )
            });
        let temps: Vec<f32> = components.iter().filter_map(|c| c.temperature()).collect();
        let sample = TelemetrySample {
            timestamp_sec: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs_f64(),
            cpu_total_pct: sys.global_cpu_usage(),
            cpu_cores_pct: sys.cpus().iter().map(|c| c.cpu_usage()).collect(),
            mem_used_bytes: sys.used_memory(),
            mem_total_bytes: sys.total_memory(),
            swap_used_bytes: sys.used_swap(),
            net_rx_bytes_per_sec: (rx as f64 / elapsed) as u64,
            net_rx_peak_bytes_per_sec: None,
            net_tx_bytes_per_sec: (tx as f64 / elapsed) as u64,
            max_temp_celsius: temps.into_iter().reduce(f32::max),
        };
        if let Ok(mut history) = state.0.history.lock() {
            if history.len() == RING_CAPACITY {
                history.pop_front();
            }
            history.push_back(sample.clone());
        }
        aggregate.push(sample.clone());
        let _ = state.0.tx.send(sample);
        if aggregate.len() >= (ARCHIVE_INTERVAL.as_secs() / SAMPLE_INTERVAL.as_secs()) as usize {
            let batch = std::mem::take(&mut aggregate);
            let path = state.0.db_path.clone();
            let _ = tokio::task::spawn_blocking(move || persist_aggregate(&path, &batch)).await;
        }
        if last_cleanup.is_none_or(|time| time.elapsed() >= Duration::from_secs(24 * 60 * 60)) {
            let path = state.0.db_path.clone();
            let _ = tokio::task::spawn_blocking(move || {
                if let Ok(conn) = Connection::open(path) {
                    let _ = conn.execute(
                        "DELETE FROM metrics_1m WHERE ts_min < ?1",
                        params![
                            (SystemTime::now()
                                .duration_since(UNIX_EPOCH)
                                .unwrap_or_default()
                                .as_secs() as i64)
                                / 60
                                - 30 * 24 * 60
                        ],
                    );
                }
            })
            .await;
            last_cleanup = Some(Instant::now());
        }
    }
}

fn persist_aggregate(path: &PathBuf, samples: &[TelemetrySample]) -> Result<(), String> {
    if samples.is_empty() {
        return Ok(());
    }
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    let cpu_avg =
        samples.iter().map(|s| s.cpu_total_pct as f64).sum::<f64>() / samples.len() as f64;
    let cpu_max = samples
        .iter()
        .map(|s| s.cpu_total_pct as f64)
        .fold(0.0, f64::max);
    let mem_avg =
        samples.iter().map(|s| s.mem_used_bytes as f64).sum::<f64>() / samples.len() as f64;
    let last = samples.last().unwrap();
    let temp_max = samples
        .iter()
        .filter_map(|s| s.max_temp_celsius)
        .reduce(f32::max);
    let net_rx_peak = samples
        .iter()
        .map(|sample| sample.net_rx_bytes_per_sec)
        .max();
    let net_rx_avg = samples
        .iter()
        .map(|sample| sample.net_rx_bytes_per_sec)
        .sum::<u64>()
        / samples.len() as u64;
    let net_tx_avg = samples
        .iter()
        .map(|sample| sample.net_tx_bytes_per_sec)
        .sum::<u64>()
        / samples.len() as u64;
    conn.execute(
        "INSERT OR REPLACE INTO metrics_1m
         (ts_min, cpu_avg, cpu_max, mem_avg, mem_total, swap_avg, net_rx_avg, net_tx_avg, temp_max, net_rx_peak)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![(last.timestamp_sec as i64) / 60, cpu_avg, cpu_max, mem_avg, last.mem_total_bytes,
            last.swap_used_bytes, net_rx_avg, net_tx_avg, temp_max, net_rx_peak],
    ).map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn get_host_info() -> Result<HostStaticInfo, String> {
    tokio::task::spawn_blocking(host_snapshot)
        .await
        .map_err(|error| error.to_string())
}

fn host_snapshot() -> HostStaticInfo {
    let sys = System::new_with_specifics(
        sysinfo::RefreshKind::nothing().with_cpu(sysinfo::CpuRefreshKind::everything()),
    );
    let mut devices = HashSet::new();
    let disks = Disks::new_with_refreshed_list()
        .iter()
        .filter(|disk| {
            let fs = disk.file_system().to_str().unwrap_or_default();
            disk.total_space() > 0
                && !matches!(
                    fs,
                    "tmpfs" | "devtmpfs" | "squashfs" | "efivarfs" | "overlay"
                )
                && (disk.name().is_empty()
                    || devices.insert((
                        disk.name().to_os_string(),
                        disk.total_space(),
                        disk.available_space(),
                    )))
        })
        .map(|d| DiskSummary {
            name: d.name().to_string_lossy().into_owned(),
            mount_point: d.mount_point().to_string_lossy().into_owned(),
            file_system: d.file_system().to_string_lossy().into_owned(),
            total_bytes: d.total_space(),
            available_bytes: d.available_space(),
        })
        .collect();
    HostStaticInfo {
        hostname: System::host_name().unwrap_or_default(),
        os_name: System::long_os_version().unwrap_or_default(),
        kernel_version: System::kernel_version().unwrap_or_default(),
        cpu_brand: sys
            .cpus()
            .first()
            .map(|c| c.brand().to_owned())
            .unwrap_or_default(),
        physical_cores: sys.physical_core_count().unwrap_or(0),
        logical_cores: sys.cpus().len(),
        uptime_sec: System::uptime(),
        disks,
    }
}

#[tauri::command]
pub async fn get_recent_history(
    range_minutes: u32,
    state: State<'_, CollectorState>,
) -> Result<Vec<TelemetrySample>, String> {
    if range_minutes <= 5 {
        let history = state.0.history.lock().map_err(|e| e.to_string())?;
        return Ok(history.iter().cloned().collect());
    }
    let path = state.0.db_path.clone();
    tokio::task::spawn_blocking(move || query_archive(path, range_minutes.min(30 * 24 * 60)))
        .await
        .map_err(|error| error.to_string())?
}

fn query_archive(path: PathBuf, range_minutes: u32) -> Result<Vec<TelemetrySample>, String> {
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    let cutoff = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
        - (range_minutes as i64 * 60);
    let mut stmt = conn.prepare("SELECT ts_min,cpu_avg,mem_avg,mem_total,swap_avg,net_rx_avg,net_tx_avg,temp_max,net_rx_peak FROM metrics_1m WHERE ts_min >= ?1 ORDER BY ts_min").map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([cutoff / 60], |r| {
            Ok(TelemetrySample {
                timestamp_sec: r.get::<_, i64>(0)? as f64 * 60.0,
                cpu_total_pct: r.get::<_, f64>(1)? as f32,
                cpu_cores_pct: vec![],
                mem_used_bytes: r.get::<_, f64>(2)? as u64,
                mem_total_bytes: r.get(3)?,
                swap_used_bytes: r.get(4)?,
                net_rx_bytes_per_sec: r.get(5)?,
                net_rx_peak_bytes_per_sec: r.get(8)?,
                net_tx_bytes_per_sec: r.get(6)?,
                max_temp_celsius: r.get::<_, Option<f32>>(7)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn subscribe_telemetry(
    on_sample: Channel<TelemetrySample>,
    state: State<'_, CollectorState>,
) -> Result<(), String> {
    let mut rx = state.0.tx.subscribe();
    let app = state.0.app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(sample) => {
                    // Query native window state from the async subscription task, never synchronously
                    // dispatch to the GUI thread. Hidden/minimized windows receive no IPC samples;
                    // the ring buffer and archive continue collecting in the backend.
                    let Some(window) = app.get_webview_window("main") else {
                        break;
                    };
                    let visible = window.is_visible().unwrap_or(false)
                        && !window.is_minimized().unwrap_or(true);
                    if visible && on_sample.send(sample).is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            }
        }
    });
    Ok(())
}
