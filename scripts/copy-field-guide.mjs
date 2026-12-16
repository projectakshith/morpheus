import { cp, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
await mkdir(path.join(root, "dist/src/research"), { recursive: true });
await cp(path.join(root, "src/research/RESEARCHER.md"), path.join(root, "dist/src/research/RESEARCHER.md"));
const source = path.join(root, "src/security/playbooks");
const destination = path.join(root, "dist/src/security/playbooks");
await mkdir(destination, { recursive: true });
await cp(path.join(source, "field-guide.md"), path.join(destination, "field-guide.md"));
await cp(path.join(source, "chapters"), path.join(destination, "chapters"), { recursive: true });
await cp(path.join(root, "src/security/domains"), path.join(root, "dist/src/security/domains"), { recursive: true });
await cp(path.join(root, "src/security/knowledge"), path.join(root, "dist/src/security/knowledge"), { recursive: true });
try {
  await mkdir(path.join(root, "dist/docs/opus-research"), { recursive: true });
  await cp(path.join(root, "docs/opus-research/MORPHEUS-SYSTEM-PROMPT.md"), path.join(root, "dist/docs/opus-research/MORPHEUS-SYSTEM-PROMPT.md"));
} catch {
  // Optional research docs
}
