/**
 * Sanitisation for the campaign event log.
 *
 * The log is a second copy of campaign knowledge, so it must never become a
 * second place credentials leak from. Everything written is stripped of control
 * characters, whitespace-collapsed, secret-redacted and length-bounded before
 * it reaches disk. Only references belong here — never raw response bodies.
 */

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[redacted-key]"],
  [/sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g, "[redacted]"],
  [/AKIA[0-9A-Z]{16}/g, "[redacted]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [redacted]"],
  [/((?:password|passwd|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|session[_-]?id|cookie)\s*[:=]\s*)[^\s,;]+/gi, "$1[redacted]"],
  // JWTs: three base64url segments, the header starting with eyJ.
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted-jwt]"],
];

export function redactSecrets(value: string): string {
  let text = value;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

/** Redact, strip control characters, collapse whitespace and bound to `limit` chars. */
export function sanitizeText(value: unknown, limit: number): string {
  return redactSecrets(String(value ?? ""))
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

const MAX_DEPTH = 3;
const MAX_ARRAY = 20;
const MAX_KEYS = 30;
const MAX_STRING = 200;
export const MAX_DATA_BYTES = 1024;

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return sanitizeText(value, MAX_STRING);
  if (depth >= MAX_DEPTH) return "[truncated]";
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, MAX_KEYS)) {
      out[sanitizeText(key, 60)] = sanitizeValue(item, depth + 1);
    }
    return out;
  }
  return undefined;
}

/**
 * Sanitise structured event data. Returns `undefined` when the payload is too
 * large even after truncation — callers keep the human summary instead.
 */
export function sanitizeData(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const clean = sanitizeValue(value, 0);
  if (!clean || typeof clean !== "object" || Array.isArray(clean)) return undefined;
  let serialised: string;
  try {
    serialised = JSON.stringify(clean);
  } catch {
    return undefined;
  }
  if (Buffer.byteLength(serialised, "utf8") > MAX_DATA_BYTES) return undefined;
  return clean as Record<string, unknown>;
}
