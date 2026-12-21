import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, X } from "lucide-react";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "warning" | "danger";
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  tone = "warning",
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog.Root open={open} onOpenChange={(isOpen) => !isOpen && onCancel()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[min(26rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border border-border-strong bg-bg shadow-2xl focus:outline-none">
          <div className="flex items-start justify-between gap-3 border-b border-border bg-surface px-4 py-3">
            <div className="flex items-center gap-2.5">
              <div
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${
                  tone === "danger"
                    ? "border-danger/30 bg-danger/10 text-danger"
                    : "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                }`}
              >
                <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              </div>
              <Dialog.Title className="text-sm font-semibold tracking-tight text-fg">
                {title}
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close dialog"
                className="rounded-md p-1 text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          <div className="px-4 py-4">
            <Dialog.Description className="text-xs leading-relaxed text-fg-muted">
              {description}
            </Dialog.Description>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border bg-surface px-4 py-3">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md border border-border bg-bg px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-border-strong hover:bg-surface-2"
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-90 ${
                tone === "danger"
                  ? "bg-danger text-white"
                  : "bg-fg text-bg"
              }`}
            >
              {confirmLabel}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
