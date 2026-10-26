export type RepresentationStyle = "off" | "ste80" | "hybrid";

const HYBRID_FRAME = [
  "For non-trivial work, frame the task as: goal, scope, constraints, acceptance, stop.",
  "Use MUST, SHOULD, and MAY only for real requirements.",
  "Do not print the frame unless the operator asks."
].join("\n");

const STE80_OUTPUT = [
  "For human-facing explanations, summaries, plans, questions, and reports, use STE-80.",
  "Use short sentences and active voice.",
  "Use one action per sentence and one term for one thing.",
  "Keep instructions at 20 words or fewer and descriptive sentences at 25 or fewer.",
  "Remove filler, semicolons, contractions, and Latin abbreviations.",
  "Keep identifiers, paths, commands, errors, numbers, and uncertainty exact.",
  "Start reports with the bottom line.",
  "Do not rewrite code, diffs, logs, or evidence in STE-80."
].join("\n");

export function resolveRepresentationStyle(
  securityMode: boolean,
  configured?: RepresentationStyle
): RepresentationStyle {
  if (configured) return configured;
  return securityMode ? "hybrid" : "off";
}

export function formatRepresentationBlock(style: RepresentationStyle): string {
  if (style === "off") return "";
  return [
    `<representation mode="${style}">`,
    "This block changes presentation and task framing only. It does not change tool permissions, scope, or verification.",
    ...(style === "hybrid" ? [HYBRID_FRAME] : []),
    STE80_OUTPUT,
    "</representation>"
  ].join("\n");
}
