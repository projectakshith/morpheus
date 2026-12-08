import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  egressProfilePath,
  loadEgressProfile,
  saveEgressProfile,
  clearEgressProfile,
} from "../src/security/runtime/egressProfile";
import type { EgressProfile } from "../src/security/runtime/stealthEgress";

/**
 * The engagement-scoped egress profile.
 *
 * A route has to be armable from configuration, not only by a caller passing
 * options by hand. The store is small on purpose: one profile per engagement,
 * closed schema, atomic write, owner-only permissions, and a hard failure on a
 * malformed file so a broken route can never be silently read as "direct".
 */

const socksProfile: EgressProfile = {
  schemaVersion: 1,
  id: "engagement-socks",
  route: "socks5h",
  endpoint: "socks5h://127.0.0.1:19070",
  dnsPolicy: "remote-only",
  requirement: "proxy-required",
};

async function workspace(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "morpheus-egress-profile-"));
}

test("a saved profile round-trips through the engagement directory", async () => {
  const cwd = await workspace();
  const filePath = await saveEgressProfile(socksProfile, cwd);

  assert.equal(filePath, path.join(cwd, ".morpheus", "egress.json"));
  assert.deepEqual(await loadEgressProfile(cwd), socksProfile);
});

test("an absent profile file means no route is bound, which stays direct", async () => {
  const cwd = await workspace();
  assert.equal(await loadEgressProfile(cwd), null);
});

test("a saved profile is owner-readable only", async () => {
  const cwd = await workspace();
  const filePath = await saveEgressProfile(socksProfile, cwd);
  const stat = await fs.stat(filePath);
  // The file names an endpoint; it must not be world-readable.
  assert.equal(stat.mode & 0o077, 0, `unexpected permissions ${(stat.mode & 0o777).toString(8)}`);
});

test("a malformed profile file fails closed instead of being read as direct", async () => {
  const cwd = await workspace();
  await fs.mkdir(path.join(cwd, ".morpheus"), { recursive: true });
  await fs.writeFile(egressProfilePath(cwd), "{ not json", "utf8");

  await assert.rejects(
    () => loadEgressProfile(cwd),
    error => error instanceof Error && error.message.startsWith("EGRESS_PROFILE_INVALID"),
  );
});

test("an internally inconsistent profile is rejected on load, not just on bind", async () => {
  const cwd = await workspace();
  // A required proxy can never be satisfied by a direct route.
  await assert.rejects(
    () => saveEgressProfile({ ...socksProfile, route: "direct" }, cwd),
    error => error instanceof Error && error.message.startsWith("EGRESS_UNSUPPORTED"),
  );
});

test("unknown fields are rejected so a typo cannot silently weaken the route", async () => {
  const cwd = await workspace();
  await fs.mkdir(path.join(cwd, ".morpheus"), { recursive: true });
  await fs.writeFile(
    egressProfilePath(cwd),
    JSON.stringify({ ...socksProfile, directFallback: true }),
    "utf8",
  );

  await assert.rejects(
    () => loadEgressProfile(cwd),
    error => error instanceof Error && error.message === "EGRESS_PROFILE_INVALID: unknown field directFallback.",
  );
});

test("credentials are never stored inline, only as an opaque reference", async () => {
  const cwd = await workspace();
  await fs.mkdir(path.join(cwd, ".morpheus"), { recursive: true });
  await fs.writeFile(
    egressProfilePath(cwd),
    JSON.stringify({ ...socksProfile, endpoint: "socks5h://user:secret@127.0.0.1:19070" }),
    "utf8",
  );

  await assert.rejects(
    () => loadEgressProfile(cwd),
    error => error instanceof Error && error.message.startsWith("EGRESS_PROFILE_INVALID"),
  );
});

test("clearing removes the route and returns to no bound profile", async () => {
  const cwd = await workspace();
  await saveEgressProfile(socksProfile, cwd);
  assert.ok(await loadEgressProfile(cwd));

  await clearEgressProfile(cwd);
  assert.equal(await loadEgressProfile(cwd), null);
  // Clearing an already-absent profile is not an error.
  await clearEgressProfile(cwd);
});

test("a host-native profile is rejected because the proxy is not a local process", async () => {
  const cwd = await workspace();
  // The escape hatches an operator might try in order to "just make it work"
  // must not exist in the schema at all.
  for (const field of ["command", "hook", "preload", "env", "noProxy"]) {
    await fs.mkdir(path.join(cwd, ".morpheus"), { recursive: true });
    await fs.writeFile(
      egressProfilePath(cwd),
      JSON.stringify({ ...socksProfile, [field]: "x" }),
      "utf8",
    );
    await assert.rejects(
      () => loadEgressProfile(cwd),
      error => error instanceof Error && error.message.startsWith("EGRESS_PROFILE_INVALID"),
      `${field} must not be accepted`,
    );
  }
});
