import http from "node:http";
import net from "node:net";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";

/**
 * Real loopback fixtures for egress tests.
 *
 * A client-side status code cannot prove which resolver was used, so the proxy
 * fixtures expose their own connection log: the proxy is the only party that can
 * testify that it resolved a target name. Nothing here reaches beyond
 * 127.0.0.1, and the SOCKS server is the operator-installed `microsocks`
 * binary, skipped explicitly when it is absent.
 */

const MICROSOCKS = spawnSync("sh", ["-c", "command -v microsocks"], { encoding: "utf8" }).stdout.trim();

export const SOCKS_SKIP = MICROSOCKS ? false : "microsocks is not installed";

export async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as net.AddressInfo;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return address.port;
}

export async function waitForListener(port: number, timeoutMs = 5000): Promise<void> {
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

export interface OriginFixture {
  url: string;
  port: number;
  /** Number of requests the origin actually served. */
  readonly hits: number;
  close(): Promise<void>;
}

export async function startOrigin(handler?: http.RequestListener): Promise<OriginFixture> {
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

export interface ProxyFixture {
  port: number;
  /** Lines the proxy itself emitted, e.g. `client[4] ... connected to <host>:<port>`. */
  log: string[];
  close(): Promise<void>;
}

/** A real SOCKS5 server; its log is the only trustworthy DNS witness. */
export async function startSocksProxy(credentials?: { username: string; password: string }): Promise<ProxyFixture> {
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
export async function startConnectProxy(): Promise<ProxyFixture> {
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
