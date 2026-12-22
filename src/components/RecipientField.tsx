import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from "react";
import { GripVertical, X } from "lucide-react";
import { parseEmailAddress } from "@/lib/format";
import type { Contact } from "@/types/courier";

export type RecipientFieldId = "to" | "cc" | "bcc";

export interface RecipientChip {
  raw: string;
  name: string;
  email: string;
  valid: boolean;
}

export interface DraggedRecipientPayload {
  sourceField: RecipientFieldId;
  index: number;
  raw: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const RECIPIENT_MIME = "application/x-courier-recipient";

/**
 * Splits a comma/semicolon/newline-separated address header while preserving
 * quoted display names like `"Doe, John" <john@example.com>`.
 */
export function splitAddressTokens(raw: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inQuotes = false;
  let angleDepth = 0;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"' && raw[i - 1] !== "\\") {
      inQuotes = !inQuotes;
      current += ch;
    } else if (!inQuotes && ch === "<") {
      angleDepth += 1;
      current += ch;
    } else if (!inQuotes && ch === ">" && angleDepth > 0) {
      angleDepth -= 1;
      current += ch;
    } else if (
      !inQuotes &&
      angleDepth === 0 &&
      (ch === "," || ch === ";" || ch === "\n" || ch === "\r")
    ) {
      const trimmed = current.trim();
      if (trimmed) tokens.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }
  const tail = current.trim();
  if (tail) tokens.push(tail);
  return tokens;
}

export function parseRecipientChip(token: string): RecipientChip {
  const parsed = parseEmailAddress(token);
  const email = parsed.email.trim();
  const name = parsed.name.trim();
  const valid = EMAIL_RE.test(email);
  const formattedName =
    name && /[,;"]/.test(name) ? `"${name.replace(/"/g, "")}"` : name;
  const raw = formattedName ? `${formattedName} <${email}>` : email;
  return { raw, name, email, valid };
}

export function parseRecipientList(value: string): RecipientChip[] {
  return splitAddressTokens(value)
    .map(parseRecipientChip)
    .filter((chip) => chip.email.length > 0);
}

export function formatRecipientList(chips: RecipientChip[]): string {
  return chips.map((c) => c.raw).join(", ");
}

export function mergeRecipientsUnique(
  existing: RecipientChip[],
  incoming: RecipientChip[],
): RecipientChip[] {
  const seen = new Set(existing.map((c) => c.email.toLowerCase()));
  const next = [...existing];
  for (const chip of incoming) {
    const key = chip.email.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    next.push(chip);
  }
  return next;
}

interface RecipientFieldProps {
  fieldId: RecipientFieldId;
  label: string;
  value: string;
  onChange: (val: string) => void;
  onDraftChange?: (fieldId: RecipientFieldId, draft: string) => void;
  contacts: Contact[];
  placeholder?: string;
  autoFocus?: boolean;
  draggedRecipient: DraggedRecipientPayload | null;
  onDragStartRecipient: (payload: DraggedRecipientPayload) => void;
  onDragEndRecipient: () => void;
  onDropRecipient: (
    payload: DraggedRecipientPayload,
    targetField: RecipientFieldId,
    targetIndex?: number,
  ) => void;
}

export function RecipientField({
  fieldId,
  label,
  value,
  onChange,
  onDraftChange,
  contacts,
  placeholder,
  autoFocus,
  draggedRecipient,
  onDragStartRecipient,
  onDragEndRecipient,
  onDropRecipient,
}: RecipientFieldProps) {
  const inputId = useId();
  const listboxId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const [draft, setDraft] = useState("");
  const [focused, setFocused] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [dismissedToken, setDismissedToken] = useState<string | null>(null);
  const [isDropOver, setIsDropOver] = useState(false);
  const [dropChipIndex, setDropChipIndex] = useState<number | null>(null);

  const chips = useMemo(() => parseRecipientList(value), [value]);

  const updateDraft = (next: string) => {
    setDraft(next);
    onDraftChange?.(fieldId, next);
  };

  const existingEmails = useMemo(
    () => new Set(chips.map((c) => c.email.toLowerCase())),
    [chips],
  );

  const currentToken = draft.trim().toLowerCase();

  const suggestions = useMemo(() => {
    if (!focused || currentToken.length < 1 || dismissedToken === currentToken) {
      return [];
    }
    return contacts
      .filter(
        (c) =>
          !existingEmails.has(c.email.toLowerCase()) &&
          (c.email.toLowerCase().includes(currentToken) ||
            c.name.toLowerCase().includes(currentToken)),
      )
      .slice(0, 6);
  }, [contacts, currentToken, dismissedToken, existingEmails, focused]);

  const clampedIndex =
    suggestions.length > 0 ? highlightedIndex % suggestions.length : 0;

  const blurTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (blurTimerRef.current !== null) {
        window.clearTimeout(blurTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setHighlightedIndex(0);
  }, [currentToken]);

  const commitTokens = (rawInput: string) => {
    const incoming = parseRecipientList(rawInput);
    if (incoming.length === 0) {
      updateDraft("");
      return;
    }
    const merged = mergeRecipientsUnique(chips, incoming);
    onChange(formatRecipientList(merged));
    updateDraft("");
    setDismissedToken(null);
    setHighlightedIndex(0);
  };

  const applySuggestion = (contact: Contact) => {
    const raw = contact.name
      ? `${contact.name} <${contact.email}>`
      : contact.email;
    commitTokens(raw);
    inputRef.current?.focus();
  };

  const removeChip = (index: number) => {
    const next = chips.filter((_, i) => i !== index);
    onChange(formatRecipientList(next));
    inputRef.current?.focus();
  };

  const editChip = (index: number) => {
    const target = chips[index];
    if (!target) return;
    const next = chips.filter((_, i) => i !== index);
    onChange(formatRecipientList(next));
    updateDraft(target.raw);
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
  };

  const handlePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    if (/[,;\n\r]/.test(text)) {
      e.preventDefault();
      const combined = draft ? `${draft} ${text}` : text;
      commitTokens(combined);
    }
  };

  const isRecipientDrag = (e: DragEvent): boolean => {
    if (draggedRecipient) return true;
    return Array.from(e.dataTransfer?.types ?? []).includes(RECIPIENT_MIME);
  };

  const resolvePayload = (e: DragEvent): DraggedRecipientPayload | null => {
    if (draggedRecipient) return draggedRecipient;
    const rawJson = e.dataTransfer.getData(RECIPIENT_MIME);
    if (!rawJson) return null;
    try {
      const parsed = JSON.parse(rawJson) as DraggedRecipientPayload;
      if (parsed && parsed.sourceField && typeof parsed.index === "number") {
        return parsed;
      }
    } catch {
      // Ignore malformed drag payload
    }
    return null;
  };

  const handleFieldDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!isRecipientDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    if (!isDropOver) setIsDropOver(true);
  };

  const handleFieldDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!isRecipientDrag(e)) return;
    const related = e.relatedTarget as Node | null;
    if (related && e.currentTarget.contains(related)) return;
    setIsDropOver(false);
    setDropChipIndex(null);
  };

  const handleFieldDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!isRecipientDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const payload = resolvePayload(e);
    setIsDropOver(false);
    setDropChipIndex(null);
    if (payload) {
      onDropRecipient(payload, fieldId);
    }
  };

  return (
    <div
      onClick={() => inputRef.current?.focus()}
      onDragOver={handleFieldDragOver}
      onDragLeave={handleFieldDragLeave}
      onDrop={handleFieldDrop}
      className={`relative flex cursor-text items-start border-b border-border px-3 py-1.5 transition-colors sm:px-4 ${
        isDropOver
          ? "bg-accent/10 ring-1 ring-inset ring-accent/50"
          : "focus-within:bg-surface/30"
      }`}
    >
      <label
        htmlFor={inputId}
        className="w-14 shrink-0 pt-1 text-xs text-fg-muted select-none"
      >
        {label}
      </label>

      <div className="flex min-h-[1.625rem] min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {chips.map((chip, idx) => {
          const isBeingDragged =
            draggedRecipient?.sourceField === fieldId &&
            draggedRecipient?.index === idx;
          const isDropBefore = isDropOver && dropChipIndex === idx;

          return (
            <span
              key={`${chip.email}-${idx}`}
              draggable
              title={
                chip.valid
                  ? `${chip.raw} (drag to move, double-click to edit)`
                  : `Invalid email address: ${chip.raw} (double-click to edit)`
              }
              onDragStart={(e) => {
                e.stopPropagation();
                const payload: DraggedRecipientPayload = {
                  sourceField: fieldId,
                  index: idx,
                  raw: chip.raw,
                };
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData(RECIPIENT_MIME, JSON.stringify(payload));
                e.dataTransfer.setData("text/plain", chip.raw);
                onDragStartRecipient(payload);
              }}
              onDragEnd={(e) => {
                e.stopPropagation();
                setIsDropOver(false);
                setDropChipIndex(null);
                onDragEndRecipient();
              }}
              onDragOver={(e) => {
                if (!isRecipientDrag(e)) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = "move";
                setIsDropOver(true);
                if (dropChipIndex !== idx) setDropChipIndex(idx);
              }}
              onDrop={(e) => {
                if (!isRecipientDrag(e)) return;
                e.preventDefault();
                e.stopPropagation();
                const payload = resolvePayload(e);
                setIsDropOver(false);
                setDropChipIndex(null);
                if (payload) {
                  onDropRecipient(payload, fieldId, idx);
                }
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                editChip(idx);
              }}
              className={`group/chip inline-flex max-w-full cursor-grab items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors select-none active:cursor-grabbing ${
                isBeingDragged
                  ? "opacity-40"
                  : isDropBefore
                    ? "border-accent bg-accent/15 text-fg ring-1 ring-accent"
                    : chip.valid
                      ? "border-border-strong bg-surface-2 text-fg hover:border-fg-muted"
                      : "border-danger/60 bg-danger/10 text-danger"
              }`}
            >
              <GripVertical
                className="h-3 w-3 shrink-0 text-fg-muted/70"
                aria-hidden="true"
              />
              <span className="max-w-[16rem] truncate font-medium">
                {chip.name || chip.email}
              </span>
              <button
                type="button"
                tabIndex={-1}
                aria-label={`Remove ${chip.raw}`}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  removeChip(idx);
                }}
                className="ml-0.5 rounded-full p-0.5 text-fg-muted transition-colors hover:bg-bg hover:text-fg"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </span>
          );
        })}

        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={suggestions.length > 0}
          aria-controls={suggestions.length > 0 ? listboxId : undefined}
          aria-activedescendant={
            suggestions.length > 0
              ? `${listboxId}-opt-${clampedIndex}`
              : undefined
          }
          value={draft}
          autoFocus={autoFocus}
          onChange={(e) => {
            const val = e.target.value;
            setDismissedToken(null);
            if (val.endsWith(",") || val.endsWith(";")) {
              commitTokens(val.slice(0, -1));
            } else {
              updateDraft(val);
            }
          }}
          onPaste={handlePaste}
          onKeyDown={(e) => {
            if (suggestions.length > 0) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setHighlightedIndex((i) => (i + 1) % suggestions.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setHighlightedIndex(
                  (i) => (i - 1 + suggestions.length) % suggestions.length,
                );
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                const chosen = suggestions[clampedIndex];
                if (chosen) {
                  e.preventDefault();
                  applySuggestion(chosen);
                  return;
                }
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setDismissedToken(currentToken);
                return;
              }
            }

            if (
              (e.key === "Enter" || e.key === "," || e.key === ";") &&
              !e.ctrlKey &&
              !e.metaKey
            ) {
              if (draft.trim()) {
                e.preventDefault();
                commitTokens(draft);
              }
              return;
            }

            if (e.key === "Tab" && draft.trim()) {
              e.preventDefault();
              commitTokens(draft);
              return;
            }

            if (e.key === "Backspace" && !draft && chips.length > 0) {
              e.preventDefault();
              removeChip(chips.length - 1);
            }
          }}
          onFocus={() => {
            if (blurTimerRef.current !== null) {
              window.clearTimeout(blurTimerRef.current);
              blurTimerRef.current = null;
            }
            setFocused(true);
          }}
          onBlur={() => {
            if (blurTimerRef.current !== null) {
              window.clearTimeout(blurTimerRef.current);
            }
            blurTimerRef.current = window.setTimeout(() => {
              blurTimerRef.current = null;
              setFocused(false);
            }, 120);
            if (draft.trim()) {
              commitTokens(draft);
            }
          }}
          placeholder={chips.length === 0 ? placeholder : ""}
          className="min-w-[8rem] flex-1 bg-transparent py-0.5 text-xs text-fg placeholder:text-fg-muted/80 focus:outline-none"
        />
      </div>

      {suggestions.length > 0 && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={`${label} suggestions`}
          className="absolute left-14 right-3 top-full z-30 mt-0.5 overflow-hidden rounded-md border border-border-strong bg-surface shadow-xl sm:left-16 sm:right-4"
        >
          {suggestions.map((c, idx) => {
            const isHighlighted = idx === clampedIndex;
            return (
              <button
                key={c.id}
                id={`${listboxId}-opt-${idx}`}
                type="button"
                role="option"
                aria-selected={isHighlighted}
                onMouseEnter={() => setHighlightedIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  applySuggestion(c);
                }}
                className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors ${
                  isHighlighted ? "bg-surface-2 text-fg" : "hover:bg-surface-2"
                }`}
              >
                <span className="truncate font-medium text-fg">
                  {c.name || c.email}
                </span>
                <span className="truncate font-mono text-xs text-fg-muted">
                  {c.email}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
