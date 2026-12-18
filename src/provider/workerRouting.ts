import type { SubagentTask } from "../core/subagents";

/** Fetches advertised model IDs from an OpenAI-compatible `/models` endpoint. */
export async function fetchEndpointModelCatalog(baseURL: string, signal?: AbortSignal): Promise<Set<string>> {
  try {
    const endpoint = new URL(baseURL);
    endpoint.pathname = `${endpoint.pathname.replace(/\/$/, "")}/models`;
    const timeoutSignal = AbortSignal.timeout(2_000);
    const combinedSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;
    const response = await fetch(endpoint, { signal: combinedSignal });
    if (!response.ok) return new Set<string>();
    const { data } = await response.json() as { data?: Array<{ id?: unknown }> };
    return new Set<string>(
      Array.isArray(data) ? data.flatMap((item) => (typeof item?.id === "string" ? [item.id] : [])) : []
    );
  } catch {
    return new Set<string>();
  }
}

export interface WorkerRouteOptions {
  /** Configured model ID from user settings (`policy.models`) to validate against the catalog. */
  configuredModel?: string;
}

/** Resolve workers on the same endpoint as the parent using its advertised IDs. */
export function createWorkerRoute(baseURL: string, parentModel: string, prompt: string) {
  let catalog: Promise<Set<string>> | undefined;
  const getCatalog = (signal?: AbortSignal) => {
    if (!catalog) {
      catalog = fetchEndpointModelCatalog(baseURL, signal);
    }
    return catalog;
  };

  return async (
    task: SubagentTask,
    signal?: AbortSignal,
    options?: WorkerRouteOptions
  ): Promise<string | undefined> => {
    const endpoint = new URL(baseURL);
    const requested =
      task.model &&
      prompt.split(/[\s`"'(),;]+/).some((word) => word === task.model || word === `${task.model}.`)
        ? task.model
        : undefined;
    if (task.model && !requested) return undefined;
    if (requested === parentModel) return parentModel;

    if (options?.configuredModel) {
      if (options.configuredModel === parentModel) return parentModel;
      const ids = await getCatalog(signal);
      // Only reject a configured setting if the endpoint returned a non-empty catalog
      // that omits it; otherwise let execution attempt it and fall back on failure.
      if (ids.size > 0 && !ids.has(options.configuredModel)) {
        return undefined;
      }
      return options.configuredModel;
    }

    if (!requested && (task.role !== "explore" || endpoint.port !== "8787")) return undefined;

    const ids = await getCatalog(signal);
    if (requested) {
      if (!ids.has(requested)) {
        throw new Error(`Worker model "${requested}" could not be verified in the endpoint catalog`);
      }
      return requested;
    }
    return ids.has("flash") ? "flash" : undefined;
  };
}
