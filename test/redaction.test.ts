import assert from "node:assert/strict";
import test from "node:test";
import { redactSensitiveData, redactSensitiveText, redactToolArguments } from "../src/utils/redaction";

test("secret redaction handles sensitive object keys and nested text before persistence", () => {
  const value = redactSensitiveData({
    headers: { Authorization: "Bearer SYNTHETIC_HEADER_SECRET", cookie: "session=SYNTHETIC_COOKIE_SECRET" },
    nested: [{ api_key: "SYNTHETIC_API_KEY", message: "password=SYNTHETIC_PASSWORD" }],
  });
  const rendered = JSON.stringify(value);
  for (const secret of ["SYNTHETIC_HEADER_SECRET", "SYNTHETIC_COOKIE_SECRET", "SYNTHETIC_API_KEY", "SYNTHETIC_PASSWORD"]) {
    assert.equal(rendered.includes(secret), false);
  }
  assert.match(rendered, /\[REDACTED\]/);
});

test("tool argument history remains valid JSON after redaction", () => {
  const result = redactToolArguments('{"url":"https://example.test?token=SYNTHETIC_QUERY_SECRET","password":"SYNTHETIC_PASSWORD"}');
  assert.deepEqual(JSON.parse(result), {
    url: "https://example.test?token=[REDACTED]",
    password: "[REDACTED]",
  });
  assert.equal(redactSensitiveText("Bearer SYNTHETIC_BEARER_SECRET").includes("SYNTHETIC_BEARER_SECRET"), false);
});
