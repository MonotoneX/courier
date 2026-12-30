use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use chrono::Utc;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Semaphore;
use tracing::{error, info, warn};

use crate::commands::AppState;
use crate::db::{UpsertFolder, UpsertMessage};
use crate::models::{
    Account, ContactInput, EwsProviderConfig, ImapProviderConfig, ProviderKind, SyncStatus,
};
use crate::notifications::{
    MailNotificationPayload, send_batch_mail_notification, send_mail_notification,
};
use crate::providers::{MailProvider, RemoteMessageSummary};
use crate::providers::ews::EwsProvider;
use crate::providers::google::GoogleProvider;
use crate::providers::imap::{ImapIdleSession, ImapProvider};
use crate::providers::microsoft::MicrosoftProvider;
use crate::providers::zoho::ZohoProvider;
use crate::secrets::{
    account_password_key, account_refresh_token_key, get_secret, provider_client_id_key,
    provider_client_secret_key,
};
use crate::tray::{is_main_window_focused, update_tray_unread};

pub fn build_provider(account: &Account) -> Result<Box<dyn MailProvider>> {
    match &account.provider {
        ProviderKind::Zoho => {
            let client_id = get_secret(&provider_client_id_key("zoho"))?
                .context("Zoho OAuth Client ID not found in OS keyring")?;
            let client_secret = get_secret(&provider_client_secret_key("zoho"))?
                .context("Zoho OAuth Client Secret not found in OS keyring")?;
            let refresh_token = get_secret(&account_refresh_token_key(&account.id))?
                .context("Zoho refresh token not found in OS keyring")?;
            let dc = account.dc.clone().unwrap_or_else(|| "com".to_string());
            Ok(Box::new(
                ZohoProvider::new(
                    dc,
                    account.remote_account_id.clone(),
                    client_id,
                    client_secret,
                    refresh_token,
                )
                .with_account_id(account.id.clone()),
            ))
        }
        ProviderKind::Google => {
            let client_id = get_secret(&provider_client_id_key("google"))?
                .context("Google OAuth Client ID not found in OS keyring")?;
            let client_secret = get_secret(&provider_client_secret_key("google"))?
                .context("Google OAuth Client Secret not found in OS keyring")?;
            let refresh_token = get_secret(&account_refresh_token_key(&account.id))?
                .context("Google refresh token not found in OS keyring")?;
            Ok(Box::new(
                GoogleProvider::new(client_id, client_secret, refresh_token)
                    .with_account_id(account.id.clone()),
            ))
        }
        ProviderKind::Microsoft365 => {
            let client_id = get_secret(&provider_client_id_key("microsoft365"))?
                .context("Microsoft 365 OAuth Client ID not found in OS keyring")?;
            let client_secret = get_secret(&provider_client_secret_key("microsoft365"))?
                .context("Microsoft 365 OAuth Client Secret not found in OS keyring")?;
            let refresh_token = get_secret(&account_refresh_token_key(&account.id))?
                .context("Microsoft 365 refresh token not found in OS keyring")?;
            let tenant = account
                .dc
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "common".to_string());
            Ok(Box::new(
                MicrosoftProvider::new(tenant, client_id, client_secret, refresh_token)
                    .with_account_id(account.id.clone()),
            ))
        }
        ProviderKind::Imap => {
            let cfg_json = account
                .provider_config
                .as_deref()
                .context("IMAP account missing provider_config")?;
            let cfg: ImapProviderConfig =
                serde_json::from_str(cfg_json).context("invalid IMAP provider_config JSON")?;
            let password = get_secret(&account_password_key(&account.id))?
                .context("IMAP password not found in OS keyring")?;
            Ok(Box::new(ImapProvider::new(cfg, password)))
        }
        ProviderKind::ExchangeEws => {
            let cfg_json = account
                .provider_config
                .as_deref()
                .context("Exchange EWS account missing provider_config")?;
            let cfg: EwsProviderConfig =
                serde_json::from_str(cfg_json).context("invalid EWS provider_config JSON")?;
            let password = get_secret(&account_password_key(&account.id))?
                .context("Exchange EWS password not found in OS keyring")?;
            Ok(Box::new(EwsProvider::new(cfg, password)?))
        }
    }
}

/// Maximum number of older messages to keep on page 1 when a folder has no messages
/// within `sync_window_days`, so low-volume folders (e.g. Sent on quiet accounts) are
/// never left completely blank.
const FALLBACK_OLD_MESSAGES_LIMIT: usize = 25;

/// Filters a page of fetched messages against `cutoff_ts`.
///
/// - Drafts never expire by `sync_window_days`.
/// - If page 1 of a folder contains only messages older than `cutoff_ts`, up to
///   `FALLBACK_OLD_MESSAGES_LIMIT` newest messages are kept and `hit_cutoff` is
///   returned as `true` so pagination stops after page 1.
fn select_messages_for_sync(
    messages: Vec<RemoteMessageSummary>,
    role: &str,
    cutoff_ts: i64,
    is_first_page: bool,
) -> (Vec<RemoteMessageSummary>, bool) {
    if cutoff_ts <= 0
        || role.eq_ignore_ascii_case("drafts")
        || role.eq_ignore_ascii_case("outbox")
    {
        return (messages, false);
    }

    let mut kept = Vec::with_capacity(messages.len());
    let mut older = Vec::new();
    let mut hit_cutoff = false;

    for msg in messages {
        if msg.received_at > 0 && msg.received_at < cutoff_ts {
            hit_cutoff = true;
            if is_first_page && older.len() < FALLBACK_OLD_MESSAGES_LIMIT {
                older.push(msg);
            }
        } else {
            kept.push(msg);
        }
    }

    if kept.is_empty() && is_first_page {
        (older, true)
    } else {
        (kept, hit_cutoff)
    }
}

struct AccountSyncGuard {
    state: Arc<AppState>,
    account_id: String,
}

impl Drop for AccountSyncGuard {
    fn drop(&mut self) {
        self.state.end_account_sync(&self.account_id);
    }
}

/// Maximum number of accounts synced concurrently during full or quick sync passes.
const SYNC_CONCURRENCY: usize = 5;
/// Cold folders (Sent, Archive, Trash, Spam, custom) are refreshed at most every 5 minutes
/// during background syncs (manual Sync Now and initial sync always refresh all folders).
const COLD_FOLDERS_INTERVAL: Duration = Duration::from_secs(300);
/// Remote folder list and remote contacts are refreshed at most every 15 minutes during
/// background syncs (manual Sync Now and initial sync always refresh them).
const FOLDER_LIST_INTERVAL: Duration = Duration::from_secs(900);
const CONTACTS_SYNC_INTERVAL: Duration = Duration::from_secs(900);

#[derive(Debug, Clone, Copy, Default)]
pub struct SyncAccountOptions {
    /// Bypass tiered cadence & change-detection tokens (used for manual "Sync Now").
    pub force_full: bool,
    /// Only sync the Inbox folder (used for IMAP IDLE pushes and when closed to tray).
    pub inbox_only: bool,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct AccountSyncReport {
    pub new_messages: usize,
    pub changed_messages: usize,
    pub pruned_messages: usize,
    pub folders_changed: bool,
}

impl AccountSyncReport {
    pub fn any_change(&self) -> bool {
        self.new_messages > 0
            || self.changed_messages > 0
            || self.pruned_messages > 0
            || self.folders_changed
    }
}

fn is_hot_folder_role(role: &str) -> bool {
    role.eq_ignore_ascii_case("inbox")
        || role.eq_ignore_ascii_case("drafts")
        || role.eq_ignore_ascii_case("outbox")
}

pub async fn sync_account(app: &AppHandle, state: &Arc<AppState>, account: &Account) -> Result<usize> {
    let report = sync_account_with_options(
        app,
        state,
        account,
        SyncAccountOptions {
            force_full: true,
            inbox_only: false,
        },
    )
    .await?;
    Ok(report.new_messages)
}

pub async fn sync_account_with_options(
    app: &AppHandle,
    state: &Arc<AppState>,
    account: &Account,
    opts: SyncAccountOptions,
) -> Result<AccountSyncReport> {
    if !state.try_begin_account_sync(&account.id) {
        return Ok(AccountSyncReport::default());
    }
    let _guard = AccountSyncGuard {
        state: state.clone(),
        account_id: account.id.clone(),
    };
    let provider = state.provider_for(account)?;
    let is_initial_sync = account.last_synced_at.is_none();
    let mut report = AccountSyncReport::default();

    let existing_folders = state.db.list_folders(Some(&account.id))?;
    let need_folder_list = is_initial_sync
        || existing_folders.is_empty()
        || opts.force_full
        || (!opts.inbox_only && state.should_sync_folder_list(&account.id, FOLDER_LIST_INTERVAL));

    let folder_map: Vec<(String, String, String)> = if need_folder_list {
        let remote_folders = provider.list_folders().await?;
        let mut map: Vec<(String, String, String)> = Vec::new();
        let mut valid_folder_remote_ids: HashSet<String> = HashSet::new();
        for rf in remote_folders {
            valid_folder_remote_ids.insert(rf.remote_id.clone());
            let local_id = state.db.upsert_folder(&UpsertFolder {
                account_id: account.id.clone(),
                remote_id: rf.remote_id.clone(),
                name: rf.name,
                role: rf.role.clone(),
                sort_order: rf.sort_order,
            })?;
            map.push((local_id, rf.remote_id, rf.role));
        }
        if !valid_folder_remote_ids.is_empty() {
            match state
                .db
                .prune_missing_folders(&account.id, &valid_folder_remote_ids)
            {
                Ok(pruned) if pruned > 0 => {
                    info!(
                        "Pruned {} deleted remote folders for {}",
                        pruned, account.email
                    );
                    report.folders_changed = true;
                    let _ = app.emit("mail:synced", ());
                }
                Ok(_) => {}
                Err(err) => {
                    warn!(
                        "Failed to prune deleted remote folders for {}: {err}",
                        account.email
                    );
                }
            }
        }
        state.mark_folder_list_synced(&account.id);
        map
    } else {
        existing_folders
            .into_iter()
            .map(|f| (f.id, f.remote_id, f.role))
            .collect()
    };

    let sync_cold_folders = is_initial_sync
        || opts.force_full
        || (!opts.inbox_only && state.should_sync_cold_folders(&account.id, COLD_FOLDERS_INTERVAL));

    let cutoff_ts = if account.sync_window_days > 0 {
        Utc::now().timestamp() - account.sync_window_days * 86_400
    } else {
        0
    };

    let notifications_allowed =
        account.notifications_enabled && !state.settings.lock().unwrap().notifications_muted;

    let mut pending_notifications: Vec<MailNotificationPayload> = Vec::new();
    let mut synced_any_cold_folder = false;

    for (local_folder_id, remote_folder_id, role) in folder_map {
        if opts.inbox_only && !role.eq_ignore_ascii_case("inbox") {
            continue;
        }
        let is_hot = is_hot_folder_role(&role);
        if !is_hot && !sync_cold_folders {
            continue;
        }
        if !is_hot {
            synced_any_cold_folder = true;
        }

        // Fast-path change detection (e.g. IMAP EXAMINE UIDVALIDITY/UIDNEXT/EXISTS/HIGHESTMODSEQ).
        // When the server confirms zero additions, expunges, or flag changes, skip fetching envelopes.
        let mut next_sync_token: Option<String> = None;
        if !is_initial_sync && !opts.force_full {
            if let Ok(Some(token)) = provider.folder_sync_token(&remote_folder_id).await {
                if let Ok(Some(prev_token)) = state
                    .db
                    .get_folder_sync_token(&account.id, &remote_folder_id)
                {
                    if prev_token == token {
                        continue;
                    }
                }
                next_sync_token = Some(token);
            }
        } else if let Ok(Some(token)) = provider.folder_sync_token(&remote_folder_id).await {
            next_sync_token = Some(token);
        }

        // On initial sync, backfill up to 300 inbox / 100 other messages within sync window.
        // On incremental background polls, only inspect the newest 50 messages per folder
        // and stop paginating as soon as a page has no new messages.
        let page_size: usize = if is_initial_sync { 100 } else { 50 };
        let max_messages: usize = if is_initial_sync {
            if role == "inbox" { 300 } else { 100 }
        } else {
            50
        };
        let mut start: usize = 1;
        let mut fetched: usize = 0;
        let mut new_in_folder: usize = 0;
        let mut changed_in_folder: usize = 0;
        let is_full_reconcile_folder =
            role.eq_ignore_ascii_case("drafts") || role.eq_ignore_ascii_case("outbox");
        let mut seen_remote_ids: HashSet<String> = HashSet::new();
        let mut min_seen_ts: Option<i64> = None;
        let mut reached_folder_end = false;
        let mut fetch_ok = true;
        let folder_fetch_started_at = Instant::now();

        while fetched < max_messages {
            let page_fetch_started_at = Instant::now();
            let messages = match provider
                .list_messages(&remote_folder_id, start, page_size)
                .await
            {
                Ok(m) => m,
                Err(err) => {
                    warn!(
                        "Failed to list messages for account {} folder {} (start={}): {err}",
                        account.email, remote_folder_id, start
                    );
                    fetch_ok = false;
                    break;
                }
            };

            if messages.is_empty() {
                reached_folder_end = true;
                break;
            }

            let pending_ops = state
                .db
                .pending_move_or_delete_remote_ids(&account.id)
                .unwrap_or_default();

            let batch_len = messages.len();
            for msg in &messages {
                if !state.is_remote_mutation_protected(
                    &account.id,
                    &msg.remote_id,
                    page_fetch_started_at,
                ) && !pending_ops.contains(&msg.remote_id)
                {
                    seen_remote_ids.insert(msg.remote_id.clone());
                }
                if msg.received_at > 0 {
                    min_seen_ts = Some(match min_seen_ts {
                        Some(cur) => cur.min(msg.received_at),
                        None => msg.received_at,
                    });
                }
            }

            let (selected, hit_cutoff) =
                select_messages_for_sync(messages, &role, cutoff_ts, start == 1);
            let mut new_in_batch: usize = 0;

            for msg in selected {
                if state.is_remote_mutation_protected(
                    &account.id,
                    &msg.remote_id,
                    page_fetch_started_at,
                ) || pending_ops.contains(&msg.remote_id)
                {
                    continue;
                }
                let outcome = state.db.upsert_message_checked(&UpsertMessage {
                    account_id: account.id.clone(),
                    folder_id: local_folder_id.clone(),
                    remote_id: msg.remote_id.clone(),
                    remote_folder_id: msg.remote_folder_id.clone(),
                    thread_id: msg.thread_id.clone(),
                    subject: msg.subject.clone(),
                    from_name: msg.from_name.clone(),
                    from_email: msg.from_email.clone(),
                    to_addrs: msg.to_addrs.clone(),
                    cc_addrs: msg.cc_addrs.clone(),
                    received_at: msg.received_at,
                    unread: msg.unread,
                    starred: msg.starred,
                    has_attachments: msg.has_attachments,
                    snippet: msg.snippet.clone(),
                    body_html: None,
                    body_text: None,
                })?;

                if outcome.changed {
                    changed_in_folder += 1;
                    report.changed_messages += 1;
                }

                if outcome.is_new {
                    new_in_batch += 1;
                    new_in_folder += 1;
                    report.new_messages += 1;
                    if role == "inbox" && !is_initial_sync {
                        apply_mail_rules(state, account, &provider, &msg).await;
                    }

                    // Auto-populate contact book only for newly discovered messages
                    if !msg.from_email.is_empty() && msg.from_email.contains('@') {
                        let _ = state.db.upsert_contact(
                            &ContactInput {
                                id: None,
                                account_id: Some(account.id.clone()),
                                name: msg.from_name.clone(),
                                email: msg.from_email.clone(),
                                phone: String::new(),
                                company: String::new(),
                                notes: String::new(),
                            },
                            "auto",
                            None,
                        );
                    }
                }

                // Queue actionable notification for newly arrived unread inbox mail (not on first sync
                // and not when the main Courier window is already open and focused).
                if outcome.is_new
                    && !is_initial_sync
                    && msg.unread
                    && role == "inbox"
                    && notifications_allowed
                    && !is_main_window_focused(app, state)
                    && !state.db.is_message_notified(&outcome.id).unwrap_or(false)
                {
                    let _ = state.db.mark_message_notified(&outcome.id);
                    pending_notifications.push(MailNotificationPayload {
                        account_id: account.id.clone(),
                        thread_id: msg.thread_id.clone(),
                        sender: if msg.from_name.is_empty() {
                            msg.from_email.clone()
                        } else {
                            msg.from_name.clone()
                        },
                        subject: msg.subject.clone(),
                        snippet: msg.snippet.clone(),
                    });
                }
            }

            fetched += batch_len;
            start += batch_len;
            if batch_len < page_size {
                reached_folder_end = true;
                break;
            }
            if hit_cutoff || (!is_initial_sync && !is_full_reconcile_folder && new_in_batch == 0) {
                break;
            }
        }

        // Reconcile cached folder contents against what the server returned.
        // When the entire folder was fetched (`reached_folder_end`), prune any missing
        // remote message; otherwise prune only within the fetched newest window
        // (`received_at > min_seen_ts`) so older backfilled history stays intact.
        let mut pruned_in_folder = 0usize;
        if fetch_ok && (reached_folder_end || min_seen_ts.is_some()) {
            // Protect messages that were locally moved into this folder while their
            // remote move is still in flight or queued for retry.
            seen_remote_ids.extend(
                state.protected_remote_ids(&account.id, folder_fetch_started_at),
            );
            if let Ok(pending_ops) = state.db.pending_move_or_delete_remote_ids(&account.id) {
                seen_remote_ids.extend(pending_ops);
            }
            let min_received_at = if reached_folder_end {
                None
            } else {
                min_seen_ts
            };
            match state.db.prune_folder_remote_messages(
                &account.id,
                &local_folder_id,
                &seen_remote_ids,
                min_received_at,
            ) {
                Ok(pruned) => {
                    pruned_in_folder = pruned;
                    report.pruned_messages += pruned;
                    if pruned > 0 {
                        info!(
                            "Pruned {} stale remote message(s) in {} ({}) for {}",
                            pruned, remote_folder_id, role, account.email
                        );
                    }
                }
                Err(err) => {
                    warn!(
                        "Failed to prune stale messages in {} for {}: {err}",
                        remote_folder_id, account.email
                    );
                }
            }
        }

        // Persist the folder's change-detection token once the folder fetch succeeded
        // (and no protected in-flight mutations overlapped this folder pass).
        if fetch_ok {
            if let Some(token) = next_sync_token {
                let has_protected = !state
                    .protected_remote_ids(&account.id, folder_fetch_started_at)
                    .is_empty()
                    || !state
                        .db
                        .pending_move_or_delete_remote_ids(&account.id)
                        .unwrap_or_default()
                        .is_empty();
                if !has_protected {
                    let _ = state
                        .db
                        .set_folder_sync_token(&account.id, &remote_folder_id, &token);
                }
            }
        }

        if new_in_folder > 0 || changed_in_folder > 0 || pruned_in_folder > 0 {
            if new_in_folder > 0 {
                info!(
                    "Synced {} new messages for {} (folder {})",
                    new_in_folder, account.email, remote_folder_id
                );
            }
            let unread_total = state.db.total_unread_inbox().unwrap_or(0);
            update_tray_unread(app, unread_total);
            let _ = app.emit("mail:synced", ());
        }
    }

    if synced_any_cold_folder {
        state.mark_cold_folders_synced(&account.id);
    }

    if pending_notifications.len() > 3 {
        let label = if account.display_name.is_empty() {
            account.email.clone()
        } else {
            account.display_name.clone()
        };
        send_batch_mail_notification(app.clone(), pending_notifications.len(), label);
    } else {
        for payload in pending_notifications {
            send_mail_notification(app.clone(), state.clone(), payload);
        }
    }

    // Best-effort remote contacts sync (tiered: initial sync, manual sync, or every 15 min)
    let need_contacts = is_initial_sync
        || opts.force_full
        || (!opts.inbox_only && state.should_sync_contacts(&account.id, CONTACTS_SYNC_INTERVAL));
    if need_contacts {
        if let Ok(remote_contacts) = provider.list_contacts().await {
            for rc in remote_contacts {
                let mut input = rc.input;
                input.account_id = Some(account.id.clone());
                let _ = state
                    .db
                    .upsert_contact(&input, account.provider.as_str(), Some(&rc.remote_id));
            }
        }
        state.mark_contacts_synced(&account.id);
    }

    state
        .db
        .set_account_last_synced(&account.id, Utc::now().timestamp())?;

    // Background-prefetch the 25 most recent uncached Inbox/Sent message bodies
    // so clicking recent threads opens instantaneously from SQLite (when enabled
    // and either new mail arrived, initial/manual sync ran, or the main window is open).
    let prefetch_enabled = state
        .settings
        .lock()
        .map(|s| s.prefetch_emails)
        .unwrap_or(true);
    let should_prefetch = prefetch_enabled
        && (is_initial_sync
            || opts.force_full
            || report.new_messages > 0
            || app.get_webview_window("main").is_some());
    if should_prefetch {
        if let Ok(uncached) = state.db.list_uncached_inbox_messages(&account.id, 25) {
            if !uncached.is_empty() {
                let db_clone = state.db.clone();
                let prov = provider.clone();
                let app_clone = app.clone();
                tauri::async_runtime::spawn(async move {
                    let sem = Arc::new(tokio::sync::Semaphore::new(4));
                    let mut set = tokio::task::JoinSet::new();
                    for (local_id, remote_folder_id, remote_id) in uncached {
                        let p = prov.clone();
                        let db = db_clone.clone();
                        let s = sem.clone();
                        set.spawn(async move {
                            let _permit = s.acquire().await;
                            if let Ok(body) = p
                                .fetch_message_body(&local_id, &remote_folder_id, &remote_id)
                                .await
                            {
                                let snippet = body
                                    .body_text
                                    .as_deref()
                                    .map(|t| t.chars().take(180).collect::<String>())
                                    .unwrap_or_default();
                                let _ = db.update_message_body(
                                    &local_id,
                                    body.body_html.as_deref(),
                                    body.body_text.as_deref(),
                                    &snippet,
                                    body.to_addrs.as_deref(),
                                    body.cc_addrs.as_deref(),
                                    body.bcc_addrs.as_deref(),
                                );
                                let _ =
                                    db.replace_message_attachments(&local_id, &body.attachments);
                                return true;
                            }
                            false
                        });
                    }
                    let mut updated_any = false;
                    while let Some(res) = set.join_next().await {
                        if matches!(res, Ok(true)) {
                            updated_any = true;
                        }
                    }
                    if updated_any {
                        let _ = app_clone.emit("mail:synced", ());
                    }
                });
            }
        }
    }

    Ok(report)
}

/// Retries queued offline sends (`outbox_queue`) and failed remote mutations (`pending_remote_ops`).
pub async fn flush_offline_queues(app: &AppHandle, state: &Arc<AppState>) {
    let mut flushed_any = false;

    if let Ok(ops) = state.db.list_pending_remote_ops() {
        for op in ops {
            let Ok(Some(account)) = state.db.get_account(&op.account_id) else {
                let _ = state.db.delete_pending_remote_op(&op.id);
                continue;
            };
            let Ok(provider) = state.provider_for(&account) else {
                let _ = state.db.bump_pending_remote_op(&op.id);
                continue;
            };
            let _mutation_guard = if matches!(op.op_kind.as_str(), "move" | "delete") {
                Some(state.begin_remote_mutations(vec![(
                    op.account_id.clone(),
                    op.remote_message_id.clone(),
                )]))
            } else {
                None
            };
            let res = match op.op_kind.as_str() {
                "set_unread" => provider.set_unread(&op.remote_message_id, op.bool_arg).await,
                "set_starred" => provider.set_starred(&op.remote_message_id, op.bool_arg).await,
                "move" => {
                    provider
                        .move_message(&op.remote_message_id, &op.remote_folder_id)
                        .await
                }
                "delete" => {
                    provider
                        .delete_message(&op.remote_folder_id, &op.remote_message_id)
                        .await
                }
                _ => Ok(()),
            };
            match res {
                Ok(()) => {
                    let _ = state.db.delete_pending_remote_op(&op.id);
                    flushed_any = true;
                }
                Err(err) => {
                    warn!("Retry remote op {} ({}) failed: {err}", op.op_kind, op.id);
                    let _ = state.db.bump_pending_remote_op(&op.id);
                }
            }
        }
    }

    if let Ok(rows) = state.db.list_outbox_rows() {
        for row in rows {
            let Ok(Some(account)) = state.db.get_account(&row.account_id) else {
                let _ = state.db.delete_outbox_item(&row.id);
                continue;
            };
            let Ok(req) = serde_json::from_str::<crate::models::SendMailRequest>(&row.request_json)
            else {
                let _ = state.db.delete_outbox_item(&row.id);
                continue;
            };
            let Ok(provider) = state.provider_for(&account) else {
                let _ = state
                    .db
                    .record_outbox_failure(&row.id, "Provider unavailable");
                continue;
            };
            match provider.send_mail(&account.email, &req).await {
                Ok(()) => {
                    info!("Sent queued outbox message {} for {}", row.id, account.email);
                    let _ = state.db.delete_outbox_item(&row.id);
                    flushed_any = true;
                }
                Err(err) => {
                    warn!("Outbox retry failed for {}: {err}", row.id);
                    let _ = state.db.record_outbox_failure(&row.id, &err.to_string());
                }
            }
        }
    }

    if flushed_any {
        let _ = app.emit("mail:synced", ());
    }
}

pub async fn sync_all_accounts(app: AppHandle, state: Arc<AppState>) {
    sync_all_accounts_inner(app, state, false).await;
}

pub async fn sync_all_accounts_forced(app: AppHandle, state: Arc<AppState>) {
    sync_all_accounts_inner(app, state, true).await;
}

async fn sync_all_accounts_inner(app: AppHandle, state: Arc<AppState>, force_full: bool) {
    {
        let mut status = state.sync_status.lock().unwrap();
        if status.syncing {
            return;
        }
        status.syncing = true;
        status.last_error = None;
        let _ = app.emit("sync:status", status.clone());
    }

    let prev_unread_total = state.db.total_unread_inbox().unwrap_or(0);
    flush_offline_queues(&app, &state).await;

    let accounts = match state.db.list_accounts() {
        Ok(a) => a,
        Err(err) => {
            error!("Failed to list accounts for sync: {err}");
            Vec::new()
        }
    };

    // When closed to tray (main WebView destroyed) during a background tick, only sync
    // Inbox so notifications and unread badges stay fresh without scanning cold folders.
    let tray_background_only = !force_full && app.get_webview_window("main").is_none();

    let sem = Arc::new(Semaphore::new(SYNC_CONCURRENCY));
    let mut join_set = tokio::task::JoinSet::new();
    for account in accounts {
        let permit_sem = sem.clone();
        let app_clone = app.clone();
        let st_clone = state.clone();
        let opts = SyncAccountOptions {
            force_full,
            inbox_only: tray_background_only && account.last_synced_at.is_some(),
        };
        join_set.spawn(async move {
            let _permit = permit_sem.acquire_owned().await;
            let email = account.email.clone();
            let res = sync_account_with_options(&app_clone, &st_clone, &account, opts).await;
            (email, res)
        });
    }

    let mut last_error: Option<String> = None;
    let mut any_changed = false;
    while let Some(joined) = join_set.join_next().await {
        match joined {
            Ok((_, Ok(report))) => {
                if report.any_change() {
                    any_changed = true;
                }
            }
            Ok((email, Err(err))) => {
                error!("Sync failed for {email}: {err}");
                last_error = Some(format!("{email}: {err}"));
            }
            Err(err) => {
                error!("Account sync task panicked: {err}");
            }
        }
    }

    let unread_total = state.db.total_unread_inbox().unwrap_or(0);
    update_tray_unread(&app, unread_total);

    let final_status = SyncStatus {
        syncing: false,
        last_synced_at: Some(Utc::now().timestamp()),
        last_error,
        unread_total,
    };
    *state.sync_status.lock().unwrap() = final_status.clone();
    let _ = app.emit("sync:status", final_status);
    if any_changed || unread_total != prev_unread_total || force_full {
        let _ = app.emit("mail:synced", ());
    }
}

/// Lightweight Inbox-only check across all synced accounts (1 small request per account).
/// Runs concurrently across accounts and skips IMAP accounts that already have an active
/// `IDLE` push watcher connected.
pub async fn quick_sync_inboxes(app: AppHandle, state: Arc<AppState>) {
    // Skip if a full sync is already running
    if state.sync_status.lock().unwrap().syncing {
        return;
    }

    let accounts = match state.db.list_accounts() {
        Ok(a) => a,
        Err(_) => return,
    };

    let notifications_muted = state.settings.lock().unwrap().notifications_muted;
    let prev_unread_total = state.db.total_unread_inbox().unwrap_or(0);
    let sem = Arc::new(Semaphore::new(SYNC_CONCURRENCY));
    let mut join_set = tokio::task::JoinSet::new();

    for account in accounts {
        // Wait for initial full sync to populate folders first
        if account.last_synced_at.is_none() {
            continue;
        }
        // Skip IMAP accounts whose IDLE push watcher is actively connected
        if account.provider == ProviderKind::Imap && state.is_imap_idle_active(&account.id) {
            continue;
        }

        let permit_sem = sem.clone();
        let app_clone = app.clone();
        let st_clone = state.clone();
        join_set.spawn(async move {
            let _permit = permit_sem.acquire_owned().await;
            if !st_clone.try_begin_account_sync(&account.id) {
                return (0usize, false);
            }
            let _account_guard = AccountSyncGuard {
                state: st_clone.clone(),
                account_id: account.id.clone(),
            };
            let Ok(Some(inbox)) = st_clone.db.find_folder_by_role(&account.id, "inbox") else {
                return (0usize, false);
            };
            let Ok(provider) = st_clone.provider_for(&account) else {
                return (0usize, false);
            };

            // Fast-path change detection (e.g. IMAP CONDSTORE) when IDLE is down
            let mut next_sync_token: Option<String> = None;
            if let Ok(Some(token)) = provider.folder_sync_token(&inbox.remote_id).await {
                if let Ok(Some(prev_token)) = st_clone
                    .db
                    .get_folder_sync_token(&account.id, &inbox.remote_id)
                {
                    if prev_token == token {
                        return (0usize, false);
                    }
                }
                next_sync_token = Some(token);
            }

            let fetch_started_at = Instant::now();
            let messages = match provider.list_messages(&inbox.remote_id, 1, 20).await {
                Ok(m) => m,
                Err(err) => {
                    warn!("Quick inbox check failed for {}: {err}", account.email);
                    return (0usize, false);
                }
            };

            let pending_ops = st_clone
                .db
                .pending_move_or_delete_remote_ids(&account.id)
                .unwrap_or_default();

            let notifications_allowed = account.notifications_enabled && !notifications_muted;
            let mut new_for_account = 0usize;
            let mut changed_for_account = false;
            let mut pending_notifs: Vec<MailNotificationPayload> = Vec::new();

            for msg in messages {
                if st_clone.is_remote_mutation_protected(
                    &account.id,
                    &msg.remote_id,
                    fetch_started_at,
                ) || pending_ops.contains(&msg.remote_id)
                {
                    continue;
                }
                let Ok(outcome) = st_clone.db.upsert_message_checked(&UpsertMessage {
                    account_id: account.id.clone(),
                    folder_id: inbox.id.clone(),
                    remote_id: msg.remote_id.clone(),
                    remote_folder_id: msg.remote_folder_id.clone(),
                    thread_id: msg.thread_id.clone(),
                    subject: msg.subject.clone(),
                    from_name: msg.from_name.clone(),
                    from_email: msg.from_email.clone(),
                    to_addrs: msg.to_addrs.clone(),
                    cc_addrs: msg.cc_addrs.clone(),
                    received_at: msg.received_at,
                    unread: msg.unread,
                    starred: msg.starred,
                    has_attachments: msg.has_attachments,
                    snippet: msg.snippet.clone(),
                    body_html: None,
                    body_text: None,
                }) else {
                    continue;
                };

                if outcome.changed {
                    changed_for_account = true;
                }

                if outcome.is_new {
                    new_for_account += 1;

                    if msg.unread
                        && notifications_allowed
                        && !is_main_window_focused(&app_clone, &st_clone)
                        && !st_clone.db.is_message_notified(&outcome.id).unwrap_or(false)
                    {
                        let _ = st_clone.db.mark_message_notified(&outcome.id);
                        pending_notifs.push(MailNotificationPayload {
                            account_id: account.id.clone(),
                            thread_id: msg.thread_id.clone(),
                            sender: if msg.from_name.is_empty() {
                                msg.from_email.clone()
                            } else {
                                msg.from_name.clone()
                            },
                            subject: msg.subject.clone(),
                            snippet: msg.snippet.clone(),
                        });
                    }
                }
            }

            if let Some(token) = next_sync_token {
                let has_protected = !st_clone
                    .protected_remote_ids(&account.id, fetch_started_at)
                    .is_empty()
                    || !pending_ops.is_empty();
                if !has_protected {
                    let _ = st_clone
                        .db
                        .set_folder_sync_token(&account.id, &inbox.remote_id, &token);
                }
            }

            if pending_notifs.len() > 3 {
                let label = if account.display_name.is_empty() {
                    account.email.clone()
                } else {
                    account.display_name.clone()
                };
                send_batch_mail_notification(app_clone.clone(), pending_notifs.len(), label);
            } else {
                for payload in pending_notifs {
                    send_mail_notification(app_clone.clone(), st_clone.clone(), payload);
                }
            }

            if new_for_account > 0 {
                info!(
                    "Quick inbox check found {} new message(s) for {}",
                    new_for_account, account.email
                );
                let _ = st_clone
                    .db
                    .set_account_last_synced(&account.id, Utc::now().timestamp());
            }

            (new_for_account, changed_for_account)
        });
    }

    let mut total_new = 0usize;
    let mut any_changed = false;
    while let Some(res) = join_set.join_next().await {
        if let Ok((added, changed)) = res {
            total_new += added;
            if changed {
                any_changed = true;
            }
        }
    }

    let unread_total = state.db.total_unread_inbox().unwrap_or(0);
    if total_new > 0 || any_changed || unread_total != prev_unread_total {
        update_tray_unread(&app, unread_total);
        {
            let mut status = state.sync_status.lock().unwrap();
            status.unread_total = unread_total;
            status.last_synced_at = Some(Utc::now().timestamp());
            let _ = app.emit("sync:status", status.clone());
        }
        let _ = app.emit("mail:synced", ());
    }
}

/// Spawns lightweight per-account IMAP IDLE watchers that keep a persistent IDLE
/// connection open and trigger an immediate INBOX-only sync whenever the server
/// pushes an update.
fn spawn_imap_idle_watchers(app: AppHandle, state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        let mut active_watchers: HashSet<String> = HashSet::new();
        loop {
            if let Ok(accounts) = state.db.list_accounts() {
                for acc in accounts {
                    if acc.provider != ProviderKind::Imap {
                        continue;
                    }
                    if !active_watchers.insert(acc.id.clone()) {
                        continue;
                    }
                    let app_clone = app.clone();
                    let st_clone = state.clone();
                    let acc_id = acc.id.clone();
                    tauri::async_runtime::spawn(async move {
                        let mut idle_session = ImapIdleSession::new();
                        let mut last_cfg_json: Option<String> = None;
                        let mut cached_imap: Option<ImapProvider> = None;

                        loop {
                            let Ok(Some(current_acc)) = st_clone.db.get_account(&acc_id) else {
                                st_clone.set_imap_idle_active(&acc_id, false);
                                break;
                            };
                            if current_acc.provider != ProviderKind::Imap {
                                st_clone.set_imap_idle_active(&acc_id, false);
                                break;
                            }
                            let Some(cfg_json) = current_acc.provider_config.as_deref() else {
                                st_clone.set_imap_idle_active(&acc_id, false);
                                tokio::time::sleep(Duration::from_secs(60)).await;
                                continue;
                            };

                            if last_cfg_json.as_deref() != Some(cfg_json) || cached_imap.is_none() {
                                let Ok(cfg) = serde_json::from_str::<ImapProviderConfig>(cfg_json)
                                else {
                                    st_clone.set_imap_idle_active(&acc_id, false);
                                    tokio::time::sleep(Duration::from_secs(60)).await;
                                    continue;
                                };
                                let Ok(Some(password)) =
                                    get_secret(&account_password_key(&current_acc.id))
                                else {
                                    st_clone.set_imap_idle_active(&acc_id, false);
                                    tokio::time::sleep(Duration::from_secs(60)).await;
                                    continue;
                                };
                                idle_session.clear();
                                last_cfg_json = Some(cfg_json.to_string());
                                cached_imap = Some(ImapProvider::new(cfg, password));
                            }

                            let imap = cached_imap.as_ref().unwrap();
                            st_clone.set_imap_idle_active(&acc_id, true);
                            match imap
                                .wait_for_inbox_update_persistent(
                                    &mut idle_session,
                                    Duration::from_secs(240),
                                )
                                .await
                            {
                                Ok(true) => {
                                    info!(
                                        "IMAP IDLE push received for {}, syncing INBOX",
                                        current_acc.email
                                    );
                                    match sync_account_with_options(
                                        &app_clone,
                                        &st_clone,
                                        &current_acc,
                                        SyncAccountOptions {
                                            force_full: false,
                                            inbox_only: true,
                                        },
                                    )
                                    .await
                                    {
                                        Ok(report) => {
                                            if report.any_change() {
                                                let unread = st_clone
                                                    .db
                                                    .total_unread_inbox()
                                                    .unwrap_or(0);
                                                update_tray_unread(&app_clone, unread);
                                                let _ = app_clone.emit("mail:synced", ());
                                            }
                                        }
                                        Err(err) => {
                                            warn!(
                                                "IMAP IDLE triggered INBOX sync failed for {}: {err}",
                                                current_acc.email
                                            );
                                        }
                                    }
                                }
                                Ok(false) => {
                                    // Normal IDLE keepalive cycle; re-enter IDLE on the same connection
                                }
                                Err(err) => {
                                    st_clone.set_imap_idle_active(&acc_id, false);
                                    idle_session.clear();
                                    warn!(
                                        "IMAP IDLE watcher paused for {}: {err}",
                                        current_acc.email
                                    );
                                    tokio::time::sleep(Duration::from_secs(30)).await;
                                }
                            }
                        }
                    });
                }
            }
            tokio::time::sleep(Duration::from_secs(30)).await;
        }
    });
}

/// Processes due snoozed threads (waking them back to Inbox) and due scheduled sends.
pub async fn process_scheduled_tasks(app: &AppHandle, state: &Arc<AppState>) {
    let now = Utc::now().timestamp();
    let mut changed = false;

    if let Ok(due_snoozes) = state.db.list_due_snoozed_threads(now) {
        for s in due_snoozes {
            let _ = state.db.delete_snoozed_thread(&s.account_id, &s.thread_id);
            if let Ok(Some(inbox)) = state.db.find_folder_by_role(&s.account_id, "inbox") {
                let msgs = state
                    .db
                    .get_thread_messages(&s.account_id, &s.thread_id)
                    .unwrap_or_default();
                let _ = state.db.move_thread_to_folder(
                    &s.account_id,
                    &s.thread_id,
                    &inbox.id,
                    &inbox.remote_id,
                );
                let _ = state.db.set_thread_unread(&s.account_id, &s.thread_id, true);
                if let Ok(Some(account)) = state.db.get_account(&s.account_id) {
                    if let Ok(provider) = state.provider_for(&account) {
                        for m in msgs {
                            if !m.remote_id.starts_with("local-draft:") {
                                let _ = provider.move_message(&m.remote_id, &inbox.remote_id).await;
                                let _ = provider.set_unread(&m.remote_id, true).await;
                            }
                        }
                    }
                }
                changed = true;
            }
        }
    }

    if let Ok(due_sends) = state.db.list_due_scheduled_sends(now) {
        for (id, account_id, req_json) in due_sends {
            let _ = state.db.delete_scheduled_send(&id);
            let Ok(req) = serde_json::from_str::<crate::models::SendMailRequest>(&req_json) else {
                continue;
            };
            let Ok(Some(account)) = state.db.get_account(&account_id) else {
                continue;
            };
            if let Ok(provider) = state.provider_for(&account) {
                if let Err(err) = provider.send_mail(&account.email, &req).await {
                    warn!("Scheduled send {id} failed, moving to outbox: {err}");
                    let _ = state.db.enqueue_outbox(&account_id, &req, &err.to_string());
                } else {
                    info!("Dispatched scheduled send {id} for {}", account.email);
                    changed = true;
                }
            }
        }
    }

    if changed {
        let unread = state.db.total_unread_inbox().unwrap_or(0);
        update_tray_unread(app, unread);
        let _ = app.emit("mail:synced", ());
    }
}

/// Applies enabled mail rules to a newly synced Inbox message.
async fn apply_mail_rules(
    state: &Arc<AppState>,
    account: &Account,
    provider: &Arc<dyn MailProvider>,
    msg: &RemoteMessageSummary,
) {
    let Ok(rules) = state.db.list_mail_rules() else {
        return;
    };
    let from_haystack = format!("{} {}", msg.from_name, msg.from_email).to_ascii_lowercase();
    let to_haystack = format!("{} {}", msg.to_addrs, msg.cc_addrs).to_ascii_lowercase();
    let subj_haystack = msg.subject.to_ascii_lowercase();

    for rule in rules {
        if !rule.enabled {
            continue;
        }
        if let Some(ref rule_acc) = rule.account_id {
            if rule_acc != &account.id {
                continue;
            }
        }
        let has_condition = !rule.match_from.is_empty()
            || !rule.match_to.is_empty()
            || !rule.match_subject.is_empty();
        if !has_condition {
            continue;
        }
        if !rule.match_from.is_empty()
            && !from_haystack.contains(&rule.match_from.to_ascii_lowercase())
        {
            continue;
        }
        if !rule.match_to.is_empty() && !to_haystack.contains(&rule.match_to.to_ascii_lowercase()) {
            continue;
        }
        if !rule.match_subject.is_empty()
            && !subj_haystack.contains(&rule.match_subject.to_ascii_lowercase())
        {
            continue;
        }

        if rule.action_mark_read {
            let _ = state
                .db
                .set_thread_unread(&account.id, &msg.thread_id, false);
            let _ = provider.set_unread(&msg.remote_id, false).await;
        }
        if rule.action_star {
            let _ = state
                .db
                .set_thread_starred(&account.id, &msg.thread_id, true);
            let _ = provider.set_starred(&msg.remote_id, true).await;
        }
        if let Some(ref dest_id) = rule.action_move_folder_id {
            if let Ok(Some(dest)) = state.db.get_folder(dest_id) {
                let _ = state.db.move_thread_to_folder(
                    &account.id,
                    &msg.thread_id,
                    &dest.id,
                    &dest.remote_id,
                );
                let _ = provider.move_message(&msg.remote_id, &dest.remote_id).await;
            }
        } else if rule.action_trash {
            if let Ok(Some(trash)) = state.db.find_folder_by_role(&account.id, "trash") {
                let _ = state.db.move_thread_to_folder(
                    &account.id,
                    &msg.thread_id,
                    &trash.id,
                    &trash.remote_id,
                );
                let _ = provider.move_message(&msg.remote_id, &trash.remote_id).await;
            }
        } else if rule.action_archive {
            if let Ok(Some(archive)) = state.db.find_folder_by_role(&account.id, "archive") {
                let _ = state.db.move_thread_to_folder(
                    &account.id,
                    &msg.thread_id,
                    &archive.id,
                    &archive.remote_id,
                );
                let _ = provider.move_message(&msg.remote_id, &archive.remote_id).await;
            }
        }
    }
}

pub fn spawn_background_sync_loop(app: AppHandle, state: Arc<AppState>) {
    spawn_imap_idle_watchers(app.clone(), state.clone());
    // Dedicated 30s scheduler for Snooze wakeups and Scheduled Sends
    {
        let app_sched = app.clone();
        let st_sched = state.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                process_scheduled_tasks(&app_sched, &st_sched).await;
            }
        });
    }
    tauri::async_runtime::spawn(async move {
        // Initial full sync shortly after launch
        tokio::time::sleep(Duration::from_secs(2)).await;
        sync_all_accounts(app.clone(), state.clone()).await;

        let mut elapsed_since_full: u64 = 0;
        loop {
            let (full_interval, quick_interval) = {
                let s = state.settings.lock().unwrap();
                (s.sync_interval_secs.max(15), s.quick_sync_interval_secs)
            };

            let step = if quick_interval == 0 || quick_interval >= full_interval {
                full_interval
            } else {
                quick_interval.max(5).min(full_interval)
            };

            tokio::time::sleep(Duration::from_secs(step)).await;
            elapsed_since_full += step;

            if elapsed_since_full >= full_interval {
                elapsed_since_full = 0;
                sync_all_accounts(app.clone(), state.clone()).await;
            } else {
                quick_sync_inboxes(app.clone(), state.clone()).await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{FALLBACK_OLD_MESSAGES_LIMIT, select_messages_for_sync};
    use crate::providers::RemoteMessageSummary;

    fn make_msg(id: &str, received_at: i64) -> RemoteMessageSummary {
        RemoteMessageSummary {
            remote_id: id.to_string(),
            remote_folder_id: "f1".to_string(),
            thread_id: id.to_string(),
            subject: "Subj".to_string(),
            from_name: "Alice".to_string(),
            from_email: "alice@example.com".to_string(),
            to_addrs: "bob@example.com".to_string(),
            cc_addrs: String::new(),
            received_at,
            unread: false,
            starred: false,
            has_attachments: false,
            snippet: String::new(),
        }
    }

    #[test]
    fn drafts_ignore_sync_window_cutoff() {
        let msgs = vec![make_msg("d1", 100), make_msg("d2", 200)];
        let (selected, hit_cutoff) = select_messages_for_sync(msgs, "drafts", 1_000, true);
        assert_eq!(selected.len(), 2);
        assert!(!hit_cutoff);
    }

    #[test]
    fn quiet_sent_folder_keeps_recent_fallback_on_first_page() {
        let msgs: Vec<_> = (0..40).map(|i| make_msg(&format!("m{i}"), 100 + i)).collect();
        let (selected, hit_cutoff) = select_messages_for_sync(msgs, "sent", 1_000, true);
        assert_eq!(selected.len(), FALLBACK_OLD_MESSAGES_LIMIT);
        assert!(hit_cutoff);
    }

    #[test]
    fn folder_with_recent_messages_respects_cutoff() {
        let msgs = vec![make_msg("new1", 2_000), make_msg("old1", 500)];
        let (selected, hit_cutoff) = select_messages_for_sync(msgs, "sent", 1_000, true);
        assert_eq!(selected.len(), 1);
        assert_eq!(selected[0].remote_id, "new1");
        assert!(hit_cutoff);
    }

    #[test]
    fn subsequent_pages_do_not_keep_old_messages() {
        let msgs = vec![make_msg("old1", 500), make_msg("old2", 400)];
        let (selected, hit_cutoff) = select_messages_for_sync(msgs, "sent", 1_000, false);
        assert!(selected.is_empty());
        assert!(hit_cutoff);
    }
}
