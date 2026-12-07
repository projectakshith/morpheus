export const researchDepths = {
  quick: { maxSources: 3, searchPasses: 1 },
  standard: { maxSources: 8, searchPasses: 2, followUp: true },
  deep: { maxSources: 16, searchPasses: 3, followUp: true, maxRunBytes: 1_024_000 },
} as const;

export type ResearchDepth = keyof typeof researchDepths;

export function parseResearchDepth(value = "standard"): ResearchDepth {
  if (value === "quick" || value === "standard" || value === "deep") return value;
  throw new Error("Research depth must be quick, standard, or deep");
}
