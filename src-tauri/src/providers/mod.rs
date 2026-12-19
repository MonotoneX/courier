pub mod ews;
pub mod google;
pub mod imap;
pub mod microsoft;
pub mod zoho;

use anyhow::Result;
use async_trait::async_trait;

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
}
