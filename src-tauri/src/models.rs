use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    Zoho,
    Google,
    Microsoft365,
    ExchangeEws,
    Imap,
}

impl ProviderKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Zoho => "zoho",
            Self::Google => "google",
            Self::Microsoft365 => "microsoft365",
            Self::ExchangeEws => "exchange_ews",
            Self::Imap => "imap",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "zoho" => Self::Zoho,
            "google" => Self::Google,
            "microsoft365" => Self::Microsoft365,
            "exchange_ews" => Self::ExchangeEws,
            _ => Self::Imap,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub provider: ProviderKind,
    pub email: String,
    pub display_name: String,
    pub color: String,
    pub remote_account_id: String,
    pub dc: Option<String>,
    pub provider_config: Option<String>,
    pub sync_window_days: i64,
    pub notifications_enabled: bool,
    pub signature: String,
    pub group_name: String,
    pub sort_order: i64,
    pub last_synced_at: Option<i64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub account_id: String,
    pub remote_id: String,
    pub name: String,
    pub role: String, // inbox, sent, drafts, archive, trash, spam, custom
    pub unread_count: i64,
    pub total_count: i64,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummary {
    pub thread_id: String,
    pub account_id: String,
    pub account_email: String,
    pub account_color: String,
    pub folder_id: String,
    pub subject: String,
    pub snippet: String,
    pub from_name: String,
    pub from_email: String,
    pub last_message_at: i64,
    pub message_count: i64,
    pub unread: bool,
    pub starred: bool,
    pub has_attachments: bool,
    pub highlight: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentMeta {
    pub id: String,
    pub message_id: String,
    pub remote_id: String,
    pub filename: String,
    pub content_type: String,
    pub size_bytes: i64,
    pub is_inline: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageDetail {
    pub id: String,
    pub account_id: String,
    pub folder_id: String,
    pub remote_id: String,
    pub remote_folder_id: String,
    pub thread_id: String,
    pub subject: String,
    pub from_name: String,
    pub from_email: String,
    pub to_addrs: String,
    pub cc_addrs: String,
    pub bcc_addrs: String,
    pub received_at: i64,
    pub unread: bool,
    pub starred: bool,
    pub has_attachments: bool,
    pub body_html: Option<String>,
    pub body_text: Option<String>,
    pub snippet: String,
    pub attachments: Vec<AttachmentMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Contact {
    pub id: String,
    pub account_id: Option<String>,
    pub remote_id: Option<String>,
    pub name: String,
    pub email: String,
    pub phone: String,
    pub company: String,
    pub notes: String,
    pub source: String, // zoho, google, microsoft365, local, auto
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactInput {
    pub id: Option<String>,
    pub account_id: Option<String>,
    pub name: String,
    pub email: String,
    pub phone: String,
    pub company: String,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendMailRequest {
    pub account_id: String,
    pub to: String,
    pub cc: Option<String>,
    pub bcc: Option<String>,
    pub subject: String,
    pub body_html: String,
    pub body_text: Option<String>,
    pub in_reply_to: Option<String>,
    pub is_draft: bool,
    pub attachments: Vec<OutboundAttachmentInput>,
    #[serde(default)]
    pub draft_id: Option<String>,
    #[serde(default)]
    pub remote_draft_message_id: Option<String>,
    #[serde(default)]
    pub remote_draft_folder_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboundAttachmentInput {
    pub filename: String,
    pub content_type: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxItem {
    pub id: String,
    pub account_id: String,
    pub to: String,
    pub subject: String,
    pub attempts: i64,
    pub last_error: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone)]
pub struct OutboxQueueRow {
    pub id: String,
    pub account_id: String,
    pub request_json: String,
    #[allow(dead_code)]
    pub attempts: i64,
}

#[derive(Debug, Clone)]
pub struct PendingRemoteOp {
    pub id: String,
    pub account_id: String,
    pub op_kind: String,
    pub remote_message_id: String,
    pub remote_folder_id: String,
    pub bool_arg: bool,
    #[allow(dead_code)]
    pub attempts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnoozedThread {
    pub account_id: String,
    pub thread_id: String,
    pub original_folder_id: String,
    pub snooze_until: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledSendItem {
    pub id: String,
    pub account_id: String,
    pub to: String,
    pub subject: String,
    pub send_at: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailRule {
    pub id: String,
    pub account_id: Option<String>,
    pub name: String,
    pub enabled: bool,
    pub match_from: String,
    pub match_to: String,
    pub match_subject: String,
    pub action_archive: bool,
    pub action_trash: bool,
    pub action_mark_read: bool,
    pub action_star: bool,
    pub action_move_folder_id: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailRuleInput {
    pub id: Option<String>,
    pub account_id: Option<String>,
    pub name: String,
    pub enabled: bool,
    pub match_from: String,
    pub match_to: String,
    pub match_subject: String,
    pub action_archive: bool,
    pub action_trash: bool,
    pub action_mark_read: bool,
    pub action_star: bool,
    pub action_move_folder_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    pub query: String,
    pub account_id: Option<String>,
    #[serde(default)]
    pub folder_id: Option<String>,
    pub folder_role: Option<String>,
    pub fuzzy: bool,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCredentialsInput {
    pub provider: ProviderKind,
    pub client_id: String,
    pub client_secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCredentialsStatus {
    pub provider: ProviderKind,
    pub configured: bool,
    pub client_id_preview: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZohoConnectRequest {
    pub dc: String,
    pub color: Option<String>,
    pub self_client_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleConnectRequest {
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MicrosoftConnectRequest {
    pub tenant: Option<String>, // default "common"
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImapProviderConfig {
    pub imap_host: String,
    pub imap_port: u16,
    pub imap_tls: String, // "implicit" | "starttls" | "none"
    pub smtp_host: String,
    pub smtp_port: u16,
    pub smtp_tls: String, // "implicit" | "starttls" | "none"
    pub username: String,
    pub accept_invalid_certs: bool,
    pub preset: Option<String>, // "yahoo" | "proton_bridge" | "custom"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImapConnectRequest {
    pub email: String,
    pub display_name: Option<String>,
    pub password: String,
    pub config: ImapProviderConfig,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EwsProviderConfig {
    pub endpoint_url: String,
    pub username: String,
    pub accept_invalid_certs: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EwsConnectRequest {
    pub email: String,
    pub display_name: Option<String>,
    pub password: String,
    pub config: EwsProviderConfig,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountUpdateRequest {
    pub account_id: String,
    pub display_name: Option<String>,
    pub color: Option<String>,
    pub sync_window_days: Option<i64>,
    pub notifications_enabled: Option<bool>,
    pub signature: Option<String>,
    pub group_name: Option<String>,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub theme: String,              // "dark" | "light" | "system"
    pub email_dark_mode: bool,      // adapt light-styled HTML emails in dark mode
    pub ui_scale: f64,              // 0.85 .. 1.35 (default 1.0)
    pub ui_font_size: u32,          // 12 .. 20 (default 14)
    pub reading_font_size: u32,     // 12 .. 24 (default 15)
    pub density: String,            // "compact" | "default" | "comfortable"
    pub threaded_view: bool,
    pub block_remote_images: bool,
    pub notifications_muted: bool,
    pub close_to_tray: bool,
    pub undo_send_seconds: u32,
    pub sync_interval_secs: u64,
    pub quick_sync_interval_secs: u64,
    pub warn_missing_attachment: bool,
    pub prefetch_emails: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            email_dark_mode: true,
            ui_scale: 1.0,
            ui_font_size: 16,
            reading_font_size: 18,
            density: "default".to_string(),
            threaded_view: true,
            block_remote_images: true,
            notifications_muted: false,
            close_to_tray: true,
            undo_send_seconds: 5,
            sync_interval_secs: 60,
            quick_sync_interval_secs: 15,
            warn_missing_attachment: true,
            prefetch_emails: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentPreviewData {
    pub filename: String,
    pub content_type: String,
    pub data_base64: String,
    pub cached_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAttachmentFile {
    pub filename: String,
    pub content_type: String,
    pub data_base64: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub syncing: bool,
    pub last_synced_at: Option<i64>,
    pub last_error: Option<String>,
    pub unread_total: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub struct ThreadRef {
    pub account_id: String,
    pub thread_id: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BulkThreadAction {
    Archive,
    Trash,
    MarkRead,
    MarkUnread,
    Star,
    Unstar,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDraftInput {
    pub draft_id: Option<String>,
    pub account_id: String,
    pub to: String,
    pub cc: Option<String>,
    pub bcc: Option<String>,
    pub subject: String,
    pub body_html: String,
    pub body_text: Option<String>,
    pub in_reply_to: Option<String>,
    #[serde(default)]
    pub attachments: Vec<LocalAttachmentFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDraftRecord {
    pub draft_id: String,
    pub account_id: String,
    pub to: String,
    pub cc: String,
    pub bcc: String,
    pub subject: String,
    pub body_html: String,
    pub body_text: String,
    pub in_reply_to: Option<String>,
    pub attachments: Vec<LocalAttachmentFile>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportedAccountSettings {
    pub email: String,
    pub provider: ProviderKind,
    pub display_name: String,
    pub color: String,
    pub sync_window_days: i64,
    pub notifications_enabled: bool,
    pub signature: String,
    pub group_name: String,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsExportBundle {
    pub version: u32,
    pub exported_at: i64,
    pub settings: AppSettings,
    #[serde(default)]
    pub trusted_senders: Vec<String>,
    #[serde(default)]
    pub accounts: Vec<ExportedAccountSettings>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsImportResult {
    pub settings: AppSettings,
    pub trusted_senders_imported: usize,
    pub accounts_updated: usize,
    pub accounts_skipped: usize,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PendingActionKind {
    Send,
    Archive,
    Trash,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingActionInfo {
    pub id: String,
    pub kind: PendingActionKind,
    pub label: String,
    pub threads: Vec<ThreadRef>,
    pub expires_at_ms: i64,
    pub total_seconds: u32,
    pub account_id: Option<String>,
    pub to: Option<String>,
    pub subject: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingActionResultEvent {
    pub id: String,
    pub kind: PendingActionKind,
    pub ok: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelPendingActionResult {
    pub cancelled: bool,
    pub send_request: Option<SendMailRequest>,
}
