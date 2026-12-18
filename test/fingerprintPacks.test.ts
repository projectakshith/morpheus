import test from "node:test";
import assert from "node:assert/strict";
import { createTools } from "../src/tools/index";
import { validateKnowledgeBase } from "../src/security/knowledge/validate";
import {
  buildPackContext,
  fingerprintFactsFromObservation,
  loadFingerprintKnowledge,
  matchPacks,
  packMatches,
} from "../src/security/campaign/packs";

test("fingerprint knowledge references only real guides and attack-mode tools", () => {
  const knowledge = loadFingerprintKnowledge();
  const tools = createTools(process.cwd(), undefined, undefined, undefined, { securityMode: true });
  const toolNames = new Set([...Object.keys(tools), "campaign_log"]);
  const issues = validateKnowledgeBase(knowledge, { toolNames });
  assert.deepEqual(issues, []);
  assert.ok(knowledge.packs.length >= 10);
});

test("validator flags unknown guides, tools, duplicates and malformed conditions", () => {
  const bad = {
    version: 1,
    packs: [
      {
        id: "dup",
        match: { any: [{ fact: "server", equals: "a", contains: "b" }] },
        confidence: "high",
        guides: ["nope/guide"],
        lookup: [],
        tools: ["not_a_tool"],
        tests: [],
      },
      {
        id: "dup",
        match: { any: [] },
        confidence: "extreme" as unknown as "high",
        guides: [],
        lookup: [],
        tools: [],
        tests: [],
      },
    ],
  };
  const issues = validateKnowledgeBase(bad, { toolNames: new Set(["http_probe"]) });
  assert.ok(issues.some((issue) => issue.includes("exactly one of equals or contains")));
  assert.ok(issues.some((issue) => issue.includes("unknown guide 'nope/guide'")));
  assert.ok(issues.some((issue) => issue.includes("unknown tool 'not_a_tool'")));
  assert.ok(issues.some((issue) => issue.includes("duplicate pack id")));
  assert.ok(issues.some((issue) => issue.includes("confidence must be")));
});

test("observed headers and cookies select matching fingerprint packs", () => {
  const facts = fingerprintFactsFromObservation({
    headers: {
      Server: "nginx/1.18.0",
      "X-Powered-By": "Express",
      "Set-Cookie": "connect.sid=s%3Aabc.def; Path=/; HttpOnly",
    },
    body: "<html><body>Whitelabel Error Page</body></html>",
    source: "http_probe",
  });
  assert.ok(facts.some((fact) => fact.key === "server" && fact.value === "nginx/1.18.0"));
  assert.ok(facts.some((fact) => fact.key === "framework" && fact.value === "Express"));
  assert.ok(facts.some((fact) => fact.key === "cookie" && fact.value === "connect.sid"));
  assert.ok(facts.some((fact) => fact.key === "body" && fact.value === "whitelabel error page"));

  const packs = matchPacks(facts);
  const ids = packs.map((pack) => pack.id);
  assert.ok(ids.includes("nginx"));
  assert.ok(ids.includes("express"));
  assert.ok(!ids.includes("jwt"));

  const context = buildPackContext(facts);
  assert.equal(context.confidence, "high");
  assert.ok(context.guides.includes("web/express"));
  assert.ok(context.guides.includes("network/surface"));
  assert.ok(context.lookup.includes("express-session"));
  assert.ok(context.tools.includes("web_param_mining"));
  assert.ok(context.tests.includes("signed-cookie tamper on connect.sid"));
});

test("pack matching is case-insensitive and exact for equals conditions", () => {
  const knowledge = loadFingerprintKnowledge();
  const express = knowledge.packs.find((pack) => pack.id === "express");
  assert.ok(express);
  assert.equal(packMatches(express!, [{ key: "framework", value: "  EXPRESS ", source: "x", confidence: "high" }]), true);
  assert.equal(packMatches(express!, [{ key: "framework", value: "express-js", source: "x", confidence: "high" }]), false);
  assert.equal(packMatches(express!, [{ key: "cookie", value: "not-connect.sid", source: "x", confidence: "high" }]), false);
  assert.deepEqual(buildPackContext([]), { packIds: [], confidence: "none", guides: [], lookup: [], tools: [], tests: [] });
});
