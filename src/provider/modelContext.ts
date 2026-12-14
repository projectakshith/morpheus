import { isOpenCodeGoModel, resolveOpenCodeGoContext } from "./opencodeGo";

/** Resolve the selected model's context from the endpoint used for inference. */
export async function resolveModelContext(
  baseURL: string | undefined,
  model: string | undefined,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<number | undefined> {
  if (process.env.MORPHEUS_NUM_CTX || !model) return undefined;
  if (isOpenCodeGoModel(model)) {
    return resolveOpenCodeGoContext(model, signal);
  }
  if (!baseURL) return undefined;

  try {
    const endpoint = new URL(baseURL);
    if (!/^https?:$/.test(endpoint.protocol)) return undefined;
    const basePath = endpoint.pathname.replace(/\/$/, "");
    const modelsPath = basePath.endsWith("/v1") ? basePath : `${basePath}/v1`;
    endpoint.pathname = `${modelsPath}/models/${encodeURIComponent(model)}`;
    const timeout = AbortSignal.timeout(2000);
    const response = await fetch(endpoint, {
      method: "GET",
      ...(headers ? { headers, redirect: "error" as const } : {}),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) return undefined;

    const metadata = await response.json() as Record<string, unknown>;
    const direct = metadata.context_length ?? metadata.context_window ?? metadata.contextTokens;
    const display = typeof metadata.contextLimit === "string"
      ? metadata.contextLimit.match(/^([\d,]+)\s+tokens(?:\s|$)/)?.[1].replaceAll(",", "")
      : undefined;
    const candidate = typeof direct === "number" ? direct : Number(display);
    return Number.isSafeInteger(candidate) && candidate >= 1024 ? candidate : undefined;
  } catch {
    return undefined;
  }
}
