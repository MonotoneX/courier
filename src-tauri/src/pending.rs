use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::Utc;
use futures_util::future::join_all;
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;
use tracing::{info, warn};
use uuid::Uuid;

use crate::commands::{AppState, bulk_thread_action_inner, send_mail_inner};
use crate::models::{
    BulkThreadAction, CancelPendingActionResult, PendingActionInfo, PendingActionKind,
    PendingActionResultEvent, SendMailRequest, ThreadRef,
};

#[derive(Debug, Clone)]
pub enum PendingActionPayload {
    Send(SendMailRequest),
    Archive(Vec<ThreadRef>),
    Trash(Vec<ThreadRef>),
}

struct PendingEntry {
    info: PendingActionInfo,
    payload: PendingActionPayload,
    cancel_tx: Option<oneshot::Sender<()>>,
}

/// Manages backend-owned undo timers for delayed send, archive, and trash actions.
/// Because timers live on Rust's async runtime rather than in the WebView, closing
/// or hiding the UI window never drops pending actions.
pub struct PendingActionManager {
    entries: Mutex<HashMap<String, PendingEntry>>,
}

impl PendingActionManager {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
        }
    }

    pub fn list(&self) -> Vec<PendingActionInfo> {
        let mut items: Vec<PendingActionInfo> = self
            .entries
            .lock()
            .unwrap()
            .values()
            .map(|e| e.info.clone())
            .collect();
        items.sort_by_key(|a| a.expires_at_ms);
        items
    }

    pub fn has_pending(&self) -> bool {
        !self.entries.lock().unwrap().is_empty()
    }

    fn insert(
        &self,
        info: PendingActionInfo,
        payload: PendingActionPayload,
        cancel_tx: oneshot::Sender<()>,
    ) {
        let id = info.id.clone();
        self.entries.lock().unwrap().insert(
            id,
            PendingEntry {
                info,
                payload,
                cancel_tx: Some(cancel_tx),
            },
        );
    }

    fn take(&self, id: &str) -> Option<(PendingActionInfo, PendingActionPayload)> {
        self.entries
            .lock()
            .unwrap()
            .remove(id)
            .map(|entry| (entry.info, entry.payload))
    }

    pub fn cancel(&self, id: &str) -> CancelPendingActionResult {
        let removed = self.entries.lock().unwrap().remove(id);
        match removed {
            Some(mut entry) => {
                if let Some(tx) = entry.cancel_tx.take() {
                    let _ = tx.send(());
                }
                let send_request = match entry.payload {
                    PendingActionPayload::Send(req) => Some(req),
                    _ => None,
                };
                CancelPendingActionResult {
                    cancelled: true,
                    send_request,
                }
            }
            None => CancelPendingActionResult {
                cancelled: false,
                send_request: None,
            },
        }
    }

    fn drain_all(&self) -> Vec<(PendingActionInfo, PendingActionPayload)> {
        let mut map = self.entries.lock().unwrap();
        let mut drained = Vec::with_capacity(map.len());
        for (_, mut entry) in map.drain() {
            if let Some(tx) = entry.cancel_tx.take() {
                let _ = tx.send(());
            }
            drained.push((entry.info, entry.payload));
        }
        drained.sort_by_key(|(info, _)| info.expires_at_ms);
        drained
    }
}

pub fn emit_pending_updated(app: &AppHandle, state: &AppState) {
    let items = state.pending_actions.list();
    let _ = app.emit("pending:updated", items);
}

pub fn schedule_pending_action(
    app: AppHandle,
    state: Arc<AppState>,
    kind: PendingActionKind,
    label: String,
    threads: Vec<ThreadRef>,
    payload: PendingActionPayload,
    delay_secs: u32,
) -> PendingActionInfo {
    let clamped_secs = delay_secs.clamp(1, 60);
    let id = format!("{}:{}", kind_prefix(kind), Uuid::new_v4());
    let expires_at_ms = Utc::now().timestamp_millis() + (clamped_secs as i64) * 1000;

    let (account_id, to, subject) = match &payload {
        PendingActionPayload::Send(req) => (
            Some(req.account_id.clone()),
            Some(req.to.clone()),
            Some(req.subject.clone()),
        ),
        _ => (None, None, None),
    };

    let info = PendingActionInfo {
        id: id.clone(),
        kind,
        label,
        threads,
        expires_at_ms,
        total_seconds: clamped_secs,
        account_id,
        to,
        subject,
    };

    let (cancel_tx, cancel_rx) = oneshot::channel();
    state
        .pending_actions
        .insert(info.clone(), payload, cancel_tx);
    emit_pending_updated(&app, &state);

    let app_bg = app.clone();
    let state_bg = state.clone();
    let id_bg = id.clone();
    tauri::async_runtime::spawn(async move {
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(clamped_secs as u64)) => {
                if let Some((entry_info, entry_payload)) = state_bg.pending_actions.take(&id_bg) {
                    emit_pending_updated(&app_bg, &state_bg);
                    execute_pending_action(&app_bg, &state_bg, entry_info, entry_payload, false).await;
                }
            }
            _ = cancel_rx => {
                // Cancelled via Undo or flushed immediately before exit
            }
        }
    });

    info
}

pub async fn flush_all_pending_actions(app: &AppHandle, state: &Arc<AppState>) {
    let drained = state.pending_actions.drain_all();
    if drained.is_empty() {
        return;
    }

    info!("Flushing {} pending undo action(s) before exit", drained.len());
    emit_pending_updated(app, state);

    let tasks = drained.into_iter().map(|(entry_info, entry_payload)| {
        let app_clone = app.clone();
        let state_clone = state.clone();
        async move {
            execute_pending_action(&app_clone, &state_clone, entry_info, entry_payload, true).await;
        }
    });

    if tokio::time::timeout(Duration::from_secs(15), join_all(tasks))
        .await
        .is_err()
    {
        warn!("Timed out waiting for pending actions to finish remote sync before exit");
    }
}

async fn execute_pending_action(
    app: &AppHandle,
    state: &Arc<AppState>,
    info: PendingActionInfo,
    payload: PendingActionPayload,
    wait_for_remote: bool,
) {
    match payload {
        PendingActionPayload::Send(req) => match send_mail_inner(app, state, req).await {
            Ok(()) => {
                let _ = app.emit(
                    "pending:completed",
                    PendingActionResultEvent {
                        id: info.id,
                        kind: info.kind,
                        ok: true,
                        message: "Message sent".into(),
                    },
                );
            }
            Err(err) => {
                let msg = err.to_string();
                warn!("Pending send {} failed: {msg}", info.id);
                let _ = app.emit(
                    "pending:completed",
                    PendingActionResultEvent {
                        id: info.id,
                        kind: info.kind,
                        ok: false,
                        message: msg,
                    },
                );
            }
        },
        PendingActionPayload::Archive(threads) => {
            match bulk_thread_action_inner(
                app,
                state,
                threads,
                BulkThreadAction::Archive,
                wait_for_remote,
            )
            .await
            {
                Ok(_) => {
                    let _ = app.emit(
                        "pending:completed",
                        PendingActionResultEvent {
                            id: info.id,
                            kind: info.kind,
                            ok: true,
                            message: String::new(),
                        },
                    );
                }
                Err(err) => {
                    let msg = err.to_string();
                    warn!("Pending archive {} failed: {msg}", info.id);
                    let _ = app.emit(
                        "pending:completed",
                        PendingActionResultEvent {
                            id: info.id,
                            kind: info.kind,
                            ok: false,
                            message: msg,
                        },
                    );
                }
            }
        }
        PendingActionPayload::Trash(threads) => {
            match bulk_thread_action_inner(
                app,
                state,
                threads,
                BulkThreadAction::Trash,
                wait_for_remote,
            )
            .await
            {
                Ok(_) => {
                    let _ = app.emit(
                        "pending:completed",
                        PendingActionResultEvent {
                            id: info.id,
                            kind: info.kind,
                            ok: true,
                            message: String::new(),
                        },
                    );
                }
                Err(err) => {
                    let msg = err.to_string();
                    warn!("Pending trash {} failed: {msg}", info.id);
                    let _ = app.emit(
                        "pending:completed",
                        PendingActionResultEvent {
                            id: info.id,
                            kind: info.kind,
                            ok: false,
                            message: msg,
                        },
                    );
                }
            }
        }
    }
}

fn kind_prefix(kind: PendingActionKind) -> &'static str {
    match kind {
        PendingActionKind::Send => "send",
        PendingActionKind::Archive => "archive",
        PendingActionKind::Trash => "trash",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_send_req() -> SendMailRequest {
        SendMailRequest {
            account_id: "acc-1".into(),
            to: "alice@example.com".into(),
            cc: None,
            bcc: None,
            subject: "Hello".into(),
            body_html: "<p>Hi</p>".into(),
            body_text: Some("Hi".into()),
            in_reply_to: None,
            is_draft: false,
            attachments: vec![],
            draft_id: Some("draft-1".into()),
            remote_draft_message_id: None,
            remote_draft_folder_id: None,
        }
    }

    #[test]
    fn cancel_returns_send_request_and_prevents_take() {
        let mgr = PendingActionManager::new();
        let (tx, mut rx) = oneshot::channel();
        let info = PendingActionInfo {
            id: "send:1".into(),
            kind: PendingActionKind::Send,
            label: "Sending message".into(),
            threads: vec![],
            expires_at_ms: 2000,
            total_seconds: 5,
            account_id: Some("acc-1".into()),
            to: Some("alice@example.com".into()),
            subject: Some("Hello".into()),
        };
        mgr.insert(info, PendingActionPayload::Send(sample_send_req()), tx);
        assert!(mgr.has_pending());
        assert_eq!(mgr.list().len(), 1);

        let res = mgr.cancel("send:1");
        assert!(res.cancelled);
        assert_eq!(res.send_request.unwrap().subject, "Hello");
        assert!(rx.try_recv().is_ok());
        assert!(!mgr.has_pending());
        assert!(mgr.take("send:1").is_none());
    }

    #[test]
    fn list_orders_by_expiry_and_drain_all_cancels_every_timer() {
        let mgr = PendingActionManager::new();
        let (tx1, mut rx1) = oneshot::channel();
        let (tx2, mut rx2) = oneshot::channel();

        mgr.insert(
            PendingActionInfo {
                id: "archive:later".into(),
                kind: PendingActionKind::Archive,
                label: "Thread archived".into(),
                threads: vec![],
                expires_at_ms: 5000,
                total_seconds: 5,
                account_id: None,
                to: None,
                subject: None,
            },
            PendingActionPayload::Archive(vec![]),
            tx1,
        );
        mgr.insert(
            PendingActionInfo {
                id: "trash:sooner".into(),
                kind: PendingActionKind::Trash,
                label: "Moved to Trash".into(),
                threads: vec![],
                expires_at_ms: 1000,
                total_seconds: 5,
                account_id: None,
                to: None,
                subject: None,
            },
            PendingActionPayload::Trash(vec![]),
            tx2,
        );

        let listed = mgr.list();
        assert_eq!(listed[0].id, "trash:sooner");
        assert_eq!(listed[1].id, "archive:later");

        let drained = mgr.drain_all();
        assert_eq!(drained.len(), 2);
        assert_eq!(drained[0].0.id, "trash:sooner");
        assert!(rx1.try_recv().is_ok());
        assert!(rx2.try_recv().is_ok());
        assert!(!mgr.has_pending());
    }
}
