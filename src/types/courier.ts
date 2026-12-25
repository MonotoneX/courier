export type ProviderKind =
  | "zoho"
  | "google"
  | "microsoft365"
  | "exchange_ews"
  | "imap";

export interface Account {
  id: string;
  provider: ProviderKind;
  email: string;
  displayName: string;
  color: string;
  remoteAccountId: string;
  dc: string | null;
  providerConfig: string | null;
  syncWindowDays: number;
  notificationsEnabled: boolean;
  signature: string;
  groupName: string;
  sortOrder: number;
  lastSyncedAt: number | null;
  createdAt: number;
}

export interface Folder {
  id: string;
  accountId: string;
  remoteId: string;
  name: string;
  role: string;
  unreadCount: number;
  totalCount: number;
  sortOrder: number;
}

export interface ThreadSummary {
  threadId: string;
  accountId: string;
  accountEmail: string;
  accountColor: string;
  folderId: string;
  subject: string;
  snippet: string;
  fromName: string;
  fromEmail: string;
  lastMessageAt: number;
  messageCount: number;
  unread: boolean;
  starred: boolean;
  hasAttachments: boolean;
  highlight: string | null;
}

export interface AttachmentMeta {
  id: string;
  messageId: string;
  remoteId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  isInline: boolean;
}

export interface MessageDetail {
  id: string;
  accountId: string;
  folderId: string;
  remoteId: string;
  remoteFolderId: string;
  threadId: string;
  subject: string;
  fromName: string;
  fromEmail: string;
  toAddrs: string;
  ccAddrs: string;
  bccAddrs: string;
  receivedAt: number;
  unread: boolean;
  starred: boolean;
  hasAttachments: boolean;
  bodyHtml: string | null;
  bodyText: string | null;
  snippet: string;
  attachments: AttachmentMeta[];
}

export interface Contact {
  id: string;
  accountId: string | null;
  remoteId: string | null;
  name: string;
  email: string;
  phone: string;
  company: string;
  notes: string;
  source: string;
  updatedAt: number;
}

export interface ContactInput {
  id?: string | null;
  accountId?: string | null;
  name: string;
  email: string;
  phone: string;
  company: string;
  notes: string;
}

export interface OutboundAttachmentInput {
  filename: string;
  contentType: string;
  dataBase64: string;
}

export interface SendMailRequest {
  accountId: string;
  to: string;
  cc?: string | null;
  bcc?: string | null;
  subject: string;
  bodyHtml: string;
  bodyText?: string | null;
  inReplyTo?: string | null;
  isDraft: boolean;
  attachments: OutboundAttachmentInput[];
  draftId?: string | null;
  remoteDraftMessageId?: string | null;
  remoteDraftFolderId?: string | null;
}

export interface OutboxItem {
  id: string;
  accountId: string;
  to: string;
  subject: string;
  attempts: number;
  lastError: string | null;
  createdAt: number;
}

export interface SnoozedThread {
  accountId: string;
  threadId: string;
  originalFolderId: string;
  snoozeUntil: number;
  createdAt: number;
}

export interface ScheduledSendItem {
  id: string;
  accountId: string;
  to: string;
  subject: string;
  sendAt: number;
  createdAt: number;
}

export interface MailRule {
  id: string;
  accountId: string | null;
  name: string;
  enabled: boolean;
  matchFrom: string;
  matchTo: string;
  matchSubject: string;
  actionArchive: boolean;
  actionTrash: boolean;
  actionMarkRead: boolean;
  actionStar: boolean;
  actionMoveFolderId: string | null;
  createdAt: number;
}

export interface MailRuleInput {
  id?: string | null;
  accountId?: string | null;
  name: string;
  enabled: boolean;
  matchFrom: string;
  matchTo: string;
  matchSubject: string;
  actionArchive: boolean;
  actionTrash: boolean;
  actionMarkRead: boolean;
  actionStar: boolean;
  actionMoveFolderId?: string | null;
}

export interface SearchQuery {
  query: string;
  accountId?: string | null;
  folderId?: string | null;
  folderRole?: string | null;
  fuzzy: boolean;
  limit?: number | null;
}

export interface PendingUiEvents {
  openThread: { accountId: string; threadId: string } | null;
  openCompose: boolean;
}

export interface ProviderCredentialsInput {
  provider: ProviderKind;
  clientId: string;
  clientSecret: string;
}

export interface ProviderCredentialsStatus {
  provider: ProviderKind;
  configured: boolean;
  clientIdPreview: string | null;
}

export interface ZohoConnectRequest {
  dc: string;
  color?: string | null;
  selfClientCode?: string | null;
}

export interface GoogleConnectRequest {
  color?: string | null;
}

export interface MicrosoftConnectRequest {
  tenant?: string | null;
  color?: string | null;
}

export interface ImapProviderConfig {
  imapHost: string;
  imapPort: number;
  imapTls: "implicit" | "starttls" | "none";
  smtpHost: string;
  smtpPort: number;
  smtpTls: "implicit" | "starttls" | "none";
  username: string;
  acceptInvalidCerts: boolean;
  preset?: "yahoo" | "proton_bridge" | "custom" | null;
}

export interface ImapConnectRequest {
  email: string;
  displayName?: string | null;
  password: string;
  config: ImapProviderConfig;
  color?: string | null;
}

export interface EwsProviderConfig {
  endpointUrl: string;
  username: string;
  acceptInvalidCerts: boolean;
}

export interface EwsConnectRequest {
  email: string;
  displayName?: string | null;
  password: string;
  config: EwsProviderConfig;
  color?: string | null;
}

export interface AccountUpdateRequest {
  accountId: string;
  displayName?: string | null;
  color?: string | null;
  syncWindowDays?: number | null;
  notificationsEnabled?: boolean | null;
  signature?: string | null;
  groupName?: string | null;
  sortOrder?: number | null;
}

export interface AppSettings {
  theme: "dark" | "light" | "system";
  emailDarkMode: boolean;
  uiScale: number;
  uiFontSize: number;
  readingFontSize: number;
  density: "compact" | "default" | "comfortable";
  threadedView: boolean;
  blockRemoteImages: boolean;
  notificationsMuted: boolean;
  closeToTray: boolean;
  undoSendSeconds: number;
  syncIntervalSecs: number;
  quickSyncIntervalSecs: number;
  warnMissingAttachment: boolean;
  prefetchEmails: boolean;
}

export interface AttachmentPreviewData {
  filename: string;
  contentType: string;
  dataBase64: string;
  cachedPath: string;
}

export interface LocalAttachmentFile {
  filename: string;
  contentType: string;
  dataBase64: string;
  sizeBytes: number;
}

export interface SyncStatus {
  syncing: boolean;
  lastSyncedAt: number | null;
  lastError: string | null;
  unreadTotal: number;
}

export interface ThreadRef {
  accountId: string;
  threadId: string;
}

export type BulkThreadAction =
  | "archive"
  | "trash"
  | "mark_read"
  | "mark_unread"
  | "star"
  | "unstar";

export interface LocalDraftInput {
  draftId?: string | null;
  accountId: string;
  to: string;
  cc?: string | null;
  bcc?: string | null;
  subject: string;
  bodyHtml: string;
  bodyText?: string | null;
  inReplyTo?: string | null;
  attachments: LocalAttachmentFile[];
}

export interface LocalDraftRecord {
  draftId: string;
  accountId: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  inReplyTo: string | null;
  attachments: LocalAttachmentFile[];
  updatedAt: number;
}

export interface ExportedAccountSettings {
  email: string;
  provider: ProviderKind;
  displayName: string;
  color: string;
  syncWindowDays: number;
  notificationsEnabled: boolean;
  signature: string;
  groupName: string;
  sortOrder: number;
}

export interface SettingsExportBundle {
  version: number;
  exportedAt: number;
  settings: AppSettings;
  trustedSenders: string[];
  accounts: ExportedAccountSettings[];
}

export interface SettingsImportResult {
  settings: AppSettings;
  trustedSendersImported: number;
  accountsUpdated: number;
  accountsSkipped: number;
}

export type PendingActionKind = "send" | "archive" | "trash";

export interface PendingActionInfo {
  id: string;
  kind: PendingActionKind;
  label: string;
  threads: ThreadRef[];
  expiresAtMs: number;
  totalSeconds: number;
  accountId: string | null;
  to: string | null;
  subject: string | null;
}

export interface PendingActionResultEvent {
  id: string;
  kind: PendingActionKind;
  ok: boolean;
  message: string;
}

export interface CancelPendingActionResult {
  cancelled: boolean;
  sendRequest: SendMailRequest | null;
}
