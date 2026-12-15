import test from "node:test";
import assert from "node:assert/strict";
import { createEngagement } from "../src/core/engagement";
import {
  waybackDriver,
  ctLogsDriver,
  domainFrom,
  parseWaybackCdx,
  parseCrtSh,
} from "../src/security/providers/nativePassiveOsint";
import { resolveDriver } from "../src/security/providers/registry";
import type { NativeEgressRequest, NativeEgressTransport } from "../src/security/providers/types";

const NOW = new Date();

const engagement = createEngagement({
  target: "example.edu",
  authorizedBy: "ENG-1",
  allowedHosts: ["example.edu"],
  allowPrivateTargets: true,
  maxTotalRequests: 5000,
}, NOW);

function recordingEgress(body: string): { transport: NativeEgressTransport; requests: NativeEgressRequest[] } {
  const requests: NativeEgressRequest[] = [];
  return {
    requests,
    transport: {
      request: async input => {
        requests.push(input);
        return {
          status: 200,
          text: body,
          bodySha256: "0".repeat(64),
          bodyLength: body.length,
          truncated: false,
          headers: {},
        };
      },
    },
  };
}

const CDX_BODY = JSON.stringify([
  ["original"],
  ["https://example.edu/old-login"],
  ["https://example.edu/old-login"],
  ["https://example.edu/wp-admin/"],
]);

const CRT_BODY = JSON.stringify([
  { name_value: "www.example.edu\napi.example.edu", common_name: "example.edu" },
  { name_value: "*.example.edu", common_name: "example.edu" },
]);

test("osint capabilities are registered as native drivers with no binary", () => {
  for (const [capability, id] of [["osint.wayback", "native-wayback-cdx"], ["osint.ctlogs", "native-ctlogs"]] as const) {
    const entry = resolveDriver(capability);
    assert.ok(entry, capability);
    assert.equal(entry!.driver.id, id);
    assert.equal(entry!.driver.native !== undefined, true);
    assert.equal(entry!.requirement.executables.length, 0);
    assert.equal(entry!.family, "native");
  }
});

test("parseWaybackCdx skips the header row, dedupes, and respects the limit", () => {
  assert.deepEqual(parseWaybackCdx(CDX_BODY, 500), [
    "https://example.edu/old-login",
    "https://example.edu/wp-admin/",
  ]);
  assert.deepEqual(parseWaybackCdx(CDX_BODY, 1), ["https://example.edu/old-login"]);
  assert.deepEqual(parseWaybackCdx("not json", 5), []);
});

test("parseCrtSh splits multi-name values, keeps wildcards, and dedupes", () => {
  assert.deepEqual(parseCrtSh(CRT_BODY, 500), [
    "www.example.edu",
    "api.example.edu",
    "example.edu",
    "*.example.edu",
  ]);
  assert.deepEqual(parseCrtSh("[]", 5), []);
});

test("domainFrom normalizes case and rejects schemes, paths, and ports", () => {
  assert.equal(domainFrom({ domain: "Example.EDU" }), "example.edu");
  assert.throws(() => domainFrom({ domain: "https://example.edu/x" }), /bare hostname/);
  assert.throws(() => domainFrom({ domain: "example.edu:8443" }), /bare hostname/);
  assert.throws(() => domainFrom({}), /domain is required/);
});

test("wayback run queries the CDX index through the bound transport and never touches the target", async () => {
  const { transport, requests } = recordingEgress(CDX_BODY);
  const result = await waybackDriver.native!.run({
    args: { domain: "example.edu" },
    engagement,
    outputDirectory: "/tmp",
    egress: transport,
  });
  assert.equal(requests.length, 1);
  const url = new URL(requests[0].url);
  assert.equal(url.hostname, "web.archive.org");
  assert.equal(url.searchParams.get("url"), "example.edu/*");
  const obs = result.observations[0];
  assert.equal(obs.kind, "wayback_url_set");
  assert.equal(obs.attributes.urlCount, 2);
});

test("ctlogs run queries crt.sh through the bound transport", async () => {
  const { transport, requests } = recordingEgress(CRT_BODY);
  const result = await ctLogsDriver.native!.run({
    args: { domain: "example.edu" },
    engagement,
    outputDirectory: "/tmp",
    egress: transport,
  });
  const url = new URL(requests[0].url);
  assert.equal(url.hostname, "crt.sh");
  assert.equal(url.searchParams.get("q"), "%.example.edu");
  const obs = result.observations[0];
  assert.equal(obs.kind, "ct_hostname_set");
  assert.equal(obs.attributes.hostnameCount, 4);
});

test("both lookups refuse a domain outside the engagement before any request", async () => {
  for (const driver of [waybackDriver, ctLogsDriver]) {
    const { transport, requests } = recordingEgress("[]");
    await assert.rejects(
      () => driver.native!.run({
        args: { domain: "other-victim.example" },
        engagement,
        outputDirectory: "/tmp",
        egress: transport,
      }),
      /Scope denied/,
    );
    assert.equal(requests.length, 0);
  }
});
