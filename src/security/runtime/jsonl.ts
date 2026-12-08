export interface JsonLineSalvage<T> {
  records: T[];
  malformed: number;
  empty: number;
  firstMalformedLine?: number;
}

/**
 * Salvages every complete JSON record from newline-delimited output. Provider
 * processes commonly truncate mid-record on timeout or exit nonzero; complete
 * records preceding the damage must survive, and the damage must be counted
 * rather than silently dropped.
 */
export function salvageJsonLines<T = Record<string, unknown>>(text: string): JsonLineSalvage<T> {
  const records: T[] = [];
  let malformed = 0;
  let empty = 0;
  let firstMalformedLine: number | undefined;
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) {
      empty += 1;
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) records.push(parsed as T);
      else {
        malformed += 1;
        firstMalformedLine ??= index + 1;
      }
    } catch {
      malformed += 1;
      firstMalformedLine ??= index + 1;
    }
  }
  return { records, malformed, empty, ...(firstMalformedLine === undefined ? {} : { firstMalformedLine }) };
}
