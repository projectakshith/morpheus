/** Build auth headers for Neo Gateway / OpenAI-compatible model catalog requests. */
export function modelApiHeaders(): Record<string, string> {
  const apiKey =
    process.env.MORPHEUS_API_KEY ||
    process.env.OPENROUTER_API_KEY ||
    process.env.OPENAI_API_KEY;
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}
