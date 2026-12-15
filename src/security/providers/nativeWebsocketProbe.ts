import { WebSocket } from "ws";
import { checkTarget, type Engagement } from "../../core/engagement";
import { observation } from "./types.js";
import type {
  NormalizedObservation,
  ProviderDriver,
  ProviderInvocation,
  ProviderParseResult,
} from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";

/**
 * Native WebSocket probe.
 *
 * Connects to a ws/wss endpoint under engagement scope, sends one message,
 * and collects whatever comes back inside a bounded window. The result
 * records connectivity, whether the endpoint echoed/answered, message
 * previews (bounded), and close/error facts. No auth headers are accepted
 * in this build (the `ws` client could carry them, but credentials in
 * provider arguments are exactly what the existing drivers refuse); an
 * authenticated-upgrade variant belongs with identity-bound sessions.
 */

const DEFAULT_MESSAGE = "__morpheus_ws_probe__";
const MAX_MESSAGES = 20;
const MAX_PREVIEW_CHARS = 512;

function stringArg(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === "string" ? args[key].trim() : "";
}

function parseWsUrl(value: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("url must be a valid absolute ws:// or wss:// URL.");
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new Error("url only allows ws:// and wss:// URLs.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("url must not embed credentials; use an auth mechanism instead.");
  }
  return parsed;
}

/** Scope-checks the HTTP equivalent of a ws URL against the engagement. */
function assertInScope(url: URL, engagement: Engagement): void {
  const httpEquivalent = new URL(url.toString());
  httpEquivalent.protocol = url.protocol === "wss:" ? "https:" : "http:";
  const decision = checkTarget(engagement, httpEquivalent.toString(), "GET");
  if (!decision.allowed) {
    throw new Error(`Scope denied for ${url.hostname}: ${decision.reason ?? "out of scope"}`);
  }
}

function preview(data: unknown): string {
  if (typeof data === "string") return data.slice(0, MAX_PREVIEW_CHARS);
  // The ws client delivers Buffer by default; text frames decode cleanly,
  // genuinely binary frames (NUL bytes) are summarised by size instead.
  if (Buffer.isBuffer(data)) {
    const text = data.toString("utf8");
    return text.includes("\0") ? `[binary ${data.length} bytes]` : text.slice(0, MAX_PREVIEW_CHARS);
  }
  if (data instanceof ArrayBuffer) return `[binary ${data.byteLength} bytes]`;
  return String(data).slice(0, MAX_PREVIEW_CHARS);
}

export const websocketProbeDriver: ProviderDriver = {
  id: "native-websocket-probe",
  capability: "api.websocket",
  executable: "",
  parserVersion: "1",
  effects: ["read", "external"],
  displayName: "native WebSocket probe",
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      url: {
        type: "string",
        minLength: 1,
        maxLength: 2048,
        description: "Absolute ws:// or wss:// endpoint URL (scope-checked before connecting).",
      },
      message: {
        type: "string",
        maxLength: 4096,
        description: "Text message to send after connect (default __morpheus_ws_probe__).",
      },
      waitMs: {
        type: "integer",
        minimum: 100,
        maximum: 15000,
        description: "How long to collect messages after sending (default 3000).",
      },
      timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
    },
    required: ["url"],
  },
  requestCeiling: () => 1,
  build(args): ProviderInvocation {
    const url = parseWsUrl(stringArg(args, "url"));
    return {
      argv: [],
      targets: [`${url.protocol}//${url.host}${url.pathname}`],
      requests: 1,
      notes: ["one WebSocket connection, one message, bounded collection window"],
    };
  },
  parse(): ProviderParseResult {
    // Unused: the native run returns its own result.
    return { observations: [], malformed: 0, notes: [] };
  },
  native: {
    async run({ args, engagement, signal }): Promise<ProviderParseResult> {
      const url = parseWsUrl(stringArg(args, "url"));
      assertInScope(url, engagement);
      const message = stringArg(args, "message") || DEFAULT_MESSAGE;
      const waitMs = Math.min(15_000, Math.max(100, Number(args.waitMs ?? 3000) || 3000));
      const timeoutMs = Math.min(60_000, Math.max(1_000, Number(args.timeoutMs ?? 15_000) || 15_000));

      const messages: string[] = [];
      let connected = false;
      let connectError: string | null = null;
      let closeCode: number | null = null;
      let closeReason: string | null = null;

      const socket = new WebSocket(url.toString());
      // Permanent error sink: without it, a second error event (e.g. after a
      // refused connect) is unhandled and throws inside the ws client.
      socket.on("error", (error: Error) => {
        connectError = error.message.slice(0, 300);
      });
      const onAbort = () => {
        try { socket.terminate(); } catch { /* already closed */ }
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`connect timed out after ${timeoutMs}ms`)), timeoutMs);
          socket.once("open", () => {
            clearTimeout(timer);
            connected = true;
            resolve();
          });
          socket.once("error", (error: Error) => {
            clearTimeout(timer);
            connectError = error.message.slice(0, 300);
            reject(error);
          });
        }).catch(() => undefined);

        if (connected) {
          socket.on("message", data => {
            if (messages.length < MAX_MESSAGES) messages.push(preview(data));
          });
          socket.once("close", (code: number, reason: Buffer) => {
            closeCode = code;
            closeReason = reason.toString("utf8").slice(0, 256) || null;
          });
          try {
            socket.send(message);
          } catch (error) {
            connectError = error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300);
          }
          await new Promise(resolve => setTimeout(resolve, waitMs));
        }
      } finally {
        signal?.removeEventListener("abort", onAbort);
        try { socket.close(); } catch { /* already closed */ }
      }

      const echoed = messages.includes(message);
      const obs: NormalizedObservation = observation("websocket_probe", `${url.protocol}//${url.host}${url.pathname}`, {
        connected,
        ...(connectError ? { connectError } : {}),
        sentMessage: message,
        messagesReceived: messages.length,
        messages,
        echoed,
        ...(closeCode !== null ? { closeCode } : {}),
        ...(closeReason ? { closeReason } : {}),
        waitMs,
      }, 0);

      const notes = connected
        ? (messages.length > 0
          ? `endpoint answered with ${messages.length} message(s)${echoed ? " including an echo of the probe" : ""}`
          : "connected but no messages received inside the wait window")
        : `could not connect: ${connectError ?? "unknown error"}`;

      return { observations: [obs], malformed: 0, notes: [notes] };
    },
  },
};

/**
 * Native providers declare no executable. The executor branches on
 * `driver.native` and never resolves or spawns a binary for them.
 */
export const WEBSOCKET_PROBE_REQUIREMENT: ToolRequirement = {
  tool: "native-websocket-probe",
  executables: [],
  versionArgs: [],
  description: "In-process WebSocket probe (ws client); ships with the harness",
};
