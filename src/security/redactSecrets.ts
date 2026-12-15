/**
 * Secret redaction for text that lands in durable stores or exports.
 *
 * Ledger facts and report exports must never carry raw credential material
 * even when a provider observation accidentally contains it (a fake or real
 * password in attributes, an Authorization value in a header dump, a
 * connection string with embedded credentials). This is a best-effort
 * pattern redactor, applied at write time (ledger facts) and again at
 * export time (report Markdown/JSON) so facts recorded before redaction
 * existed cannot leak through a later report.
 */

const REDACTED = "<redacted>";

const PATTERNS: readonly { pattern: RegExp; replacement: string | ((...groups: string[]) => string) }[] = [
  {
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacement: REDACTED,
  },
  {
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    replacement: `Bearer ${REDACTED}`,
  },
  {
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: REDACTED,
  },
  {
    pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}\b/g,
    replacement: REDACTED,
  },
  {
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g,
    replacement: REDACTED,
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: REDACTED,
  },
  {
    // JSON-shaped secrets: {"password": "..."} / {"apiKey": "..."}
    pattern: /("(?:password|passwd|pwd|api[_-]?key|apikey|secret|client[_-]?secret|access[_-]?token|refresh[_-]?token|id[_-]?token|authorization|cookie|session[_-]?token|token)"\s*:\s*")[^"]*(")/gi,
    replacement: `$1${REDACTED}$2`,
  },
  {
    // Assignment-shaped secrets: password=..., token: '...', api_key="..."
    pattern: /\b(password|passwd|pwd|api[_-]?key|apikey|secret|client[_-]?secret|access[_-]?token|refresh[_-]?token|session[_-]?token|token|authorization|cookie)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}\]]+)/gi,
    replacement: `$1$2${REDACTED}`,
  },
  {
    // URL-embedded credentials: scheme://user:pass@host
    pattern: /(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s:]+:[^/@\s]+@/gi,
    replacement: `$1${REDACTED}@`,
  },
];

/** Replaces credential-shaped substrings with `<redacted>`. */
export function redactSecrets(text: string): string {
  let result = text;
  for (const { pattern, replacement } of PATTERNS) {
    result = result.replace(pattern, replacement as never);
  }
  return result;
}
