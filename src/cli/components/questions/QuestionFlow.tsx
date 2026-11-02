import React, { useState } from "react";
import { Box, Text, useInput } from "ink";
import { theme } from "../../theme";

export interface Question {
  id: string;
  title: string;
  description?: string;
  options?: Array<{ label: string; value: string }>;
  allowCustom?: boolean;
  defaultValue?: string;
  validate?: (value: string) => string | undefined;
  when?: (answers: Record<string, string>) => boolean;
}

export function QuestionFlow({ questions, width, height, onComplete, onCancel }: {
  questions: Question[];
  width: number;
  height?: number;
  onComplete: (answers: Record<string, string>) => void;
  onCancel: () => void;
}) {
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState(0);
  const [custom, setCustom] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const question = questions[step];
  const options = question?.options ?? [];
  const maxVisibleOptions = Math.max(1, (height ?? 12) - 5);
  const optionStart = Math.max(0, Math.min(selected - maxVisibleOptions + 1, options.length - maxVisibleOptions));
  const visibleOptions = options.slice(optionStart, optionStart + maxVisibleOptions);
  const complete = (value: string) => {
    const answer = value.trim() || question.defaultValue || "";
    const issue = question.validate?.(answer);
    if (issue) { setError(issue); return; }
    const next = { ...answers, [question.id]: answer };
    const nextStep = questions.findIndex((candidate, index) => index > step && (candidate.when?.(next) ?? true));
    if (nextStep < 0) onComplete(next);
    else { setAnswers(next); setStep(nextStep); setSelected(0); setText(""); setCustom(false); setError(""); }
  };
  useInput((input, key) => {
    if (key.escape) { onCancel(); return; }
    if (!custom && options.length) {
      if (key.upArrow) { setSelected((n) => (n + options.length - 1) % options.length); return; }
      if (key.downArrow) { setSelected((n) => (n + 1) % options.length); return; }
      if (key.return) { complete(options[selected]?.value ?? ""); return; }
      if (question.allowCustom && (input === "e" || input === "E")) { setCustom(true); setText(""); return; }
      const index = Number(input) - 1;
      if (input && Number.isInteger(index) && index >= 0 && index < options.length) { complete(options[index].value); return; }
      return;
    }
    if (key.return) { complete(text); return; }
    if (key.backspace || key.delete) { setText((s) => s.slice(0, -1)); setError(""); return; }
    if (input && !key.ctrl && !key.meta && !key.tab) { setText((s) => s + input); setError(""); }
  });
  if (!question) return null;
  return (
    <Box width={width} height={height} flexDirection="column" borderStyle="round" borderColor={theme.accentBright} paddingX={2} overflow="hidden">
      <Box justifyContent="space-between">
        <Text bold color={theme.accentBright}>◆  {question.title}</Text>
        <Text color={theme.warning}> {step + 1}/{questions.length} </Text>
      </Box>
      {question.description ? <Text color={theme.muted} wrap="truncate-end">{question.description}</Text> : null}
      {!custom && options.length ? visibleOptions.map((option, index) => {
        const actualIndex = optionStart + index;
        return (
          <Text key={actualIndex} backgroundColor={actualIndex === selected ? theme.accentBright : undefined} color={actualIndex === selected ? theme.bg : theme.muted} bold={actualIndex === selected} wrap="truncate-end">
            {actualIndex === selected ? " ▶" : "  "} {actualIndex + 1}. {option.label}
          </Text>
        );
      }) : <Text color={theme.accentBright} wrap="truncate-end">❯ {text || (question.defaultValue ? `[${question.defaultValue}]` : "_")}</Text>}
      {error ? <Text color={theme.error} wrap="truncate-end">{error}</Text> : null}
      <Text color={theme.muted} wrap="truncate-end">{options.length && !custom ? "↑↓ select · Enter confirm" + (question.allowCustom ? " · E custom" : "") : "Type · Enter confirm"} · Esc cancel</Text>
    </Box>
  );
}
