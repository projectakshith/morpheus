import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { markdownArtifactPaths, readMarkdownArtifact } from "../src/cli/markdownArtifacts";

test("finds local Markdown report references and previews workspace files only", async t => {
  assert.deepEqual(markdownArtifactPaths("Saved **RESEARCH_REPORT.md**. See [notes](docs/More Notes.md) and [website](https://example.test/readme.md)."), ["RESEARCH_REPORT.md", "docs/More Notes.md"]);
  const dir = await mkdtemp(join(tmpdir(), "morpheus-markdown-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workspace = join(dir, "workspace");
  await mkdir(workspace);
  await writeFile(join(workspace, "RESEARCH_REPORT.md"), "# Findings\n");
  await writeFile(join(dir, "outside.md"), "# Outside\n");
  await symlink(join(dir, "outside.md"), join(workspace, "alias.md"));
  assert.equal(await readMarkdownArtifact(workspace, "RESEARCH_REPORT.md"), "# Findings\n");
  await assert.rejects(readMarkdownArtifact(workspace, "../outside.md"), /inside the workspace/);
  await assert.rejects(readMarkdownArtifact(workspace, "alias.md"), /inside the workspace/);
});
