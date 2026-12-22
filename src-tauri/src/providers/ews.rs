use anyhow::{Context, Result, anyhow, bail};
use async_trait::async_trait;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chrono::DateTime;
use quick_xml::Reader;
use quick_xml::events::Event;
use reqwest::Client;
use uuid::Uuid;

use crate::models::{AttachmentMeta, ContactInput, EwsProviderConfig, SendMailRequest};
use crate::providers::zoho::guess_mime_from_filename;
use crate::providers::{
    MailProvider, RemoteContact, RemoteFolder, RemoteMessageBody, RemoteMessageSummary,
    build_http_client, extract_inline_data_images,
};

#[derive(Debug, Clone)]
pub struct EwsProvider {
    http: Client,
    config: EwsProviderConfig,
    password: String,
}

impl EwsProvider {
    pub fn new(config: EwsProviderConfig, password: String) -> Result<Self> {
        let http = build_http_client(config.accept_invalid_certs)
            .context("failed to build EWS HTTP client")?;
        Ok(Self {
            http,
            config,
            password,
        })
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

        let resp = self
            .http
            .post(&self.config.endpoint_url)
            .basic_auth(&self.config.username, Some(&self.password))
            .header("Content-Type", "text/xml; charset=utf-8")
            .body(envelope)
            .send()
            .await
            .context("failed to reach Exchange EWS endpoint")?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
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
        "archive" | "archived" => ("archive", 4),
        "junk email" | "spam" | "junk" => ("spam", 5),
        "deleted items" | "trash" => ("trash", 6),
        _ => ("custom", 50),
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
      <t:FieldURI FieldURI="message:IsRead" />
      <t:FieldURI FieldURI="message:From" />
      <t:FieldURI FieldURI="item:Flag" />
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
        let mut cur_tag = String::new();
        let mut id = String::new();
        let mut conv_id = String::new();
        let mut subject = String::new();
        let mut from_name = String::new();
        let mut from_email = String::new();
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
                        id.clear();
                        conv_id.clear();
                        subject.clear();
                        from_name.clear();
                        from_email.clear();
                        received.clear();
                        is_read = false;
                        has_attachments = false;
                        flagged = false;
                    } else if in_msg {
                        if tag == "From" {
                            in_from = true;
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
                    if tag == "ItemId" {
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
                        "DateTimeReceived" => received.push_str(&txt),
                        "IsRead" => is_read = txt.eq_ignore_ascii_case("true"),
                        "HasAttachments" => has_attachments = txt.eq_ignore_ascii_case("true"),
                        "FlagStatus" => flagged = txt.eq_ignore_ascii_case("flagged"),
                        "Name" if in_from => from_name.push_str(&txt),
                        "EmailAddress" if in_from => from_email.push_str(&txt),
                        _ => {}
                    }
                }
                Ok(Event::End(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "From" {
                        in_from = false;
                    } else if tag == "Message" && in_msg {
                        in_msg = false;
                        if !id.is_empty() {
                            let tid = if conv_id.is_empty() {
                                id.clone()
                            } else {
                                conv_id.clone()
                            };
                            let display_from = if from_name.is_empty() {
                                from_email
                                    .split('@')
                                    .next()
                                    .unwrap_or(&from_email)
                                    .to_string()
                            } else {
                                from_name.clone()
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
                                from_email: from_email.trim().to_string(),
                                to_addrs: String::new(),
                                cc_addrs: String::new(),
                                received_at: parse_iso_timestamp(&received),
                                unread: !is_read,
                                starred: flagged,
                                has_attachments,
                                snippet: String::new(),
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
        let mut in_att = false;
        let mut att_id = String::new();
        let mut att_name = String::new();
        let mut att_ct = String::new();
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
                        att_size = 0;
                        att_inline = false;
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
                            "Size" => att_size = txt.trim().parse().unwrap_or(0),
                            "IsInline" => att_inline = txt.eq_ignore_ascii_case("true"),
                            _ => {}
                        }
                    } else if cur_tag == "Body" {
                        body_html.push_str(&txt);
                    }
                }
                Ok(Event::End(e)) => {
                    let tag = local_name(e.name().as_ref());
                    if tag == "FileAttachment" && in_att {
                        in_att = false;
                        if !att_id.is_empty() {
                            let ct = if att_ct.is_empty() {
                                guess_mime_from_filename(&att_name).to_string()
                            } else {
                                att_ct.clone()
                            };
                            attachments.push(AttachmentMeta {
                                id: Uuid::new_v4().to_string(),
                                message_id: local_message_id.to_string(),
                                remote_id: att_id.clone(),
                                filename: att_name.clone(),
                                content_type: ct,
                                size_bytes: att_size,
                                is_inline: att_inline,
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

        Ok(RemoteMessageBody {
            body_html: Some(body_html),
            body_text: None,
            attachments,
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
