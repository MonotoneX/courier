import { useEffect, useState } from "react";
import {
  AlertCircle,
  Clock,
  Mail,
  RotateCcw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import {
  useAccounts,
  useCancelPendingAction,
  useCancelScheduledSend,
  useDeleteOutboxItem,
  useOutbox,
  usePendingActions,
  useScheduledSends,
  useThreads,
} from "@/lib/queries";
import { decodeHtmlEntities, formatFullDate, formatShortDate } from "@/lib/format";
import { useUiStore } from "@/store/uiStore";
import type { PendingActionInfo } from "@/types/courier";

export function OutboxView() {
  const { data: accounts = [] } = useAccounts();
  const { data: pendingActions = [] } = usePendingActions();
  const { data: scheduledSends = [], isLoading: loadingScheduled } =
    useScheduledSends();
  const { data: outboxItems = [], isLoading: loadingOutbox } = useOutbox();
  const { data: remoteOutboxThreads = [], isLoading: loadingRemoteOutbox } =
    useThreads({
      folderRole: "outbox",
      limit: 100,
      offset: 0,
    });

  const cancelPendingAction = useCancelPendingAction();
  const cancelScheduledSend = useCancelScheduledSend();
  const deleteOutboxItem = useDeleteOutboxItem();
  const openComposer = useUiStore((s) => s.openComposer);
  const openThreadTab = useUiStore((s) => s.openThreadTab);
  const showToast = useUiStore((s) => s.showToast);

  const pendingSends = pendingActions.filter((a) => a.kind === "send");
  const [, setTick] = useState(0);

  useEffect(() => {
    if (pendingSends.length === 0) return;
    const interval = window.setInterval(() => setTick((t) => t + 1), 200);
    return () => window.clearInterval(interval);
  }, [pendingSends.length]);

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const totalCount =
    pendingSends.length +
    scheduledSends.length +
    outboxItems.length +
    remoteOutboxThreads.length;
  const isLoading = loadingScheduled || loadingOutbox || loadingRemoteOutbox;

  const handleUndoPendingSend = (action: PendingActionInfo) => {
    cancelPendingAction.mutate(action.id, {
      onSuccess: (res) => {
        if (!res.cancelled) return;
        if (res.sendRequest) {
          const req = res.sendRequest;
          openComposer({
            mode: req.draftId ? "draft" : "new",
            accountId: req.accountId,
            to: req.to,
            cc: req.cc ?? "",
            bcc: req.bcc ?? "",
            subject: req.subject,
            inReplyTo: req.inReplyTo ?? null,
            initialBodyHtml: req.bodyHtml,
            initialAttachments: req.attachments.map((a) => ({
              filename: a.filename,
              contentType: a.contentType,
              dataBase64: a.dataBase64,
              sizeBytes: Math.floor((a.dataBase64.length * 3) / 4),
            })),
            draftId: req.draftId ?? null,
            remoteDraftMessageId: req.remoteDraftMessageId ?? null,
            remoteDraftFolderId: req.remoteDraftFolderId ?? null,
          });
          showToast("Sending cancelled");
        }
      },
      onError: (err) => {
        showToast(err instanceof Error ? err.message : String(err), "error");
      },
    });
  };

  const handleCancelScheduled = (id: string) => {
    cancelScheduledSend.mutate(id, {
      onSuccess: () => showToast("Scheduled email cancelled"),
      onError: (err) =>
        showToast(
          err instanceof Error ? err.message : "Failed to cancel scheduled send",
          "error",
        ),
    });
  };

  const handleDeleteOutbox = (itemId: string) => {
    deleteOutboxItem.mutate(itemId, {
      onSuccess: () => showToast("Removed from outbox"),
      onError: (err) =>
        showToast(
          err instanceof Error ? err.message : "Failed to remove outbox item",
          "error",
        ),
    });
  };

  return (
    <section
      aria-label="Outbox"
      className="flex h-full min-w-0 flex-1 flex-col bg-bg"
    >
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-border px-5">
        <div className="flex items-center gap-2.5">
          <h1 className="text-sm font-semibold tracking-tight text-fg">
            Outbox
          </h1>
          <span className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs tabular-nums text-fg-muted">
            {totalCount}
          </span>
        </div>
        <span className="text-xs text-fg-muted">
          Scheduled emails and messages being sent
        </span>
      </header>

      <div className="scroll-pane flex-1 overflow-y-auto px-5 py-5">
        {isLoading && totalCount === 0 ? (
          <div className="py-12 text-center text-xs text-fg-muted">
            Loading outbox...
          </div>
        ) : totalCount === 0 ? (
          <div className="mx-auto mt-16 flex max-w-sm flex-col items-center text-center">
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-surface text-fg-muted">
              <Send className="h-4 w-4" aria-hidden="true" />
            </div>
            <p className="text-sm font-medium text-fg">Outbox is empty</p>
            <p className="mt-1 text-xs leading-relaxed text-fg-muted">
              Emails scheduled to send later, messages in their undo-send
              window, and offline retries will appear here.
            </p>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-6">
            {/* Currently sending (undo-send countdown) */}
            {pendingSends.length > 0 && (
              <div>
                <h2 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-fg-muted">
                  <Send className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                  Sending Now ({pendingSends.length})
                </h2>
                <div className="space-y-2">
                  {pendingSends.map((action) => {
                    const acc = action.accountId
                      ? accountById.get(action.accountId)
                      : undefined;
                    const remaining = Math.max(
                      0,
                      Math.ceil((action.expiresAtMs - Date.now()) / 1000),
                    );
                    return (
                      <div
                        key={action.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-strong bg-surface px-4 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            {acc && (
                              <span
                                aria-hidden="true"
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ backgroundColor: acc.color || "#0070f3" }}
                              />
                            )}
                            <span className="truncate text-sm font-medium text-fg">
                              {action.subject?.trim() || "(No subject)"}
                            </span>
                            <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-accent">
                              Sending in {remaining}s
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-fg-muted">
                            <span className="truncate">
                              To: {action.to || "(No recipient)"}
                            </span>
                            {acc && (
                              <span className="truncate font-mono text-fg-muted/80">
                                From: {acc.email}
                              </span>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleUndoPendingSend(action)}
                          disabled={cancelPendingAction.isPending}
                          className="flex shrink-0 items-center gap-1.5 rounded-md bg-fg px-3 py-1.5 text-xs font-semibold text-bg transition-opacity hover:opacity-90 disabled:opacity-60"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          Undo
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Scheduled sends */}
            {scheduledSends.length > 0 && (
              <div>
                <h2 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-fg-muted">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  Scheduled ({scheduledSends.length})
                </h2>
                <div className="space-y-2">
                  {scheduledSends.map((item) => {
                    const acc = accountById.get(item.accountId);
                    return (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            {acc && (
                              <span
                                aria-hidden="true"
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ backgroundColor: acc.color || "#0070f3" }}
                              />
                            )}
                            <span className="truncate text-sm font-medium text-fg">
                              {item.subject.trim() || "(No subject)"}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-fg-muted">
                            <span className="truncate">To: {item.to}</span>
                            {acc && (
                              <span className="truncate font-mono text-fg-muted/80">
                                From: {acc.email}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex items-center gap-1.5 text-xs text-accent">
                            <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span>Scheduled for {formatFullDate(item.sendAt)}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCancelScheduled(item.id)}
                          disabled={cancelScheduledSend.isPending}
                          className="flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:border-danger/60 hover:text-danger disabled:opacity-50"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                          Cancel
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Server-side scheduled / outbox messages (e.g. Gmail Scheduled, Exchange/Zoho Outbox) */}
            {remoteOutboxThreads.length > 0 && (
              <div>
                <h2 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-fg-muted">
                  <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                  Server Scheduled / Outbox ({remoteOutboxThreads.length})
                </h2>
                <div className="space-y-2">
                  {remoteOutboxThreads.map((thread) => {
                    const subject =
                      decodeHtmlEntities(thread.subject).trim() ||
                      "(No subject)";
                    const snippet = decodeHtmlEntities(thread.snippet).trim();
                    return (
                      <button
                        key={`${thread.accountId}:${thread.threadId}`}
                        type="button"
                        onClick={() =>
                          openThreadTab({
                            accountId: thread.accountId,
                            threadId: thread.threadId,
                            title: subject,
                          })
                        }
                        className="flex w-full flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-left transition-colors hover:border-border-strong hover:bg-surface-2/60"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              aria-hidden="true"
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{
                                backgroundColor:
                                  thread.accountColor || "#0070f3",
                              }}
                            />
                            <span className="truncate text-sm font-medium text-fg">
                              {subject}
                            </span>
                          </div>
                          {snippet && (
                            <p className="mt-1 truncate text-xs text-fg-muted">
                              {snippet}
                            </p>
                          )}
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-fg-muted">
                            <span className="truncate font-mono text-fg-muted/80">
                              {thread.accountEmail}
                            </span>
                            {thread.lastMessageAt > 0 && (
                              <span className="flex items-center gap-1 text-accent">
                                <Clock
                                  className="h-3 w-3 shrink-0"
                                  aria-hidden="true"
                                />
                                {formatFullDate(thread.lastMessageAt)}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Offline / retrying outbox queue */}
            {outboxItems.length > 0 && (
              <div>
                <h2 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-fg-muted">
                  <AlertCircle className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                  Queued / Retrying ({outboxItems.length})
                </h2>
                <div className="space-y-2">
                  {outboxItems.map((item) => {
                    const acc = accountById.get(item.accountId);
                    return (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            {acc && (
                              <span
                                aria-hidden="true"
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ backgroundColor: acc.color || "#0070f3" }}
                              />
                            )}
                            <span className="truncate text-sm font-medium text-fg">
                              {item.subject.trim() || "(No subject)"}
                            </span>
                            <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs tabular-nums text-fg-muted">
                              Attempt {item.attempts}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-fg-muted">
                            <span className="truncate">To: {item.to}</span>
                            <span>Queued {formatShortDate(item.createdAt)}</span>
                          </div>
                          {item.lastError && (
                            <p className="mt-1 truncate text-xs text-danger">
                              {item.lastError}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteOutbox(item.id)}
                          disabled={deleteOutboxItem.isPending}
                          className="flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:border-danger/60 hover:text-danger disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Delete
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
