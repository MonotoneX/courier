/**
 * Detects whether the user's message mentions an attachment without having
 * attached any files. Ignores common negative phrases ("not attached",
 * "no attachment", "without attachment") to avoid false positives.
 */

const NEGATION_PATTERNS: RegExp[] = [
  /\b(?:no|not|without|don't|do not|didn't|did not|forgot to|never)\s+(?:have\s+)?(?:an?\s+|any\s+)?attach(?:ed|ing|ment|ments)?\b/gi,
  /\b(?:no|without)\s+(?:files?|documents?)\s+attached\b/gi,
];

const ATTACHMENT_PATTERNS: RegExp[] = [
  /\bplease\s+find\s+attached\b/i,
  /\bfind\s+(?:the\s+)?attached\b/i,
  /\bi(?:'ve| have)?\s+attached\b/i,
  /\bsee\s+attached\b/i,
  /\battached\s+(?:is|are|here|below|file|files|document|documents|pdf|invoice|resume|cv|report|spreadsheet|slides|deck)\b/i,
  /\battach(?:ed|ing|ment|ments)\b/i,
  /\bpfa\b/i,
  /\benclosed\b/i,
  /\benclosing\b/i,
];

export function detectMissingAttachmentMention(opts: {
  subject: string;
  bodyText: string;
  attachmentCount: number;
}): string | null {
  if (opts.attachmentCount > 0) return null;

  const combined = `${opts.subject}\n${opts.bodyText}`.trim();
  if (!combined) return null;

  let cleaned = combined;
  for (const neg of NEGATION_PATTERNS) {
    cleaned = cleaned.replace(neg, " ");
  }

  for (const pattern of ATTACHMENT_PATTERNS) {
    const match = cleaned.match(pattern);
    if (match?.[0]) {
      return match[0].trim();
    }
  }

  return null;
}
