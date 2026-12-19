export function toMillis(ts: number): number {
  if (!ts) return 0;
  return ts < 1_000_000_000_000 ? ts * 1000 : ts;
}

export function formatShortDate(ts: number): string {
  const ms = toMillis(ts);
  if (!ms) return "";
  const date = new Date(ms);
  const now = new Date();

  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (sameDay) {
    return date.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
  }

  const diffDays = Math.floor(
    (now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24),
  );
  if (diffDays === 1) {
    return "Yesterday";
  }

  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  }

  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function formatFullDate(ts: number): string {
  const ms = toMillis(ts);
  if (!ms) return "";
  return new Date(ms).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function formatRelativeTime(ts: number | null): string {
  if (!ts) return "Never";
  const ms = toMillis(ts);
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 15) return "Just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return formatShortDate(ms);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 10 || idx === 0 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`;
}

export function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes("&")) return input;
  return input
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&amp;/gi, "&");
}

export function cleanAddressHeader(raw?: string | null): string {
  if (!raw) return "";
  const decoded = decodeHtmlEntities(raw).trim();
  if (!decoded || decoded.toLowerCase() === "not provided") return "";
  return decoded;
}

export function getInitials(
  name?: string | null,
  email?: string | null,
): string {
  const cleaned = (name ?? "").trim();
  if (cleaned) {
    const parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
    return cleaned.slice(0, 2).toUpperCase();
  }
  const addr = (email ?? "").trim();
  if (addr) {
    return addr.slice(0, 2).toUpperCase();
  }
  return "?";
}

export interface ParsedAddress {
  name: string;
  email: string;
}

export function parseEmailAddress(raw: string): ParsedAddress {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(?:"?([^"]*)"?\s*)?<([^>]+)>$/);
  if (match) {
    return {
      name: (match[1] ?? "").trim(),
      email: match[2].trim(),
    };
  }
  return { name: "", email: trimmed };
}

export function parseEmailList(raw: string): ParsedAddress[] {
  if (!raw.trim()) return [];
  return raw
    .split(/[,;]+/)
    .map((part) => parseEmailAddress(part))
    .filter((item) => item.email.length > 0);
}

export function formatSenderLabel(name: string, email: string): string {
  const n = name.trim();
  if (n && n.toLowerCase() !== email.trim().toLowerCase()) {
    return n;
  }
  return email.trim() || "Unknown";
}

export function normalizeReplySubject(subject: string, prefix: "Re:" | "Fwd:"): string {
  const trimmed = subject.trim();
  if (!trimmed) return prefix;
  const regex = prefix === "Re:" ? /^re:\s*/i : /^(fwd|fw):\s*/i;
  if (regex.test(trimmed)) return trimmed;
  return `${prefix} ${trimmed}`;
}

export function escapeHtml(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
