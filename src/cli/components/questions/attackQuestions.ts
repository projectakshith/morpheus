import type { Question } from "./QuestionFlow";

export const attackQuestions: Question[] = [
  { id: "target", title: "Which host or URL?", description: "Only the target you enter is scoped; redirects and unrelated hosts remain separate.", validate: (v) => v && !/\s/.test(v) ? undefined : "Enter one host or URL without spaces." },
  { id: "profile", title: "What kind of test?", description: "You can change this later with /attack. High-impact actions still require their own approval.", options: [
    { label: "Read-only · GET, HEAD", value: "read" },
    { label: "Web/API · GET, HEAD, POST", value: "web" },
    { label: "Full HTTP test · GET, HEAD, POST, PUT, PATCH, DELETE", value: "full" },
    { label: "Custom HTTP methods", value: "custom" },
  ] },
  { id: "methods", title: "Which HTTP methods?", description: "Comma-separated methods for your custom profile.", defaultValue: "GET,HEAD", when: (answers) => answers.profile === "custom", validate: (v) => {
    const methods = v.split(",").map((x) => x.trim().toUpperCase());
    return methods.length && methods.every((x) => ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(x)) ? undefined : "Use comma-separated GET, HEAD, POST, PUT, PATCH, DELETE.";
  } },
  { id: "rps", title: "Maximum requests per second?", options: [
    { label: "1 · low traffic", value: "1" }, { label: "5 · default", value: "5" }, { label: "10 · faster", value: "10" },
  ], allowCustom: true, validate: (v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 50 ? undefined : "Enter an integer from 1 to 50." },
  { id: "days", title: "How long should this scope last?", options: [
    { label: "1 day", value: "1" }, { label: "7 days", value: "7" }, { label: "30 days · default", value: "30" },
  ], allowCustom: true, validate: (v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 90 ? undefined : "Enter an integer from 1 to 90." },
  { id: "private", title: "Include private or localhost targets?", options: [
    { label: "No · public hosts only", value: "no" }, { label: "Yes · allow private targets", value: "yes" },
  ] },
];

export function attackCommandFromAnswers(answers: Record<string, string>): string {
  const target = answers.target?.trim();
  if (!target || /\s/.test(target)) throw new Error("Enter one target host or URL.");
  const presets: Record<string, string> = {
    read: "GET,HEAD", web: "GET,HEAD,POST", full: "GET,HEAD,POST,PUT,PATCH,DELETE",
  };
  const methods = presets[answers.profile] ?? answers.methods?.toUpperCase().replace(/\s/g, "");
  if (!methods || !methods.split(",").every((m) => ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(m))) throw new Error("Invalid methods.");
  const rps = Number(answers.rps), days = Number(answers.days);
  if (!Number.isInteger(rps) || rps < 1 || rps > 50 || !Number.isInteger(days) || days < 1 || days > 90) throw new Error("Invalid limits.");
  return `/attack ${target} --methods ${methods} --rps ${rps} --days ${days}${answers.private === "yes" ? " --allow-private" : ""}`;
}
