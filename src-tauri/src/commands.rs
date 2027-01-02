use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use chrono::Utc;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};
use tracing::warn;
use uuid::Uuid;

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::{
    Account, AccountUpdateRequest, AppSettings, AttachmentPreviewData, BulkThreadAction,
    CancelPendingActionResult, Contact, ContactInput, EwsConnectRequest, ExportedAccountSettings,
    Folder, GoogleConnectRequest, ImapConnectRequest, LocalAttachmentFile, LocalDraftInput,
    LocalDraftRecord, MailRule, MailRuleInput, MessageDetail, MicrosoftConnectRequest, OutboxItem,
    PendingActionInfo, PendingActionKind, ProviderCredentialsInput, ProviderCredentialsStatus,
    ProviderKind, ScheduledSendItem, SearchQuery, SendMailRequest, SettingsExportBundle,
    SettingsImportResult, SnoozedThread, SyncStatus, ThreadRef, ThreadSummary, ZohoConnectRequest,
};
use crate::pending::{
    PendingActionManager, PendingActionPayload, emit_pending_updated, schedule_pending_action,
};
use crate::oauth::{OAUTH_REDIRECT_URI, PkcePair, run_browser_oauth_flow};
use crate::providers::ews::EwsProvider;
use crate::providers::google as google_provider;
use crate::providers::imap::ImapProvider;
use crate::providers::microsoft as ms_provider;
use crate::providers::zoho::{
    authorize_url, exchange_code, fetch_accounts, guess_mime_from_filename,
};
use crate::secrets::{
    account_password_key, account_refresh_token_key, delete_secret, get_secret,
    provider_client_id_key, provider_client_secret_key, set_secret,
};
use crate::settings::{AppPaths, save_settings};
use crate::sync::{
    build_provider, sync_account, sync_all_accounts_forced,
};
use crate::tray::{update_tray_mute_label, update_tray_unread};

async fn run_blocking<T, F>(f: F) -> AppResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> anyhow::Result<T> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|err| AppError::Message(format!("background task failed: {err}")))?
        .map_err(AppError::from)
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingUiEvents {
    pub open_thread: Option<ThreadRef>,
    pub open_compose: bool,
}

struct MutationEntry {
    in_flight: usize,
    last_mutated_at: Instant,
}

/// Keeps a set of `(account_id, remote_message_id)` pairs marked as having an
/// in-flight remote move/delete until the remote provider call finishes.
pub struct RemoteMutationGuard {
    state: Arc<AppState>,
    keys: Vec<(String, String)>,
}

impl Drop for RemoteMutationGuard {
    fn drop(&mut self) {
        self.state.end_remote_mutations(&self.keys);
    }
}

#[derive(Default)]
struct AccountSyncCadence {
    last_folder_list_at: Option<Instant>,
    last_cold_folders_at: Option<Instant>,
    last_contacts_at: Option<Instant>,
}

pub struct AppState {
    pub db: Arc<Database>,
    pub paths: AppPaths,
    pub settings: Mutex<AppSettings>,
    pub sync_status: Mutex<SyncStatus>,
    pub pending_actions: PendingActionManager,
    providers: Mutex<HashMap<String, Arc<dyn crate::providers::MailProvider>>>,
    syncing_accounts: Mutex<HashSet<String>>,
    active_idle_accounts: Mutex<HashSet<String>>,
    sync_cadence: Mutex<HashMap<String, AccountSyncCadence>>,
    remote_mutations: Mutex<HashMap<(String, String), MutationEntry>>,
    pending_open_thread: Mutex<Option<ThreadRef>>,
    pending_compose: AtomicBool,
    exit_allowed: AtomicBool,
    exiting: AtomicBool,
    window_focused: AtomicBool,
}

impl AppState {
    pub fn new(db: Arc<Database>, paths: AppPaths, settings: AppSettings) -> Self {
        let unread_total = db.total_unread_inbox().unwrap_or(0);
        Self {
            db,
            paths,
            settings: Mutex::new(settings),
            sync_status: Mutex::new(SyncStatus {
                syncing: false,
                last_synced_at: None,
                last_error: None,
                unread_total,
            }),
            pending_actions: PendingActionManager::new(),
            providers: Mutex::new(HashMap::new()),
            syncing_accounts: Mutex::new(HashSet::new()),
            active_idle_accounts: Mutex::new(HashSet::new()),
            sync_cadence: Mutex::new(HashMap::new()),
            remote_mutations: Mutex::new(HashMap::new()),
            pending_open_thread: Mutex::new(None),
            pending_compose: AtomicBool::new(false),
            exit_allowed: AtomicBool::new(false),
            exiting: AtomicBool::new(false),
            window_focused: AtomicBool::new(false),
        }
    }

    pub fn set_imap_idle_active(&self, account_id: &str, active: bool) {
        let mut set = self.active_idle_accounts.lock().unwrap();
        if active {
            set.insert(account_id.to_string());
        } else {
            set.remove(account_id);
        }
    }

    pub fn is_imap_idle_active(&self, account_id: &str) -> bool {
        self.active_idle_accounts.lock().unwrap().contains(account_id)
    }

    pub fn should_sync_folder_list(&self, account_id: &str, min_interval: Duration) -> bool {
        let map = self.sync_cadence.lock().unwrap();
        match map.get(account_id).and_then(|c| c.last_folder_list_at) {
            Some(ts) => ts.elapsed() >= min_interval,
            None => true,
        }
    }

    pub fn mark_folder_list_synced(&self, account_id: &str) {
        let mut map = self.sync_cadence.lock().unwrap();
        map.entry(account_id.to_string())
            .or_default()
            .last_folder_list_at = Some(Instant::now());
    }

    pub fn should_sync_cold_folders(&self, account_id: &str, min_interval: Duration) -> bool {
        let map = self.sync_cadence.lock().unwrap();
        match map.get(account_id).and_then(|c| c.last_cold_folders_at) {
            Some(ts) => ts.elapsed() >= min_interval,
            None => true,
        }
    }

    pub fn mark_cold_folders_synced(&self, account_id: &str) {
        let mut map = self.sync_cadence.lock().unwrap();
        map.entry(account_id.to_string())
            .or_default()
            .last_cold_folders_at = Some(Instant::now());
    }

    pub fn should_sync_contacts(&self, account_id: &str, min_interval: Duration) -> bool {
        let map = self.sync_cadence.lock().unwrap();
        match map.get(account_id).and_then(|c| c.last_contacts_at) {
            Some(ts) => ts.elapsed() >= min_interval,
            None => true,
        }
    }

    pub fn mark_contacts_synced(&self, account_id: &str) {
        let mut map = self.sync_cadence.lock().unwrap();
        map.entry(account_id.to_string())
            .or_default()
            .last_contacts_at = Some(Instant::now());
    }

    /// Marks the given `(account_id, remote_message_id)` pairs as having an in-flight
    /// remote move/delete so concurrent or stale sync responses cannot overwrite the
    /// local folder change before the server finishes applying it.
    pub fn begin_remote_mutations(
        self: &Arc<Self>,
        keys: Vec<(String, String)>,
    ) -> RemoteMutationGuard {
        let now = Instant::now();
        let mut map = self.remote_mutations.lock().unwrap();
        map.retain(|_, entry| {
            entry.in_flight > 0 || now.duration_since(entry.last_mutated_at) < Duration::from_secs(300)
        });
        for key in &keys {
            let entry = map.entry(key.clone()).or_insert(MutationEntry {
                in_flight: 0,
                last_mutated_at: now,
            });
            entry.in_flight += 1;
            entry.last_mutated_at = now;
        }
        RemoteMutationGuard {
            state: self.clone(),
            keys,
        }
    }

    fn end_remote_mutations(&self, keys: &[(String, String)]) {
        let now = Instant::now();
        let mut map = self.remote_mutations.lock().unwrap();
        for key in keys {
            if let Some(entry) = map.get_mut(key) {
                entry.in_flight = entry.in_flight.saturating_sub(1);
                entry.last_mutated_at = now;
            }
        }
    }

    /// Returns `true` if a sync batch that started at `fetch_started_at` should skip
    /// upserting `(account_id, remote_id)` because a local move/delete is currently
    /// in flight or completed after that fetch began.
    pub fn is_remote_mutation_protected(
        &self,
        account_id: &str,
        remote_id: &str,
        fetch_started_at: Instant,
    ) -> bool {
        let map = self.remote_mutations.lock().unwrap();
        map.get(&(account_id.to_string(), remote_id.to_string()))
            .map(|entry| entry.in_flight > 0 || entry.last_mutated_at >= fetch_started_at)
            .unwrap_or(false)
    }

    /// Returns all remote message IDs for `account_id` that are currently protected
    /// from being overwritten or pruned by a sync pass that started at `fetch_started_at`.
    pub fn protected_remote_ids(
        &self,
        account_id: &str,
        fetch_started_at: Instant,
    ) -> HashSet<String> {
        let map = self.remote_mutations.lock().unwrap();
        map.iter()
            .filter(|((acc, _), entry)| {
                acc == account_id
                    && (entry.in_flight > 0 || entry.last_mutated_at >= fetch_started_at)
            })
            .map(|((_, remote_id), _)| remote_id.clone())
            .collect()
    }

    pub fn try_begin_account_sync(&self, account_id: &str) -> bool {
        self.syncing_accounts
            .lock()
            .unwrap()
            .insert(account_id.to_string())
    }

    pub fn end_account_sync(&self, account_id: &str) {
        self.syncing_accounts.lock().unwrap().remove(account_id);
    }

    pub fn set_pending_open_thread(&self, account_id: String, thread_id: String) {
        *self.pending_open_thread.lock().unwrap() = Some(ThreadRef {
            account_id,
            thread_id,
        });
    }

    pub fn set_pending_compose(&self, pending: bool) {
        self.pending_compose.store(pending, Ordering::SeqCst);
    }

    pub fn take_pending_ui_events(&self) -> PendingUiEvents {
        let open_thread = self.pending_open_thread.lock().unwrap().take();
        let open_compose = self.pending_compose.swap(false, Ordering::SeqCst);
        PendingUiEvents {
            open_thread,
            open_compose,
        }
    }

    /// Returns a cached `Arc<dyn MailProvider>` per account so OAuth access tokens
    /// stay cached in memory (~1 hour) instead of hitting provider token refresh rate limits.
    pub fn provider_for(
        &self,
        account: &Account,
    ) -> anyhow::Result<Arc<dyn crate::providers::MailProvider>> {
        if let Some(existing) = self.providers.lock().unwrap().get(&account.id).cloned() {
            return Ok(existing);
        }
        let built: Arc<dyn crate::providers::MailProvider> = Arc::from(build_provider(account)?);
        let mut map = self.providers.lock().unwrap();
        Ok(map.entry(account.id.clone()).or_insert(built).clone())
    }

    pub fn evict_provider(&self, account_id: &str) {
        self.providers.lock().unwrap().remove(account_id);
    }

    pub fn evict_all_providers(&self) {
        self.providers.lock().unwrap().clear();
    }

    pub fn allow_exit(&self) {
        self.exit_allowed.store(true, Ordering::SeqCst);
    }

    pub fn is_exit_allowed(&self) -> bool {
        self.exit_allowed.load(Ordering::SeqCst)
    }

    pub fn try_begin_exit(&self) -> bool {
        !self.exiting.swap(true, Ordering::SeqCst)
    }

    pub fn set_window_focused(&self, focused: bool) {
        self.window_focused.store(focused, Ordering::SeqCst);
    }

    pub fn is_window_focused(&self) -> bool {
        self.window_focused.load(Ordering::SeqCst)
    }
}

// ---------- Settings ----------

#[tauri::command]
pub fn get_settings(state: State<'_, Arc<AppState>>) -> AppResult<AppSettings> {
    Ok(state.settings.lock().unwrap().clone())
}

#[tauri::command]
pub fn take_pending_ui_events(state: State<'_, Arc<AppState>>) -> PendingUiEvents {
    state.take_pending_ui_events()
}

#[tauri::command]
pub fn list_pending_actions(state: State<'_, Arc<AppState>>) -> Vec<PendingActionInfo> {
    state.pending_actions.list()
}

#[tauri::command]
pub fn schedule_pending_send(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    req: SendMailRequest,
    delay_seconds: u32,
) -> PendingActionInfo {
    schedule_pending_action(
        app,
        state.inner().clone(),
        PendingActionKind::Send,
        "Sending message".into(),
        Vec::new(),
        PendingActionPayload::Send(req),
        delay_seconds,
    )
}

#[tauri::command]
pub fn schedule_pending_thread_action(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    kind: PendingActionKind,
    label: String,
    threads: Vec<ThreadRef>,
    delay_seconds: Option<u32>,
) -> AppResult<PendingActionInfo> {
    if threads.is_empty() {
        return Err(AppError::Message("No threads provided".into()));
    }
    let payload = match kind {
        PendingActionKind::Archive => PendingActionPayload::Archive(threads.clone()),
        PendingActionKind::Trash => PendingActionPayload::Trash(threads.clone()),
        PendingActionKind::Send => {
            return Err(AppError::Message(
                "Use schedule_pending_send for send actions".into(),
            ));
        }
    };
    Ok(schedule_pending_action(
        app,
        state.inner().clone(),
        kind,
        label,
        threads,
        payload,
        delay_seconds.unwrap_or(5),
    ))
}

#[tauri::command]
pub fn cancel_pending_action(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    action_id: String,
) -> CancelPendingActionResult {
    let result = state.pending_actions.cancel(&action_id);
    if result.cancelled {
        emit_pending_updated(&app, &state);
    }
    result
}

#[tauri::command]
pub fn update_settings(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    settings: AppSettings,
) -> AppResult<AppSettings> {
    let sanitized = sanitize_imported_settings(settings);
    save_settings(&state.paths, &sanitized)?;
    *state.settings.lock().unwrap() = sanitized.clone();
    update_tray_mute_label(sanitized.notifications_muted);
    let _ = app.emit("settings:updated", sanitized.clone());
    Ok(sanitized)
}

#[tauri::command]
pub fn export_settings(state: State<'_, Arc<AppState>>) -> AppResult<SettingsExportBundle> {
    let settings = state.settings.lock().unwrap().clone();
    let trusted_senders = state.db.list_trusted_senders()?;
    let accounts = state
        .db
        .list_accounts()?
        .into_iter()
        .map(|acc| ExportedAccountSettings {
            email: acc.email,
            provider: acc.provider,
            display_name: acc.display_name,
            color: acc.color,
            sync_window_days: acc.sync_window_days,
            notifications_enabled: acc.notifications_enabled,
            signature: acc.signature,
            group_name: acc.group_name,
            sort_order: acc.sort_order,
        })
        .collect();

    Ok(SettingsExportBundle {
        version: 1,
        exported_at: Utc::now().timestamp(),
        settings,
        trusted_senders,
        accounts,
    })
}

fn sanitize_imported_settings(mut s: AppSettings) -> AppSettings {
    if !matches!(s.theme.as_str(), "dark" | "light" | "system") {
        s.theme = "dark".to_string();
    }
    if !matches!(s.density.as_str(), "compact" | "default" | "comfortable") {
        s.density = "default".to_string();
    }
    s.ui_scale = s.ui_scale.clamp(0.85, 1.35);
    s.ui_font_size = s.ui_font_size.clamp(12, 22);
    s.reading_font_size = s.reading_font_size.clamp(12, 24);
    s.undo_send_seconds = s.undo_send_seconds.min(30);
    s.sync_interval_secs = s.sync_interval_secs.clamp(15, 3600);
    if s.quick_sync_interval_secs > 0 {
        s.quick_sync_interval_secs = s.quick_sync_interval_secs.clamp(5, 300);
    }
    s
}

#[tauri::command]
pub fn import_settings(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    bundle: SettingsExportBundle,
) -> AppResult<SettingsImportResult> {
    let sanitized = sanitize_imported_settings(bundle.settings);
    save_settings(&state.paths, &sanitized)?;
    *state.settings.lock().unwrap() = sanitized.clone();
    update_tray_mute_label(sanitized.notifications_muted);

    let mut trusted_senders_imported = 0usize;
    for email in &bundle.trusted_senders {
        let trimmed = email.trim();
        if trimmed.contains('@') && state.db.add_trusted_sender(trimmed).is_ok() {
            trusted_senders_imported += 1;
        }
    }

    let existing_accounts = state.db.list_accounts()?;
    let existing_by_email: HashMap<String, Account> = existing_accounts
        .into_iter()
        .map(|a| (a.email.to_lowercase(), a))
        .collect();

    let mut accounts_updated = 0usize;
    let mut accounts_skipped = 0usize;
    for exported in &bundle.accounts {
        if let Some(existing) = existing_by_email.get(&exported.email.trim().to_lowercase()) {
            let req = AccountUpdateRequest {
                account_id: existing.id.clone(),
                display_name: Some(exported.display_name.clone()),
                color: Some(exported.color.clone()),
                sync_window_days: Some(exported.sync_window_days),
                notifications_enabled: Some(exported.notifications_enabled),
                signature: Some(exported.signature.clone()),
                group_name: Some(exported.group_name.clone()),
                sort_order: Some(exported.sort_order),
            };
            if state.db.update_account(&req).is_ok() {
                accounts_updated += 1;
            }
        } else {
            accounts_skipped += 1;
        }
    }

    let _ = app.emit("settings:updated", sanitized.clone());
    let _ = app.emit("mail:synced", ());

    Ok(SettingsImportResult {
        settings: sanitized,
        trusted_senders_imported,
        accounts_updated,
        accounts_skipped,
    })
}

// ---------- Accounts & OAuth ----------

#[tauri::command]
pub async fn list_accounts(state: State<'_, Arc<AppState>>) -> AppResult<Vec<Account>> {
    let db = state.db.clone();
    run_blocking(move || db.list_accounts()).await
}

#[tauri::command]
pub fn update_account(
    state: State<'_, Arc<AppState>>,
    req: AccountUpdateRequest,
) -> AppResult<Account> {
    Ok(state.db.update_account(&req)?)
}

#[tauri::command]
pub fn reorder_accounts(
    state: State<'_, Arc<AppState>>,
    account_ids: Vec<String>,
) -> AppResult<Vec<Account>> {
    Ok(state.db.reorder_accounts(&account_ids)?)
}

#[tauri::command]
pub fn delete_account(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    account_id: String,
) -> AppResult<()> {
    state.evict_provider(&account_id);
    let _ = delete_secret(&account_refresh_token_key(&account_id));
    let _ = delete_secret(&account_password_key(&account_id));
    let account_cache_dir = state
        .paths
        .attachments_cache_dir()
        .join(sanitize_path_segment(&account_id));
    let _ = fs::remove_dir_all(&account_cache_dir);
    state.db.delete_account(&account_id)?;
    let unread = state.db.total_unread_inbox().unwrap_or(0);
    update_tray_unread(&app, unread);
    let _ = app.emit("mail:synced", ());
    Ok(())
}

#[tauri::command]
pub fn get_provider_credentials_status() -> AppResult<Vec<ProviderCredentialsStatus>> {
    let providers = [
        ProviderKind::Zoho,
        ProviderKind::Google,
        ProviderKind::Microsoft365,
    ];
    let mut out = Vec::new();
    for prov in providers {
        let cid = get_secret(&provider_client_id_key(prov.as_str())).unwrap_or(None);
        let csec = get_secret(&provider_client_secret_key(prov.as_str())).unwrap_or(None);
        let configured = cid.as_deref().is_some_and(|s| !s.is_empty())
            && csec.as_deref().is_some_and(|s| !s.is_empty());
        let preview = cid.map(|s| {
            if s.len() > 10 {
                format!("{}…{}", &s[..6], &s[s.len() - 4..])
            } else {
                s
            }
        });
        out.push(ProviderCredentialsStatus {
            provider: prov,
            configured,
            client_id_preview: preview,
        });
    }
    Ok(out)
}

#[tauri::command]
pub fn save_provider_credentials(
    state: State<'_, Arc<AppState>>,
    input: ProviderCredentialsInput,
) -> AppResult<ProviderCredentialsStatus> {
    let cid = input.client_id.trim();
    let csec = input.client_secret.trim();
    if cid.is_empty() || csec.is_empty() {
        return Err(AppError::Message(
            "Client ID and Client Secret are required".to_string(),
        ));
    }
    set_secret(&provider_client_id_key(input.provider.as_str()), cid)?;
    set_secret(&provider_client_secret_key(input.provider.as_str()), csec)?;
    state.evict_all_providers();
    let preview = if cid.len() > 10 {
        format!("{}…{}", &cid[..6], &cid[cid.len() - 4..])
    } else {
        cid.to_string()
    };
    Ok(ProviderCredentialsStatus {
        provider: input.provider,
        configured: true,
        client_id_preview: Some(preview),
    })
}

#[tauri::command]
pub async fn connect_zoho_account(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    req: ZohoConnectRequest,
) -> AppResult<Account> {
    let dc = req.dc.trim().trim_start_matches('.').to_lowercase();
    let dc = if dc.is_empty() {
        "com".to_string()
    } else {
        dc
    };

    let client_id = get_secret(&provider_client_id_key("zoho"))?
        .ok_or_else(|| AppError::Message("Save your Zoho Client ID & Secret first".into()))?;
    let client_secret = get_secret(&provider_client_secret_key("zoho"))?
        .ok_or_else(|| AppError::Message("Save your Zoho Client ID & Secret first".into()))?;

    let tokens = if let Some(code) = req
        .self_client_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        exchange_code(&dc, &client_id, &client_secret, code, None).await?
    } else {
        let pkce = PkcePair::generate();
        let auth_url = authorize_url(&dc, &client_id, OAUTH_REDIRECT_URI, &pkce.state);
        let code = run_browser_oauth_flow(&auth_url, &pkce.state).await?;
        exchange_code(
            &dc,
            &client_id,
            &client_secret,
            &code,
            Some(OAUTH_REDIRECT_URI),
        )
        .await?
    };

    let zoho_accounts = fetch_accounts(&dc, &tokens.access_token).await?;
    let primary = zoho_accounts
        .into_iter()
        .next()
        .ok_or_else(|| AppError::Message("No Zoho Mail accounts found on this login".into()))?;
    let email = primary
        .email()
        .ok_or_else(|| AppError::Message("Zoho account missing primary email address".into()))?
        .to_string();
    let display_name = primary
        .display_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| email.clone());

    let palette = [
        "#0070f3", "#10b981", "#f59e0b", "#ec4899", "#8b5cf6", "#06b6d4",
    ];
    let existing_count = state.db.list_accounts().map(|v| v.len()).unwrap_or(0);
    let color = req
        .color
        .filter(|c| !c.trim().is_empty())
        .unwrap_or_else(|| palette[existing_count % palette.len()].to_string());

    let account = state.db.upsert_account(&Account {
        id: Uuid::new_v4().to_string(),
        provider: ProviderKind::Zoho,
        email,
        display_name,
        color,
        remote_account_id: primary.account_id,
        dc: Some(dc),
        provider_config: None,
        sync_window_days: 90,
        notifications_enabled: true,
        signature: String::new(),
        group_name: String::new(),
        sort_order: 0,
        last_synced_at: None,
        created_at: Utc::now().timestamp(),
    })?;

    set_secret(
        &account_refresh_token_key(&account.id),
        &tokens.refresh_token,
    )?;

    spawn_initial_sync(app, state.inner().clone(), account.clone());
    Ok(account)
}

fn next_account_color(state: &Arc<AppState>, requested: Option<String>) -> String {
    let palette = [
        "#0070f3", "#10b981", "#f59e0b", "#ec4899", "#8b5cf6", "#06b6d4",
    ];
    let existing_count = state.db.list_accounts().map(|v| v.len()).unwrap_or(0);
    requested
        .filter(|c| !c.trim().is_empty())
        .unwrap_or_else(|| palette[existing_count % palette.len()].to_string())
}

fn spawn_initial_sync(app: AppHandle, st: Arc<AppState>, account: Account) {
    st.evict_provider(&account.id);
    tauri::async_runtime::spawn(async move {
        if let Err(err) = sync_account(&app, &st, &account).await {
            warn!("Initial sync failed for {}: {err}", account.email);
        }
        let unread = st.db.total_unread_inbox().unwrap_or(0);
        update_tray_unread(&app, unread);
        let _ = app.emit("mail:synced", ());
    });
}

#[tauri::command]
pub async fn connect_google_account(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    req: GoogleConnectRequest,
) -> AppResult<Account> {
    let client_id = get_secret(&provider_client_id_key("google"))?
        .ok_or_else(|| AppError::Message("Save your Google Client ID & Secret first".into()))?;
    let client_secret = get_secret(&provider_client_secret_key("google"))?
        .ok_or_else(|| AppError::Message("Save your Google Client ID & Secret first".into()))?;

    let pkce = PkcePair::generate();
    let auth_url =
        google_provider::authorize_url(&client_id, OAUTH_REDIRECT_URI, &pkce.state, &pkce.challenge);
    let code = run_browser_oauth_flow(&auth_url, &pkce.state).await?;
    let tokens = google_provider::exchange_code(
        &client_id,
        &client_secret,
        &code,
        OAUTH_REDIRECT_URI,
        &pkce.verifier,
    )
    .await?;

    let profile = google_provider::fetch_profile(&tokens.access_token).await?;
    let color = next_account_color(state.inner(), req.color);

    let account = state.db.upsert_account(&Account {
        id: Uuid::new_v4().to_string(),
        provider: ProviderKind::Google,
        email: profile.email.clone(),
        display_name: if profile.display_name.trim().is_empty() {
            profile.email.clone()
        } else {
            profile.display_name
        },
        color,
        remote_account_id: profile.email,
        dc: None,
        provider_config: None,
        sync_window_days: 90,
        notifications_enabled: true,
        signature: String::new(),
        group_name: String::new(),
        sort_order: 0,
        last_synced_at: None,
        created_at: Utc::now().timestamp(),
    })?;

    set_secret(
        &account_refresh_token_key(&account.id),
        &tokens.refresh_token,
    )?;

    spawn_initial_sync(app, state.inner().clone(), account.clone());
    Ok(account)
}

#[tauri::command]
pub async fn connect_microsoft_account(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    req: MicrosoftConnectRequest,
) -> AppResult<Account> {
    let client_id = get_secret(&provider_client_id_key("microsoft365"))?.ok_or_else(|| {
        AppError::Message("Save your Microsoft 365 Client ID & Secret first".into())
    })?;
    let client_secret =
        get_secret(&provider_client_secret_key("microsoft365"))?.ok_or_else(|| {
            AppError::Message("Save your Microsoft 365 Client ID & Secret first".into())
        })?;

    let tenant = req
        .tenant
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("common")
        .to_string();

    let pkce = PkcePair::generate();
    let auth_url = ms_provider::authorize_url(
        &tenant,
        &client_id,
        OAUTH_REDIRECT_URI,
        &pkce.state,
        &pkce.challenge,
    );
    let code = run_browser_oauth_flow(&auth_url, &pkce.state).await?;
    let tokens = ms_provider::exchange_code(
        &tenant,
        &client_id,
        &client_secret,
        &code,
        OAUTH_REDIRECT_URI,
        &pkce.verifier,
    )
    .await?;

    let profile = ms_provider::fetch_profile(&tokens.access_token).await?;
    let color = next_account_color(state.inner(), req.color);

    let account = state.db.upsert_account(&Account {
        id: Uuid::new_v4().to_string(),
        provider: ProviderKind::Microsoft365,
        email: profile.email.clone(),
        display_name: if profile.display_name.trim().is_empty() {
            profile.email.clone()
        } else {
            profile.display_name
        },
        color,
        remote_account_id: profile.id,
        dc: Some(tenant),
        provider_config: None,
        sync_window_days: 90,
        notifications_enabled: true,
        signature: String::new(),
        group_name: String::new(),
        sort_order: 0,
        last_synced_at: None,
        created_at: Utc::now().timestamp(),
    })?;

    set_secret(
        &account_refresh_token_key(&account.id),
        &tokens.refresh_token,
    )?;

    spawn_initial_sync(app, state.inner().clone(), account.clone());
    Ok(account)
}

#[tauri::command]
pub async fn connect_imap_account(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    req: ImapConnectRequest,
) -> AppResult<Account> {
    let email = req.email.trim().to_string();
    if email.is_empty() || req.password.is_empty() {
        return Err(AppError::Message("Email and password are required".into()));
    }

    let provider = ImapProvider::new(req.config.clone(), req.password.clone());
    provider.test_connection().await?;

    let cfg_json = serde_json::to_string(&req.config)?;
    let color = next_account_color(state.inner(), req.color);
    let display_name = req
        .display_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| email.clone());

    let account = state.db.upsert_account(&Account {
        id: Uuid::new_v4().to_string(),
        provider: ProviderKind::Imap,
        email: email.clone(),
        display_name,
        color,
        remote_account_id: email,
        dc: req.config.preset.clone(),
        provider_config: Some(cfg_json),
        sync_window_days: 90,
        notifications_enabled: true,
        signature: String::new(),
        group_name: String::new(),
        sort_order: 0,
        last_synced_at: None,
        created_at: Utc::now().timestamp(),
    })?;

    set_secret(&account_password_key(&account.id), &req.password)?;
    spawn_initial_sync(app, state.inner().clone(), account.clone());
    Ok(account)
}

#[tauri::command]
pub async fn connect_ews_account(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    req: EwsConnectRequest,
) -> AppResult<Account> {
    let email = req.email.trim().to_string();
    if email.is_empty() || req.password.is_empty() || req.config.endpoint_url.trim().is_empty() {
        return Err(AppError::Message(
            "EWS Endpoint URL, email, and password are required".into(),
        ));
    }

    let mut config = req.config.clone();
    config.endpoint_url =
        crate::providers::ews::normalize_ews_endpoint_url(&config.endpoint_url);
    let provider = EwsProvider::new(config.clone(), req.password.clone())?;
    provider.test_connection().await?;

    let cfg_json = serde_json::to_string(&config)?;
    let color = next_account_color(state.inner(), req.color);
    let display_name = req
        .display_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| email.clone());

    let account = state.db.upsert_account(&Account {
        id: Uuid::new_v4().to_string(),
        provider: ProviderKind::ExchangeEws,
        email: email.clone(),
        display_name,
        color,
        remote_account_id: email,
        dc: None,
        provider_config: Some(cfg_json),
        sync_window_days: 90,
        notifications_enabled: true,
        signature: String::new(),
        group_name: String::new(),
        sort_order: 0,
        last_synced_at: None,
        created_at: Utc::now().timestamp(),
    })?;

    set_secret(&account_password_key(&account.id), &req.password)?;
    spawn_initial_sync(app, state.inner().clone(), account.clone());
    Ok(account)
}

// ---------- Sync ----------

#[tauri::command]
pub async fn get_sync_status(state: State<'_, Arc<AppState>>) -> AppResult<SyncStatus> {
    let st = state.inner().clone();
    run_blocking(move || {
        let mut status = st.sync_status.lock().unwrap().clone();
        status.unread_total = st.db.total_unread_inbox().unwrap_or(status.unread_total);
        Ok(status)
    })
    .await
}

#[tauri::command]
pub async fn trigger_sync(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    account_id: Option<String>,
) -> AppResult<()> {
    let st = state.inner().clone();
    if let Some(id) = account_id {
        if let Some(acc) = st.db.get_account(&id)? {
            sync_account(&app, &st, &acc).await?;
            let unread = st.db.total_unread_inbox().unwrap_or(0);
            update_tray_unread(&app, unread);
            let _ = app.emit("mail:synced", ());
        }
    } else {
        sync_all_accounts_forced(app, st).await;
    }
    Ok(())
}

// ---------- Folders, Threads & Messages ----------

#[tauri::command]
pub async fn list_folders(
    state: State<'_, Arc<AppState>>,
    account_id: Option<String>,
) -> AppResult<Vec<Folder>> {
    let db = state.db.clone();
    run_blocking(move || db.list_folders(account_id.as_deref())).await
}

#[tauri::command]
pub async fn create_folder(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    account_id: String,
    name: String,
) -> AppResult<Folder> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::Message("Folder name cannot be empty".into()));
    }
    let account = state
        .db
        .get_account(&account_id)?
        .ok_or_else(|| AppError::Message("Account not found".into()))?;
    let provider = state.provider_for(&account)?;
    let remote = provider.create_folder(trimmed).await?;
    let id = state.db.upsert_folder(&crate::db::UpsertFolder {
        account_id: account.id.clone(),
        remote_id: remote.remote_id,
        name: remote.name,
        role: "custom".to_string(),
        sort_order: remote.sort_order,
    })?;
    let folder = state
        .db
        .get_folder(&id)?
        .ok_or_else(|| AppError::Message("Created folder missing".into()))?;
    let _ = app.emit("mail:synced", ());
    Ok(folder)
}

#[tauri::command]
pub async fn rename_folder(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    folder_id: String,
    new_name: String,
) -> AppResult<Folder> {
    let trimmed = new_name.trim();
    if trimmed.is_empty() {
        return Err(AppError::Message("Folder name cannot be empty".into()));
    }
    let folder = state
        .db
        .get_folder(&folder_id)?
        .ok_or_else(|| AppError::Message("Folder not found".into()))?;
    if folder.role != "custom" {
        return Err(AppError::Message(
            "Only custom folders can be renamed".into(),
        ));
    }
    let account = state
        .db
        .get_account(&folder.account_id)?
        .ok_or_else(|| AppError::Message("Account not found".into()))?;
    let provider = state.provider_for(&account)?;
    let new_remote_id = provider.rename_folder(&folder.remote_id, trimmed).await?;
    state
        .db
        .rename_folder(&folder.id, trimmed, new_remote_id.as_deref())?;
    let updated = state
        .db
        .get_folder(&folder.id)?
        .ok_or_else(|| AppError::Message("Renamed folder missing".into()))?;
    let _ = app.emit("mail:synced", ());
    Ok(updated)
}

#[tauri::command]
pub async fn delete_folder(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    folder_id: String,
) -> AppResult<()> {
    let folder = state
        .db
        .get_folder(&folder_id)?
        .ok_or_else(|| AppError::Message("Folder not found".into()))?;
    if folder.role != "custom" {
        return Err(AppError::Message(
            "Only custom folders can be deleted".into(),
        ));
    }
    let account = state
        .db
        .get_account(&folder.account_id)?
        .ok_or_else(|| AppError::Message("Account not found".into()))?;
    let provider = state.provider_for(&account)?;
    provider.delete_folder(&folder.remote_id).await?;
    state.db.delete_folder(&folder.id)?;
    let unread = state.db.total_unread_inbox().unwrap_or(0);
    update_tray_unread(&app, unread);
    let _ = app.emit("mail:synced", ());
    Ok(())
}

#[tauri::command]
pub async fn list_threads(
    state: State<'_, Arc<AppState>>,
    account_id: Option<String>,
    folder_id: Option<String>,
    folder_role: Option<String>,
    starred_only: bool,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<ThreadSummary>> {
    let st = state.inner().clone();
    run_blocking(move || {
        let threaded = st.settings.lock().unwrap().threaded_view;
        st.db.list_threads(
            account_id.as_deref(),
            folder_id.as_deref(),
            folder_role.as_deref(),
            starred_only,
            threaded,
            limit,
            offset,
        )
    })
    .await
}

#[tauri::command]
pub async fn load_more_messages(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    account_id: Option<String>,
    folder_id: Option<String>,
    folder_role: Option<String>,
) -> AppResult<usize> {
    let folders = state.db.list_folders(account_id.as_deref())?;
    let targets: Vec<Folder> = folders
        .into_iter()
        .filter(|f| {
            if let Some(ref fid) = folder_id {
                &f.id == fid
            } else if let Some(ref role) = folder_role {
                f.role.eq_ignore_ascii_case(role)
            } else {
                f.role == "inbox"
            }
        })
        .collect();

    let mut total_added = 0usize;
    for folder in targets {
        let Some(account) = state.db.get_account(&folder.account_id)? else {
            continue;
        };
        let Ok(provider) = state.provider_for(&account) else {
            continue;
        };

        let existing = state
            .db
            .count_folder_messages(&account.id, &folder.id)
            .unwrap_or(0);
        let start = existing + 1; // 1-indexed
        let page_size = 100usize;

        match provider
            .list_messages(&folder.remote_id, start, page_size)
            .await
        {
            Ok(batch) => {
                for msg in batch {
                    if let Ok((_, is_new)) = state.db.upsert_message(&crate::db::UpsertMessage {
                        account_id: account.id.clone(),
                        folder_id: folder.id.clone(),
                        remote_id: msg.remote_id,
                        remote_folder_id: msg.remote_folder_id,
                        thread_id: msg.thread_id,
                        subject: msg.subject,
                        from_name: msg.from_name,
                        from_email: msg.from_email,
                        to_addrs: msg.to_addrs,
                        cc_addrs: msg.cc_addrs,
                        received_at: msg.received_at,
                        unread: msg.unread,
                        starred: msg.starred,
                        has_attachments: msg.has_attachments,
                        snippet: msg.snippet,
                        body_html: None,
                        body_text: None,
                    }) {
                        if is_new {
                            total_added += 1;
                        }
                    }
                }
            }
            Err(err) => {
                warn!(
                    "load_more_messages failed for {} folder {} (start={}): {err}",
                    account.email, folder.name, start
                );
            }
        }
    }

    if total_added > 0 {
        let unread = state.db.total_unread_inbox().unwrap_or(0);
        update_tray_unread(&app, unread);
        let _ = app.emit("mail:synced", ());
    }
    Ok(total_added)
}

#[tauri::command]
pub async fn search_threads(
    state: State<'_, Arc<AppState>>,
    req: SearchQuery,
) -> AppResult<Vec<ThreadSummary>> {
    let db = state.db.clone();
    run_blocking(move || db.search_threads(&req)).await
}

#[tauri::command]
pub async fn search_remote_messages(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    req: SearchQuery,
) -> AppResult<usize> {
    let trimmed = req.query.trim().to_string();
    if trimmed.is_empty() {
        return Ok(0);
    }

    let accounts: Vec<Account> = if let Some(ref acc_id) = req.account_id {
        state.db.get_account(acc_id)?.into_iter().collect()
    } else {
        state.db.list_accounts()?
    };

    if accounts.is_empty() {
        return Ok(0);
    }

    let limit = req.limit.unwrap_or(50).clamp(1, 100) as usize;
    let sem = Arc::new(tokio::sync::Semaphore::new(5));
    let mut join_set = tokio::task::JoinSet::new();

    for account in accounts {
        let sem = sem.clone();
        let state_ref = state.inner().clone();
        let query = trimmed.clone();
        join_set.spawn(async move {
            let _permit = sem.acquire_owned().await.ok()?;
            let provider = state_ref.provider_for(&account).ok()?;
            let folders = state_ref
                .db
                .list_folders(Some(&account.id))
                .unwrap_or_default();
            let fallback_folder_id = folders
                .iter()
                .find(|f| f.role == "archive")
                .or_else(|| folders.iter().find(|f| f.role == "inbox"))
                .or_else(|| folders.first())
                .map(|f| f.id.clone())?;

            let summaries = match provider.search_messages(&query, limit).await {
                Ok(list) => list,
                Err(err) => {
                    warn!(
                        "search_remote_messages failed for {} (query={query}): {err}",
                        account.email
                    );
                    return Some(0usize);
                }
            };

            let mut added = 0usize;
            for msg in summaries {
                let local_folder_id = folders
                    .iter()
                    .find(|f| {
                        !msg.remote_folder_id.is_empty()
                            && (f.remote_id == msg.remote_folder_id
                                || f.role.eq_ignore_ascii_case(&msg.remote_folder_id))
                    })
                    .map(|f| f.id.clone())
                    .unwrap_or_else(|| fallback_folder_id.clone());

                if let Ok((_, is_new)) = state_ref.db.upsert_message(&crate::db::UpsertMessage {
                    account_id: account.id.clone(),
                    folder_id: local_folder_id,
                    remote_id: msg.remote_id,
                    remote_folder_id: msg.remote_folder_id,
                    thread_id: msg.thread_id,
                    subject: msg.subject,
                    from_name: msg.from_name,
                    from_email: msg.from_email,
                    to_addrs: msg.to_addrs,
                    cc_addrs: msg.cc_addrs,
                    received_at: msg.received_at,
                    unread: msg.unread,
                    starred: msg.starred,
                    has_attachments: msg.has_attachments,
                    snippet: msg.snippet,
                    body_html: None,
                    body_text: None,
                }) {
                    if is_new {
                        added += 1;
                    }
                }
            }
            Some(added)
        });
    }

    let mut total_added = 0usize;
    while let Some(res) = join_set.join_next().await {
        if let Ok(Some(count)) = res {
            total_added += count;
        }
    }

    if total_added > 0 {
        let unread = state.db.total_unread_inbox().unwrap_or(0);
        update_tray_unread(&app, unread);
        let _ = app.emit("mail:synced", ());
    }
    Ok(total_added)
}

#[tauri::command]
pub async fn get_thread_messages(
    state: State<'_, Arc<AppState>>,
    account_id: String,
    thread_id: String,
) -> AppResult<Vec<MessageDetail>> {
    let mut messages = state.db.get_thread_messages(&account_id, &thread_id)?;
    let account_opt = state.db.get_account(&account_id)?;
    let is_zoho = account_opt
        .as_ref()
        .is_some_and(|a| a.provider == ProviderKind::Zoho);
    let is_ews = account_opt
        .as_ref()
        .is_some_and(|a| a.provider == ProviderKind::ExchangeEws);
    let missing_indices: Vec<usize> = messages
        .iter()
        .enumerate()
        .filter(|(_, m)| {
            !m.remote_id.starts_with("local-draft:")
                && ((m.body_html.is_none() && m.body_text.is_none())
                    || (is_zoho
                        && m.body_html.as_deref().is_some_and(|h| {
                            h.contains("/mail/ImageDisplay") || h.contains("/zm/ImageDisplay")
                        }))
                    || (is_ews
                        && (m
                            .body_html
                            .as_deref()
                            .is_some_and(|h| h.to_ascii_lowercase().contains("cid:"))
                            || (m.to_addrs.is_empty()
                                && m.cc_addrs.is_empty()
                                && m.bcc_addrs.is_empty()))))
        })
        .map(|(i, _)| i)
        .collect();

    if !missing_indices.is_empty() {
        if let Some(account) = account_opt {
            if let Ok(provider) = state.provider_for(&account) {
                let mut join_set = tokio::task::JoinSet::new();

                for idx in missing_indices {
                    let p = provider.clone();
                    let local_id = messages[idx].id.clone();
                    let remote_folder_id = messages[idx].remote_folder_id.clone();
                    let remote_id = messages[idx].remote_id.clone();
                    join_set.spawn(async move {
                        let res = p
                            .fetch_message_body(&local_id, &remote_folder_id, &remote_id)
                            .await;
                        (idx, local_id, res)
                    });
                }

                while let Some(joined) = join_set.join_next().await {
                    if let Ok((idx, local_id, Ok(body))) = joined {
                        let snippet = body
                            .body_text
                            .as_deref()
                            .map(|t| t.chars().take(180).collect::<String>())
                            .unwrap_or_default();
                        let _ = state.db.update_message_body(
                            &local_id,
                            body.body_html.as_deref(),
                            body.body_text.as_deref(),
                            &snippet,
                            body.to_addrs.as_deref(),
                            body.cc_addrs.as_deref(),
                            body.bcc_addrs.as_deref(),
                        );
                        let _ = state
                            .db
                            .replace_message_attachments(&local_id, &body.attachments);
                        messages[idx].body_html = body.body_html;
                        messages[idx].body_text = body.body_text;
                        messages[idx].attachments = body.attachments;
                        if let Some(to) = body.to_addrs.filter(|s| !s.is_empty()) {
                            messages[idx].to_addrs = to;
                        }
                        if let Some(cc) = body.cc_addrs.filter(|s| !s.is_empty()) {
                            messages[idx].cc_addrs = cc;
                        }
                        if let Some(bcc) = body.bcc_addrs.filter(|s| !s.is_empty()) {
                            messages[idx].bcc_addrs = bcc;
                        }
                    }
                }
            }
        }
    }
    Ok(messages)
}

#[tauri::command]
pub async fn set_thread_unread(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    account_id: String,
    thread_id: String,
    unread: bool,
) -> AppResult<()> {
    let msgs = state.db.get_thread_messages(&account_id, &thread_id)?;
    state.db.set_thread_unread(&account_id, &thread_id, unread)?;
    let unread_total = state.db.total_unread_inbox().unwrap_or(0);
    update_tray_unread(&app, unread_total);

    if let Some(account) = state.db.get_account(&account_id)? {
        if let Ok(provider) = state.provider_for(&account) {
            for m in msgs {
                if let Err(err) = provider.set_unread(&m.remote_id, unread).await {
                    warn!("Remote set_unread failed for {}: {err}", m.remote_id);
                }
            }
        }
    }
    let _ = app.emit("mail:synced", ());
    Ok(())
}

#[tauri::command]
pub async fn set_thread_starred(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    account_id: String,
    thread_id: String,
    starred: bool,
) -> AppResult<()> {
    let msgs = state.db.get_thread_messages(&account_id, &thread_id)?;
    state
        .db
        .set_thread_starred(&account_id, &thread_id, starred)?;

    if let Some(account) = state.db.get_account(&account_id)? {
        if let Ok(provider) = state.provider_for(&account) {
            for m in msgs {
                if let Err(err) = provider.set_starred(&m.remote_id, starred).await {
                    warn!("Remote set_starred failed for {}: {err}", m.remote_id);
                }
            }
        }
    }
    let _ = app.emit("mail:synced", ());
    Ok(())
}

#[tauri::command]
pub async fn archive_thread(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    account_id: String,
    thread_id: String,
) -> AppResult<()> {
    let msgs = state.db.get_thread_messages(&account_id, &thread_id)?;
    let archive = state
        .db
        .find_folder_by_role(&account_id, "archive")?
        .ok_or_else(|| AppError::Message("No Archive folder found for this account".into()))?;

    let guarded_keys: Vec<(String, String)> = msgs
        .iter()
        .filter(|m| !m.remote_id.starts_with("local-draft:"))
        .map(|m| (account_id.clone(), m.remote_id.clone()))
        .collect();
    let _mutation_guard = state.inner().begin_remote_mutations(guarded_keys);

    state
        .db
        .move_thread_to_folder(&account_id, &thread_id, &archive.id, &archive.remote_id)?;
    let unread_total = state.db.total_unread_inbox().unwrap_or(0);
    update_tray_unread(&app, unread_total);

    if let Some(account) = state.db.get_account(&account_id)? {
        if let Ok(provider) = state.provider_for(&account) {
            for m in msgs {
                if !m.remote_id.starts_with("local-draft:") {
                    if let Err(err) = provider.move_message(&m.remote_id, &archive.remote_id).await
                    {
                        warn!("Remote archive failed for {}: {err}", m.remote_id);
                        let _ = state.db.enqueue_remote_op(
                            &account_id,
                            "move",
                            &m.remote_id,
                            &archive.remote_id,
                            false,
                        );
                    }
                }
            }
        }
    }
    let _ = app.emit("mail:synced", ());
    Ok(())
}

#[tauri::command]
pub async fn move_thread(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    account_id: String,
    thread_id: String,
    dest_folder_id: String,
) -> AppResult<()> {
    if thread_id.starts_with("local-draft:") {
        return Err(AppError::Message(
            "Local drafts cannot be moved to another folder".into(),
        ));
    }
    let dest = state
        .db
        .get_folder(&dest_folder_id)?
        .ok_or_else(|| AppError::Message("Destination folder not found".into()))?;
    if dest.account_id != account_id {
        return Err(AppError::Message(
            "Cannot move thread into a folder belonging to another account".into(),
        ));
    }
    let msgs = state.db.get_thread_messages(&account_id, &thread_id)?;
    let guarded_keys: Vec<(String, String)> = msgs
        .iter()
        .filter(|m| !m.remote_id.starts_with("local-draft:"))
        .map(|m| (account_id.clone(), m.remote_id.clone()))
        .collect();
    let mutation_guard = state.inner().begin_remote_mutations(guarded_keys);

    state
        .db
        .move_thread_to_folder(&account_id, &thread_id, &dest.id, &dest.remote_id)?;
    let unread_total = state.db.total_unread_inbox().unwrap_or(0);
    update_tray_unread(&app, unread_total);
    let _ = app.emit("mail:synced", ());

    let st_bg = state.inner().clone();
    let dest_remote_id = dest.remote_id.clone();
    tauri::async_runtime::spawn(async move {
        let _mutation_guard = mutation_guard;
        if let Ok(Some(account)) = st_bg.db.get_account(&account_id) {
            if let Ok(provider) = st_bg.provider_for(&account) {
                for m in msgs {
                    if !m.remote_id.starts_with("local-draft:") {
                        if let Err(err) = provider.move_message(&m.remote_id, &dest_remote_id).await
                        {
                            warn!("Remote move_thread failed for {}: {err}", m.remote_id);
                            let _ = st_bg.db.enqueue_remote_op(
                                &account_id,
                                "move",
                                &m.remote_id,
                                &dest_remote_id,
                                false,
                            );
                        }
                    }
                }
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn mark_thread_spam(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    account_id: String,
    thread_id: String,
) -> AppResult<()> {
    let spam = state
        .db
        .find_folder_by_role(&account_id, "spam")?
        .ok_or_else(|| AppError::Message("No Spam/Junk folder found for this account".into()))?;
    move_thread(app, state, account_id, thread_id, spam.id).await
}

#[tauri::command]
pub async fn delete_thread_permanently(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    account_id: String,
    thread_id: String,
) -> AppResult<()> {
    if let Some(draft_id) = thread_id.strip_prefix("local-draft:") {
        state.db.delete_local_draft(draft_id)?;
        let _ = app.emit("mail:synced", ());
        return Ok(());
    }
    let msgs = state.db.get_thread_messages(&account_id, &thread_id)?;
    let guarded_keys: Vec<(String, String)> = msgs
        .iter()
        .filter(|m| !m.remote_id.starts_with("local-draft:"))
        .map(|m| (account_id.clone(), m.remote_id.clone()))
        .collect();
    let mutation_guard = state.inner().begin_remote_mutations(guarded_keys);

    state.db.delete_thread_local(&account_id, &thread_id)?;
    let unread_total = state.db.total_unread_inbox().unwrap_or(0);
    update_tray_unread(&app, unread_total);
    let _ = app.emit("mail:synced", ());

    let st_bg = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        let _mutation_guard = mutation_guard;
        if let Ok(Some(account)) = st_bg.db.get_account(&account_id) {
            if let Ok(provider) = st_bg.provider_for(&account) {
                for m in msgs {
                    if !m.remote_id.starts_with("local-draft:") {
                        if let Err(err) = provider
                            .delete_message(&m.remote_folder_id, &m.remote_id)
                            .await
                        {
                            warn!("Remote permanent delete failed for {}: {err}", m.remote_id);
                            let _ = st_bg.db.enqueue_remote_op(
                                &account_id,
                                "delete",
                                &m.remote_id,
                                &m.remote_folder_id,
                                false,
                            );
                        }
                    }
                }
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn empty_folder(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    account_id: Option<String>,
    folder_id: Option<String>,
    folder_role: Option<String>,
) -> AppResult<usize> {
    let target_folders: Vec<Folder> = if let Some(fid) = folder_id {
        state.db.get_folder(&fid)?.into_iter().collect()
    } else if let Some(role) = folder_role {
        if !matches!(role.as_str(), "trash" | "spam") {
            return Err(AppError::Message(
                "Only Trash or Spam folders can be emptied".into(),
            ));
        }
        state
            .db
            .list_folders(account_id.as_deref())?
            .into_iter()
            .filter(|f| f.role == role)
            .collect()
    } else {
        return Err(AppError::Message(
            "Specify folderId or folderRole to empty".into(),
        ));
    };

    let mut all_remote: Vec<(String, String, String)> = Vec::new();
    for folder in &target_folders {
        if !matches!(folder.role.as_str(), "trash" | "spam") {
            return Err(AppError::Message(format!(
                "Refusing to empty non-Trash/Spam folder '{}'",
                folder.name
            )));
        }
        let removed = state.db.empty_folder_local(&folder.id)?;
        all_remote.extend(removed);
    }

    let count = all_remote.len();
    let guarded_keys: Vec<(String, String)> = all_remote
        .iter()
        .map(|(acc_id, _, rm_id)| (acc_id.clone(), rm_id.clone()))
        .collect();
    let mutation_guard = state.inner().begin_remote_mutations(guarded_keys);

    let unread_total = state.db.total_unread_inbox().unwrap_or(0);
    update_tray_unread(&app, unread_total);
    let _ = app.emit("mail:synced", ());

    let st_bg = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        let _mutation_guard = mutation_guard;
        let mut by_account: HashMap<String, Vec<(String, String)>> = HashMap::new();
        for (acc_id, rf_id, rm_id) in all_remote {
            by_account.entry(acc_id).or_default().push((rf_id, rm_id));
        }
        for (acc_id, items) in by_account {
            if let Ok(Some(account)) = st_bg.db.get_account(&acc_id) {
                if let Ok(provider) = st_bg.provider_for(&account) {
                    for (rf_id, rm_id) in items {
                        if let Err(err) = provider.delete_message(&rf_id, &rm_id).await {
                            warn!("Remote empty_folder delete failed for {rm_id}: {err}");
                            let _ = st_bg.db.enqueue_remote_op(
                                &acc_id,
                                "delete",
                                &rm_id,
                                &rf_id,
                                false,
                            );
                        }
                    }
                }
            }
        }
    });

    Ok(count)
}

#[tauri::command]
pub async fn trash_thread(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    account_id: String,
    thread_id: String,
) -> AppResult<()> {
    if let Some(draft_id) = thread_id.strip_prefix("local-draft:") {
        state.db.delete_local_draft(draft_id)?;
        let _ = app.emit("mail:synced", ());
        return Ok(());
    }
    let msgs = state.db.get_thread_messages(&account_id, &thread_id)?;
    let trash = state.db.find_folder_by_role(&account_id, "trash")?;
    let guarded_keys: Vec<(String, String)> = msgs
        .iter()
        .filter(|m| !m.remote_id.starts_with("local-draft:"))
        .map(|m| (account_id.clone(), m.remote_id.clone()))
        .collect();
    let _mutation_guard = state.inner().begin_remote_mutations(guarded_keys);

    if let Some(trash_folder) = trash {
        state.db.move_thread_to_folder(
            &account_id,
            &thread_id,
            &trash_folder.id,
            &trash_folder.remote_id,
        )?;
        if let Some(account) = state.db.get_account(&account_id)? {
            if let Ok(provider) = state.provider_for(&account) {
                for m in msgs {
                    if let Some(draft_id) = m.remote_id.strip_prefix("local-draft:") {
                        let _ = state.db.delete_local_draft(draft_id);
                    } else if let Err(err) = provider
                        .move_message(&m.remote_id, &trash_folder.remote_id)
                        .await
                    {
                        warn!("Remote trash failed for {}: {err}", m.remote_id);
                        let _ = state.db.enqueue_remote_op(
                            &account_id,
                            "move",
                            &m.remote_id,
                            &trash_folder.remote_id,
                            false,
                        );
                    }
                }
            }
        }
    } else {
        state.db.delete_thread_local(&account_id, &thread_id)?;
        if let Some(account) = state.db.get_account(&account_id)? {
            if let Ok(provider) = state.provider_for(&account) {
                for m in msgs {
                    if let Some(draft_id) = m.remote_id.strip_prefix("local-draft:") {
                        let _ = state.db.delete_local_draft(draft_id);
                    } else if let Err(err) = provider
                        .delete_message(&m.remote_folder_id, &m.remote_id)
                        .await
                    {
                        warn!("Remote delete failed for {}: {err}", m.remote_id);
                        let _ = state.db.enqueue_remote_op(
                            &account_id,
                            "delete",
                            &m.remote_id,
                            &m.remote_folder_id,
                            false,
                        );
                    }
                }
            }
        }
    }

    let unread_total = state.db.total_unread_inbox().unwrap_or(0);
    update_tray_unread(&app, unread_total);
    let _ = app.emit("mail:synced", ());
    Ok(())
}

#[tauri::command]
pub async fn bulk_thread_action(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    threads: Vec<ThreadRef>,
    action: BulkThreadAction,
) -> AppResult<usize> {
    bulk_thread_action_inner(&app, state.inner(), threads, action, false).await
}

pub(crate) async fn bulk_thread_action_inner(
    app: &AppHandle,
    state: &Arc<AppState>,
    threads: Vec<ThreadRef>,
    action: BulkThreadAction,
    wait_for_remote: bool,
) -> AppResult<usize> {
    if threads.is_empty() {
        return Ok(0);
    }

    // Deduplicate while preserving order
    let mut seen = HashSet::with_capacity(threads.len());
    let unique_threads: Vec<ThreadRef> = threads
        .into_iter()
        .filter(|t| seen.insert((t.account_id.clone(), t.thread_id.clone())))
        .collect();

    enum RemoteOp {
        SetUnread(String, bool),
        SetStarred(String, bool),
        Move {
            remote_id: String,
            target_folder_remote_id: String,
        },
        Delete {
            remote_folder_id: String,
            remote_id: String,
        },
    }

    let mut remote_ops_by_account: HashMap<String, Vec<RemoteOp>> = HashMap::new();
    let mut archive_folders: HashMap<String, Option<Folder>> = HashMap::new();
    let mut trash_folders: HashMap<String, Option<Folder>> = HashMap::new();
    let mut succeeded = 0usize;
    let mut last_error: Option<String> = None;

    for target in &unique_threads {
        let msgs = match state
            .db
            .get_thread_messages(&target.account_id, &target.thread_id)
        {
            Ok(m) => m,
            Err(err) => {
                warn!(
                    "Bulk action {:?}: failed to load thread {}:{} ({err})",
                    action, target.account_id, target.thread_id
                );
                last_error = Some(err.to_string());
                continue;
            }
        };

        let ops = remote_ops_by_account
            .entry(target.account_id.clone())
            .or_default();

        match action {
            BulkThreadAction::MarkRead | BulkThreadAction::MarkUnread => {
                let unread = action == BulkThreadAction::MarkUnread;
                if let Err(err) =
                    state
                        .db
                        .set_thread_unread(&target.account_id, &target.thread_id, unread)
                {
                    last_error = Some(err.to_string());
                    continue;
                }
                for m in msgs {
                    if !m.remote_id.starts_with("local-draft:") {
                        ops.push(RemoteOp::SetUnread(m.remote_id, unread));
                    }
                }
                succeeded += 1;
            }
            BulkThreadAction::Star | BulkThreadAction::Unstar => {
                let starred = action == BulkThreadAction::Star;
                if let Err(err) =
                    state
                        .db
                        .set_thread_starred(&target.account_id, &target.thread_id, starred)
                {
                    last_error = Some(err.to_string());
                    continue;
                }
                for m in msgs {
                    if !m.remote_id.starts_with("local-draft:") {
                        ops.push(RemoteOp::SetStarred(m.remote_id, starred));
                    }
                }
                succeeded += 1;
            }
            BulkThreadAction::Archive => {
                if target.thread_id.starts_with("local-draft:") {
                    continue;
                }
                let archive = if let Some(cached) = archive_folders.get(&target.account_id) {
                    cached.clone()
                } else {
                    let found = state
                        .db
                        .find_folder_by_role(&target.account_id, "archive")
                        .ok()
                        .flatten();
                    archive_folders.insert(target.account_id.clone(), found.clone());
                    found
                };

                let Some(archive_folder) = archive else {
                    last_error = Some("No Archive folder found for this account".into());
                    continue;
                };

                if let Err(err) = state.db.move_thread_to_folder(
                    &target.account_id,
                    &target.thread_id,
                    &archive_folder.id,
                    &archive_folder.remote_id,
                ) {
                    last_error = Some(err.to_string());
                    continue;
                }
                for m in msgs {
                    if !m.remote_id.starts_with("local-draft:") {
                        ops.push(RemoteOp::Move {
                            remote_id: m.remote_id,
                            target_folder_remote_id: archive_folder.remote_id.clone(),
                        });
                    }
                }
                succeeded += 1;
            }
            BulkThreadAction::Trash => {
                if let Some(draft_id) = target.thread_id.strip_prefix("local-draft:") {
                    if let Err(err) = state.db.delete_local_draft(draft_id) {
                        last_error = Some(err.to_string());
                        continue;
                    }
                    succeeded += 1;
                    continue;
                }

                let trash = if let Some(cached) = trash_folders.get(&target.account_id) {
                    cached.clone()
                } else {
                    let found = state
                        .db
                        .find_folder_by_role(&target.account_id, "trash")
                        .ok()
                        .flatten();
                    trash_folders.insert(target.account_id.clone(), found.clone());
                    found
                };

                if let Some(trash_folder) = trash {
                    if let Err(err) = state.db.move_thread_to_folder(
                        &target.account_id,
                        &target.thread_id,
                        &trash_folder.id,
                        &trash_folder.remote_id,
                    ) {
                        last_error = Some(err.to_string());
                        continue;
                    }
                    for m in msgs {
                        if let Some(draft_id) = m.remote_id.strip_prefix("local-draft:") {
                            let _ = state.db.delete_local_draft(draft_id);
                        } else {
                            ops.push(RemoteOp::Move {
                                remote_id: m.remote_id,
                                target_folder_remote_id: trash_folder.remote_id.clone(),
                            });
                        }
                    }
                } else {
                    if let Err(err) = state
                        .db
                        .delete_thread_local(&target.account_id, &target.thread_id)
                    {
                        last_error = Some(err.to_string());
                        continue;
                    }
                    for m in msgs {
                        if let Some(draft_id) = m.remote_id.strip_prefix("local-draft:") {
                            let _ = state.db.delete_local_draft(draft_id);
                        } else {
                            ops.push(RemoteOp::Delete {
                                remote_folder_id: m.remote_folder_id,
                                remote_id: m.remote_id,
                            });
                        }
                    }
                }
                succeeded += 1;
            }
        }
    }

    if succeeded == 0 {
        if let Some(err) = last_error {
            return Err(AppError::Message(err));
        }
        return Ok(0);
    }

    let guarded_keys: Vec<(String, String)> = remote_ops_by_account
        .iter()
        .flat_map(|(acc_id, ops)| {
            ops.iter().filter_map(move |op| match op {
                RemoteOp::Move { remote_id, .. } | RemoteOp::Delete { remote_id, .. } => {
                    Some((acc_id.clone(), remote_id.clone()))
                }
                RemoteOp::SetUnread(_, _) | RemoteOp::SetStarred(_, _) => None,
            })
        })
        .collect();
    let mutation_guard = state.begin_remote_mutations(guarded_keys);

    let unread_total = state.db.total_unread_inbox().unwrap_or(0);
    update_tray_unread(app, unread_total);
    let _ = app.emit("mail:synced", ());

    // Propagate remote provider changes in the background so local UI stays instant
    // (or await them when flushing on explicit exit)
    let st_bg = state.clone();
    let handle = tauri::async_runtime::spawn(async move {
        let _mutation_guard = mutation_guard;
        for (account_id, ops) in remote_ops_by_account {
            if ops.is_empty() {
                continue;
            }
            if let Ok(Some(account)) = st_bg.db.get_account(&account_id) {
                if let Ok(provider) = st_bg.provider_for(&account) {
                    for op in ops {
                        let res = match &op {
                            RemoteOp::SetUnread(remote_id, unread) => {
                                provider.set_unread(remote_id, *unread).await
                            }
                            RemoteOp::SetStarred(remote_id, starred) => {
                                provider.set_starred(remote_id, *starred).await
                            }
                            RemoteOp::Move {
                                remote_id,
                                target_folder_remote_id,
                            } => {
                                provider
                                    .move_message(remote_id, target_folder_remote_id)
                                    .await
                            }
                            RemoteOp::Delete {
                                remote_folder_id,
                                remote_id,
                            } => {
                                provider
                                    .delete_message(remote_folder_id, remote_id)
                                    .await
                            }
                        };
                        if let Err(err) = res {
                            warn!("Bulk remote op {:?} failed: {err}", action);
                            match op {
                                RemoteOp::SetUnread(remote_id, unread) => {
                                    let _ = st_bg.db.enqueue_remote_op(
                                        &account_id,
                                        "set_unread",
                                        &remote_id,
                                        "",
                                        unread,
                                    );
                                }
                                RemoteOp::SetStarred(remote_id, starred) => {
                                    let _ = st_bg.db.enqueue_remote_op(
                                        &account_id,
                                        "set_starred",
                                        &remote_id,
                                        "",
                                        starred,
                                    );
                                }
                                RemoteOp::Move {
                                    remote_id,
                                    target_folder_remote_id,
                                } => {
                                    let _ = st_bg.db.enqueue_remote_op(
                                        &account_id,
                                        "move",
                                        &remote_id,
                                        &target_folder_remote_id,
                                        false,
                                    );
                                }
                                RemoteOp::Delete {
                                    remote_folder_id,
                                    remote_id,
                                } => {
                                    let _ = st_bg.db.enqueue_remote_op(
                                        &account_id,
                                        "delete",
                                        &remote_id,
                                        &remote_folder_id,
                                        false,
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    });

    if wait_for_remote {
        let _ = handle.await;
    }

    Ok(succeeded)
}

fn is_transient_network_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    [
        "timed out",
        "timeout",
        "dns",
        "connection",
        "connect",
        "network",
        "offline",
        "failed to reach",
        "unreachable",
        "temporarily unavailable",
        "502",
        "503",
        "504",
        "429",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

#[tauri::command]
pub fn list_outbox(state: State<'_, Arc<AppState>>) -> AppResult<Vec<OutboxItem>> {
    Ok(state.db.list_outbox_items()?)
}

#[tauri::command]
pub fn delete_outbox_item(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    item_id: String,
) -> AppResult<()> {
    state.db.delete_outbox_item(&item_id)?;
    let _ = app.emit("mail:synced", ());
    Ok(())
}

// ---------- Snooze, Scheduled Send & Mail Rules ----------

#[tauri::command]
pub async fn snooze_thread(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    account_id: String,
    thread_id: String,
    snooze_until: i64,
) -> AppResult<()> {
    let msgs = state.db.get_thread_messages(&account_id, &thread_id)?;
    let original_folder_id = msgs
        .first()
        .map(|m| m.folder_id.clone())
        .unwrap_or_default();
    state
        .db
        .upsert_snoozed_thread(&account_id, &thread_id, &original_folder_id, snooze_until)?;

    if let Ok(Some(archive)) = state.db.find_folder_by_role(&account_id, "archive") {
        let _ = state.db.move_thread_to_folder(
            &account_id,
            &thread_id,
            &archive.id,
            &archive.remote_id,
        );
        let st_bg = state.inner().clone();
        let archive_remote_id = archive.remote_id.clone();
        tauri::async_runtime::spawn(async move {
            if let Ok(Some(account)) = st_bg.db.get_account(&account_id) {
                if let Ok(provider) = st_bg.provider_for(&account) {
                    for m in msgs {
                        if !m.remote_id.starts_with("local-draft:") {
                            let _ = provider.move_message(&m.remote_id, &archive_remote_id).await;
                        }
                    }
                }
            }
        });
    }

    let unread_total = state.db.total_unread_inbox().unwrap_or(0);
    update_tray_unread(&app, unread_total);
    let _ = app.emit("mail:synced", ());
    Ok(())
}

#[tauri::command]
pub fn list_snoozed_threads(state: State<'_, Arc<AppState>>) -> AppResult<Vec<SnoozedThread>> {
    Ok(state.db.list_snoozed_threads()?)
}

#[tauri::command]
pub async fn unsnooze_thread(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    account_id: String,
    thread_id: String,
) -> AppResult<()> {
    state.db.delete_snoozed_thread(&account_id, &thread_id)?;
    if let Ok(Some(inbox)) = state.db.find_folder_by_role(&account_id, "inbox") {
        let msgs = state.db.get_thread_messages(&account_id, &thread_id)?;
        let _ = state
            .db
            .move_thread_to_folder(&account_id, &thread_id, &inbox.id, &inbox.remote_id);
        let _ = state.db.set_thread_unread(&account_id, &thread_id, true);
        let st_bg = state.inner().clone();
        let inbox_remote_id = inbox.remote_id.clone();
        tauri::async_runtime::spawn(async move {
            if let Ok(Some(account)) = st_bg.db.get_account(&account_id) {
                if let Ok(provider) = st_bg.provider_for(&account) {
                    for m in msgs {
                        if !m.remote_id.starts_with("local-draft:") {
                            let _ = provider.move_message(&m.remote_id, &inbox_remote_id).await;
                            let _ = provider.set_unread(&m.remote_id, true).await;
                        }
                    }
                }
            }
        });
    }
    let unread_total = state.db.total_unread_inbox().unwrap_or(0);
    update_tray_unread(&app, unread_total);
    let _ = app.emit("mail:synced", ());
    Ok(())
}

#[tauri::command]
pub fn schedule_send(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    req: SendMailRequest,
    send_at: i64,
) -> AppResult<ScheduledSendItem> {
    let item = state.db.insert_scheduled_send(&req.account_id, &req, send_at)?;
    if let Some(draft_id) = req.draft_id.as_deref().filter(|s| !s.trim().is_empty()) {
        let _ = state.db.delete_local_draft(draft_id);
    }
    let _ = app.emit("mail:synced", ());
    Ok(item)
}

#[tauri::command]
pub fn list_scheduled_sends(state: State<'_, Arc<AppState>>) -> AppResult<Vec<ScheduledSendItem>> {
    Ok(state.db.list_scheduled_sends()?)
}

#[tauri::command]
pub fn cancel_scheduled_send(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    id: String,
) -> AppResult<()> {
    state.db.delete_scheduled_send(&id)?;
    let _ = app.emit("mail:synced", ());
    Ok(())
}

#[tauri::command]
pub fn list_mail_rules(state: State<'_, Arc<AppState>>) -> AppResult<Vec<MailRule>> {
    Ok(state.db.list_mail_rules()?)
}

#[tauri::command]
pub fn save_mail_rule(
    state: State<'_, Arc<AppState>>,
    rule: MailRuleInput,
) -> AppResult<MailRule> {
    if rule.name.trim().is_empty() {
        return Err(AppError::Message("Rule name cannot be empty".into()));
    }
    Ok(state.db.save_mail_rule(&rule)?)
}

#[tauri::command]
pub fn delete_mail_rule(state: State<'_, Arc<AppState>>, rule_id: String) -> AppResult<()> {
    Ok(state.db.delete_mail_rule(&rule_id)?)
}

#[tauri::command]
pub async fn send_mail(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    req: SendMailRequest,
) -> AppResult<()> {
    send_mail_inner(&app, state.inner(), req).await
}

pub(crate) async fn send_mail_inner(
    app: &AppHandle,
    state: &Arc<AppState>,
    req: SendMailRequest,
) -> AppResult<()> {
    let account = state
        .db
        .get_account(&req.account_id)?
        .ok_or_else(|| AppError::Message("Selected account not found".into()))?;
    let provider = state.provider_for(&account)?;
    if let Err(err) = provider.send_mail(&account.email, &req).await {
        let err_str = err.to_string();
        if !req.is_draft && is_transient_network_error(&err_str) {
            state.db.enqueue_outbox(&account.id, &req, &err_str)?;
            if let Some(draft_id) = req.draft_id.as_deref().filter(|s| !s.trim().is_empty()) {
                let _ = state.db.delete_local_draft(draft_id);
            }
            let _ = app.emit("mail:synced", ());
            return Ok(());
        }
        return Err(err.into());
    }

    // Clean up any associated auto-saved local draft once sent or saved remotely
    if let Some(draft_id) = req.draft_id.as_deref().filter(|s| !s.trim().is_empty()) {
        let _ = state.db.delete_local_draft(draft_id);
    }

    // Clean up any replaced/sent server-side draft so editing remote drafts never leaves duplicates
    if let Some(remote_draft_id) = req
        .remote_draft_message_id
        .as_deref()
        .filter(|s| !s.trim().is_empty() && !s.starts_with("local-draft:"))
    {
        let remote_folder_id = req.remote_draft_folder_id.as_deref().unwrap_or("");
        if let Err(err) = provider
            .delete_message(remote_folder_id, remote_draft_id)
            .await
        {
            warn!("Failed to clean up previous remote draft {remote_draft_id}: {err}");
        }
        let _ = state.db.delete_thread_local(&account.id, remote_draft_id);
    }

    // Auto-add recipients to contacts (respecting quoted display names and `Name <addr>`)
    for (name, email) in parse_recipient_addresses(&req.to)
        .into_iter()
        .chain(parse_recipient_addresses(req.cc.as_deref().unwrap_or("")))
    {
        if email.contains('@') {
            let _ = state.db.upsert_contact(
                &ContactInput {
                    id: None,
                    account_id: Some(account.id.clone()),
                    name,
                    email,
                    phone: String::new(),
                    company: String::new(),
                    notes: String::new(),
                },
                "auto",
                None,
            );
        }
    }

    let _ = app.emit("mail:synced", ());

    // Immediately sync this account in the background so the newly sent message
    // (or remote draft) appears in Sent/Drafts right away without waiting for the
    // periodic sync interval.
    let app_clone = app.clone();
    let st_clone = state.clone();
    let acc_clone = account.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(800)).await;
        if let Err(err) = sync_account(&app_clone, &st_clone, &acc_clone).await {
            warn!("Post-send sync failed for {}: {err}", acc_clone.email);
        } else {
            let unread = st_clone.db.total_unread_inbox().unwrap_or(0);
            update_tray_unread(&app_clone, unread);
            let _ = app_clone.emit("mail:synced", ());
        }
    });

    Ok(())
}

fn parse_recipient_addresses(raw: &str) -> Vec<(String, String)> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut in_angles = false;
    for ch in raw.chars() {
        match ch {
            '"' => {
                in_quotes = !in_quotes;
                current.push(ch);
            }
            '<' if !in_quotes => {
                in_angles = true;
                current.push(ch);
            }
            '>' if !in_quotes => {
                in_angles = false;
                current.push(ch);
            }
            ',' | ';' if !in_quotes && !in_angles => {
                let trimmed = current.trim();
                if !trimmed.is_empty() {
                    parts.push(trimmed.to_string());
                }
                current.clear();
            }
            _ => current.push(ch),
        }
    }
    let trimmed = current.trim();
    if !trimmed.is_empty() {
        parts.push(trimmed.to_string());
    }

    parts
        .into_iter()
        .filter_map(|token| {
            if let (Some(lt), Some(gt)) = (token.rfind('<'), token.rfind('>')) {
                if lt < gt {
                    let email = token[lt + 1..gt].trim().to_string();
                    let name = token[..lt].trim().trim_matches('"').trim().to_string();
                    if email.contains('@') {
                        return Some((name, email));
                    }
                }
            }
            let email = token.trim().trim_matches('<').trim_matches('>').to_string();
            if email.contains('@') {
                Some((String::new(), email))
            } else {
                None
            }
        })
        .collect()
}

const MAX_LOCAL_ATTACHMENT_BYTES: u64 = 25 * 1024 * 1024;

fn sanitize_path_segment(input: &str) -> String {
    let cleaned: String = input
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('.');
    if trimmed.is_empty() {
        "attachment".to_string()
    } else {
        trimmed.to_string()
    }
}

fn sanitize_attachment_filename(filename: &str) -> String {
    let base = Path::new(filename)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("attachment");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c == '/' || c == '\\' || c == '\0' || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        "attachment".to_string()
    } else {
        trimmed.to_string()
    }
}

fn attachment_cache_path(
    base_dir: &Path,
    account_id: &str,
    remote_message_id: &str,
    remote_attachment_id: &str,
    filename: &str,
) -> std::io::Result<std::path::PathBuf> {
    let mut hasher = Sha256::new();
    hasher.update(remote_message_id.as_bytes());
    hasher.update(b"\x1f");
    hasher.update(remote_attachment_id.as_bytes());
    let hash = URL_SAFE_NO_PAD.encode(&hasher.finalize()[..12]);
    let dir = base_dir
        .join(sanitize_path_segment(account_id))
        .join(hash);
    fs::create_dir_all(&dir)?;
    Ok(dir.join(sanitize_attachment_filename(filename)))
}

fn is_dangerous_executable(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    matches!(
        ext.as_deref(),
        Some(
            "desktop"
                | "sh"
                | "bash"
                | "zsh"
                | "csh"
                | "ksh"
                | "run"
                | "appimage"
                | "exe"
                | "bat"
                | "cmd"
                | "com"
                | "msi"
                | "ps1"
                | "vbs"
                | "js"
                | "jse"
                | "scr"
                | "pif"
                | "command"
        )
    )
}

#[tauri::command]
pub async fn download_attachment(
    state: State<'_, Arc<AppState>>,
    account_id: String,
    remote_folder_id: String,
    remote_message_id: String,
    remote_attachment_id: String,
    filename: String,
) -> AppResult<String> {
    let dest = attachment_cache_path(
        &state.paths.attachments_cache_dir(),
        &account_id,
        &remote_message_id,
        &remote_attachment_id,
        &filename,
    )?;
    if !dest.exists() {
        let account = state
            .db
            .get_account(&account_id)?
            .ok_or_else(|| AppError::Message("Account not found".into()))?;
        let provider = state.provider_for(&account)?;
        let bytes = provider
            .download_attachment(&remote_folder_id, &remote_message_id, &remote_attachment_id)
            .await?;
        fs::write(&dest, bytes)?;
    }
    if is_dangerous_executable(&dest) {
        if let Some(parent) = dest.parent() {
            let _ = open::that(parent);
        }
    } else {
        let _ = open::that(&dest);
    }
    Ok(dest.display().to_string())
}

#[tauri::command]
pub async fn get_attachment_preview(
    state: State<'_, Arc<AppState>>,
    account_id: String,
    remote_folder_id: String,
    remote_message_id: String,
    remote_attachment_id: String,
    filename: String,
) -> AppResult<AttachmentPreviewData> {
    let dest = attachment_cache_path(
        &state.paths.attachments_cache_dir(),
        &account_id,
        &remote_message_id,
        &remote_attachment_id,
        &filename,
    )?;
    let bytes = if dest.exists() {
        fs::read(&dest)?
    } else {
        let account = state
            .db
            .get_account(&account_id)?
            .ok_or_else(|| AppError::Message("Account not found".into()))?;
        let provider = state.provider_for(&account)?;
        let downloaded = provider
            .download_attachment(&remote_folder_id, &remote_message_id, &remote_attachment_id)
            .await?;
        fs::write(&dest, &downloaded)?;
        downloaded
    };

    let content_type = guess_mime_from_filename(&filename).to_string();
    Ok(AttachmentPreviewData {
        filename,
        content_type,
        data_base64: STANDARD.encode(&bytes),
        cached_path: dest.display().to_string(),
    })
}

fn read_local_attachment_file_sync(path: &Path) -> AppResult<LocalAttachmentFile> {
    let canonical = fs::canonicalize(path)
        .map_err(|err| AppError::Message(format!("Cannot access file: {err}")))?;
    let filename = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .map(str::to_string)
        .ok_or_else(|| AppError::Message("Invalid file path".into()))?;

    let meta = fs::metadata(&canonical)?;
    if meta.is_dir() {
        return Err(AppError::Message(format!("Cannot attach folder: {filename}")));
    }
    if !meta.is_file() {
        return Err(AppError::Message(format!("Cannot attach non-file: {filename}")));
    }
    if meta.len() > MAX_LOCAL_ATTACHMENT_BYTES {
        return Err(AppError::Message(format!(
            "Attachment '{filename}' exceeds the 25 MB size limit"
        )));
    }

    let bytes = fs::read(&canonical)?;
    let size_bytes = bytes.len() as u64;
    let content_type = guess_mime_from_filename(&filename).to_string();

    Ok(LocalAttachmentFile {
        filename,
        content_type,
        data_base64: STANDARD.encode(&bytes),
        size_bytes,
    })
}

#[tauri::command]
pub async fn read_attachment_file(path: String) -> AppResult<LocalAttachmentFile> {
    tokio::task::spawn_blocking(move || read_local_attachment_file_sync(Path::new(&path)))
        .await
        .map_err(|err| AppError::Message(format!("Failed to read attachment: {err}")))?
}

// ---------- Contacts ----------

#[tauri::command]
pub fn list_contacts(
    state: State<'_, Arc<AppState>>,
    query: Option<String>,
) -> AppResult<Vec<Contact>> {
    Ok(state.db.list_contacts(query.as_deref())?)
}

#[tauri::command]
pub fn save_contact(state: State<'_, Arc<AppState>>, input: ContactInput) -> AppResult<Contact> {
    if input.email.trim().is_empty() {
        return Err(AppError::Message("Contact email is required".into()));
    }
    let is_new = input.id.is_none();
    let saved = state.db.upsert_contact(&input, "local", None)?;
    if is_new {
        if let Some(acc_id) = input.account_id.clone() {
            let st_bg = state.inner().clone();
            let input_clone = input.clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(Some(account)) = st_bg.db.get_account(&acc_id) {
                    if let Ok(provider) = st_bg.provider_for(&account) {
                        if let Ok(Some(remote_id)) =
                            provider.create_remote_contact(&input_clone).await
                        {
                            let _ = st_bg.db.upsert_contact(
                                &input_clone,
                                account.provider.as_str(),
                                Some(&remote_id),
                            );
                        }
                    }
                }
            });
        }
    }
    Ok(saved)
}

#[tauri::command]
pub fn delete_contact(state: State<'_, Arc<AppState>>, contact_id: String) -> AppResult<()> {
    Ok(state.db.delete_contact(&contact_id)?)
}

#[tauri::command]
pub async fn save_local_draft(
    state: State<'_, Arc<AppState>>,
    input: LocalDraftInput,
) -> AppResult<LocalDraftRecord> {
    let db = state.db.clone();
    run_blocking(move || db.save_local_draft(&input)).await
}

#[tauri::command]
pub async fn get_local_draft(
    state: State<'_, Arc<AppState>>,
    draft_id: String,
) -> AppResult<Option<LocalDraftRecord>> {
    let db = state.db.clone();
    run_blocking(move || db.get_local_draft(&draft_id)).await
}

#[tauri::command]
pub async fn delete_local_draft(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    draft_id: String,
) -> AppResult<()> {
    let db = state.db.clone();
    run_blocking(move || db.delete_local_draft(&draft_id)).await?;
    let _ = app.emit("mail:synced", ());
    Ok(())
}

// ---------- Privacy (Trusted Senders) ----------

#[tauri::command]
pub fn list_trusted_senders(state: State<'_, Arc<AppState>>) -> AppResult<Vec<String>> {
    Ok(state.db.list_trusted_senders()?)
}

#[tauri::command]
pub fn add_trusted_sender(state: State<'_, Arc<AppState>>, email: String) -> AppResult<()> {
    Ok(state.db.add_trusted_sender(&email)?)
}

#[tauri::command]
pub fn remove_trusted_sender(state: State<'_, Arc<AppState>>, email: String) -> AppResult<()> {
    Ok(state.db.remove_trusted_sender(&email)?)
}

// ---------- External URL Opening (Wayland xdg-activation aware) ----------

#[tauri::command]
pub fn open_external_url(app: AppHandle, url: String) -> AppResult<()> {
    use tauri::Manager;

    let trimmed = url.trim().to_string();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("mailto:"))
    {
        return Err(AppError::Message(
            "Only http, https, and mailto URLs can be opened".into(),
        ));
    }

    #[cfg(target_os = "linux")]
    {
        if let Some(win) = app.get_webview_window("main") {
            let win_clone = win.clone();
            let url_clone = trimmed.clone();
            if win
                .run_on_main_thread(move || {
                    let gtk_win = win_clone.gtk_window().ok();
                    // GDK_CURRENT_TIME = 0
                    if let Err(err) = gtk::show_uri_on_window(gtk_win.as_ref(), &url_clone, 0) {
                        warn!(
                            "gtk::show_uri_on_window failed for {url_clone}: {err}; falling back to open::that_detached"
                        );
                        let _ = open::that_detached(&url_clone);
                    }
                })
                .is_ok()
            {
                return Ok(());
            }
        }
    }

    #[cfg(not(target_os = "linux"))]
    let _ = &app;

    open::that_detached(&trimmed)
        .map_err(|err| AppError::Message(format!("Failed to open URL: {err}")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;

    #[test]
    fn read_local_attachment_file_reads_regular_file() {
        let dir = env::temp_dir().join(format!("courier-att-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let file_path = dir.join("report.pdf");
        let payload = b"%PDF-1.7 sample bytes";
        fs::write(&file_path, payload).unwrap();

        let att = read_local_attachment_file_sync(&file_path).unwrap();
        assert_eq!(att.filename, "report.pdf");
        assert_eq!(att.content_type, "application/pdf");
        assert_eq!(att.size_bytes, payload.len() as u64);
        assert_eq!(STANDARD.decode(&att.data_base64).unwrap(), payload);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_local_attachment_file_rejects_directory() {
        let dir = env::temp_dir().join(format!("courier-att-dir-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();

        let err = read_local_attachment_file_sync(&dir).unwrap_err();
        assert!(err.to_string().contains("Cannot attach folder"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_local_attachment_file_rejects_missing_file() {
        let missing = env::temp_dir().join(format!("courier-missing-{}.txt", Uuid::new_v4()));
        assert!(read_local_attachment_file_sync(&missing).is_err());
    }

    #[test]
    fn sanitize_imported_settings_clamps_out_of_range_values() {
        let raw = AppSettings {
            theme: "invalid".into(),
            email_dark_mode: false,
            ui_scale: 9.0,
            ui_font_size: 4,
            reading_font_size: 99,
            density: "huge".into(),
            threaded_view: false,
            block_remote_images: false,
            notifications_muted: true,
            close_to_tray: false,
            undo_send_seconds: 999,
            sync_interval_secs: 1,
            quick_sync_interval_secs: 2,
            warn_missing_attachment: true,
            prefetch_emails: true,
        };
        let clean = sanitize_imported_settings(raw);
        assert_eq!(clean.theme, "dark");
        assert_eq!(clean.density, "default");
        assert_eq!(clean.ui_scale, 1.35);
        assert_eq!(clean.ui_font_size, 12);
        assert_eq!(clean.reading_font_size, 24);
        assert_eq!(clean.undo_send_seconds, 30);
        assert_eq!(clean.sync_interval_secs, 15);
        assert_eq!(clean.quick_sync_interval_secs, 5);
    }

    #[test]
    fn remote_mutation_guard_protects_in_flight_and_stale_fetches() {
        let dir = env::temp_dir().join(format!("courier-mut-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let db = Arc::new(Database::open(&dir.join("test.db")).unwrap());
        db.upsert_account(&Account {
            id: "acc-1".into(),
            provider: ProviderKind::Imap,
            email: "user@example.com".into(),
            display_name: "User".into(),
            color: "#0070f3".into(),
            remote_account_id: "user@example.com".into(),
            dc: None,
            provider_config: None,
            sync_window_days: 30,
            notifications_enabled: true,
            signature: String::new(),
            group_name: String::new(),
            sort_order: 0,
            last_synced_at: None,
            created_at: 1000,
        })
        .unwrap();
        let paths = AppPaths {
            config_dir: dir.clone(),
            data_dir: dir.clone(),
            cache_dir: dir.clone(),
        };
        let state = Arc::new(AppState::new(db.clone(), paths, AppSettings::default()));

        let fetch_before = Instant::now();
        std::thread::sleep(Duration::from_millis(2));

        let guard = state.begin_remote_mutations(vec![("acc-1".into(), "INBOX\x1f42".into())]);
        let fetch_during = Instant::now();

        // While in-flight, both earlier and concurrent fetches are protected
        assert!(state.is_remote_mutation_protected("acc-1", "INBOX\x1f42", fetch_before));
        assert!(state.is_remote_mutation_protected("acc-1", "INBOX\x1f42", fetch_during));
        assert!(!state.is_remote_mutation_protected("acc-1", "INBOX\x1f99", fetch_before));
        assert!(state
            .protected_remote_ids("acc-1", fetch_before)
            .contains("INBOX\x1f42"));

        // Dropping the guard finishes the remote op, updating last_mutated_at
        std::thread::sleep(Duration::from_millis(2));
        drop(guard);

        // Fetches started before completion remain protected so stale responses cannot resurrect
        assert!(state.is_remote_mutation_protected("acc-1", "INBOX\x1f42", fetch_before));
        assert!(state.is_remote_mutation_protected("acc-1", "INBOX\x1f42", fetch_during));

        // A brand-new fetch started after completion is allowed to sync normally
        std::thread::sleep(Duration::from_millis(2));
        let fetch_after = Instant::now();
        assert!(!state.is_remote_mutation_protected("acc-1", "INBOX\x1f42", fetch_after));
        assert!(state.protected_remote_ids("acc-1", fetch_after).is_empty());

        // Pending remote move/delete ops are also returned for sync protection
        db.enqueue_remote_op("acc-1", "move", "INBOX\x1f100", "[Gmail]/Trash", false)
            .unwrap();
        db.enqueue_remote_op("acc-1", "delete", "INBOX\x1f101", "INBOX", false)
            .unwrap();
        db.enqueue_remote_op("acc-1", "set_unread", "INBOX\x1f102", "", false)
            .unwrap();
        let pending = db.pending_move_or_delete_remote_ids("acc-1").unwrap();
        assert!(pending.contains("INBOX\x1f100"));
        assert!(pending.contains("INBOX\x1f101"));
        assert!(!pending.contains("INBOX\x1f102"));

        let _ = fs::remove_dir_all(&dir);
    }
}
