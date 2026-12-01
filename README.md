# QT-Hook Monitor

QT-Hook 是基于 Tauri v2 的桌面监控仪表盘。Rust 采集进程在系统托盘驻留，SQLite 归档保留 30 天。界面使用 daisyUI v5 和付费版 daisyUI Charts 2.0.0 的 ApexCharts 图表配置。

## 本地运行

需要 Bun、Rust 和当前系统的 [Tauri 构建依赖](https://v2.tauri.app/start/prerequisites/)。Linux 托盘依赖桌面环境的 StatusNotifierItem 或 AppIndicator 支持。

```sh
bun install --frozen-lockfile
bun run build
cargo check --manifest-path src-tauri/Cargo.toml
bun run tauri dev
```

关闭窗口后可通过托盘的「打开仪表盘」或再次运行程序恢复。托盘的「彻底退出」停止采集。「开机启动」从托盘启动。实时图使用最多 60 个采样点，窗口恢复后从最近 5 分钟的内存缓存补齐。1 小时与 24 小时视图显示 SQLite 中已归档的分钟聚合，因此首次启动需要等待首批数据落盘。

## 安装包与签名更新

在目标操作系统构建。Linux 选择 AppImage 和 deb，Windows 选择 NSIS，macOS 选择 app 和 dmg。面向外部分发的 macOS 构建还需要 Developer ID 签名和 Apple 公证。

```sh
bun run tauri build --bundles appimage,deb
```

默认构建用于本地运行与手动安装。发布签名更新时，使用自己控制的 HTTPS 发布源和 Ed25519 密钥。首次发布可运行 `bun run tauri signer generate -w ~/.tauri/qt-hook.key`。将私钥和密码通过 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 提供给构建环境。将以下配置以独立 JSON 文件传给 `bun run tauri build --config /path/to/release.json --bundles <目标格式>`，并替换公钥和地址。

```json
{
  "bundle": {"createUpdaterArtifacts": true},
  "plugins": {
    "updater": {
      "pubkey": "PUBLIC_KEY_FROM_QT_HOOK_KEY_PUB",
      "endpoints": ["https://YOUR_RELEASE_HOST/latest.json"],
      "windows": {"installMode": "passive"}
    }
  }
}
```

将各目标平台的更新文件和对应的 `.sig` 上传到发布源，再用对应的 URL 与签名文件生成并发布 `latest.json`。每个平台传入一组平台标识、URL 和签名文件路径。平台标识采用 Tauri 的 [静态 JSON 清单格式](https://v2.tauri.app/plugin/updater/#static-json-file)。

```sh
bun scripts/update-manifest.ts 0.1.0 latest.json linux-x86_64 \
  https://YOUR_RELEASE_HOST/QT-Hook.AppImage /path/to/QT-Hook.AppImage.sig
```

应用内「检查更新」由用户确认后安装，安装后自动重启。Linux 应用内更新适用于 AppImage，deb 可通过包管理器升级。更新版本应递增，私钥应保存在本机安全目录或发布环境的密钥存储中。
