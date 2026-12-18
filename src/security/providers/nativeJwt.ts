import { createHash } from "node:crypto";
import { observation } from "./types.js";
import type { ProviderDriver, ProviderInvocation, ProviderParseResult } from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";

export type JwtDecode = {
  header: Record<string, unknown>;
  claims: Record<string, unknown>;
  signed: boolean;
  algorithm: string | null;
  expired: boolean | null;
};

export type JwtWeakness =
  | "unsigned-algorithm"
  | "symmetric-algorithm"
  | "missing-expiry"
  | "expired"
  | "untrusted-key-url"
  | "untrusted-key-id";

function decodePart(value: string, label: string): Record<string, unknown> {
  try {
    const decoded = Buffer.from(value, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(decoded);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error(`${label} is not a valid base64url JSON object.`);
  }
}

function tokenParts(token: string): [string, string, string] {
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts.some(part => !part)) throw new Error("token must be a compact three-part JWT.");
  return parts as [string, string, string];
}

export function decodeJwt(token: string, nowSeconds = Math.floor(Date.now() / 1000)): JwtDecode {
  const [encodedHeader, encodedClaims, signature] = tokenParts(token);
  const header = decodePart(encodedHeader, "header");
  const claims = decodePart(encodedClaims, "claims");
  const algorithm = typeof header.alg === "string" ? header.alg : null;
  const exp = typeof claims.exp === "number" ? claims.exp : null;
  return {
    header,
    claims,
    signed: signature.length > 0 && algorithm !== "none",
    algorithm,
    expired: exp === null ? null : exp <= nowSeconds,
  };
}

export function scanJwt(decoded: JwtDecode): JwtWeakness[] {
  const weaknesses: JwtWeakness[] = [];
  const alg = decoded.algorithm?.toUpperCase();
  if (!decoded.signed || alg === "NONE") weaknesses.push("unsigned-algorithm");
  if (alg?.startsWith("HS")) weaknesses.push("symmetric-algorithm");
  if (decoded.expired === null) weaknesses.push("missing-expiry");
  else if (decoded.expired) weaknesses.push("expired");
  if (typeof decoded.header.jku === "string" || typeof decoded.header.x5u === "string") weaknesses.push("untrusted-key-url");
  if (typeof decoded.header.kid === "string" && /\.\.|[\\/]/.test(decoded.header.kid)) weaknesses.push("untrusted-key-id");
  return weaknesses;
}

function stringArg(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === "string" ? args[key].trim() : "";
}

export const jwtVerifyDriver: ProviderDriver = {
  id: "native-jwt-verify",
  capability: "jwt.verify",
  executable: "",
  parserVersion: "1",
  effects: ["observe"],
  displayName: "native JWT verifier",
  localOnly: true,
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      token: { type: "string", minLength: 8, maxLength: 8192, description: "JWT to decode locally; raw value is never persisted." },
      nowSeconds: { type: "integer", minimum: 0, maximum: 4_102_444_800 },
    },
    required: ["token"],
  },
  requestCeiling: () => 0,
  build(args): ProviderInvocation {
    if (!stringArg(args, "token")) throw new Error("token is required.");
    return { argv: [], targets: ["local-jwt-analysis"], requests: 0, notes: ["offline analysis; no network requests are made"] };
  },
  parse: () => ({ observations: [], malformed: 0, notes: [] }),
  native: {
    async run({ args }): Promise<ProviderParseResult> {
      const token = stringArg(args, "token");
      const decoded = decodeJwt(token, typeof args.nowSeconds === "number" ? args.nowSeconds : undefined);
      const weaknesses = scanJwt(decoded);
      const tokenFingerprint = createHash("sha256").update(token).digest("hex");
      return {
        observations: [observation("jwt_analysis", "local-jwt-analysis", {
          tokenFingerprint,
          signed: decoded.signed,
          algorithm: decoded.algorithm,
          expired: decoded.expired,
          headerKeys: Object.keys(decoded.header).sort(),
          claimKeys: Object.keys(decoded.claims).sort(),
          weaknesses,
        }, 0)],
        malformed: 0,
        notes: ["raw JWT material was excluded from observations and evidence"],
      };
    },
  },
};

export const JWT_VERIFY_REQUIREMENT: ToolRequirement = {
  tool: "native-jwt-verify",
  executables: [],
  versionArgs: [],
  description: "In-process JWT analysis; ships with the harness",
};
