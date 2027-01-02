import { invoke } from "@tauri-apps/api/core";
import type {
  Account,
  AccountUpdateRequest,
  AppSettings,
  AttachmentPreviewData,
  BulkThreadAction,
  CancelPendingActionResult,
  Contact,
  ContactInput,
  EwsConnectRequest,
  Folder,
  GoogleConnectRequest,
  ImapConnectRequest,
  LocalAttachmentFile,
  LocalDraftInput,
  LocalDraftRecord,
  MailRule,
  MailRuleInput,
  MessageDetail,
  MicrosoftConnectRequest,
  OutboxItem,
  PendingActionInfo,
  PendingActionKind,
  PendingUiEvents,
  ScheduledSendItem,
  SnoozedThread,
  ProviderCredentialsInput,
  ProviderCredentialsStatus,
  SearchQuery,
  SendMailRequest,
  SettingsExportBundle,
  SettingsImportResult,
  SyncStatus,
  ThreadRef,
  ThreadSummary,
  ZohoConnectRequest,
} from "@/types/courier";

export const api = {
  // Settings
  getSettings: () => invoke<AppSettings>("get_settings"),
  updateSettings: (settings: AppSettings) =>
    invoke<AppSettings>("update_settings", { settings }),
  exportSettings: () => invoke<SettingsExportBundle>("export_settings"),
  importSettings: (bundle: SettingsExportBundle) =>
    invoke<SettingsImportResult>("import_settings", { bundle }),

  // Accounts & OAuth
  listAccounts: () => invoke<Account[]>("list_accounts"),
  updateAccount: (req: AccountUpdateRequest) =>
    invoke<Account>("update_account", { req }),
  reorderAccounts: (accountIds: string[]) =>
    invoke<Account[]>("reorder_accounts", { accountIds }),
  deleteAccount: (accountId: string) =>
    invoke<void>("delete_account", { accountId }),
  getProviderCredentialsStatus: () =>
    invoke<ProviderCredentialsStatus[]>("get_provider_credentials_status"),
  saveProviderCredentials: (input: ProviderCredentialsInput) =>
    invoke<ProviderCredentialsStatus>("save_provider_credentials", { input }),
  connectZohoAccount: (req: ZohoConnectRequest) =>
    invoke<Account>("connect_zoho_account", { req }),
  connectGoogleAccount: (req: GoogleConnectRequest) =>
    invoke<Account>("connect_google_account", { req }),
  connectMicrosoftAccount: (req: MicrosoftConnectRequest) =>
    invoke<Account>("connect_microsoft_account", { req }),
  connectImapAccount: (req: ImapConnectRequest) =>
    invoke<Account>("connect_imap_account", { req }),
  connectEwsAccount: (req: EwsConnectRequest) =>
    invoke<Account>("connect_ews_account", { req }),

  // Sync
  getSyncStatus: () => invoke<SyncStatus>("get_sync_status"),
  triggerSync: (accountId?: string | null) =>
    invoke<void>("trigger_sync", { accountId: accountId ?? null }),

  // Folders & Threads
  listFolders: (accountId?: string | null) =>
    invoke<Folder[]>("list_folders", { accountId: accountId ?? null }),
  createFolder: (accountId: string, name: string) =>
    invoke<Folder>("create_folder", { accountId, name }),
  renameFolder: (folderId: string, newName: string) =>
    invoke<Folder>("rename_folder", { folderId, newName }),
  deleteFolder: (folderId: string) =>
    invoke<void>("delete_folder", { folderId }),
  listThreads: (params: {
    accountId?: string | null;
    folderId?: string | null;
    folderRole?: string | null;
    starredOnly?: boolean;
    limit?: number;
    offset?: number;
  }) =>
    invoke<ThreadSummary[]>("list_threads", {
      accountId: params.accountId ?? null,
      folderId: params.folderId ?? null,
      folderRole: params.folderRole ?? null,
      starredOnly: params.starredOnly ?? false,
      limit: params.limit ?? 100,
      offset: params.offset ?? 0,
    }),
  loadMoreMessages: (params: {
    accountId?: string | null;
    folderId?: string | null;
    folderRole?: string | null;
  }) =>
    invoke<number>("load_more_messages", {
      accountId: params.accountId ?? null,
      folderId: params.folderId ?? null,
      folderRole: params.folderRole ?? null,
    }),
  searchThreads: (req: SearchQuery) =>
    invoke<ThreadSummary[]>("search_threads", { req }),
  searchRemoteMessages: (req: SearchQuery) =>
    invoke<number>("search_remote_messages", { req }),
  getThreadMessages: (accountId: string, threadId: string) =>
    invoke<MessageDetail[]>("get_thread_messages", { accountId, threadId }),
  setThreadUnread: (accountId: string, threadId: string, unread: boolean) =>
    invoke<void>("set_thread_unread", { accountId, threadId, unread }),
  setThreadStarred: (accountId: string, threadId: string, starred: boolean) =>
    invoke<void>("set_thread_starred", { accountId, threadId, starred }),
  archiveThread: (accountId: string, threadId: string) =>
    invoke<void>("archive_thread", { accountId, threadId }),
  moveThread: (accountId: string, threadId: string, destFolderId: string) =>
    invoke<void>("move_thread", { accountId, threadId, destFolderId }),
  markThreadSpam: (accountId: string, threadId: string) =>
    invoke<void>("mark_thread_spam", { accountId, threadId }),
  deleteThreadPermanently: (accountId: string, threadId: string) =>
    invoke<void>("delete_thread_permanently", { accountId, threadId }),
  emptyFolder: (params: {
    accountId?: string | null;
    folderId?: string | null;
    folderRole?: string | null;
  }) =>
    invoke<number>("empty_folder", {
      accountId: params.accountId ?? null,
      folderId: params.folderId ?? null,
      folderRole: params.folderRole ?? null,
    }),
  trashThread: (accountId: string, threadId: string) =>
    invoke<void>("trash_thread", { accountId, threadId }),
  bulkThreadAction: (threads: ThreadRef[], action: BulkThreadAction) =>
    invoke<number>("bulk_thread_action", { threads, action }),
  sendMail: (req: SendMailRequest) => invoke<void>("send_mail", { req }),
  listOutbox: () => invoke<OutboxItem[]>("list_outbox"),
  deleteOutboxItem: (itemId: string) =>
    invoke<void>("delete_outbox_item", { itemId }),
  snoozeThread: (accountId: string, threadId: string, snoozeUntil: number) =>
    invoke<void>("snooze_thread", { accountId, threadId, snoozeUntil }),
  listSnoozedThreads: () => invoke<SnoozedThread[]>("list_snoozed_threads"),
  unsnoozeThread: (accountId: string, threadId: string) =>
    invoke<void>("unsnooze_thread", { accountId, threadId }),
  scheduleSend: (req: SendMailRequest, sendAt: number) =>
    invoke<ScheduledSendItem>("schedule_send", { req, sendAt }),
  listScheduledSends: () =>
    invoke<ScheduledSendItem[]>("list_scheduled_sends"),
  cancelScheduledSend: (id: string) =>
    invoke<void>("cancel_scheduled_send", { id }),
  listMailRules: () => invoke<MailRule[]>("list_mail_rules"),
  saveMailRule: (rule: MailRuleInput) =>
    invoke<MailRule>("save_mail_rule", { rule }),
  deleteMailRule: (ruleId: string) =>
    invoke<void>("delete_mail_rule", { ruleId }),
  saveLocalDraft: (input: LocalDraftInput) =>
    invoke<LocalDraftRecord>("save_local_draft", { input }),
  getLocalDraft: (draftId: string) =>
    invoke<LocalDraftRecord | null>("get_local_draft", { draftId }),
  deleteLocalDraft: (draftId: string) =>
    invoke<void>("delete_local_draft", { draftId }),
  downloadAttachment: (
    accountId: string,
    remoteFolderId: string,
    remoteMessageId: string,
    remoteAttachmentId: string,
    filename: string,
  ) =>
    invoke<string>("download_attachment", {
      accountId,
      remoteFolderId,
      remoteMessageId,
      remoteAttachmentId,
      filename,
    }),
  getAttachmentPreview: (
    accountId: string,
    remoteFolderId: string,
    remoteMessageId: string,
    remoteAttachmentId: string,
    filename: string,
  ) =>
    invoke<AttachmentPreviewData>("get_attachment_preview", {
      accountId,
      remoteFolderId,
      remoteMessageId,
      remoteAttachmentId,
      filename,
    }),
  readAttachmentFile: (path: string) =>
    invoke<LocalAttachmentFile>("read_attachment_file", { path }),

  // Contacts
  listContacts: (query?: string | null) =>
    invoke<Contact[]>("list_contacts", { query: query ?? null }),
  saveContact: (input: ContactInput) =>
    invoke<Contact>("save_contact", { input }),
  deleteContact: (contactId: string) =>
    invoke<void>("delete_contact", { contactId }),

  // Privacy (Trusted Senders)
  listTrustedSenders: () => invoke<string[]>("list_trusted_senders"),
  addTrustedSender: (email: string) =>
    invoke<void>("add_trusted_sender", { email }),
  removeTrustedSender: (email: string) =>
    invoke<void>("remove_trusted_sender", { email }),
  openExternalUrl: (url: string) => invoke<void>("open_external_url", { url }),

  // Pending cold-start UI events (tray Compose / notification click)
  takePendingUiEvents: () => invoke<PendingUiEvents>("take_pending_ui_events"),

  // Backend-owned undo timers (survive WebView destroy-on-close)
  listPendingActions: () => invoke<PendingActionInfo[]>("list_pending_actions"),
  schedulePendingSend: (req: SendMailRequest, delaySeconds: number) =>
    invoke<PendingActionInfo>("schedule_pending_send", { req, delaySeconds }),
  schedulePendingThreadAction: (params: {
    kind: Extract<PendingActionKind, "archive" | "trash">;
    label: string;
    threads: ThreadRef[];
    delaySeconds?: number;
  }) =>
    invoke<PendingActionInfo>("schedule_pending_thread_action", {
      kind: params.kind,
      label: params.label,
      threads: params.threads,
      delaySeconds: params.delaySeconds ?? 5,
    }),
  cancelPendingAction: (actionId: string) =>
    invoke<CancelPendingActionResult>("cancel_pending_action", { actionId }),
};
