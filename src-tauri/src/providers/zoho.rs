use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use async_trait::async_trait;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use reqwest::Client;
use serde::{Deserialize, Deserializer, Serialize};
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::models::{AttachmentMeta, ContactInput, SendMailRequest};
use crate::providers::{
    MailProvider, RemoteContact, RemoteFolder, RemoteMessageBody, RemoteMessageSummary,
    build_http_client, extract_inline_data_images, strip_html_tags,
};
use crate::secrets::{account_refresh_token_key, set_secret};

pub const ZOHO_OAUTH_SCOPES: &str =
    "ZohoMail.accounts.READ,ZohoMail.folders.ALL,ZohoMail.messages.ALL";

#[derive(Debug, Clone)]
pub struct ZohoProvider {
    http: Client,
    account_id: Option<String>,
    dc: String,
    remote_account_id: String,
    client_id: String,
    client_secret: String,
    refresh_token: Arc<Mutex<String>>,
    token: Arc<Mutex<TokenState>>,
}

#[derive(Debug, Clone)]
struct CachedToken {
    access_token: String,
    expires_at: Instant,
}

#[derive(Debug, Clone, Default)]
struct TokenState {
    cached: Option<CachedToken>,
    backoff_until: Option<Instant>,
    last_error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ZohoOAuthTokens {
    pub access_token: String,
    pub refresh_token: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ZohoAccountInfo {
    #[serde(rename = "accountId")]
    pub account_id: String,
    #[serde(rename = "primaryEmailAddress")]
    pub primary_email_address: Option<String>,
    #[serde(rename = "mailboxAddress")]
    pub mailbox_address: Option<String>,
    #[serde(rename = "displayName")]
    pub display_name: Option<String>,
}

impl ZohoAccountInfo {
    pub fn email(&self) -> Option<&str> {
        self.primary_email_address
            .as_deref()
            .or(self.mailbox_address.as_deref())
    }
}

#[derive(Debug, Deserialize)]
struct ApiEnvelope<T> {
    data: T,
}

#[derive(Debug, Deserialize)]
struct ZohoFolder {
    #[serde(rename = "folderId")]
    folder_id: String,
    #[serde(rename = "folderName")]
    folder_name: String,
    #[serde(rename = "folderType")]
    folder_type: Option<String>,
}

/// Deserializes a JSON string, number, boolean, or null into a String (null/missing -> "").
fn de_string_or_null<'de, D>(deserializer: D) -> std::result::Result<String, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(match val {
        None | Some(serde_json::Value::Null) => String::new(),
        Some(serde_json::Value::String(s)) => s,
        Some(serde_json::Value::Number(n)) => n.to_string(),
        Some(serde_json::Value::Bool(b)) => b.to_string(),
        Some(other) => other.to_string(),
    })
}

/// Deserializes a JSON string, number, or null into Option<String>.
fn de_opt_string<'de, D>(deserializer: D) -> std::result::Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    let s = de_string_or_null(deserializer)?;
    if s.is_empty() { Ok(None) } else { Ok(Some(s)) }
}

#[derive(Debug, Deserialize)]
struct ZohoMessageSummary {
    #[serde(rename = "messageId", deserialize_with = "de_string_or_null")]
    message_id: String,
    #[serde(rename = "threadId", default, deserialize_with = "de_opt_string")]
    thread_id: Option<String>,
    #[serde(rename = "folderId", default, deserialize_with = "de_opt_string")]
    folder_id: Option<String>,
    #[serde(default, deserialize_with = "de_string_or_null")]
    subject: String,
    #[serde(default, deserialize_with = "de_string_or_null")]
    summary: String,
    #[serde(rename = "sender", default, deserialize_with = "de_string_or_null")]
    sender: String,
    #[serde(rename = "fromAddress", default, deserialize_with = "de_string_or_null")]
    from_address: String,
    #[serde(rename = "toAddress", default, deserialize_with = "de_string_or_null")]
    to_address: String,
    #[serde(rename = "ccAddress", default, deserialize_with = "de_string_or_null")]
    cc_address: String,
    #[serde(rename = "receivedTime", default, deserialize_with = "de_string_or_null")]
    received_time: String,
    #[serde(rename = "sentDateInGMT", default, deserialize_with = "de_string_or_null")]
    sent_date_in_gmt: String,
    #[serde(default, deserialize_with = "de_opt_string")]
    status: Option<String>,
    #[serde(default, deserialize_with = "de_opt_string")]
    status2: Option<String>,
    #[serde(rename = "flagid", default, deserialize_with = "de_opt_string")]
    flag_id: Option<String>,
    #[serde(rename = "hasAttachment", default, deserialize_with = "de_opt_string")]
    has_attachment: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ZohoMessageContent {
    content: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ZohoAttachmentMeta {
    #[serde(rename = "attachmentId", deserialize_with = "de_string_or_null")]
    attachment_id: String,
    #[serde(rename = "attachmentName", deserialize_with = "de_string_or_null")]
    attachment_name: String,
    #[serde(rename = "attachmentSize", default)]
    attachment_size: Option<i64>,
    #[serde(rename = "cid", default, deserialize_with = "de_opt_string")]
    cid: Option<String>,
}

pub fn guess_mime_from_filename(filename: &str) -> &'static str {
    let ext = filename
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "pdf" => "application/pdf",
        "txt" | "log" => "text/plain",
        "md" | "markdown" => "text/markdown",
        "json" => "application/json",
        "csv" => "text/csv",
        "xml" => "application/xml",
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        "ts" | "tsx" => "text/typescript",
        "rs" | "py" | "go" | "nix" | "toml" | "yaml" | "yml" | "sh" => "text/plain",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

/// Extracts a query parameter value from a URL string (e.g. `cid` or `f`).
fn extract_query_param(url: &str, key: &str) -> Option<String> {
    let query = url.split_once('?')?.1;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key && !v.is_empty() {
                return Some(urlencoding::decode(v).unwrap_or_default().into_owned());
            }
        }
    }
    None
}

/// Extracts quoted `src="..."` or `src='...'` URLs from HTML.
fn extract_img_srcs(html: &str) -> Vec<String> {
    let mut out = Vec::new();
    let lower = html.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut i = 0;
    while let Some(pos) = lower[i..].find("src=") {
        let start = i + pos + 4;
        if start >= bytes.len() {
            break;
        }
        let quote = bytes[start];
        if quote == b'"' || quote == b'\'' {
            if let Some(end_rel) = html[start + 1..].find(quote as char) {
                let raw = &html[start + 1..start + 1 + end_rel];
                if !raw.is_empty() && !raw.starts_with("data:") {
                    out.push(raw.to_string());
                }
                i = start + 1 + end_rel + 1;
                continue;
            }
        }
        i = start;
    }
    out
}

#[derive(Debug, Serialize, Deserialize)]
struct UploadedAttachment {
    #[serde(rename = "storeName")]
    store_name: String,
    #[serde(rename = "attachmentPath", default)]
    attachment_path: String,
    #[serde(rename = "attachmentName")]
    attachment_name: String,
    #[serde(default, skip_serializing)]
    url: Option<String>,
}

pub fn accounts_base_url(dc: &str) -> String {
    format!("https://accounts.zoho.{dc}")
}

pub fn mail_base_url(dc: &str) -> String {
    format!("https://mail.zoho.{dc}")
}

pub fn authorize_url(dc: &str, client_id: &str, redirect_uri: &str, state: &str) -> String {
    format!(
        "{}/oauth/v2/auth?scope={}&client_id={}&response_type=code&access_type=offline&prompt=consent&redirect_uri={}&state={}",
        accounts_base_url(dc),
        urlencoding::encode(ZOHO_OAUTH_SCOPES),
        urlencoding::encode(client_id),
        urlencoding::encode(redirect_uri),
        urlencoding::encode(state),
    )
}

pub async fn exchange_code(
    dc: &str,
    client_id: &str,
    client_secret: &str,
    code: &str,
    redirect_uri: Option<&str>,
) -> Result<ZohoOAuthTokens> {
    let http = build_http_client(false)?;
    let mut form = vec![
        ("grant_type", "authorization_code"),
        ("client_id", client_id),
        ("client_secret", client_secret),
        ("code", code),
    ];
    if let Some(uri) = redirect_uri {
        form.push(("redirect_uri", uri));
    }

    let url = format!("{}/oauth/v2/token", accounts_base_url(dc));
    let resp = http
        .post(&url)
        .form(&form)
        .send()
        .await
        .context("failed to reach Zoho OAuth token endpoint")?;
    let status = resp.status();
    let body: TokenResponse = resp
        .json()
        .await
        .context("failed to parse Zoho OAuth token response")?;
    if let Some(err) = body.error {
        bail!("Zoho OAuth error ({status}): {err}");
    }
    let access_token = body
        .access_token
        .ok_or_else(|| anyhow!("Zoho OAuth response missing access_token"))?;
    let refresh_token = body
        .refresh_token
        .ok_or_else(|| anyhow!("Zoho OAuth response missing refresh_token"))?;
    Ok(ZohoOAuthTokens {
        access_token,
        refresh_token,
    })
}

pub async fn fetch_accounts(dc: &str, access_token: &str) -> Result<Vec<ZohoAccountInfo>> {
    let http = build_http_client(false)?;
    let url = format!("{}/api/accounts", mail_base_url(dc));
    let resp = http
        .get(&url)
        .header("Authorization", format!("Zoho-oauthtoken {access_token}"))
        .send()
        .await
        .context("failed to call Zoho /api/accounts")?;
    let status = resp.status();
    if !status.is_success() {
        let txt = resp.text().await.unwrap_or_default();
        bail!("Zoho /api/accounts failed ({status}): {txt}");
    }
    let env: ApiEnvelope<Vec<ZohoAccountInfo>> = resp.json().await?;
    Ok(env.data)
}

impl ZohoProvider {
    pub fn new(
        dc: String,
        remote_account_id: String,
        client_id: String,
        client_secret: String,
        refresh_token: String,
    ) -> Self {
        Self {
            http: build_http_client(false).unwrap_or_else(|_| Client::new()),
            account_id: None,
            dc,
            remote_account_id,
            client_id,
            client_secret,
            refresh_token: Arc::new(Mutex::new(refresh_token)),
            token: Arc::new(Mutex::new(TokenState::default())),
        }
    }

    pub fn with_account_id(mut self, account_id: String) -> Self {
        self.account_id = Some(account_id);
        self
    }

    async fn access_token(&self) -> Result<String> {
        let mut guard = self.token.lock().await;
        if let Some(tok) = guard.cached.as_ref() {
            if Instant::now() + Duration::from_secs(60) < tok.expires_at {
                return Ok(tok.access_token.clone());
            }
        }
        if let Some(until) = guard.backoff_until {
            if Instant::now() < until {
                let rem = until.saturating_duration_since(Instant::now()).as_secs();
                let prev = guard
                    .last_error
                    .as_deref()
                    .unwrap_or("rate limited");
                bail!("Zoho token refresh paused for {rem}s ({prev})");
            }
        }

        let current_refresh = self.refresh_token.lock().await.clone();
        let url = format!("{}/oauth/v2/token", accounts_base_url(&self.dc));
        let resp = self
            .http
            .post(&url)
            .form(&[
                ("grant_type", "refresh_token"),
                ("client_id", self.client_id.as_str()),
                ("client_secret", self.client_secret.as_str()),
                ("refresh_token", current_refresh.as_str()),
            ])
            .send()
            .await
            .context("failed to refresh Zoho OAuth token")?;
        let status = resp.status();
        let body: TokenResponse = resp.json().await?;
        if let Some(err) = body.error {
            let msg = format!("Zoho token refresh error ({status}): {err}");
            // Back off for 90s on Access Denied / rate limit so Zoho's window can recover
            guard.backoff_until = Some(Instant::now() + Duration::from_secs(90));
            guard.last_error = Some(msg.clone());
            bail!("{msg}");
        }
        if let Some(new_refresh) = body.refresh_token.filter(|s| !s.trim().is_empty()) {
            *self.refresh_token.lock().await = new_refresh.clone();
            if let Some(ref acc_id) = self.account_id {
                let _ = set_secret(&account_refresh_token_key(acc_id), &new_refresh);
            }
        }
        let access_token = body
            .access_token
            .ok_or_else(|| anyhow!("Zoho token refresh missing access_token"))?;
        let expires_in = body.expires_in.unwrap_or(3600);
        guard.backoff_until = None;
        guard.last_error = None;
        guard.cached = Some(CachedToken {
            access_token: access_token.clone(),
            expires_at: Instant::now() + Duration::from_secs(expires_in),
        });
        Ok(access_token)
    }

    fn auth_header(token: &str) -> String {
        format!("Zoho-oauthtoken {token}")
    }

    async fn upload_attachment(
        &self,
        filename: &str,
        bytes: Vec<u8>,
        is_inline: bool,
    ) -> Result<UploadedAttachment> {
        let token = self.access_token().await?;
        let url = if is_inline {
            format!(
                "{}/api/accounts/{}/messages/attachments?fileName={}&isInline=true",
                mail_base_url(&self.dc),
                self.remote_account_id,
                urlencoding::encode(filename)
            )
        } else {
            format!(
                "{}/api/accounts/{}/messages/attachments?fileName={}",
                mail_base_url(&self.dc),
                self.remote_account_id,
                urlencoding::encode(filename)
            )
        };
        let resp = self
            .http
            .post(&url)
            .header("Authorization", Self::auth_header(&token))
            .header("Content-Type", "application/octet-stream")
            .body(bytes)
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Zoho attachment upload failed ({status}): {txt}");
        }
        let env: ApiEnvelope<UploadedAttachment> = resp.json().await?;
        Ok(env.data)
    }
}

fn decode_html_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut chars = input.char_indices().peekable();
    while let Some((i, ch)) = chars.next() {
        if ch == '&' {
            if let Some(semi_rel) = input[i..].find(';') {
                let entity = &input[i + 1..i + semi_rel];
                let decoded: Option<char> = match entity {
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "amp" => Some('&'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    "nbsp" => Some(' '),
                    s if s.starts_with("#x") || s.starts_with("#X") => {
                        u32::from_str_radix(&s[2..], 16).ok().and_then(char::from_u32)
                    }
                    s if s.starts_with('#') => s[1..].parse::<u32>().ok().and_then(char::from_u32),
                    _ => None,
                };
                if let Some(c) = decoded {
                    out.push(c);
                    // advance past ';'
                    let target_end = i + semi_rel;
                    while let Some(&(idx, _)) = chars.peek() {
                        chars.next();
                        if idx >= target_end {
                            break;
                        }
                    }
                    continue;
                }
            }
        }
        out.push(ch);
    }
    out
}

fn clean_zoho_addr(raw: &str) -> String {
    let decoded = decode_html_entities(raw).trim().to_string();
    if decoded.eq_ignore_ascii_case("not provided") {
        String::new()
    } else {
        decoded
    }
}

fn classify_zoho_folder(name: &str, folder_type: Option<&str>) -> (&'static str, i64) {
    let ft = folder_type.unwrap_or("").to_lowercase();
    let n = name.trim().to_lowercase();
    // Zoho marks custom subfolders of Inbox with folderType="Inbox", so require name=="inbox"
    if n == "inbox" {
        ("inbox", 1)
    } else if ft == "sent" || n == "sent" {
        ("sent", 2)
    } else if ft == "drafts" || n == "drafts" {
        ("drafts", 3)
    } else if ft == "outbox" || n == "outbox" {
        ("outbox", 4)
    } else if ft == "archive" || n == "archive" || n == "archived" {
        ("archive", 5)
    } else if ft == "spam" || n == "spam" || n == "junk" {
        ("spam", 6)
    } else if ft == "trash" || n == "trash" || n == "deleted" {
        ("trash", 7)
    } else {
        ("custom", 50)
    }
}

#[async_trait]
impl MailProvider for ZohoProvider {
    async fn list_folders(&self) -> Result<Vec<RemoteFolder>> {
        let token = self.access_token().await?;
        let url = format!(
            "{}/api/accounts/{}/folders",
            mail_base_url(&self.dc),
            self.remote_account_id
        );
        let resp = self
            .http
            .get(&url)
            .header("Authorization", Self::auth_header(&token))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Zoho list_folders failed ({status}): {txt}");
        }
        let env: ApiEnvelope<Vec<ZohoFolder>> = resp.json().await?;
        Ok(env
            .data
            .into_iter()
            .map(|f| {
                let (role, sort_order) =
                    classify_zoho_folder(&f.folder_name, f.folder_type.as_deref());
                RemoteFolder {
                    remote_id: f.folder_id,
                    name: f.folder_name,
                    role: role.to_string(),
                    sort_order,
                }
            })
            .collect())
    }

    async fn create_folder(&self, name: &str) -> Result<RemoteFolder> {
        let token = self.access_token().await?;
        let url = format!(
            "{}/api/accounts/{}/folders",
            mail_base_url(&self.dc),
            self.remote_account_id
        );
        let resp = self
            .http
            .post(&url)
            .header("Authorization", Self::auth_header(&token))
            .json(&serde_json::json!({ "folderName": name }))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Zoho create_folder failed ({status}): {txt}");
        }
        let env: ApiEnvelope<ZohoFolder> = resp.json().await?;
        Ok(RemoteFolder {
            remote_id: env.data.folder_id,
            name: if env.data.folder_name.is_empty() {
                name.to_string()
            } else {
                env.data.folder_name
            },
            role: "custom".to_string(),
            sort_order: 50,
        })
    }

    async fn rename_folder(
        &self,
        remote_folder_id: &str,
        new_name: &str,
    ) -> Result<Option<String>> {
        let token = self.access_token().await?;
        let url = format!(
            "{}/api/accounts/{}/folders/{}",
            mail_base_url(&self.dc),
            self.remote_account_id,
            urlencoding::encode(remote_folder_id)
        );
        let resp = self
            .http
            .put(&url)
            .header("Authorization", Self::auth_header(&token))
            .json(&serde_json::json!({
                "mode": "rename",
                "folderName": new_name
            }))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Zoho rename_folder failed ({status}): {txt}");
        }
        Ok(None)
    }

    async fn delete_folder(&self, remote_folder_id: &str) -> Result<()> {
        let token = self.access_token().await?;
        let url = format!(
            "{}/api/accounts/{}/folders/{}",
            mail_base_url(&self.dc),
            self.remote_account_id,
            urlencoding::encode(remote_folder_id)
        );
        let resp = self
            .http
            .delete(&url)
            .header("Authorization", Self::auth_header(&token))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Zoho delete_folder failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn list_messages(
        &self,
        remote_folder_id: &str,
        start: usize,
        limit: usize,
    ) -> Result<Vec<RemoteMessageSummary>> {
        let token = self.access_token().await?;
        let url = format!(
            "{}/api/accounts/{}/messages/view?folderId={}&start={}&limit={}",
            mail_base_url(&self.dc),
            self.remote_account_id,
            urlencoding::encode(remote_folder_id),
            start,
            limit
        );
        let resp = self
            .http
            .get(&url)
            .header("Authorization", Self::auth_header(&token))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Zoho list_messages failed ({status}): {txt}");
        }
        let raw_text = resp.text().await.unwrap_or_default();
        if raw_text.trim().is_empty() {
            return Ok(Vec::new());
        }
        let val: serde_json::Value = serde_json::from_str(&raw_text)
            .with_context(|| format!("failed to parse Zoho list_messages JSON for folder {remote_folder_id}"))?;
        let data_arr = match val.get("data").and_then(|d| d.as_array()) {
            Some(arr) => arr,
            None => return Ok(Vec::new()),
        };
        let mut items = Vec::with_capacity(data_arr.len());
        for entry in data_arr {
            if let Ok(m) = serde_json::from_value::<ZohoMessageSummary>(entry.clone()) {
                if !m.message_id.is_empty() {
                    if let Some(fid) = m.folder_id.as_deref() {
                        if !fid.is_empty() && fid != remote_folder_id {
                            continue;
                        }
                    }
                    items.push(m);
                }
            }
        }
        Ok(items
            .into_iter()
            .map(|m| {
                let seen = matches!(m.status.as_deref(), Some("1") | Some("read"));
                let starred = match m.flag_id.as_deref() {
                    Some(f) if !f.is_empty() && f != "0" && f != "flag_not_set" => true,
                    _ => matches!(m.status2.as_deref(), Some("1")),
                };
                let ms: i64 = m
                    .received_time
                    .parse::<i64>()
                    .ok()
                    .filter(|&v| v > 0)
                    .or_else(|| m.sent_date_in_gmt.parse::<i64>().ok().filter(|&v| v > 0))
                    .unwrap_or(0);
                let received_at = if ms > 10_000_000_000 { ms / 1000 } else { ms };
                let has_attachments = matches!(
                    m.has_attachment.as_deref(),
                    Some("1") | Some("true") | Some("yes")
                );
                let thread_id = m
                    .thread_id
                    .filter(|t| !t.is_empty())
                    .unwrap_or_else(|| m.message_id.clone());
                let from_email = clean_zoho_addr(&m.from_address);
                let from_name_raw = decode_html_entities(&m.sender).trim().to_string();
                let from_name = if !from_name_raw.is_empty() {
                    from_name_raw
                } else {
                    from_email
                        .split('@')
                        .next()
                        .unwrap_or(&from_email)
                        .to_string()
                };
                let subject_clean = decode_html_entities(&m.subject).trim().to_string();
                RemoteMessageSummary {
                    remote_id: m.message_id,
                    remote_folder_id: m
                        .folder_id
                        .unwrap_or_else(|| remote_folder_id.to_string()),
                    thread_id,
                    subject: if subject_clean.is_empty() {
                        "(No subject)".to_string()
                    } else {
                        subject_clean
                    },
                    from_name,
                    from_email,
                    to_addrs: clean_zoho_addr(&m.to_address),
                    cc_addrs: clean_zoho_addr(&m.cc_address),
                    received_at,
                    unread: !seen,
                    starred,
                    has_attachments,
                    snippet: decode_html_entities(&m.summary).trim().to_string(),
                }
            })
            .collect())
    }

    async fn search_messages(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<RemoteMessageSummary>> {
        let search_key = build_zoho_search_key(query);
        if search_key.is_empty() || limit == 0 {
            return Ok(Vec::new());
        }
        let token = self.access_token().await?;
        let url = format!(
            "{}/api/accounts/{}/messages/search?searchKey={}&start=1&limit={}",
            mail_base_url(&self.dc),
            self.remote_account_id,
            urlencoding::encode(&search_key),
            limit.clamp(1, 100)
        );
        let resp = self
            .http
            .get(&url)
            .header("Authorization", Self::auth_header(&token))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Zoho search_messages failed ({status}): {txt}");
        }
        let raw_text = resp.text().await.unwrap_or_default();
        if raw_text.trim().is_empty() {
            return Ok(Vec::new());
        }
        let val: serde_json::Value = serde_json::from_str(&raw_text)
            .context("failed to parse Zoho search_messages JSON")?;
        let Some(data_arr) = val.get("data").and_then(|d| d.as_array()) else {
            return Ok(Vec::new());
        };

        let mut out = Vec::with_capacity(data_arr.len());
        for entry in data_arr {
            let Ok(m) = serde_json::from_value::<ZohoMessageSummary>(entry.clone()) else {
                continue;
            };
            if m.message_id.is_empty() {
                continue;
            }
            let seen = matches!(m.status.as_deref(), Some("1") | Some("read"));
            let starred = match m.flag_id.as_deref() {
                Some(f) if !f.is_empty() && f != "0" && f != "flag_not_set" => true,
                _ => matches!(m.status2.as_deref(), Some("1")),
            };
            let ms: i64 = m
                .received_time
                .parse::<i64>()
                .ok()
                .filter(|&v| v > 0)
                .or_else(|| m.sent_date_in_gmt.parse::<i64>().ok().filter(|&v| v > 0))
                .unwrap_or(0);
            let received_at = if ms > 10_000_000_000 { ms / 1000 } else { ms };
            let has_attachments = matches!(
                m.has_attachment.as_deref(),
                Some("1") | Some("true") | Some("yes")
            );
            let thread_id = m
                .thread_id
                .filter(|t| !t.is_empty())
                .unwrap_or_else(|| m.message_id.clone());
            let from_email = clean_zoho_addr(&m.from_address);
            let from_name_raw = decode_html_entities(&m.sender).trim().to_string();
            let from_name = if !from_name_raw.is_empty() {
                from_name_raw
            } else {
                from_email
                    .split('@')
                    .next()
                    .unwrap_or(&from_email)
                    .to_string()
            };
            let subject_clean = decode_html_entities(&m.subject).trim().to_string();
            out.push(RemoteMessageSummary {
                remote_id: m.message_id,
                remote_folder_id: m.folder_id.unwrap_or_default(),
                thread_id,
                subject: if subject_clean.is_empty() {
                    "(No subject)".to_string()
                } else {
                    subject_clean
                },
                from_name,
                from_email,
                to_addrs: clean_zoho_addr(&m.to_address),
                cc_addrs: clean_zoho_addr(&m.cc_address),
                received_at,
                unread: !seen,
                starred,
                has_attachments,
                snippet: decode_html_entities(&m.summary).trim().to_string(),
            });
        }
        Ok(out)
    }

    async fn fetch_message_body(
        &self,
        local_message_id: &str,
        remote_folder_id: &str,
        remote_message_id: &str,
    ) -> Result<RemoteMessageBody> {
        let token = self.access_token().await?;
        let base = mail_base_url(&self.dc);
        let content_url = format!(
            "{base}/api/accounts/{}/folders/{}/messages/{}/content",
            urlencoding::encode(&self.remote_account_id),
            urlencoding::encode(remote_folder_id),
            urlencoding::encode(remote_message_id),
        );
        let att_url = format!(
            "{base}/api/accounts/{}/folders/{}/messages/{}/attachmentinfo?includeInline=true",
            urlencoding::encode(&self.remote_account_id),
            urlencoding::encode(remote_folder_id),
            urlencoding::encode(remote_message_id),
        );

        let auth = Self::auth_header(&token);
        let (content_res, att_res) = tokio::join!(
            self.http.get(&content_url).header("Authorization", &auth).send(),
            self.http.get(&att_url).header("Authorization", &auth).send(),
        );

        let resp = content_res?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Zoho fetch_message_body failed ({status}): {txt}");
        }
        let env: ApiEnvelope<ZohoMessageContent> = resp.json().await?;
        let mut html = env.data.content.unwrap_or_default();
        let plain = strip_html_tags(&html);

        let parsed_atts: Vec<ZohoAttachmentMeta> = match att_res {
            Ok(r) if r.status().is_success() => {
                let val: serde_json::Value = r.json().await.unwrap_or_default();
                let arr = val
                    .get("data")
                    .and_then(|d| d.get("attachments"))
                    .cloned()
                    .unwrap_or(serde_json::Value::Array(vec![]));
                serde_json::from_value(arr).unwrap_or_default()
            }
            _ => Vec::new(),
        };

        // Resolve inline/signature images via Zoho's official OAuth `/inline` REST endpoint:
        // GET /api/accounts/{accountId}/folders/{folderId}/messages/{messageId}/inline?contentId={cid}&fileName={f}
        // (Zoho's `/mail/ImageDisplay` and `/zm/ImageDisplay` URLs require web cookies and fail with OAuth tokens.)
        let srcs = extract_img_srcs(&html);
        let mut inline_att_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
        for raw_src in srcs {
            let decoded_src = decode_html_entities(&raw_src);

            // Determine contentId + optional fileName from either `cid:...` or `ImageDisplay?...&cid=...&f=...`
            let (cid_opt, file_opt) = if let Some(cid_ref) = decoded_src.strip_prefix("cid:") {
                (
                    Some(cid_ref.trim().trim_matches(|c| c == '<' || c == '>').to_string()),
                    None,
                )
            } else if decoded_src.contains("ImageDisplay") {
                (
                    extract_query_param(&decoded_src, "cid")
                        .or_else(|| extract_query_param(&decoded_src, "contentId")),
                    extract_query_param(&decoded_src, "f")
                        .or_else(|| extract_query_param(&decoded_src, "fileName")),
                )
            } else {
                (None, None)
            };

            if let Some(cid_clean) = cid_opt {
                // Mark matching attachment as inline so it isn't duplicated in the attachments bar
                let matched_att = parsed_atts.iter().find(|a| {
                    a.cid
                        .as_deref()
                        .map(|c| {
                            c.trim_matches(|ch| ch == '<' || ch == '>')
                                .eq_ignore_ascii_case(&cid_clean)
                        })
                        .unwrap_or(false)
                        || a.attachment_name.eq_ignore_ascii_case(&cid_clean)
                        || file_opt
                            .as_deref()
                            .is_some_and(|f| a.attachment_name.eq_ignore_ascii_case(f))
                });
                if let Some(att) = matched_att {
                    inline_att_ids.insert(att.attachment_id.clone());
                }

                // 1) Try Zoho's official `/inline?contentId=...` OAuth endpoint
                let mut inline_url = format!(
                    "{base}/api/accounts/{}/folders/{}/messages/{}/inline?contentId={}",
                    self.remote_account_id,
                    remote_folder_id,
                    remote_message_id,
                    urlencoding::encode(&cid_clean),
                );
                if let Some(ref fname) = file_opt {
                    inline_url.push_str("&fileName=");
                    inline_url.push_str(&urlencoding::encode(fname));
                }

                let mut resolved_bytes: Option<(String, Vec<u8>)> = None;
                if let Ok(img_resp) = self
                    .http
                    .get(&inline_url)
                    .header("Authorization", &auth)
                    .send()
                    .await
                {
                    if img_resp.status().is_success() {
                        let ct = img_resp
                            .headers()
                            .get(reqwest::header::CONTENT_TYPE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .split(';')
                            .next()
                            .unwrap_or("")
                            .to_string();
                        if !ct.starts_with("text/html") && !ct.starts_with("application/json") {
                            if let Ok(bytes) = img_resp.bytes().await {
                                if !bytes.is_empty() && bytes.len() <= 5 * 1024 * 1024 {
                                    let mime = if ct.starts_with("image/") {
                                        ct
                                    } else {
                                        file_opt
                                            .as_deref()
                                            .map(guess_mime_from_filename)
                                            .unwrap_or("image/png")
                                            .to_string()
                                    };
                                    resolved_bytes = Some((mime, bytes.to_vec()));
                                }
                            }
                        }
                    }
                }

                // 2) Fallback: if `/inline` missed, download via attachmentId if matched
                if resolved_bytes.is_none() {
                    if let Some(att) = matched_att {
                        if let Ok(bytes) = self
                            .download_attachment(
                                remote_folder_id,
                                remote_message_id,
                                &att.attachment_id,
                            )
                            .await
                        {
                            if !bytes.is_empty() && bytes.len() <= 5 * 1024 * 1024 {
                                let mime = guess_mime_from_filename(&att.attachment_name).to_string();
                                resolved_bytes = Some((mime, bytes));
                            }
                        }
                    }
                }

                if let Some((mime, bytes)) = resolved_bytes {
                    let data_uri = format!("data:{mime};base64,{}", STANDARD.encode(&bytes));
                    html = html.replace(&raw_src, &data_uri);
                }
            }
        }

        let attachments = parsed_atts
            .into_iter()
            .filter(|a| !a.attachment_id.is_empty())
            .map(|a| {
                let is_inline = inline_att_ids.contains(&a.attachment_id) || a.cid.is_some();
                let ct = guess_mime_from_filename(&a.attachment_name).to_string();
                AttachmentMeta {
                    id: Uuid::new_v4().to_string(),
                    message_id: local_message_id.to_string(),
                    remote_id: a.attachment_id,
                    filename: a.attachment_name,
                    content_type: ct,
                    size_bytes: a.attachment_size.unwrap_or(0),
                    is_inline,
                }
            })
            .collect();

        Ok(RemoteMessageBody {
            body_html: Some(html),
            body_text: Some(plain),
            attachments,
            to_addrs: None,
            cc_addrs: None,
            bcc_addrs: None,
        })
    }

    async fn download_attachment(
        &self,
        remote_folder_id: &str,
        remote_message_id: &str,
        remote_attachment_id: &str,
    ) -> Result<Vec<u8>> {
        let token = self.access_token().await?;
        let url = format!(
            "{}/api/accounts/{}/folders/{}/messages/{}/attachments/{}",
            mail_base_url(&self.dc),
            urlencoding::encode(&self.remote_account_id),
            urlencoding::encode(remote_folder_id),
            urlencoding::encode(remote_message_id),
            urlencoding::encode(remote_attachment_id),
        );
        let resp = self
            .http
            .get(&url)
            .header("Authorization", Self::auth_header(&token))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Zoho download_attachment failed ({status}): {txt}");
        }
        Ok(resp.bytes().await?.to_vec())
    }

    async fn set_unread(&self, remote_message_id: &str, unread: bool) -> Result<()> {
        let token = self.access_token().await?;
        let url = format!(
            "{}/api/accounts/{}/updatemessage",
            mail_base_url(&self.dc),
            self.remote_account_id
        );
        let mode = if unread {
            "markAsUnread"
        } else {
            "markAsRead"
        };
        let resp = self
            .http
            .put(&url)
            .header("Authorization", Self::auth_header(&token))
            .json(&serde_json::json!({
                "mode": mode,
                "messageId": [remote_message_id],
            }))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Zoho set_unread failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn set_starred(&self, remote_message_id: &str, starred: bool) -> Result<()> {
        let token = self.access_token().await?;
        let url = format!(
            "{}/api/accounts/{}/updatemessage",
            mail_base_url(&self.dc),
            self.remote_account_id
        );
        let flag = if starred { "important" } else { "flag_not_set" };
        let resp = self
            .http
            .put(&url)
            .header("Authorization", Self::auth_header(&token))
            .json(&serde_json::json!({
                "mode": "setFlag",
                "flag": flag,
                "messageId": [remote_message_id],
            }))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Zoho set_starred failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn move_message(
        &self,
        remote_message_id: &str,
        dest_remote_folder_id: &str,
    ) -> Result<()> {
        let token = self.access_token().await?;
        let url = format!(
            "{}/api/accounts/{}/updatemessage",
            mail_base_url(&self.dc),
            self.remote_account_id
        );
        let resp = self
            .http
            .put(&url)
            .header("Authorization", Self::auth_header(&token))
            .json(&serde_json::json!({
                "mode": "moveMessage",
                "destfolderId": dest_remote_folder_id,
                "messageId": [remote_message_id],
            }))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Zoho move_message failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn delete_message(&self, remote_folder_id: &str, remote_message_id: &str) -> Result<()> {
        let token = self.access_token().await?;
        let url = format!(
            "{}/api/accounts/{}/folders/{}/messages/{}",
            mail_base_url(&self.dc),
            urlencoding::encode(&self.remote_account_id),
            urlencoding::encode(remote_folder_id),
            urlencoding::encode(remote_message_id),
        );
        let resp = self
            .http
            .delete(&url)
            .header("Authorization", Self::auth_header(&token))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Zoho delete_message failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn send_mail(&self, from_address: &str, req: &SendMailRequest) -> Result<()> {
        let (mut body_html, inline_images) = extract_inline_data_images(&req.body_html);
        for img in inline_images {
            let up = self
                .upload_attachment(&img.filename, img.data, true)
                .await?;
            // Zoho Mail's composer embeds inline images via the `ImageSignature` URL
            // returned by `isInline=true` upload (and must NOT include them in `attachments`,
            // otherwise Zoho sends them as regular downloadable attachments).
            let inline_src = up
                .url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|u| u.to_string())
                .unwrap_or_else(|| {
                    format!(
                        "/zm/ImageSignature?fileName={}&accountId={}&storeName={}&frm=c",
                        urlencoding::encode(&up.attachment_name),
                        urlencoding::encode(&self.remote_account_id),
                        urlencoding::encode(&up.store_name),
                    )
                });
            body_html = body_html.replace(&format!("cid:{}", img.content_id), &inline_src);
        }

        let mut uploaded = Vec::with_capacity(req.attachments.len());
        for att in &req.attachments {
            let bytes = STANDARD
                .decode(&att.data_base64)
                .with_context(|| format!("invalid base64 for attachment {}", att.filename))?;
            uploaded.push(self.upload_attachment(&att.filename, bytes, false).await?);
        }

        let token = self.access_token().await?;
        let url = format!(
            "{}/api/accounts/{}/messages",
            mail_base_url(&self.dc),
            self.remote_account_id
        );

        let mut payload = serde_json::json!({
            "fromAddress": from_address,
            "toAddress": req.to,
            "subject": req.subject,
            "content": body_html,
            "mailFormat": "html",
        });
        let obj = payload.as_object_mut().unwrap();
        if let Some(cc) = &req.cc {
            if !cc.trim().is_empty() {
                obj.insert("ccAddress".into(), serde_json::json!(cc));
            }
        }
        if let Some(bcc) = &req.bcc {
            if !bcc.trim().is_empty() {
                obj.insert("bccAddress".into(), serde_json::json!(bcc));
            }
        }
        if req.is_draft {
            obj.insert("mode".into(), serde_json::json!("saveDraft"));
        }
        if !uploaded.is_empty() {
            obj.insert("attachments".into(), serde_json::to_value(&uploaded)?);
        }

        let resp = self
            .http
            .post(&url)
            .header("Authorization", Self::auth_header(&token))
            .json(&payload)
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Zoho send_mail failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn list_contacts(&self) -> Result<Vec<RemoteContact>> {
        // Best-effort fetch from Zoho Contacts API if available on the token;
        // gracefully returns empty Vec if the token only has Mail scopes.
        let token = self.access_token().await?;
        let url = format!("https://contacts.zoho.{}/api/v1/contacts", self.dc);
        let resp = match self
            .http
            .get(&url)
            .header("Authorization", Self::auth_header(&token))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r,
            _ => return Ok(Vec::new()),
        };
        let val: serde_json::Value = resp.json().await.unwrap_or_default();
        let mut out = Vec::new();
        if let Some(arr) = val.get("data").and_then(|d| d.as_array()) {
            for item in arr {
                let email = item
                    .get("email")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if email.is_empty() {
                    continue;
                }
                let name = item
                    .get("fullName")
                    .or_else(|| item.get("firstName"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let phone = item
                    .get("mobile")
                    .or_else(|| item.get("phone"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let company = item
                    .get("company")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let remote_id = item
                    .get("zuid")
                    .or_else(|| item.get("id"))
                    .and_then(|v| v.as_str())
                    .unwrap_or(&email)
                    .to_string();
                out.push(RemoteContact {
                    remote_id,
                    input: ContactInput {
                        id: None,
                        account_id: None,
                        name,
                        email,
                        phone,
                        company,
                        notes: String::new(),
                    },
                });
            }
        }
        Ok(out)
    }
}

fn build_zoho_search_key(query: &str) -> String {
    let mut clauses: Vec<String> = Vec::new();
    let mut free_terms: Vec<String> = Vec::new();

    for token in query.split_whitespace() {
        let lower = token.to_ascii_lowercase();
        if let Some(v) = lower.strip_prefix("from:") {
            if !v.is_empty() {
                clauses.push(format!("sender:{}", &token[5..]));
            }
        } else if let Some(v) = lower.strip_prefix("to:") {
            if !v.is_empty() {
                clauses.push(format!("to:{}", &token[3..]));
            }
        } else if let Some(v) = lower.strip_prefix("subject:") {
            if !v.is_empty() {
                clauses.push(format!("subject:{}", &token[8..]));
            }
        } else if lower == "has:attachment" {
            clauses.push("has:attachment".into());
        } else if lower == "is:unread" {
            clauses.push("status:unread".into());
        } else if lower == "is:read" {
            clauses.push("status:read".into());
        } else if let Some(v) = lower.strip_prefix("after:") {
            if let Ok(date) = chrono::NaiveDate::parse_from_str(v, "%Y-%m-%d") {
                clauses.push(format!("fromDate:{}", date.format("%d-%b-%Y")));
            }
        } else if let Some(v) = lower.strip_prefix("before:") {
            if let Ok(date) = chrono::NaiveDate::parse_from_str(v, "%Y-%m-%d") {
                clauses.push(format!("toDate:{}", date.format("%d-%b-%Y")));
            }
        } else if let Some(v) = lower.strip_prefix("filename:") {
            if !v.is_empty() {
                free_terms.push(token[9..].to_string());
            }
        } else if lower.starts_with("in:") || lower == "is:starred" {
            continue;
        } else {
            free_terms.push(token.to_string());
        }
    }

    if !free_terms.is_empty() {
        clauses.push(format!("entire:{}", free_terms.join(" ")));
    }
    clauses.join("::")
}
