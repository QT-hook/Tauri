import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

export default function UpdateBanner() {
  const [update, setUpdate] = useState<Update | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number>();
  const [message, setMessage] = useState("");
  const [restart, setRestart] = useState(false);

  async function checkUpdate() {
    setBusy(true);
    setMessage("");
    try {
      if (!(await invoke<boolean>("updater_enabled"))) {
        setMessage("此构建尚未配置签名更新源。");
        return;
      }
      const result = await check();
      setUpdate(result);
      if (!result) setMessage("当前已是最新版本。");
    } catch (error) {
      setMessage(`检查更新失败：${String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  async function installUpdate() {
    if (!update) return;
    setBusy(true);
    setMessage("正在下载更新…");
    let total = 0;
    let downloaded = 0;
    try {
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") total = event.data.contentLength ?? 0;
        if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          if (total > 0) setProgress(Math.min(100, Math.round(downloaded / total * 100)));
        }
        if (event.event === "Finished") {
          setProgress(100);
          setMessage("正在安装更新…");
        }
      });
      setUpdate(null);
      setRestart(true);
      await relaunch();
    } catch (error) {
      setMessage(`更新失败：${String(error)}`);
    } finally {
      setProgress(undefined);
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2" aria-busy={busy}>
      {restart ? (
        <button className="btn btn-xs" disabled={busy} onClick={() => void relaunch().catch((error: unknown) => setMessage(`重启失败：${String(error)}`))}>重启应用</button>
      ) : update ? (
        <>
          <span className="text-xs">版本 {update.version} 可用</span>
          <button className="btn btn-xs btn-primary" disabled={busy} onClick={() => void installUpdate()}>安装更新</button>
          <button className="btn btn-xs btn-ghost" disabled={busy} onClick={() => { setUpdate(null); setMessage(""); void update.close().catch(() => undefined); }}>稍后</button>
        </>
      ) : (
        <button className="btn btn-xs btn-ghost" disabled={busy} onClick={() => void checkUpdate()}>检查更新</button>
      )}
      {busy && update && <progress className="progress progress-primary w-24" value={progress} max={100} aria-label="更新进度" />}
      {message && <span className="text-xs" role="status">{message}</span>}
    </div>
  );
}
