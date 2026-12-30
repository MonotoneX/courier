use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use anyhow::Result;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent, Wry};
use tracing::warn;

use crate::commands::AppState;
use crate::settings::save_settings;

pub const TRAY_ID: &str = "courier-tray";

static MUTE_MENU_ITEM: OnceLock<Mutex<Option<MenuItem<Wry>>>> = OnceLock::new();

pub fn update_tray_mute_label(muted: bool) {
    if let Some(cell) = MUTE_MENU_ITEM.get() {
        if let Ok(guard) = cell.lock() {
            if let Some(item) = guard.as_ref() {
                let label = if muted {
                    "Unmute Notifications"
                } else {
                    "Mute Notifications"
                };
                let _ = item.set_text(label);
            }
        }
    }
}

static TRAY_ICON_NORMAL: &[u8] = include_bytes!("../icons/tray.png");
static TRAY_ICON_UNREAD: &[u8] = include_bytes!("../icons/tray-unread.png");

pub fn is_main_window_focused(app: &AppHandle, state: &AppState) -> bool {
    let Some(win) = app.get_webview_window("main") else {
        return false;
    };
    let visible = win.is_visible().unwrap_or(true);
    if !visible {
        return false;
    }
    match win.is_focused() {
        Ok(focused) => focused,
        Err(_) => state.is_window_focused(),
    }
}

pub fn show_or_create_main_window(app: &AppHandle) -> Result<()> {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        if let Some(state) = app.try_state::<Arc<AppState>>() {
            state.set_window_focused(true);
        }
        return Ok(());
    }

    let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Courier")
        .inner_size(1280.0, 820.0)
        .min_inner_size(860.0, 560.0)
        .resizable(true)
        .center()
        .build()?;

    #[cfg(target_os = "linux")]
    configure_linux_webview(&win);

    if let Some(state) = app.try_state::<Arc<AppState>>() {
        state.set_window_focused(win.is_focused().unwrap_or(true));
    }

    let app_handle = app.clone();
    win.on_window_event(move |event| match event {
        WindowEvent::Focused(focused) => {
            if let Some(state) = app_handle.try_state::<Arc<AppState>>() {
                state.set_window_focused(*focused);
            }
        }
        WindowEvent::Destroyed => {
            if let Some(state) = app_handle.try_state::<Arc<AppState>>() {
                state.set_window_focused(false);
            }
        }
        WindowEvent::CloseRequested { api, .. } => {
            let close_to_tray = app_handle
                .try_state::<Arc<AppState>>()
                .map(|s| s.settings.lock().unwrap().close_to_tray)
                .unwrap_or(true);
            if close_to_tray {
                // Allow the WebView window to close & destroy itself to drop idle RAM,
                // while RunEvent::ExitRequested prevents the Rust process from exiting.
                let _ = api;
            }
        }
        _ => {}
    });

    Ok(())
}

pub fn toggle_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        if let Some(state) = app.try_state::<Arc<AppState>>() {
            state.set_window_focused(false);
        }
        // Destroy WebView window on toggle-hide to free WebKitGTK RAM (~15-25 MB idle)
        let _ = win.destroy();
    } else if let Err(err) = show_or_create_main_window(app) {
        warn!("Failed to recreate main window: {err}");
    }
}

pub fn update_tray_unread(app: &AppHandle, unread_count: i64) {
    static LAST_UNREAD_COUNT: AtomicI64 = AtomicI64::new(-1);

    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };

    let prev = LAST_UNREAD_COUNT.swap(unread_count, Ordering::Relaxed);
    if prev == unread_count {
        return;
    }

    let has_unread = unread_count > 0;
    let had_unread = prev > 0;
    if prev < 0 || has_unread != had_unread {
        let bytes = if has_unread {
            TRAY_ICON_UNREAD
        } else {
            TRAY_ICON_NORMAL
        };
        if let Ok(img) = Image::from_bytes(bytes) {
            let _ = tray.set_icon(Some(img));
        }
    }
    let tooltip = if has_unread {
        format!("Courier — {unread_count} unread")
    } else {
        "Courier".to_string()
    };
    let _ = tray.set_tooltip(Some(&tooltip));
}

pub fn setup_tray(app: &AppHandle, state: Arc<AppState>) -> Result<()> {
    let open_item = MenuItem::with_id(app, "open", "Open Courier", true, None::<&str>)?;
    let compose_item = MenuItem::with_id(app, "compose", "New Email", true, None::<&str>)?;
    let sync_item = MenuItem::with_id(app, "sync", "Sync Now", true, None::<&str>)?;
    let mute_label = if state.settings.lock().unwrap().notifications_muted {
        "Unmute Notifications"
    } else {
        "Mute Notifications"
    };
    let mute_item = MenuItem::with_id(app, "mute", mute_label, true, None::<&str>)?;
    let _ = MUTE_MENU_ITEM.set(Mutex::new(Some(mute_item.clone())));
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Courier", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &open_item,
            &compose_item,
            &sync_item,
            &mute_item,
            &sep,
            &quit_item,
        ],
    )?;

    let icon = Image::from_bytes(TRAY_ICON_NORMAL)?;
    let state_for_menu = state.clone();

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip("Courier")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window(tray.app_handle());
            }
        })
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "open" => {
                let _ = show_or_create_main_window(app);
            }
            "compose" => {
                let was_closed = app.get_webview_window("main").is_none();
                if was_closed {
                    state_for_menu.set_pending_compose(true);
                }
                let _ = show_or_create_main_window(app);
                if !was_closed {
                    let _ = app.emit("ui:compose", ());
                }
            }
            "sync" => {
                let app_clone = app.clone();
                let st = state_for_menu.clone();
                tauri::async_runtime::spawn(async move {
                    crate::sync::sync_all_accounts_forced(app_clone, st).await;
                });
            }
            "mute" => {
                let updated = {
                    let mut guard = state_for_menu.settings.lock().unwrap();
                    guard.notifications_muted = !guard.notifications_muted;
                    let _ = save_settings(&state_for_menu.paths, &guard);
                    guard.clone()
                };
                update_tray_mute_label(updated.notifications_muted);
                let _ = app.emit("settings:updated", updated);
            }
            "quit" => {
                if state_for_menu.pending_actions.has_pending() {
                    if state_for_menu.try_begin_exit() {
                        let app_clone = app.clone();
                        let st = state_for_menu.clone();
                        tauri::async_runtime::spawn(async move {
                            crate::pending::flush_all_pending_actions(&app_clone, &st).await;
                            st.allow_exit();
                            app_clone.exit(0);
                        });
                    }
                } else {
                    state_for_menu.allow_exit();
                    app.exit(0);
                }
            }
            _ => {}
        })
        .build(app)?;

    Ok(())
}

#[cfg(target_os = "linux")]
fn configure_linux_webview(win: &tauri::WebviewWindow<Wry>) {
    use std::ffi::CStr;
    use glib::translate::ToGlibPtr;
    use webkit2gtk::{HardwareAccelerationPolicy, SettingsExt, WebViewExt};

    if let Err(err) = win.with_webview(|webview| {
        let wk = webview.inner();
        let Some(settings) = wk.settings() else {
            return;
        };

        settings.set_hardware_acceleration_policy(HardwareAccelerationPolicy::Always);
        settings.set_enable_smooth_scrolling(true);

        // Disable WebKit's default 60 FPS page-rendering throttle so high-refresh
        // monitors can present at native refresh rate (e.g. 120–165 Hz under X11/XWayland).
        unsafe {
            let features = webkit2gtk_sys::webkit_settings_get_all_features();
            if !features.is_null() {
                let len = webkit2gtk_sys::webkit_feature_list_get_length(features);
                let settings_ptr: *mut webkit2gtk_sys::WebKitSettings = settings.to_glib_none().0;
                for i in 0..len {
                    let feature = webkit2gtk_sys::webkit_feature_list_get(features, i);
                    if feature.is_null() {
                        continue;
                    }
                    let id_ptr = webkit2gtk_sys::webkit_feature_get_identifier(feature);
                    if id_ptr.is_null() {
                        continue;
                    }
                    if CStr::from_ptr(id_ptr).to_bytes() == b"PreferPageRenderingUpdatesNear60FPS" {
                        webkit2gtk_sys::webkit_settings_set_feature_enabled(
                            settings_ptr,
                            feature,
                            0,
                        );
                        break;
                    }
                }
                webkit2gtk_sys::webkit_feature_list_unref(features);
            }
        }
    }) {
        warn!("Failed to configure Linux WebKitGTK settings: {err}");
    }
}
