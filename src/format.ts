export function bytes(value: number, places = 1) {
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const index = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(value || 1) / Math.log(1024))));
  return `${(value / 1024 ** index).toFixed(index ? places : 0)} ${units[index]}`;
}

export function percent(used: number, total: number) {
  return total > 0 ? Math.max(0, Math.min(100, (used / total) * 100)) : 0;
}

export function uptime(seconds: number) {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor(seconds / 3600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  return `${days} 天 ${String(hours).padStart(2, "0")} 小时 ${String(minutes).padStart(2, "0")} 分`;
}
