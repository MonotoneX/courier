use std::sync::Arc;

use notify_rust::{Notification, Timeout};
use tauri::{AppHandle, Emitter, Manager};
use tracing::warn;

use crate::commands::AppState;
use crate::tray::{show_or_create_main_window, update_tray_unread};

#[derive(Debug, Clone)]
pub struct MailNotificationPayload {
    pub account_id: String,
    pub thread_id: String,
    pub sender: String,
    pub subject: String,
    pub snippet: String,
}

/// Dispatches a summary notification when several new messages arrive at once.
pub fn send_batch_mail_notification(app: AppHandle, count: usize, account_label: String) {
    std::thread::spawn(move || {
        let mut notif = Notification::new();
        notif
            .appname("Courier")
            .summary(&format!("{count} new messages"))
            .body(&format!("New mail arrived in {account_label}"))
            .timeout(Timeout::Milliseconds(8000));

        #[cfg(target_os = "linux")]
        {
            notif
                .hint(notify_rust::Hint::DesktopEntry("courier".into()))
                .action("default", "Open");
            match notif.show() {
                Ok(handle) => {
                    handle.wait_for_action(|action| {
                        if action == "default" {
                            let _ = show_or_create_main_window(&app);
                        }
                    });
                }
                Err(err) => warn!("Failed to dispatch batch notification: {err}"),
            }
        }

        #[cfg(not(target_os = "linux"))]
        {
            let _ = &app;
            if let Err(err) = notif.show() {
                warn!("Failed to dispatch batch notification: {err}");
            }
        }
    });
}

/// Spawns a non-blocking desktop notification (mako/dunst/swaync compatible on Linux)
/// with click-to-open, Mark as Read, and Archive actions that sync back to the provider.
pub fn send_mail_notification(
    app: AppHandle,
    state: Arc<AppState>,
    payload: MailNotificationPayload,
) {
    std::thread::spawn(move || {
        let body = if payload.snippet.is_empty() {
            payload.subject.clone()
        } else {
            format!("{}\n{}", payload.subject, payload.snippet)
        };

        let mut notif = Notification::new();
        notif
            .appname("Courier")
            .summary(&payload.sender)
            .body(&body)
            .timeout(Timeout::Milliseconds(8000));

        #[cfg(target_os = "linux")]
        {
            notif
                .hint(notify_rust::Hint::DesktopEntry("courier".into()))
                .action("default", "Open")
                .action("mark_read", "Mark as Read")
                .action("archive", "Archive");

            match notif.show() {
                Ok(notif_handle) => {
                    notif_handle.wait_for_action(|action| match action {
                        "default" => {
                            let was_closed = app.get_webview_window("main").is_none();
                            if was_closed {
                                state.set_pending_open_thread(
                                    payload.account_id.clone(),
                                    payload.thread_id.clone(),
                                );
                            }
                            let _ = show_or_create_main_window(&app);
                            if !was_closed {
                                let _ = app.emit(
                                    "mail:open-thread",
                                    serde_json::json!({
                                        "accountId": payload.account_id,
                                        "threadId": payload.thread_id,
                                    }),
                                );
                            }
                        }
                        "mark_read" => {
                            let msgs = state
                                .db
                                .get_thread_messages(&payload.account_id, &payload.thread_id)
                                .unwrap_or_default();
                            let _ = state.db.set_thread_unread(
                                &payload.account_id,
                                &payload.thread_id,
                                false,
                            );
                            let unread = state.db.total_unread_inbox().unwrap_or(0);
                            update_tray_unread(&app, unread);
                            let _ = app.emit("mail:synced", ());

                            let st = state.clone();
                            let account_id = payload.account_id.clone();
                            tauri::async_runtime::spawn(async move {
                                if let Ok(Some(account)) = st.db.get_account(&account_id) {
                                    if let Ok(provider) = st.provider_for(&account) {
                                        for m in msgs {
                                            if !m.remote_id.starts_with("local-draft:") {
                                                let _ = provider.set_unread(&m.remote_id, false).await;
                                            }
                                        }
                                    }
                                }
                            });
                        }
                        "archive" => {
                            if let Ok(Some(archive)) =
                                state.db.find_folder_by_role(&payload.account_id, "archive")
                            {
                                let msgs = state
                                    .db
                                    .get_thread_messages(&payload.account_id, &payload.thread_id)
                                    .unwrap_or_default();
                                let _ = state.db.move_thread_to_folder(
                                    &payload.account_id,
                                    &payload.thread_id,
                                    &archive.id,
                                    &archive.remote_id,
                                );
                                let unread = state.db.total_unread_inbox().unwrap_or(0);
                                update_tray_unread(&app, unread);
                                let _ = app.emit("mail:synced", ());

                                let st = state.clone();
                                let account_id = payload.account_id.clone();
                                let archive_remote_id = archive.remote_id.clone();
                                tauri::async_runtime::spawn(async move {
                                    if let Ok(Some(account)) = st.db.get_account(&account_id) {
                                        if let Ok(provider) = st.provider_for(&account) {
                                            for m in msgs {
                                                if !m.remote_id.starts_with("local-draft:") {
                                                    let _ = provider
                                                        .move_message(&m.remote_id, &archive_remote_id)
                                                        .await;
                                                }
                                            }
                                        }
                                    }
                                });
                            }
                        }
                        _ => {}
                    });
                }
                Err(err) => {
                    warn!("Failed to dispatch D-Bus notification: {err}");
                }
            }
        }

        #[cfg(not(target_os = "linux"))]
        {
            let _ = (&app, &state);
            if let Err(err) = notif.show() {
                warn!("Failed to dispatch desktop notification: {err}");
            }
        }
    });
}
