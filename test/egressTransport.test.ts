import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { bindStealthEgress, type EgressProfile } from "../src/security/runtime/stealthEgress";
import { requestThroughEgress } from "../src/security/runtime/egressTransport";

/**
 * These tests drive real proxies and a real origin server on loopback.
 *
 * A client-side status code cannot prove which resolver was used, so the
 * remote-DNS property is asserted from the proxy's own connection log: the
 * proxy is the only party that can testify that it resolved the target name.
 */

const MICROSOCKS = spawnSync("sh", ["-c", "command -v microsocks"], { encoding: "utf8" }).stdout.trim();
const SOCKS_SKIP = MICROSOCKS ? false : "microsocks is not installed";

const nativeHttpSupport = {
  httpProxy: true,
  socks5RemoteDns: true,
  namespace: false,
  tcp: true,
  udp: false,
  rawSockets: false,
} as const;

const socksProfile: EgressProfile = {
  schemaVersion: 1,
  id: "lab-socks",
  route: "socks5h",
  endpoint: "socks5h://127.0.0.1:1",
  dnsPolicy: "remote-only",
  requirement: "proxy-required",
};

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as net.AddressInfo;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return address.port;
}

async function waitForListener(port: number, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const connected = await new Promise<boolean>(resolve => {
      const socket = net.connect(port, "127.0.0.1");
      socket.once("connect", () => { socket.destroy(); resolve(true); });
      socket.once("error", () => { socket.destroy(); resolve(false); });
    });
    if (connected) return;
    if (Date.now() > deadline) throw new Error(`nothing listened on 127.0.0.1:${port}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

interface Fixture {
  url: string;
  port: number;
  hits: number;
  close(): Promise<void>;
}

async function startOrigin(handler?: http.RequestListener): Promise<Fixture> {
  const state = { hits: 0 };
  const server = http.createServer((req, res) => {
    state.hits += 1;
    if (handler) return handler(req, res);
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("origin-ok");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    get hits() { return state.hits; },
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

interface ProxyFixture {
  port: number;
  log: string[];
  close(): Promise<void>;
}

/** A real SOCKS5 server; its own log is the only trustworthy DNS witness. */
async function startSocksProxy(credentials?: { username: string; password: string }): Promise<ProxyFixture> {
  const port = await freePort();
  const log: string[] = [];
  const argv = ["-p", String(port), "-i", "127.0.0.1"];
  if (credentials) argv.push("-u", credentials.username, "-P", credentials.password);
  const child: ChildProcess = spawn(MICROSOCKS, argv, { stdio: ["ignore", "pipe", "pipe"] });
  const collect = (chunk: Buffer): void => {
    for (const line of chunk.toString("utf8").split("\n")) if (line.trim()) log.push(line.trim());
  };
  child.stdout!.on("data", collect);
  child.stderr!.on("data", collect);
  await waitForListener(port);
  return {
    port,
    log,
    close: async () => {
      child.kill("SIGKILL");
      await new Promise<void>(resolve => child.once("exit", () => resolve()));
    },
  };
}

/** An HTTP CONNECT proxy that records the exact tunnel it was asked to open. */
async function startConnectProxy(): Promise<ProxyFixture> {
  const log: string[] = [];
  const server = http.createServer((_req, res) => { res.writeHead(405); res.end(); });
  server.on("connect", (req, socket, head) => {
    const [host, rawPort] = String(req.url ?? "").split(":");
    log.push(`CONNECT ${host}:${rawPort}`);
    const upstream = net.connect(Number(rawPort), host === "localhost" ? "127.0.0.1" : host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  return { port, log, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

function socksBinding(port: number, credentialRef?: string) {
  return bindStealthEgress(
    { ...socksProfile, endpoint: `socks5h://127.0.0.1:${port}`, ...(credentialRef ? { credentialRef } : {}) },
    nativeHttpSupport,
  );
}

test("socks5h resolves the target host at the proxy, never locally", { skip: SOCKS_SKIP }, async () => {
  const origin = await startOrigin();
  const proxy = await startSocksProxy();
  try {
    const { response, receipt } = await requestThroughEgress(
      { url: `http://localhost:${origin.port}/`, timeoutMs: 5000, maxBodyBytes: 65536 },
      { binding: socksBinding(proxy.port) },
    );

    assert.equal(response.status, 200);
    assert.equal(response.text, "origin-ok");
    assert.equal(receipt.route, "socks5h");
    assert.equal(receipt.dnsPolicy, "remote-only");
    assert.equal(receipt.directFallback, false);
    assert.equal(receipt.authenticated, false);

    // The proxy log is the witness: it resolved `localhost`, not this process.
    assert.ok(
      proxy.log.some(line => line.includes(`connected to localhost:${origin.port}`)),
      `proxy never resolved the target name; log=${JSON.stringify(proxy.log)}`,
    );
  } finally {
    await proxy.close();
    await origin.close();
  }
});

test("http-connect tunnels the request through the proxy", { skip: SOCKS_SKIP }, async () => {
  const origin = await startOrigin();
  const proxy = await startConnectProxy();
  try {
    const binding = bindStealthEgress({
      schemaVersion: 1,
      id: "lab-connect",
      route: "http-connect",
      endpoint: `http://127.0.0.1:${proxy.port}`,
      dnsPolicy: "remote-only",
      requirement: "proxy-required",
    }, nativeHttpSupport);

    const { response, receipt } = await requestThroughEgress(
      { url: `http://127.0.0.1:${origin.port}/`, timeoutMs: 5000, maxBodyBytes: 65536 },
      { binding },
    );

    assert.equal(response.status, 200);
    assert.equal(receipt.route, "http-connect");
    assert.deepEqual(proxy.log, [`CONNECT 127.0.0.1:${origin.port}`]);
  } finally {
    await proxy.close();
    await origin.close();
  }
});

test("a required route with a dead proxy fails closed and never reaches the target directly", { skip: SOCKS_SKIP }, async () => {
  const origin = await startOrigin();
  const deadPort = await freePort();
  try {
    await assert.rejects(
      () => requestThroughEgress(
        { url: `http://127.0.0.1:${origin.port}/`, timeoutMs: 3000, maxBodyBytes: 65536 },
        { binding: socksBinding(deadPort) },
      ),
      error => error instanceof Error && error.message.startsWith("EGRESS_UNAVAILABLE"),
    );
    // The decisive control: the origin saw nothing, so nothing fell back.
    assert.equal(origin.hits, 0, "an unavailable route must not degrade to direct networking");
  } finally {
    await origin.close();
  }
});

test("credential references are resolved for the wire and never appear in the receipt", { skip: SOCKS_SKIP }, async () => {
  const origin = await startOrigin();
  const proxy = await startSocksProxy({ username: "labuser", password: "lab-secret-value" });
  try {
    const { response, receipt } = await requestThroughEgress(
      { url: `http://localhost:${origin.port}/`, timeoutMs: 5000, maxBodyBytes: 65536 },
      {
        binding: socksBinding(proxy.port, "lab-credential"),
        resolveCredential: ref => (ref === "lab-credential" ? { username: "labuser", password: "lab-secret-value" } : null),
      },
    );

    assert.equal(response.status, 200);
    assert.equal(receipt.authenticated, true);
    assert.ok(!JSON.stringify(receipt).includes("lab-secret-value"), "the receipt must never carry credential material");
    assert.ok(!JSON.stringify(receipt).includes("labuser"), "the receipt must never carry a credential identity");
  } finally {
    await proxy.close();
    await origin.close();
  }
});

test("an unresolvable credential reference fails closed instead of probing anonymously", { skip: SOCKS_SKIP }, async () => {
  const origin = await startOrigin();
  const proxy = await startSocksProxy({ username: "labuser", password: "lab-secret-value" });
  try {
    await assert.rejects(
      () => requestThroughEgress(
        { url: `http://localhost:${origin.port}/`, timeoutMs: 3000, maxBodyBytes: 65536 },
        { binding: socksBinding(proxy.port, "missing-credential"), resolveCredential: () => null },
      ),
      error => error instanceof Error && error.message === "EGRESS_UNAVAILABLE: the bound credential reference could not be resolved.",
    );
    assert.equal(origin.hits, 0);
  } finally {
    await proxy.close();
    await origin.close();
  }
});

test("authenticated SOCKS rejects an anonymous client, so the route is really authenticated", { skip: SOCKS_SKIP }, async () => {
  const origin = await startOrigin();
  const proxy = await startSocksProxy({ username: "labuser", password: "lab-secret-value" });
  try {
    // No credentialRef: microsocks refuses the unauthenticated handshake.
    await assert.rejects(
      () => requestThroughEgress(
        { url: `http://localhost:${origin.port}/`, timeoutMs: 3000, maxBodyBytes: 65536 },
        { binding: socksBinding(proxy.port) },
      ),
      error => error instanceof Error && error.message.startsWith("EGRESS_UNAVAILABLE"),
    );
    assert.equal(origin.hits, 0);
  } finally {
    await proxy.close();
    await origin.close();
  }
});

test("an oversized response is cut at the cap instead of being buffered whole", { skip: SOCKS_SKIP }, async () => {
  const chunk = Buffer.alloc(64 * 1024, 0x61);
  const origin = await startOrigin((_req, res) => {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.end(chunk);
  });
  const proxy = await startSocksProxy();
  try {
    const { response } = await requestThroughEgress(
      { url: `http://localhost:${origin.port}/big`, timeoutMs: 5000, maxBodyBytes: 1024 },
      { binding: socksBinding(proxy.port) },
    );

    assert.equal(response.truncated, true);
    assert.equal(response.bodyLength, 1024);
    assert.equal(response.text.length, 1024);
  } finally {
    await proxy.close();
    await origin.close();
  }
});

test("direct profiles stay explicit and open no proxy connection", async () => {
  const origin = await startOrigin();
  try {
    const { response, receipt } = await requestThroughEgress(
      { url: `${origin.url}/`, timeoutMs: 5000, maxBodyBytes: 65536 },
      {
        binding: bindStealthEgress({
          schemaVersion: 1,
          id: "lab-direct",
          route: "direct",
          dnsPolicy: "system",
          requirement: "direct-allowed",
        }, nativeHttpSupport),
      },
    );

    assert.equal(response.status, 200);
    assert.equal(response.text, "origin-ok");
    assert.equal(receipt.route, "direct");
    assert.equal(origin.hits, 1);
  } finally {
    await origin.close();
  }
});

test("a namespace route is refused by this transport instead of silently running direct", () => {
  const binding = bindStealthEgress({
    schemaVersion: 1,
    id: "lab-netns",
    route: "wireguard-netns",
    dnsPolicy: "namespace-only",
    requirement: "isolated-required",
  }, { ...nativeHttpSupport, namespace: true });

  assert.rejects(
    () => requestThroughEgress(
      { url: "http://127.0.0.1:1/", timeoutMs: 1000, maxBodyBytes: 1024 },
      { binding },
    ),
    error => error instanceof Error && error.message.startsWith("EGRESS_UNSUPPORTED"),
  );
});

test("route receipts name the profile without disclosing the proxy endpoint", { skip: SOCKS_SKIP }, async () => {
  const origin = await startOrigin();
  const proxy = await startSocksProxy();
  try {
    const { receipt } = await requestThroughEgress(
      { url: `http://localhost:${origin.port}/`, timeoutMs: 5000, maxBodyBytes: 65536 },
      { binding: socksBinding(proxy.port) },
    );

    assert.equal(receipt.profileId, "lab-socks");
    assert.match(receipt.profileFingerprint, /^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(receipt).includes(String(proxy.port)), "the receipt must not leak the proxy endpoint");
    assert.deepEqual(Object.keys(receipt).sort(), [
      "authenticated", "directFallback", "dnsPolicy", "profileFingerprint", "profileId", "route",
    ]);
  } finally {
    await proxy.close();
    await origin.close();
  }
});

test("the transport module never reads its route from the process environment", () => {
  // A regression guard: routing must come from the binding, never from ambient
  // HTTP_PROXY/ALL_PROXY variables that a shell or CI job could set. The
  // property is the absence of an environment read, not the absence of the
  // words — the module documents this in its header comment.
  const source = fs.readFileSync(
    path.join(process.cwd(), "src/security/runtime/egressTransport.ts"),
    "utf8",
  );
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter(line => !line.trimStart().startsWith("//"))
    .join("\n");
  assert.ok(!/process\.env\b/.test(code), "egressTransport must not consult process.env");
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"]) {
    assert.ok(!code.includes(name), `egressTransport must not read ${name}`);
  }
});
