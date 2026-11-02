export interface QuestionOption { label: string; value: string }
export interface QuestionSpec {
  id: string;
  title: string;
  description?: string;
  options?: QuestionOption[];
  allowCustom?: boolean;
  defaultValue?: string;
}

export function validateQuestions(value: unknown): QuestionSpec[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) throw new Error("questions must contain 1–8 items");
  const ids = new Set<string>();
  return value.map((raw: unknown) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("invalid question");
    const q = raw as Record<string, unknown>;
    const id = String(q.id ?? "");
    const title = String(q.title ?? "").trim();
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(id) || ids.has(id)) throw new Error("question ids must be unique, short identifiers");
    if (!title || title.length > 200) throw new Error("question title must be 1–200 characters");
    ids.add(id);
    const description = q.description === undefined ? undefined : String(q.description);
    if (description && description.length > 500) throw new Error("question description is too long");
    if (q.options !== undefined && (!Array.isArray(q.options) || q.options.length > 8)) throw new Error("options must contain at most 8 items");
    const options = (q.options as unknown[] | undefined)?.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("invalid option");
      const opt = item as Record<string, unknown>;
      if (typeof opt.label !== "string" || !opt.label.trim() || opt.label.length > 120 || typeof opt.value !== "string" || !opt.value.trim() || opt.value.length > 500) throw new Error("invalid option label or value");
      return { label: opt.label, value: opt.value };
    });
    const defaultValue = q.defaultValue === undefined ? undefined : String(q.defaultValue);
    if (defaultValue && defaultValue.length > 500) throw new Error("default value is too long");
    return { id, title, description, options, allowCustom: q.allowCustom === true, defaultValue };
  });
}

export function validateAnswers(questions: QuestionSpec[], answers: unknown): Record<string, string> {
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) throw new Error("answers must be an object");
  const source = answers as Record<string, unknown>;
  if (Object.keys(source).some((key) => !questions.some((q) => q.id === key))) throw new Error("unknown answer id");
  const result: Record<string, string> = {};
  for (const q of questions) {
    const value = source[q.id];
    if (typeof value !== "string" || !value.trim() || value.length > 2000) throw new Error(`missing or invalid answer: ${q.id}`);
    if (q.options?.length && !q.allowCustom && !q.options.some((o) => o.value === value)) throw new Error(`answer must match an option: ${q.id}`);
    result[q.id] = value.trim();
  }
  return result;
}
