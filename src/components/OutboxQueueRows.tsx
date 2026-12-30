import { useEffect, useState } from "react";
import { AlertCircle, Clock, RotateCcw, Send, Trash2, X } from "lucide-react";
import {
  useAccounts,
  useCancelPendingAction,
  useCancelScheduledSend,
  useDeleteOutboxItem,
  useOutbox,
  usePendingActions,
  useScheduledSends,
} from "@/lib/queries";
import { formatFullDate, formatShortDate } from "@/lib/format";
import { useUiStore } from "@/store/uiStore";
import type { PendingActionInfo } from "@/types/courier";

interface OutboxQueueRowsProps {
  accountId: string | null;
  showAccountStripe: boolean;
}

export function OutboxQueueRows({
  accountId,
  showAccountStripe,
}: OutboxQueueRowsProps) {
  const { data: accounts = [] } = useAccounts();
  const { data: pendingActions = [] } = usePendingActions();
  const { data: scheduledSends = [] } = useScheduledSends();
  const { data: outboxItems = [] } = useOutbox();

  const cancelPendingAction = useCancelPendingAction();
  const cancelScheduledSend = useCancelScheduledSend();
  const deleteOutboxItem = useDeleteOutboxItem();
  const openComposer = useUiStore((s) => s.openComposer);
  const showToast = useUiStore((s) => s.showToast);

  const pendingSends = pendingActions.filter(
    (a) => a.kind === "send" && (!accountId || a.accountId === accountId),
  );
  const filteredScheduled = accountId
    ? scheduledSends.filter((s) => s.accountId === accountId)
    : scheduledSends;
  const filteredOutbox = accountId
    ? outboxItems.filter((o) => o.accountId === accountId)
    : outboxItems;

  const [, setTick] = useState(0);

  useEffect(() => {
    if (pendingSends.length === 0) return;
    const interval = window.setInterval(() => setTick((t) => t + 1), 200);
    return () => window.clearInterval(interval);
  }, [pendingSends.length]);

  if (
    pendingSends.length === 0 &&
    filteredScheduled.length === 0 &&
    filteredOutbox.length === 0
  ) {
    return null;
  }

  const accountById = new Map(accounts.map((a) => [a.id, a]));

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
    <div>
      {/* Currently sending (undo-send countdown) */}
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
            className="relative flex flex-col gap-1 border-b border-border bg-surface/50 px-3.5 py-2.5"
          >
            {showAccountStripe && acc && (
              <span
                className="absolute inset-y-2 left-0 w-0.5 rounded-r opacity-75"
                style={{ backgroundColor: acc.color || "#0070f3" }}
                title={acc.email}
              />
            )}
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <Send
                  className="h-3.5 w-3.5 shrink-0 text-accent"
                  aria-hidden="true"
                />
                <span className="truncate text-sm font-semibold text-fg">
                  {action.to || "(No recipient)"}
                </span>
              </div>
              <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-accent">
                {remaining}s
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs font-medium text-fg">
                {action.subject?.trim() || "(No subject)"}
              </span>
              <button
                type="button"
                onClick={() => handleUndoPendingSend(action)}
                disabled={cancelPendingAction.isPending}
                className="flex shrink-0 items-center gap-1 rounded bg-fg px-2 py-0.5 text-xs font-semibold text-bg transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Undo
              </button>
            </div>
          </div>
        );
      })}

      {/* Local scheduled sends */}
      {filteredScheduled.map((item) => {
        const acc = accountById.get(item.accountId);
        return (
          <div
            key={item.id}
            className="relative flex flex-col gap-1 border-b border-border bg-bg px-3.5 py-2.5 hover:bg-surface"
          >
            {showAccountStripe && acc && (
              <span
                className="absolute inset-y-2 left-0 w-0.5 rounded-r opacity-75"
                style={{ backgroundColor: acc.color || "#0070f3" }}
                title={acc.email}
              />
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-sm font-medium text-fg/90">
                To: {item.to}
              </span>
              <button
                type="button"
                onClick={() => handleCancelScheduled(item.id)}
                disabled={cancelScheduledSend.isPending}
                title="Cancel scheduled send"
                className="flex shrink-0 items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 text-xs font-medium text-fg-muted transition-colors hover:border-danger/60 hover:text-danger disabled:opacity-50"
              >
                <X className="h-3 w-3" aria-hidden="true" />
                Cancel
              </button>
            </div>
            <div className="truncate text-xs font-medium text-fg">
              {item.subject.trim() || "(No subject)"}
            </div>
            <div className="flex items-center gap-1 text-xs text-accent">
              <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">
                Scheduled for {formatFullDate(item.sendAt)}
              </span>
            </div>
          </div>
        );
      })}

      {/* Offline / retrying outbox queue */}
      {filteredOutbox.map((item) => {
        const acc = accountById.get(item.accountId);
        return (
          <div
            key={item.id}
            className="relative flex flex-col gap-1 border-b border-border bg-bg px-3.5 py-2.5 hover:bg-surface"
          >
            {showAccountStripe && acc && (
              <span
                className="absolute inset-y-2 left-0 w-0.5 rounded-r opacity-75"
                style={{ backgroundColor: acc.color || "#0070f3" }}
                title={acc.email}
              />
            )}
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <AlertCircle
                  className="h-3.5 w-3.5 shrink-0 text-amber-500"
                  aria-hidden="true"
                />
                <span className="truncate text-sm font-medium text-fg/90">
                  To: {item.to}
                </span>
              </div>
              <button
                type="button"
                onClick={() => handleDeleteOutbox(item.id)}
                disabled={deleteOutboxItem.isPending}
                title="Remove from outbox"
                className="flex shrink-0 items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 text-xs font-medium text-fg-muted transition-colors hover:border-danger/60 hover:text-danger disabled:opacity-50"
              >
                <Trash2 className="h-3 w-3" aria-hidden="true" />
                Delete
              </button>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs font-medium text-fg">
                {item.subject.trim() || "(No subject)"}
              </span>
              <span className="shrink-0 font-mono text-xs tabular-nums text-fg-muted">
                {formatShortDate(item.createdAt)} · #{item.attempts}
              </span>
            </div>
            {item.lastError && (
              <p className="truncate text-xs text-danger">{item.lastError}</p>
            )}
          </div>
        );
      })}
    </div>
  );
}
