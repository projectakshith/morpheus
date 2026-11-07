import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";

/** Make an HTTP request through the exact address approved by the scope guard. */
export async function fetchPinnedAddress(
  input: string,
  init: RequestInit,
  address: string
): Promise<Response> {
  const url = new URL(input);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only HTTP(S) is supported.");
  if (!net.isIP(address)) throw new Error(`Invalid pinned IP address: ${address}`);
  const transport = url.protocol === "https:" ? https : http;
  const lookup: NonNullable<http.RequestOptions["lookup"]> = (_hostname, options, callback) => {
    const family = net.isIP(address);
    if (typeof options === "object" && options.all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
  return new Promise<Response>((resolve, reject) => {
    const request = transport.request(url, {
      method: init.method,
      headers: init.headers as http.OutgoingHttpHeaders | undefined,
      signal: init.signal ?? undefined,
      lookup,
      ...(url.protocol === "https:" ? { servername: url.hostname } : {}),
    }, (incoming) => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (Array.isArray(value)) for (const item of value) headers.append(name, item);
        else if (value !== undefined) headers.set(name, value);
      }
      const status = incoming.statusCode ?? 500;
      const bodyless = init.method?.toUpperCase() === "HEAD" || [204, 205, 304].includes(status);
      const body = bodyless ? null : Readable.toWeb(incoming) as unknown as ConstructorParameters<typeof Response>[0];
      resolve(new Response(body, { status, statusText: incoming.statusMessage, headers }));
    });
    request.once("error", reject);
    if (init.body !== undefined && init.body !== null) request.write(init.body as string | Uint8Array);
    request.end();
  });
}
