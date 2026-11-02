// Real subprocess lifecycle test with an isolated homedir and local scripted provider.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
const exec = promisify(execFile);
const entry = fileURLToPath(new URL("../bin/morpheus.mjs", import.meta.url));
test("autopilot process completes detached jobs, cancels streams, and enforces elapsed limits", { timeout: 45000 }, async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "morpheus-autopilot-process-"));
  const fakeHome = path.join(scratch, "user");
  const workspace = path.join(scratch, "project");
  fs.mkdirSync(fakeHome); fs.mkdirSync(workspace);
  const preload = path.join(scratch, "preload.mjs");
  fs.writeFileSync(preload, `import os from "node:os"; os.homedir = () => ${JSON.stringify(fakeHome)};`);
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: `--import=${preload}`, npm_lifecycle_event: "test" };
  delete env.MORPHEUS_ENABLE_TEST_MCP;
  let hanging = false, requests = 0;
  const sockets = new Set<import("node:net").Socket>();
  const server = http.createServer((req, res) => {
    req.resume();
    if (!req.url?.endsWith("/chat/completions")) { res.writeHead(404).end(); return; }
    requests++;
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (hanging) { res.flushHeaders(); return; }
    const chunks = [
      { choices: [{ delta: { content: "autopilot-smoke-ok" }, finish_reason: null }] },
      { choices: [{ delta: {}, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } },
    ];
    res.end(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n");
  });
  server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/v1`;
  const cli = async (args: string[]) => (await exec(process.execPath, [entry, "autopilot", ...args], { cwd: workspace, env, timeout: 20000 })).stdout;
  const latest = () => JSON.parse(fs.readFileSync(path.join(fakeHome,".morpheus/autopilot/latest.json"),"utf8")).id;
  const state = (id: string): { status: string; response?: string; reason?: string } => JSON.parse(fs.readFileSync(path.join(fakeHome,".morpheus/autopilot", id,"state.json"),"utf8"));
  async function waitFor<T>(predicate: () => T | false, label: string): Promise<T> {
    for(let i=0;i<200;i++) { const value=predicate(); if(value) return value; await new Promise(r=>setTimeout(r,50)); }
    throw new Error(`Timed out: ${label}`);
  }
  const ids: string[] = [];
  try {
    const output = await cli(["start","Reply with autopilot-smoke-ok and do nothing else.", "--local","--base-url",endpoint,"--no-keep-awake"]);
    assert.match(output,/Autopilot started/);
    let id=latest(); ids.push(id);
    const done=await waitFor(()=>!["starting","running"].includes(state(id).status)&&state(id),"completion");
    assert.equal(done.status,"completed",JSON.stringify(done));
    assert.equal(done.response,"autopilot-smoke-ok");
    assert.equal(JSON.parse(await cli(["status",id])).status,"completed");
    const dir=path.join(fakeHome,".morpheus/autopilot",id);
    for(const file of ["state.json","job.json","checkpoint.json","events.jsonl","result.md"]) {
      assert.ok(fs.existsSync(path.join(dir,file)),file);
      assert.equal(fs.statSync(path.join(dir,file)).mode & 0o777,0o600,file);
    }
    assert.equal(fs.statSync(dir).mode & 0o777,0o700);
    console.log("PASS: real CLI detached startup, IPC handoff, mock-provider completion, status, private checkpoints and final result");
    hanging=true; const before=requests;
    await cli(["start","Wait for a response.", "--local","--base-url",endpoint,"--no-keep-awake"]);
    id=latest(); ids.push(id);
    await waitFor(()=>requests>before,"provider started");
    assert.equal(state(id).status,"running");
    assert.match(await cli(["stop",id]),/Stop requested/);
    const stopped=await waitFor(()=>state(id).status==="stopped"&&state(id),"stop");
    assert.equal(stopped.status,"stopped");
    console.log("PASS: separate stop command cancels a detached worker blocked on a provider stream");
    await cli(["start","Wait for a response.", "--local","--base-url",endpoint,"--no-keep-awake","--hours","0.0003"]);
    id=latest(); ids.push(id);
    const limited=await waitFor(()=>state(id).status==="limit_reached"&&state(id),"elapsed limit");
    assert.match(limited.reason!,/Elapsed-time limit/);
    console.log("PASS: elapsed-time deadline aborts an unattended run and reports limit_reached");
  } finally {
    for(const id of ids) {
      const dir=path.join(fakeHome,".morpheus/autopilot",id);
      fs.writeFileSync(path.join(dir,"stop"),"stop");
    }
    for(const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  fs.rmSync(scratch, { recursive: true, force: true });
});
