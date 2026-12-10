import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Round-robin endpoint pool.
 *
 * One base URL plus one key is a single point of failure: a 429 from one free
 * tier stops the whole run. A pool rotates requests across every configured
 * endpoint, remembers which ones are cooling down, and prefers an endpoint that
 * actually lists the requested model.
 */
export interface EndpointEntry {
  /** Stable label shown in diagnostics, e.g. "groq", "cerebras-2". */
  name: string;
  baseURL: string;
  apiKey: string;
  /** Model ids this endpoint serves; omit to serve any model. */
  models?: string[];
  /** Higher weight gets proportionally more traffic. Defaults to 1. */
  weight?: number;
}

export interface PoolConfigFile {
  endpointPool?: EndpointEntry[];
}

interface EndpointHealth {
  healthyUntil: number;
  failures: number;
  lastStatus?: number;
  served: number;
}

const COOLDOWN_BASE_MS = 15_000;
const COOLDOWN_MAX_MS = 5 * 60_000;

export class EndpointPool {
  private readonly entries: EndpointEntry[];
  private readonly health = new Map<string, EndpointHealth>();
  private cursor = 0;

  constructor(entries: EndpointEntry[]) {
    this.entries = entries
      .filter((entry) => Boolean(entry?.name && entry?.baseURL))
      .map((entry) => ({
        ...entry,
        baseURL: entry.baseURL.replace(/\/+$/, ""),
        apiKey: entry.apiKey ?? "",
        weight: Math.max(1, Math.floor(entry.weight ?? 1)),
      }));
  }

  get size(): number {
    return this.entries.length;
  }

  /** Weighted round-robin over endpoints that can serve this model and are not cooling down. */
  pick(model: string | undefined, now = Date.now()): EndpointEntry | null {
    if (this.entries.length === 0) return null;
    const usable = this.entries.filter((entry) => {
      const health = this.health.get(entry.name);
      if (health && health.healthyUntil > now) return false;
      if (!model || !entry.models?.length) return true;
      return entry.models.includes(model) || entry.models.includes("*");
    });
    const candidates = usable.length > 0 ? usable : this.entries;
    const total = candidates.reduce((sum, entry) => sum + (entry.weight ?? 1), 0);
    let ticket = this.cursor % total;
    this.cursor = (this.cursor + 1) % Math.max(1, total);
    for (const entry of candidates) {
      ticket -= entry.weight ?? 1;
      if (ticket < 0) {
        const health = this.health.get(entry.name) ?? { healthyUntil: 0, failures: 0, served: 0 };
        health.served++;
        this.health.set(entry.name, health);
        return entry;
      }
    }
    return candidates[0] ?? null;
  }

  /** Record the outcome of a request so a throttled endpoint stops receiving traffic briefly. */
  report(name: string, status: number | "ok" | "network", now = Date.now()): void {
    const health = this.health.get(name) ?? { healthyUntil: 0, failures: 0, served: 0 };
    health.lastStatus = typeof status === "number" ? status : status === "network" ? 0 : 200;
    if (status === "ok" || (typeof status === "number" && status < 400)) {
      health.failures = 0;
      health.healthyUntil = 0;
    } else {
      health.failures++;
      const cooldown = Math.min(COOLDOWN_MAX_MS, COOLDOWN_BASE_MS * 2 ** (health.failures - 1));
      health.healthyUntil = now + cooldown;
    }
    this.health.set(name, health);
  }

  snapshot(): Array<{ name: string; served: number; failures: number; coolingDownMs: number; lastStatus?: number }> {
    const now = Date.now();
    return this.entries.map((entry) => {
      const health = this.health.get(entry.name) ?? { healthyUntil: 0, failures: 0, served: 0 };
      return {
        name: entry.name,
        served: health.served,
        failures: health.failures,
        coolingDownMs: Math.max(0, health.healthyUntil - now),
        ...(health.lastStatus !== undefined ? { lastStatus: health.lastStatus } : {}),
      };
    });
  }
}

function readConfig(configPath: string): PoolConfigFile {
  try {
    return JSON.parse(fs.readFileSync(configPath, "utf8")) as PoolConfigFile;
  } catch {
    return {};
  }
}

/**
 * Resolve the pool from, in order: MORPHEUS_POOL (inline JSON or a file path),
 * MORPHEUS_POOL_FILE, then `endpointPool` in ~/.morpheus/config.json.
 */
export function loadEndpointPool(configPath?: string): EndpointPool | null {
  const inline = process.env.MORPHEUS_POOL?.trim();
  if (inline) {
    try {
      const parsed = inline.startsWith("{") || inline.startsWith("[")
        ? JSON.parse(inline)
        : readConfig(inline);
      const entries = Array.isArray(parsed) ? parsed : parsed?.endpointPool;
      if (Array.isArray(entries) && entries.length > 0) return new EndpointPool(entries as EndpointEntry[]);
    } catch {
      // A malformed pool must not take the whole session down.
    }
  }
  const poolFile = process.env.MORPHEUS_POOL_FILE?.trim();
  if (poolFile) {
    const entries = readConfig(poolFile).endpointPool;
    if (Array.isArray(entries) && entries.length > 0) return new EndpointPool(entries);
  }
  const file = configPath ?? path.join(os.homedir(), ".morpheus", "config.json");
  const entries = readConfig(file).endpointPool;
  return Array.isArray(entries) && entries.length > 0 ? new EndpointPool(entries) : null;
}

/** Throttled statuses worth retrying somewhere else instead of failing the turn. */
export function shouldRotate(status: number): boolean {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}
