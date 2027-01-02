use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use async_trait::async_trait;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use reqwest::Client;
use serde::Deserialize;
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::models::{AttachmentMeta, ContactInput, SendMailRequest};
use crate::providers::zoho::guess_mime_from_filename;
use crate::providers::{
    MailProvider, RemoteContact, RemoteFolder, RemoteMessageBody, RemoteMessageSummary,
    build_http_client, extract_inline_data_images, strip_html_tags,
};
use crate::secrets::{account_refresh_token_key, set_secret};

pub const MS_OAUTH_SCOPES: &str = "offline_access User.Read Mail.ReadWrite Mail.Send Contacts.Read";

const GRAPH_BASE: &str = "https://graph.microsoft.com/v1.0";

#[derive(Debug, Clone)]
pub struct MicrosoftOAuthTokens {
    pub access_token: String,
    pub refresh_token: String,
}

#[derive(Debug, Clone)]
pub struct MicrosoftProfile {
    pub id: String,
    pub email: String,
    pub display_name: String,
}

#[derive(Debug, Clone)]
struct CachedToken {
    access_token: String,
    expires_at: Instant,
}

#[derive(Debug, Deserialize)]
struct MsTokenResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    error: Option<String>,
    error_description: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GraphUser {
    #[serde(default)]
    id: String,
    #[serde(rename = "displayName")]
    display_name: Option<String>,
    mail: Option<String>,
    #[serde(rename = "userPrincipalName")]
    user_principal_name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GraphListResponse<T> {
    #[serde(default = "Vec::new")]
    value: Vec<T>,
}

#[derive(Debug, Deserialize)]
struct GraphMailFolder {
    id: String,
    #[serde(rename = "displayName", default)]
    display_name: String,
}

#[derive(Debug, Deserialize)]
struct GraphEmailAddress {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    address: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GraphRecipient {
    #[serde(rename = "emailAddress")]
    email_address: Option<GraphEmailAddress>,
}

#[derive(Debug, Deserialize)]
struct GraphFlag {
    #[serde(rename = "flagStatus")]
    flag_status: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GraphMessageSummary {
    id: String,
    #[serde(rename = "conversationId")]
    conversation_id: Option<String>,
    #[serde(rename = "parentFolderId", default)]
    parent_folder_id: Option<String>,
    subject: Option<String>,
    #[serde(rename = "bodyPreview")]
    body_preview: Option<String>,
    from: Option<GraphRecipient>,
    #[serde(rename = "toRecipients", default)]
    to_recipients: Vec<GraphRecipient>,
    #[serde(rename = "ccRecipients", default)]
    cc_recipients: Vec<GraphRecipient>,
    #[serde(rename = "receivedDateTime")]
    received_date_time: Option<String>,
    #[serde(rename = "isRead", default)]
    is_read: bool,
    flag: Option<GraphFlag>,
    #[serde(rename = "hasAttachments", default)]
    has_attachments: bool,
}

#[derive(Debug, Deserialize)]
struct GraphItemBody {
    #[serde(rename = "contentType", default)]
    content_type: String,
    #[serde(default)]
    content: String,
}

#[derive(Debug, Deserialize)]
struct GraphMessageBodyResponse {
    body: Option<GraphItemBody>,
}

#[derive(Debug, Deserialize)]
struct GraphAttachment {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(rename = "contentType", default)]
    content_type: Option<String>,
    #[serde(default)]
    size: Option<i64>,
    #[serde(rename = "isInline", default)]
    is_inline: bool,
    #[serde(rename = "contentId", default)]
    content_id: Option<String>,
    #[serde(rename = "contentBytes", default)]
    content_bytes: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GraphContact {
    #[serde(default)]
    id: String,
    #[serde(rename = "displayName", default)]
    display_name: Option<String>,
    #[serde(rename = "emailAddresses", default)]
    email_addresses: Vec<GraphEmailAddress>,
    #[serde(rename = "mobilePhone", default)]
    mobile_phone: Option<String>,
    #[serde(rename = "companyName", default)]
    company_name: Option<String>,
}

fn normalized_tenant(tenant: &str) -> &str {
    let t = tenant.trim();
    if t.is_empty() { "common" } else { t }
}

pub fn authorize_url(
    tenant: &str,
    client_id: &str,
    redirect_uri: &str,
    state: &str,
    code_challenge: &str,
) -> String {
    let t = normalized_tenant(tenant);
    format!(
        "https://login.microsoftonline.com/{}/oauth2/v2.0/authorize?client_id={}&response_type=code&redirect_uri={}&response_mode=query&scope={}&state={}&code_challenge={}&code_challenge_method=S256",
        urlencoding::encode(t),
        urlencoding::encode(client_id),
        urlencoding::encode(redirect_uri),
        urlencoding::encode(MS_OAUTH_SCOPES),
        urlencoding::encode(state),
        urlencoding::encode(code_challenge),
    )
}

pub async fn exchange_code(
    tenant: &str,
    client_id: &str,
    client_secret: &str,
    code: &str,
    redirect_uri: &str,
    code_verifier: &str,
) -> Result<MicrosoftOAuthTokens> {
    let http = build_http_client(false)?;
    let t = normalized_tenant(tenant);
    let url = format!(
        "https://login.microsoftonline.com/{}/oauth2/v2.0/token",
        urlencoding::encode(t)
    );

    let mut form = vec![
        ("grant_type", "authorization_code"),
        ("client_id", client_id),
        ("code", code),
        ("redirect_uri", redirect_uri),
        ("code_verifier", code_verifier),
        ("scope", MS_OAUTH_SCOPES),
    ];
    if !client_secret.is_empty() {
        form.push(("client_secret", client_secret));
    }

    let resp = http
        .post(&url)
        .form(&form)
        .send()
        .await
        .context("failed to reach Microsoft OAuth token endpoint")?;
    let status = resp.status();
    let body: MsTokenResponse = resp
        .json()
        .await
        .context("failed to parse Microsoft OAuth token response")?;
    if let Some(err) = body.error {
        let desc = body.error_description.unwrap_or_default();
        bail!("Microsoft OAuth error ({status}): {err} {desc}");
    }
    let access_token = body
        .access_token
        .ok_or_else(|| anyhow!("Microsoft OAuth response missing access_token"))?;
    let refresh_token = body
        .refresh_token
        .ok_or_else(|| anyhow!("Microsoft OAuth response missing refresh_token"))?;
    Ok(MicrosoftOAuthTokens {
        access_token,
        refresh_token,
    })
}

pub async fn fetch_profile(access_token: &str) -> Result<MicrosoftProfile> {
    let http = build_http_client(false)?;
    let resp = http
        .get(format!("{GRAPH_BASE}/me"))
        .bearer_auth(access_token)
        .send()
        .await
        .context("failed to call Microsoft Graph /me")?;
    let status = resp.status();
    if !status.is_success() {
        let txt = resp.text().await.unwrap_or_default();
        bail!("Microsoft Graph /me failed ({status}): {txt}");
    }
    let user: GraphUser = resp.json().await?;
    let email = user
        .mail
        .filter(|e| !e.trim().is_empty())
        .or_else(|| user.user_principal_name.filter(|e| !e.trim().is_empty()))
        .ok_or_else(|| anyhow!("Microsoft Graph /me response missing email"))?;
    let display_name = user
        .display_name
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| email.split('@').next().unwrap_or(&email).to_string());
    Ok(MicrosoftProfile {
        id: user.id,
        email,
        display_name,
    })
}

#[derive(Debug, Clone)]
pub struct MicrosoftProvider {
    http: Client,
    account_id: Option<String>,
    tenant: String,
    client_id: String,
    client_secret: String,
    refresh_token: Arc<Mutex<String>>,
    token: Arc<Mutex<Option<CachedToken>>>,
}

impl MicrosoftProvider {
    pub fn new(
        tenant: String,
        client_id: String,
        client_secret: String,
        refresh_token: String,
    ) -> Self {
        let tenant = normalized_tenant(&tenant).to_string();
        Self {
            http: build_http_client(false).unwrap_or_else(|_| Client::new()),
            account_id: None,
            tenant,
            client_id,
            client_secret,
            refresh_token: Arc::new(Mutex::new(refresh_token)),
            token: Arc::new(Mutex::new(None)),
        }
    }

    pub fn with_account_id(mut self, account_id: String) -> Self {
        self.account_id = Some(account_id);
        self
    }

    async fn access_token(&self) -> Result<String> {
        let mut guard = self.token.lock().await;
        if let Some(tok) = guard.as_ref() {
            if Instant::now() + Duration::from_secs(60) < tok.expires_at {
                return Ok(tok.access_token.clone());
            }
        }
        let current_refresh = self.refresh_token.lock().await.clone();
        let url = format!(
            "https://login.microsoftonline.com/{}/oauth2/v2.0/token",
            urlencoding::encode(&self.tenant)
        );
        let mut form = vec![
            ("grant_type", "refresh_token"),
            ("client_id", self.client_id.as_str()),
            ("refresh_token", current_refresh.as_str()),
            ("scope", MS_OAUTH_SCOPES),
        ];
        if !self.client_secret.is_empty() {
            form.push(("client_secret", self.client_secret.as_str()));
        }

        let resp = self
            .http
            .post(&url)
            .form(&form)
            .send()
            .await
            .context("failed to refresh Microsoft OAuth token")?;
        let status = resp.status();
        let body: MsTokenResponse = resp
            .json()
            .await
            .context("failed to parse Microsoft token refresh response")?;
        if let Some(err) = body.error {
            let desc = body.error_description.unwrap_or_default();
            bail!("Microsoft token refresh error ({status}): {err} {desc}");
        }
        if let Some(new_refresh) = body.refresh_token.filter(|s| !s.trim().is_empty()) {
            *self.refresh_token.lock().await = new_refresh.clone();
            if let Some(ref acc_id) = self.account_id {
                let _ = set_secret(&account_refresh_token_key(acc_id), &new_refresh);
            }
        }
        let access_token = body
            .access_token
            .ok_or_else(|| anyhow!("Microsoft token refresh missing access_token"))?;
        let expires_in = body.expires_in.unwrap_or(3600);
        *guard = Some(CachedToken {
            access_token: access_token.clone(),
            expires_at: Instant::now() + Duration::from_secs(expires_in),
        });
        Ok(access_token)
    }
}

fn classify_ms_folder(name: &str) -> (&'static str, i64) {
    match name.trim().to_ascii_lowercase().as_str() {
        "inbox" => ("inbox", 1),
        "sent items" | "sent" => ("sent", 2),
        "drafts" => ("drafts", 3),
        "outbox" => ("outbox", 4),
        "archive" => ("archive", 5),
        "junk email" | "junk" | "spam" => ("spam", 6),
        "deleted items" | "trash" => ("trash", 7),
        _ => ("custom", 50),
    }
}

fn format_recipients(recipients: &[GraphRecipient]) -> String {
    recipients
        .iter()
        .filter_map(|r| {
            let ea = r.email_address.as_ref()?;
            let addr = ea.address.as_deref().unwrap_or("").trim();
            if addr.is_empty() {
                return None;
            }
            let name = ea.name.as_deref().unwrap_or("").trim();
            if !name.is_empty() && !name.eq_ignore_ascii_case(addr) {
                Some(format!("{name} <{addr}>"))
            } else {
                Some(addr.to_string())
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn parse_recipient_list(raw: &str) -> Vec<serde_json::Value> {
    raw.split([',', ';'])
        .filter_map(|part| {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                return None;
            }
            let addr = if let (Some(lt), Some(gt)) = (trimmed.rfind('<'), trimmed.rfind('>')) {
                if lt < gt {
                    trimmed[lt + 1..gt].trim()
                } else {
                    trimmed
                }
            } else {
                trimmed
            };
            if addr.is_empty() {
                None
            } else {
                Some(serde_json::json!({
                    "emailAddress": { "address": addr }
                }))
            }
        })
        .collect()
}

fn replace_cid_case_insensitive(html: &str, cid: &str, data_uri: &str) -> String {
    let needle = format!("cid:{}", cid.to_ascii_lowercase());
    let lower = html.to_ascii_lowercase();
    if !lower.contains(&needle) {
        return html.to_string();
    }
    let mut out = String::with_capacity(html.len() + data_uri.len());
    let mut pos = 0;
    while let Some(found) = lower[pos..].find(&needle) {
        out.push_str(&html[pos..pos + found]);
        out.push_str(data_uri);
        pos += found + needle.len();
    }
    out.push_str(&html[pos..]);
    out
}

#[async_trait]
impl MailProvider for MicrosoftProvider {
    async fn list_folders(&self) -> Result<Vec<RemoteFolder>> {
        let token = self.access_token().await?;
        let url = format!("{GRAPH_BASE}/me/mailFolders?$top=100");
        let resp = self.http.get(&url).bearer_auth(&token).send().await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Microsoft list_folders failed ({status}): {txt}");
        }
        let body: GraphListResponse<GraphMailFolder> = resp.json().await?;
        let mut folders: Vec<RemoteFolder> = body
            .value
            .into_iter()
            .map(|f| {
                let (role, sort_order) = classify_ms_folder(&f.display_name);
                RemoteFolder {
                    remote_id: f.id,
                    name: f.display_name,
                    role: role.to_string(),
                    sort_order,
                }
            })
            .collect();
        folders.sort_by_key(|f| (f.sort_order, f.name.to_lowercase()));
        Ok(folders)
    }

    async fn create_folder(&self, name: &str) -> Result<RemoteFolder> {
        let token = self.access_token().await?;
        let url = format!("{GRAPH_BASE}/me/mailFolders");
        let resp = self
            .http
            .post(&url)
            .bearer_auth(&token)
            .json(&serde_json::json!({ "displayName": name }))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Microsoft create_folder failed ({status}): {txt}");
        }
        let folder: GraphMailFolder = resp.json().await?;
        Ok(RemoteFolder {
            remote_id: folder.id,
            name: folder.display_name,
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
            "{GRAPH_BASE}/me/mailFolders/{}",
            urlencoding::encode(remote_folder_id)
        );
        let resp = self
            .http
            .patch(&url)
            .bearer_auth(&token)
            .json(&serde_json::json!({ "displayName": new_name }))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Microsoft rename_folder failed ({status}): {txt}");
        }
        Ok(None)
    }

    async fn delete_folder(&self, remote_folder_id: &str) -> Result<()> {
        let token = self.access_token().await?;
        let url = format!(
            "{GRAPH_BASE}/me/mailFolders/{}",
            urlencoding::encode(remote_folder_id)
        );
        let resp = self.http.delete(&url).bearer_auth(&token).send().await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Microsoft delete_folder failed ({status}): {txt}");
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
        let skip = start.saturating_sub(1);
        let url = format!(
            "{GRAPH_BASE}/me/mailFolders/{}/messages?$top={}&$skip={}&$orderby=receivedDateTime%20desc&$select=id,conversationId,subject,bodyPreview,from,toRecipients,ccRecipients,receivedDateTime,isRead,flag,hasAttachments",
            urlencoding::encode(remote_folder_id),
            limit,
            skip,
        );
        let resp = self.http.get(&url).bearer_auth(&token).send().await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Microsoft list_messages failed ({status}): {txt}");
        }
        let body: GraphListResponse<GraphMessageSummary> = resp.json().await?;
        Ok(body
            .value
            .into_iter()
            .map(|m| {
                let from_email = m
                    .from
                    .as_ref()
                    .and_then(|r| r.email_address.as_ref())
                    .and_then(|e| e.address.as_deref())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let from_name_raw = m
                    .from
                    .as_ref()
                    .and_then(|r| r.email_address.as_ref())
                    .and_then(|e| e.name.as_deref())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let from_name = if !from_name_raw.is_empty() {
                    from_name_raw
                } else {
                    from_email
                        .split('@')
                        .next()
                        .unwrap_or(&from_email)
                        .to_string()
                };
                let subject_raw = m.subject.unwrap_or_default();
                let subject = if subject_raw.trim().is_empty() {
                    "(No subject)".to_string()
                } else {
                    subject_raw.trim().to_string()
                };
                let received_at = m
                    .received_date_time
                    .as_deref()
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                    .map(|dt| dt.timestamp())
                    .unwrap_or(0);
                let starred = m
                    .flag
                    .as_ref()
                    .and_then(|f| f.flag_status.as_deref())
                    .map(|s| s.eq_ignore_ascii_case("flagged"))
                    .unwrap_or(false);
                let thread_id = m
                    .conversation_id
                    .filter(|c| !c.is_empty())
                    .unwrap_or_else(|| m.id.clone());

                RemoteMessageSummary {
                    remote_id: m.id,
                    remote_folder_id: remote_folder_id.to_string(),
                    thread_id,
                    subject,
                    from_name,
                    from_email,
                    to_addrs: format_recipients(&m.to_recipients),
                    cc_addrs: format_recipients(&m.cc_recipients),
                    received_at,
                    unread: !m.is_read,
                    starred,
                    has_attachments: m.has_attachments,
                    snippet: m.body_preview.unwrap_or_default().trim().to_string(),
                }
            })
            .collect())
    }

    async fn search_messages(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<RemoteMessageSummary>> {
        let mut parts: Vec<String> = Vec::new();
        for token in query.split_whitespace() {
            let lower = token.to_ascii_lowercase();
            if lower == "has:attachment" {
                parts.push("hasAttachments:true".into());
            } else if lower.starts_with("in:")
                || lower.starts_with("is:")
                || lower.starts_with("after:")
                || lower.starts_with("before:")
                || lower.starts_with("date:")
            {
                continue;
            } else {
                parts.push(token.replace('"', ""));
            }
        }
        let search_expr = parts.join(" ");
        if search_expr.trim().is_empty() || limit == 0 {
            return Ok(Vec::new());
        }

        let token = self.access_token().await?;
        let url = format!(
            "{GRAPH_BASE}/me/messages?$search={}&$top={}&$select=id,conversationId,parentFolderId,subject,bodyPreview,from,toRecipients,ccRecipients,receivedDateTime,isRead,flag,hasAttachments",
            urlencoding::encode(&format!("\"{search_expr}\"")),
            limit.clamp(1, 100),
        );
        let resp = self
            .http
            .get(&url)
            .bearer_auth(&token)
            .header("ConsistencyLevel", "eventual")
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Microsoft search_messages failed ({status}): {txt}");
        }
        let body: GraphListResponse<GraphMessageSummary> = resp.json().await?;
        Ok(body
            .value
            .into_iter()
            .map(|m| {
                let from_email = m
                    .from
                    .as_ref()
                    .and_then(|r| r.email_address.as_ref())
                    .and_then(|e| e.address.as_deref())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let from_name_raw = m
                    .from
                    .as_ref()
                    .and_then(|r| r.email_address.as_ref())
                    .and_then(|e| e.name.as_deref())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let from_name = if !from_name_raw.is_empty() {
                    from_name_raw
                } else {
                    from_email
                        .split('@')
                        .next()
                        .unwrap_or(&from_email)
                        .to_string()
                };
                let subject_raw = m.subject.unwrap_or_default();
                let subject = if subject_raw.trim().is_empty() {
                    "(No subject)".to_string()
                } else {
                    subject_raw.trim().to_string()
                };
                let received_at = m
                    .received_date_time
                    .as_deref()
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                    .map(|dt| dt.timestamp())
                    .unwrap_or(0);
                let starred = m
                    .flag
                    .as_ref()
                    .and_then(|f| f.flag_status.as_deref())
                    .map(|s| s.eq_ignore_ascii_case("flagged"))
                    .unwrap_or(false);
                let thread_id = m
                    .conversation_id
                    .filter(|c| !c.is_empty())
                    .unwrap_or_else(|| m.id.clone());

                RemoteMessageSummary {
                    remote_id: m.id,
                    remote_folder_id: m.parent_folder_id.unwrap_or_default(),
                    thread_id,
                    subject,
                    from_name,
                    from_email,
                    to_addrs: format_recipients(&m.to_recipients),
                    cc_addrs: format_recipients(&m.cc_recipients),
                    received_at,
                    unread: !m.is_read,
                    starred,
                    has_attachments: m.has_attachments,
                    snippet: m.body_preview.unwrap_or_default().trim().to_string(),
                }
            })
            .collect())
    }

    async fn fetch_message_body(
        &self,
        local_message_id: &str,
        remote_folder_id: &str,
        remote_message_id: &str,
    ) -> Result<RemoteMessageBody> {
        let token = self.access_token().await?;
        let encoded_id = urlencoding::encode(remote_message_id);
        let msg_url = format!("{GRAPH_BASE}/me/messages/{encoded_id}?$select=body");
        let att_url = format!(
            "{GRAPH_BASE}/me/messages/{encoded_id}/attachments?$select=id,name,contentType,size,isInline,contentId"
        );

        let (msg_res, att_res) = tokio::join!(
            self.http.get(&msg_url).bearer_auth(&token).send(),
            self.http.get(&att_url).bearer_auth(&token).send(),
        );

        let resp = msg_res?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Microsoft fetch_message_body failed ({status}): {txt}");
        }
        let msg_body: GraphMessageBodyResponse = resp.json().await?;
        let (mut body_html, mut body_text) = match msg_body.body {
            Some(b) if b.content_type.eq_ignore_ascii_case("html") => {
                let plain = strip_html_tags(&b.content);
                (Some(b.content), Some(plain))
            }
            Some(b) => (None, Some(b.content)),
            None => (None, None),
        };

        let raw_atts: Vec<GraphAttachment> = match att_res {
            Ok(r) if r.status().is_success() => r
                .json::<GraphListResponse<GraphAttachment>>()
                .await
                .map(|l| l.value)
                .unwrap_or_default(),
            _ => Vec::new(),
        };

        if let Some(ref mut html) = body_html {
            for att in &raw_atts {
                let Some(ref raw_cid) = att.content_id else {
                    continue;
                };
                let cid = raw_cid.trim().trim_matches(|c| c == '<' || c == '>');
                if cid.is_empty() {
                    continue;
                }
                let needle = format!("cid:{}", cid.to_ascii_lowercase());
                if !html.to_ascii_lowercase().contains(&needle) {
                    continue;
                }
                let mime = att
                    .content_type
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| {
                        guess_mime_from_filename(att.name.as_deref().unwrap_or("image.png"))
                    });
                if !mime.to_ascii_lowercase().starts_with("image/") {
                    continue;
                }

                let b64_data = if let Some(ref cb) = att.content_bytes {
                    if !cb.is_empty() {
                        Some(cb.clone())
                    } else {
                        None
                    }
                } else if !att.id.is_empty() {
                    self.download_attachment(remote_folder_id, remote_message_id, &att.id)
                        .await
                        .ok()
                        .filter(|b| !b.is_empty() && b.len() <= 5 * 1024 * 1024)
                        .map(|b| STANDARD.encode(&b))
                } else {
                    None
                };

                if let Some(b64) = b64_data {
                    let data_uri = format!("data:{mime};base64,{b64}");
                    *html = replace_cid_case_insensitive(html, cid, &data_uri);
                }
            }
        }

        if body_text.is_none() {
            body_text = body_html.as_deref().map(strip_html_tags);
        }

        let attachments = raw_atts
            .into_iter()
            .filter(|a| !a.id.is_empty())
            .map(|a| {
                let filename = a
                    .name
                    .filter(|n| !n.trim().is_empty())
                    .unwrap_or_else(|| "attachment".to_string());
                let content_type = a
                    .content_type
                    .filter(|c| !c.trim().is_empty())
                    .unwrap_or_else(|| guess_mime_from_filename(&filename).to_string());
                AttachmentMeta {
                    id: Uuid::new_v4().to_string(),
                    message_id: local_message_id.to_string(),
                    remote_id: a.id,
                    filename,
                    content_type,
                    size_bytes: a.size.unwrap_or(0),
                    is_inline: a.is_inline,
                }
            })
            .collect();

        Ok(RemoteMessageBody {
            body_html,
            body_text,
            attachments,
            to_addrs: None,
            cc_addrs: None,
            bcc_addrs: None,
        })
    }

    async fn download_attachment(
        &self,
        _remote_folder_id: &str,
        remote_message_id: &str,
        remote_attachment_id: &str,
    ) -> Result<Vec<u8>> {
        let token = self.access_token().await?;
        let url = format!(
            "{GRAPH_BASE}/me/messages/{}/attachments/{}",
            urlencoding::encode(remote_message_id),
            urlencoding::encode(remote_attachment_id),
        );
        let resp = self.http.get(&url).bearer_auth(&token).send().await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Microsoft download_attachment failed ({status}): {txt}");
        }
        let att: GraphAttachment = resp.json().await?;
        let b64 = att
            .content_bytes
            .ok_or_else(|| anyhow!("Microsoft attachment response missing contentBytes"))?;
        STANDARD
            .decode(b64.trim())
            .context("failed to decode Microsoft attachment contentBytes")
    }

    async fn set_unread(&self, remote_message_id: &str, unread: bool) -> Result<()> {
        let token = self.access_token().await?;
        let url = format!(
            "{GRAPH_BASE}/me/messages/{}",
            urlencoding::encode(remote_message_id)
        );
        let resp = self
            .http
            .patch(&url)
            .bearer_auth(&token)
            .json(&serde_json::json!({ "isRead": !unread }))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Microsoft set_unread failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn set_starred(&self, remote_message_id: &str, starred: bool) -> Result<()> {
        let token = self.access_token().await?;
        let url = format!(
            "{GRAPH_BASE}/me/messages/{}",
            urlencoding::encode(remote_message_id)
        );
        let flag_status = if starred { "flagged" } else { "notFlagged" };
        let resp = self
            .http
            .patch(&url)
            .bearer_auth(&token)
            .json(&serde_json::json!({ "flag": { "flagStatus": flag_status } }))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Microsoft set_starred failed ({status}): {txt}");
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
            "{GRAPH_BASE}/me/messages/{}/move",
            urlencoding::encode(remote_message_id)
        );
        let resp = self
            .http
            .post(&url)
            .bearer_auth(&token)
            .json(&serde_json::json!({ "destinationId": dest_remote_folder_id }))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Microsoft move_message failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn delete_message(&self, _remote_folder_id: &str, remote_message_id: &str) -> Result<()> {
        let token = self.access_token().await?;
        let url = format!(
            "{GRAPH_BASE}/me/messages/{}",
            urlencoding::encode(remote_message_id)
        );
        let resp = self.http.delete(&url).bearer_auth(&token).send().await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Microsoft delete_message failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn send_mail(&self, _from_address: &str, req: &SendMailRequest) -> Result<()> {
        let token = self.access_token().await?;
        let (body_html, inline_images) = extract_inline_data_images(&req.body_html);

        let mut message = serde_json::json!({
            "subject": req.subject,
            "body": {
                "contentType": "HTML",
                "content": body_html,
            },
            "toRecipients": parse_recipient_list(&req.to),
        });
        let obj = message.as_object_mut().unwrap();

        if let Some(cc) = &req.cc {
            let list = parse_recipient_list(cc);
            if !list.is_empty() {
                obj.insert("ccRecipients".into(), serde_json::Value::Array(list));
            }
        }
        if let Some(bcc) = &req.bcc {
            let list = parse_recipient_list(bcc);
            if !list.is_empty() {
                obj.insert("bccRecipients".into(), serde_json::Value::Array(list));
            }
        }
        if let Some(reply_to) = req.in_reply_to.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            obj.insert(
                "internetMessageHeaders".into(),
                serde_json::json!([
                    { "name": "In-Reply-To", "value": reply_to },
                    { "name": "References", "value": reply_to },
                ]),
            );
        }
        if !req.attachments.is_empty() || !inline_images.is_empty() {
            let mut atts: Vec<serde_json::Value> = inline_images
                .into_iter()
                .map(|img| {
                    serde_json::json!({
                        "@odata.type": "#microsoft.graph.fileAttachment",
                        "name": img.filename,
                        "contentType": img.content_type,
                        "contentId": img.content_id,
                        "isInline": true,
                        "contentBytes": STANDARD.encode(&img.data),
                    })
                })
                .collect();
            for att in &req.attachments {
                atts.push(serde_json::json!({
                    "@odata.type": "#microsoft.graph.fileAttachment",
                    "name": att.filename,
                    "contentType": att.content_type,
                    "contentBytes": att.data_base64,
                }));
            }
            obj.insert("attachments".into(), serde_json::Value::Array(atts));
        }

        let (url, payload) = if req.is_draft {
            (format!("{GRAPH_BASE}/me/messages"), message)
        } else {
            (
                format!("{GRAPH_BASE}/me/sendMail"),
                serde_json::json!({
                    "message": message,
                    "saveToSentItems": true,
                }),
            )
        };

        let resp = self
            .http
            .post(&url)
            .bearer_auth(&token)
            .json(&payload)
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Microsoft send_mail failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn list_contacts(&self) -> Result<Vec<RemoteContact>> {
        let token = self.access_token().await?;
        let url = format!(
            "{GRAPH_BASE}/me/contacts?$top=200&$select=id,displayName,emailAddresses,mobilePhone,companyName"
        );
        let resp = self.http.get(&url).bearer_auth(&token).send().await?;
        let status = resp.status();
        if status == reqwest::StatusCode::FORBIDDEN || status == reqwest::StatusCode::UNAUTHORIZED {
            return Ok(Vec::new());
        }
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Microsoft list_contacts failed ({status}): {txt}");
        }
        let body: GraphListResponse<GraphContact> = resp.json().await?;
        let mut out = Vec::new();
        for c in body.value {
            let email = c
                .email_addresses
                .first()
                .and_then(|e| e.address.as_deref())
                .unwrap_or("")
                .trim()
                .to_string();
            if email.is_empty() {
                continue;
            }
            let name = c.display_name.unwrap_or_default().trim().to_string();
            let phone = c.mobile_phone.unwrap_or_default().trim().to_string();
            let company = c.company_name.unwrap_or_default().trim().to_string();
            let remote_id = if c.id.is_empty() {
                email.clone()
            } else {
                c.id
            };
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
        Ok(out)
    }

    async fn create_remote_contact(&self, input: &ContactInput) -> Result<Option<String>> {
        let token = self.access_token().await?;
        let payload = serde_json::json!({
            "displayName": if input.name.is_empty() { &input.email } else { &input.name },
            "givenName": input.name,
            "companyName": input.company,
            "emailAddresses": [{ "address": input.email, "name": input.name }],
            "businessPhones": if input.phone.is_empty() { Vec::<&str>::new() } else { vec![input.phone.as_str()] },
        });
        let resp = self
            .http
            .post(format!("{GRAPH_BASE}/me/contacts"))
            .bearer_auth(&token)
            .json(&payload)
            .send()
            .await?;
        if !resp.status().is_success() {
            return Ok(None);
        }
        let body: serde_json::Value = resp.json().await.unwrap_or_default();
        Ok(body.get("id").and_then(|v| v.as_str()).map(str::to_string))
    }
}
