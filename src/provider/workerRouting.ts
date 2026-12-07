import type { SubagentTask } from "../core/subagents";

/** Resolve workers on the same endpoint as the parent using its advertised IDs. */
export function createWorkerRoute(baseURL: string, parentModel: string, prompt: string) {
  let catalog: Promise<Set<string>> | undefined;
  return async (task: SubagentTask, signal?: AbortSignal): Promise<string | undefined> => {
    const endpoint = new URL(baseURL);
    const requested = task.model && prompt.split(/[\s`"'(),;]+/).some(word => word === task.model || word === `${task.model}.`) ? task.model : undefined;
    if (task.model && !requested) return undefined;
    if (requested === parentModel) return parentModel;
    if (!requested && (task.role !== "explore" || endpoint.port !== "8787")) return undefined;
    if (!catalog) {
      endpoint.pathname = `${endpoint.pathname.replace(/\/$/, "")}/models`;
      catalog = fetch(endpoint, { signal: AbortSignal.any([AbortSignal.timeout(2_000), ...(signal ? [signal] : [])]) })
        .then(async response => {
          if (!response.ok) return new Set<string>();
          const { data } = await response.json() as { data?: Array<{ id?: unknown }> };
          return new Set<string>(Array.isArray(data) ? data.flatMap(item => typeof item?.id === "string" ? [item.id] : []) : []);
        })
        .catch(() => new Set<string>());
    }
    const ids = await catalog;
    if (requested) {
      if (!ids.has(requested)) throw new Error(`Worker model "${requested}" could not be verified in the endpoint catalog`);
      return requested;
    }
    return ids.has("flash") ? "flash" : undefined;
  };
}
