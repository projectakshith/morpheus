import test from "node:test";
import assert from "node:assert/strict";
import {
  CapabilityCatalog,
  type CapabilityProvider,
} from "../src/security/capabilities";

const providers: CapabilityProvider[] = [
  {
    id: "native-dns",
    capability: "dns.enumerate",
    kind: "native",
    quality: { coverage: 55, accuracy: 90, control: 95, recovery: 80 },
    features: ["a", "aaaa", "mx", "ns"],
    readiness: { state: "available" },
  },
  {
    id: "dnsx",
    capability: "dns.enumerate",
    kind: "external",
    quality: { coverage: 88, accuracy: 92, control: 90, recovery: 85 },
    features: ["a", "aaaa", "cname", "mx", "ns", "txt", "soa", "caa", "srv"],
    readiness: { state: "validated", version: "1.2.2" },
  },
  {
    id: "dnsx-unavailable",
    capability: "dns.enumerate",
    kind: "external",
    quality: { coverage: 99, accuracy: 99, control: 99, recovery: 99 },
    features: ["a", "aaaa", "cname", "mx", "ns", "txt", "soa", "caa", "srv"],
    readiness: { state: "unavailable", reason: "binary missing" },
  },
];

test("capability selection chooses the highest-quality ready provider", () => {
  const catalog = new CapabilityCatalog(providers);
  const selection = catalog.select({
    capability: "dns.enumerate",
    requiredFeatures: ["a", "txt"],
  });

  assert.equal(selection.provider.id, "dnsx");
  assert.equal(selection.provider.readiness.state, "validated");
  assert.deepEqual(selection.rejected.map(item => [item.providerId, item.reason]), [
    ["native-dns", "missing features: txt"],
    ["dnsx-unavailable", "provider unavailable: binary missing"],
  ]);
});

test("capability selection is deterministic when quality scores tie", () => {
  const tied: CapabilityProvider[] = [
    {
      id: "z-provider",
      capability: "subdomains.passive",
      kind: "external",
      quality: { coverage: 90, accuracy: 90, control: 90, recovery: 90 },
      features: ["passive"],
      readiness: { state: "available" },
    },
    {
      id: "a-provider",
      capability: "subdomains.passive",
      kind: "external",
      quality: { coverage: 90, accuracy: 90, control: 90, recovery: 90 },
      features: ["passive"],
      readiness: { state: "available" },
    },
  ];

  assert.equal(new CapabilityCatalog(tied).select({ capability: "subdomains.passive" }).provider.id, "a-provider");
});

test("capability selection reports every rejected provider when no implementation qualifies", () => {
  const catalog = new CapabilityCatalog(providers);

  assert.throws(
    () => catalog.select({ capability: "dns.enumerate", requiredFeatures: ["dnssec"] }),
    error => {
      assert.match(String(error), /No ready provider satisfies dns\.enumerate/);
      assert.match(String(error), /native-dns: missing features: dnssec/);
      assert.match(String(error), /dnsx: missing features: dnssec/);
      assert.match(String(error), /dnsx-unavailable: provider unavailable: binary missing/);
      return true;
    },
  );
});

test("catalog rejects duplicate provider identities", () => {
  assert.throws(
    () => new CapabilityCatalog([providers[0], { ...providers[0] }]),
    /Duplicate capability provider: native-dns/,
  );
});
