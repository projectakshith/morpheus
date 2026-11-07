const SENSITIVE_KEY = /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|client[_-]?secret)$/i;

export function redactSensitiveText(value: string): string {
  return value
    .replace(/(Bearer\s+)[^\s"',}]+/gi, "$1[REDACTED]")
    .replace(/([?&](?:api[_-]?key|access[_-]?token|refresh[_-]?token|key|token|secret|password)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/((?:"?)(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|secret|client[_-]?secret)(?:"?)\s*[:=]\s*["']?)[^"',\s}]+/gi, "$1[REDACTED]")
    .replace(/\b(?:sk-(?:ant-)?|AIza)[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]");
}

export function redactSensitiveData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSensitiveData);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      SENSITIVE_KEY.test(key) ? "[REDACTED]" : redactSensitiveData(item),
    ]));
  }
  return typeof value === "string" ? redactSensitiveText(value) : value;
}

export function redactToolArguments(raw: string): string {
  try {
    return JSON.stringify(redactSensitiveData(JSON.parse(raw)));
  } catch {
    return redactSensitiveText(raw);
  }
}
