import test from "node:test";
import assert from "node:assert/strict";
import { WebSocketServer, type WebSocket } from "ws";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import { executeReconCapability, resetBudgetLedgers, type ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import { websocketProbeDriver } from "../src/security/providers/nativeWebsocketProbe";
import { resolveDriver } from "../src/security/providers/registry";

const NOW = new Date();

function engagementFor() {
  return createEngagement({
    target: "127.0.0.1",
    authorizedBy: "ENG-1",
    maxTotalRequests: 5000,
    allowedHosts: ["127.0.0.1"],
    allowPrivateTargets: true,
    permittedEffects: ["read-only", "external"],
  }, NOW);
}

async function startWsServer(echo: boolean): Promise<{ url: string; close: () => Promise<void> }> {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const clients = new Set<WebSocket>();
  wss.on("connection", socket => {
    clients.add(socket);
    socket.on("close", () => clients.delete(socket));
    if (echo) socket.on("message", data => socket.send(data.toString()));
  });
  await new Promise<void>(resolve => wss.once("listening", resolve));
  const port = (wss.address() as { port: number }).port;
  return {
    url: `ws://127.0.0.1:${port}/ws`,
    close: async () => {
      for (const client of clients) client.terminate();
      await new Promise<void>(resolve => wss.close(() => resolve()));
    },
  };
}

test("api.websocket is registered as a native capability with no binary", () => {
  const entry = resolveDriver("api.websocket");
  assert.ok(entry);
  assert.equal(entry!.driver.id, "native-websocket-probe");
  assert.equal(entry!.driver.native !== undefined, true);
  assert.equal(entry!.requirement.executables.length, 0);
});

test("build validates ws/wss URLs", () => {
  assert.throws(() => websocketProbeDriver.build({ url: "https://example.edu/ws" }, { workspaceRoot: "/tmp" }), /only allows ws:\/\/ and wss:\/\//);
  assert.throws(() => websocketProbeDriver.build({ url: "ws://user:pass@example.edu/ws" }, { workspaceRoot: "/tmp" }), /must not embed credentials/);
  assert.throws(() => websocketProbeDriver.build({}, { workspaceRoot: "/tmp" }), /valid absolute/);
});

test("echo server: probe connects, sends, and receives its message back", async () => {
  const { url, close } = await startWsServer(true);
  try {
    const result = await websocketProbeDriver.native!.run({
      args: { url, message: "hello-probe-1", waitMs: 800 },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    const attrs = result.observations[0].attributes;
    assert.equal(attrs.connected, true);
    assert.equal(attrs.echoed, true);
    assert.deepEqual(attrs.messages, ["hello-probe-1"]);
    assert.match(result.notes[0], /including an echo/);
  } finally {
    await close();
  }
});

test("quiet server: connected with zero messages inside the window", async () => {
  const { url, close } = await startWsServer(false);
  try {
    const result = await websocketProbeDriver.native!.run({
      args: { url, waitMs: 600 },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    const attrs = result.observations[0].attributes;
    assert.equal(attrs.connected, true);
    assert.equal(attrs.messagesReceived, 0);
    assert.equal(attrs.echoed, false);
  } finally {
    await close();
  }
});

test("refused endpoint: connected=false with a recorded connect error, no throw", async () => {
  const { url, close } = await startWsServer(true);
  await close();
  const result = await websocketProbeDriver.native!.run({
    args: { url, waitMs: 300 },
    engagement: engagementFor(),
    outputDirectory: "/tmp",
  });
  const attrs = result.observations[0].attributes;
  assert.equal(attrs.connected, false);
  assert.equal(typeof attrs.connectError, "string");
});

test("out-of-scope host is refused before connecting", async () => {
  const engagement = createEngagement({
    target: "example.edu",
    authorizedBy: "ENG-1",
    allowedHosts: ["example.edu"],
    allowPrivateTargets: true,
    maxTotalRequests: 5000,
  }, NOW);
  await assert.rejects(
    () => websocketProbeDriver.native!.run({
      args: { url: "ws://other-victim.example/ws" },
      engagement,
      outputDirectory: "/tmp",
    }),
    /Scope denied/,
  );
});

test("the executor runs api.websocket end to end", async () => {
  resetBudgetLedgers();
  const { url, close } = await startWsServer(true);
  try {
    const deps: ReconExecutionDeps = {
      loadEngagement: async () => engagementFor(),
      ledgerFor: () => new BudgetLedger({
        requests: 5000, durationMs: 60_000, dataBytes: 1_000_000, concurrency: 4, targets: 10,
      }),
      writeEvidence: async (_host, _payload, invocationId) => `/tmp/${invocationId}.json`,
    };
    const result = await executeReconCapability({
      capability: "api.websocket",
      invocationId: "ws-1",
      arguments: { url, message: "executor-probe", waitMs: 800 },
      cwd: process.cwd(),
    }, deps);
    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.observations[0]?.attributes.echoed, true);
  } finally {
    await close();
  }
});
