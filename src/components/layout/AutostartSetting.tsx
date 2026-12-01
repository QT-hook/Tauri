import { isTauri } from "@tauri-apps/api/core";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { useEffect, useState } from "react";

export default function AutostartSetting() {
  const [enabled, setEnabled] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isTauri()) return;
    let current = true;
    void isEnabled().then((value) => {
      if (current) setEnabled(value);
    }).catch(() => {
      if (current) setError("无法读取开机启动设置");
    });
    return () => { current = false; };
  }, []);

  async function toggle() {
    setBusy(true);
    setError("");
    try {
      await (enabled ? disable() : enable());
      setEnabled(await isEnabled());
    } catch {
      setError("无法保存开机启动设置");
    } finally {
      setBusy(false);
    }
  }

  return <div>
    <label className="setting-toggle">
      <span>登录后启动 <small>在托盘后台采集</small></span>
      <input type="checkbox" className="toggle toggle-sm toggle-primary" checked={enabled ?? false}
        disabled={enabled === undefined || busy} onChange={() => void toggle()} />
    </label>
    {error && <p className="text-error text-xs mt-2" role="status">{error}</p>}
  </div>;
}
