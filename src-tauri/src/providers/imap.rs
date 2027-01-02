use std::collections::{HashMap, HashSet};
use std::pin::Pin;
use std::sync::{Arc, RwLock};
use std::task::{Context as TaskContext, Poll};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail};
use async_trait::async_trait;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use futures_util::TryStreamExt;
use lettre::message::{Attachment as LettreAttachment, MultiPart, SinglePart, header::ContentType};
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message as LettreMessage, Tokio1Executor};
use mail_parser::{MessageParser, MimeHeaders};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;
use uuid::Uuid;

use crate::models::{AttachmentMeta, ImapProviderConfig, SendMailRequest};
use crate::providers::zoho::guess_mime_from_filename;
use crate::providers::{
    MailProvider, RemoteFolder, RemoteMessageBody, RemoteMessageSummary,
    extract_inline_data_images, replace_cid_case_insensitive, strip_html_tags,
};

pub const IMAP_ID_SEP: char = '\x1f';
pub const GMAIL_IMAP_SCHEDULED_FOLDER_ID: &str = "__GMAIL_SCHEDULED__";

const GMAIL_IMAP_ARCHIVE_SEARCH: &str =
    r#"X-GM-RAW "-in:inbox -in:spam -in:trash -in:sent -in:draft -in:chats -in:scheduled""#;
const GMAIL_IMAP_SCHEDULED_SEARCH: &str = r#"X-GM-RAW "in:scheduled""#;

pub fn encode_imap_remote_id(folder: &str, uid: u32) -> String {
    format!("{folder}{IMAP_ID_SEP}{uid}")
}

pub fn decode_imap_remote_id(remote_id: &str) -> Result<(&str, u32)> {
    if let Some((folder, uid_str)) = remote_id.rsplit_once(IMAP_ID_SEP) {
        let uid: u32 = uid_str
            .parse()
            .with_context(|| format!("invalid IMAP UID in remote_id '{remote_id}'"))?;
        return Ok((folder, uid));
    }
    let uid: u32 = remote_id
        .parse()
        .with_context(|| format!("invalid IMAP remote_id '{remote_id}'"))?;
    Ok(("INBOX", uid))
}

#[derive(Debug)]
struct NoCertVerification;

impl ServerCertVerifier for NoCertVerification {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> std::result::Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![
            SignatureScheme::RSA_PKCS1_SHA256,
            SignatureScheme::RSA_PKCS1_SHA384,
            SignatureScheme::RSA_PKCS1_SHA512,
            SignatureScheme::ECDSA_NISTP256_SHA256,
            SignatureScheme::ECDSA_NISTP384_SHA384,
            SignatureScheme::ECDSA_NISTP521_SHA512,
            SignatureScheme::RSA_PSS_SHA256,
            SignatureScheme::RSA_PSS_SHA384,
            SignatureScheme::RSA_PSS_SHA512,
            SignatureScheme::ED25519,
        ]
    }
}

#[derive(Debug)]
enum ImapStream {
    Plain(TcpStream),
    Tls(Box<TlsStream<TcpStream>>),
}

impl AsyncRead for ImapStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            Self::Plain(s) => Pin::new(s).poll_read(cx, buf),
            Self::Tls(s) => Pin::new(s).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for ImapStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        match self.get_mut() {
            Self::Plain(s) => Pin::new(s).poll_write(cx, buf),
            Self::Tls(s) => Pin::new(s).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut TaskContext<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            Self::Plain(s) => Pin::new(s).poll_flush(cx),
            Self::Tls(s) => Pin::new(s).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut TaskContext<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            Self::Plain(s) => Pin::new(s).poll_shutdown(cx),
            Self::Tls(s) => Pin::new(s).poll_shutdown(cx),
        }
    }
}

type ImapSession = async_imap::Session<ImapStream>;

#[allow(deprecated)]
fn build_tls_config(accept_invalid_certs: bool) -> Arc<ClientConfig> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    if accept_invalid_certs {
        let cfg = ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .expect("valid TLS versions")
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(NoCertVerification))
            .with_no_client_auth();
        return Arc::new(cfg);
    }

    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let cfg = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("valid TLS versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
    Arc::new(cfg)
}

/// Opaque persistent IMAP IDLE session handle held across keepalive cycles.
pub struct ImapIdleSession(Option<ImapSession>);

impl ImapIdleSession {
    pub fn new() -> Self {
        Self(None)
    }

    pub fn clear(&mut self) {
        self.0 = None;
    }
}

const IMAP_POOL_MAX_IDLE: Duration = Duration::from_secs(90);

#[derive(Clone)]
pub struct ImapProvider {
    config: ImapProviderConfig,
    password: String,
    all_mail_folders: Arc<RwLock<HashSet<String>>>,
    pooled_session: Arc<tokio::sync::Mutex<Option<(ImapSession, Instant)>>>,
}

impl std::fmt::Debug for ImapProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ImapProvider")
            .field("host", &self.config.imap_host)
            .field("port", &self.config.imap_port)
            .finish()
    }
}

impl ImapProvider {
    pub fn new(config: ImapProviderConfig, password: String) -> Self {
        Self {
            config,
            password,
            all_mail_folders: Arc::new(RwLock::new(HashSet::new())),
            pooled_session: Arc::new(tokio::sync::Mutex::new(None)),
        }
    }

    async fn acquire_session(&self) -> Result<(ImapSession, bool)> {
        let cached = {
            let mut guard = self.pooled_session.lock().await;
            guard.take()
        };
        if let Some((mut session, stored_at)) = cached {
            if stored_at.elapsed() < IMAP_POOL_MAX_IDLE {
                return Ok((session, true));
            }
            let _ = session.logout().await;
        }
        Ok((self.connect().await?, false))
    }

    async fn release_session(&self, session: ImapSession) {
        let displaced = {
            let mut guard = self.pooled_session.lock().await;
            guard.replace((session, Instant::now()))
        };
        if let Some((mut old_session, _)) = displaced {
            let _ = old_session.logout().await;
        }
    }

    fn is_all_mail_folder(&self, remote_folder_id: &str) -> bool {
        if self
            .all_mail_folders
            .read()
            .map(|set| set.contains(remote_folder_id))
            .unwrap_or(false)
        {
            return true;
        }
        let lower = remote_folder_id.to_ascii_lowercase();
        matches!(
            lower.as_str(),
            "[gmail]/all mail" | "[google mail]/all mail"
        )
    }

    async fn resolve_all_mail_folder(&self, session: &mut ImapSession) -> Result<String> {
        if let Ok(guard) = self.all_mail_folders.read() {
            if let Some(name) = guard.iter().next() {
                return Ok(name.clone());
            }
        }
        if let Ok(names_stream) = session.list(Some(""), Some("*")).await {
            if let Ok(names) = names_stream.try_collect::<Vec<_>>().await {
                let mut detected = HashSet::new();
                for name in names {
                    let raw_name = name.name().to_string();
                    if raw_name.is_empty() {
                        continue;
                    }
                    let attrs = name.attributes();
                    if is_all_mail_attr_or_name(&raw_name, attrs) {
                        detected.insert(raw_name);
                    }
                }
                if let Some(first) = detected.iter().next().cloned() {
                    if let Ok(mut guard) = self.all_mail_folders.write() {
                        *guard = detected;
                    }
                    return Ok(first);
                }
            }
        }
        Ok("[Gmail]/All Mail".to_string())
    }

    async fn connect(&self) -> Result<ImapSession> {
        let addr = format!("{}:{}", self.config.imap_host, self.config.imap_port);
        let tcp = tokio::time::timeout(
            std::time::Duration::from_secs(20),
            TcpStream::connect(&addr),
        )
        .await
        .with_context(|| format!("timed out connecting to IMAP server {addr}"))?
        .with_context(|| format!("failed to connect to IMAP server {addr}"))?;

        let tls_mode = self.config.imap_tls.to_ascii_lowercase();
        let client = match tls_mode.as_str() {
            "implicit" | "tls" | "ssl" => {
                let tls_cfg = build_tls_config(self.config.accept_invalid_certs);
                let connector = TlsConnector::from(tls_cfg);
                let server_name = ServerName::try_from(self.config.imap_host.clone())
                    .map_err(|_| anyhow!("invalid IMAP server host '{}'", self.config.imap_host))?;
                let tls_stream = tokio::time::timeout(
                    std::time::Duration::from_secs(20),
                    connector.connect(server_name, tcp),
                )
                .await
                .context("IMAP implicit TLS handshake timed out")?
                .context("IMAP implicit TLS handshake failed")?;
                let mut c = async_imap::Client::new(ImapStream::Tls(Box::new(tls_stream)));
                c.read_response().await.context("missing IMAP greeting")??;
                c
            }
            "starttls" => {
                let mut plain_client = async_imap::Client::new(tcp);
                plain_client
                    .read_response()
                    .await
                    .context("missing IMAP greeting")??;
                plain_client
                    .run_command_and_check_ok("STARTTLS", None)
                    .await
                    .context("IMAP STARTTLS failed")?;
                let tcp_inner = plain_client.into_inner();
                let tls_cfg = build_tls_config(self.config.accept_invalid_certs);
                let connector = TlsConnector::from(tls_cfg);
                let server_name = ServerName::try_from(self.config.imap_host.clone())
                    .map_err(|_| anyhow!("invalid IMAP server host '{}'", self.config.imap_host))?;
                let tls_stream = tokio::time::timeout(
                    std::time::Duration::from_secs(20),
                    connector.connect(server_name, tcp_inner),
                )
                .await
                .context("IMAP STARTTLS handshake timed out")?
                .context("IMAP STARTTLS handshake failed")?;
                async_imap::Client::new(ImapStream::Tls(Box::new(tls_stream)))
            }
            "none" | "plain" => {
                let mut c = async_imap::Client::new(ImapStream::Plain(tcp));
                c.read_response().await.context("missing IMAP greeting")??;
                c
            }
            other => {
                bail!("unsupported IMAP TLS mode '{other}' (expected implicit, starttls, or none)");
            }
        };

        let session = client
            .login(&self.config.username, &self.password)
            .await
            .map_err(|(err, _)| anyhow!("IMAP login failed: {err}"))?;
        Ok(session)
    }

    pub async fn test_connection(&self) -> Result<()> {
        let mut session = self.connect().await?;
        let _ = session.logout().await;
        Ok(())
    }

    /// Waits on IMAP IDLE for `INBOX` changes up to `max_wait`, reusing `idle_session`
    /// across keepalive cycles so the connection does not perform a fresh TCP+TLS+LOGIN
    /// every 4 minutes. Returns `Ok(true)` if the server pushed a mailbox update,
    /// `Ok(false)` on normal timeout.
    pub async fn wait_for_inbox_update_persistent(
        &self,
        idle_session: &mut ImapIdleSession,
        max_wait: std::time::Duration,
    ) -> Result<bool> {
        let session = match idle_session.0.take() {
            Some(s) => s,
            None => {
                let mut s = self.connect().await?;
                s.select("INBOX")
                    .await
                    .context("IMAP IDLE failed to select INBOX")?;
                s
            }
        };
        let mut idle = session.idle();
        idle.init().await.context("IMAP IDLE init failed")?;
        let (wait_fut, _interrupt) = idle.wait_with_timeout(max_wait);
        let outcome = wait_fut.await.context("IMAP IDLE wait failed")?;
        let session = idle.done().await.context("IMAP IDLE DONE failed")?;
        idle_session.0 = Some(session);
        Ok(matches!(
            outcome,
            async_imap::extensions::idle::IdleResponse::NewData(_)
        ))
    }

    async fn list_folders_on_session(&self, session: &mut ImapSession) -> Result<Vec<RemoteFolder>> {
        let has_gmail_ext = session
            .capabilities()
            .await
            .map(|caps| caps.has_str("X-GM-EXT-1"))
            .unwrap_or(false);
        let names_stream = session.list(Some(""), Some("*")).await?;
        let names: Vec<_> = names_stream.try_collect().await?;

        let mut out = Vec::new();
        let mut detected_all_mail = HashSet::new();
        let mut has_outbox = false;
        for name in names {
            let raw_name = name.name().to_string();
            if raw_name.is_empty() {
                continue;
            }
            let attrs = name.attributes();
            let is_noselect = attrs
                .iter()
                .any(|a| matches!(a, async_imap::types::NameAttribute::NoSelect));
            if is_noselect || is_virtual_duplicate_imap_folder(&raw_name, attrs) {
                continue;
            }
            if is_all_mail_attr_or_name(&raw_name, attrs) {
                detected_all_mail.insert(raw_name.clone());
            }
            let (role, sort_order) = classify_imap_folder(&raw_name, attrs);
            if role == "outbox" {
                has_outbox = true;
            }
            let display_name = raw_name
                .rsplit(['/', '.'])
                .next()
                .unwrap_or(&raw_name)
                .to_string();
            out.push(RemoteFolder {
                remote_id: raw_name,
                name: display_name,
                role: role.to_string(),
                sort_order,
            });
        }
        if has_gmail_ext && !detected_all_mail.is_empty() && !has_outbox {
            out.push(RemoteFolder {
                remote_id: GMAIL_IMAP_SCHEDULED_FOLDER_ID.to_string(),
                name: "Outbox".to_string(),
                role: "outbox".to_string(),
                sort_order: 4,
            });
        }
        if let Ok(mut guard) = self.all_mail_folders.write() {
            *guard = detected_all_mail;
        }
        Ok(out)
    }

    async fn folder_sync_token_on_session(
        &self,
        session: &mut ImapSession,
        remote_folder_id: &str,
    ) -> Result<Option<String>> {
        let is_gmail_scheduled = remote_folder_id == GMAIL_IMAP_SCHEDULED_FOLDER_ID;
        let target_mailbox = if is_gmail_scheduled {
            self.resolve_all_mail_folder(session).await?
        } else {
            remote_folder_id.to_string()
        };
        let mailbox = session
            .examine(&target_mailbox)
            .await
            .with_context(|| format!("IMAP EXAMINE '{target_mailbox}' failed"))?;

        // Only return a skip token when the server provides CONDSTORE HIGHESTMODSEQ,
        // which guarantees flag changes (\Seen, \Flagged) also advance the token.
        let Some(modseq) = mailbox.highest_modseq else {
            return Ok(None);
        };
        Ok(Some(format!(
            "v:{:?}|n:{:?}|e:{}|m:{}",
            mailbox.uid_validity, mailbox.uid_next, mailbox.exists, modseq
        )))
    }

    async fn list_messages_on_session(
        &self,
        session: &mut ImapSession,
        remote_folder_id: &str,
        start: usize,
        limit: usize,
    ) -> Result<Vec<RemoteMessageSummary>> {
        let is_gmail_scheduled = remote_folder_id == GMAIL_IMAP_SCHEDULED_FOLDER_ID;
        let target_mailbox = if is_gmail_scheduled {
            self.resolve_all_mail_folder(session).await?
        } else {
            remote_folder_id.to_string()
        };

        let mailbox = session
            .examine(&target_mailbox)
            .await
            .with_context(|| format!("IMAP EXAMINE '{target_mailbox}' failed"))?;

        let total = mailbox.exists as usize;
        if total == 0 {
            return Ok(Vec::new());
        }

        // `start` is 1-indexed from newest message
        let offset = start.saturating_sub(1);

        // Gmail's `[Gmail]/All Mail` (`\All`) mirrors every message in INBOX, Sent, Drafts,
        // Scheduled, etc. When the server supports `X-GM-EXT-1`, filter Archive to truly
        // archived messages (`-in:scheduled`, etc.) and query Scheduled (`in:scheduled`) for
        // the virtual Outbox folder.
        let has_gmail_ext = (is_gmail_scheduled || self.is_all_mail_folder(&target_mailbox))
            && session
                .capabilities()
                .await
                .map(|caps| caps.has_str("X-GM-EXT-1"))
                .unwrap_or(false);

        if is_gmail_scheduled && !has_gmail_ext {
            return Ok(Vec::new());
        }

        let gmail_search_query = if is_gmail_scheduled {
            Some(GMAIL_IMAP_SCHEDULED_SEARCH)
        } else if has_gmail_ext {
            Some(GMAIL_IMAP_ARCHIVE_SEARCH)
        } else {
            None
        };

        let fetches = if let Some(search_query) = gmail_search_query {
            let mut uids: Vec<u32> = session
                .uid_search(search_query)
                .await
                .with_context(|| {
                    format!("IMAP Gmail UID SEARCH ({search_query}) failed for '{target_mailbox}'")
                })?
                .into_iter()
                .collect();
            uids.sort_unstable_by(|a, b| b.cmp(a));
            let page_uids: Vec<u32> = uids.into_iter().skip(offset).take(limit).collect();
            if page_uids.is_empty() {
                return Ok(Vec::new());
            }
            let uid_seq = page_uids
                .iter()
                .map(u32::to_string)
                .collect::<Vec<_>>()
                .join(",");
            let fetches_stream = session
                .uid_fetch(&uid_seq, "(UID FLAGS INTERNALDATE ENVELOPE)")
                .await?;
            let mut fetches: Vec<_> = fetches_stream.try_collect().await?;
            fetches.sort_by(|a, b| b.uid.cmp(&a.uid));
            fetches
        } else {
            if offset >= total {
                return Ok(Vec::new());
            }
            let seq_end = total - offset;
            let seq_start = seq_end.saturating_sub(limit).saturating_add(1).max(1);
            let range = format!("{seq_start}:{seq_end}");

            let fetches_stream = session
                .fetch(&range, "(UID FLAGS INTERNALDATE ENVELOPE)")
                .await?;
            let mut fetches: Vec<_> = fetches_stream.try_collect().await?;

            // Newest first
            fetches.reverse();
            fetches
        };

        let mut out = Vec::with_capacity(fetches.len());
        for fetch in fetches {
            let Some(uid) = fetch.uid else {
                continue;
            };
            let mut seen = false;
            let mut starred = false;
            let mut deleted = false;
            for flag in fetch.flags() {
                match flag {
                    async_imap::types::Flag::Seen => seen = true,
                    async_imap::types::Flag::Flagged => starred = true,
                    async_imap::types::Flag::Deleted => deleted = true,
                    _ => {}
                }
            }
            if deleted {
                continue;
            }

            let received_at = fetch
                .internal_date()
                .map(|dt| dt.timestamp())
                .unwrap_or(0);

            let (subject, from_name, from_email, to_addrs, cc_addrs, thread_id) =
                if let Some(env) = fetch.envelope() {
                    let subj = env
                        .subject
                        .as_deref()
                        .map(|b| decode_rfc2047_header(&String::from_utf8_lossy(b)))
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| "(No subject)".to_string());
                    let (fnm, fem) = env
                        .from
                        .as_ref()
                        .and_then(|v| v.first())
                        .map(decode_imap_addr)
                        .unwrap_or_default();
                    let display_from = if fnm.is_empty() {
                        fem.split('@').next().unwrap_or(&fem).to_string()
                    } else {
                        fnm
                    };
                    let to = format_addr_list(env.to.as_ref());
                    let cc = format_addr_list(env.cc.as_ref());
                    let norm_subj = normalize_thread_subject(&subj);
                    let tid = if !norm_subj.is_empty() && norm_subj != "(no subject)" {
                        format!("subj:{norm_subj}")
                    } else {
                        encode_imap_remote_id(&target_mailbox, uid)
                    };
                    (subj, display_from, fem, to, cc, tid)
                } else {
                    (
                        "(No subject)".to_string(),
                        String::new(),
                        String::new(),
                        String::new(),
                        String::new(),
                        encode_imap_remote_id(&target_mailbox, uid),
                    )
                };

            out.push(RemoteMessageSummary {
                remote_id: encode_imap_remote_id(&target_mailbox, uid),
                remote_folder_id: target_mailbox.clone(),
                thread_id,
                subject,
                from_name,
                from_email,
                to_addrs,
                cc_addrs,
                received_at,
                unread: !seen,
                starred,
                has_attachments: false,
                snippet: String::new(),
            });
        }

        Ok(out)
    }

    async fn search_messages_on_session(
        &self,
        session: &mut ImapSession,
        query: &str,
        limit: usize,
    ) -> Result<Vec<RemoteMessageSummary>> {
        let max_results = limit.clamp(1, 100);
        let has_gmail_ext = session
            .capabilities()
            .await
            .map(|caps| caps.has_str("X-GM-EXT-1"))
            .unwrap_or(false);

        let (mailboxes, imap_query) = if has_gmail_ext {
            let all_mail = self.resolve_all_mail_folder(session).await?;
            let escaped = query.trim().replace('\\', "\\\\").replace('"', "\\\"");
            (vec![all_mail], format!("X-GM-RAW \"{escaped}\""))
        } else {
            let criteria = build_imap_search_criteria(query);
            if criteria.is_empty() {
                return Ok(Vec::new());
            }
            let folders = self.list_folders_on_session(session).await.unwrap_or_default();
            let mut targets: Vec<String> = Vec::new();
            for preferred_role in ["inbox", "sent", "archive"] {
                if let Some(f) = folders.iter().find(|f| f.role == preferred_role) {
                    if !targets.contains(&f.remote_id) {
                        targets.push(f.remote_id.clone());
                    }
                }
            }
            if targets.is_empty() {
                targets.push("INBOX".into());
            }
            (targets, criteria)
        };

        let mut all_results: Vec<RemoteMessageSummary> = Vec::new();

        for mailbox_name in mailboxes {
            if session.examine(&mailbox_name).await.is_err() {
                continue;
            }
            let Ok(uid_set) = session.uid_search(&imap_query).await else {
                continue;
            };
            let mut uids: Vec<u32> = uid_set.into_iter().collect();
            if uids.is_empty() {
                continue;
            }
            uids.sort_unstable_by(|a, b| b.cmp(a));
            uids.truncate(max_results);
            let uid_seq = uids
                .iter()
                .map(u32::to_string)
                .collect::<Vec<_>>()
                .join(",");
            let Ok(fetches_stream) = session
                .uid_fetch(&uid_seq, "(UID FLAGS INTERNALDATE ENVELOPE)")
                .await
            else {
                continue;
            };
            let Ok(fetches): Result<Vec<_>, _> = fetches_stream.try_collect().await else {
                continue;
            };

            for fetch in fetches {
                let Some(uid) = fetch.uid else {
                    continue;
                };
                let mut seen = false;
                let mut starred = false;
                let mut deleted = false;
                for flag in fetch.flags() {
                    match flag {
                        async_imap::types::Flag::Seen => seen = true,
                        async_imap::types::Flag::Flagged => starred = true,
                        async_imap::types::Flag::Deleted => deleted = true,
                        _ => {}
                    }
                }
                if deleted {
                    continue;
                }
                let received_at = fetch
                    .internal_date()
                    .map(|dt| dt.timestamp())
                    .unwrap_or(0);
                let (subject, from_name, from_email, to_addrs, cc_addrs, thread_id) =
                    if let Some(env) = fetch.envelope() {
                        let subj = env
                            .subject
                            .as_deref()
                            .map(|b| decode_rfc2047_header(&String::from_utf8_lossy(b)))
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| "(No subject)".to_string());
                        let (fnm, fem) = env
                            .from
                            .as_ref()
                            .and_then(|v| v.first())
                            .map(decode_imap_addr)
                            .unwrap_or_default();
                        let display_from = if fnm.is_empty() {
                            fem.split('@').next().unwrap_or(&fem).to_string()
                        } else {
                            fnm
                        };
                        let to = format_addr_list(env.to.as_ref());
                        let cc = format_addr_list(env.cc.as_ref());
                        let norm_subj = normalize_thread_subject(&subj);
                        let tid = if !norm_subj.is_empty() && norm_subj != "(no subject)" {
                            format!("subj:{norm_subj}")
                        } else {
                            encode_imap_remote_id(&mailbox_name, uid)
                        };
                        (subj, display_from, fem, to, cc, tid)
                    } else {
                        (
                            "(No subject)".to_string(),
                            String::new(),
                            String::new(),
                            String::new(),
                            String::new(),
                            encode_imap_remote_id(&mailbox_name, uid),
                        )
                    };

                all_results.push(RemoteMessageSummary {
                    remote_id: encode_imap_remote_id(&mailbox_name, uid),
                    remote_folder_id: mailbox_name.clone(),
                    thread_id,
                    subject,
                    from_name,
                    from_email,
                    to_addrs,
                    cc_addrs,
                    received_at,
                    unread: !seen,
                    starred,
                    has_attachments: false,
                    snippet: String::new(),
                });
            }
        }

        all_results.sort_by(|a, b| b.received_at.cmp(&a.received_at));
        all_results.truncate(max_results);
        Ok(all_results)
    }
}

fn build_imap_search_criteria(query: &str) -> String {
    let quote_imap = |s: &str| {
        let escaped = s.replace('\\', "\\\\").replace('"', "\\\"");
        format!("\"{escaped}\"")
    };
    let mut parts: Vec<String> = Vec::new();
    for token in query.split_whitespace() {
        let lower = token.to_ascii_lowercase();
        if let Some(v) = lower.strip_prefix("from:") {
            if !v.is_empty() {
                parts.push(format!("FROM {}", quote_imap(&token[5..])));
            }
        } else if let Some(v) = lower.strip_prefix("to:") {
            if !v.is_empty() {
                parts.push(format!("TO {}", quote_imap(&token[3..])));
            }
        } else if let Some(v) = lower.strip_prefix("subject:") {
            if !v.is_empty() {
                parts.push(format!("SUBJECT {}", quote_imap(&token[8..])));
            }
        } else if lower == "is:unread" {
            parts.push("UNSEEN".into());
        } else if lower == "is:read" {
            parts.push("SEEN".into());
        } else if lower == "is:starred" {
            parts.push("FLAGGED".into());
        } else if let Some(v) = lower.strip_prefix("after:") {
            if let Ok(date) = chrono::NaiveDate::parse_from_str(v, "%Y-%m-%d") {
                parts.push(format!("SINCE {}", date.format("%d-%b-%Y")));
            }
        } else if let Some(v) = lower.strip_prefix("before:") {
            if let Ok(date) = chrono::NaiveDate::parse_from_str(v, "%Y-%m-%d") {
                parts.push(format!("BEFORE {}", date.format("%d-%b-%Y")));
            }
        } else if lower.starts_with("in:")
            || lower == "has:attachment"
            || lower.starts_with("filename:")
        {
            continue;
        } else {
            parts.push(format!("TEXT {}", quote_imap(token)));
        }
    }
    parts.join(" ")
}

/// Returns `true` for virtual IMAP mailboxes that only mirror messages already
/// present in primary folders (e.g. Gmail's `[Gmail]/Starred` and `[Gmail]/Important`).
/// Courier already exposes Starred via the `\Flagged` message flag, so syncing these
/// virtual folders creates duplicate message rows per email.
fn is_virtual_duplicate_imap_folder(
    name: &str,
    attrs: &[async_imap::types::NameAttribute<'_>],
) -> bool {
    for attr in attrs {
        match attr {
            async_imap::types::NameAttribute::Flagged => return true,
            async_imap::types::NameAttribute::Extension(ext)
                if ext.eq_ignore_ascii_case("\\Important")
                    || ext.eq_ignore_ascii_case("Important") =>
            {
                return true;
            }
            _ => {}
        }
    }
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "[gmail]/important"
            | "[google mail]/important"
            | "[gmail]/starred"
            | "[google mail]/starred"
    )
}

fn is_all_mail_attr_or_name(
    name: &str,
    attrs: &[async_imap::types::NameAttribute<'_>],
) -> bool {
    if attrs
        .iter()
        .any(|a| matches!(a, async_imap::types::NameAttribute::All))
    {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "[gmail]/all mail" | "[google mail]/all mail"
    )
}

fn classify_imap_folder(name: &str, attrs: &[async_imap::types::NameAttribute<'_>]) -> (&'static str, i64) {
    for attr in attrs {
        match format!("{attr:?}").as_str() {
            s if s.contains("Sent") => return ("sent", 2),
            s if s.contains("Drafts") => return ("drafts", 3),
            s if s.contains("Archive") || s.contains("All") => return ("archive", 5),
            s if s.contains("Junk") => return ("spam", 6),
            s if s.contains("Trash") => return ("trash", 7),
            _ => {}
        }
    }
    let lower = name.to_ascii_lowercase();
    let leaf = lower.rsplit(['/', '.']).next().unwrap_or(&lower);
    if lower == "inbox" {
        ("inbox", 1)
    } else if leaf.contains("sent") {
        ("sent", 2)
    } else if leaf.contains("draft") {
        ("drafts", 3)
    } else if leaf == "outbox" {
        ("outbox", 4)
    } else if leaf.contains("archive") || leaf == "all mail" {
        ("archive", 5)
    } else if leaf.contains("spam") || leaf.contains("junk") || leaf.contains("bulk") {
        ("spam", 6)
    } else if leaf.contains("trash") || leaf.contains("deleted") || leaf == "bin" {
        ("trash", 7)
    } else {
        ("custom", 50)
    }
}

/// Unescapes IMAP `quoted` string escapes (`\"` -> `"`, `\\` -> `\`) that `imap-proto`
/// preserves in its zero-copy slice when parsing `ENVELOPE` fields.
fn unescape_imap_quoted(raw: &str) -> String {
    if !raw.contains('\\') {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            match chars.next() {
                Some('"') => out.push('"'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(ch);
        }
    }
    out
}

/// Decodes RFC 2047 encoded-words (e.g. `=?UTF-8?B?...?=`, `=?UTF-8?Q?...?=`) and
/// IMAP quoted-string escapes from raw `ENVELOPE` header values.
pub fn decode_rfc2047_header(raw: &str) -> String {
    let unescaped = unescape_imap_quoted(raw);
    let trimmed = unescaped.trim();
    if !trimmed.contains("=?") {
        return trimmed.to_string();
    }
    let mut synthetic = Vec::with_capacity(trimmed.len() + 14);
    synthetic.extend_from_slice(b"Subject: ");
    for b in trimmed.bytes() {
        if b == b'\r' || b == b'\n' {
            synthetic.push(b' ');
        } else {
            synthetic.push(b);
        }
    }
    synthetic.extend_from_slice(b"\r\n\r\n");
    if let Some(parsed) = MessageParser::default().parse(&synthetic) {
        if let Some(decoded) = parsed.subject() {
            let cleaned = decoded.trim();
            if !cleaned.is_empty() {
                return cleaned.to_string();
            }
        }
    }
    trimmed.to_string()
}

fn decode_imap_addr(
    addr: &async_imap::imap_proto::types::Address<'_>,
) -> (String, String) {
    let name = addr
        .name
        .as_deref()
        .map(|b| decode_rfc2047_header(&String::from_utf8_lossy(b)))
        .unwrap_or_default();
    let mailbox = addr
        .mailbox
        .as_deref()
        .map(|b| String::from_utf8_lossy(b).into_owned())
        .unwrap_or_default();
    let host = addr
        .host
        .as_deref()
        .map(|b| String::from_utf8_lossy(b).into_owned())
        .unwrap_or_default();
    let email = if !mailbox.is_empty() && !host.is_empty() {
        format!("{mailbox}@{host}")
    } else {
        mailbox
    };
    (name, email)
}

fn format_addr_list(
    addrs: Option<&Vec<async_imap::imap_proto::types::Address<'_>>>,
) -> String {
    let Some(list) = addrs else {
        return String::new();
    };
    list.iter()
        .filter_map(|a| {
            let (name, email) = decode_imap_addr(a);
            if email.is_empty() {
                None
            } else if name.is_empty() {
                Some(email)
            } else {
                Some(format!("{name} <{email}>"))
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

pub fn normalize_thread_subject(subject: &str) -> String {
    let mut s = subject.trim();
    loop {
        let lower = s.to_ascii_lowercase();
        if let Some(rest) = lower
            .strip_prefix("re:")
            .or_else(|| lower.strip_prefix("fwd:"))
            .or_else(|| lower.strip_prefix("fw:"))
        {
            let trim_len = s.len() - rest.len();
            s = s[trim_len..].trim();
        } else {
            break;
        }
    }
    s.to_ascii_lowercase()
}

#[async_trait]
impl MailProvider for ImapProvider {
    async fn list_folders(&self) -> Result<Vec<RemoteFolder>> {
        let (mut session, reused) = self.acquire_session().await?;
        match self.list_folders_on_session(&mut session).await {
            Ok(out) => {
                self.release_session(session).await;
                Ok(out)
            }
            Err(_) if reused => {
                let mut fresh = self.connect().await?;
                let out = self.list_folders_on_session(&mut fresh).await?;
                self.release_session(fresh).await;
                Ok(out)
            }
            Err(err) => Err(err),
        }
    }

    async fn folder_sync_token(&self, remote_folder_id: &str) -> Result<Option<String>> {
        let (mut session, reused) = self.acquire_session().await?;
        match self
            .folder_sync_token_on_session(&mut session, remote_folder_id)
            .await
        {
            Ok(token) => {
                self.release_session(session).await;
                Ok(token)
            }
            Err(_) if reused => {
                let mut fresh = self.connect().await?;
                let token = self
                    .folder_sync_token_on_session(&mut fresh, remote_folder_id)
                    .await?;
                self.release_session(fresh).await;
                Ok(token)
            }
            Err(err) => Err(err),
        }
    }

    async fn create_folder(&self, name: &str) -> Result<RemoteFolder> {
        let mut session = self.connect().await?;
        session
            .create(name)
            .await
            .with_context(|| format!("IMAP CREATE '{name}' failed"))?;
        let _ = session.logout().await;
        Ok(RemoteFolder {
            remote_id: name.to_string(),
            name: name.to_string(),
            role: "custom".to_string(),
            sort_order: 50,
        })
    }

    async fn rename_folder(
        &self,
        remote_folder_id: &str,
        new_name: &str,
    ) -> Result<Option<String>> {
        let mut session = self.connect().await?;
        session
            .rename(remote_folder_id, new_name)
            .await
            .with_context(|| format!("IMAP RENAME '{remote_folder_id}' -> '{new_name}' failed"))?;
        let _ = session.logout().await;
        Ok(Some(new_name.to_string()))
    }

    async fn delete_folder(&self, remote_folder_id: &str) -> Result<()> {
        let mut session = self.connect().await?;
        session
            .delete(remote_folder_id)
            .await
            .with_context(|| format!("IMAP DELETE '{remote_folder_id}' failed"))?;
        let _ = session.logout().await;
        Ok(())
    }

    async fn list_messages(
        &self,
        remote_folder_id: &str,
        start: usize,
        limit: usize,
    ) -> Result<Vec<RemoteMessageSummary>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let (mut session, reused) = self.acquire_session().await?;
        match self
            .list_messages_on_session(&mut session, remote_folder_id, start, limit)
            .await
        {
            Ok(out) => {
                self.release_session(session).await;
                Ok(out)
            }
            Err(_) if reused => {
                let mut fresh = self.connect().await?;
                let out = self
                    .list_messages_on_session(&mut fresh, remote_folder_id, start, limit)
                    .await?;
                self.release_session(fresh).await;
                Ok(out)
            }
            Err(err) => Err(err),
        }
    }

    async fn search_messages(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<RemoteMessageSummary>> {
        if query.trim().is_empty() || limit == 0 {
            return Ok(Vec::new());
        }
        let (mut session, reused) = self.acquire_session().await?;
        match self.search_messages_on_session(&mut session, query, limit).await {
            Ok(out) => {
                self.release_session(session).await;
                Ok(out)
            }
            Err(_) if reused => {
                let mut fresh = self.connect().await?;
                let out = self
                    .search_messages_on_session(&mut fresh, query, limit)
                    .await?;
                self.release_session(fresh).await;
                Ok(out)
            }
            Err(err) => Err(err),
        }
    }

    async fn fetch_message_body(
        &self,
        local_message_id: &str,
        remote_folder_id: &str,
        remote_message_id: &str,
    ) -> Result<RemoteMessageBody> {
        let (encoded_folder, uid) = decode_imap_remote_id(remote_message_id)?;
        let folder = if remote_folder_id.is_empty()
            || remote_folder_id == GMAIL_IMAP_SCHEDULED_FOLDER_ID
        {
            encoded_folder
        } else {
            remote_folder_id
        };

        let mut session = self.connect().await?;
        session.select(folder).await?;
        let fetches_stream = session.uid_fetch(uid.to_string(), "BODY.PEEK[]").await?;
        let fetches: Vec<_> = fetches_stream.try_collect().await?;
        let _ = session.logout().await;

        let raw = fetches
            .first()
            .and_then(|f| f.body())
            .ok_or_else(|| anyhow!("IMAP message UID {uid} body not found"))?;

        let parsed = MessageParser::default()
            .parse(raw)
            .ok_or_else(|| anyhow!("failed to parse RFC 822 MIME message"))?;

        let mut html = parsed.body_html(0).map(|s| s.into_owned());
        let mut plain = parsed.body_text(0).map(|s| s.into_owned());

        let mut cid_map: HashMap<String, String> = HashMap::new();
        let mut attachments = Vec::new();

        for (idx, part) in parsed.attachments().enumerate() {
            let filename = part
                .attachment_name()
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("attachment-{idx}"));
            let mime = part
                .content_type()
                .map(|ct| {
                    if let Some(sub) = ct.subtype() {
                        format!("{}/{sub}", ct.ctype())
                    } else {
                        ct.ctype().to_string()
                    }
                })
                .unwrap_or_else(|| guess_mime_from_filename(&filename).to_string());
            let bytes = part.contents();
            let cid = part
                .content_id()
                .map(|c| c.trim_matches(|ch| ch == '<' || ch == '>').to_string());
            let is_inline = cid.is_some()
                || part
                    .content_disposition()
                    .is_some_and(|d| d.is_inline());

            if let Some(cid_val) = cid {
                if bytes.len() <= 5 * 1024 * 1024 {
                    let data_uri = format!("data:{mime};base64,{}", STANDARD.encode(bytes));
                    cid_map.insert(cid_val, data_uri);
                }
            }

            attachments.push(AttachmentMeta {
                id: Uuid::new_v4().to_string(),
                message_id: local_message_id.to_string(),
                remote_id: idx.to_string(),
                filename,
                content_type: mime,
                size_bytes: bytes.len() as i64,
                is_inline,
            });
        }

        if let Some(ref mut h) = html {
            for (cid, uri) in &cid_map {
                *h = replace_cid_case_insensitive(h, cid, uri);
            }
        }
        if plain.is_none() {
            plain = html.as_deref().map(strip_html_tags);
        }

        Ok(RemoteMessageBody {
            body_html: html,
            body_text: plain,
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
        let (encoded_folder, uid) = decode_imap_remote_id(remote_message_id)?;
        let folder = if remote_folder_id.is_empty()
            || remote_folder_id == GMAIL_IMAP_SCHEDULED_FOLDER_ID
        {
            encoded_folder
        } else {
            remote_folder_id
        };
        let target_idx: usize = remote_attachment_id.parse().unwrap_or(0);

        let mut session = self.connect().await?;
        session.select(folder).await?;
        let fetches_stream = session.uid_fetch(uid.to_string(), "BODY.PEEK[]").await?;
        let fetches: Vec<_> = fetches_stream.try_collect().await?;
        let _ = session.logout().await;

        let raw = fetches
            .first()
            .and_then(|f| f.body())
            .ok_or_else(|| anyhow!("IMAP message UID {uid} not found"))?;
        let parsed = MessageParser::default()
            .parse(raw)
            .ok_or_else(|| anyhow!("failed to parse MIME message"))?;

        let part = parsed
            .attachments()
            .nth(target_idx)
            .ok_or_else(|| anyhow!("attachment index {target_idx} not found"))?;
        Ok(part.contents().to_vec())
    }

    async fn set_unread(&self, remote_message_id: &str, unread: bool) -> Result<()> {
        let (folder, uid) = decode_imap_remote_id(remote_message_id)?;
        let mut session = self.connect().await?;
        session.select(folder).await?;
        let query = if unread {
            "-FLAGS.SILENT (\\Seen)"
        } else {
            "+FLAGS.SILENT (\\Seen)"
        };
        let stream = session.uid_store(uid.to_string(), query).await?;
        let _: Vec<_> = stream.try_collect().await?;
        let _ = session.logout().await;
        Ok(())
    }

    async fn set_starred(&self, remote_message_id: &str, starred: bool) -> Result<()> {
        let (folder, uid) = decode_imap_remote_id(remote_message_id)?;
        let mut session = self.connect().await?;
        session.select(folder).await?;
        let query = if starred {
            "+FLAGS.SILENT (\\Flagged)"
        } else {
            "-FLAGS.SILENT (\\Flagged)"
        };
        let stream = session.uid_store(uid.to_string(), query).await?;
        let _: Vec<_> = stream.try_collect().await?;
        let _ = session.logout().await;
        Ok(())
    }

    async fn move_message(
        &self,
        remote_message_id: &str,
        dest_remote_folder_id: &str,
    ) -> Result<()> {
        let (folder, uid) = decode_imap_remote_id(remote_message_id)?;
        if folder == dest_remote_folder_id {
            return Ok(());
        }
        let mut session = self.connect().await?;
        session.select(folder).await?;
        if session
            .uid_mv(uid.to_string(), dest_remote_folder_id)
            .await
            .is_err()
        {
            session
                .uid_copy(uid.to_string(), dest_remote_folder_id)
                .await?;
            let stream = session
                .uid_store(uid.to_string(), "+FLAGS.SILENT (\\Deleted)")
                .await?;
            let _: Vec<_> = stream.try_collect().await?;
            if let Ok(expunge_stream) = session.uid_expunge(uid.to_string()).await {
                let _: Vec<_> = expunge_stream.try_collect().await?;
            } else if let Ok(expunge_stream) = session.expunge().await {
                let _: Vec<_> = expunge_stream.try_collect().await?;
            }
        }
        let _ = session.logout().await;
        Ok(())
    }

    async fn delete_message(&self, remote_folder_id: &str, remote_message_id: &str) -> Result<()> {
        let (encoded_folder, uid) = decode_imap_remote_id(remote_message_id)?;
        let folder = if remote_folder_id.is_empty()
            || remote_folder_id == GMAIL_IMAP_SCHEDULED_FOLDER_ID
        {
            encoded_folder
        } else {
            remote_folder_id
        };
        let mut session = self.connect().await?;
        session.select(folder).await?;
        let stream = session
            .uid_store(uid.to_string(), "+FLAGS.SILENT (\\Deleted)")
            .await?;
        let _: Vec<_> = stream.try_collect().await?;
        if let Ok(expunge_stream) = session.uid_expunge(uid.to_string()).await {
            let _: Vec<_> = expunge_stream.try_collect().await?;
        } else if let Ok(expunge_stream) = session.expunge().await {
            let _: Vec<_> = expunge_stream.try_collect().await?;
        }
        let _ = session.logout().await;
        Ok(())
    }

    async fn send_mail(&self, from_address: &str, req: &SendMailRequest) -> Result<()> {
        let mut builder = LettreMessage::builder()
            .from(from_address.parse().context("invalid From address")?)
            .subject(&req.subject);

        for to in req.to.split([',', ';']).map(str::trim).filter(|s| !s.is_empty()) {
            builder = builder.to(to.parse().with_context(|| format!("invalid To '{to}'"))?);
        }
        if let Some(cc_list) = &req.cc {
            for cc in cc_list.split([',', ';']).map(str::trim).filter(|s| !s.is_empty()) {
                builder = builder.cc(cc.parse().with_context(|| format!("invalid Cc '{cc}'"))?);
            }
        }
        if let Some(bcc_list) = &req.bcc {
            for bcc in bcc_list.split([',', ';']).map(str::trim).filter(|s| !s.is_empty()) {
                builder = builder.bcc(bcc.parse().with_context(|| format!("invalid Bcc '{bcc}'"))?);
            }
        }
        if let Some(reply_to) = &req.in_reply_to {
            if !reply_to.trim().is_empty() {
                builder = builder
                    .in_reply_to(reply_to.clone())
                    .references(reply_to.clone());
            }
        }

        let (body_html, inline_images) = extract_inline_data_images(&req.body_html);
        let plain_fallback = req
            .body_text
            .clone()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| strip_html_tags(&body_html));
        let html_part = SinglePart::html(body_html);
        let body_multi = MultiPart::alternative()
            .singlepart(SinglePart::plain(plain_fallback))
            .singlepart(html_part);

        let body_part = if inline_images.is_empty() {
            body_multi
        } else {
            let mut related = MultiPart::related().multipart(body_multi);
            for img in inline_images {
                let ct = ContentType::parse(&img.content_type)
                    .unwrap_or_else(|_| ContentType::parse("image/png").unwrap());
                related = related
                    .singlepart(LettreAttachment::new_inline(img.content_id).body(img.data, ct));
            }
            related
        };

        let email = if req.attachments.is_empty() {
            builder.multipart(body_part)?
        } else {
            let mut mixed = MultiPart::mixed().multipart(body_part);
            for att in &req.attachments {
                let bytes = STANDARD
                    .decode(&att.data_base64)
                    .with_context(|| format!("invalid base64 for attachment {}", att.filename))?;
                let ct = ContentType::parse(&att.content_type)
                    .unwrap_or_else(|_| ContentType::parse("application/octet-stream").unwrap());
                mixed = mixed.singlepart(LettreAttachment::new(att.filename.clone()).body(bytes, ct));
            }
            builder.multipart(mixed)?
        };

        if req.is_draft {
            // Append to Drafts folder with \Draft flag
            let raw = email.formatted();
            let mut session = self.connect().await?;
            session
                .append("Drafts", Some("(\\Draft)"), None, &raw)
                .await
                .context("failed to append draft to IMAP Drafts folder")?;
            let _ = session.logout().await;
            return Ok(());
        }

        let mut tls_builder = TlsParameters::builder(self.config.smtp_host.clone());
        if self.config.accept_invalid_certs {
            tls_builder = tls_builder
                .dangerous_accept_invalid_certs(true)
                .dangerous_accept_invalid_hostnames(true);
        }
        let tls_params = tls_builder.build_rustls()?;

        let tls = match self.config.smtp_tls.to_ascii_lowercase().as_str() {
            "implicit" | "tls" | "ssl" => Tls::Wrapper(tls_params),
            "starttls" => Tls::Required(tls_params),
            "none" | "plain" => Tls::None,
            other => {
                bail!("unsupported SMTP TLS mode '{other}' (expected implicit, starttls, or none)");
            }
        };

        let creds = Credentials::new(self.config.username.clone(), self.password.clone());
        let mailer = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&self.config.smtp_host)
            .port(self.config.smtp_port)
            .timeout(Some(std::time::Duration::from_secs(30)))
            .tls(tls)
            .credentials(creds)
            .build();

        mailer
            .send(email)
            .await
            .map_err(|e| anyhow!("SMTP send failed: {e}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_imap::types::NameAttribute;
    use std::borrow::Cow;

    #[test]
    fn skips_gmail_virtual_duplicate_folders() {
        assert!(is_virtual_duplicate_imap_folder(
            "[Gmail]/Starred",
            &[NameAttribute::Flagged]
        ));
        assert!(is_virtual_duplicate_imap_folder(
            "[Gmail]/Yıldızlı",
            &[NameAttribute::Flagged]
        ));
        assert!(is_virtual_duplicate_imap_folder(
            "[Gmail]/Important",
            &[NameAttribute::Extension(Cow::Borrowed("\\Important"))]
        ));
        assert!(is_virtual_duplicate_imap_folder(
            "[Gmail]/Önemli",
            &[NameAttribute::Extension(Cow::Borrowed("\\Important"))]
        ));
        assert!(is_virtual_duplicate_imap_folder("[Gmail]/Important", &[]));
        assert!(is_virtual_duplicate_imap_folder("[Google Mail]/Starred", &[]));

        assert!(!is_virtual_duplicate_imap_folder("INBOX", &[]));
        assert!(!is_virtual_duplicate_imap_folder(
            "[Gmail]/All Mail",
            &[NameAttribute::All]
        ));
        assert!(!is_virtual_duplicate_imap_folder(
            "[Gmail]/Sent Mail",
            &[NameAttribute::Sent]
        ));
        assert!(!is_virtual_duplicate_imap_folder("Work", &[]));
    }

    #[test]
    fn detects_all_mail_folder_by_attr_or_name() {
        assert!(is_all_mail_attr_or_name(
            "[Gmail]/Tüm Postalar",
            &[NameAttribute::All]
        ));
        assert!(is_all_mail_attr_or_name("[Gmail]/All Mail", &[]));
        assert!(is_all_mail_attr_or_name("[Google Mail]/All Mail", &[]));
        assert!(!is_all_mail_attr_or_name("Archive", &[NameAttribute::Archive]));
        assert!(!is_all_mail_attr_or_name("INBOX", &[]));
    }

    #[test]
    fn decodes_rfc2047_subjects_and_names_including_imap_escapes() {
        // Multi-word UTF-8 Base64 Arabic subject (adjacent encoded-words separated by space)
        let arabic_b64 = "=?UTF-8?B?4oCP2YfZitinINmG2KrYrdiv2ZHYqyDYudmGIA==?= =?UTF-8?B?2KPZh9iv2KfZgSDYudin2YUgMjAyN+KApuKAjw==?=";
        assert_eq!(
            decode_rfc2047_header(arabic_b64),
            "\u{200f}هيا نتحدّث عن أهداف عام 2027…\u{200f}"
        );

        // Multi-word UTF-8 Q-encoded Arabic subject
        let arabic_q = "=?UTF-8?Q?=D8=AA=D9=86=D8=A8=D9=8A=D9=87_=D8=A8=D8=B4=D8=A3=D9=86?= =?UTF-8?Q?_=D8=A3=D9=85=D8=A7=D9=86_=D8=AD=D8=B3=D8=A7=D8=A8_?= =?UTF-8?Q?tooot.tooota@gmail.com?=";
        assert_eq!(
            decode_rfc2047_header(arabic_q),
            "تنبيه بشأن أمان حساب tooot.tooota@gmail.com"
        );

        // UTF-8 Q-encoded emoji + ASCII
        assert_eq!(
            decode_rfc2047_header("=?UTF-8?Q?=E2=9C=85_Amn,_finish_setting_up_your_Linux_with_Google?="),
            "✅ Amn, finish setting up your Linux with Google"
        );

        // UTF-8 Q-encoded Turkish sender name
        assert_eq!(
            decode_rfc2047_header("=?UTF-8?Q?TurkNet_M=C3=BC=C5=9Fteri_Hizmetleri?="),
            "TurkNet Müşteri Hizmetleri"
        );

        // UTF-8 Q-encoded Turkish subject with IMAP quoted-string escaped quotes (`\"`)
        assert_eq!(
            decode_rfc2047_header(r#"=?UTF-8?Q?Kargoya_verildi:_\"Sinbo_SHD-1726_BLDC_Sa=C3=A7...\"?="#),
            r#"Kargoya verildi: "Sinbo SHD-1726 BLDC Saç...""#
        );

        // Plain ASCII with IMAP escaped quotes
        assert_eq!(
            decode_rfc2047_header(r#"Re: \"Hello\" \\ world"#),
            r#"Re: "Hello" \ world"#
        );
    }

    #[test]
    fn gmail_imap_archive_excludes_scheduled_and_scheduled_queries_in_scheduled() {
        assert!(GMAIL_IMAP_ARCHIVE_SEARCH.contains("-in:scheduled"));
        assert!(GMAIL_IMAP_ARCHIVE_SEARCH.contains("-in:inbox"));
        assert!(GMAIL_IMAP_ARCHIVE_SEARCH.contains("-in:sent"));
        assert!(GMAIL_IMAP_ARCHIVE_SEARCH.contains("-in:draft"));
        assert_eq!(GMAIL_IMAP_SCHEDULED_SEARCH, r#"X-GM-RAW "in:scheduled""#);
    }
}
