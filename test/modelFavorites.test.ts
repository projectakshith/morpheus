import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import React from "react";
import { render } from "ink";
import { favoriteModels, loadFavoriteModels, saveFavoriteModels } from "../src/core/modelFavorites";
import { ModelSelector } from "../src/cli/components/ModelSelector";
const settle = () => new Promise(resolve => setTimeout(resolve, 80));

test("favorite models persist in insertion order, deduplicate, and tolerate missing metadata", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-favorites-"));
  const file = path.join(dir, "favorites.json");
  try {
    assert.deepEqual(loadFavoriteModels(file), []);
    await saveFavoriteModels(["model/b", " model/a ", "model/b", ""], file);
    assert.deepEqual(loadFavoriteModels(file), ["model/b", "model/a"]);
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(favoriteModels([{ id: "model/a" }, { id: "model/b" }], ["missing", "model/b", "model/a"]), [{ id: "model/b" }, { id: "model/a" }]);
    await fs.writeFile(file, "invalid");
    assert.deepEqual(loadFavoriteModels(file), []);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test("selector can star, select, and remove the last favorite, then reopen in a narrow window", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-favorite-ui-"));
  const originalHome = os.homedir;
  os.homedir = () => dir;
  const stdin = new PassThrough() as PassThrough & { isTTY: boolean; setRawMode: () => void; ref: () => void; unref: () => void };
  stdin.isTTY = true;
  stdin.setRawMode = () => {};
  stdin.ref = () => {}; stdin.unref = () => {};
  let output = "";
  const stdout = new Writable({ write(chunk, _encoding, done) { output += chunk.toString(); done(); } }) as Writable & { columns: number; rows: number; isTTY: boolean };
  stdout.columns = 180; stdout.rows = 40; stdout.isTTY = true;
  const picked: string[] = [];
  let app: ReturnType<typeof render> | undefined;
  const mount = (width: number) => render(React.createElement(ModelSelector, {
    currentModel: "codex/gpt-6-luna", onSelect: id => picked.push(id), onClose: () => {}, width, height: 30, baseURL: "http://127.0.0.1:1/v1",
  }), { stdin, stdout, stderr: stdout, exitOnCtrlC: false, patchConsole: false, interactive: true });
  try {
    app = mount(180);
    await settle();
    stdin.write("3"); await settle();
    stdin.write("f"); await settle();
    const file = path.join(dir, ".morpheus", "model-favorites.json");
    assert.deepEqual(loadFavoriteModels(file), ["codex/gpt-6-luna"]);
    stdin.write("1"); await settle();
    stdin.write("\r"); await settle();
    assert.deepEqual(picked, ["codex/gpt-6-luna"]);
    stdin.write("f"); await settle();
    assert.deepEqual(loadFavoriteModels(file), []);
    assert.match(stripVTControlCharacters(output), /No favorites yet/);
    app.unmount();
    await saveFavoriteModels(["codex/gpt-6-luna"], file);
    output = "";
    app = mount(80); await settle();
    stdin.write("\r"); await settle();
    assert.equal(picked.length, 2);
    assert.equal(picked[1], "codex/gpt-6-luna");
    assert.match(stripVTControlCharacters(output), /favorite/);
    assert.doesNotMatch(stripVTControlCharacters(output), /favorites · 7/);
  } finally {
    app?.unmount(); os.homedir = originalHome; stdin.destroy(); stdout.destroy();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
