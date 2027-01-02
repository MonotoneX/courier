use std::collections::HashSet;
use std::path::Path;
use std::sync::Mutex;

use anyhow::{Context, Result};
use chrono::{NaiveDate, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use strsim::levenshtein;
use uuid::Uuid;

use crate::models::{
    Account, AccountUpdateRequest, AttachmentMeta, Contact, ContactInput, Folder,
    LocalAttachmentFile, LocalDraftInput, LocalDraftRecord, MessageDetail, ProviderKind,
    SearchQuery, ThreadSummary,
};

pub struct Database {
    conn: Mutex<Connection>,
}

#[derive(Debug, Clone)]
pub struct UpsertFolder {
    pub account_id: String,
    pub remote_id: String,
    pub name: String,
    pub role: String,
    pub sort_order: i64,
}

#[derive(Debug, Clone)]
pub struct UpsertMessage {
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
    pub received_at: i64,
    pub unread: bool,
    pub starred: bool,
    pub has_attachments: bool,
    pub snippet: String,
    pub body_html: Option<String>,
    pub body_text: Option<String>,
}

#[derive(Debug, Clone)]
pub struct UpsertMessageOutcome {
    pub id: String,
    pub is_new: bool,
    pub changed: bool,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self> {
        let conn = Connection::open(path)
            .with_context(|| format!("failed to open SQLite database at {}", path.display()))?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;
            PRAGMA synchronous = NORMAL;

            CREATE TABLE IF NOT EXISTS accounts (
                id TEXT PRIMARY KEY,
                provider TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                display_name TEXT NOT NULL,
                color TEXT NOT NULL,
                remote_account_id TEXT NOT NULL,
                dc TEXT,
                provider_config TEXT,
                sync_window_days INTEGER NOT NULL DEFAULT 90,
                notifications_enabled INTEGER NOT NULL DEFAULT 1,
                signature TEXT NOT NULL DEFAULT '',
                group_name TEXT NOT NULL DEFAULT '',
                sort_order INTEGER NOT NULL DEFAULT 0,
                last_synced_at INTEGER,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS folders (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                remote_id TEXT NOT NULL,
                name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'custom',
                sort_order INTEGER NOT NULL DEFAULT 100,
                UNIQUE(account_id, remote_id)
            );

            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
                remote_id TEXT NOT NULL,
                remote_folder_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                subject TEXT NOT NULL DEFAULT '',
                from_name TEXT NOT NULL DEFAULT '',
                from_email TEXT NOT NULL DEFAULT '',
                to_addrs TEXT NOT NULL DEFAULT '',
                cc_addrs TEXT NOT NULL DEFAULT '',
                bcc_addrs TEXT NOT NULL DEFAULT '',
                received_at INTEGER NOT NULL,
                unread INTEGER NOT NULL DEFAULT 0,
                starred INTEGER NOT NULL DEFAULT 0,
                has_attachments INTEGER NOT NULL DEFAULT 0,
                snippet TEXT NOT NULL DEFAULT '',
                body_html TEXT,
                body_text TEXT,
                notified INTEGER NOT NULL DEFAULT 0,
                UNIQUE(account_id, remote_id)
            );

            CREATE INDEX IF NOT EXISTS idx_messages_account_folder_time
                ON messages(account_id, folder_id, received_at DESC);
            CREATE INDEX IF NOT EXISTS idx_messages_thread
                ON messages(account_id, thread_id, received_at ASC);
            CREATE INDEX IF NOT EXISTS idx_messages_unread
                ON messages(unread, received_at DESC);

            CREATE TABLE IF NOT EXISTS attachments (
                id TEXT PRIMARY KEY,
                message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
                remote_id TEXT NOT NULL,
                filename TEXT NOT NULL,
                content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
                size_bytes INTEGER NOT NULL DEFAULT 0,
                is_inline INTEGER NOT NULL DEFAULT 0,
                UNIQUE(message_id, remote_id)
            );

            CREATE TABLE IF NOT EXISTS contacts (
                id TEXT PRIMARY KEY,
                account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
                remote_id TEXT,
                name TEXT NOT NULL DEFAULT '',
                email TEXT NOT NULL,
                phone TEXT NOT NULL DEFAULT '',
                company TEXT NOT NULL DEFAULT '',
                notes TEXT NOT NULL DEFAULT '',
                source TEXT NOT NULL DEFAULT 'local',
                updated_at INTEGER NOT NULL,
                UNIQUE(email, source)
            );

            CREATE INDEX IF NOT EXISTS idx_contacts_email ON contacts(email);
            CREATE INDEX IF NOT EXISTS idx_contacts_name ON contacts(name);

            CREATE TABLE IF NOT EXISTS trusted_senders (
                email TEXT PRIMARY KEY,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS local_drafts (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                bcc_addrs TEXT NOT NULL DEFAULT '',
                in_reply_to TEXT,
                attachments_json TEXT NOT NULL DEFAULT '[]',
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS outbox_queue (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                request_json TEXT NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS pending_remote_ops (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                op_kind TEXT NOT NULL,
                remote_message_id TEXT NOT NULL,
                remote_folder_id TEXT NOT NULL DEFAULT '',
                bool_arg INTEGER NOT NULL DEFAULT 0,
                attempts INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS folder_sync_state (
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                remote_folder_id TEXT NOT NULL,
                sync_token TEXT NOT NULL DEFAULT '',
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (account_id, remote_folder_id)
            );

            CREATE TABLE IF NOT EXISTS snoozed_threads (
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                thread_id TEXT NOT NULL,
                original_folder_id TEXT NOT NULL DEFAULT '',
                snooze_until INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                PRIMARY KEY (account_id, thread_id)
            );

            CREATE TABLE IF NOT EXISTS scheduled_sends (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                request_json TEXT NOT NULL,
                send_at INTEGER NOT NULL,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS mail_rules (
                id TEXT PRIMARY KEY,
                account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                match_from TEXT NOT NULL DEFAULT '',
                match_to TEXT NOT NULL DEFAULT '',
                match_subject TEXT NOT NULL DEFAULT '',
                action_archive INTEGER NOT NULL DEFAULT 0,
                action_trash INTEGER NOT NULL DEFAULT 0,
                action_mark_read INTEGER NOT NULL DEFAULT 0,
                action_star INTEGER NOT NULL DEFAULT 0,
                action_move_folder_id TEXT,
                created_at INTEGER NOT NULL
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
                subject,
                from_name,
                from_email,
                to_addrs,
                body_plain,
                tokenize='unicode61 remove_diacritics 2'
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts_vocab
                USING fts5vocab(messages_fts, row);

            CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
                INSERT INTO messages_fts(rowid, subject, from_name, from_email, to_addrs, body_plain)
                VALUES (
                    new.rowid,
                    new.subject,
                    new.from_name,
                    new.from_email,
                    new.to_addrs,
                    COALESCE(new.body_text, new.snippet, '')
                );
            END;

            CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
                DELETE FROM messages_fts WHERE rowid = old.rowid;
            END;

            CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE OF subject, from_name, from_email, to_addrs, body_text, snippet ON messages BEGIN
                DELETE FROM messages_fts WHERE rowid = old.rowid;
                INSERT INTO messages_fts(rowid, subject, from_name, from_email, to_addrs, body_plain)
                VALUES (
                    new.rowid,
                    new.subject,
                    new.from_name,
                    new.from_email,
                    new.to_addrs,
                    COALESCE(new.body_text, new.snippet, '')
                );
            END;
            "#,
        )?;
        // Safe migrations for existing databases
        let _ = conn.execute("ALTER TABLE accounts ADD COLUMN provider_config TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE accounts ADD COLUMN group_name TEXT NOT NULL DEFAULT ''",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE accounts ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE messages ADD COLUMN bcc_addrs TEXT NOT NULL DEFAULT ''",
            [],
        );
        Self::repair_encoded_headers(&conn)?;
        Ok(())
    }

    /// Decodes any previously cached RFC 2047 encoded-words (`=?...?=`) in `messages` and
    /// `contacts` (e.g. from earlier IMAP syncs before ENVELOPE decoding was added).
    /// No-ops immediately when no encoded rows exist.
    fn repair_encoded_headers(conn: &Connection) -> Result<()> {
        use crate::providers::imap::{decode_rfc2047_header, normalize_thread_subject};

        let mut stmt = conn.prepare(
            r#"
            SELECT id, subject, from_name, to_addrs, cc_addrs, thread_id
            FROM messages
            WHERE subject LIKE '%=?%?=%'
               OR from_name LIKE '%=?%?=%'
               OR to_addrs LIKE '%=?%?=%'
               OR cc_addrs LIKE '%=?%?=%'
            "#,
        )?;
        let rows: Vec<(String, String, String, String, String, String)> = stmt
            .query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            })?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        for (id, subject, from_name, to_addrs, cc_addrs, thread_id) in rows {
            let new_subject = if subject.contains("=?") {
                let d = decode_rfc2047_header(&subject);
                if d.is_empty() { subject.clone() } else { d }
            } else {
                subject.clone()
            };
            let new_from_name = if from_name.contains("=?") {
                decode_rfc2047_header(&from_name)
            } else {
                from_name.clone()
            };
            let new_to_addrs = if to_addrs.contains("=?") {
                decode_rfc2047_header(&to_addrs)
            } else {
                to_addrs.clone()
            };
            let new_cc_addrs = if cc_addrs.contains("=?") {
                decode_rfc2047_header(&cc_addrs)
            } else {
                cc_addrs.clone()
            };
            let new_thread_id = if thread_id.starts_with("subj:") && new_subject != subject {
                let norm = normalize_thread_subject(&new_subject);
                if !norm.is_empty() && norm != "(no subject)" {
                    format!("subj:{norm}")
                } else {
                    thread_id.clone()
                }
            } else {
                thread_id.clone()
            };

            if new_subject != subject
                || new_from_name != from_name
                || new_to_addrs != to_addrs
                || new_cc_addrs != cc_addrs
                || new_thread_id != thread_id
            {
                let _ = conn.execute(
                    r#"
                    UPDATE messages
                    SET subject = ?2,
                        from_name = ?3,
                        to_addrs = ?4,
                        cc_addrs = ?5,
                        thread_id = ?6
                    WHERE id = ?1
                    "#,
                    params![
                        id,
                        new_subject,
                        new_from_name,
                        new_to_addrs,
                        new_cc_addrs,
                        new_thread_id
                    ],
                );
            }
        }

        let mut cstmt = conn.prepare(
            "SELECT id, name FROM contacts WHERE name LIKE '%=?%?=%'",
        )?;
        let contacts: Vec<(String, String)> = cstmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|r| r.ok())
            .collect();
        drop(cstmt);

        for (id, name) in contacts {
            let decoded = decode_rfc2047_header(&name);
            if decoded != name {
                let _ = conn.execute(
                    "UPDATE contacts SET name = ?2 WHERE id = ?1",
                    params![id, decoded],
                );
            }
        }

        Ok(())
    }

    // ---------- Accounts ----------

    pub fn upsert_account(&self, account: &Account) -> Result<Account> {
        let conn = self.conn.lock().unwrap();
        let existing_id: Option<String> = conn
            .query_row(
                "SELECT id FROM accounts WHERE email = ?1",
                params![account.email],
                |r| r.get(0),
            )
            .optional()?;

        if let Some(id) = existing_id {
            conn.execute(
                r#"
                UPDATE accounts
                SET provider = ?2, display_name = ?3, color = ?4, remote_account_id = ?5, dc = ?6, provider_config = ?7
                WHERE id = ?1
                "#,
                params![
                    id,
                    account.provider.as_str(),
                    account.display_name,
                    account.color,
                    account.remote_account_id,
                    account.dc,
                    account.provider_config,
                ],
            )?;
            drop(conn);
            return self
                .get_account(&id)?
                .context("updated account missing");
        }

        let next_order: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM accounts",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let effective_order = if account.sort_order > 0 {
            account.sort_order
        } else {
            next_order
        };

        conn.execute(
            r#"
            INSERT INTO accounts (
                id, provider, email, display_name, color, remote_account_id, dc, provider_config,
                sync_window_days, notifications_enabled, signature, group_name, sort_order,
                last_synced_at, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
            "#,
            params![
                account.id,
                account.provider.as_str(),
                account.email,
                account.display_name,
                account.color,
                account.remote_account_id,
                account.dc,
                account.provider_config,
                account.sync_window_days,
                account.notifications_enabled as i64,
                account.signature,
                account.group_name,
                effective_order,
                account.last_synced_at,
                account.created_at,
            ],
        )?;
        let mut inserted = account.clone();
        inserted.sort_order = effective_order;
        Ok(inserted)
    }

    pub fn list_accounts(&self) -> Result<Vec<Account>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            r#"
            SELECT id, provider, email, display_name, color, remote_account_id, dc, provider_config,
                   sync_window_days, notifications_enabled, signature, group_name, sort_order,
                   last_synced_at, created_at
            FROM accounts
            ORDER BY sort_order ASC, created_at ASC
            "#,
        )?;
        let rows = stmt.query_map([], map_account)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_account(&self, account_id: &str) -> Result<Option<Account>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            r#"
            SELECT id, provider, email, display_name, color, remote_account_id, dc, provider_config,
                   sync_window_days, notifications_enabled, signature, group_name, sort_order,
                   last_synced_at, created_at
            FROM accounts WHERE id = ?1
            "#,
            params![account_id],
            map_account,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn update_account(&self, req: &AccountUpdateRequest) -> Result<Account> {
        let conn = self.conn.lock().unwrap();
        if let Some(v) = &req.display_name {
            conn.execute(
                "UPDATE accounts SET display_name = ?2 WHERE id = ?1",
                params![req.account_id, v],
            )?;
        }
        if let Some(v) = &req.color {
            conn.execute(
                "UPDATE accounts SET color = ?2 WHERE id = ?1",
                params![req.account_id, v],
            )?;
        }
        if let Some(v) = req.sync_window_days {
            conn.execute(
                "UPDATE accounts SET sync_window_days = ?2 WHERE id = ?1",
                params![req.account_id, v],
            )?;
        }
        if let Some(v) = req.notifications_enabled {
            conn.execute(
                "UPDATE accounts SET notifications_enabled = ?2 WHERE id = ?1",
                params![req.account_id, v as i64],
            )?;
        }
        if let Some(v) = &req.signature {
            conn.execute(
                "UPDATE accounts SET signature = ?2 WHERE id = ?1",
                params![req.account_id, v],
            )?;
        }
        if let Some(v) = &req.group_name {
            conn.execute(
                "UPDATE accounts SET group_name = ?2 WHERE id = ?1",
                params![req.account_id, v.trim()],
            )?;
        }
        if let Some(v) = req.sort_order {
            conn.execute(
                "UPDATE accounts SET sort_order = ?2 WHERE id = ?1",
                params![req.account_id, v],
            )?;
        }
        drop(conn);
        self.get_account(&req.account_id)?
            .context("account not found")
    }

    pub fn reorder_accounts(&self, account_ids: &[String]) -> Result<Vec<Account>> {
        {
            let mut conn = self.conn.lock().unwrap();
            let tx = conn.transaction()?;
            for (idx, id) in account_ids.iter().enumerate() {
                tx.execute(
                    "UPDATE accounts SET sort_order = ?2 WHERE id = ?1",
                    params![id, idx as i64],
                )?;
            }
            tx.commit()?;
        }
        self.list_accounts()
    }

    pub fn set_account_last_synced(&self, account_id: &str, ts: i64) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE accounts SET last_synced_at = ?2 WHERE id = ?1",
            params![account_id, ts],
        )?;
        Ok(())
    }

    pub fn delete_account(&self, account_id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM accounts WHERE id = ?1", params![account_id])?;
        Ok(())
    }

    // ---------- Folders ----------

    pub fn upsert_folder(&self, f: &UpsertFolder) -> Result<String> {
        let conn = self.conn.lock().unwrap();
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM folders WHERE account_id = ?1 AND remote_id = ?2",
                params![f.account_id, f.remote_id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = existing {
            conn.execute(
                "UPDATE folders SET name = ?2, role = ?3, sort_order = ?4 WHERE id = ?1",
                params![id, f.name, f.role, f.sort_order],
            )?;
            return Ok(id);
        }
        let id = Uuid::new_v4().to_string();
        conn.execute(
            r#"
            INSERT INTO folders (id, account_id, remote_id, name, role, sort_order)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6)
            "#,
            params![id, f.account_id, f.remote_id, f.name, f.role, f.sort_order],
        )?;
        Ok(id)
    }

    pub fn list_folders(&self, account_id: Option<&str>) -> Result<Vec<Folder>> {
        let conn = self.conn.lock().unwrap();
        let sql = r#"
            SELECT
                f.id, f.account_id, f.remote_id, f.name, f.role, f.sort_order,
                COALESCE(SUM(CASE WHEN m.unread = 1 THEN 1 ELSE 0 END), 0) AS unread_count,
                COUNT(m.id) AS total_count
            FROM folders f
            LEFT JOIN messages m ON m.folder_id = f.id
            WHERE (?1 IS NULL OR f.account_id = ?1)
            GROUP BY f.id
            ORDER BY f.account_id ASC, f.sort_order ASC, f.name ASC
        "#;
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params![account_id], |r| {
            Ok(Folder {
                id: r.get(0)?,
                account_id: r.get(1)?,
                remote_id: r.get(2)?,
                name: r.get(3)?,
                role: r.get(4)?,
                sort_order: r.get(5)?,
                unread_count: r.get(6)?,
                total_count: r.get(7)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn find_folder_by_role(&self, account_id: &str, role: &str) -> Result<Option<Folder>> {
        let folders = self.list_folders(Some(account_id))?;
        Ok(folders.into_iter().find(|f| f.role == role))
    }

    pub fn get_folder(&self, folder_id: &str) -> Result<Option<Folder>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            r#"
            SELECT
                f.id, f.account_id, f.remote_id, f.name, f.role, f.sort_order,
                COALESCE(SUM(CASE WHEN m.unread = 1 THEN 1 ELSE 0 END), 0) AS unread_count,
                COUNT(m.id) AS total_count
            FROM folders f
            LEFT JOIN messages m ON m.folder_id = f.id
            WHERE f.id = ?1
            GROUP BY f.id
            "#,
            params![folder_id],
            |r| {
                Ok(Folder {
                    id: r.get(0)?,
                    account_id: r.get(1)?,
                    remote_id: r.get(2)?,
                    name: r.get(3)?,
                    role: r.get(4)?,
                    sort_order: r.get(5)?,
                    unread_count: r.get(6)?,
                    total_count: r.get(7)?,
                })
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn rename_folder(
        &self,
        folder_id: &str,
        new_name: &str,
        new_remote_id: Option<&str>,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        if let Some(remote_id) = new_remote_id {
            conn.execute(
                "UPDATE folders SET name = ?2, remote_id = ?3 WHERE id = ?1",
                params![folder_id, new_name, remote_id],
            )?;
            conn.execute(
                "UPDATE messages SET remote_folder_id = ?2 WHERE folder_id = ?1",
                params![folder_id, remote_id],
            )?;
        } else {
            conn.execute(
                "UPDATE folders SET name = ?2 WHERE id = ?1",
                params![folder_id, new_name],
            )?;
        }
        Ok(())
    }

    pub fn delete_folder(&self, folder_id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM folders WHERE id = ?1", params![folder_id])?;
        Ok(())
    }

    /// Removes cached folders for `account_id` that no longer exist on the remote server.
    /// Preserves the local fallback `"local-drafts"` folder if present.
    pub fn prune_missing_folders(
        &self,
        account_id: &str,
        valid_remote_ids: &HashSet<String>,
    ) -> Result<usize> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, remote_id FROM folders WHERE account_id = ?1 AND remote_id != 'local-drafts'",
        )?;
        let rows: Vec<(String, String)> = stmt
            .query_map(params![account_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        let mut deleted = 0usize;
        for (id, remote_id) in rows {
            if !valid_remote_ids.contains(&remote_id) {
                deleted += conn.execute("DELETE FROM folders WHERE id = ?1", params![id])?;
            }
        }
        Ok(deleted)
    }

    pub fn count_folder_messages(&self, account_id: &str, folder_id: &str) -> Result<usize> {
        let conn = self.conn.lock().unwrap();
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM messages WHERE account_id = ?1 AND folder_id = ?2",
            params![account_id, folder_id],
            |r| r.get(0),
        )?;
        Ok(count.max(0) as usize)
    }

    // ---------- Messages & Threads ----------

    /// Upserts a message and returns `(message_id, is_newly_inserted)`.
    pub fn upsert_message(&self, m: &UpsertMessage) -> Result<(String, bool)> {
        let outcome = self.upsert_message_checked(m)?;
        Ok((outcome.id, outcome.is_new))
    }

    /// Upserts a message while avoiding redundant SQLite / FTS5 writes when
    /// nothing changed. Metadata-only updates (folder/read/star/attachments)
    /// intentionally skip FTS-indexed columns so the `messages_au` trigger does
    /// not re-index unchanged text.
    pub fn upsert_message_checked(&self, m: &UpsertMessage) -> Result<UpsertMessageOutcome> {
        let conn = self.conn.lock().unwrap();
        let existing: Option<(
            String,
            String,
            String,
            String,
            String,
            String,
            String,
            String,
            String,
            i64,
            i64,
            i64,
            i64,
            String,
        )> = conn
            .query_row(
                r#"
                SELECT id, folder_id, remote_folder_id, thread_id, subject,
                       from_name, from_email, to_addrs, cc_addrs, received_at,
                       unread, starred, has_attachments, snippet
                FROM messages
                WHERE account_id = ?1 AND remote_id = ?2
                "#,
                params![m.account_id, m.remote_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                        r.get(9)?,
                        r.get(10)?,
                        r.get(11)?,
                        r.get(12)?,
                        r.get(13)?,
                    ))
                },
            )
            .optional()?;

        if let Some((
            id,
            cur_folder_id,
            cur_remote_folder_id,
            cur_thread_id,
            cur_subject,
            cur_from_name,
            cur_from_email,
            cur_to_addrs,
            cur_cc_addrs,
            cur_received_at,
            cur_unread,
            cur_starred,
            cur_has_attachments,
            cur_snippet,
        )) = existing
        {
            let next_thread_id = if cur_thread_id.starts_with("subj:") && !m.thread_id.is_empty() {
                m.thread_id.as_str()
            } else {
                cur_thread_id.as_str()
            };
            let next_snippet = if !m.snippet.is_empty() {
                m.snippet.as_str()
            } else {
                cur_snippet.as_str()
            };
            let next_unread = m.unread as i64;
            let next_starred = m.starred as i64;
            let next_has_attachments = m.has_attachments as i64;

            let fts_changed = cur_subject != m.subject
                || cur_from_name != m.from_name
                || cur_from_email != m.from_email
                || cur_to_addrs != m.to_addrs
                || cur_snippet != next_snippet
                || m.body_text.is_some();

            let meta_changed = cur_folder_id != m.folder_id
                || cur_remote_folder_id != m.remote_folder_id
                || cur_thread_id != next_thread_id
                || cur_cc_addrs != m.cc_addrs
                || cur_received_at != m.received_at
                || cur_unread != next_unread
                || cur_starred != next_starred
                || cur_has_attachments != next_has_attachments
                || m.body_html.is_some();

            if !fts_changed && !meta_changed {
                return Ok(UpsertMessageOutcome {
                    id,
                    is_new: false,
                    changed: false,
                });
            }

            if !fts_changed {
                // Metadata-only update: avoid touching FTS5-triggered columns.
                conn.execute(
                    r#"
                    UPDATE messages
                    SET folder_id = ?2,
                        remote_folder_id = ?3,
                        thread_id = ?4,
                        cc_addrs = ?5,
                        received_at = ?6,
                        unread = ?7,
                        starred = ?8,
                        has_attachments = ?9,
                        body_html = COALESCE(?10, body_html)
                    WHERE id = ?1
                    "#,
                    params![
                        id,
                        m.folder_id,
                        m.remote_folder_id,
                        next_thread_id,
                        m.cc_addrs,
                        m.received_at,
                        next_unread,
                        next_starred,
                        next_has_attachments,
                        m.body_html,
                    ],
                )?;
                return Ok(UpsertMessageOutcome {
                    id,
                    is_new: false,
                    changed: true,
                });
            }

            conn.execute(
                r#"
                UPDATE messages
                SET folder_id = ?2,
                    remote_folder_id = ?3,
                    thread_id = ?16,
                    subject = ?4,
                    from_name = ?5,
                    from_email = ?6,
                    to_addrs = ?7,
                    cc_addrs = ?8,
                    received_at = ?9,
                    unread = ?10,
                    starred = ?11,
                    has_attachments = ?12,
                    snippet = ?13,
                    body_html = COALESCE(?14, body_html),
                    body_text = COALESCE(?15, body_text)
                WHERE id = ?1
                "#,
                params![
                    id,
                    m.folder_id,
                    m.remote_folder_id,
                    m.subject,
                    m.from_name,
                    m.from_email,
                    m.to_addrs,
                    m.cc_addrs,
                    m.received_at,
                    next_unread,
                    next_starred,
                    next_has_attachments,
                    next_snippet,
                    m.body_html,
                    m.body_text,
                    next_thread_id,
                ],
            )?;
            return Ok(UpsertMessageOutcome {
                id,
                is_new: false,
                changed: true,
            });
        }

        let id = Uuid::new_v4().to_string();
        conn.execute(
            r#"
            INSERT INTO messages (
                id, account_id, folder_id, remote_id, remote_folder_id, thread_id,
                subject, from_name, from_email, to_addrs, cc_addrs, received_at,
                unread, starred, has_attachments, snippet, body_html, body_text
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
            "#,
            params![
                id,
                m.account_id,
                m.folder_id,
                m.remote_id,
                m.remote_folder_id,
                m.thread_id,
                m.subject,
                m.from_name,
                m.from_email,
                m.to_addrs,
                m.cc_addrs,
                m.received_at,
                m.unread as i64,
                m.starred as i64,
                m.has_attachments as i64,
                m.snippet,
                m.body_html,
                m.body_text,
            ],
        )?;
        Ok(UpsertMessageOutcome {
            id,
            is_new: true,
            changed: true,
        })
    }

    pub fn update_message_body(
        &self,
        message_id: &str,
        body_html: Option<&str>,
        body_text: Option<&str>,
        snippet: &str,
        to_addrs: Option<&str>,
        cc_addrs: Option<&str>,
        bcc_addrs: Option<&str>,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            UPDATE messages
            SET body_html = COALESCE(?2, body_html),
                body_text = COALESCE(?3, body_text),
                snippet = CASE WHEN ?4 != '' THEN ?4 ELSE snippet END,
                to_addrs = CASE WHEN ?5 IS NOT NULL AND ?5 != '' THEN ?5 ELSE to_addrs END,
                cc_addrs = CASE WHEN ?6 IS NOT NULL AND ?6 != '' THEN ?6 ELSE cc_addrs END,
                bcc_addrs = CASE WHEN ?7 IS NOT NULL AND ?7 != '' THEN ?7 ELSE bcc_addrs END
            WHERE id = ?1
            "#,
            params![
                message_id, body_html, body_text, snippet, to_addrs, cc_addrs, bcc_addrs
            ],
        )?;
        Ok(())
    }

    pub fn replace_message_attachments(
        &self,
        message_id: &str,
        attachments: &[AttachmentMeta],
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM attachments WHERE message_id = ?1",
            params![message_id],
        )?;
        for att in attachments {
            conn.execute(
                r#"
                INSERT OR REPLACE INTO attachments (
                    id, message_id, remote_id, filename, content_type, size_bytes, is_inline
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                "#,
                params![
                    att.id,
                    message_id,
                    att.remote_id,
                    att.filename,
                    att.content_type,
                    att.size_bytes,
                    att.is_inline as i64,
                ],
            )?;
        }
        Ok(())
    }

    pub fn list_threads(
        &self,
        account_id: Option<&str>,
        folder_id: Option<&str>,
        folder_role: Option<&str>,
        starred_only: bool,
        threaded: bool,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<ThreadSummary>> {
        let conn = self.conn.lock().unwrap();
        let (partition_expr, group_expr, join_cond) = if threaded {
            (
                "m.account_id, m.thread_id",
                "account_id, thread_id",
                "l.account_id = agg.account_id AND l.thread_id = agg.thread_id",
            )
        } else {
            ("m.id", "id", "l.id = agg.id")
        };
        let sql = format!(
            r#"
            WITH filtered AS (
                SELECT
                    m.*,
                    a.email AS account_email,
                    a.color AS account_color,
                    f.role AS folder_role,
                    ROW_NUMBER() OVER (
                        PARTITION BY {partition_expr}
                        ORDER BY m.received_at DESC, m.id DESC
                    ) AS rn
                FROM messages m
                JOIN accounts a ON a.id = m.account_id
                JOIN folders f ON f.id = m.folder_id
                WHERE (?1 IS NULL OR m.account_id = ?1)
                  AND (?2 IS NULL OR m.folder_id = ?2)
                  AND (?3 IS NULL OR f.role = ?3)
                  AND (?4 = 0 OR m.starred = 1)
            ),
            agg AS (
                SELECT
                    {group_expr},
                    MAX(received_at) AS last_message_at,
                    COUNT(*) AS message_count,
                    MAX(unread) AS unread,
                    MAX(starred) AS starred,
                    MAX(has_attachments) AS has_attachments
                FROM filtered
                GROUP BY {group_expr}
            )
            SELECT
                l.thread_id, l.account_id, l.account_email, l.account_color, l.folder_id,
                l.subject, l.snippet, l.from_name, l.from_email,
                agg.last_message_at, agg.message_count, agg.unread, agg.starred, agg.has_attachments
            FROM filtered l
            JOIN agg ON {join_cond}
            WHERE l.rn = 1
            ORDER BY agg.last_message_at DESC
            LIMIT ?5 OFFSET ?6
            "#
        );

        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(
            params![
                account_id,
                folder_id,
                folder_role,
                starred_only as i64,
                limit,
                offset,
            ],
            |r| {
                Ok(ThreadSummary {
                    thread_id: r.get(0)?,
                    account_id: r.get(1)?,
                    account_email: r.get(2)?,
                    account_color: r.get(3)?,
                    folder_id: r.get(4)?,
                    subject: r.get(5)?,
                    snippet: r.get(6)?,
                    from_name: r.get(7)?,
                    from_email: r.get(8)?,
                    last_message_at: r.get(9)?,
                    message_count: r.get(10)?,
                    unread: r.get::<_, i64>(11)? != 0,
                    starred: r.get::<_, i64>(12)? != 0,
                    has_attachments: r.get::<_, i64>(13)? != 0,
                    highlight: None,
                })
            },
        )?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn get_thread_messages(&self, account_id: &str, thread_id: &str) -> Result<Vec<MessageDetail>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            r#"
            SELECT
                m.id, m.account_id, m.folder_id, m.remote_id, m.remote_folder_id, m.thread_id,
                m.subject, m.from_name, m.from_email, m.to_addrs, m.cc_addrs, m.bcc_addrs, m.received_at,
                m.unread, m.starred, m.has_attachments, m.body_html, m.body_text, m.snippet,
                f.role
            FROM messages m
            JOIN folders f ON f.id = m.folder_id
            WHERE m.account_id = ?1 AND m.thread_id = ?2
            ORDER BY m.received_at ASC, m.id ASC
            "#,
        )?;
        let raw_messages: Vec<(MessageDetail, String)> = stmt
            .query_map(params![account_id, thread_id], |r| {
                Ok((
                    MessageDetail {
                        id: r.get(0)?,
                        account_id: r.get(1)?,
                        folder_id: r.get(2)?,
                        remote_id: r.get(3)?,
                        remote_folder_id: r.get(4)?,
                        thread_id: r.get(5)?,
                        subject: r.get(6)?,
                        from_name: r.get(7)?,
                        from_email: r.get(8)?,
                        to_addrs: r.get(9)?,
                        cc_addrs: r.get(10)?,
                        bcc_addrs: r.get(11)?,
                        received_at: r.get(12)?,
                        unread: r.get::<_, i64>(13)? != 0,
                        starred: r.get::<_, i64>(14)? != 0,
                        has_attachments: r.get::<_, i64>(15)? != 0,
                        body_html: r.get(16)?,
                        body_text: r.get(17)?,
                        snippet: r.get(18)?,
                        attachments: Vec::new(),
                    },
                    r.get::<_, String>(19)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut messages = deduplicate_cross_folder_messages(raw_messages);

        let mut att_stmt = conn.prepare(
            r#"
            SELECT id, message_id, remote_id, filename, content_type, size_bytes, is_inline
            FROM attachments
            WHERE message_id = ?1
            "#,
        )?;
        for msg in &mut messages {
            msg.attachments = att_stmt
                .query_map(params![msg.id], |r| {
                    Ok(AttachmentMeta {
                        id: r.get(0)?,
                        message_id: r.get(1)?,
                        remote_id: r.get(2)?,
                        filename: r.get(3)?,
                        content_type: r.get(4)?,
                        size_bytes: r.get(5)?,
                        is_inline: r.get::<_, i64>(6)? != 0,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
        }
        Ok(messages)
    }

    pub fn set_thread_unread(&self, account_id: &str, thread_id: &str, unread: bool) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE messages SET unread = ?3 WHERE account_id = ?1 AND thread_id = ?2",
            params![account_id, thread_id, unread as i64],
        )?;
        Ok(())
    }

    pub fn set_thread_starred(&self, account_id: &str, thread_id: &str, starred: bool) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE messages SET starred = ?3 WHERE account_id = ?1 AND thread_id = ?2",
            params![account_id, thread_id, starred as i64],
        )?;
        Ok(())
    }

    pub fn move_thread_to_folder(
        &self,
        account_id: &str,
        thread_id: &str,
        dest_folder_id: &str,
        dest_remote_folder_id: &str,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            UPDATE messages
            SET folder_id = ?3, remote_folder_id = ?4
            WHERE account_id = ?1 AND thread_id = ?2
            "#,
            params![account_id, thread_id, dest_folder_id, dest_remote_folder_id],
        )?;
        Ok(())
    }

    pub fn delete_thread_local(&self, account_id: &str, thread_id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM messages WHERE account_id = ?1 AND thread_id = ?2",
            params![account_id, thread_id],
        )?;
        Ok(())
    }

    /// Returns `(account_id, remote_folder_id, remote_id)` for all non-local-draft messages
    /// in a folder and clears all messages in that folder locally.
    pub fn empty_folder_local(&self, folder_id: &str) -> Result<Vec<(String, String, String)>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let mut items = Vec::new();
        {
            let mut stmt = tx.prepare(
                "SELECT account_id, remote_folder_id, remote_id FROM messages WHERE folder_id = ?1",
            )?;
            let rows = stmt.query_map(params![folder_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?;
            for r in rows {
                let item = r?;
                if !item.2.starts_with("local-draft:") {
                    items.push(item);
                }
            }
        }
        tx.execute("DELETE FROM messages WHERE folder_id = ?1", params![folder_id])?;
        tx.commit()?;
        Ok(items)
    }

    pub fn total_unread_inbox(&self) -> Result<i64> {
        let conn = self.conn.lock().unwrap();
        let count: i64 = conn.query_row(
            r#"
            SELECT COUNT(*)
            FROM messages m
            JOIN folders f ON f.id = m.folder_id
            WHERE m.unread = 1 AND f.role = 'inbox'
            "#,
            [],
            |r| r.get(0),
        )?;
        Ok(count)
    }

    pub fn mark_message_notified(&self, message_id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE messages SET notified = 1 WHERE id = ?1",
            params![message_id],
        )?;
        Ok(())
    }

    pub fn is_message_notified(&self, message_id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let notified: i64 = conn
            .query_row(
                "SELECT notified FROM messages WHERE id = ?1",
                params![message_id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(0);
        Ok(notified != 0)
    }

    /// Returns `(local_id, remote_folder_id, remote_id)` for recent messages missing a cached body.
    pub fn list_uncached_inbox_messages(
        &self,
        account_id: &str,
        limit: i64,
    ) -> Result<Vec<(String, String, String)>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            r#"
            SELECT m.id, m.remote_folder_id, m.remote_id
            FROM messages m
            JOIN folders f ON f.id = m.folder_id
            WHERE m.account_id = ?1
              AND m.body_html IS NULL
              AND m.body_text IS NULL
              AND f.role IN ('inbox', 'sent')
            ORDER BY m.received_at DESC
            LIMIT ?2
            "#,
        )?;
        let rows = stmt.query_map(params![account_id, limit], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    // ---------- SQLite FTS5 + strsim Fuzzy Search ----------

    pub fn search_threads(&self, req: &SearchQuery) -> Result<Vec<ThreadSummary>> {
        let conn = self.conn.lock().unwrap();
        let parsed = parse_search_query(&req.query);
        let limit = req.limit.unwrap_or(100);

        let fts_match = build_fts_match(&conn, &parsed, req.fuzzy)?;

        let mut where_clauses = vec!["1 = 1".to_string()];
        let mut sql_params: Vec<rusqlite::types::Value> = Vec::new();

        let escape_like = |s: &str| {
            s.to_lowercase()
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        };

        if let Some(acc) = &req.account_id {
            sql_params.push(acc.clone().into());
            where_clauses.push(format!("m.account_id = ?{}", sql_params.len()));
        }
        if let Some(fid) = &req.folder_id {
            sql_params.push(fid.clone().into());
            where_clauses.push(format!("m.folder_id = ?{}", sql_params.len()));
        }
        if let Some(role) = req.folder_role.as_ref().or(parsed.in_folder.as_ref()) {
            sql_params.push(role.to_lowercase().into());
            where_clauses.push(format!(
                "(LOWER(f.role) = ?{idx} OR LOWER(f.name) = ?{idx})",
                idx = sql_params.len()
            ));
        }
        if let Some(unread) = parsed.is_unread {
            where_clauses.push(format!("m.unread = {}", unread as i64));
        }
        if let Some(starred) = parsed.is_starred {
            where_clauses.push(format!("m.starred = {}", starred as i64));
        }
        if parsed.has_attachment {
            where_clauses.push("m.has_attachments = 1".to_string());
        }
        if let Some(from_q) = &parsed.from {
            sql_params.push(format!("%{}%", escape_like(from_q)).into());
            where_clauses.push(format!(
                "(LOWER(m.from_email) LIKE ?{idx} ESCAPE '\\' \
                 OR LOWER(m.from_name) LIKE ?{idx} ESCAPE '\\' \
                 OR EXISTS ( \
                     SELECT 1 FROM contacts c \
                     WHERE c.email != '' \
                       AND (LOWER(c.name) LIKE ?{idx} ESCAPE '\\' OR LOWER(c.email) LIKE ?{idx} ESCAPE '\\') \
                       AND LOWER(m.from_email) = LOWER(c.email) \
                 ))",
                idx = sql_params.len()
            ));
        }
        if let Some(to_q) = &parsed.to {
            sql_params.push(format!("%{}%", escape_like(to_q)).into());
            where_clauses.push(format!(
                "(LOWER(m.to_addrs) LIKE ?{idx} ESCAPE '\\' \
                 OR LOWER(m.cc_addrs) LIKE ?{idx} ESCAPE '\\' \
                 OR EXISTS ( \
                     SELECT 1 FROM contacts c \
                     WHERE c.email != '' \
                       AND (LOWER(c.name) LIKE ?{idx} ESCAPE '\\' OR LOWER(c.email) LIKE ?{idx} ESCAPE '\\') \
                       AND ( \
                           INSTR(LOWER(m.to_addrs), LOWER(c.email)) > 0 \
                           OR INSTR(LOWER(m.cc_addrs), LOWER(c.email)) > 0 \
                       ) \
                 ))",
                idx = sql_params.len()
            ));
        }
        if let Some(subj_q) = &parsed.subject {
            sql_params.push(format!("%{}%", escape_like(subj_q)).into());
            where_clauses.push(format!(
                "LOWER(m.subject) LIKE ?{} ESCAPE '\\'",
                sql_params.len()
            ));
        }
        if let Some(file_q) = &parsed.filename {
            sql_params.push(format!("%{}%", escape_like(file_q)).into());
            where_clauses.push(format!(
                "EXISTS (SELECT 1 FROM attachments att WHERE att.message_id = m.id AND LOWER(att.filename) LIKE ?{} ESCAPE '\\')",
                sql_params.len()
            ));
        }
        if let Some(after_ts) = parsed.after_ts {
            sql_params.push(after_ts.into());
            where_clauses.push(format!("m.received_at >= ?{}", sql_params.len()));
        }
        if let Some(before_ts) = parsed.before_ts {
            sql_params.push(before_ts.into());
            where_clauses.push(format!("m.received_at < ?{}", sql_params.len()));
        }

        let (join_fts, highlight_select, rank_select, order_expr) =
            if let Some(match_expr) = fts_match {
                sql_params.push(match_expr.into());
                let idx = sql_params.len();
                where_clauses.push(format!("messages_fts MATCH ?{idx}"));
                (
                    "JOIN messages_fts ON messages_fts.rowid = m.rowid",
                    "snippet(messages_fts, 4, '<mark>', '</mark>', '…', 18)",
                    "bm25(messages_fts)",
                    "agg.last_message_at DESC, agg.best_rank ASC",
                )
            } else {
                ("", "NULL", "0.0", "agg.last_message_at DESC")
            };

        sql_params.push(limit.into());
        let limit_idx = sql_params.len();

        let sql = format!(
            r#"
            WITH matched AS MATERIALIZED (
                SELECT
                    m.id,
                    m.thread_id,
                    m.account_id,
                    a.email AS account_email,
                    a.color AS account_color,
                    m.folder_id,
                    m.subject,
                    m.snippet,
                    m.from_name,
                    m.from_email,
                    m.received_at,
                    m.unread,
                    m.starred,
                    m.has_attachments,
                    {highlight_select} AS highlight,
                    {rank_select} AS fts_rank
                FROM messages m
                {join_fts}
                JOIN accounts a ON a.id = m.account_id
                JOIN folders f ON f.id = m.folder_id
                WHERE {where_sql}
            ),
            ranked AS (
                SELECT
                    *,
                    ROW_NUMBER() OVER (
                        PARTITION BY account_id, thread_id
                        ORDER BY received_at DESC, id DESC
                    ) AS rn
                FROM matched
            ),
            agg AS (
                SELECT
                    account_id,
                    thread_id,
                    MAX(received_at) AS last_message_at,
                    COUNT(*) AS message_count,
                    MAX(unread) AS unread,
                    MAX(starred) AS starred,
                    MAX(has_attachments) AS has_attachments,
                    MAX(highlight) AS highlight,
                    MIN(fts_rank) AS best_rank
                FROM matched
                GROUP BY account_id, thread_id
            )
            SELECT
                l.thread_id,
                l.account_id,
                l.account_email,
                l.account_color,
                l.folder_id,
                l.subject,
                l.snippet,
                l.from_name,
                l.from_email,
                agg.last_message_at,
                agg.message_count,
                agg.unread,
                agg.starred,
                agg.has_attachments,
                agg.highlight
            FROM ranked l
            JOIN agg ON l.account_id = agg.account_id AND l.thread_id = agg.thread_id
            WHERE l.rn = 1
            ORDER BY {order_expr}
            LIMIT ?{limit_idx}
            "#,
            where_sql = where_clauses.join(" AND ")
        );

        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(sql_params), |r| {
            Ok(ThreadSummary {
                thread_id: r.get(0)?,
                account_id: r.get(1)?,
                account_email: r.get(2)?,
                account_color: r.get(3)?,
                folder_id: r.get(4)?,
                subject: r.get(5)?,
                snippet: r.get(6)?,
                from_name: r.get(7)?,
                from_email: r.get(8)?,
                last_message_at: r.get(9)?,
                message_count: r.get(10)?,
                unread: r.get::<_, i64>(11)? != 0,
                starred: r.get::<_, i64>(12)? != 0,
                has_attachments: r.get::<_, i64>(13)? != 0,
                highlight: r.get(14)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    // ---------- Contacts ----------

    pub fn upsert_contact(&self, c: &ContactInput, source: &str, remote_id: Option<&str>) -> Result<Contact> {
        let conn = self.conn.lock().unwrap();
        let now = Utc::now().timestamp();
        if let Some(id) = &c.id {
            conn.execute(
                r#"
                UPDATE contacts
                SET name = ?2, email = ?3, phone = ?4, company = ?5, notes = ?6, updated_at = ?7
                WHERE id = ?1
                "#,
                params![id, c.name, c.email.trim(), c.phone, c.company, c.notes, now],
            )?;
            drop(conn);
            return self.get_contact(id)?.context("contact not found");
        }

        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM contacts WHERE LOWER(email) = LOWER(?1) AND source = ?2",
                params![c.email.trim(), source],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = existing {
            conn.execute(
                r#"
                UPDATE contacts
                SET name = CASE WHEN ?2 != '' THEN ?2 ELSE name END,
                    phone = CASE WHEN ?3 != '' THEN ?3 ELSE phone END,
                    company = CASE WHEN ?4 != '' THEN ?4 ELSE company END,
                    notes = CASE WHEN ?5 != '' THEN ?5 ELSE notes END,
                    remote_id = COALESCE(?6, remote_id),
                    updated_at = ?7
                WHERE id = ?1
                "#,
                params![id, c.name, c.phone, c.company, c.notes, remote_id, now],
            )?;
            drop(conn);
            return self.get_contact(&id)?.context("contact not found");
        }

        let id = Uuid::new_v4().to_string();
        conn.execute(
            r#"
            INSERT INTO contacts (id, account_id, remote_id, name, email, phone, company, notes, source, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            "#,
            params![
                id,
                c.account_id,
                remote_id,
                c.name,
                c.email.trim(),
                c.phone,
                c.company,
                c.notes,
                source,
                now
            ],
        )?;
        drop(conn);
        self.get_contact(&id)?.context("inserted contact missing")
    }

    pub fn get_contact(&self, id: &str) -> Result<Option<Contact>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            r#"
            SELECT id, account_id, remote_id, name, email, phone, company, notes, source, updated_at
            FROM contacts WHERE id = ?1
            "#,
            params![id],
            map_contact,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn list_contacts(&self, query: Option<&str>) -> Result<Vec<Contact>> {
        let conn = self.conn.lock().unwrap();
        let q = query.map(|s| format!("%{}%", s.trim().to_lowercase()));
        let mut stmt = conn.prepare(
            r#"
            SELECT id, account_id, remote_id, name, email, phone, company, notes, source, updated_at
            FROM contacts
            WHERE (?1 IS NULL OR LOWER(name) LIKE ?1 OR LOWER(email) LIKE ?1 OR LOWER(company) LIKE ?1)
            ORDER BY CASE WHEN name = '' THEN 1 ELSE 0 END, LOWER(name) ASC, LOWER(email) ASC
            LIMIT 500
            "#,
        )?;
        let rows = stmt.query_map(params![q], map_contact)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn delete_contact(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM contacts WHERE id = ?1", params![id])?;
        Ok(())
    }

    // ---------- Trusted Senders (Remote Images) ----------

    pub fn list_trusted_senders(&self) -> Result<Vec<String>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT email FROM trusted_senders ORDER BY email ASC")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn add_trusted_sender(&self, email: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO trusted_senders (email, created_at) VALUES (?1, ?2)",
            params![email.trim().to_lowercase(), Utc::now().timestamp()],
        )?;
        Ok(())
    }

    pub fn remove_trusted_sender(&self, email: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM trusted_senders WHERE email = ?1",
            params![email.trim().to_lowercase()],
        )?;
        Ok(())
    }

    // ---------- Local Auto-Saved Drafts ----------

    pub fn save_local_draft(&self, input: &LocalDraftInput) -> Result<LocalDraftRecord> {
        let account = self
            .get_account(&input.account_id)?
            .context("account not found for draft")?;

        let drafts_folder = match self.find_folder_by_role(&input.account_id, "drafts")? {
            Some(f) => f,
            None => {
                let id = self.upsert_folder(&UpsertFolder {
                    account_id: input.account_id.clone(),
                    remote_id: "local-drafts".to_string(),
                    name: "Drafts".to_string(),
                    role: "drafts".to_string(),
                    sort_order: 3,
                })?;
                self.get_folder(&id)?
                    .context("failed to load created local drafts folder")?
            }
        };

        let draft_id = input
            .draft_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        let now = Utc::now().timestamp();
        let remote_id = format!("local-draft:{draft_id}");
        let cc = input.cc.clone().unwrap_or_default();
        let bcc = input.bcc.clone().unwrap_or_default();
        let body_text = input.body_text.clone().unwrap_or_default();
        let snippet: String = body_text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(180)
            .collect();
        let subject = input.subject.clone();
        let attachments_json = serde_json::to_string(&input.attachments)?;
        let from_name = if account.display_name.is_empty() {
            "Draft".to_string()
        } else {
            account.display_name.clone()
        };

        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let existing_id: Option<String> = tx
            .query_row(
                "SELECT id FROM messages WHERE account_id = ?1 AND remote_id = ?2",
                params![input.account_id, remote_id],
                |r| r.get(0),
            )
            .optional()?;
        let msg_id = existing_id.unwrap_or_else(|| Uuid::new_v4().to_string());
        tx.execute(
            r#"
            INSERT INTO messages (
                id, account_id, folder_id, remote_id, remote_folder_id, thread_id,
                subject, from_name, from_email, to_addrs, cc_addrs,
                received_at, unread, starred, has_attachments, snippet, body_html, body_text
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 0, 0, ?13, ?14, ?15, ?16)
            ON CONFLICT(account_id, remote_id) DO UPDATE SET
                folder_id = excluded.folder_id,
                remote_folder_id = excluded.remote_folder_id,
                subject = excluded.subject,
                from_name = excluded.from_name,
                from_email = excluded.from_email,
                to_addrs = excluded.to_addrs,
                cc_addrs = excluded.cc_addrs,
                received_at = excluded.received_at,
                has_attachments = excluded.has_attachments,
                snippet = excluded.snippet,
                body_html = excluded.body_html,
                body_text = excluded.body_text
            "#,
            params![
                msg_id,
                input.account_id,
                drafts_folder.id,
                remote_id,
                drafts_folder.remote_id,
                remote_id,
                subject,
                from_name,
                account.email,
                input.to,
                cc,
                now,
                !input.attachments.is_empty() as i64,
                snippet,
                input.body_html,
                body_text,
            ],
        )?;
        tx.execute(
            r#"
            INSERT INTO local_drafts (id, account_id, bcc_addrs, in_reply_to, attachments_json, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6)
            ON CONFLICT(id) DO UPDATE SET
                account_id = excluded.account_id,
                bcc_addrs = excluded.bcc_addrs,
                in_reply_to = excluded.in_reply_to,
                attachments_json = excluded.attachments_json,
                updated_at = excluded.updated_at
            "#,
            params![
                draft_id,
                input.account_id,
                bcc,
                input.in_reply_to,
                attachments_json,
                now,
            ],
        )?;
        tx.commit()?;

        Ok(LocalDraftRecord {
            draft_id,
            account_id: input.account_id.clone(),
            to: input.to.clone(),
            cc,
            bcc,
            subject,
            body_html: input.body_html.clone(),
            body_text,
            in_reply_to: input.in_reply_to.clone(),
            attachments: input.attachments.clone(),
            updated_at: now,
        })
    }

    pub fn get_local_draft(&self, draft_id: &str) -> Result<Option<LocalDraftRecord>> {
        let conn = self.conn.lock().unwrap();
        let remote_id = format!("local-draft:{draft_id}");
        let row = conn
            .query_row(
                r#"
                SELECT
                    ld.id,
                    ld.account_id,
                    m.to_addrs,
                    m.cc_addrs,
                    ld.bcc_addrs,
                    m.subject,
                    COALESCE(m.body_html, ''),
                    COALESCE(m.body_text, ''),
                    ld.in_reply_to,
                    ld.attachments_json,
                    ld.updated_at
                FROM local_drafts ld
                JOIN messages m ON m.account_id = ld.account_id AND m.remote_id = ?2
                WHERE ld.id = ?1
                "#,
                params![draft_id, remote_id],
                |r| {
                    let att_json: String = r.get(9)?;
                    let attachments: Vec<LocalAttachmentFile> =
                        serde_json::from_str(&att_json).unwrap_or_default();
                    Ok(LocalDraftRecord {
                        draft_id: r.get(0)?,
                        account_id: r.get(1)?,
                        to: r.get(2)?,
                        cc: r.get(3)?,
                        bcc: r.get(4)?,
                        subject: r.get(5)?,
                        body_html: r.get(6)?,
                        body_text: r.get(7)?,
                        in_reply_to: r.get(8)?,
                        attachments,
                        updated_at: r.get(10)?,
                    })
                },
            )
            .optional()?;
        Ok(row)
    }

    pub fn delete_local_draft(&self, draft_id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let remote_id = format!("local-draft:{draft_id}");
        conn.execute("DELETE FROM local_drafts WHERE id = ?1", params![draft_id])?;
        conn.execute(
            "DELETE FROM messages WHERE remote_id = ?1",
            params![remote_id],
        )?;
        Ok(())
    }

    // ---------- Offline Outbox & Mutation Retry Queue ----------

    pub fn enqueue_outbox(
        &self,
        account_id: &str,
        req: &crate::models::SendMailRequest,
        last_error: &str,
    ) -> Result<String> {
        let id = Uuid::new_v4().to_string();
        let request_json = serde_json::to_string(req)?;
        let now = Utc::now().timestamp();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO outbox_queue (id, account_id, request_json, attempts, last_error, created_at)
            VALUES (?1, ?2, ?3, 1, ?4, ?5)
            "#,
            params![id, account_id, request_json, last_error, now],
        )?;
        Ok(id)
    }

    pub fn list_outbox_items(&self) -> Result<Vec<crate::models::OutboxItem>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, account_id, request_json, attempts, last_error, created_at FROM outbox_queue ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            let raw_json: String = r.get(2)?;
            let parsed = serde_json::from_str::<crate::models::SendMailRequest>(&raw_json).ok();
            Ok(crate::models::OutboxItem {
                id: r.get(0)?,
                account_id: r.get(1)?,
                to: parsed.as_ref().map(|p| p.to.clone()).unwrap_or_default(),
                subject: parsed
                    .as_ref()
                    .map(|p| p.subject.clone())
                    .unwrap_or_else(|| "(No subject)".into()),
                attempts: r.get(3)?,
                last_error: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn list_outbox_rows(&self) -> Result<Vec<crate::models::OutboxQueueRow>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, account_id, request_json, attempts FROM outbox_queue WHERE attempts < 10 ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(crate::models::OutboxQueueRow {
                id: r.get(0)?,
                account_id: r.get(1)?,
                request_json: r.get(2)?,
                attempts: r.get(3)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn record_outbox_failure(&self, id: &str, err: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE outbox_queue SET attempts = attempts + 1, last_error = ?2 WHERE id = ?1",
            params![id, err],
        )?;
        Ok(())
    }

    pub fn delete_outbox_item(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM outbox_queue WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn enqueue_remote_op(
        &self,
        account_id: &str,
        op_kind: &str,
        remote_message_id: &str,
        remote_folder_id: &str,
        bool_arg: bool,
    ) -> Result<()> {
        if remote_message_id.starts_with("local-draft:") {
            return Ok(());
        }
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO pending_remote_ops
                (id, account_id, op_kind, remote_message_id, remote_folder_id, bool_arg, attempts, created_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)
            "#,
            params![
                Uuid::new_v4().to_string(),
                account_id,
                op_kind,
                remote_message_id,
                remote_folder_id,
                bool_arg as i64,
                Utc::now().timestamp(),
            ],
        )?;
        Ok(())
    }

    pub fn list_pending_remote_ops(&self) -> Result<Vec<crate::models::PendingRemoteOp>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            r#"
            SELECT id, account_id, op_kind, remote_message_id, remote_folder_id, bool_arg, attempts
            FROM pending_remote_ops
            WHERE attempts < 10
            ORDER BY created_at ASC
            LIMIT 100
            "#,
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(crate::models::PendingRemoteOp {
                id: r.get(0)?,
                account_id: r.get(1)?,
                op_kind: r.get(2)?,
                remote_message_id: r.get(3)?,
                remote_folder_id: r.get(4)?,
                bool_arg: r.get::<_, i64>(5)? != 0,
                attempts: r.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn delete_pending_remote_op(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM pending_remote_ops WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn bump_pending_remote_op(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE pending_remote_ops SET attempts = attempts + 1 WHERE id = ?1",
            params![id],
        )?;
        Ok(())
    }

    pub fn pending_move_or_delete_remote_ids(&self, account_id: &str) -> Result<HashSet<String>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            r#"
            SELECT remote_message_id
            FROM pending_remote_ops
            WHERE account_id = ?1
              AND op_kind IN ('move', 'delete')
              AND attempts < 10
            "#,
        )?;
        let ids = stmt
            .query_map(params![account_id], |r| r.get::<_, String>(0))?
            .filter_map(|r| r.ok())
            .collect();
        Ok(ids)
    }

    // ---------- Per-Folder Sync State (e.g. IMAP UIDVALIDITY/UIDNEXT/HIGHESTMODSEQ) ----------

    pub fn get_folder_sync_token(
        &self,
        account_id: &str,
        remote_folder_id: &str,
    ) -> Result<Option<String>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            r#"
            SELECT sync_token
            FROM folder_sync_state
            WHERE account_id = ?1 AND remote_folder_id = ?2
            "#,
            params![account_id, remote_folder_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn set_folder_sync_token(
        &self,
        account_id: &str,
        remote_folder_id: &str,
        token: &str,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO folder_sync_state (account_id, remote_folder_id, sync_token, updated_at)
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(account_id, remote_folder_id) DO UPDATE SET
                sync_token = excluded.sync_token,
                updated_at = excluded.updated_at
            "#,
            params![account_id, remote_folder_id, token, Utc::now().timestamp()],
        )?;
        Ok(())
    }

    // ---------- Snooze, Scheduled Send & Mail Rules ----------

    pub fn upsert_snoozed_thread(
        &self,
        account_id: &str,
        thread_id: &str,
        original_folder_id: &str,
        snooze_until: i64,
    ) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO snoozed_threads (account_id, thread_id, original_folder_id, snooze_until, created_at)
            VALUES (?1, ?2, ?3, ?4, ?5)
            ON CONFLICT(account_id, thread_id) DO UPDATE SET
                original_folder_id = excluded.original_folder_id,
                snooze_until = excluded.snooze_until
            "#,
            params![
                account_id,
                thread_id,
                original_folder_id,
                snooze_until,
                Utc::now().timestamp()
            ],
        )?;
        Ok(())
    }

    pub fn list_due_snoozed_threads(&self, now_ts: i64) -> Result<Vec<crate::models::SnoozedThread>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT account_id, thread_id, original_folder_id, snooze_until, created_at FROM snoozed_threads WHERE snooze_until <= ?1",
        )?;
        let rows = stmt.query_map(params![now_ts], |r| {
            Ok(crate::models::SnoozedThread {
                account_id: r.get(0)?,
                thread_id: r.get(1)?,
                original_folder_id: r.get(2)?,
                snooze_until: r.get(3)?,
                created_at: r.get(4)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn list_snoozed_threads(&self) -> Result<Vec<crate::models::SnoozedThread>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT account_id, thread_id, original_folder_id, snooze_until, created_at FROM snoozed_threads ORDER BY snooze_until ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(crate::models::SnoozedThread {
                account_id: r.get(0)?,
                thread_id: r.get(1)?,
                original_folder_id: r.get(2)?,
                snooze_until: r.get(3)?,
                created_at: r.get(4)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn delete_snoozed_thread(&self, account_id: &str, thread_id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM snoozed_threads WHERE account_id = ?1 AND thread_id = ?2",
            params![account_id, thread_id],
        )?;
        Ok(())
    }

    pub fn insert_scheduled_send(
        &self,
        account_id: &str,
        req: &crate::models::SendMailRequest,
        send_at: i64,
    ) -> Result<crate::models::ScheduledSendItem> {
        let id = Uuid::new_v4().to_string();
        let request_json = serde_json::to_string(req)?;
        let now = Utc::now().timestamp();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO scheduled_sends (id, account_id, request_json, send_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, account_id, request_json, send_at, now],
        )?;
        Ok(crate::models::ScheduledSendItem {
            id,
            account_id: account_id.to_string(),
            to: req.to.clone(),
            subject: req.subject.clone(),
            send_at,
            created_at: now,
        })
    }

    pub fn list_scheduled_sends(&self) -> Result<Vec<crate::models::ScheduledSendItem>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, account_id, request_json, send_at, created_at FROM scheduled_sends ORDER BY send_at ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            let raw_json: String = r.get(2)?;
            let parsed = serde_json::from_str::<crate::models::SendMailRequest>(&raw_json).ok();
            Ok(crate::models::ScheduledSendItem {
                id: r.get(0)?,
                account_id: r.get(1)?,
                to: parsed.as_ref().map(|p| p.to.clone()).unwrap_or_default(),
                subject: parsed
                    .as_ref()
                    .map(|p| p.subject.clone())
                    .unwrap_or_else(|| "(No subject)".into()),
                send_at: r.get(3)?,
                created_at: r.get(4)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn list_due_scheduled_sends(&self, now_ts: i64) -> Result<Vec<(String, String, String)>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, account_id, request_json FROM scheduled_sends WHERE send_at <= ?1 ORDER BY send_at ASC",
        )?;
        let rows = stmt.query_map(params![now_ts], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn delete_scheduled_send(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM scheduled_sends WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn list_mail_rules(&self) -> Result<Vec<crate::models::MailRule>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            r#"
            SELECT id, account_id, name, enabled, match_from, match_to, match_subject,
                   action_archive, action_trash, action_mark_read, action_star, action_move_folder_id, created_at
            FROM mail_rules
            ORDER BY created_at ASC
            "#,
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(crate::models::MailRule {
                id: r.get(0)?,
                account_id: r.get(1)?,
                name: r.get(2)?,
                enabled: r.get::<_, i64>(3)? != 0,
                match_from: r.get(4)?,
                match_to: r.get(5)?,
                match_subject: r.get(6)?,
                action_archive: r.get::<_, i64>(7)? != 0,
                action_trash: r.get::<_, i64>(8)? != 0,
                action_mark_read: r.get::<_, i64>(9)? != 0,
                action_star: r.get::<_, i64>(10)? != 0,
                action_move_folder_id: r.get(11)?,
                created_at: r.get(12)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn save_mail_rule(&self, input: &crate::models::MailRuleInput) -> Result<crate::models::MailRule> {
        let id = input
            .id
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let now = Utc::now().timestamp();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO mail_rules (
                id, account_id, name, enabled, match_from, match_to, match_subject,
                action_archive, action_trash, action_mark_read, action_star, action_move_folder_id, created_at
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
            ON CONFLICT(id) DO UPDATE SET
                account_id = excluded.account_id,
                name = excluded.name,
                enabled = excluded.enabled,
                match_from = excluded.match_from,
                match_to = excluded.match_to,
                match_subject = excluded.match_subject,
                action_archive = excluded.action_archive,
                action_trash = excluded.action_trash,
                action_mark_read = excluded.action_mark_read,
                action_star = excluded.action_star,
                action_move_folder_id = excluded.action_move_folder_id
            "#,
            params![
                id,
                input.account_id,
                input.name.trim(),
                input.enabled as i64,
                input.match_from.trim(),
                input.match_to.trim(),
                input.match_subject.trim(),
                input.action_archive as i64,
                input.action_trash as i64,
                input.action_mark_read as i64,
                input.action_star as i64,
                input.action_move_folder_id,
                now,
            ],
        )?;
        Ok(crate::models::MailRule {
            id,
            account_id: input.account_id.clone(),
            name: input.name.trim().to_string(),
            enabled: input.enabled,
            match_from: input.match_from.trim().to_string(),
            match_to: input.match_to.trim().to_string(),
            match_subject: input.match_subject.trim().to_string(),
            action_archive: input.action_archive,
            action_trash: input.action_trash,
            action_mark_read: input.action_mark_read,
            action_star: input.action_star,
            action_move_folder_id: input.action_move_folder_id.clone(),
            created_at: now,
        })
    }

    pub fn delete_mail_rule(&self, rule_id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM mail_rules WHERE id = ?1", params![rule_id])?;
        Ok(())
    }

    /// Removes cached remote messages in `folder_id` that no longer exist on the server.
    /// When `min_received_at` is `Some(ts)`, only messages strictly newer than `ts` are
    /// eligible for pruning so older backfilled/paginated history stays intact.
    /// Preserves `local-draft:*` rows.
    pub fn prune_folder_remote_messages(
        &self,
        account_id: &str,
        folder_id: &str,
        valid_remote_ids: &HashSet<String>,
        min_received_at: Option<i64>,
    ) -> Result<usize> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            r#"
            SELECT id, remote_id
            FROM messages
            WHERE account_id = ?1
              AND folder_id = ?2
              AND remote_id NOT LIKE 'local-draft:%'
              AND (?3 IS NULL OR received_at > ?3)
            "#,
        )?;
        let rows: Vec<(String, String)> = stmt
            .query_map(params![account_id, folder_id, min_received_at], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        let mut deleted = 0usize;
        for (id, remote_id) in rows {
            if !valid_remote_ids.contains(&remote_id) {
                deleted += conn.execute("DELETE FROM messages WHERE id = ?1", params![id])?;
            }
        }
        Ok(deleted)
    }
}

fn folder_role_priority(role: &str) -> u8 {
    match role {
        "inbox" => 0,
        "sent" => 1,
        "drafts" => 2,
        "outbox" => 3,
        "custom" => 4,
        "archive" => 5,
        "spam" => 6,
        "trash" => 7,
        _ => 8,
    }
}

/// Deduplicates copies of the same underlying email mirrored across different folders
/// (e.g. Gmail IMAP labels like `INBOX`, `[Gmail]/All Mail`, `[Gmail]/Important`, or
/// custom labels). Distinct messages within the same folder are never collapsed.
fn deduplicate_cross_folder_messages(
    rows: Vec<(MessageDetail, String)>,
) -> Vec<MessageDetail> {
    let mut kept: Vec<(MessageDetail, String)> = Vec::with_capacity(rows.len());
    for (msg, role) in rows {
        if msg.received_at > 0 && !msg.remote_id.starts_with("local-draft:") {
            let from_key = msg.from_email.trim().to_ascii_lowercase();
            let to_key = msg.to_addrs.trim().to_ascii_lowercase();
            if let Some(existing) = kept.iter_mut().find(|(other, _)| {
                other.folder_id != msg.folder_id
                    && other.received_at == msg.received_at
                    && other.subject == msg.subject
                    && other.from_email.trim().to_ascii_lowercase() == from_key
                    && other.to_addrs.trim().to_ascii_lowercase() == to_key
            }) {
                let new_prio = folder_role_priority(&role);
                let old_prio = folder_role_priority(&existing.1);
                let new_has_body = msg.body_html.is_some() || msg.body_text.is_some();
                let old_has_body = existing.0.body_html.is_some() || existing.0.body_text.is_some();
                if (new_prio, !new_has_body) < (old_prio, !old_has_body) {
                    *existing = (msg, role);
                }
                continue;
            }
        }
        kept.push((msg, role));
    }
    kept.into_iter().map(|(m, _)| m).collect()
}

fn map_account(r: &rusqlite::Row<'_>) -> rusqlite::Result<Account> {
    let prov: String = r.get(1)?;
    Ok(Account {
        id: r.get(0)?,
        provider: ProviderKind::from_str(&prov),
        email: r.get(2)?,
        display_name: r.get(3)?,
        color: r.get(4)?,
        remote_account_id: r.get(5)?,
        dc: r.get(6)?,
        provider_config: r.get(7)?,
        sync_window_days: r.get(8)?,
        notifications_enabled: r.get::<_, i64>(9)? != 0,
        signature: r.get(10)?,
        group_name: r.get(11)?,
        sort_order: r.get(12)?,
        last_synced_at: r.get(13)?,
        created_at: r.get(14)?,
    })
}

fn map_contact(r: &rusqlite::Row<'_>) -> rusqlite::Result<Contact> {
    Ok(Contact {
        id: r.get(0)?,
        account_id: r.get(1)?,
        remote_id: r.get(2)?,
        name: r.get(3)?,
        email: r.get(4)?,
        phone: r.get(5)?,
        company: r.get(6)?,
        notes: r.get(7)?,
        source: r.get(8)?,
        updated_at: r.get(9)?,
    })
}

#[derive(Default)]
struct ParsedSearch {
    terms: Vec<String>,
    from: Option<String>,
    to: Option<String>,
    subject: Option<String>,
    filename: Option<String>,
    in_folder: Option<String>,
    is_unread: Option<bool>,
    is_starred: Option<bool>,
    has_attachment: bool,
    after_ts: Option<i64>,
    before_ts: Option<i64>,
}

fn parse_ymd_start_ts(raw: &str) -> Option<i64> {
    let date = NaiveDate::parse_from_str(raw.trim(), "%Y-%m-%d").ok()?;
    Some(date.and_hms_opt(0, 0, 0)?.and_utc().timestamp())
}

fn parse_search_query(raw: &str) -> ParsedSearch {
    let mut parsed = ParsedSearch::default();
    for token in raw.split_whitespace() {
        let lower = token.to_lowercase();
        if let Some(v) = lower.strip_prefix("from:") {
            if !v.is_empty() {
                parsed.from = Some(token[5..].to_string());
            }
        } else if let Some(v) = lower.strip_prefix("to:") {
            if !v.is_empty() {
                parsed.to = Some(token[3..].to_string());
            }
        } else if let Some(v) = lower.strip_prefix("subject:") {
            if !v.is_empty() {
                parsed.subject = Some(token[8..].to_string());
            }
        } else if let Some(v) = lower.strip_prefix("filename:") {
            if !v.is_empty() {
                parsed.filename = Some(token[9..].to_string());
            }
        } else if let Some(v) = lower.strip_prefix("in:") {
            if !v.is_empty() {
                parsed.in_folder = Some(token[3..].to_string());
            }
        } else if let Some(v) = lower.strip_prefix("after:") {
            if let Some(ts) = parse_ymd_start_ts(v) {
                parsed.after_ts = Some(ts);
            }
        } else if let Some(v) = lower.strip_prefix("before:") {
            if let Some(ts) = parse_ymd_start_ts(v) {
                // Inclusive of the given date's end (< next day)
                parsed.before_ts = Some(ts + 86_400);
            }
        } else if let Some(v) = lower.strip_prefix("date:") {
            if let Some(ts) = parse_ymd_start_ts(v) {
                parsed.after_ts = Some(ts);
                parsed.before_ts = Some(ts + 86_400);
            }
        } else if lower == "is:unread" {
            parsed.is_unread = Some(true);
        } else if lower == "is:read" {
            parsed.is_unread = Some(false);
        } else if lower == "is:starred" {
            parsed.is_starred = Some(true);
        } else if lower == "has:attachment" {
            parsed.has_attachment = true;
        } else {
            let clean: String = token
                .chars()
                .filter(|c| c.is_alphanumeric() || *c == '@' || *c == '.' || *c == '-' || *c == '_')
                .collect();
            if !clean.is_empty() {
                parsed.terms.push(clean.to_lowercase());
            }
        }
    }
    parsed
}

fn build_fts_match(conn: &Connection, parsed: &ParsedSearch, fuzzy: bool) -> Result<Option<String>> {
    if parsed.terms.is_empty() {
        return Ok(None);
    }

    let vocab: Vec<String> = if fuzzy {
        let mut stmt = conn.prepare("SELECT term FROM messages_fts_vocab LIMIT 50000")?;
        stmt.query_map([], |r| r.get::<_, String>(0))?
            .filter_map(|r| r.ok())
            .collect()
    } else {
        Vec::new()
    };

    let mut clauses = Vec::new();
    for term in &parsed.terms {
        let escaped = term.replace('"', "");
        if !fuzzy || escaped.len() < 3 {
            clauses.push(format!("\"{escaped}\"*"));
            continue;
        }

        let max_dist = if escaped.len() >= 6 { 2 } else { 1 };
        let mut matches: Vec<String> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        seen.insert(escaped.clone());
        matches.push(format!("\"{escaped}\"*"));

        for cand in &vocab {
            if matches.len() >= 12 {
                break;
            }
            if cand.len().abs_diff(escaped.len()) > max_dist {
                continue;
            }
            if levenshtein(&escaped, cand) <= max_dist && seen.insert(cand.clone()) {
                matches.push(format!("\"{}\"", cand.replace('"', "")));
            }
        }
        clauses.push(format!("({})", matches.join(" OR ")));
    }

    Ok(Some(clauses.join(" AND ")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fts5_exact_structured_and_fuzzy_search() {
        let db = Database::open_in_memory().unwrap();
        let acc = db
            .upsert_account(&Account {
                id: "acc-1".into(),
                provider: ProviderKind::Zoho,
                email: "me@zoho.com".into(),
                display_name: "Me".into(),
                color: "#0070f3".into(),
                remote_account_id: "123".into(),
                dc: Some("com".into()),
                provider_config: None,
                sync_window_days: 90,
                notifications_enabled: true,
                signature: String::new(),
                group_name: String::new(),
                sort_order: 0,
                last_synced_at: None,
                created_at: 1000,
            })
            .unwrap();
        let folder_id = db
            .upsert_folder(&UpsertFolder {
                account_id: acc.id.clone(),
                remote_id: "f-inbox".into(),
                name: "Inbox".into(),
                role: "inbox".into(),
                sort_order: 1,
            })
            .unwrap();

        db.upsert_message(&UpsertMessage {
            account_id: acc.id.clone(),
            folder_id: folder_id.clone(),
            remote_id: "m-1".into(),
            remote_folder_id: "f-inbox".into(),
            thread_id: "t-1".into(),
            subject: "Vercel Invoice Receipt".into(),
            from_name: "Vercel Billing".into(),
            from_email: "billing@vercel.com".into(),
            to_addrs: "me@zoho.com".into(),
            cc_addrs: String::new(),
            received_at: 1_700_000_000,
            unread: true,
            starred: false,
            has_attachments: true,
            snippet: "Your monthly receipt is attached".into(),
            body_html: Some("<p>Your monthly receipt is attached</p>".into()),
            body_text: Some("Your monthly receipt is attached".into()),
        })
        .unwrap();

        // Verify list_threads works both threaded and unthreaded (unified & per-folder)
        let listed_threaded = db
            .list_threads(None, None, Some("inbox"), false, true, 50, 0)
            .unwrap();
        assert_eq!(listed_threaded.len(), 1);
        assert_eq!(listed_threaded[0].thread_id, "t-1");

        let listed_flat = db
            .list_threads(Some(&acc.id), Some(&folder_id), None, false, false, 50, 0)
            .unwrap();
        assert_eq!(listed_flat.len(), 1);

        // Exact structured search
        let exact = db
            .search_threads(&SearchQuery {
                query: "from:vercel has:attachment is:unread receipt".into(),
                account_id: None,
                folder_id: None,
                folder_role: None,
                fuzzy: false,
                limit: Some(20),
            })
            .unwrap();
        assert_eq!(exact.len(), 1);
        assert_eq!(exact[0].subject, "Vercel Invoice Receipt");

        // Typo without fuzzy returns 0
        let typo_strict = db
            .search_threads(&SearchQuery {
                query: "reciept".into(),
                account_id: None,
                folder_id: None,
                folder_role: None,
                fuzzy: false,
                limit: Some(20),
            })
            .unwrap();
        assert_eq!(typo_strict.len(), 0);

        // Typo WITH fuzzy ("reciept" -> "receipt") finds the message!
        let typo_fuzzy = db
            .search_threads(&SearchQuery {
                query: "reciept".into(),
                account_id: None,
                folder_id: None,
                folder_role: None,
                fuzzy: true,
                limit: Some(20),
            })
            .unwrap();
        assert_eq!(typo_fuzzy.len(), 1);
        assert_eq!(typo_fuzzy[0].thread_id, "t-1");

        // Insert an older message with higher keyword density and a newer message with 1 match
        // to verify FTS search results are ordered chronologically (newest first).
        db.upsert_message(&UpsertMessage {
            account_id: acc.id.clone(),
            folder_id: folder_id.clone(),
            remote_id: "r-old-dense".into(),
            remote_folder_id: "f-inbox".into(),
            thread_id: "t-old-dense".into(),
            subject: "receipt receipt receipt receipt".into(),
            snippet: "receipt receipt receipt".into(),
            from_name: "Old Sender".into(),
            from_email: "old@example.com".into(),
            to_addrs: "me@example.com".into(),
            cc_addrs: "".into(),
            received_at: 1_699_990_000,
            unread: false,
            starred: false,
            has_attachments: false,
            body_html: None,
            body_text: Some("receipt receipt receipt receipt receipt".into()),
        })
        .unwrap();

        db.upsert_message(&UpsertMessage {
            account_id: acc.id.clone(),
            folder_id: folder_id.clone(),
            remote_id: "r-newest".into(),
            remote_folder_id: "f-inbox".into(),
            thread_id: "t-newest".into(),
            subject: "Latest update".into(),
            snippet: "Here is your receipt".into(),
            from_name: "New Sender".into(),
            from_email: "new@example.com".into(),
            to_addrs: "me@example.com".into(),
            cc_addrs: "".into(),
            received_at: 1_700_005_000,
            unread: false,
            starred: false,
            has_attachments: false,
            body_html: None,
            body_text: Some("Here is your receipt.".into()),
        })
        .unwrap();

        let chrono_results = db
            .search_threads(&SearchQuery {
                query: "receipt".into(),
                account_id: None,
                folder_id: None,
                folder_role: None,
                fuzzy: false,
                limit: Some(20),
            })
            .unwrap();
        let ordered_ids: Vec<&str> = chrono_results.iter().map(|t| t.thread_id.as_str()).collect();
        assert_eq!(ordered_ids, vec!["t-newest", "t-1", "t-old-dense"]);

        // Partial matching on to: and from: (both direct email substring and via saved contact name)
        db.upsert_contact(
            &ContactInput {
                id: None,
                account_id: Some(acc.id.clone()),
                name: "Johnathan Alias".into(),
                email: "jdoe@company.com".into(),
                phone: String::new(),
                company: String::new(),
                notes: String::new(),
            },
            "local",
            None,
        )
        .unwrap();

        db.upsert_message(&UpsertMessage {
            account_id: acc.id.clone(),
            folder_id: folder_id.clone(),
            remote_id: "r-to-direct".into(),
            remote_folder_id: "f-inbox".into(),
            thread_id: "t-to-direct".into(),
            subject: "Direct partial email".into(),
            snippet: "Hello John".into(),
            from_name: "Me".into(),
            from_email: "me@zoho.com".into(),
            to_addrs: "john.doe@gmail.com".into(),
            cc_addrs: String::new(),
            received_at: 1_700_010_000,
            unread: false,
            starred: false,
            has_attachments: false,
            body_html: None,
            body_text: Some("Hello John".into()),
        })
        .unwrap();

        db.upsert_message(&UpsertMessage {
            account_id: acc.id.clone(),
            folder_id: folder_id.clone(),
            remote_id: "r-to-contact".into(),
            remote_folder_id: "f-inbox".into(),
            thread_id: "t-to-contact".into(),
            subject: "Via saved contact name".into(),
            snippet: "Project notes".into(),
            from_name: "Me".into(),
            from_email: "me@zoho.com".into(),
            to_addrs: "jdoe@company.com".into(),
            cc_addrs: String::new(),
            received_at: 1_700_009_000,
            unread: false,
            starred: false,
            has_attachments: false,
            body_html: None,
            body_text: Some("Project notes".into()),
        })
        .unwrap();

        let to_john = db
            .search_threads(&SearchQuery {
                query: "to:john".into(),
                account_id: None,
                folder_id: None,
                folder_role: None,
                fuzzy: false,
                limit: Some(20),
            })
            .unwrap();
        let to_john_ids: Vec<&str> = to_john.iter().map(|t| t.thread_id.as_str()).collect();
        assert_eq!(to_john_ids, vec!["t-to-direct", "t-to-contact"]);
    }

    #[test]
    fn local_draft_autosave_upserts_and_deletes_cleanly() {
        let db = Database::open_in_memory().unwrap();
        let acc = db
            .upsert_account(&Account {
                id: "acc-draft".into(),
                provider: ProviderKind::Google,
                email: "writer@gmail.com".into(),
                display_name: "Writer".into(),
                color: "#0070f3".into(),
                remote_account_id: "writer@gmail.com".into(),
                dc: None,
                provider_config: None,
                sync_window_days: 90,
                notifications_enabled: true,
                signature: String::new(),
                group_name: String::new(),
                sort_order: 0,
                last_synced_at: None,
                created_at: 1000,
            })
            .unwrap();

        // First auto-save creates a draft and ensures a Drafts folder exists
        let first = db
            .save_local_draft(&LocalDraftInput {
                draft_id: None,
                account_id: acc.id.clone(),
                to: "alice@example.com".into(),
                cc: None,
                bcc: Some("secret@example.com".into()),
                subject: "Quarterly Plan".into(),
                body_html: "<p>Initial text</p>".into(),
                body_text: Some("Initial text".into()),
                in_reply_to: None,
                attachments: Vec::new(),
            })
            .unwrap();

        // Second auto-save with the same draft_id updates in place without duplicating
        let second = db
            .save_local_draft(&LocalDraftInput {
                draft_id: Some(first.draft_id.clone()),
                account_id: acc.id.clone(),
                to: "alice@example.com".into(),
                cc: Some("bob@example.com".into()),
                bcc: Some("secret@example.com".into()),
                subject: "Quarterly Plan v2".into(),
                body_html: "<p>Updated text</p>".into(),
                body_text: Some("Updated text".into()),
                in_reply_to: Some("<msg-1@example.com>".into()),
                attachments: Vec::new(),
            })
            .unwrap();

        assert_eq!(first.draft_id, second.draft_id);

        let draft_threads = db
            .list_threads(Some(&acc.id), None, Some("drafts"), false, true, 50, 0)
            .unwrap();
        assert_eq!(draft_threads.len(), 1);
        assert_eq!(draft_threads[0].subject, "Quarterly Plan v2");

        let loaded = db.get_local_draft(&first.draft_id).unwrap().unwrap();
        assert_eq!(loaded.cc, "bob@example.com");
        assert_eq!(loaded.bcc, "secret@example.com");
        assert_eq!(loaded.in_reply_to.as_deref(), Some("<msg-1@example.com>"));
        assert_eq!(loaded.body_html, "<p>Updated text</p>");

        db.delete_local_draft(&first.draft_id).unwrap();
        assert!(db.get_local_draft(&first.draft_id).unwrap().is_none());
        let after_delete = db
            .list_threads(Some(&acc.id), None, Some("drafts"), false, true, 50, 0)
            .unwrap();
        assert!(after_delete.is_empty());
    }

    #[test]
    fn prune_folder_remote_messages_removes_stale_drafts_but_keeps_local_drafts() {
        let db = Database::open_in_memory().unwrap();
        let acc = db
            .upsert_account(&Account {
                id: "acc-prune".into(),
                provider: ProviderKind::Zoho,
                email: "user@zoho.com".into(),
                display_name: "User".into(),
                color: "#0070f3".into(),
                remote_account_id: "999".into(),
                dc: Some("com".into()),
                provider_config: None,
                sync_window_days: 90,
                notifications_enabled: true,
                signature: String::new(),
                group_name: String::new(),
                sort_order: 0,
                last_synced_at: None,
                created_at: 1000,
            })
            .unwrap();
        let drafts_id = db
            .upsert_folder(&UpsertFolder {
                account_id: acc.id.clone(),
                remote_id: "f-drafts".into(),
                name: "Drafts".into(),
                role: "drafts".into(),
                sort_order: 3,
            })
            .unwrap();

        // Insert a stale remote draft (e.g. already sent on Zoho)
        db.upsert_message(&UpsertMessage {
            account_id: acc.id.clone(),
            folder_id: drafts_id.clone(),
            remote_id: "remote-draft-1".into(),
            remote_folder_id: "f-drafts".into(),
            thread_id: "remote-draft-1".into(),
            subject: "Already sent".into(),
            from_name: "User".into(),
            from_email: "user@zoho.com".into(),
            to_addrs: "bob@example.com".into(),
            cc_addrs: String::new(),
            received_at: 1_700_000_000,
            unread: false,
            starred: false,
            has_attachments: false,
            snippet: String::new(),
            body_html: Some("<p>Sent</p>".into()),
            body_text: Some("Sent".into()),
        })
        .unwrap();

        // Insert a local auto-saved draft
        let local = db
            .save_local_draft(&LocalDraftInput {
                draft_id: None,
                account_id: acc.id.clone(),
                to: "carol@example.com".into(),
                cc: None,
                bcc: None,
                subject: "WIP".into(),
                body_html: "<p>WIP</p>".into(),
                body_text: Some("WIP".into()),
                in_reply_to: None,
                attachments: Vec::new(),
            })
            .unwrap();

        // Window-bounded prune with min_received_at >= message timestamp leaves older message intact
        let pruned_window = db
            .prune_folder_remote_messages(&acc.id, &drafts_id, &HashSet::new(), Some(1_700_000_000))
            .unwrap();
        assert_eq!(pruned_window, 0);

        // Full prune (reached folder end) removes the stale remote draft
        let pruned = db
            .prune_folder_remote_messages(&acc.id, &drafts_id, &HashSet::new(), None)
            .unwrap();
        assert_eq!(pruned, 1);

        // Only the local auto-saved draft remains
        let remaining = db
            .list_threads(Some(&acc.id), Some(&drafts_id), None, false, true, 50, 0)
            .unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].thread_id, format!("local-draft:{}", local.draft_id));
    }

    #[test]
    fn prune_missing_folders_deletes_removed_remote_folders() {
        let db = Database::open_in_memory().unwrap();
        let acc = db
            .upsert_account(&Account {
                id: "acc-folder-prune".into(),
                provider: ProviderKind::Zoho,
                email: "folders@zoho.com".into(),
                display_name: "Folders".into(),
                color: "#0070f3".into(),
                remote_account_id: "555".into(),
                dc: Some("com".into()),
                provider_config: None,
                sync_window_days: 90,
                notifications_enabled: true,
                signature: String::new(),
                group_name: String::new(),
                sort_order: 0,
                last_synced_at: None,
                created_at: 1000,
            })
            .unwrap();

        db.upsert_folder(&UpsertFolder {
            account_id: acc.id.clone(),
            remote_id: "f-inbox".into(),
            name: "Inbox".into(),
            role: "inbox".into(),
            sort_order: 1,
        })
        .unwrap();
        db.upsert_folder(&UpsertFolder {
            account_id: acc.id.clone(),
            remote_id: "f-mailspring".into(),
            name: "Mailspring".into(),
            role: "trash".into(),
            sort_order: 6,
        })
        .unwrap();

        let valid: HashSet<String> = ["f-inbox".to_string()].into_iter().collect();
        let deleted = db.prune_missing_folders(&acc.id, &valid).unwrap();
        assert_eq!(deleted, 1);

        let remaining = db.list_folders(Some(&acc.id)).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].remote_id, "f-inbox");
    }

    #[test]
    fn get_thread_messages_deduplicates_cross_folder_imap_copies() {
        let db = Database::open_in_memory().unwrap();
        let acc = db
            .upsert_account(&Account {
                id: "acc-imap-dedup".into(),
                provider: ProviderKind::Imap,
                email: "user@gmail.com".into(),
                display_name: "User".into(),
                color: "#ef4444".into(),
                remote_account_id: "user@gmail.com".into(),
                dc: None,
                provider_config: None,
                sync_window_days: 90,
                notifications_enabled: true,
                signature: String::new(),
                group_name: String::new(),
                sort_order: 0,
                last_synced_at: None,
                created_at: 1000,
            })
            .unwrap();

        let inbox_id = db
            .upsert_folder(&UpsertFolder {
                account_id: acc.id.clone(),
                remote_id: "INBOX".into(),
                name: "INBOX".into(),
                role: "inbox".into(),
                sort_order: 1,
            })
            .unwrap();
        let all_mail_id = db
            .upsert_folder(&UpsertFolder {
                account_id: acc.id.clone(),
                remote_id: "[Gmail]/All Mail".into(),
                name: "All Mail".into(),
                role: "archive".into(),
                sort_order: 4,
            })
            .unwrap();
        let important_id = db
            .upsert_folder(&UpsertFolder {
                account_id: acc.id.clone(),
                remote_id: "[Gmail]/Important".into(),
                name: "Important".into(),
                role: "custom".into(),
                sort_order: 50,
            })
            .unwrap();

        // Same email mirrored across All Mail, Important, and INBOX
        for (fid, rfid, rid) in [
            (&all_mail_id, "[Gmail]/All Mail", "[Gmail]/All Mail\x1f3160"),
            (&important_id, "[Gmail]/Important", "[Gmail]/Important\x1f351"),
            (&inbox_id, "INBOX", "INBOX\x1f2640"),
        ] {
            db.upsert_message(&UpsertMessage {
                account_id: acc.id.clone(),
                folder_id: fid.clone(),
                remote_id: rid.into(),
                remote_folder_id: rfid.into(),
                thread_id: "subj:invoice".into(),
                subject: "Invoice".into(),
                from_name: "Billing".into(),
                from_email: "billing@example.com".into(),
                to_addrs: "user@gmail.com".into(),
                cc_addrs: String::new(),
                received_at: 1_797_401_957,
                unread: false,
                starred: false,
                has_attachments: false,
                snippet: String::new(),
                body_html: None,
                body_text: None,
            })
            .unwrap();
        }

        // Second distinct email in the same thread (in INBOX only)
        db.upsert_message(&UpsertMessage {
            account_id: acc.id.clone(),
            folder_id: inbox_id.clone(),
            remote_id: "INBOX\x1f2641".into(),
            remote_folder_id: "INBOX".into(),
            thread_id: "subj:invoice".into(),
            subject: "Invoice".into(),
            from_name: "Billing".into(),
            from_email: "billing@example.com".into(),
            to_addrs: "user@gmail.com".into(),
            cc_addrs: String::new(),
            received_at: 1_797_402_000,
            unread: true,
            starred: false,
            has_attachments: false,
            snippet: String::new(),
            body_html: None,
            body_text: None,
        })
        .unwrap();

        let msgs = db.get_thread_messages(&acc.id, "subj:invoice").unwrap();
        assert_eq!(msgs.len(), 2);
        // Prefers the INBOX copy over All Mail / Important
        assert_eq!(msgs[0].remote_id, "INBOX\x1f2640");
        assert_eq!(msgs[0].folder_id, inbox_id);
        assert_eq!(msgs[1].remote_id, "INBOX\x1f2641");
    }

    #[test]
    fn repair_encoded_headers_decodes_cached_rfc2047_messages_and_contacts() {
        let db = Database::open_in_memory().unwrap();
        let acc = db
            .upsert_account(&Account {
                id: "acc-imap-repair".into(),
                provider: ProviderKind::Imap,
                email: "user@gmail.com".into(),
                display_name: "User".into(),
                color: "#0070f3".into(),
                remote_account_id: "user@gmail.com".into(),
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
        let inbox_id = db
            .upsert_folder(&UpsertFolder {
                account_id: acc.id.clone(),
                remote_id: "INBOX".into(),
                name: "INBOX".into(),
                role: "inbox".into(),
                sort_order: 1,
            })
            .unwrap();

        db.upsert_message(&UpsertMessage {
            account_id: acc.id.clone(),
            folder_id: inbox_id,
            remote_id: "INBOX\x1f42".into(),
            remote_folder_id: "INBOX".into(),
            thread_id: "subj:=?utf-8?q?16_aral=c4=b1k_tarihli_turknet_faturan=c4=b1z?=".into(),
            subject: "=?UTF-8?Q?16_Aral=C4=B1k_Tarihli_TurkNet_Faturan=C4=B1z?=".into(),
            from_name: "=?UTF-8?Q?TurkNet_M=C3=BC=C5=9Fteri_Hizmetleri?=".into(),
            from_email: "info@turknet.net.tr".into(),
            to_addrs: "user@gmail.com".into(),
            cc_addrs: String::new(),
            received_at: 1_798_500_000,
            unread: true,
            starred: false,
            has_attachments: false,
            snippet: String::new(),
            body_html: None,
            body_text: None,
        })
        .unwrap();

        db.upsert_contact(
            &ContactInput {
                id: None,
                account_id: Some(acc.id.clone()),
                name: "=?UTF-8?Q?TurkNet_M=C3=BC=C5=9Fteri_Hizmetleri?=".into(),
                email: "info@turknet.net.tr".into(),
                phone: String::new(),
                company: String::new(),
                notes: String::new(),
            },
            "auto",
            None,
        )
        .unwrap();

        {
            let conn = db.conn.lock().unwrap();
            Database::repair_encoded_headers(&conn).unwrap();
        }

        let msgs = db
            .get_thread_messages(&acc.id, "subj:16 aralık tarihli turknet faturanız")
            .unwrap();
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].subject, "16 Aralık Tarihli TurkNet Faturanız");
        assert_eq!(msgs[0].from_name, "TurkNet Müşteri Hizmetleri");

        let contacts = db.list_contacts(Some("Müşteri")).unwrap();
        assert_eq!(contacts.len(), 1);
        assert_eq!(contacts[0].name, "TurkNet Müşteri Hizmetleri");
    }

    #[test]
    fn upsert_message_checked_skips_unchanged_and_persists_folder_sync_tokens() {
        let dir = std::env::temp_dir().join(format!("courier-dirty-check-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Database::open(&dir.join("test.db")).unwrap();

        let acc = Account {
            id: "acc-dirty".into(),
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
        };
        db.upsert_account(&acc).unwrap();
        let inbox_id = db
            .upsert_folder(&UpsertFolder {
                account_id: acc.id.clone(),
                remote_id: "INBOX".into(),
                name: "INBOX".into(),
                role: "inbox".into(),
                sort_order: 0,
            })
            .unwrap();

        let base = UpsertMessage {
            account_id: acc.id.clone(),
            folder_id: inbox_id.clone(),
            remote_id: "INBOX\x1f10".into(),
            remote_folder_id: "INBOX".into(),
            thread_id: "subj:hello".into(),
            subject: "Hello".into(),
            from_name: "Alice".into(),
            from_email: "alice@example.com".into(),
            to_addrs: "user@example.com".into(),
            cc_addrs: String::new(),
            received_at: 1_798_500_000,
            unread: true,
            starred: false,
            has_attachments: false,
            snippet: "Initial snippet".into(),
            body_html: None,
            body_text: None,
        };

        let first = db.upsert_message_checked(&base).unwrap();
        assert!(first.is_new);
        assert!(first.changed);

        // Identical payload must report changed == false (no redundant write)
        let second = db.upsert_message_checked(&base).unwrap();
        assert!(!second.is_new);
        assert!(!second.changed);

        // Metadata-only update (unread flag) reports changed == true
        let mut read_msg = base.clone();
        read_msg.unread = false;
        let third = db.upsert_message_checked(&read_msg).unwrap();
        assert!(!third.is_new);
        assert!(third.changed);

        // Per-folder sync token round-trip
        assert_eq!(db.get_folder_sync_token(&acc.id, "INBOX").unwrap(), None);
        db.set_folder_sync_token(&acc.id, "INBOX", "v:Some(1)|n:Some(11)|e:1|m:42")
            .unwrap();
        assert_eq!(
            db.get_folder_sync_token(&acc.id, "INBOX")
                .unwrap()
                .as_deref(),
            Some("v:Some(1)|n:Some(11)|e:1|m:42")
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
