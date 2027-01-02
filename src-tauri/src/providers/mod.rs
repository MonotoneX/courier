pub mod ews;
pub mod google;
pub mod imap;
pub mod microsoft;
pub(crate) mod ntlm;
pub mod zoho;

use anyhow::Result;
use async_trait::async_trait;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use std::time::Duration;

pub(crate) fn build_http_client(accept_invalid_certs: bool) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(45));
    if accept_invalid_certs {
        builder = builder.danger_accept_invalid_certs(true);
    }
    Ok(builder.build()?)
}

pub(crate) fn replace_cid_case_insensitive(html: &str, cid: &str, replacement: &str) -> String {
    let needle = format!("cid:{}", cid.to_ascii_lowercase());
    let lower = html.to_ascii_lowercase();
    let mut out = String::with_capacity(html.len());
    let mut last = 0;
    let mut search_from = 0;
    while let Some(rel) = lower[search_from..].find(&needle) {
        let start = search_from + rel;
        let end = start + needle.len();
        out.push_str(&html[last..start]);
        out.push_str(replacement);
        last = end;
        search_from = end;
    }
    out.push_str(&html[last..]);
    out
}

use crate::models::{AttachmentMeta, ContactInput, SendMailRequest};

#[derive(Debug, Clone)]
pub struct RemoteFolder {
    pub remote_id: String,
    pub name: String,
    pub role: String,
    pub sort_order: i64,
}

#[derive(Debug, Clone)]
pub struct RemoteMessageSummary {
    pub remote_id: String,
    pub remote_folder_id: String,
    pub thread_id: String,
    pub subject: String,
    pub from_name: String,
    pub from_email: String,
    pub to_addrs: String,
    pub cc_addrs: String,
    pub received_at: i64,
    pub unread: bool,
    pub starred: bool,
    pub has_attachments: bool,
    pub snippet: String,
}

#[derive(Debug, Clone)]
pub struct RemoteMessageBody {
    pub body_html: Option<String>,
    pub body_text: Option<String>,
    pub attachments: Vec<AttachmentMeta>,
    pub to_addrs: Option<String>,
    pub cc_addrs: Option<String>,
    pub bcc_addrs: Option<String>,
}

#[derive(Debug, Clone)]
pub struct RemoteContact {
    pub remote_id: String,
    pub input: ContactInput,
}

#[async_trait]
pub trait MailProvider: Send + Sync {
    async fn list_folders(&self) -> Result<Vec<RemoteFolder>>;

    async fn list_messages(
        &self,
        remote_folder_id: &str,
        start: usize,
        limit: usize,
    ) -> Result<Vec<RemoteMessageSummary>>;

    /// Optional server-side search across the account's full mailbox history
    /// (beyond the local `sync_window_days`).
    async fn search_messages(
        &self,
        _query: &str,
        _limit: usize,
    ) -> Result<Vec<RemoteMessageSummary>> {
        Ok(Vec::new())
    }

    /// Optional lightweight folder fingerprint (e.g. IMAP `UIDVALIDITY`/`UIDNEXT`/`EXISTS`/`HIGHESTMODSEQ`).
    /// When `Ok(Some(token))` matches the persisted token for a folder, sync can skip `list_messages`.
    async fn folder_sync_token(&self, _remote_folder_id: &str) -> Result<Option<String>> {
        Ok(None)
    }

    async fn fetch_message_body(
        &self,
        local_message_id: &str,
        remote_folder_id: &str,
        remote_message_id: &str,
    ) -> Result<RemoteMessageBody>;

    async fn download_attachment(
        &self,
        remote_folder_id: &str,
        remote_message_id: &str,
        remote_attachment_id: &str,
    ) -> Result<Vec<u8>>;

    async fn set_unread(&self, remote_message_id: &str, unread: bool) -> Result<()>;

    async fn set_starred(&self, remote_message_id: &str, starred: bool) -> Result<()>;

    async fn move_message(&self, remote_message_id: &str, dest_remote_folder_id: &str) -> Result<()>;

    async fn delete_message(&self, remote_folder_id: &str, remote_message_id: &str) -> Result<()>;

    async fn send_mail(&self, from_address: &str, req: &SendMailRequest) -> Result<()>;

    async fn list_contacts(&self) -> Result<Vec<RemoteContact>> {
        Ok(Vec::new())
    }

    /// Optional two-way contact push to remote provider; returns remote contact ID if created.
    async fn create_remote_contact(&self, _input: &ContactInput) -> Result<Option<String>> {
        Ok(None)
    }

    async fn create_folder(&self, _name: &str) -> Result<RemoteFolder> {
        anyhow::bail!("Creating folders is not supported for this provider")
    }

    /// Renames a custom folder on the remote server.
    /// Returns `Ok(Some(new_remote_id))` if the provider changed the folder's remote ID (e.g. IMAP).
    async fn rename_folder(
        &self,
        _remote_folder_id: &str,
        _new_name: &str,
    ) -> Result<Option<String>> {
        anyhow::bail!("Renaming folders is not supported for this provider")
    }

    async fn delete_folder(&self, _remote_folder_id: &str) -> Result<()> {
        anyhow::bail!("Deleting folders is not supported for this provider")
    }
}

/// Strips HTML tags, `<style>`, `<script>`, and comments into normalized plain text
/// using `html2text` (backed by `html5ever`).
pub(crate) fn strip_html_tags(html: &str) -> String {
    let text = html2text::config::plain_no_decorate()
        .no_table_borders()
        .no_link_wrapping()
        .string_from_read(html.as_bytes(), 10_000)
        .unwrap_or_default();
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[derive(Debug, Clone)]
pub(crate) struct ExtractedInlineImage {
    pub content_id: String,
    pub filename: String,
    pub content_type: String,
    pub data: Vec<u8>,
}

fn extension_for_image_mime(mime: &str) -> &'static str {
    match mime.to_ascii_lowercase().as_str() {
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/svg+xml" => "svg",
        "image/bmp" => "bmp",
        _ => "png",
    }
}

/// Extracts `src="data:image/...;base64,..."` embedded images from outbound HTML,
/// replacing each `data:` URI with `cid:<content_id>` and returning the decoded
/// inline image parts so recipients (Gmail, Outlook, Apple Mail, Zoho, etc.) render them.
pub(crate) fn extract_inline_data_images(html: &str) -> (String, Vec<ExtractedInlineImage>) {
    let mut out = String::with_capacity(html.len());
    let mut images: Vec<ExtractedInlineImage> = Vec::new();
    let mut rest = html;
    let mut counter: usize = 0;

    while let Some(pos) = rest.to_ascii_lowercase().find("data:image/") {
        // Ensure we are inside a quoted attribute (e.g. src="data:image/..." or src='data:image/...')
        let before = &rest[..pos];
        let quote_char = before.chars().last().filter(|&c| c == '"' || c == '\'');
        let Some(quote) = quote_char else {
            out.push_str(&rest[..pos + "data:image/".len()]);
            rest = &rest[pos + "data:image/".len()..];
            continue;
        };

        let after_start = &rest[pos..];
        let Some(end_rel) = after_start.find(quote) else {
            out.push_str(rest);
            rest = "";
            break;
        };

        let data_uri = &after_start[..end_rel];
        let parsed = data_uri
            .strip_prefix("data:")
            .and_then(|s| s.split_once(";base64,"))
            .and_then(|(mime, b64)| {
                let clean_b64: String = b64.chars().filter(|c| !c.is_whitespace()).collect();
                let bytes = STANDARD.decode(&clean_b64).ok()?;
                Some((mime.trim().to_string(), bytes))
            });

        if let Some((content_type, data)) = parsed {
            counter += 1;
            let ext = extension_for_image_mime(&content_type);
            let filename = format!("inline-image-{counter}.{ext}");
            let content_id = filename.clone();
            out.push_str(before);
            out.push_str("cid:");
            out.push_str(&content_id);
            images.push(ExtractedInlineImage {
                content_id,
                filename,
                content_type,
                data,
            });
            rest = &after_start[end_rel..];
        } else {
            out.push_str(&rest[..pos + end_rel]);
            rest = &after_start[end_rel..];
        }
    }

    out.push_str(rest);
    (out, images)
}

#[cfg(test)]
mod tests {
    use super::{extract_inline_data_images, strip_html_tags};

    #[test]
    fn strip_html_tags_handles_unicode_entities_and_style_blocks() {
        let html = "<html><STYLE>/* İstanbul 🎨 */ body { color: red; }</STYLE><!-- hidden --><p>İstanbul &amp; Ankara</p><SCRIPT>const s = '🔥';</SCRIPT><div>Merhaba</div></html>";
        assert_eq!(strip_html_tags(html), "İstanbul & Ankara Merhaba");
    }

    #[test]
    fn extract_inline_data_images_rewrites_to_cid_and_decodes_bytes() {
        let html = r#"<p>Sig</p><img alt="logo" src="data:image/png;base64,iVBORw0KGgo=" width="200">"#;
        let (rewritten, images) = extract_inline_data_images(html);
        assert_eq!(images.len(), 1);
        assert_eq!(images[0].content_id, "inline-image-1.png");
        assert_eq!(images[0].content_type, "image/png");
        assert!(!images[0].data.is_empty());
        assert!(rewritten.contains(r#"src="cid:inline-image-1.png""#));
        assert!(!rewritten.contains("data:image/png"));
    }
}
