import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import { executeReconCapability, resetBudgetLedgers, type ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import { injectionProbeDriver } from "../src/security/providers/nativeInjectionProbe";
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

/** Echo server with simulated vulnerable behaviours keyed on the q value. */
async function startProbeServer(): Promise<{ baseUrl: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const q = url.searchParams.get("q") ?? "";
    const send = (body: string) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(body);
    };
    if (q.includes("pg_sleep")) {
      setTimeout(() => send("ok"), 2100);
    } else if (q.includes("sleep 2")) {
      setTimeout(() => send("ok"), 2100);
    } else if (q === "'") {
      send("You have an error in your SQL syntax; check the manual near ''");
    } else if (q === "{{7*7}}") {
      send("<div>result: 49</div>");
    } else {
      send(`<div>echo: ${q}</div>`);
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { baseUrl: `http://127.0.0.1:${port}/search`, close: () => server.close() };
}

test("injection.probe is registered as a native capability with no binary", () => {
  const entry = resolveDriver("injection.probe");
  assert.ok(entry);
  assert.equal(entry!.driver.id, "native-injection-probe");
  assert.equal(entry!.driver.native !== undefined, true);
  assert.equal(entry!.requirement.executables.length, 0);
});

test("build validates technique/param/url and counts requests per technique", () => {
  const ctx = { workspaceRoot: "/tmp" };
  assert.throws(() => injectionProbeDriver.build({ url: "https://example.edu/s", param: "q", technique: "nope" }, ctx), /technique must be one of/);
  assert.throws(() => injectionProbeDriver.build({ url: "https://example.edu/s", param: "q&admin=1", technique: "ssti" }, ctx), /plain parameter name/);
  assert.throws(() => injectionProbeDriver.build({ param: "q", technique: "ssti" }, ctx), /valid absolute/);
  assert.equal(injectionProbeDriver.build({ url: "https://example.edu/s", param: "q", technique: "sql-time" }, ctx).requests, 4);
  assert.equal(injectionProbeDriver.build({ url: "https://example.edu/s", param: "q", technique: "ssti" }, ctx).requests, 2);
});

test("sql-error technique supports only on a controlled error-signature difference", async () => {
  const { baseUrl, close } = await startProbeServer();
  try {
    const result = await injectionProbeDriver.native!.run({
      args: { url: baseUrl, param: "q", technique: "sql-error" },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    const attrs = result.observations[0].attributes;
    assert.equal(attrs.verdict, "supported");
    assert.equal(attrs.supportedBy, "single-quote");
    assert.equal(attrs.baseline.sqlErrorSignature, false);
  } finally {
    close();
  }
});

test("ssti technique detects template arithmetic evaluation", async () => {
  const { baseUrl, close } = await startProbeServer();
  try {
    const result = await injectionProbeDriver.native!.run({
      args: { url: baseUrl, param: "q", technique: "ssti" },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    assert.equal(result.observations[0].attributes.verdict, "supported");
    assert.equal(result.observations[0].attributes.supportedBy, "jinja-arithmetic");
  } finally {
    close();
  }
});

test("xss-reflect reports reflection with the not-execution caveat", async () => {
  const { baseUrl, close } = await startProbeServer();
  try {
    const result = await injectionProbeDriver.native!.run({
      args: { url: baseUrl, param: "q", technique: "xss-reflect" },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    assert.equal(result.observations[0].attributes.verdict, "supported");
    assert.match(result.notes.join("\n"), /reflection alone is not execution/);
  } finally {
    close();
  }
});

test("sql-time technique detects the sleep delta against the control timing", async () => {
  const { baseUrl, close } = await startProbeServer();
  try {
    const result = await injectionProbeDriver.native!.run({
      args: { url: baseUrl, param: "q", technique: "sql-time", timeoutMs: 20000 },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    const attrs = result.observations[0].attributes;
    assert.equal(attrs.verdict, "supported");
    assert.equal(attrs.supportedBy, "pg-sleep");
  } finally {
    close();
  }
});

test("cmdi-time technique detects shell sleep delta", async () => {
  const { baseUrl, close } = await startProbeServer();
  try {
    const result = await injectionProbeDriver.native!.run({
      args: { url: baseUrl, param: "q", technique: "cmdi-time", timeoutMs: 20000 },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    assert.equal(result.observations[0].attributes.verdict, "supported");
  } finally {
    close();
  }
});

test("a hardened endpoint yields contradicted for every quick technique", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<div>static safe response</div>");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    for (const technique of ["sql-error", "ssti", "xss-reflect"] as const) {
      const result = await injectionProbeDriver.native!.run({
        args: { url: `http://127.0.0.1:${port}/search`, param: "q", technique },
        engagement: engagementFor(),
        outputDirectory: "/tmp",
      });
      assert.equal(result.observations[0].attributes.verdict, "contradicted", technique);
      assert.equal(result.observations[0].attributes.supportedBy, null, technique);
    }
  } finally {
    server.close();
  }
});

test("the executor runs injection.probe end to end", async () => {
  resetBudgetLedgers();
  const { baseUrl, close } = await startProbeServer();
  try {
    const deps: ReconExecutionDeps = {
      loadEngagement: async () => engagementFor(),
      ledgerFor: () => new BudgetLedger({
        requests: 5000, durationMs: 60_000, dataBytes: 1_000_000, concurrency: 4, targets: 10,
      }),
      writeEvidence: async (_host, _payload, invocationId) => `/tmp/${invocationId}.json`,
    };
    const result = await executeReconCapability({
      capability: "injection.probe",
      invocationId: "inj-1",
      arguments: { url: baseUrl, param: "q", technique: "ssti" },
      cwd: process.cwd(),
    }, deps);
    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.observations[0]?.attributes.verdict, "supported");
  } finally {
    close();
  }
});
