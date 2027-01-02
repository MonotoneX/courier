use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use async_trait::async_trait;
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE, URL_SAFE_NO_PAD};
use lettre::Message;
use lettre::message::header::ContentType;
use lettre::message::{Attachment, Mailbox, MultiPart};
use reqwest::Client;
use serde::Deserialize;
use tokio::sync::{Mutex, Semaphore};
use tokio::task::JoinSet;
use uuid::Uuid;

use crate::models::{AttachmentMeta, ContactInput, SendMailRequest};
use crate::providers::zoho::guess_mime_from_filename;
use crate::providers::{
    MailProvider, RemoteContact, RemoteFolder, RemoteMessageBody, RemoteMessageSummary,
    build_http_client, extract_inline_data_images, strip_html_tags,
};
use crate::secrets::{account_refresh_token_key, set_secret};

pub const GOOGLE_OAUTH_SCOPES: &str = "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/contacts.readonly https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile";

const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL: &str = "https://www.googleapis.com/oauth2/v2/userinfo";
const GMAIL_API_BASE: &str = "https://gmail.googleapis.com/gmail/v1/users/me";
const GMAIL_ARCHIVE_QUERY: &str =
    "-in:inbox -in:spam -in:trash -in:sent -in:draft -in:chats -in:scheduled";
const GMAIL_SCHEDULED_QUERY: &str = "in:scheduled";
const PEOPLE_API_URL: &str = "https://people.googleapis.com/v1/people/me/connections";

#[derive(Debug, Clone)]
pub struct GoogleOAuthTokens {
    pub access_token: String,
    pub refresh_token: String,
}

#[derive(Debug, Clone)]
pub struct GoogleProfile {
    pub email: String,
    pub display_name: String,
}

#[derive(Debug, Clone)]
struct CachedToken {
    access_token: String,
    expires_at: Instant,
}

#[derive(Debug, Deserialize)]
struct GoogleTokenResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    error: Option<String>,
    error_description: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GoogleUserInfo {
    email: Option<String>,
    name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GmailProfileResponse {
    #[serde(rename = "emailAddress")]
    email_address: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GmailLabelsResponse {
    #[serde(default)]
    labels: Vec<GmailLabel>,
}

#[derive(Debug, Deserialize)]
struct GmailLabel {
    id: String,
    name: String,
    #[serde(rename = "type", default)]
    label_type: String,
}

#[derive(Debug, Deserialize)]
struct GmailMessageListResponse {
    #[serde(default)]
    messages: Vec<GmailMessageRef>,
    #[serde(rename = "nextPageToken")]
    next_page_token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GmailMessageRef {
    id: String,
}

#[derive(Debug, Deserialize)]
struct GmailHeader {
    name: String,
    value: String,
}

#[derive(Debug, Deserialize)]
struct GmailPartBody {
    #[serde(rename = "attachmentId")]
    attachment_id: Option<String>,
    #[serde(default)]
    size: i64,
    data: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GmailPart {
    #[serde(rename = "mimeType", default)]
    mime_type: String,
    #[serde(default)]
    filename: String,
    #[serde(default)]
    headers: Vec<GmailHeader>,
    body: Option<GmailPartBody>,
    #[serde(default)]
    parts: Vec<GmailPart>,
}

#[derive(Debug, Deserialize)]
struct GmailMessage {
    id: String,
    #[serde(rename = "threadId", default)]
    thread_id: String,
    #[serde(rename = "labelIds", default)]
    label_ids: Vec<String>,
    #[serde(default)]
    snippet: String,
    #[serde(rename = "internalDate", default)]
    internal_date: String,
    payload: Option<GmailPart>,
}

#[derive(Debug, Deserialize)]
struct GmailAttachmentResponse {
    data: Option<String>,
}

#[derive(Debug, Deserialize)]
struct PeopleConnectionsResponse {
    #[serde(default)]
    connections: Vec<PeoplePerson>,
}

#[derive(Debug, Deserialize)]
struct PeoplePerson {
    #[serde(rename = "resourceName", default)]
    resource_name: String,
    #[serde(default)]
    names: Vec<PeopleName>,
    #[serde(rename = "emailAddresses", default)]
    email_addresses: Vec<PeopleEmail>,
    #[serde(rename = "phoneNumbers", default)]
    phone_numbers: Vec<PeoplePhone>,
    #[serde(default)]
    organizations: Vec<PeopleOrg>,
}

#[derive(Debug, Deserialize)]
struct PeopleName {
    #[serde(rename = "displayName", default)]
    display_name: String,
}

#[derive(Debug, Deserialize)]
struct PeopleEmail {
    #[serde(default)]
    value: String,
}

#[derive(Debug, Deserialize)]
struct PeoplePhone {
    #[serde(default)]
    value: String,
}

#[derive(Debug, Deserialize)]
struct PeopleOrg {
    #[serde(default)]
    name: String,
}

pub fn authorize_url(
    client_id: &str,
    redirect_uri: &str,
    state: &str,
    code_challenge: &str,
) -> String {
    format!(
        "{GOOGLE_AUTH_URL}?client_id={}&redirect_uri={}&response_type=code&scope={}&access_type=offline&prompt=consent&state={}&code_challenge={}&code_challenge_method=S256",
        urlencoding::encode(client_id),
        urlencoding::encode(redirect_uri),
        urlencoding::encode(GOOGLE_OAUTH_SCOPES),
        urlencoding::encode(state),
        urlencoding::encode(code_challenge),
    )
}

pub async fn exchange_code(
    client_id: &str,
    client_secret: &str,
    code: &str,
    redirect_uri: &str,
    code_verifier: &str,
) -> Result<GoogleOAuthTokens> {
    let http = build_http_client(false)?;
    let mut form = vec![
        ("grant_type", "authorization_code"),
        ("client_id", client_id),
        ("code", code),
        ("redirect_uri", redirect_uri),
        ("code_verifier", code_verifier),
    ];
    if !client_secret.is_empty() {
        form.push(("client_secret", client_secret));
    }

    let resp = http
        .post(GOOGLE_TOKEN_URL)
        .form(&form)
        .send()
        .await
        .context("failed to reach Google OAuth token endpoint")?;
    let status = resp.status();
    let body: GoogleTokenResponse = resp
        .json()
        .await
        .context("failed to parse Google OAuth token response")?;
    if let Some(err) = body.error {
        let desc = body.error_description.unwrap_or_default();
        bail!("Google OAuth error ({status}): {err} {desc}");
    }
    let access_token = body
        .access_token
        .ok_or_else(|| anyhow!("Google OAuth response missing access_token"))?;
    let refresh_token = body
        .refresh_token
        .ok_or_else(|| anyhow!("Google OAuth response missing refresh_token"))?;
    Ok(GoogleOAuthTokens {
        access_token,
        refresh_token,
    })
}

pub async fn fetch_profile(access_token: &str) -> Result<GoogleProfile> {
    let http = build_http_client(false)?;
    let resp = http
        .get(GOOGLE_USERINFO_URL)
        .bearer_auth(access_token)
        .send()
        .await
        .context("failed to call Google userinfo endpoint")?;

    if resp.status().is_success() {
        if let Ok(info) = resp.json::<GoogleUserInfo>().await {
            if let Some(email) = info.email.filter(|e| !e.trim().is_empty()) {
                let display_name = info
                    .name
                    .filter(|n| !n.trim().is_empty())
                    .unwrap_or_else(|| email.split('@').next().unwrap_or(&email).to_string());
                return Ok(GoogleProfile {
                    email,
                    display_name,
                });
            }
        }
    }

    let gmail_resp = http
        .get(format!("{GMAIL_API_BASE}/profile"))
        .bearer_auth(access_token)
        .send()
        .await
        .context("failed to call Gmail /users/me/profile")?;
    let status = gmail_resp.status();
    if !status.is_success() {
        let txt = gmail_resp.text().await.unwrap_or_default();
        bail!("Google profile fetch failed ({status}): {txt}");
    }
    let profile: GmailProfileResponse = gmail_resp.json().await?;
    let email = profile
        .email_address
        .filter(|e| !e.trim().is_empty())
        .ok_or_else(|| anyhow!("Gmail profile response missing emailAddress"))?;
    let display_name = email.split('@').next().unwrap_or(&email).to_string();
    Ok(GoogleProfile {
        email,
        display_name,
    })
}

#[derive(Debug, Clone)]
pub struct GoogleProvider {
    http: Client,
    account_id: Option<String>,
    client_id: String,
    client_secret: String,
    refresh_token: Arc<Mutex<String>>,
    token: Arc<Mutex<Option<CachedToken>>>,
}

impl GoogleProvider {
    pub fn new(client_id: String, client_secret: String, refresh_token: String) -> Self {
        Self {
            http: build_http_client(false).unwrap_or_else(|_| Client::new()),
            account_id: None,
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
        let mut form = vec![
            ("grant_type", "refresh_token"),
            ("client_id", self.client_id.as_str()),
            ("refresh_token", current_refresh.as_str()),
        ];
        if !self.client_secret.is_empty() {
            form.push(("client_secret", self.client_secret.as_str()));
        }

        let resp = self
            .http
            .post(GOOGLE_TOKEN_URL)
            .form(&form)
            .send()
            .await
            .context("failed to refresh Google OAuth token")?;
        let status = resp.status();
        let body: GoogleTokenResponse = resp
            .json()
            .await
            .context("failed to parse Google token refresh response")?;
        if let Some(err) = body.error {
            let desc = body.error_description.unwrap_or_default();
            bail!("Google token refresh error ({status}): {err} {desc}");
        }
        if let Some(new_refresh) = body.refresh_token.filter(|s| !s.trim().is_empty()) {
            *self.refresh_token.lock().await = new_refresh.clone();
            if let Some(ref acc_id) = self.account_id {
                let _ = set_secret(&account_refresh_token_key(acc_id), &new_refresh);
            }
        }
        let access_token = body
            .access_token
            .ok_or_else(|| anyhow!("Google token refresh missing access_token"))?;
        let expires_in = body.expires_in.unwrap_or(3600);
        *guard = Some(CachedToken {
            access_token: access_token.clone(),
            expires_at: Instant::now() + Duration::from_secs(expires_in),
        });
        Ok(access_token)
    }
}

fn decode_base64url(input: &str) -> Result<Vec<u8>> {
    let trimmed = input.trim().trim_end_matches('=');
    URL_SAFE_NO_PAD
        .decode(trimmed)
        .or_else(|_| URL_SAFE.decode(input.trim()))
        .or_else(|_| STANDARD.decode(input.trim()))
        .context("failed to decode base64url payload")
}

fn header_value<'a>(headers: &'a [GmailHeader], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|h| h.name.eq_ignore_ascii_case(name))
        .map(|h| h.value.as_str())
}

fn parse_from_header(raw: &str) -> (String, String) {
    let trimmed = raw.trim();
    if let (Some(lt), Some(gt)) = (trimmed.rfind('<'), trimmed.rfind('>')) {
        if lt < gt {
            let email = trimmed[lt + 1..gt].trim().to_string();
            let name_part = trimmed[..lt].trim().trim_matches('"').trim().to_string();
            let name = if !name_part.is_empty() {
                name_part
            } else {
                email.split('@').next().unwrap_or(&email).to_string()
            };
            return (name, email);
        }
    }
    let email = trimmed.trim_matches(|c| c == '<' || c == '>').to_string();
    let name = email.split('@').next().unwrap_or(&email).to_string();
    (name, email)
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
                        u32::from_str_radix(&s[2..], 16)
                            .ok()
                            .and_then(char::from_u32)
                    }
                    s if s.starts_with('#') => {
                        s[1..].parse::<u32>().ok().and_then(char::from_u32)
                    }
                    _ => None,
                };
                if let Some(c) = decoded {
                    out.push(c);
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

struct ExtractedPartAttachment {
    attachment_id: Option<String>,
    inline_data: Option<Vec<u8>>,
    filename: String,
    mime_type: String,
    size_bytes: i64,
    content_id: Option<String>,
    is_inline: bool,
}

#[derive(Default)]
struct ParsedMimeTree {
    body_html: Option<String>,
    body_text: Option<String>,
    attachments: Vec<ExtractedPartAttachment>,
}

fn walk_mime_part(part: &GmailPart, acc: &mut ParsedMimeTree) {
    let mime_lower = part.mime_type.to_ascii_lowercase();
    let cid = header_value(&part.headers, "Content-ID")
        .map(|s| s.trim().trim_matches(|c| c == '<' || c == '>').to_string())
        .filter(|s| !s.is_empty());
    let disposition = header_value(&part.headers, "Content-Disposition")
        .unwrap_or("")
        .to_ascii_lowercase();
    let is_attachment_disp = disposition.contains("attachment");
    let is_inline_disp = disposition.contains("inline") || cid.is_some();

    let has_attachment_id = part
        .body
        .as_ref()
        .and_then(|b| b.attachment_id.as_ref())
        .is_some();
    let has_filename = !part.filename.trim().is_empty();

    if !is_attachment_disp && !has_filename && !has_attachment_id {
        if mime_lower == "text/html" {
            if let Some(data) = part.body.as_ref().and_then(|b| b.data.as_deref()) {
                if let Ok(bytes) = decode_base64url(data) {
                    let text = String::from_utf8_lossy(&bytes);
                    match &mut acc.body_html {
                        Some(existing) => existing.push_str(&text),
                        None => acc.body_html = Some(text.into_owned()),
                    }
                }
            }
        } else if mime_lower == "text/plain" {
            if let Some(data) = part.body.as_ref().and_then(|b| b.data.as_deref()) {
                if let Ok(bytes) = decode_base64url(data) {
                    let text = String::from_utf8_lossy(&bytes);
                    match &mut acc.body_text {
                        Some(existing) => {
                            existing.push('\n');
                            existing.push_str(&text);
                        }
                        None => acc.body_text = Some(text.into_owned()),
                    }
                }
            }
        }
    }

    if has_filename || has_attachment_id || (cid.is_some() && mime_lower.starts_with("image/")) {
        let body = part.body.as_ref();
        let attachment_id = body.and_then(|b| b.attachment_id.clone());
        let inline_data = body
            .and_then(|b| b.data.as_deref())
            .and_then(|d| decode_base64url(d).ok());
        let size_bytes = body.map(|b| b.size).unwrap_or(0);
        let filename = if !part.filename.trim().is_empty() {
            part.filename.trim().to_string()
        } else if let Some(ref c) = cid {
            c.clone()
        } else {
            "attachment".to_string()
        };
        let mime_type = if !part.mime_type.trim().is_empty() {
            part.mime_type.trim().to_string()
        } else {
            guess_mime_from_filename(&filename).to_string()
        };
        acc.attachments.push(ExtractedPartAttachment {
            attachment_id,
            inline_data,
            filename,
            mime_type,
            size_bytes,
            content_id: cid,
            is_inline: is_inline_disp && !is_attachment_disp,
        });
    }

    for child in &part.parts {
        walk_mime_part(child, acc);
    }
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

fn parse_mailboxes(raw: &str) -> Result<Vec<Mailbox>> {
    let mut out = Vec::new();
    for part in raw.split([',', ';']) {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mbox: Mailbox = trimmed
            .parse()
            .with_context(|| format!("invalid email address: {trimmed}"))?;
        out.push(mbox);
    }
    Ok(out)
}

fn build_rfc2822_message(from_address: &str, req: &SendMailRequest) -> Result<Vec<u8>> {
    let from_mbox: Mailbox = from_address
        .trim()
        .parse()
        .with_context(|| format!("invalid from address: {from_address}"))?;

    let mut builder = Message::builder()
        .from(from_mbox)
        .subject(req.subject.clone());

    let to_list = parse_mailboxes(&req.to)?;
    if to_list.is_empty() && !req.is_draft {
        bail!("at least one recipient is required");
    }
    for mbox in to_list {
        builder = builder.to(mbox);
    }
    if let Some(cc) = &req.cc {
        for mbox in parse_mailboxes(cc)? {
            builder = builder.cc(mbox);
        }
    }
    if let Some(bcc) = &req.bcc {
        for mbox in parse_mailboxes(bcc)? {
            builder = builder.bcc(mbox);
        }
    }
    if let Some(reply_to) = &req.in_reply_to {
        let trimmed = reply_to.trim();
        if !trimmed.is_empty() {
            builder = builder
                .in_reply_to(trimmed.to_string())
                .references(trimmed.to_string());
        }
    }

    let (body_html, inline_images) = extract_inline_data_images(&req.body_html);
    let plain = req
        .body_text
        .clone()
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| strip_html_tags(&body_html));
    let alt_body = MultiPart::alternative_plain_html(plain, body_html);

    let body_part = if inline_images.is_empty() {
        alt_body
    } else {
        let mut related = MultiPart::related().multipart(alt_body);
        for img in inline_images {
            let ct = ContentType::parse(&img.content_type)
                .unwrap_or_else(|_| ContentType::parse("image/png").unwrap());
            related = related.singlepart(Attachment::new_inline(img.content_id).body(img.data, ct));
        }
        related
    };

    let email = if req.attachments.is_empty() {
        builder
            .multipart(body_part)
            .context("failed to build RFC 2822 message")?
    } else {
        let mut mixed = MultiPart::mixed().multipart(body_part);
        for att in &req.attachments {
            let bytes = STANDARD
                .decode(&att.data_base64)
                .with_context(|| format!("invalid base64 for attachment {}", att.filename))?;
            let ct = ContentType::parse(&att.content_type).unwrap_or_else(|_| {
                ContentType::parse(guess_mime_from_filename(&att.filename))
                    .unwrap_or(ContentType::TEXT_PLAIN)
            });
            mixed = mixed.singlepart(Attachment::new(att.filename.clone()).body(bytes, ct));
        }
        builder
            .multipart(mixed)
            .context("failed to build multipart RFC 2822 message")?
    };

    Ok(email.formatted())
}

#[async_trait]
impl MailProvider for GoogleProvider {
    async fn list_folders(&self) -> Result<Vec<RemoteFolder>> {
        let token = self.access_token().await?;
        let url = format!("{GMAIL_API_BASE}/labels");
        let resp = self.http.get(&url).bearer_auth(&token).send().await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Gmail list_folders failed ({status}): {txt}");
        }
        let body: GmailLabelsResponse = resp.json().await?;

        let mut folders = Vec::new();
        let mut has_archive = false;
        let mut has_outbox = false;

        for label in body.labels {
            let mapped = match label.id.as_str() {
                "INBOX" => Some(("Inbox".to_string(), "inbox", 1)),
                "SENT" => Some(("Sent".to_string(), "sent", 2)),
                "DRAFT" => Some(("Drafts".to_string(), "drafts", 3)),
                "SPAM" => Some(("Spam".to_string(), "spam", 6)),
                "TRASH" => Some(("Trash".to_string(), "trash", 7)),
                _ if label.label_type.eq_ignore_ascii_case("user") => {
                    if label.name.eq_ignore_ascii_case("archive") {
                        has_archive = true;
                        Some((label.name, "archive", 5))
                    } else if label.name.eq_ignore_ascii_case("outbox") {
                        has_outbox = true;
                        Some((label.name, "outbox", 4))
                    } else {
                        Some((label.name, "custom", 50))
                    }
                }
                _ => None,
            };

            if let Some((name, role, sort_order)) = mapped {
                folders.push(RemoteFolder {
                    remote_id: label.id,
                    name,
                    role: role.to_string(),
                    sort_order,
                });
            }
        }

        if !has_outbox {
            folders.push(RemoteFolder {
                remote_id: "SCHEDULED".to_string(),
                name: "Outbox".to_string(),
                role: "outbox".to_string(),
                sort_order: 4,
            });
        }

        if !has_archive {
            folders.push(RemoteFolder {
                remote_id: "ARCHIVE".to_string(),
                name: "Archive".to_string(),
                role: "archive".to_string(),
                sort_order: 5,
            });
        }

        folders.sort_by_key(|f| (f.sort_order, f.name.to_lowercase()));
        Ok(folders)
    }

    async fn create_folder(&self, name: &str) -> Result<RemoteFolder> {
        let token = self.access_token().await?;
        let url = format!("{GMAIL_API_BASE}/labels");
        let resp = self
            .http
            .post(&url)
            .bearer_auth(&token)
            .json(&serde_json::json!({
                "name": name,
                "labelListVisibility": "labelShow",
                "messageListVisibility": "show"
            }))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Gmail create_folder failed ({status}): {txt}");
        }
        let label: GmailLabel = resp.json().await?;
        Ok(RemoteFolder {
            remote_id: label.id,
            name: label.name,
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
            "{GMAIL_API_BASE}/labels/{}",
            urlencoding::encode(remote_folder_id)
        );
        let resp = self
            .http
            .patch(&url)
            .bearer_auth(&token)
            .json(&serde_json::json!({ "name": new_name }))
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Gmail rename_folder failed ({status}): {txt}");
        }
        Ok(None)
    }

    async fn delete_folder(&self, remote_folder_id: &str) -> Result<()> {
        let token = self.access_token().await?;
        let url = format!(
            "{GMAIL_API_BASE}/labels/{}",
            urlencoding::encode(remote_folder_id)
        );
        let resp = self.http.delete(&url).bearer_auth(&token).send().await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Gmail delete_folder failed ({status}): {txt}");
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
        let skip_target = start.saturating_sub(1);
        let mut skipped = 0usize;
        let mut page_token: Option<String> = None;
        let mut target_ids: Vec<String> = Vec::with_capacity(limit);

        let is_archive = remote_folder_id.eq_ignore_ascii_case("ARCHIVE");
        let is_scheduled = remote_folder_id.eq_ignore_ascii_case("SCHEDULED");
        let is_all = remote_folder_id.eq_ignore_ascii_case("ALL");
        let include_spam_trash =
            remote_folder_id == "SPAM" || remote_folder_id == "TRASH";

        loop {
            let need = if skipped < skip_target {
                (skip_target - skipped).min(500)
            } else {
                (limit - target_ids.len()).clamp(1, 500)
            };

            let mut url = format!("{GMAIL_API_BASE}/messages?maxResults={need}");
            if is_archive {
                url.push_str("&q=");
                url.push_str(&urlencoding::encode(GMAIL_ARCHIVE_QUERY));
            } else if is_scheduled {
                url.push_str("&q=");
                url.push_str(&urlencoding::encode(GMAIL_SCHEDULED_QUERY));
            } else if !is_all {
                url.push_str("&labelIds=");
                url.push_str(&urlencoding::encode(remote_folder_id));
            }
            if include_spam_trash {
                url.push_str("&includeSpamTrash=true");
            }
            if let Some(ref pt) = page_token {
                url.push_str("&pageToken=");
                url.push_str(&urlencoding::encode(pt));
            }

            let resp = self.http.get(&url).bearer_auth(&token).send().await?;
            let status = resp.status();
            if !status.is_success() {
                let txt = resp.text().await.unwrap_or_default();
                bail!("Gmail list_messages failed ({status}): {txt}");
            }
            let list_resp: GmailMessageListResponse = resp.json().await?;
            if list_resp.messages.is_empty() {
                break;
            }

            for m in list_resp.messages {
                if skipped < skip_target {
                    skipped += 1;
                } else if target_ids.len() < limit {
                    target_ids.push(m.id);
                }
            }

            if target_ids.len() >= limit {
                break;
            }
            match list_resp.next_page_token {
                Some(next) if !next.is_empty() => page_token = Some(next),
                _ => break,
            }
        }

        if target_ids.is_empty() {
            return Ok(Vec::new());
        }

        let sem = Arc::new(Semaphore::new(8));
        let mut join_set = JoinSet::new();

        for msg_id in target_ids {
            let sem = sem.clone();
            let http = self.http.clone();
            let token = token.clone();
            let folder_id = remote_folder_id.to_string();

            join_set.spawn(async move {
                let _permit = sem.acquire_owned().await.ok()?;
                let url = format!(
                    "{GMAIL_API_BASE}/messages/{}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Date",
                    urlencoding::encode(&msg_id)
                );
                let resp = http.get(&url).bearer_auth(&token).send().await.ok()?;
                if !resp.status().is_success() {
                    return None;
                }
                let msg: GmailMessage = resp.json().await.ok()?;

                let headers = msg
                    .payload
                    .as_ref()
                    .map(|p| p.headers.as_slice())
                    .unwrap_or(&[]);

                let subject_raw = header_value(headers, "Subject").unwrap_or("").trim();
                let subject = if subject_raw.is_empty() {
                    "(No subject)".to_string()
                } else {
                    subject_raw.to_string()
                };
                let (from_name, from_email) =
                    parse_from_header(header_value(headers, "From").unwrap_or(""));
                let to_addrs = header_value(headers, "To").unwrap_or("").trim().to_string();
                let cc_addrs = header_value(headers, "Cc").unwrap_or("").trim().to_string();

                let received_at = msg
                    .internal_date
                    .parse::<i64>()
                    .map(|ms| if ms > 10_000_000_000 { ms / 1000 } else { ms })
                    .ok()
                    .or_else(|| {
                        header_value(headers, "Date")
                            .and_then(|d| chrono::DateTime::parse_from_rfc2822(d).ok())
                            .map(|dt| dt.timestamp())
                    })
                    .unwrap_or(0);

                let unread = msg.label_ids.iter().any(|l| l == "UNREAD");
                let starred = msg.label_ids.iter().any(|l| l == "STARRED");
                let thread_id = if msg.thread_id.is_empty() {
                    msg.id.clone()
                } else {
                    msg.thread_id
                };

                Some(RemoteMessageSummary {
                    remote_id: msg.id,
                    remote_folder_id: folder_id,
                    thread_id,
                    subject,
                    from_name,
                    from_email,
                    to_addrs,
                    cc_addrs,
                    received_at,
                    unread,
                    starred,
                    has_attachments: false,
                    snippet: decode_html_entities(&msg.snippet).trim().to_string(),
                })
            });
        }

        let mut summaries = Vec::new();
        while let Some(res) = join_set.join_next().await {
            if let Ok(Some(summary)) = res {
                summaries.push(summary);
            }
        }
        summaries.sort_by(|a, b| b.received_at.cmp(&a.received_at));
        Ok(summaries)
    }

    async fn search_messages(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<RemoteMessageSummary>> {
        let trimmed = query.trim();
        if trimmed.is_empty() || limit == 0 {
            return Ok(Vec::new());
        }
        let token = self.access_token().await?;
        let max_results = limit.clamp(1, 100);
        let url = format!(
            "{GMAIL_API_BASE}/messages?maxResults={max_results}&q={}",
            urlencoding::encode(trimmed)
        );
        let resp = self.http.get(&url).bearer_auth(&token).send().await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Gmail search_messages failed ({status}): {txt}");
        }
        let list_resp: GmailMessageListResponse = resp.json().await?;
        if list_resp.messages.is_empty() {
            return Ok(Vec::new());
        }

        let sem = Arc::new(Semaphore::new(8));
        let mut join_set = JoinSet::new();

        for m in list_resp.messages.into_iter().take(max_results) {
            let sem = sem.clone();
            let http = self.http.clone();
            let token = token.clone();
            let msg_id = m.id;

            join_set.spawn(async move {
                let _permit = sem.acquire_owned().await.ok()?;
                let url = format!(
                    "{GMAIL_API_BASE}/messages/{}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Date",
                    urlencoding::encode(&msg_id)
                );
                let resp = http.get(&url).bearer_auth(&token).send().await.ok()?;
                if !resp.status().is_success() {
                    return None;
                }
                let msg: GmailMessage = resp.json().await.ok()?;

                let headers = msg
                    .payload
                    .as_ref()
                    .map(|p| p.headers.as_slice())
                    .unwrap_or(&[]);

                let subject_raw = header_value(headers, "Subject").unwrap_or("").trim();
                let subject = if subject_raw.is_empty() {
                    "(No subject)".to_string()
                } else {
                    subject_raw.to_string()
                };
                let (from_name, from_email) =
                    parse_from_header(header_value(headers, "From").unwrap_or(""));
                let to_addrs = header_value(headers, "To").unwrap_or("").trim().to_string();
                let cc_addrs = header_value(headers, "Cc").unwrap_or("").trim().to_string();

                let received_at = msg
                    .internal_date
                    .parse::<i64>()
                    .map(|ms| if ms > 10_000_000_000 { ms / 1000 } else { ms })
                    .ok()
                    .or_else(|| {
                        header_value(headers, "Date")
                            .and_then(|d| chrono::DateTime::parse_from_rfc2822(d).ok())
                            .map(|dt| dt.timestamp())
                    })
                    .unwrap_or(0);

                let unread = msg.label_ids.iter().any(|l| l == "UNREAD");
                let starred = msg.label_ids.iter().any(|l| l == "STARRED");
                let remote_folder_id = if msg.label_ids.iter().any(|l| l == "INBOX") {
                    "INBOX"
                } else if msg.label_ids.iter().any(|l| l == "SENT") {
                    "SENT"
                } else if msg.label_ids.iter().any(|l| l == "DRAFT") {
                    "DRAFT"
                } else if msg.label_ids.iter().any(|l| l == "TRASH") {
                    "TRASH"
                } else if msg.label_ids.iter().any(|l| l == "SPAM") {
                    "SPAM"
                } else {
                    "ARCHIVE"
                }
                .to_string();

                let thread_id = if msg.thread_id.is_empty() {
                    msg.id.clone()
                } else {
                    msg.thread_id
                };

                Some(RemoteMessageSummary {
                    remote_id: msg.id,
                    remote_folder_id,
                    thread_id,
                    subject,
                    from_name,
                    from_email,
                    to_addrs,
                    cc_addrs,
                    received_at,
                    unread,
                    starred,
                    has_attachments: false,
                    snippet: decode_html_entities(&msg.snippet).trim().to_string(),
                })
            });
        }

        let mut summaries = Vec::new();
        while let Some(res) = join_set.join_next().await {
            if let Ok(Some(summary)) = res {
                summaries.push(summary);
            }
        }
        summaries.sort_by(|a, b| b.received_at.cmp(&a.received_at));
        Ok(summaries)
    }

    async fn fetch_message_body(
        &self,
        local_message_id: &str,
        remote_folder_id: &str,
        remote_message_id: &str,
    ) -> Result<RemoteMessageBody> {
        let token = self.access_token().await?;
        let url = format!(
            "{GMAIL_API_BASE}/messages/{}?format=full",
            urlencoding::encode(remote_message_id)
        );
        let resp = self.http.get(&url).bearer_auth(&token).send().await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Gmail fetch_message_body failed ({status}): {txt}");
        }
        let msg: GmailMessage = resp.json().await?;

        let mut parsed = ParsedMimeTree::default();
        if let Some(ref payload) = msg.payload {
            walk_mime_part(payload, &mut parsed);
        }

        let mut body_html = parsed.body_html;
        let mut inlined_ids: HashSet<String> = HashSet::new();

        if let Some(ref mut html) = body_html {
            for att in &parsed.attachments {
                if let Some(ref cid) = att.content_id {
                    let needle = format!("cid:{}", cid.to_ascii_lowercase());
                    if html.to_ascii_lowercase().contains(&needle) {
                        let bytes = if let Some(ref data) = att.inline_data {
                            Some(data.clone())
                        } else if let Some(ref att_id) = att.attachment_id {
                            self.download_attachment(remote_folder_id, remote_message_id, att_id)
                                .await
                                .ok()
                        } else {
                            None
                        };
                        if let Some(raw) = bytes {
                            if !raw.is_empty() && raw.len() <= 5 * 1024 * 1024 {
                                let data_uri =
                                    format!("data:{};base64,{}", att.mime_type, STANDARD.encode(&raw));
                                *html = replace_cid_case_insensitive(html, cid, &data_uri);
                                if let Some(ref att_id) = att.attachment_id {
                                    inlined_ids.insert(att_id.clone());
                                }
                            }
                        }
                    }
                }
            }
        }

        let body_text = parsed
            .body_text
            .or_else(|| body_html.as_deref().map(strip_html_tags));

        let attachments = parsed
            .attachments
            .into_iter()
            .filter_map(|att| {
                let remote_id = att.attachment_id?;
                let is_inline = att.is_inline || inlined_ids.contains(&remote_id);
                Some(AttachmentMeta {
                    id: Uuid::new_v4().to_string(),
                    message_id: local_message_id.to_string(),
                    remote_id,
                    filename: att.filename,
                    content_type: att.mime_type,
                    size_bytes: att.size_bytes,
                    is_inline,
                })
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
            "{GMAIL_API_BASE}/messages/{}/attachments/{}",
            urlencoding::encode(remote_message_id),
            urlencoding::encode(remote_attachment_id),
        );
        let resp = self.http.get(&url).bearer_auth(&token).send().await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Gmail download_attachment failed ({status}): {txt}");
        }
        let body: GmailAttachmentResponse = resp.json().await?;
        let data = body
            .data
            .ok_or_else(|| anyhow!("Gmail attachment response missing data"))?;
        decode_base64url(&data)
    }

    async fn set_unread(&self, remote_message_id: &str, unread: bool) -> Result<()> {
        let token = self.access_token().await?;
        let url = format!(
            "{GMAIL_API_BASE}/messages/{}/modify",
            urlencoding::encode(remote_message_id)
        );
        let payload = if unread {
            serde_json::json!({ "addLabelIds": ["UNREAD"] })
        } else {
            serde_json::json!({ "removeLabelIds": ["UNREAD"] })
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
            bail!("Gmail set_unread failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn set_starred(&self, remote_message_id: &str, starred: bool) -> Result<()> {
        let token = self.access_token().await?;
        let url = format!(
            "{GMAIL_API_BASE}/messages/{}/modify",
            urlencoding::encode(remote_message_id)
        );
        let payload = if starred {
            serde_json::json!({ "addLabelIds": ["STARRED"] })
        } else {
            serde_json::json!({ "removeLabelIds": ["STARRED"] })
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
            bail!("Gmail set_starred failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn move_message(
        &self,
        remote_message_id: &str,
        dest_remote_folder_id: &str,
    ) -> Result<()> {
        let token = self.access_token().await?;
        if dest_remote_folder_id.eq_ignore_ascii_case("TRASH") {
            let url = format!(
                "{GMAIL_API_BASE}/messages/{}/trash",
                urlencoding::encode(remote_message_id)
            );
            let resp = self
                .http
                .post(&url)
                .bearer_auth(&token)
                .header(reqwest::header::CONTENT_LENGTH, 0)
                .body("")
                .send()
                .await?;
            let status = resp.status();
            if !status.is_success() {
                let txt = resp.text().await.unwrap_or_default();
                bail!("Gmail move_message (trash) failed ({status}): {txt}");
            }
            return Ok(());
        }

        let url = format!(
            "{GMAIL_API_BASE}/messages/{}/modify",
            urlencoding::encode(remote_message_id)
        );
        let payload = if dest_remote_folder_id.eq_ignore_ascii_case("ARCHIVE") {
            serde_json::json!({ "removeLabelIds": ["INBOX"] })
        } else if dest_remote_folder_id.eq_ignore_ascii_case("INBOX") {
            serde_json::json!({
                "addLabelIds": ["INBOX"],
                "removeLabelIds": ["TRASH", "SPAM"],
            })
        } else {
            serde_json::json!({
                "addLabelIds": [dest_remote_folder_id],
                "removeLabelIds": ["INBOX"],
            })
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
            bail!("Gmail move_message failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn delete_message(&self, _remote_folder_id: &str, remote_message_id: &str) -> Result<()> {
        let token = self.access_token().await?;
        let url = format!(
            "{GMAIL_API_BASE}/messages/{}/trash",
            urlencoding::encode(remote_message_id)
        );
        let resp = self
            .http
            .post(&url)
            .bearer_auth(&token)
            .header(reqwest::header::CONTENT_LENGTH, 0)
            .body("")
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Gmail delete_message failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn send_mail(&self, from_address: &str, req: &SendMailRequest) -> Result<()> {
        let raw_bytes = build_rfc2822_message(from_address, req)?;
        let raw_b64 = URL_SAFE_NO_PAD.encode(&raw_bytes);
        let token = self.access_token().await?;

        let (url, payload) = if req.is_draft {
            (
                format!("{GMAIL_API_BASE}/drafts"),
                serde_json::json!({ "message": { "raw": raw_b64 } }),
            )
        } else {
            (
                format!("{GMAIL_API_BASE}/messages/send"),
                serde_json::json!({ "raw": raw_b64 }),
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
            bail!("Gmail send_mail failed ({status}): {txt}");
        }
        Ok(())
    }

    async fn list_contacts(&self) -> Result<Vec<RemoteContact>> {
        let token = self.access_token().await?;
        let url = format!(
            "{PEOPLE_API_URL}?personFields=names,emailAddresses,phoneNumbers,organizations&pageSize=200"
        );
        let resp = self.http.get(&url).bearer_auth(&token).send().await?;
        let status = resp.status();
        if status == reqwest::StatusCode::FORBIDDEN || status == reqwest::StatusCode::UNAUTHORIZED {
            return Ok(Vec::new());
        }
        if !status.is_success() {
            let txt = resp.text().await.unwrap_or_default();
            bail!("Google People list_contacts failed ({status}): {txt}");
        }
        let body: PeopleConnectionsResponse = resp.json().await?;
        let mut out = Vec::new();
        for person in body.connections {
            let email = person
                .email_addresses
                .first()
                .map(|e| e.value.trim().to_string())
                .unwrap_or_default();
            if email.is_empty() {
                continue;
            }
            let name = person
                .names
                .first()
                .map(|n| n.display_name.trim().to_string())
                .unwrap_or_default();
            let phone = person
                .phone_numbers
                .first()
                .map(|p| p.value.trim().to_string())
                .unwrap_or_default();
            let company = person
                .organizations
                .first()
                .map(|o| o.name.trim().to_string())
                .unwrap_or_default();
            let remote_id = if person.resource_name.is_empty() {
                email.clone()
            } else {
                person.resource_name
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
            "names": [{ "givenName": if input.name.is_empty() { &input.email } else { &input.name } }],
            "emailAddresses": [{ "value": input.email }],
            "phoneNumbers": if input.phone.is_empty() { serde_json::json!([]) } else { serde_json::json!([{ "value": input.phone }]) },
            "organizations": if input.company.is_empty() { serde_json::json!([]) } else { serde_json::json!([{ "name": input.company }]) },
        });
        let resp = self
            .http
            .post("https://people.googleapis.com/v1/people:createContact")
            .bearer_auth(&token)
            .json(&payload)
            .send()
            .await?;
        if !resp.status().is_success() {
            return Ok(None);
        }
        let body: serde_json::Value = resp.json().await.unwrap_or_default();
        Ok(body
            .get("resourceName")
            .and_then(|v| v.as_str())
            .map(str::to_string))
    }
}

#[cfg(test)]
mod tests {
    use super::GMAIL_ARCHIVE_QUERY;

    #[test]
    fn archive_query_excludes_sent_and_drafts() {
        for excluded in ["-in:inbox", "-in:spam", "-in:trash", "-in:sent", "-in:draft"] {
            assert!(
                GMAIL_ARCHIVE_QUERY.contains(excluded),
                "archive query missing {excluded}: {GMAIL_ARCHIVE_QUERY}"
            );
        }
    }
}
