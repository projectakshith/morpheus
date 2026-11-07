import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { executeHttpRequest } from "../src/tools/http";

test("http_request rejects invalid or missing URLs", async () => {
  await assert.rejects(
    () => executeHttpRequest({ url: "" }),
    /URL is required/
  );
  await assert.rejects(
    () => executeHttpRequest({ url: "ftp://example.com" }),
    /Invalid URL/
  );
});

test("http_request performs GET request and parses JSON body", async () => {
  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.writeHead(200);
    res.end(JSON.stringify({ status: "healthy", version: "1.0.0" }));
  });

  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  try {
    const result = await executeHttpRequest({
      url: `http://127.0.0.1:${port}/health`,
      method: "GET",
    });

    assert.ok(result.output.includes("Status: HTTP/200"));
    assert.ok(result.output.includes('"status": "healthy"'));
    assert.equal(result.metadata?.status, 200);
    assert.equal(result.metadata?.isError, false);
    assert.equal(result.status, "success");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("http_request preserves non-success HTTP responses as observed results", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as import("node:net").AddressInfo;
  try {
    const result = await executeHttpRequest({ url: `http://127.0.0.1:${address.port}/missing` });
    assert.equal(result.status, "observed_http_error");
    assert.equal(result.metadata?.status, 404);
    assert.equal(result.metadata?.isError, false);
    assert.match(result.output, /Status: HTTP\/404/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("http_request reports response provenance and classifies HTML instead of implying source content", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><body>Sign in</body></html>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as import("node:net").AddressInfo;
  const url = `http://127.0.0.1:${address.port}/source.ts`;
  try {
    const result = await executeHttpRequest({ url });
    assert.equal(result.metadata?.url, url);
    assert.equal(result.metadata?.contentType, "text/html; charset=utf-8");
    assert.equal(result.metadata?.responseKind, "html");
    assert.equal(result.metadata?.truncated, false);
    assert.match(result.output, /Response kind: html/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("http_request handles connection refused gracefully", async () => {
  await assert.rejects(
    () => executeHttpRequest({ url: "http://127.0.0.1:49999/does-not-exist" }),
    /Connection refused/
  );
});

test("scoped HTTP checks the engagement and follows in-scope redirects", async () => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { createEngagement } = await import("../src/core/engagement");
  const { executeScopedHttpRequest } = await import("../src/tools/http");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-scoped-http-"));
  const engagement = createEngagement({ target: "127.0.0.1", authorizedBy: "TEST-1", allowPrivateTargets: true });
  const server = http.createServer((req, res) => {
    if (req.url === "/start") {
      res.writeHead(302, { Location: "/final" });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const result = await executeScopedHttpRequest({
      url: `http://127.0.0.1:${port}/start`,
      method: "GET",
    }, engagement, { evidenceRoot: root });
    assert.match(result.output, /status: HTTP\/200/);
    assert.match(result.output, /302 http:\/\/127\.0\.0\.1:\d+\/start/);
    assert.match(result.output, /"ok": true/);
    assert.equal(result.metadata?.status, 200);
    const files = await fs.readdir(path.join(root, "127.0.0.1", "evidence"));
    assert.equal(files.length, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("pinned HTTP keeps the requested host while connecting to the approved address", async () => {
  const { fetchPinnedAddress } = await import("../src/core/pinnedHttp");
  const server = http.createServer((request, response) => {
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.end(request.headers.host ?? "missing-host");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as import("node:net").AddressInfo;
  try {
    const response = await fetchPinnedAddress(`http://fixture.invalid:${address.port}/`, { method: "GET" }, "127.0.0.1");
    assert.equal(await response.text(), `fixture.invalid:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("scoped HTTP propagates caller cancellation to an in-flight request", async () => {
  const { createEngagement } = await import("../src/core/engagement");
  const { executeScopedHttpRequest } = await import("../src/tools/http");
  const controller = new AbortController();
  const engagement = createEngagement({ target: "example.edu", authorizedBy: "TEST-CANCEL" });
  const request = executeScopedHttpRequest({ url: "https://example.edu/", method: "GET" }, engagement, {
    signal: controller.signal,
    fetchImpl: async (_url, init) => await new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal as AbortSignal;
      const abort = () => reject(new DOMException("aborted", "AbortError"));
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    }),
  });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(request, /cancelled/);
});

test("scoped HTTP blocks a redirect that leaves the engagement", async () => {
  const { createEngagement } = await import("../src/core/engagement");
  const { executeScopedHttpRequest } = await import("../src/tools/http");
  const os = await import("node:os");
  const engagement = createEngagement({ target: "127.0.0.1", authorizedBy: "TEST-2", allowPrivateTargets: true });
  let finalRequests = 0;
  const server = http.createServer((req, res) => {
    if (req.url === "/hop") {
      res.writeHead(302, { Location: `http://localhost:${(server.address() as { port: number }).port}/final` });
      res.end();
      return;
    }
    finalRequests++;
    res.writeHead(200);
    res.end("should not run");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    await assert.rejects(
      () => executeScopedHttpRequest({ url: `http://127.0.0.1:${port}/hop`, method: "GET" }, engagement, {
        evidenceRoot: os.tmpdir(),
      }),
      /Scope denied|not in scope/
    );
    assert.equal(finalRequests, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("scoped HTTP rejects methods outside the engagement", async () => {
  const { createEngagement } = await import("../src/core/engagement");
  const { executeScopedHttpRequest } = await import("../src/tools/http");
  const engagement = createEngagement({ target: "127.0.0.1", authorizedBy: "TEST-3", allowPrivateTargets: true });
  await assert.rejects(
    () => executeScopedHttpRequest({ url: "http://127.0.0.1:1/", method: "POST" }, engagement),
    /Method POST is not allowed/
  );
});

test("scoped HTTP rejects credential URLs and Host overrides", async () => {
  const { createEngagement } = await import("../src/core/engagement");
  const { executeScopedHttpRequest } = await import("../src/tools/http");
  const engagement = createEngagement({ target: "127.0.0.1", authorizedBy: "TEST-4", allowPrivateTargets: true });
  await assert.rejects(
    () => executeScopedHttpRequest({ url: "http://user:pass@127.0.0.1/", method: "GET" }, engagement),
    /Credentials in the URL/
  );
  await assert.rejects(
    () => executeScopedHttpRequest({ url: "http://127.0.0.1/", method: "GET", headers: { Host: "evil.example" } }, engagement),
    /Header Host is not allowed/
  );
});

test("scoped HTTP redacts sensitive request headers in evidence", async () => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { createEngagement } = await import("../src/core/engagement");
  const { executeScopedHttpRequest } = await import("../src/tools/http");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-scoped-http-redact-"));
  const engagement = createEngagement({ target: "127.0.0.1", authorizedBy: "TEST-5", allowPrivateTargets: true });
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ api_key: "bodysecret", note: "token=bodytoken" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const result = await executeScopedHttpRequest({
      url: `http://127.0.0.1:${port}/`,
      method: "GET",
      headers: { Authorization: "Bearer supersecret" },
    }, engagement, { evidenceRoot: root });
    const evidencePath = String(result.metadata?.evidence ?? "");
    assert.ok(evidencePath);
    const evidence = await fs.readFile(evidencePath, "utf8");
    const evidenceRecord = JSON.parse(evidence);
    const safeBody = JSON.parse(evidenceRecord.body);
    assert.match(evidence, /"Authorization": "\[redacted\]"/);
    assert.deepEqual(safeBody, { api_key: "[REDACTED]", note: "token=[REDACTED]" });
    assert.doesNotMatch(evidence, /supersecret/);
    assert.doesNotMatch(evidence, /bodysecret|bodytoken/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("scoped HTTP neutralizes terminal escape sequences from target bodies", async () => {
  const { createEngagement } = await import("../src/core/engagement");
  const { executeScopedHttpRequest } = await import("../src/tools/http");
  const engagement = createEngagement({ target: "127.0.0.1", authorizedBy: "TEST-6", allowPrivateTargets: true });
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("\u001b[31mowned\u001b[0m");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    const result = await executeScopedHttpRequest({
      url: `http://127.0.0.1:${port}/`,
      method: "GET",
    }, engagement, { evidenceRoot: await import("node:os").then((os) => os.tmpdir()) });
    assert.doesNotMatch(result.output, /\u001b\[/);
    assert.match(result.output, /\[ansi\]owned\[ansi\]/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("scoped HTTP strips credentials when a redirect changes origin", async () => {
  const { createEngagement } = await import("../src/core/engagement");
  const { executeScopedHttpRequest } = await import("../src/tools/http");
  const engagement = createEngagement({ target: "127.0.0.1", authorizedBy: "TEST-7", allowPrivateTargets: true });
  let finalAuthorization: string | undefined;
  let firstAuthorization: string | undefined;
  const finalServer = http.createServer((req, res) => {
    finalAuthorization = req.headers.authorization;
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("final");
  });
  await new Promise<void>((resolve) => finalServer.listen(0, "127.0.0.1", resolve));
  const finalPort = (finalServer.address() as { port: number }).port;
  const firstServer = http.createServer((req, res) => {
    firstAuthorization = req.headers.authorization;
    res.writeHead(302, { Location: `http://127.0.0.1:${finalPort}/final` });
    res.end();
  });
  await new Promise<void>((resolve) => firstServer.listen(0, "127.0.0.1", resolve));
  const firstPort = (firstServer.address() as { port: number }).port;
  try {
    const result = await executeScopedHttpRequest({
      url: `http://127.0.0.1:${firstPort}/start`,
      method: "GET",
      headers: { Authorization: "Bearer supersecret", Cookie: "session=secret" },
    }, engagement, { evidenceRoot: await import("node:os").then((os) => os.tmpdir()) });
    assert.equal(firstAuthorization, "Bearer supersecret");
    assert.equal(finalAuthorization, undefined);
    assert.match(result.output, /status: HTTP\/200/);
  } finally {
    await new Promise<void>((resolve) => firstServer.close(() => resolve()));
    await new Promise<void>((resolve) => finalServer.close(() => resolve()));
  }
});

test("scoped HTTP blocks hostnames resolving private unless the scope allows it", async () => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  const { createEngagement } = await import("../src/core/engagement");
  const { executeScopedHttpRequest, isPrivateAddress } = await import("../src/tools/http");
  assert.equal(isPrivateAddress("127.0.0.1"), true);
  assert.equal(isPrivateAddress("::1"), true);
  assert.equal(isPrivateAddress("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateAddress("169.254.169.254"), true);
  assert.equal(isPrivateAddress("8.8.8.8"), false);
  const blocked = createEngagement({ target: "example.edu", authorizedBy: "TEST-8" });
  let literalTransportCalled = false;
  await assert.rejects(
    () => executeScopedHttpRequest(
      { url: "http://127.0.0.1/", method: "GET" },
      createEngagement({ target: "127.0.0.1", authorizedBy: "TEST-8" }),
      { fetchImpl: async () => { literalTransportCalled = true; return new Response("unexpected"); } }
    ),
    /private or link-local/
  );
  assert.equal(literalTransportCalled, false);
  await assert.rejects(
    () => executeScopedHttpRequest(
      { url: "https://example.edu/", method: "GET" },
      blocked,
      { resolveHost: async () => ["10.0.0.7"] }
    ),
    /private or link-local/
  );
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-scoped-http-private-"));
  try {
    const allowed = createEngagement({ target: "example.edu", authorizedBy: "TEST-8", allowPrivateTargets: true });
    const result = await executeScopedHttpRequest(
      { url: "https://example.edu/", method: "GET" },
      allowed,
      {
        fetchImpl: async () => new Response("ok", { status: 200, headers: { "Content-Type": "text/plain" } }),
        resolveHost: async () => ["10.0.0.7"],
        evidenceRoot: root,
      }
    );
    assert.match(result.output, /status: HTTP\/200/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("http_request timeout covers a stalled response body", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.write("partial body");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as import("node:net").AddressInfo;
  try {
    await assert.rejects(executeHttpRequest({ url: `http://127.0.0.1:${address.port}`, timeoutMs: 100 }), /timed out/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("http_request propagates cancellation after response headers", async () => {
  const controller = new AbortController();
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.write("partial body");
    setTimeout(() => controller.abort(), 25);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as import("node:net").AddressInfo;
  try {
    const result = await executeHttpRequest({ url: `http://127.0.0.1:${address.port}` }, controller.signal);
    assert.equal(result.metadata?.cancelled, true);
    assert.equal(result.metadata?.isError, true);
    assert.equal(result.status, "cancelled");
    assert.equal(result.metadata?.effect, "unknown");
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
