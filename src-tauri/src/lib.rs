mod collector;

use tauri::{
    AppHandle, Emitter, Manager,
    menu::MenuBuilder,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

const VISIBILITY: &str = "dashboard-visibility";

fn show_dashboard(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        if window.show().is_ok() {
            let _ = window.emit(VISIBILITY, true);
            let _ = window.set_focus();
        }
    }
}

#[tauri::command]
fn updater_enabled(app: AppHandle) -> bool {
    app.config().plugins.0.contains_key("updater")
        && (!cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_some())
}

pub fn run() {
    let context = tauri::generate_context!();
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            show_dashboard(app)
        }))
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .args(["--background"])
                .build(),
        )
        .plugin(tauri_plugin_process::init());
    if context.config().plugins.0.contains_key("updater") {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }
    builder
        .invoke_handler(tauri::generate_handler![
            collector::get_host_info,
            collector::get_recent_history,
            collector::subscribe_telemetry,
            updater_enabled,
        ])
        .setup(|app| {
            app.manage(
                collector::CollectorState::start(app.handle()).map_err(std::io::Error::other)?,
            );
            let menu = MenuBuilder::new(app)
                .text("open", "打开仪表盘")
                .text("quit", "彻底退出")
                .build()?;
            let mut tray = TrayIconBuilder::with_id("dashboard")
                .menu(&menu)
                .tooltip("QT-Hook Monitor")
                .show_menu_on_left_click(cfg!(target_os = "linux"))
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show_dashboard(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } | TrayIconEvent::DoubleClick {
                            button: MouseButton::Left,
                            ..
                        }
                    ) {
                        show_dashboard(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            if std::env::args_os().any(|arg| arg == "--background")
                && let Some(window) = app.get_webview_window("main")
            {
                window.hide()?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main"
                && let tauri::WindowEvent::CloseRequested { api, .. } = event
            {
                api.prevent_close();
                if window.hide().is_ok() {
                    let _ = window.emit(VISIBILITY, false);
                }
            }
        })
        .run(context)
        .expect("failed to start QT-Hook");
}
