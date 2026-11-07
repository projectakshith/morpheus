import { cp, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(packageRoot, "../..");
const destination = path.join(packageRoot, "resources/security");
await mkdir(destination, { recursive: true });
await cp(path.join(repoRoot, "src/security/playbooks"), path.join(destination, "playbooks"), { recursive: true });
await cp(path.join(repoRoot, "src/security/domains"), path.join(destination, "domains"), { recursive: true });
