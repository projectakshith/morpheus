import { createHash } from "node:crypto";
import { checkTarget, type Engagement } from "../../core/engagement";
import { observation } from "./types.js";
import type {
  NativeEgressTransport,
  NormalizedObservation,
  ProviderDriver,
  ProviderInvocation,
  ProviderParseResult,
} from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";

/**
 * Native authorization matrix (IDOR/BOLA differential).
 *
 * For every (identity × object) cell, GETs the object URL with that
 * identity's bearer token and records status + body hash. When object
 * ownership is supplied, a cell is *supported* only when the owner can
 * read the object (paired control) and a different identity can also read
 * it. Response bodies are hashed, never persisted — cross-identity reads
 * return other users' data by definition, and evidence needs the proof of
 * access, not the data. Tokens are used only as Authorization headers and
 * never enter observations or evidence.
 */

const DEFAULT_MAX_BYTES = 256 * 1024;

interface IdentitySpec {
  label: string;
  token: string;
}

function stringArg(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === "string" ? args[key].trim() : "";
}

function parseTemplate(value: string): string {
  if (!value.includes("{id}")) {
    throw new Error("urlTemplate must contain the literal {id} placeholder for the object identifier.");
  }
  let parsed: URL;
  try {
    parsed = new URL(value.replace("{id}", "probe"));
  } catch {
    throw new Error("urlTemplate must be an absolute http:// or https:// URL containing {id}.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("urlTemplate only allows http:// and https:// URLs.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("urlTemplate must not embed credentials; use identity tokens instead.");
  }
  return value;
}

function identitiesFrom(args: Record<string, unknown>): IdentitySpec[] {
  const raw = args.identities;
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 6) {
    throw new Error("identities is required and must contain 2-6 {label, token} entries.");
  }
  const labels = new Set<string>();
  return raw.map((entry, i) => {
    const record = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
    const label = typeof record.label === "string" ? record.label.trim() : "";
    const token = typeof record.token === "string" ? record.token.trim() : "";
    if (!label || !/^[A-Za-z0-9_.-]{1,64}$/.test(label)) throw new Error(`identities[${i}].label is required (letters, digits, _ . -).`);
    if (!token) throw new Error(`identities[${i}].token is required.`);
    if (labels.has(label)) throw new Error(`duplicate identity label: ${label}.`);
    labels.add(label);
    return { label, token };
  });
}

function objectIdsFrom(args: Record<string, unknown>): string[] {
  const raw = args.objectIds;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) {
    throw new Error("objectIds is required and must contain 1-20 object identifiers.");
  }
  const ids = raw.map((item, i) => {
    const value = typeof item === "string" ? item.trim() : typeof item === "number" ? String(item) : "";
    if (!value) throw new Error(`objectIds[${i}] must be a non-empty string.`);
    return value;
  });
  return [...new Set(ids)];
}

function ownersFrom(args: Record<string, unknown>, identities: readonly IdentitySpec[]): Map<string, string> {
  const owners = new Map<string, string>();
  const raw = args.owners;
  if (raw === undefined) return owners;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("owners must be an object mapping objectId -> identity label.");
  }
  const labels = new Set(identities.map(i => i.label));
  for (const [objectId, owner] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof owner !== "string" || !labels.has(owner)) {
      throw new Error(`owners[${objectId}] must be one of the identity labels.`);
    }
    owners.set(objectId, owner);
  }
  return owners;
}

interface CellResult {
  identity: string;
  objectId: string;
  status: number;
  bodySha256: string;
  elapsedMs: number;
  accepted: boolean;
}

/** GETs one cell URL with one identity's token; bound route wins. */
async function fetchCell(
  url: URL,
  token: string,
  engagement: Engagement,
  timeoutMs: number,
  maxBytes: number,
  signal?: AbortSignal,
  egress?: NativeEgressTransport,
): Promise<Omit<CellResult, "identity" | "objectId">> {
  const decision = checkTarget(engagement, url.toString(), "GET");
  if (!decision.allowed) {
    throw new Error(`Scope denied for ${url.hostname}: ${decision.reason ?? "out of scope"}`);
  }
  const headers = { authorization: `Bearer ${token}`, accept: "application/json" };
  const started = Date.now();

  if (egress) {
    const routed = await egress.request({
      url: url.toString(),
      method: "GET",
      timeoutMs,
      maxBodyBytes: maxBytes,
      headers,
      ...(signal ? { signal } : {}),
    });
    return { status: routed.status, bodySha256: routed.bodySha256, elapsedMs: Date.now() - started, accepted: routed.status >= 200 && routed.status < 300 };
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url.toString(), {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers,
    });
    const raw = await response.text();
    return {
      status: response.status,
      bodySha256: createHash("sha256").update(raw).digest("hex"),
      elapsedMs: Date.now() - started,
      accepted: response.status >= 200 && response.status < 300,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export const sessionMatrixDriver: ProviderDriver = {
  id: "native-session-matrix",
  capability: "auth.session-matrix",
  executable: "",
  parserVersion: "1",
  effects: ["read", "external", "authenticate"],
  displayName: "native authorization matrix",
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      urlTemplate: {
        type: "string",
        minLength: 1,
        maxLength: 2048,
        description: "Absolute URL template containing {id}, e.g. https://target.example/api/invoices/{id}. Each objectId is substituted (URL-encoded) and scope-checked.",
      },
      identities: {
        type: "array",
        minItems: 2,
        maxItems: 6,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            label: { type: "string", maxLength: 64, description: "Role label used in evidence, never credentials." },
            token: { type: "string", maxLength: 8192, description: "Bearer token for this identity. Used only as an Authorization header; never persisted." },
          },
          required: ["label", "token"],
        },
        description: "2-6 identities (label + bearer token) to test against every object.",
      },
      objectIds: {
        type: "array",
        items: { type: "string", maxLength: 256 },
        minItems: 1,
        maxItems: 20,
        description: "Object identifiers to request per identity.",
      },
      owners: {
        type: "object",
        additionalProperties: { type: "string" },
        description: "Optional map of objectId -> owner identity label. With owners, cross-identity reads paired with owner reads are reported as supported BOLA.",
      },
      timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
      maxBytesPerFile: { type: "integer", minimum: 1024, maximum: 2_097_152 },
    },
    required: ["urlTemplate", "identities", "objectIds"],
  },
  requestCeiling(args) {
    try {
      return identitiesFrom(args).length * objectIdsFrom(args).length;
    } catch {
      return 1;
    }
  },
  build(args): ProviderInvocation {
    const template = parseTemplate(stringArg(args, "urlTemplate"));
    const identities = identitiesFrom(args);
    const objectIds = objectIdsFrom(args);
    ownersFrom(args, identities);
    const probe = new URL(template.replace("{id}", "probe"));
    return {
      argv: [],
      targets: [`${probe.protocol}//${probe.host}${probe.pathname}`],
      requests: identities.length * objectIds.length,
      notes: [`${identities.length} identities x ${objectIds.length} objects = ${identities.length * objectIds.length} cells; bodies hashed, tokens never persisted`],
    };
  },
  parse(): ProviderParseResult {
    // Unused: the native run returns its own result.
    return { observations: [], malformed: 0, notes: [] };
  },
  native: {
    async run({ args, engagement, signal, egress }): Promise<ProviderParseResult> {
      const template = parseTemplate(stringArg(args, "urlTemplate"));
      const identities = identitiesFrom(args);
      const objectIds = objectIdsFrom(args);
      const owners = ownersFrom(args, identities);
      const timeoutMs = Math.min(60_000, Math.max(1_000, Number(args.timeoutMs ?? 15_000) || 15_000));
      const maxBytes = Math.min(
        2_097_152,
        Math.max(1024, Number(args.maxBytesPerFile ?? DEFAULT_MAX_BYTES) || DEFAULT_MAX_BYTES),
      );

      const cells: CellResult[] = [];
      for (const identity of identities) {
        for (const objectId of objectIds) {
          const url = new URL(template.split("{id}").join(encodeURIComponent(objectId)));
          const outcome = await fetchCell(url, identity.token, engagement, timeoutMs, maxBytes, signal, egress);
          cells.push({ identity: identity.label, objectId, ...outcome });
        }
      }

      const byKey = new Map(cells.map(cell => [`${cell.identity}\n${cell.objectId}`, cell]));
      const crossAccess: Array<Record<string, unknown>> = [];
      const observations: NormalizedObservation[] = [];
      const targetHost = new URL(template.replace("{id}", "probe")).host;

      objectIds.forEach((objectId, objectIndex) => {
        const owner = owners.get(objectId);
        if (!owner) return;
        const ownerCell = byKey.get(`${owner}\n${objectId}`);
        if (!ownerCell?.accepted) return;
        for (const identity of identities) {
          if (identity.label === owner) continue;
          const cell = byKey.get(`${identity.label}\n${objectId}`);
          if (!cell?.accepted) continue;
          const record = {
            identity: identity.label,
            objectId,
            owner,
            status: cell.status,
            bodySha256: cell.bodySha256,
            ownerStatus: ownerCell.status,
            ownerBodySha256: ownerCell.bodySha256,
            sameBodyAsOwner: cell.bodySha256 === ownerCell.bodySha256,
          };
          crossAccess.push(record);
          observations.push(observation("authz_cross_access", `${targetHost}/${objectId}`, {
            verdict: "supported",
            ...record,
          }, objectIndex));
        }
      });

      observations.push(observation("authz_matrix", `${targetHost}/{id}`, {
        identities: identities.map(i => i.label),
        objectIds,
        ownersKnown: owners.size,
        cells: cells.map(cell => ({
          identity: cell.identity,
          objectId: cell.objectId,
          status: cell.status,
          accepted: cell.accepted,
          bodySha256: cell.bodySha256,
        })),
        crossAccessCount: crossAccess.length,
        crossAccess,
      }, 0));

      const notes = [
        owners.size === 0
          ? "no owners supplied: matrix cells are recorded without BOLA verdicts; supply owners to attribute cross-identity reads"
          : crossAccess.length > 0
            ? `${crossAccess.length} cross-identity read(s) paired with successful owner reads`
            : "no cross-identity reads paired with owner reads",
        "response bodies are hashed only and bearer tokens are never persisted",
      ];
      return { observations, malformed: 0, notes };
    },
  },
};

/**
 * Native providers declare no executable. The executor branches on
 * `driver.native` and never resolves or spawns a binary for them.
 */
export const SESSION_MATRIX_REQUIREMENT: ToolRequirement = {
  tool: "native-session-matrix",
  executables: [],
  versionArgs: [],
  description: "In-process multi-identity authorization matrix; ships with the harness",
};
