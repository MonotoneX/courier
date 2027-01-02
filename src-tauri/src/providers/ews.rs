use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use async_trait::async_trait;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chrono::DateTime;
use quick_xml::Reader;
use quick_xml::events::Event;
use reqwest::{Client, StatusCode};
use uuid::Uuid;

use crate::models::{AttachmentMeta, ContactInput, EwsProviderConfig, SendMailRequest};
use crate::providers::ntlm;
use crate::providers::zoho::guess_mime_from_filename;
use crate::providers::{
    MailProvider, RemoteContact, RemoteFolder, RemoteMessageBody, RemoteMessageSummary,
    build_http_client, extract_inline_data_images, replace_cid_case_insensitive, strip_html_tags,
};

const AUTH_AUTO: u8 = 0;
const AUTH_BASIC: u8 = 1;
const AUTH_NTLM: u8 = 2;

/// Normalizes user-entered Exchange EWS URLs so bare domains like `https://mail.company.com`
/// or `https://mail.company.com/EWS` automatically resolve to `/EWS/Exchange.asmx`.
pub fn normalize_ews_endpoint_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let with_scheme = if trimmed.to_ascii_lowercase().starts_with("http://")
        || trimmed.to_ascii_lowercase().starts_with("https://")
    {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };

    let Some(scheme_idx) = with_scheme.find("://") else {
        return with_scheme;
    };
    let (scheme_part, after_scheme) = with_scheme.split_at(scheme_idx + 3);
    let rest = after_scheme.trim_end_matches('/');
    match rest.find('/') {
        None => format!("{scheme_part}{rest}/EWS/Exchange.asmx"),
        Some(path_idx) => {
            let path = &rest[path_idx..];
            if path.eq_ignore_ascii_case("/ews") {
                format!("{scheme_part}{rest}/Exchange.asmx")
            } else {
                format!("{scheme_part}{rest}")
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct EwsProvider {
    http: Client,
    ntlm_http: Client,
    auth_mode: Arc<AtomicU8>,
    ntlm_authed: Arc<tokio::sync::Mutex<bool>>,
    ex_dn_cache: Arc<tokio::sync::RwLock<HashMap<String, String>>>,
    config: EwsProviderConfig,
    password: String,
}

impl EwsProvider {
    pub fn new(mut config: EwsProviderConfig, password: String) -> Result<Self> {
        config.endpoint_url = normalize_ews_endpoint_url(&config.endpoint_url);
        let http = build_http_client(config.accept_invalid_certs)
            .context("failed to build EWS HTTP client")?;
        let mut ntlm_builder = Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(45))
            .http1_only()
            .pool_max_idle_per_host(1);
        if config.accept_invalid_certs {
            ntlm_builder = ntlm_builder.danger_accept_invalid_certs(true);
        }
        let ntlm_http = ntlm_builder
            .build()
            .context("failed to build EWS NTLM HTTP client")?;
        Ok(Self {
            http,
            ntlm_http,
            auth_mode: Arc::new(AtomicU8::new(AUTH_AUTO)),
            ntlm_authed: Arc::new(tokio::sync::Mutex::new(false)),
            ex_dn_cache: Arc::new(tokio::sync::RwLock::new(HashMap::new())),
            config,
            password,
        })
    }

    async fn send_ntlm(&self, envelope: &str) -> Result<(StatusCode, String)> {
        let mut authed = self.ntlm_authed.lock().await;

        // Reuse the already-authenticated HTTP/1.1 keep-alive connection when possible.
        if *authed {
            let resp = self
                .ntlm_http
                .post(&self.config.endpoint_url)
                .header("Content-Type", "text/xml; charset=utf-8")
                .body(envelope.to_string())
                .send()
                .await
                .context("failed to reach Exchange EWS endpoint")?;
            let status = resp.status();
            if status != StatusCode::UNAUTHORIZED {
                let text = resp.text().await.unwrap_or_default();
                return Ok((status, text));
            }
            // Server closed the idle connection; drain and re-authenticate.
            let _ = resp.bytes().await;
            *authed = false;
        }

        // Step 1: Send NTLM Type 1 (Negotiate) on an empty POST to obtain Type 2 challenge.
        let type1 = ntlm::build_type1_message_b64();
        let resp1 = self
            .ntlm_http
            .post(&self.config.endpoint_url)
            .header("Authorization", format!("NTLM {type1}"))
            .header("Content-Length", "0")
            .body(Vec::new())
            .send()
            .await
            .context("failed to reach Exchange EWS endpoint during NTLM negotiate")?;

        let type2_b64 = resp1
            .headers()
            .get_all(reqwest::header::WWW_AUTHENTICATE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find_map(|s| {
                let trimmed = s.trim();
                if trimmed.len() > 5 && trimmed[..5].eq_ignore_ascii_case("ntlm ") {
                    Some(trimmed[5..].trim().to_string())
                } else {
                    None
                }
            });

        let status1 = resp1.status();
        // Always drain body so reqwest keeps the HTTP/1.1 socket alive for Type 3.
        let body1 = resp1.text().await.unwrap_or_default();

        let Some(type2_b64) = type2_b64 else {
            let excerpt: String = body1.chars().take(300).collect();
            bail!("EWS NTLM handshake failed ({status1}): server did not return NTLM challenge. {excerpt}");
        };

        // Step 2: Compute NTLMv2 Type 3 response and send the actual SOAP envelope on the same socket.
        let type3 = ntlm::build_type3_message_b64(&type2_b64, &self.config.username, &self.password)?;
        let resp2 = self
            .ntlm_http
            .post(&self.config.endpoint_url)
            .header("Authorization", format!("NTLM {type3}"))
            .header("Content-Type", "text/xml; charset=utf-8")
            .body(envelope.to_string())
            .send()
            .await
            .context("failed to send Exchange EWS SOAP request with NTLM auth")?;

        let status2 = resp2.status();
        let text2 = resp2.text().await.unwrap_or_default();
        if status2 != StatusCode::UNAUTHORIZED {
            *authed = true;
        }
        Ok((status2, text2))
    }

    async fn soap_request(&self, body_xml: &str) -> Result<String> {
        let envelope = format!(
            r#"<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
               xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages"
               xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"
               xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Header>
    <t:RequestServerVersion Version="Exchange2013_SP1" />
  </soap:Header>
  <soap:Body>
    {body_xml}
  </soap:Body>
</soap:Envelope>"#
        );

        let (status, text) = if self.auth_mode.load(Ordering::Relaxed) == AUTH_NTLM {
            self.send_ntlm(&envelope).await?
        } else {
            let resp = self
                .http
                .post(&self.config.endpoint_url)
                .basic_auth(&self.config.username, Some(&self.password))
                .header("Content-Type", "text/xml; charset=utf-8")
                .body(envelope.clone())
                .send()
                .await
                .context("failed to reach Exchange EWS endpoint")?;

            let status = resp.status();
            let offers_ntlm = status == StatusCode::UNAUTHORIZED
                && resp
                    .headers()
                    .get_all(reqwest::header::WWW_AUTHENTICATE)
                    .iter()
                    .filter_map(|v| v.to_str().ok())
                    .any(|h| {
                        h.split(',')
                            .map(|part| part.trim())
                            .any(|part| {
                                part.eq_ignore_ascii_case("ntlm")
                                    || (part.len() > 5 && part[..5].eq_ignore_ascii_case("ntlm "))
                            })
                    });

            if offers_ntlm {
                let _ = resp.bytes().await;
                self.auth_mode.store(AUTH_NTLM, Ordering::Relaxed);
                self.send_ntlm(&envelope).await?
            } else {
                if status.is_success() {
                    self.auth_mode.store(AUTH_BASIC, Ordering::Relaxed);
                }
                let text = resp.text().await.unwrap_or_default();
                (status, text)
            }
        };

        if status == StatusCode::UNAUTHORIZED {
            bail!(
                "EWS authentication failed (401 Unauthorized) — verify username (DOMAIN\\user or user@domain.com) and password"
            );
        }
        if !status.is_success() {
            let excerpt: String = text.chars().take(300).collect();
            bail!("EWS request failed ({status}): {excerpt}");
        }
        if text.contains("ResponseClass=\"Error\"") || text.contains(":Fault>") {
            let excerpt: String = text.chars().take(400).collect();
            bail!("EWS SOAP error: {excerpt}");
        }
        Ok(text)
    }

    pub async fn test_connection(&self) -> Result<()> {
        let _ = self.list_folders().await?;
        Ok(())
    }

    /// Resolves an Exchange X.500 LegacyExchangeDN (`/O=FIRST ORGANIZATION/...`) to an SMTP
    /// address using `ResolveNames`, caching results in memory for the provider's lifetime.
    async fn resolve_exchange_dn(&self, ex_dn: &str) -> Option<String> {
        let key = ex_dn.trim().to_string();
        if key.is_empty() {
            return None;
        }
        if let Some(cached) = self.ex_dn_cache.read().await.get(&key) {
            return if cached.is_empty() {
                None
            } else {
                Some(cached.clone())
            };
        }

        let resolved = self
            .try_resolve_name(&key)
            .await
            .or_else(|| None);
        let resolved = match resolved {
            Some(email) => Some(email),
            None if !key.to_ascii_uppercase().starts_with("EX:") => {
                self.try_resolve_name(&format!("EX:{key}")).await
            }
            None => None,
        };

        self.ex_dn_cache
            .write()
            .await
            .insert(key, resolved.clone().unwrap_or_default());
        resolved
    }

    async fn try_resolve_name(&self, entry: &str) -> Option<String> {
        let body = format!(
            r#"
<m:ResolveNames ReturnFullContactData="false" SearchScope="ActiveDirectory">
  <m:UnresolvedEntry>{}</m:UnresolvedEntry>
</m:ResolveNames>"#,
            xml_escape(entry)
        );
        let xml = self.soap_request(&body).await.ok()?;
        let mut reader = Reader::from_str(&xml);
        let mut in_mailbox = false;
        let mut cur_tag = String::new();
        let mut email = String::new();

        loop {
            match reader.read_event() {
                Ok(Event::Start(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "Mailbox" {
                        in_mailbox = true;
                        email.clear();
                    }
                    cur_tag = tag;
                }
                Ok(Event::Text(t)) if in_mailbox && cur_tag == "EmailAddress" => {
                    email.push_str(&t.unescape().unwrap_or_default());
                }
                Ok(Event::End(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "Mailbox" && in_mailbox {
                        in_mailbox = false;
                        let candidate = email.trim();
                        if candidate.contains('@') {
                            return Some(candidate.to_string());
                        }
                    }
                    cur_tag.clear();
                }
                Ok(Event::Eof) => break,
                Err(_) => break,
                _ => {}
            }
        }
        None
    }

    /// Fetches multiple attachments in a single `GetAttachment` SOAP request, returning
    /// `(attachment_id, base64_content)` pairs.
    async fn fetch_attachments_b64(&self, attachment_ids: &[String]) -> HashMap<String, String> {
        let mut out = HashMap::new();
        if attachment_ids.is_empty() {
            return out;
        }
        let ids_xml = attachment_ids
            .iter()
            .map(|id| format!(r#"<t:AttachmentId Id="{}" />"#, xml_escape(id)))
            .collect::<Vec<_>>()
            .join("\n    ");
        let body = format!(
            r#"
<m:GetAttachment>
  <m:AttachmentIds>
    {ids_xml}
  </m:AttachmentIds>
</m:GetAttachment>"#
        );
        let Ok(xml) = self.soap_request(&body).await else {
            return out;
        };

        let mut reader = Reader::from_str(&xml);
        let mut in_att = false;
        let mut cur_tag = String::new();
        let mut cur_id = String::new();
        let mut cur_b64 = String::new();

        loop {
            match reader.read_event() {
                Ok(Event::Start(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "FileAttachment" {
                        in_att = true;
                        cur_id.clear();
                        cur_b64.clear();
                    } else if in_att && tag == "AttachmentId" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "Id" {
                                cur_id = attr.unescape_value().unwrap_or_default().into_owned();
                            }
                        }
                    }
                    cur_tag = tag;
                }
                Ok(Event::Empty(e)) if in_att => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "AttachmentId" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "Id" {
                                cur_id = attr.unescape_value().unwrap_or_default().into_owned();
                            }
                        }
                    }
                }
                Ok(Event::Text(t)) if in_att && cur_tag == "Content" => {
                    cur_b64.push_str(&t.unescape().unwrap_or_default());
                }
                Ok(Event::End(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "FileAttachment" && in_att {
                        in_att = false;
                        if !cur_id.is_empty() && !cur_b64.is_empty() {
                            let clean: String =
                                cur_b64.chars().filter(|c| !c.is_whitespace()).collect();
                            out.insert(cur_id.clone(), clean);
                        }
                    }
                    cur_tag.clear();
                }
                Ok(Event::Eof) => break,
                Err(_) => break,
                _ => {}
            }
        }
        out
    }
}

fn is_exchange_dn(addr: &str) -> bool {
    let t = addr.trim();
    !t.is_empty()
        && !t.contains('@')
        && (t.starts_with('/') || t.to_ascii_uppercase().contains("/O="))
}

fn normalize_snippet(raw: &str) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(180).collect()
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn local_name(raw: &[u8]) -> String {
    let s = String::from_utf8_lossy(raw);
    s.rsplit(':').next().unwrap_or(&s).to_string()
}

fn classify_ews_folder(name: &str) -> (&'static str, i64) {
    match name.trim().to_ascii_lowercase().as_str() {
        "inbox" => ("inbox", 1),
        "sent items" | "sent" => ("sent", 2),
        "drafts" => ("drafts", 3),
        "outbox" => ("outbox", 4),
        "archive" | "archived" => ("archive", 5),
        "junk email" | "spam" | "junk" => ("spam", 6),
        "deleted items" | "trash" => ("trash", 7),
        _ => ("custom", 50),
    }
}

fn normalize_ews_display_list(raw: &str) -> String {
    raw.split(';')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(", ")
}

fn format_ews_mailbox(name: &str, email: &str) -> Option<String> {
    let n = name.trim();
    let e = email.trim();
    if !n.is_empty() && !e.is_empty() && !n.eq_ignore_ascii_case(e) {
        Some(format!("{n} <{e}>"))
    } else if !e.is_empty() {
        Some(e.to_string())
    } else if !n.is_empty() {
        Some(n.to_string())
    } else {
        None
    }
}

fn parse_iso_timestamp(s: &str) -> i64 {
    DateTime::parse_from_rfc3339(s.trim())
        .map(|dt| dt.timestamp())
        .unwrap_or(0)
}

#[async_trait]
impl MailProvider for EwsProvider {
    async fn list_folders(&self) -> Result<Vec<RemoteFolder>> {
        let body = r#"
<m:FindFolder Traversal="Deep">
  <m:FolderShape>
    <t:BaseShape>IdOnly</t:BaseShape>
    <t:AdditionalProperties>
      <t:FieldURI FieldURI="folder:DisplayName" />
      <t:FieldURI FieldURI="folder:FolderClass" />
    </t:AdditionalProperties>
  </m:FolderShape>
  <m:IndexedPageFolderView MaxEntriesReturned="100" Offset="0" BasePoint="Beginning" />
  <m:ParentFolderIds>
    <t:DistinguishedFolderId Id="msgfolderroot" />
  </m:ParentFolderIds>
</m:FindFolder>"#;

        let xml = self.soap_request(body).await?;
        let mut reader = Reader::from_str(&xml);
        let mut out = Vec::new();
        let mut in_folder = false;
        let mut cur_id = String::new();
        let mut cur_name = String::new();
        let mut cur_class = String::new();
        let mut cur_tag = String::new();

        loop {
            match reader.read_event() {
                Ok(Event::Start(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "Folder" {
                        in_folder = true;
                        cur_id.clear();
                        cur_name.clear();
                        cur_class.clear();
                    } else if in_folder && tag == "FolderId" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "Id" {
                                cur_id = attr.unescape_value().unwrap_or_default().into_owned();
                            }
                        }
                    }
                    cur_tag = tag;
                }
                Ok(Event::Empty(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if in_folder && tag == "FolderId" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "Id" {
                                cur_id = attr.unescape_value().unwrap_or_default().into_owned();
                            }
                        }
                    }
                }
                Ok(Event::Text(t)) if in_folder => {
                    let txt = t.unescape().unwrap_or_default().into_owned();
                    match cur_tag.as_str() {
                        "DisplayName" => cur_name.push_str(&txt),
                        "FolderClass" => cur_class.push_str(&txt),
                        _ => {}
                    }
                }
                Ok(Event::End(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "Folder" && in_folder {
                        in_folder = false;
                        // Keep mail folders (IPF.Note or empty class)
                        if !cur_id.is_empty()
                            && !cur_name.is_empty()
                            && (cur_class.is_empty() || cur_class.starts_with("IPF.Note"))
                        {
                            let (role, sort_order) = classify_ews_folder(&cur_name);
                            out.push(RemoteFolder {
                                remote_id: cur_id.clone(),
                                name: cur_name.clone(),
                                role: role.to_string(),
                                sort_order,
                            });
                        }
                    }
                    cur_tag.clear();
                }
                Ok(Event::Eof) => break,
                Err(_) => break,
                _ => {}
            }
        }
        Ok(out)
    }

    async fn list_messages(
        &self,
        remote_folder_id: &str,
        start: usize,
        limit: usize,
    ) -> Result<Vec<RemoteMessageSummary>> {
        let offset = start.saturating_sub(1);
        let body = format!(
            r#"
<m:FindItem Traversal="Shallow">
  <m:ItemShape>
    <t:BaseShape>Default</t:BaseShape>
    <t:AdditionalProperties>
      <t:FieldURI FieldURI="item:ConversationId" />
      <t:FieldURI FieldURI="item:DateTimeReceived" />
      <t:FieldURI FieldURI="item:HasAttachments" />
      <t:FieldURI FieldURI="item:Preview" />
      <t:FieldURI FieldURI="item:DisplayTo" />
      <t:FieldURI FieldURI="item:DisplayCc" />
      <t:FieldURI FieldURI="message:IsRead" />
      <t:FieldURI FieldURI="message:From" />
      <t:FieldURI FieldURI="item:Flag" />
      <t:ExtendedFieldURI PropertyTag="0x5D01" PropertyType="String" />
      <t:ExtendedFieldURI PropertyTag="0x5D02" PropertyType="String" />
    </t:AdditionalProperties>
  </m:ItemShape>
  <m:IndexedPageItemView MaxEntriesReturned="{limit}" Offset="{offset}" BasePoint="Beginning" />
  <m:SortOrder>
    <t:FieldOrder Order="Descending">
      <t:FieldURI FieldURI="item:DateTimeReceived" />
    </t:FieldOrder>
  </m:SortOrder>
  <m:ParentFolderIds>
    <t:FolderId Id="{}" />
  </m:ParentFolderIds>
</m:FindItem>"#,
            xml_escape(remote_folder_id)
        );

        let xml = self.soap_request(&body).await?;
        let mut reader = Reader::from_str(&xml);
        let mut out = Vec::new();

        let mut in_msg = false;
        let mut in_from = false;
        let mut in_ext_prop = false;
        let mut ext_prop_is_sender_smtp = false;
        let mut cur_tag = String::new();
        let mut id = String::new();
        let mut conv_id = String::new();
        let mut subject = String::new();
        let mut preview = String::new();
        let mut from_name = String::new();
        let mut from_email = String::new();
        let mut sender_smtp = String::new();
        let mut display_to = String::new();
        let mut display_cc = String::new();
        let mut received = String::new();
        let mut is_read = false;
        let mut has_attachments = false;
        let mut flagged = false;

        loop {
            match reader.read_event() {
                Ok(Event::Start(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "Message" {
                        in_msg = true;
                        in_from = false;
                        in_ext_prop = false;
                        ext_prop_is_sender_smtp = false;
                        id.clear();
                        conv_id.clear();
                        subject.clear();
                        preview.clear();
                        from_name.clear();
                        from_email.clear();
                        sender_smtp.clear();
                        display_to.clear();
                        display_cc.clear();
                        received.clear();
                        is_read = false;
                        has_attachments = false;
                        flagged = false;
                    } else if in_msg {
                        if tag == "From" {
                            in_from = true;
                        } else if tag == "ExtendedProperty" {
                            in_ext_prop = true;
                            ext_prop_is_sender_smtp = false;
                        } else if in_ext_prop && tag == "ExtendedFieldURI" {
                            for attr in e.attributes().flatten() {
                                if local_name(attr.key.as_ref()) == "PropertyTag" {
                                    let val = attr.unescape_value().unwrap_or_default();
                                    if val.eq_ignore_ascii_case("0x5d01")
                                        || val.eq_ignore_ascii_case("0x5d02")
                                    {
                                        ext_prop_is_sender_smtp = true;
                                    }
                                }
                            }
                        } else if tag == "ItemId" {
                            for attr in e.attributes().flatten() {
                                if local_name(attr.key.as_ref()) == "Id" {
                                    id = attr.unescape_value().unwrap_or_default().into_owned();
                                }
                            }
                        } else if tag == "ConversationId" {
                            for attr in e.attributes().flatten() {
                                if local_name(attr.key.as_ref()) == "Id" {
                                    conv_id = attr.unescape_value().unwrap_or_default().into_owned();
                                }
                            }
                        }
                    }
                    cur_tag = tag;
                }
                Ok(Event::Empty(e)) if in_msg => {
                    let tag = local_name(e.name().as_ref());
                    if in_ext_prop && tag == "ExtendedFieldURI" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "PropertyTag" {
                                let val = attr.unescape_value().unwrap_or_default();
                                if val.eq_ignore_ascii_case("0x5d01")
                                    || val.eq_ignore_ascii_case("0x5d02")
                                {
                                    ext_prop_is_sender_smtp = true;
                                }
                            }
                        }
                    } else if tag == "ItemId" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "Id" {
                                id = attr.unescape_value().unwrap_or_default().into_owned();
                            }
                        }
                    } else if tag == "ConversationId" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "Id" {
                                conv_id = attr.unescape_value().unwrap_or_default().into_owned();
                            }
                        }
                    }
                }
                Ok(Event::Text(t)) if in_msg => {
                    let txt = t.unescape().unwrap_or_default().into_owned();
                    match cur_tag.as_str() {
                        "Subject" => subject.push_str(&txt),
                        "Preview" => preview.push_str(&txt),
                        "DisplayTo" => display_to.push_str(&txt),
                        "DisplayCc" => display_cc.push_str(&txt),
                        "DateTimeReceived" => received.push_str(&txt),
                        "IsRead" => is_read = txt.eq_ignore_ascii_case("true"),
                        "HasAttachments" => has_attachments = txt.eq_ignore_ascii_case("true"),
                        "FlagStatus" => flagged = txt.eq_ignore_ascii_case("flagged"),
                        "Name" if in_from => from_name.push_str(&txt),
                        "EmailAddress" if in_from => from_email.push_str(&txt),
                        "Value" if in_ext_prop && ext_prop_is_sender_smtp && sender_smtp.is_empty() => {
                            sender_smtp.push_str(&txt);
                        }
                        _ => {}
                    }
                }
                Ok(Event::End(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "From" {
                        in_from = false;
                    } else if tag == "ExtendedProperty" {
                        in_ext_prop = false;
                        ext_prop_is_sender_smtp = false;
                    } else if tag == "Message" && in_msg {
                        in_msg = false;
                        if !id.is_empty() {
                            let tid = if conv_id.is_empty() {
                                id.clone()
                            } else {
                                conv_id.clone()
                            };
                            let smtp_candidate = sender_smtp.trim();
                            let effective_email = if !smtp_candidate.is_empty()
                                && smtp_candidate.contains('@')
                                && (from_email.trim().is_empty() || is_exchange_dn(&from_email))
                            {
                                smtp_candidate.to_string()
                            } else {
                                from_email.trim().to_string()
                            };
                            let display_from = if from_name.trim().is_empty() {
                                effective_email
                                    .split('@')
                                    .next()
                                    .unwrap_or(&effective_email)
                                    .to_string()
                            } else {
                                from_name.trim().to_string()
                            };
                            out.push(RemoteMessageSummary {
                                remote_id: id.clone(),
                                remote_folder_id: remote_folder_id.to_string(),
                                thread_id: tid,
                                subject: if subject.trim().is_empty() {
                                    "(No subject)".to_string()
                                } else {
                                    subject.trim().to_string()
                                },
                                from_name: display_from,
                                from_email: effective_email,
                                to_addrs: normalize_ews_display_list(&display_to),
                                cc_addrs: normalize_ews_display_list(&display_cc),
                                received_at: parse_iso_timestamp(&received),
                                unread: !is_read,
                                starred: flagged,
                                has_attachments,
                                snippet: normalize_snippet(&preview),
                            });
                        }
                    }
                    cur_tag.clear();
                }
                Ok(Event::Eof) => break,
                Err(_) => break,
                _ => {}
            }
        }

        // Resolve any remaining internal Exchange X.500 DNs (`/O=FIRST ORGANIZATION/...`)
        // to primary SMTP addresses via ResolveNames (cached per provider instance).
        for msg in &mut out {
            if is_exchange_dn(&msg.from_email) {
                if let Some(smtp) = self.resolve_exchange_dn(&msg.from_email).await {
                    if msg.from_name == msg.from_email || is_exchange_dn(&msg.from_name) {
                        msg.from_name = smtp.split('@').next().unwrap_or(&smtp).to_string();
                    }
                    msg.from_email = smtp;
                }
            }
        }

        Ok(out)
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
        let max_entries = limit.clamp(1, 100);
        let body = format!(
            r#"
<m:FindItem Traversal="Shallow">
  <m:ItemShape>
    <t:BaseShape>Default</t:BaseShape>
    <t:AdditionalProperties>
      <t:FieldURI FieldURI="item:ParentFolderId" />
      <t:FieldURI FieldURI="item:ConversationId" />
      <t:FieldURI FieldURI="item:DateTimeReceived" />
      <t:FieldURI FieldURI="item:HasAttachments" />
      <t:FieldURI FieldURI="item:Preview" />
      <t:FieldURI FieldURI="item:DisplayTo" />
      <t:FieldURI FieldURI="item:DisplayCc" />
      <t:FieldURI FieldURI="message:IsRead" />
      <t:FieldURI FieldURI="message:From" />
      <t:FieldURI FieldURI="item:Flag" />
      <t:ExtendedFieldURI PropertyTag="0x5D01" PropertyType="String" />
      <t:ExtendedFieldURI PropertyTag="0x5D02" PropertyType="String" />
    </t:AdditionalProperties>
  </m:ItemShape>
  <m:IndexedPageItemView MaxEntriesReturned="{max_entries}" Offset="0" BasePoint="Beginning" />
  <m:SortOrder>
    <t:FieldOrder Order="Descending">
      <t:FieldURI FieldURI="item:DateTimeReceived" />
    </t:FieldOrder>
  </m:SortOrder>
  <m:ParentFolderIds>
    <t:DistinguishedFolderId Id="inbox" />
    <t:DistinguishedFolderId Id="sentitems" />
  </m:ParentFolderIds>
  <m:QueryString>{}</m:QueryString>
</m:FindItem>"#,
            xml_escape(trimmed)
        );

        let xml = self.soap_request(&body).await?;
        let mut reader = Reader::from_str(&xml);
        let mut out = Vec::new();

        let mut in_msg = false;
        let mut in_from = false;
        let mut in_ext_prop = false;
        let mut ext_prop_is_sender_smtp = false;
        let mut cur_tag = String::new();
        let mut id = String::new();
        let mut parent_folder_id = String::new();
        let mut conv_id = String::new();
        let mut subject = String::new();
        let mut preview = String::new();
        let mut from_name = String::new();
        let mut from_email = String::new();
        let mut sender_smtp = String::new();
        let mut display_to = String::new();
        let mut display_cc = String::new();
        let mut received = String::new();
        let mut is_read = false;
        let mut has_attachments = false;
        let mut flagged = false;

        loop {
            match reader.read_event() {
                Ok(Event::Start(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "Message" {
                        in_msg = true;
                        in_from = false;
                        in_ext_prop = false;
                        ext_prop_is_sender_smtp = false;
                        id.clear();
                        parent_folder_id.clear();
                        conv_id.clear();
                        subject.clear();
                        preview.clear();
                        from_name.clear();
                        from_email.clear();
                        sender_smtp.clear();
                        display_to.clear();
                        display_cc.clear();
                        received.clear();
                        is_read = false;
                        has_attachments = false;
                        flagged = false;
                    } else if in_msg {
                        if tag == "From" {
                            in_from = true;
                        } else if tag == "ExtendedProperty" {
                            in_ext_prop = true;
                            ext_prop_is_sender_smtp = false;
                        } else if tag == "ItemId" {
                            for attr in e.attributes().flatten() {
                                if local_name(attr.key.as_ref()) == "Id" {
                                    id = attr.unescape_value().unwrap_or_default().into_owned();
                                }
                            }
                        } else if tag == "ParentFolderId" {
                            for attr in e.attributes().flatten() {
                                if local_name(attr.key.as_ref()) == "Id" {
                                    parent_folder_id =
                                        attr.unescape_value().unwrap_or_default().into_owned();
                                }
                            }
                        } else if tag == "ConversationId" {
                            for attr in e.attributes().flatten() {
                                if local_name(attr.key.as_ref()) == "Id" {
                                    conv_id =
                                        attr.unescape_value().unwrap_or_default().into_owned();
                                }
                            }
                        }
                        cur_tag = tag;
                    }
                }
                Ok(Event::Empty(e)) if in_msg => {
                    let tag = local_name(e.name().as_ref());
                    if in_ext_prop && tag == "ExtendedFieldURI" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "PropertyTag" {
                                let val = attr.unescape_value().unwrap_or_default();
                                if val.eq_ignore_ascii_case("0x5d01")
                                    || val.eq_ignore_ascii_case("0x5d02")
                                {
                                    ext_prop_is_sender_smtp = true;
                                }
                            }
                        }
                    } else if tag == "ItemId" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "Id" {
                                id = attr.unescape_value().unwrap_or_default().into_owned();
                            }
                        }
                    } else if tag == "ParentFolderId" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "Id" {
                                parent_folder_id =
                                    attr.unescape_value().unwrap_or_default().into_owned();
                            }
                        }
                    } else if tag == "ConversationId" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "Id" {
                                conv_id = attr.unescape_value().unwrap_or_default().into_owned();
                            }
                        }
                    }
                }
                Ok(Event::Text(t)) if in_msg => {
                    let txt = t.unescape().unwrap_or_default().into_owned();
                    match cur_tag.as_str() {
                        "Subject" => subject.push_str(&txt),
                        "Preview" => preview.push_str(&txt),
                        "DisplayTo" => display_to.push_str(&txt),
                        "DisplayCc" => display_cc.push_str(&txt),
                        "DateTimeReceived" => received.push_str(&txt),
                        "IsRead" => is_read = txt.eq_ignore_ascii_case("true"),
                        "HasAttachments" => has_attachments = txt.eq_ignore_ascii_case("true"),
                        "FlagStatus" => flagged = txt.eq_ignore_ascii_case("flagged"),
                        "Name" if in_from => from_name.push_str(&txt),
                        "EmailAddress" if in_from => from_email.push_str(&txt),
                        "Value" if in_ext_prop && ext_prop_is_sender_smtp && sender_smtp.is_empty() => {
                            sender_smtp.push_str(&txt);
                        }
                        _ => {}
                    }
                }
                Ok(Event::End(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "From" {
                        in_from = false;
                    } else if tag == "ExtendedProperty" {
                        in_ext_prop = false;
                        ext_prop_is_sender_smtp = false;
                    } else if tag == "Message" && in_msg {
                        in_msg = false;
                        if !id.is_empty() {
                            let tid = if conv_id.is_empty() {
                                id.clone()
                            } else {
                                conv_id.clone()
                            };
                            let smtp_candidate = sender_smtp.trim();
                            let effective_email = if !smtp_candidate.is_empty()
                                && smtp_candidate.contains('@')
                                && (from_email.trim().is_empty() || is_exchange_dn(&from_email))
                            {
                                smtp_candidate.to_string()
                            } else {
                                from_email.trim().to_string()
                            };
                            let display_from = if from_name.trim().is_empty() {
                                effective_email
                                    .split('@')
                                    .next()
                                    .unwrap_or(&effective_email)
                                    .to_string()
                            } else {
                                from_name.trim().to_string()
                            };
                            out.push(RemoteMessageSummary {
                                remote_id: id.clone(),
                                remote_folder_id: parent_folder_id.clone(),
                                thread_id: tid,
                                subject: if subject.trim().is_empty() {
                                    "(No subject)".to_string()
                                } else {
                                    subject.trim().to_string()
                                },
                                from_name: display_from,
                                from_email: effective_email,
                                to_addrs: normalize_ews_display_list(&display_to),
                                cc_addrs: normalize_ews_display_list(&display_cc),
                                received_at: parse_iso_timestamp(&received),
                                unread: !is_read,
                                starred: flagged,
                                has_attachments,
                                snippet: normalize_snippet(&preview),
                            });
                        }
                    }
                    cur_tag.clear();
                }
                Ok(Event::Eof) => break,
                Err(_) => break,
                _ => {}
            }
        }

        for msg in &mut out {
            if is_exchange_dn(&msg.from_email) {
                if let Some(smtp) = self.resolve_exchange_dn(&msg.from_email).await {
                    if msg.from_name == msg.from_email || is_exchange_dn(&msg.from_name) {
                        msg.from_name = smtp.split('@').next().unwrap_or(&smtp).to_string();
                    }
                    msg.from_email = smtp;
                }
            }
        }
        out.sort_by(|a, b| b.received_at.cmp(&a.received_at));
        out.truncate(max_entries);
        Ok(out)
    }

    async fn fetch_message_body(
        &self,
        local_message_id: &str,
        _remote_folder_id: &str,
        remote_message_id: &str,
    ) -> Result<RemoteMessageBody> {
        let body = format!(
            r#"
<m:GetItem>
  <m:ItemShape>
    <t:BaseShape>IdOnly</t:BaseShape>
    <t:BodyType>HTML</t:BodyType>
    <t:AdditionalProperties>
      <t:FieldURI FieldURI="item:Body" />
      <t:FieldURI FieldURI="item:Attachments" />
      <t:FieldURI FieldURI="message:ToRecipients" />
      <t:FieldURI FieldURI="message:CcRecipients" />
      <t:FieldURI FieldURI="message:BccRecipients" />
    </t:AdditionalProperties>
  </m:ItemShape>
  <m:ItemIds>
    <t:ItemId Id="{}" />
  </m:ItemIds>
</m:GetItem>"#,
            xml_escape(remote_message_id)
        );

        let xml = self.soap_request(&body).await?;
        let mut reader = Reader::from_str(&xml);

        let mut body_html = String::new();
        let mut attachments = Vec::new();
        let mut cid_candidates: Vec<(usize, String, String, String, i64)> = Vec::new();
        let mut to_recips: Vec<(String, String)> = Vec::new();
        let mut cc_recips: Vec<(String, String)> = Vec::new();
        let mut bcc_recips: Vec<(String, String)> = Vec::new();
        let mut recip_section: Option<&'static str> = None;
        let mut in_mailbox = false;
        let mut mb_name = String::new();
        let mut mb_email = String::new();
        let mut in_att = false;
        let mut att_id = String::new();
        let mut att_name = String::new();
        let mut att_ct = String::new();
        let mut att_cid = String::new();
        let mut att_size: i64 = 0;
        let mut att_inline = false;
        let mut cur_tag = String::new();

        loop {
            match reader.read_event() {
                Ok(Event::Start(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "FileAttachment" {
                        in_att = true;
                        att_id.clear();
                        att_name.clear();
                        att_ct.clear();
                        att_cid.clear();
                        att_size = 0;
                        att_inline = false;
                    } else if tag == "ToRecipients" {
                        recip_section = Some("to");
                    } else if tag == "CcRecipients" {
                        recip_section = Some("cc");
                    } else if tag == "BccRecipients" {
                        recip_section = Some("bcc");
                    } else if recip_section.is_some() && tag == "Mailbox" {
                        in_mailbox = true;
                        mb_name.clear();
                        mb_email.clear();
                    } else if in_att && tag == "AttachmentId" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "Id" {
                                att_id = attr.unescape_value().unwrap_or_default().into_owned();
                            }
                        }
                    }
                    cur_tag = tag;
                }
                Ok(Event::Empty(e)) if in_att => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "AttachmentId" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "Id" {
                                att_id = attr.unescape_value().unwrap_or_default().into_owned();
                            }
                        }
                    }
                }
                Ok(Event::Text(t)) => {
                    let txt = t.unescape().unwrap_or_default().into_owned();
                    if in_att {
                        match cur_tag.as_str() {
                            "Name" => att_name.push_str(&txt),
                            "ContentType" => att_ct.push_str(&txt),
                            "ContentId" => att_cid.push_str(&txt),
                            "Size" => att_size = txt.trim().parse().unwrap_or(0),
                            "IsInline" => att_inline = txt.eq_ignore_ascii_case("true"),
                            _ => {}
                        }
                    } else if in_mailbox {
                        match cur_tag.as_str() {
                            "Name" => mb_name.push_str(&txt),
                            "EmailAddress" => mb_email.push_str(&txt),
                            _ => {}
                        }
                    } else if cur_tag == "Body" {
                        body_html.push_str(&txt);
                    }
                }
                Ok(Event::End(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "Mailbox" && in_mailbox {
                        in_mailbox = false;
                        let entry = (mb_name.trim().to_string(), mb_email.trim().to_string());
                        if !entry.0.is_empty() || !entry.1.is_empty() {
                            match recip_section {
                                Some("to") => to_recips.push(entry),
                                Some("cc") => cc_recips.push(entry),
                                Some("bcc") => bcc_recips.push(entry),
                                _ => {}
                            }
                        }
                    } else if tag == "ToRecipients" || tag == "CcRecipients" || tag == "BccRecipients" {
                        recip_section = None;
                        in_mailbox = false;
                    } else if tag == "FileAttachment" && in_att {
                        in_att = false;
                        if !att_id.is_empty() {
                            let ct = if att_ct.is_empty() {
                                guess_mime_from_filename(&att_name).to_string()
                            } else {
                                att_ct.clone()
                            };
                            let clean_cid = att_cid
                                .trim()
                                .trim_start_matches('<')
                                .trim_end_matches('>')
                                .trim()
                                .to_string();
                            let idx = attachments.len();
                            attachments.push(AttachmentMeta {
                                id: Uuid::new_v4().to_string(),
                                message_id: local_message_id.to_string(),
                                remote_id: att_id.clone(),
                                filename: att_name.clone(),
                                content_type: ct.clone(),
                                size_bytes: att_size,
                                is_inline: att_inline,
                            });
                            if !clean_cid.is_empty() {
                                cid_candidates.push((idx, att_id.clone(), clean_cid, ct, att_size));
                            }
                        }
                    }
                    cur_tag.clear();
                }
                Ok(Event::Eof) => break,
                Err(_) => break,
                _ => {}
            }
        }

        // Resolve inline `cid:` images (e.g. Outlook/Exchange embedded logos and screenshots)
        // into `data:` URIs via a single batched `GetAttachment` call.
        if !cid_candidates.is_empty() && !body_html.is_empty() {
            const MAX_INLINE_BYTES: i64 = 5 * 1024 * 1024;
            let body_lower = body_html.to_ascii_lowercase();
            let needed: Vec<(usize, String, String, String)> = cid_candidates
                .into_iter()
                .filter(|(_, _, cid, _, size)| {
                    *size <= MAX_INLINE_BYTES
                        && body_lower.contains(&format!("cid:{}", cid.to_ascii_lowercase()))
                })
                .map(|(idx, att_id, cid, ct, _)| (idx, att_id, cid, ct))
                .collect();

            if !needed.is_empty() {
                let ids: Vec<String> = needed.iter().map(|(_, id, _, _)| id.clone()).collect();
                let fetched = self.fetch_attachments_b64(&ids).await;
                for (idx, att_id, cid, ct) in needed {
                    if let Some(b64) = fetched.get(&att_id) {
                        let data_uri = format!("data:{ct};base64,{b64}");
                        body_html = replace_cid_case_insensitive(&body_html, &cid, &data_uri);
                        if let Some(meta) = attachments.get_mut(idx) {
                            meta.is_inline = true;
                        }
                    }
                }
            }
        }

        // Resolve any Exchange X.500 DNs in To/Cc/Bcc recipients to SMTP addresses
        let format_list = async |list: Vec<(String, String)>| -> Option<String> {
            let mut formatted = Vec::with_capacity(list.len());
            for (name, mut email) in list {
                if is_exchange_dn(&email) {
                    if let Some(smtp) = self.resolve_exchange_dn(&email).await {
                        email = smtp;
                    }
                }
                if let Some(addr) = format_ews_mailbox(&name, &email) {
                    formatted.push(addr);
                }
            }
            if formatted.is_empty() {
                None
            } else {
                Some(formatted.join(", "))
            }
        };

        let to_addrs = format_list(to_recips).await;
        let cc_addrs = format_list(cc_recips).await;
        let bcc_addrs = format_list(bcc_recips).await;

        let plain = strip_html_tags(&body_html);
        Ok(RemoteMessageBody {
            body_html: Some(body_html),
            body_text: if plain.is_empty() { None } else { Some(plain) },
            attachments,
            to_addrs,
            cc_addrs,
            bcc_addrs,
        })
    }

    async fn download_attachment(
        &self,
        _remote_folder_id: &str,
        _remote_message_id: &str,
        remote_attachment_id: &str,
    ) -> Result<Vec<u8>> {
        let body = format!(
            r#"
<m:GetAttachment>
  <m:AttachmentIds>
    <t:AttachmentId Id="{}" />
  </m:AttachmentIds>
</m:GetAttachment>"#,
            xml_escape(remote_attachment_id)
        );
        let xml = self.soap_request(&body).await?;
        let mut reader = Reader::from_str(&xml);
        let mut cur_tag = String::new();
        let mut b64 = String::new();

        loop {
            match reader.read_event() {
                Ok(Event::Start(e)) => cur_tag = local_name(e.name().as_ref()),
                Ok(Event::Text(t)) if cur_tag == "Content" => {
                    b64.push_str(&t.unescape().unwrap_or_default());
                }
                Ok(Event::End(_)) => cur_tag.clear(),
                Ok(Event::Eof) => break,
                Err(_) => break,
                _ => {}
            }
        }

        let clean: String = b64.chars().filter(|c| !c.is_whitespace()).collect();
        STANDARD
            .decode(&clean)
            .map_err(|e| anyhow!("failed to decode EWS attachment base64: {e}"))
    }

    async fn set_unread(&self, remote_message_id: &str, unread: bool) -> Result<()> {
        let is_read = if unread { "false" } else { "true" };
        let body = format!(
            r#"
<m:UpdateItem MessageDisposition="SaveOnly" ConflictResolution="AlwaysOverwrite">
  <m:ItemChanges>
    <t:ItemChange>
      <t:ItemId Id="{}" />
      <t:Updates>
        <t:SetItemField>
          <t:FieldURI FieldURI="message:IsRead" />
          <t:Message>
            <t:IsRead>{is_read}</t:IsRead>
          </t:Message>
        </t:SetItemField>
      </t:Updates>
    </t:ItemChange>
  </m:ItemChanges>
</m:UpdateItem>"#,
            xml_escape(remote_message_id)
        );
        let _ = self.soap_request(&body).await?;
        Ok(())
    }

    async fn set_starred(&self, remote_message_id: &str, starred: bool) -> Result<()> {
        let status = if starred { "Flagged" } else { "NotFlagged" };
        let body = format!(
            r#"
<m:UpdateItem MessageDisposition="SaveOnly" ConflictResolution="AlwaysOverwrite">
  <m:ItemChanges>
    <t:ItemChange>
      <t:ItemId Id="{}" />
      <t:Updates>
        <t:SetItemField>
          <t:FieldURI FieldURI="item:Flag" />
          <t:Message>
            <t:Flag>
              <t:FlagStatus>{status}</t:FlagStatus>
            </t:Flag>
          </t:Message>
        </t:SetItemField>
      </t:Updates>
    </t:ItemChange>
  </m:ItemChanges>
</m:UpdateItem>"#,
            xml_escape(remote_message_id)
        );
        let _ = self.soap_request(&body).await?;
        Ok(())
    }

    async fn move_message(
        &self,
        remote_message_id: &str,
        dest_remote_folder_id: &str,
    ) -> Result<()> {
        let body = format!(
            r#"
<m:MoveItem>
  <m:ToFolderId>
    <t:FolderId Id="{}" />
  </m:ToFolderId>
  <m:ItemIds>
    <t:ItemId Id="{}" />
  </m:ItemIds>
</m:MoveItem>"#,
            xml_escape(dest_remote_folder_id),
            xml_escape(remote_message_id)
        );
        let _ = self.soap_request(&body).await?;
        Ok(())
    }

    async fn delete_message(&self, _remote_folder_id: &str, remote_message_id: &str) -> Result<()> {
        let body = format!(
            r#"
<m:DeleteItem DeleteType="MoveToDeletedItems">
  <m:ItemIds>
    <t:ItemId Id="{}" />
  </m:ItemIds>
</m:DeleteItem>"#,
            xml_escape(remote_message_id)
        );
        let _ = self.soap_request(&body).await?;
        Ok(())
    }

    async fn send_mail(&self, _from_address: &str, req: &SendMailRequest) -> Result<()> {
        let disposition = if req.is_draft {
            "SaveOnly"
        } else {
            "SendAndSaveCopy"
        };

        let render_recips = |raw: &str| -> String {
            raw.split([',', ';'])
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|addr| {
                    let email_only = if let (Some(lt), Some(gt)) = (addr.rfind('<'), addr.rfind('>')) {
                        if lt < gt {
                            addr[lt + 1..gt].trim()
                        } else {
                            addr
                        }
                    } else {
                        addr
                    };
                    format!(
                        "<t:Mailbox><t:EmailAddress>{}</t:EmailAddress></t:Mailbox>",
                        xml_escape(email_only)
                    )
                })
                .collect::<Vec<_>>()
                .join("")
        };

        let to_xml = render_recips(&req.to);
        let cc_xml = req
            .cc
            .as_deref()
            .map(render_recips)
            .filter(|s| !s.is_empty())
            .map(|s| format!("<t:CcRecipients>{s}</t:CcRecipients>"))
            .unwrap_or_default();
        let bcc_xml = req
            .bcc
            .as_deref()
            .map(render_recips)
            .filter(|s| !s.is_empty())
            .map(|s| format!("<t:BccRecipients>{s}</t:BccRecipients>"))
            .unwrap_or_default();
        let (body_html, inline_images) = extract_inline_data_images(&req.body_html);
        let atts_xml = if req.attachments.is_empty() && inline_images.is_empty() {
            String::new()
        } else {
            let mut items = String::new();
            for img in inline_images {
                items.push_str(&format!(
                    "<t:FileAttachment><t:Name>{}</t:Name><t:ContentType>{}</t:ContentType><t:ContentId>{}</t:ContentId><t:IsInline>true</t:IsInline><t:Content>{}</t:Content></t:FileAttachment>",
                    xml_escape(&img.filename),
                    xml_escape(&img.content_type),
                    xml_escape(&img.content_id),
                    STANDARD.encode(&img.data)
                ));
            }
            for a in &req.attachments {
                items.push_str(&format!(
                    "<t:FileAttachment><t:Name>{}</t:Name><t:ContentType>{}</t:ContentType><t:Content>{}</t:Content></t:FileAttachment>",
                    xml_escape(&a.filename),
                    xml_escape(&a.content_type),
                    a.data_base64
                ));
            }
            format!("<t:Attachments>{items}</t:Attachments>")
        };

        let body = format!(
            r#"
<m:CreateItem MessageDisposition="{disposition}">
  <m:Items>
    <t:Message>
      <t:Subject>{}</t:Subject>
      <t:Body BodyType="HTML">{}</t:Body>
      {atts_xml}
      <t:ToRecipients>{to_xml}</t:ToRecipients>
      {cc_xml}
      {bcc_xml}
    </t:Message>
  </m:Items>
</m:CreateItem>"#,
            xml_escape(&req.subject),
            xml_escape(&body_html)
        );

        let _ = self.soap_request(&body).await?;
        Ok(())
    }

    async fn list_contacts(&self) -> Result<Vec<RemoteContact>> {
        let body = r#"
<m:FindItem Traversal="Shallow">
  <m:ItemShape>
    <t:BaseShape>Default</t:BaseShape>
  </m:ItemShape>
  <m:IndexedPageItemView MaxEntriesReturned="200" Offset="0" BasePoint="Beginning" />
  <m:ParentFolderIds>
    <t:DistinguishedFolderId Id="contacts" />
  </m:ParentFolderIds>
</m:FindItem>"#;

        let Ok(xml) = self.soap_request(body).await else {
            return Ok(Vec::new());
        };
        let mut reader = Reader::from_str(&xml);
        let mut out = Vec::new();
        let mut in_contact = false;
        let mut cur_tag = String::new();
        let mut id = String::new();
        let mut name = String::new();
        let mut email = String::new();
        let mut company = String::new();

        loop {
            match reader.read_event() {
                Ok(Event::Start(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "Contact" {
                        in_contact = true;
                        id.clear();
                        name.clear();
                        email.clear();
                        company.clear();
                    } else if in_contact && tag == "ItemId" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "Id" {
                                id = attr.unescape_value().unwrap_or_default().into_owned();
                            }
                        }
                    }
                    cur_tag = tag;
                }
                Ok(Event::Empty(e)) if in_contact => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "ItemId" {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()) == "Id" {
                                id = attr.unescape_value().unwrap_or_default().into_owned();
                            }
                        }
                    }
                }
                Ok(Event::Text(t)) if in_contact => {
                    let txt = t.unescape().unwrap_or_default().into_owned();
                    match cur_tag.as_str() {
                        "DisplayName" => name.push_str(&txt),
                        "CompanyName" => company.push_str(&txt),
                        "Entry" if email.is_empty() && txt.contains('@') => email = txt.trim().to_string(),
                        _ => {}
                    }
                }
                Ok(Event::CData(c)) if in_contact => {
                    let txt = String::from_utf8_lossy(c.as_ref()).into_owned();
                    match cur_tag.as_str() {
                        "DisplayName" => name.push_str(&txt),
                        "CompanyName" => company.push_str(&txt),
                        "Entry" if email.is_empty() && txt.contains('@') => email = txt.trim().to_string(),
                        _ => {}
                    }
                }
                Ok(Event::End(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "Contact" && in_contact {
                        in_contact = false;
                        if !email.is_empty() {
                            out.push(RemoteContact {
                                remote_id: if id.is_empty() { email.clone() } else { id.clone() },
                                input: ContactInput {
                                    id: None,
                                    account_id: None,
                                    name: name.trim().to_string(),
                                    email: email.clone(),
                                    phone: String::new(),
                                    company: company.trim().to_string(),
                                    notes: String::new(),
                                },
                            });
                        }
                    }
                    cur_tag.clear();
                }
                Ok(Event::Eof) => break,
                Err(_) => break,
                _ => {}
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_ews_urls() {
        assert_eq!(
            normalize_ews_endpoint_url("https://mail.epayuni.com"),
            "https://mail.epayuni.com/EWS/Exchange.asmx"
        );
        assert_eq!(
            normalize_ews_endpoint_url("https://mail.epayuni.com/"),
            "https://mail.epayuni.com/EWS/Exchange.asmx"
        );
        assert_eq!(
            normalize_ews_endpoint_url("mail.epayuni.com"),
            "https://mail.epayuni.com/EWS/Exchange.asmx"
        );
        assert_eq!(
            normalize_ews_endpoint_url("https://mail.epayuni.com/EWS"),
            "https://mail.epayuni.com/EWS/Exchange.asmx"
        );
        assert_eq!(
            normalize_ews_endpoint_url("https://mail.epayuni.com/ews/"),
            "https://mail.epayuni.com/ews/Exchange.asmx"
        );
        assert_eq!(
            normalize_ews_endpoint_url("https://mail.epayuni.com/EWS/Exchange.asmx"),
            "https://mail.epayuni.com/EWS/Exchange.asmx"
        );
        assert_eq!(
            normalize_ews_endpoint_url("https://mail.epayuni.com:8443"),
            "https://mail.epayuni.com:8443/EWS/Exchange.asmx"
        );
    }

    #[test]
    fn exchange_dn_detection_and_snippet_normalization() {
        assert!(is_exchange_dn(
            "/O=FIRST ORGANIZATION/OU=EXCHANGE ADMINISTRATIVE GROUP (FYDIBOHF23SPDLT)/CN=RECIPIENTS/CN=ASSIM"
        ));
        assert!(!is_exchange_dn("assim@epayuni.com"));
        assert!(!is_exchange_dn(""));
        assert_eq!(
            normalize_snippet("  Hi Tahir,\r\n\n  I hope you're doing well.  "),
            "Hi Tahir, I hope you're doing well."
        );
    }
}
