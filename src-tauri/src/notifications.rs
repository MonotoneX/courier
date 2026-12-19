use std::sync::Arc;

use notify_rust::{Notification, Timeout};
use tauri::{AppHandle, Emitter};
use tracing::warn;

use crate::db::Database;
use crate::tray::show_or_create_main_window;

#[derive(Debug, Clone)]
pub struct MailNotificationPayload {
    pub account_id: String,
    pub thread_id: String,
    pub sender: String,
    pub subject: String,
    pub snippet: String,
}

/// Spawns a non-blocking D-Bus desktop notification (mako/dunst/swaync compatible)
/// with click-to-open, Mark as Read, and Archive actions.
pub fn send_mail_notification(
    app: AppHandle,
    db: Arc<Database>,
    payload: MailNotificationPayload,
) {
    std::thread::spawn(move || {
        let body = if payload.snippet.is_empty() {
            payload.subject.clone()
        } else {
            format!("{}\n{}", payload.subject, payload.snippet)
        };

        let handle = Notification::new()
            .appname("Courier")
            .summary(&payload.sender)
            .body(&body)
            .action("default", "Open")
            .action("mark_read", "Mark as Read")
            .action("archive", "Archive")
            .timeout(Timeout::Milliseconds(8000))
            .show();

        match handle {
            Ok(notif_handle) => {
                notif_handle.wait_for_action(|action| match action {
                    "default" => {
                        let _ = show_or_create_main_window(&app);
                        let _ = app.emit(
                            "mail:open-thread",
                            serde_json::json!({
                                "accountId": payload.account_id,
                                "threadId": payload.thread_id,
                            }),
                        );
                    }
                    "mark_read" => {
                        let _ = db.set_thread_unread(&payload.account_id, &payload.thread_id, false);
                        let _ = app.emit("mail:synced", ());
                    }
                    "archive" => {
                        if let Ok(Some(archive)) =
                            db.find_folder_by_role(&payload.account_id, "archive")
                        {
                            let _ = db.move_thread_to_folder(
                                &payload.account_id,
                                &payload.thread_id,
                                &archive.id,
                                &archive.remote_id,
                            );
                            let _ = app.emit("mail:synced", ());
                        }
                    }
                    _ => {}
                });
            }
            Err(err) => {
                warn!("Failed to dispatch D-Bus notification: {err}");
            }
        }
    });
}
