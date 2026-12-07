import test from "node:test";
import assert from "node:assert/strict";
import { createPublicWebResearchAdapters } from "../src/research/publicWeb";

test("public web adapter bounds and validates search results", async () => {
  const adapters = createPublicWebResearchAdapters({ search: async (_query, count) => {
    assert.equal(count, 2);
    return [{ url: "https://example.com/a", title: "A" }, { url: "http://127.0.0.1/" }];
  } });
  await assert.rejects(adapters.search("query", 2), /globally routable/);
});

test("public web adapter rejects non-web URLs and non-public ports", async () => {
  const adapters = createPublicWebResearchAdapters({ search: async () => [{ url: "file:///etc/passwd" }] });
  await assert.rejects(adapters.search("query", 1), /HTTP\(S\)/);
  const privatePort = createPublicWebResearchAdapters({ search: async () => [{ url: "https://example.com:8443/" }] });
  await assert.rejects(privatePort.search("query", 1), /ports 80 and 443/);
});

test("read rejects loopback before making a request", async () => {
  const adapters = createPublicWebResearchAdapters();
  await assert.rejects(adapters.read({ url: "http://[::1]/" }, 1024), /globally routable/);
  await assert.rejects(adapters.read({ url: "http://[::ffff:127.0.0.1]/" }, 1024), /globally routable/);
  await assert.rejects(adapters.read({ url: "http://[2002:7f00:1::]/" }, 1024), /globally routable/);
  await assert.rejects(adapters.read({ url: "http://[2001:0db8:0000:0000:0000:0000:0000:0001]/" }, 1024), /globally routable/);
});
