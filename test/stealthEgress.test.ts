import test from "node:test";
import assert from "node:assert/strict";
import {
  bindStealthEgress,
  sanitizeProxyEnvironment,
  type EgressProfile,
  type ProviderTransportSupport,
} from "../src/security/runtime/stealthEgress";

const nativeHttp: ProviderTransportSupport = {
  httpProxy: true,
  socks5RemoteDns: true,
  namespace: false,
  tcp: true,
  udp: false,
  rawSockets: false,
};

const socksProfile: EgressProfile = {
  schemaVersion: 1,
  id: "engagement-proxy",
  route: "socks5h",
  endpoint: "socks5h://127.0.0.1:19050",
  dnsPolicy: "remote-only",
  requirement: "proxy-required",
};

test("stealth egress binds a remote-DNS SOCKS profile without exposing credentials", () => {
  const binding = bindStealthEgress(socksProfile, nativeHttp);

  assert.equal(binding.route, "socks5h");
  assert.equal(binding.proxyUrl, "socks5h://127.0.0.1:19050");
  assert.equal(binding.directFallback, false);
  assert.equal(binding.dnsPolicy, "remote-only");
  assert.match(binding.profileFingerprint, /^[a-f0-9]{64}$/);
});

test("stealth egress fails closed when a provider cannot carry the required route", () => {
  const unsupported: ProviderTransportSupport = {
    httpProxy: false,
    socks5RemoteDns: false,
    namespace: false,
    tcp: true,
    udp: true,
    rawSockets: true,
  };

  assert.throws(
    () => bindStealthEgress(socksProfile, unsupported),
    error => error instanceof Error && error.message === "EGRESS_UNSUPPORTED: provider does not support remote-DNS SOCKS routing.",
  );
});

test("stealth egress rejects local DNS for proxy-required profiles", () => {
  assert.throws(
    () => bindStealthEgress({ ...socksProfile, dnsPolicy: "local" }, nativeHttp),
    error => error instanceof Error && error.message === "EGRESS_LEAK_DETECTED: proxy-required profiles must not use local DNS.",
  );
});

test("stealth egress rejects credentials embedded in profile endpoints", () => {
  assert.throws(
    () => bindStealthEgress({ ...socksProfile, endpoint: "socks5h://user:secret@127.0.0.1:19050" }, nativeHttp),
    error => error instanceof Error && error.message === "EGRESS_PROFILE_INVALID: endpoint credentials must use an opaque credential reference.",
  );
});

test("proxy environment sanitation removes ambient routes and preserves unrelated variables", () => {
  const sanitized = sanitizeProxyEnvironment({
    PATH: "/usr/bin",
    HTTP_PROXY: "http://ambient.invalid:8080",
    https_proxy: "http://ambient.invalid:8080",
    ALL_PROXY: "socks5://ambient.invalid:1080",
    no_proxy: "localhost",
    TOKEN: "retained",
  });

  assert.deepEqual(sanitized, { PATH: "/usr/bin", TOKEN: "retained" });
});

test("direct profiles remain explicit and never inherit ambient proxy variables", () => {
  const binding = bindStealthEgress({
    schemaVersion: 1,
    id: "explicit-direct",
    route: "direct",
    dnsPolicy: "system",
    requirement: "direct-allowed",
  }, nativeHttp);

  assert.equal(binding.route, "direct");
  assert.equal(binding.proxyUrl, undefined);
  assert.equal(binding.directFallback, false);
});
