import { useEffect } from "react";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { api } from "@/lib/ipc";
import { useUiStore } from "@/store/uiStore";
import type {
  AccountUpdateRequest,
  AppSettings,
  BulkThreadAction,
  ContactInput,
  EwsConnectRequest,
  GoogleConnectRequest,
  ImapConnectRequest,
  LocalDraftInput,
  MailRuleInput,
  MicrosoftConnectRequest,
  PendingActionInfo,
  PendingActionKind,
  PendingActionResultEvent,
  ProviderCredentialsInput,
  SearchQuery,
  SendMailRequest,
  SettingsExportBundle,
  SyncStatus,
  ThreadRef,
  ThreadSummary,
  ZohoConnectRequest,
} from "@/types/courier";

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "dark",
  emailDarkMode: true,
  uiScale: 1,
  uiFontSize: 16,
  readingFontSize: 18,
  density: "default",
  threadedView: true,
  blockRemoteImages: true,
  notificationsMuted: false,
  closeToTray: true,
  undoSendSeconds: 5,
  syncIntervalSecs: 60,
  quickSyncIntervalSecs: 15,
  warnMissingAttachment: true,
  prefetchEmails: true,
};

export const queryKeys = {
  settings: ["settings"] as const,
  accounts: ["accounts"] as const,
  folders: (accountId?: string | null) =>
    ["folders", accountId ?? "all"] as const,
  threads: (params: {
    accountId?: string | null;
    folderId?: string | null;
    folderRole?: string | null;
    starredOnly?: boolean;
    limit?: number;
    offset?: number;
  }) => ["threads", params] as const,
  search: (req: SearchQuery) => ["search", req] as const,
  threadMessages: (accountId: string, threadId: string) =>
    ["threadMessages", accountId, threadId] as const,
  contacts: (query?: string | null) => ["contacts", query ?? ""] as const,
  trustedSenders: ["trustedSenders"] as const,
  syncStatus: ["syncStatus"] as const,
  outbox: ["outbox"] as const,
  snoozed: ["snoozed"] as const,
  scheduledSends: ["scheduledSends"] as const,
  mailRules: ["mailRules"] as const,
  providerCredentials: ["providerCredentials"] as const,
  pendingActions: ["pendingActions"] as const,
};

export function useSettings() {
  return useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => api.getSettings(),
    staleTime: 60_000,
  });
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (settings: AppSettings) => api.updateSettings(settings),
    onMutate: async (next) => {
      await qc.cancelQueries({ queryKey: queryKeys.settings });
      const prev = qc.getQueryData<AppSettings>(queryKeys.settings);
      qc.setQueryData(queryKeys.settings, next);
      return { prev };
    },
    onError: (_err, _next, ctx) => {
      if (ctx?.prev) {
        qc.setQueryData(queryKeys.settings, ctx.prev);
      }
    },
    onSuccess: (saved) => {
      qc.setQueryData(queryKeys.settings, saved);
    },
  });
}

export function useImportSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (bundle: SettingsExportBundle) => api.importSettings(bundle),
    onSuccess: (res) => {
      qc.setQueryData(queryKeys.settings, res.settings);
      void qc.invalidateQueries({ queryKey: queryKeys.trustedSenders });
      void qc.invalidateQueries({ queryKey: queryKeys.accounts });
      void qc.invalidateQueries({ queryKey: ["threads"] });
    },
  });
}

export function useAccounts() {
  return useQuery({
    queryKey: queryKeys.accounts,
    queryFn: () => api.listAccounts(),
    staleTime: 30_000,
  });
}

export function useUpdateAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: AccountUpdateRequest) => api.updateAccount(req),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts });
      void qc.invalidateQueries({ queryKey: ["threads"] });
    },
  });
}

export function useReorderAccounts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (accountIds: string[]) => api.reorderAccounts(accountIds),
    onSuccess: (updated) => {
      qc.setQueryData(queryKeys.accounts, updated);
    },
  });
}

export function useDeleteAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (accountId: string) => api.deleteAccount(accountId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
    },
  });
}

export function useProviderCredentialsStatus() {
  return useQuery({
    queryKey: queryKeys.providerCredentials,
    queryFn: () => api.getProviderCredentialsStatus(),
    staleTime: 30_000,
  });
}

export function useSaveProviderCredentials() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ProviderCredentialsInput) =>
      api.saveProviderCredentials(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.providerCredentials });
    },
  });
}

export function useConnectZohoAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: ZohoConnectRequest) => api.connectZohoAccount(req),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
    },
  });
}

export function useConnectGoogleAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: GoogleConnectRequest) => api.connectGoogleAccount(req),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
    },
  });
}

export function useConnectMicrosoftAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: MicrosoftConnectRequest) =>
      api.connectMicrosoftAccount(req),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
    },
  });
}

export function useConnectImapAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: ImapConnectRequest) => api.connectImapAccount(req),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
    },
  });
}

export function useConnectEwsAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: EwsConnectRequest) => api.connectEwsAccount(req),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
    },
  });
}

export function useFolders(accountId?: string | null) {
  return useQuery({
    queryKey: queryKeys.folders(accountId),
    queryFn: () => api.listFolders(accountId),
    staleTime: 15_000,
  });
}

export function useCreateFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, name }: { accountId: string; name: string }) =>
      api.createFolder(accountId, name),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["folders"] });
    },
  });
}

export function useRenameFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ folderId, newName }: { folderId: string; newName: string }) =>
      api.renameFolder(folderId, newName),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["folders"] });
    },
  });
}

export function useDeleteFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (folderId: string) => api.deleteFolder(folderId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["threads"] });
    },
  });
}

export function useThreads(params: {
  accountId?: string | null;
  folderId?: string | null;
  folderRole?: string | null;
  starredOnly?: boolean;
  limit?: number;
  offset?: number;
}) {
  return useQuery({
    queryKey: queryKeys.threads({
      accountId: params.accountId ?? null,
      folderId: params.folderId ?? null,
      folderRole: params.folderRole ?? null,
      starredOnly: params.starredOnly ?? false,
      limit: params.limit ?? 100,
      offset: params.offset ?? 0,
    }),
    queryFn: () => api.listThreads(params),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
}

export function useSearchThreads(req: SearchQuery, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.search(req),
    queryFn: () => api.searchThreads(req),
    enabled: enabled && req.query.trim().length > 0,
    staleTime: 10_000,
  });
}

export function useSearchRemoteMessages() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: SearchQuery) => api.searchRemoteMessages(req),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["search"] });
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["folders"] });
    },
  });
}

export function useThreadMessages(
  accountId: string | null,
  threadId: string | null,
) {
  return useQuery({
    queryKey: queryKeys.threadMessages(accountId ?? "", threadId ?? ""),
    queryFn: () => api.getThreadMessages(accountId!, threadId!),
    enabled: Boolean(accountId && threadId),
    staleTime: 15_000,
  });
}

export function useContacts(query?: string | null) {
  return useQuery({
    queryKey: queryKeys.contacts(query),
    queryFn: () => api.listContacts(query),
    staleTime: 30_000,
  });
}

export function useSaveContact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ContactInput) => api.saveContact(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["contacts"] });
    },
  });
}

export function useDeleteContact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (contactId: string) => api.deleteContact(contactId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["contacts"] });
    },
  });
}

export function useTrustedSenders() {
  return useQuery({
    queryKey: queryKeys.trustedSenders,
    queryFn: () => api.listTrustedSenders(),
    staleTime: 30_000,
  });
}

export function useAddTrustedSender() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (email: string) => api.addTrustedSender(email),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.trustedSenders });
    },
  });
}

export function useRemoveTrustedSender() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (email: string) => api.removeTrustedSender(email),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.trustedSenders });
    },
  });
}

export function useSyncStatus() {
  return useQuery({
    queryKey: queryKeys.syncStatus,
    queryFn: () => api.getSyncStatus(),
    refetchInterval: 30_000,
  });
}

export function useTriggerSync() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (accountId?: string | null) => api.triggerSync(accountId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: queryKeys.accounts });
    },
  });
}

function patchThreadListsByKeys(
  qc: ReturnType<typeof useQueryClient>,
  keys: Set<string>,
  updater: (t: ThreadSummary) => ThreadSummary | null,
) {
  const snapshots: Array<[QueryKey, ThreadSummary[] | undefined]> = [];

  for (const prefix of [["threads"], ["search"]] as const) {
    const entries = qc.getQueriesData<ThreadSummary[]>({ queryKey: prefix });
    for (const [key, list] of entries) {
      if (!list) continue;
      snapshots.push([key, list]);
      const next: ThreadSummary[] = [];
      for (const item of list) {
        if (keys.has(`${item.accountId}:${item.threadId}`)) {
          const updated = updater(item);
          if (updated) next.push(updated);
        } else {
          next.push(item);
        }
      }
      qc.setQueryData(key, next);
    }
  }

  return snapshots;
}

function patchThreadLists(
  qc: ReturnType<typeof useQueryClient>,
  accountId: string,
  threadId: string,
  updater: (t: ThreadSummary) => ThreadSummary | null,
) {
  return patchThreadListsByKeys(
    qc,
    new Set([`${accountId}:${threadId}`]),
    updater,
  );
}

export function useToggleUnread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: {
      accountId: string;
      threadId: string;
      unread: boolean;
    }) => api.setThreadUnread(vars.accountId, vars.threadId, vars.unread),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: ["threads"] });
      const snapshots = patchThreadLists(
        qc,
        vars.accountId,
        vars.threadId,
        (t) => ({ ...t, unread: vars.unread }),
      );
      return { snapshots };
    },
    onError: (_err, _vars, ctx) => {
      ctx?.snapshots.forEach(([key, data]) => qc.setQueryData(key, data));
    },
    onSettled: (_data, _err, vars) => {
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
      void qc.invalidateQueries({
        queryKey: queryKeys.threadMessages(vars.accountId, vars.threadId),
      });
    },
  });
}

export function useToggleStarred() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: {
      accountId: string;
      threadId: string;
      starred: boolean;
    }) => api.setThreadStarred(vars.accountId, vars.threadId, vars.starred),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: ["threads"] });
      const snapshots = patchThreadLists(
        qc,
        vars.accountId,
        vars.threadId,
        (t) => ({ ...t, starred: vars.starred }),
      );
      return { snapshots };
    },
    onError: (_err, _vars, ctx) => {
      ctx?.snapshots.forEach(([key, data]) => qc.setQueryData(key, data));
    },
    onSettled: (_data, _err, vars) => {
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({
        queryKey: queryKeys.threadMessages(vars.accountId, vars.threadId),
      });
    },
  });
}

export function useArchiveThread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { accountId: string; threadId: string }) =>
      api.archiveThread(vars.accountId, vars.threadId),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: ["threads"] });
      const snapshots = patchThreadLists(
        qc,
        vars.accountId,
        vars.threadId,
        () => null,
      );
      return { snapshots };
    },
    onError: (_err, _vars, ctx) => {
      ctx?.snapshots.forEach(([key, data]) => qc.setQueryData(key, data));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
    },
  });
}

export function useTrashThread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { accountId: string; threadId: string }) =>
      api.trashThread(vars.accountId, vars.threadId),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: ["threads"] });
      const snapshots = patchThreadLists(
        qc,
        vars.accountId,
        vars.threadId,
        () => null,
      );
      return { snapshots };
    },
    onError: (_err, _vars, ctx) => {
      ctx?.snapshots.forEach(([key, data]) => qc.setQueryData(key, data));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["search"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
    },
  });
}

export function useMoveThread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: {
      accountId: string;
      threadId: string;
      destFolderId: string;
    }) => api.moveThread(vars.accountId, vars.threadId, vars.destFolderId),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: ["threads"] });
      const key = `${vars.accountId}:${vars.threadId}`;
      const snapshots = patchThreadListsByKeys(qc, new Set([key]), () => null);
      return { snapshots };
    },
    onError: (_err, _vars, ctx) => {
      ctx?.snapshots.forEach(([key, data]) => qc.setQueryData(key, data));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["search"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
      void qc.invalidateQueries({ queryKey: ["threadMessages"] });
    },
  });
}

export function useMarkThreadSpam() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { accountId: string; threadId: string }) =>
      api.markThreadSpam(vars.accountId, vars.threadId),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: ["threads"] });
      const key = `${vars.accountId}:${vars.threadId}`;
      const snapshots = patchThreadListsByKeys(qc, new Set([key]), () => null);
      return { snapshots };
    },
    onError: (_err, _vars, ctx) => {
      ctx?.snapshots.forEach(([key, data]) => qc.setQueryData(key, data));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["search"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
    },
  });
}

export function useDeleteThreadPermanently() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { accountId: string; threadId: string }) =>
      api.deleteThreadPermanently(vars.accountId, vars.threadId),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: ["threads"] });
      const key = `${vars.accountId}:${vars.threadId}`;
      const snapshots = patchThreadListsByKeys(qc, new Set([key]), () => null);
      return { snapshots };
    },
    onError: (_err, _vars, ctx) => {
      ctx?.snapshots.forEach(([key, data]) => qc.setQueryData(key, data));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["search"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
    },
  });
}

export function useEmptyFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: {
      accountId?: string | null;
      folderId?: string | null;
      folderRole?: string | null;
    }) => api.emptyFolder(params),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["search"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
      void qc.invalidateQueries({ queryKey: ["threadMessages"] });
    },
  });
}

export function useBulkThreadAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { threads: ThreadRef[]; action: BulkThreadAction }) =>
      api.bulkThreadAction(vars.threads, vars.action),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: ["threads"] });
      const keys = new Set(
        vars.threads.map((t) => `${t.accountId}:${t.threadId}`),
      );
      const snapshots = patchThreadListsByKeys(qc, keys, (t) => {
        switch (vars.action) {
          case "archive":
          case "trash":
            return null;
          case "mark_read":
            return { ...t, unread: false };
          case "mark_unread":
            return { ...t, unread: true };
          case "star":
            return { ...t, starred: true };
          case "unstar":
            return { ...t, starred: false };
        }
      });
      return { snapshots };
    },
    onError: (_err, _vars, ctx) => {
      ctx?.snapshots.forEach(([key, data]) => qc.setQueryData(key, data));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
      void qc.invalidateQueries({ queryKey: ["threadMessages"] });
    },
  });
}

export function useLoadMoreMessages() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: {
      accountId?: string | null;
      folderId?: string | null;
      folderRole?: string | null;
    }) => api.loadMoreMessages(params),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
    },
  });
}

export function useOutbox() {
  return useQuery({
    queryKey: queryKeys.outbox,
    queryFn: () => api.listOutbox(),
    staleTime: 10_000,
  });
}

export function useDeleteOutboxItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (itemId: string) => api.deleteOutboxItem(itemId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.outbox });
    },
  });
}

export function useSnoozeThread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: {
      accountId: string;
      threadId: string;
      snoozeUntil: number;
    }) => api.snoozeThread(vars.accountId, vars.threadId, vars.snoozeUntil),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: queryKeys.snoozed });
      void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
    },
  });
}

export function useScheduleSend() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { req: SendMailRequest; sendAt: number }) =>
      api.scheduleSend(vars.req, vars.sendAt),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.scheduledSends });
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["folders"] });
    },
  });
}

export function useScheduledSends() {
  return useQuery({
    queryKey: queryKeys.scheduledSends,
    queryFn: () => api.listScheduledSends(),
    staleTime: 15_000,
  });
}

export function useCancelScheduledSend() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.cancelScheduledSend(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.scheduledSends });
    },
  });
}

export function useMailRules() {
  return useQuery({
    queryKey: queryKeys.mailRules,
    queryFn: () => api.listMailRules(),
    staleTime: 30_000,
  });
}

export function useSaveMailRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (rule: MailRuleInput) => api.saveMailRule(rule),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.mailRules });
    },
  });
}

export function useDeleteMailRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ruleId: string) => api.deleteMailRule(ruleId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.mailRules });
    },
  });
}

export function useSendMail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: SendMailRequest) => api.sendMail(req),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["threadMessages"] });
      void qc.invalidateQueries({ queryKey: queryKeys.outbox });
    },
  });
}

export function useSaveLocalDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: LocalDraftInput) => api.saveLocalDraft(input),
    onSuccess: (_data, variables) => {
      void qc.invalidateQueries({
        queryKey: ["threads"],
        predicate: (query) => {
          const params = query.queryKey[1] as
            | { folderRole?: string | null; folderId?: string | null }
            | undefined;
          if (!params) return true;
          return params.folderRole === "drafts" || Boolean(params.folderId);
        },
      });
      if (!variables.draftId) {
        void qc.invalidateQueries({ queryKey: ["folders"] });
      }
    },
  });
}

export function useDeleteLocalDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (draftId: string) => api.deleteLocalDraft(draftId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["folders"] });
      void qc.invalidateQueries({ queryKey: ["threadMessages"] });
    },
  });
}

export function useReadAttachmentFile() {
  return useMutation({
    mutationFn: (path: string) => api.readAttachmentFile(path),
  });
}

export function usePendingActions() {
  return useQuery({
    queryKey: queryKeys.pendingActions,
    queryFn: () => api.listPendingActions(),
    staleTime: Infinity,
  });
}

export function useSchedulePendingSend() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      req,
      delaySeconds,
    }: {
      req: SendMailRequest;
      delaySeconds: number;
    }) => api.schedulePendingSend(req, delaySeconds),
    onSuccess: (created) => {
      qc.setQueryData<PendingActionInfo[]>(queryKeys.pendingActions, (prev) => {
        const list = prev ?? [];
        if (list.some((a) => a.id === created.id)) return list;
        return [...list, created].sort((a, b) => a.expiresAtMs - b.expiresAtMs);
      });
    },
  });
}

export function useSchedulePendingThreadAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: {
      kind: Extract<PendingActionKind, "archive" | "trash">;
      label: string;
      threads: ThreadRef[];
      delaySeconds?: number;
    }) => api.schedulePendingThreadAction(params),
    onSuccess: (created) => {
      qc.setQueryData<PendingActionInfo[]>(queryKeys.pendingActions, (prev) => {
        const list = prev ?? [];
        if (list.some((a) => a.id === created.id)) return list;
        return [...list, created].sort((a, b) => a.expiresAtMs - b.expiresAtMs);
      });
    },
  });
}

export function useCancelPendingAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (actionId: string) => api.cancelPendingAction(actionId),
    onSuccess: (res, actionId) => {
      if (res.cancelled) {
        qc.setQueryData<PendingActionInfo[]>(
          queryKeys.pendingActions,
          (prev) => (prev ?? []).filter((a) => a.id !== actionId),
        );
      }
    },
  });
}

export function useTauriSyncEvents() {
  const qc = useQueryClient();

  useEffect(() => {
    let active = true;
    const unlisteners: UnlistenFn[] = [];

    async function subscribe() {
      const invalidateMailboxQueries = () => {
        void qc.invalidateQueries({ queryKey: ["threads"] });
        void qc.invalidateQueries({ queryKey: ["folders"] });
        void qc.invalidateQueries({ queryKey: ["search"] });
        void qc.invalidateQueries({ queryKey: queryKeys.accounts });
        void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
        void qc.invalidateQueries({ queryKey: ["threadMessages"] });
        void qc.invalidateQueries({ queryKey: queryKeys.scheduledSends });
        void qc.invalidateQueries({ queryKey: queryKeys.outbox });
      };

      try {
        const u1 = await listen("mail:synced", () => {
          invalidateMailboxQueries();
        });
        if (active) unlisteners.push(u1);
        else u1();

        const u2 = await listen<{
          accountId?: string;
          account_id?: string;
          threadId?: string;
          thread_id?: string;
        }>("mail:open-thread", (event) => {
          const payload = event.payload ?? {};
          const accountId = payload.accountId ?? payload.account_id;
          const threadId = payload.threadId ?? payload.thread_id;
          if (accountId && threadId) {
            const store = useUiStore.getState();
            store.setActiveView("mail");
            store.setSelectedThread({ accountId, threadId });
          }
        });
        if (active) unlisteners.push(u2);
        else u2();

        const u3 = await listen("ui:compose", () => {
          useUiStore.getState().openComposer({ mode: "new" });
        });
        if (active) unlisteners.push(u3);
        else u3();

        const u4 = await listen<SyncStatus>("sync:status", (event) => {
          if (event.payload) {
            const prev = qc.getQueryData<SyncStatus>(queryKeys.syncStatus);
            qc.setQueryData(queryKeys.syncStatus, event.payload);
            if (
              !event.payload.syncing &&
              (prev?.syncing ||
                prev?.lastSyncedAt !== event.payload.lastSyncedAt ||
                prev?.unreadTotal !== event.payload.unreadTotal)
            ) {
              invalidateMailboxQueries();
            }
          } else {
            void qc.invalidateQueries({ queryKey: queryKeys.syncStatus });
          }
        });
        if (active) unlisteners.push(u4);
        else u4();

        const u5 = await listen<AppSettings>("settings:updated", (event) => {
          if (event.payload) {
            qc.setQueryData(queryKeys.settings, event.payload);
          } else {
            void qc.invalidateQueries({ queryKey: queryKeys.settings });
          }
        });
        if (active) unlisteners.push(u5);
        else u5();

        const u6 = await listen<PendingActionInfo[]>(
          "pending:updated",
          (event) => {
            const nextList = event.payload ?? [];
            const prevList =
              qc.getQueryData<PendingActionInfo[]>(queryKeys.pendingActions) ??
              [];
            const nextIds = new Set(nextList.map((a) => a.id));
            // Keep threads of expired archive/trash actions hidden briefly while mail:synced refetches
            const expiredThreads: ThreadRef[] = [];
            for (const prev of prevList) {
              if (
                !nextIds.has(prev.id) &&
                (prev.kind === "archive" || prev.kind === "trash") &&
                Date.now() >= prev.expiresAtMs - 500
              ) {
                expiredThreads.push(...prev.threads);
              }
            }
            if (expiredThreads.length > 0) {
              useUiStore.getState().hideThreadsTemporarily(expiredThreads, 1500);
            }
            qc.setQueryData(queryKeys.pendingActions, nextList);
          },
        );
        if (active) unlisteners.push(u6);
        else u6();

        const u7 = await listen<PendingActionResultEvent>(
          "pending:completed",
          (event) => {
            const payload = event.payload;
            if (!payload) return;
            if (!payload.ok && payload.message) {
              useUiStore.getState().showToast(payload.message, "error");
            } else if (payload.ok && payload.message) {
              useUiStore.getState().showToast(payload.message, "success");
            }
          },
        );
        if (active) unlisteners.push(u7);
        else u7();

        // Drain any UI events queued while the WebView was cold-starting
        if (active) {
          const pending = await api.takePendingUiEvents().catch(() => null);
          if (pending && active) {
            const store = useUiStore.getState();
            if (pending.openThread) {
              store.setActiveView("mail");
              store.setSelectedThread(pending.openThread);
            }
            if (pending.openCompose) {
              store.openComposer({ mode: "new" });
            }
          }
        }
      } catch {
        // Running outside Tauri runtime (e.g. vite dev in browser)
      }
    }

    void subscribe();

    return () => {
      active = false;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [qc]);
}
