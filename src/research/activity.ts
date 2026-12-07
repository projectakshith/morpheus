export function researchActivityName(message: string): string {
  if (message.startsWith("Reading ")) return "research_read";
  if (message.startsWith("Searching ") || message.startsWith("Extending ")) return "research_search";
  if (message.startsWith("Drafting ")) return "research_draft";
  if (message.startsWith("Checking ")) return "research_verify";
  return "research_job";
}
