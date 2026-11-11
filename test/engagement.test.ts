import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  checkTarget,
  createEngagement,
  engagementPath,
  loadEngagement,
  normalizeHost,
  normalizeMethods,
  saveEngagement,
  validateEngagement,
} from "../src/core/engagement";

const NOW = new Date("2026-01-01T00:00:00.000Z");

test("hosts and methods normalize", () => {
  assert.equal(normalizeHost("https://API.Example.edu:8443/login"), "api.example.edu");
  assert.equal(normalizeHost("example.edu."), "example.edu");
  assert.equal(normalizeHost("user:pass@example.edu"), "");
  assert.equal(normalizeHost("not a host"), "");
  assert.deepEqual(normalizeMethods(["get", "GET", "post", "bogus"]), ["GET", "POST"]);
});

test("engagement creation applies safe defaults", () => {
  const engagement = createEngagement({ target: "example.edu", authorizedBy: "ENG-1" }, NOW);
  assert.equal(engagement.target, "example.edu");
  assert.deepEqual(engagement.allowedMethods, ["GET", "HEAD"]);
  assert.equal(engagement.maxRequestsPerSecond, 5);
  assert.equal(engagement.maxTotalRequests, 1000);
  assert.equal(engagement.expiresAt, "2026-01-31T00:00:00.000Z");
  assert.deepEqual(engagement.allowedHosts, ["example.edu"]);
  assert.equal(engagement.allowPrivateTargets, false);
});

test("creation requires authorization and a valid target", () => {
  assert.throws(() => createEngagement({ target: "", authorizedBy: "ENG-1" }, NOW));
  assert.throws(() => createEngagement({ target: "example.edu", authorizedBy: "" }, NOW));
});

test("scope allows exact host grants and explicit wildcard grants", () => {
  const engagement = createEngagement({ target: "example.edu", authorizedBy: "ENG-1" }, NOW);
  assert.equal(checkTarget(engagement, "example.edu", "GET", NOW).allowed, true);
  assert.equal(checkTarget(engagement, "https://api.example.edu/users", "HEAD", NOW).allowed, false);
  const wildcard = createEngagement({ target: "example.edu", authorizedBy: "ENG-1", allowedHosts: ["example.edu", "*.example.edu"] }, NOW);
  assert.equal(checkTarget(wildcard, "https://api.example.edu/users", "HEAD", NOW).allowed, true);
  assert.equal(checkTarget(wildcard, "https://deep.api.example.edu/users", "HEAD", NOW).allowed, true);
  assert.equal(checkTarget(engagement, "other.example", "GET", NOW).allowed, false);
});

test("URL grants constrain scheme and port to the approved origin", () => {
  const engagement = createEngagement({ target: "https://example.edu:8443/path", authorizedBy: "ENG-ORIGIN" }, NOW);
  assert.deepEqual(engagement.allowedOrigins, ["https://example.edu:8443"]);
  assert.equal(checkTarget(engagement, "https://example.edu:8443/api", "GET", NOW).allowed, true);
  assert.equal(checkTarget(engagement, "http://example.edu:8443/api", "GET", NOW).allowed, false);
  assert.equal(checkTarget(engagement, "https://example.edu/api", "GET", NOW).allowed, false);
});

test("scope denies unlisted methods and expired engagements", () => {
  const engagement = createEngagement({ target: "example.edu", authorizedBy: "ENG-1" }, NOW);
  assert.equal(checkTarget(engagement, "example.edu", "POST", NOW).allowed, false);
  const later = new Date("2026-03-01T00:00:00.000Z");
  assert.equal(checkTarget(engagement, "example.edu", "GET", later).allowed, false);
});

test("validation rejects expired, inverted, over-rate, and out-of-scope host records", () => {
  const base = {
    id: "engagement-1",
    target: "example.edu",
    authorizedBy: "ENG-1",
    allowedHosts: ["example.edu"],
    allowedMethods: ["GET"],
    maxRequestsPerSecond: 5,
    allowPrivateTargets: false,
    createdAt: NOW.toISOString(),
    expiresAt: "2026-01-02T00:00:00.000Z",
  };
  assert.equal(validateEngagement({ ...base, expiresAt: NOW.toISOString() }), null);
  assert.equal(validateEngagement({ ...base, expiresAt: "2025-12-31T00:00:00.000Z" }), null);
  assert.equal(validateEngagement({ ...base, maxRequestsPerSecond: 51 }), null);
  assert.equal(validateEngagement({ ...base, maxTotalRequests: 100_001 }), null);
  assert.equal(validateEngagement({ ...base, allowedHosts: ["example.edu", "evil.com"] }), null);
});

test("invalid records are rejected", () => {
  assert.equal(validateEngagement(null), null);
  assert.equal(validateEngagement({ target: "example.edu" }), null);
  assert.equal(
    validateEngagement({
      target: "example.edu",
      authorizedBy: "ENG-1",
      allowedHosts: ["example.edu"],
      allowedMethods: ["GET"],
      maxRequestsPerSecond: 0,
      createdAt: NOW.toISOString(),
      expiresAt: NOW.toISOString(),
    }),
    null
  );
});

test("engagements save and load from the workspace", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-engagement-"));
  try {
    const engagement = createEngagement({ target: "example.edu", authorizedBy: "ENG-1", allowPrivateTargets: true }, NOW);
    const filePath = await saveEngagement(engagement, dir);
    assert.equal(filePath, engagementPath(dir));
    const loaded = await loadEngagement(dir);
    assert.equal(loaded?.id, engagement.id);
    assert.equal(loaded?.target, "example.edu");
    assert.equal(loaded?.allowPrivateTargets, true);
    const mode = (await fs.stat(filePath)).mode & 0o777;
    assert.equal(mode, 0o600);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("a missing or malformed scope file loads as null", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-engagement-"));
  try {
    assert.equal(await loadEngagement(dir), null);
    await fs.mkdir(path.dirname(engagementPath(dir)), { recursive: true });
    await fs.writeFile(engagementPath(dir), "{not json", "utf8");
    assert.equal(await loadEngagement(dir), null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("authorization references are single-line and bounded", async () => {
  const { normalizeAuthorizationReference, createEngagement } = await import("../src/core/engagement");
  assert.equal(normalizeAuthorizationReference(" ENG-1\n\t APPROVED "), "ENG-1 APPROVED");
  assert.equal(normalizeAuthorizationReference("x".repeat(300)).length, 200);
  const engagement = createEngagement({
    target: "example.edu",
    authorizedBy: "  ENG\n42  ",
  });
  assert.equal(engagement.authorizedBy, "ENG 42");
});

test("scope cannot be widened with host suffix or userinfo tricks", () => {
  const engagement = createEngagement({ target: "example.edu", authorizedBy: "ENG-1" }, NOW);
  const denied = [
    "https://example.edu.evil.com/",
    "https://evil-example.edu/",
    "https://example.edu@evil.com/",
    "https://evil.com#@example.edu/",
    "https://evil.com/?next=example.edu",
    "http://2130706433/",
  ];
  for (const target of denied) {
    assert.equal(checkTarget(engagement, target, "GET", NOW).allowed, false, target);
  }
  assert.equal(checkTarget(engagement, "https://sub.example.edu/", "GET", NOW).allowed, false);
  assert.equal(checkTarget(engagement, "https://example.edu./", "GET", NOW).allowed, true);
});
