import test from "node:test";
import assert from "node:assert/strict";
import { preflightEgress, type EgressPreflightReceipt } from "../src/security/runtime/egressPreflight";
import type { EgressProfile } from "../src/security/runtime/stealthEgress";

const profile: EgressProfile = {
  schemaVersion: 1,
  id: "preflight-socks",
  route: "socks5h",
  endpoint: "socks5h://127.0.0.1:19070",
  dnsPolicy: "remote-only",
  requirement: "proxy-required",
};

const support = {
  httpProxy: false,
  socks5RemoteDns: true,
  namespace: false,
  tcp: true,
  udp: false,
  rawSockets: false,
  remoteDns: true,
  proxyArgument: { flag: "-proxy", form: "url" as const },
};

test("preflight validates a bound route without contacting a target", () => {
  const receipt = preflightEgress({ profile, egress: support, now: 1_700_000_000_000, ttlMs: 30_000 });
  assert.equal(receipt.profileId, "preflight-socks");
  assert.equal(receipt.route, "socks5h");
  assert.equal(receipt.checkedAt, "2023-11-14T22:13:20.000Z");
  assert.equal(receipt.expiresAt, "2023-11-14T22:13:50.000Z");
  assert.equal(receipt.directFallback, false);
  assert.equal("endpoint" in receipt, false);
});

test("preflight rejects invalid or incompatible routes before an operation", () => {
  assert.throws(
    () => preflightEgress({ profile: { ...profile, dnsPolicy: "local" }, egress: support }),
    /EGRESS_LEAK_DETECTED/,
  );
  assert.throws(
    () => preflightEgress({ profile, egress: { ...support, socks5RemoteDns: false } }),
    /EGRESS_UNSUPPORTED/,
  );
});

test("preflight refuses non-positive or oversized TTLs", () => {
  assert.throws(() => preflightEgress({ profile, egress: support, ttlMs: 0 }), /EGRESS_PROFILE_INVALID/);
  assert.throws(() => preflightEgress({ profile, egress: support, ttlMs: 3_600_001 }), /EGRESS_PROFILE_INVALID/);
});

test("preflight receipts have a closed sanitized shape", () => {
  const receipt: EgressPreflightReceipt = preflightEgress({ profile, egress: support });
  assert.deepEqual(Object.keys(receipt).sort(), [
    "checkedAt", "directFallback", "dnsPolicy", "expiresAt", "profileFingerprint", "profileId", "route",
  ]);
});
