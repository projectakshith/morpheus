import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

function favoritesPath(): string {
  return path.join(os.homedir(), ".morpheus", "model-favorites.json");
}

function normalize(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === "string" && Boolean(id.trim())).map(id => id.trim()))]
    : [];
}

export function loadFavoriteModels(filePath = favoritesPath()): string[] {
  try { return normalize(JSON.parse(fs.readFileSync(filePath, "utf8"))); }
  catch { return []; }
}

export async function saveFavoriteModels(ids: string[], filePath = favoritesPath()): Promise<void> {
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    await fsp.writeFile(tmp, `${JSON.stringify(normalize(ids), null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await fsp.rename(tmp, filePath);
  } finally {
    await fsp.rm(tmp, { force: true });
  }
}

export function favoriteModels<T extends { id: string }>(models: T[], ids: string[]): T[] {
  const byId = new Map(models.map(model => [model.id, model]));
  return [...new Set(ids)].flatMap(id => { const model = byId.get(id); return model ? [model] : []; });
}
