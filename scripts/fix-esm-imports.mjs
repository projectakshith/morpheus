import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist");
const relativeImport = /((?:from\s*|import\s*(?:\(\s*)?)['"])(\.{1,2}\/[^'"]+)(['"])/g;

async function walk(directory) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await walk(target);
      continue;
    }
    if (!entry.isFile() || !(entry.name.endsWith(".js") || entry.name.endsWith(".d.ts"))) continue;
    const source = await fs.readFile(target, "utf8");
    const fixed = source.replace(relativeImport, (whole, prefix, specifier, quote) =>
      path.extname(specifier) ? whole : (() => {
        const resolved = path.resolve(path.dirname(target), specifier);
        const extension = target.endsWith(".d.ts") ? ".d.ts" : ".js";
        if (fsSync.existsSync(`${resolved}${extension}`)) return `${prefix}${specifier}${extension}${quote}`;
        if (fsSync.existsSync(path.join(resolved, `index${extension}`))) return `${prefix}${specifier}/index${extension}${quote}`;
        throw new Error(`Cannot resolve emitted relative import '${specifier}' from ${target}.`);
      })()
    );
    if (fixed !== source) await fs.writeFile(target, fixed, "utf8");
  }
}

await walk(root);
