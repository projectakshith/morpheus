export const researchDepths = {
  quick: { maxSources: 3, maxRounds: 1 },
  standard: { maxSources: 8, maxRounds: 3 },
  deep: { maxSources: 16, maxRounds: 5, maxRunBytes: 1_024_000 },
} as const;

export type ResearchDepth = keyof typeof researchDepths;

export function parseResearchDepth(value = "standard"): ResearchDepth {
  if (value === "quick" || value === "standard" || value === "deep") return value;
  throw new Error("Research depth must be quick, standard, or deep");
}
