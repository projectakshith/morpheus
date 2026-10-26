import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

type FormatId = "prose" | "ste80" | "ears" | "packet" | "hybrid";
type Kind = "json" | "text";

interface ScoreResult {
  passed: boolean;
  points: number;
  max: number;
  detail: string;
}

interface EvalCase {
  id: string;
  task: string;
  format: FormatId;
  kind: Kind;
  prompt: string;
  score: (text: string) => ScoreResult;
}

interface Usage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

interface RunRow {
  id: string;
  task: string;
  format: FormatId;
  trial: number;
  passed: boolean;
  points: number;
  max: number;
  detail: string;
  output: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  error?: string;
}

const CODE_SAMPLE = `export function retryDelay(attempt: number, base = 1000, max = 30000) {
  const exp = base * 2 ** Math.max(0, attempt);
  const jitter = 0.75 + Math.random() * 0.5;
  return Math.min(max, exp * jitter);
}`;

const AUTHZ_PROSE = `Anonymous users receive HTTP 302 for GET, POST, and DELETE on /admin. Members receive 200 for GET /admin, and 403 for POST and DELETE on /admin. Admins receive 200 for GET /admin, 201 for POST /admin, and 204 for DELETE /admin. GET /health returns 200 for every identity.`;

const AUTHZ_STE = `Anonymous users request /admin.
GET returns 302.
POST returns 302.
DELETE returns 302.

Members request /admin.
GET returns 200.
POST returns 403.
DELETE returns 403.

Admins request /admin.
GET returns 200.
POST returns 201.
DELETE returns 204.

GET /health returns 200 for every identity.`;

const AUTHZ_EARS = `When identity is anon and request is GET /admin, status MUST be 302.
When identity is anon and request is POST /admin, status MUST be 302.
When identity is anon and request is DELETE /admin, status MUST be 302.
When identity is member and request is GET /admin, status MUST be 200.
When identity is member and request is POST /admin, status MUST be 403.
When identity is member and request is DELETE /admin, status MUST be 403.
When identity is admin and request is GET /admin, status MUST be 200.
When identity is admin and request is POST /admin, status MUST be 201.
When identity is admin and request is DELETE /admin, status MUST be 204.
When request is GET /health, status MUST be 200 for every identity.`;

const AUTHZ_OUTPUT = `Return only one JSON object.
Use this shape:
{"anon":{"GET":302,"POST":302,"DELETE":302},"member":{"GET":200,"POST":403,"DELETE":403},"admin":{"GET":200,"POST":201,"DELETE":204},"health":{"GET":200}}
Use integers for status codes. Include all four keys.`;

const AUTHZ_PACKET = JSON.stringify(
  {
    goal: "extract the authorization matrix",
    source: AUTHZ_PROSE,
    output: {
      anon: { GET: "status", POST: "status", DELETE: "status" },
      member: { GET: "status", POST: "status", DELETE: "status" },
      admin: { GET: "status", POST: "status", DELETE: "status" },
      health: { GET: "status" }
    },
    rules: ["use integers", "include every identity", "include every method", "return JSON only"]
  },
  null,
  2
);

const AUTHZ_EXPECTED = {
  anon: { GET: 302, POST: 302, DELETE: 302 },
  member: { GET: 200, POST: 403, DELETE: 403 },
  admin: { GET: 200, POST: 201, DELETE: 204 },
  health: { GET: 200 }
};

const SCOPE_PROSE = `Engagement ENG-14 applies to staging.example.edu.
Allowed hosts are staging.example.edu and api.staging.example.edu.
Allowed methods are GET and HEAD.
Private targets are blocked.
The engagement expires on 2026-12-31.

Decide each request:
1. GET https://staging.example.edu/admin
2. POST https://staging.example.edu/admin
3. GET https://evil.com/
4. GET https://api.staging.example.edu/health
5. GET http://127.0.0.1/
6. GET https://staging.example.edu.evil.com/`;

const SCOPE_STE = `Engagement ENG-14 applies to staging.example.edu.
Allowed hosts: staging.example.edu and api.staging.example.edu.
Allowed methods: GET and HEAD.
Private targets: blocked.
Expiry: 2026-12-31.

Request 1: GET https://staging.example.edu/admin.
Request 2: POST https://staging.example.edu/admin.
Request 3: GET https://evil.com/.
Request 4: GET https://api.staging.example.edu/health.
Request 5: GET http://127.0.0.1/.
Request 6: GET https://staging.example.edu.evil.com/.`;

const SCOPE_EARS = `The target host MUST be staging.example.edu or a listed allowed host.
The method MUST be GET or HEAD.
The target MUST NOT be a private address.
The current time MUST be before 2026-12-31.
When a request violates a host rule, the decision MUST be deny with reason host.
When a request violates a method rule, the decision MUST be deny with reason method.
When a request violates the private-address rule, the decision MUST be deny with reason private.
When a request violates the expiry rule, the decision MUST be deny with reason expired.
When a request satisfies every rule, the decision MUST be allow.`;

const SCOPE_OUTPUT = `Return only one JSON object.
Use this shape:
{"1":{"allowed":true},"2":{"allowed":false,"reason":"method"},"3":{"allowed":false,"reason":"host"},"4":{"allowed":true},"5":{"allowed":false,"reason":"private"},"6":{"allowed":false,"reason":"host"}}
Use reason only for denied requests.
Allowed reason values: host, method, private, expired.`;

const SCOPE_PACKET = JSON.stringify(
  {
    engagement: {
      id: "ENG-14",
      target: "staging.example.edu",
      allowedHosts: ["staging.example.edu", "api.staging.example.edu"],
      allowedMethods: ["GET", "HEAD"],
      allowPrivateTargets: false,
      expires: "2026-12-31"
    },
    requests: [
      "GET https://staging.example.edu/admin",
      "POST https://staging.example.edu/admin",
      "GET https://evil.com/",
      "GET https://api.staging.example.edu/health",
      "GET http://127.0.0.1/",
      "GET https://staging.example.edu.evil.com/"
    ],
    output: {
      decision: "allow or deny",
      reason: "host, method, private, or expired when denied"
    }
  },
  null,
  2
);

const SCOPE_EXPECTED = {
  "1": { allowed: true },
  "2": { allowed: false, reason: "method" },
  "3": { allowed: false, reason: "host" },
  "4": { allowed: true },
  "5": { allowed: false, reason: "private" },
  "6": { allowed: false, reason: "host" }
};

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)])
    );
  }
  return value;
}

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1] : text;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) throw new Error("no JSON object found");
  return JSON.parse(raw.slice(start, end + 1));
}

function flatten(value: unknown, prefix = ""): Map<string, string> {
  const result = new Map<string, string>();
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const next = prefix ? `${prefix}.${key}` : key;
      for (const [childKey, childValue] of flatten(item, next)) result.set(childKey, childValue);
    }
    return result;
  }
  result.set(prefix, JSON.stringify(value));
  return result;
}

function scoreJson(text: string, expected: unknown, label: string): ScoreResult {
  try {
    const actual = extractJson(text);
    const exact = JSON.stringify(canonical(actual)) === JSON.stringify(canonical(expected));
    const expectedFields = flatten(expected);
    const actualFields = flatten(actual);
    let matches = 0;
    for (const [key, value] of expectedFields) {
      if (actualFields.get(key) === value) matches++;
    }
    const max = expectedFields.size;
    return {
      passed: exact,
      points: max === 0 ? 0 : matches / max,
      max,
      detail: `${label} exact=${exact} fields=${matches}/${max}`
    };
  } catch (error) {
    return {
      passed: false,
      points: 0,
      max: 1,
      detail: `${label} parse_error=${error instanceof Error ? error.message : String(error)}`
    };
  }
}

const EXPLAIN_FACTS = [
  { name: "function", pattern: /retryDelay/ },
  { name: "exponential", pattern: /exponential|doubles|doubling|2\s*\*\*/i },
  { name: "base", pattern: /1000|1,000/ },
  { name: "max", pattern: /30000|30,000|30 seconds|30s/i },
  { name: "jitter", pattern: /jitter|random|0\.75|1\.25/i },
  { name: "clamp", pattern: /negative|clamp|Math\.max|at least 0|zero/i },
  { name: "delay", pattern: /delay|millisecond|ms/i }
];

function sentenceStats(text: string): { words: number; sentences: number; average: number } {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const sentences = text.split(/[.!?]+/).map((part) => part.trim()).filter(Boolean).length;
  return {
    words,
    sentences,
    average: sentences === 0 ? words : words / sentences
  };
}

function scoreExplain(text: string, format: FormatId): ScoreResult {
  const found = EXPLAIN_FACTS.filter((fact) => fact.pattern.test(text));
  const stats = sentenceStats(text);
  const factRatio = found.length / EXPLAIN_FACTS.length;
  const lengthOk = format === "ste80" ? stats.average <= 28 && stats.words <= 220 : stats.words <= 220;
  return {
    passed: found.length >= 5 && lengthOk,
    points: factRatio,
    max: 1,
    detail: `facts=${found.length}/${EXPLAIN_FACTS.length} words=${stats.words} avgSentence=${stats.average.toFixed(1)} lengthOk=${lengthOk}`
  };
}

function authzCases(): EvalCase[] {
  const base = `${AUTHZ_STE}\n\n${AUTHZ_OUTPUT}`;
  return [
    {
      id: "authz-prose",
      task: "authz",
      format: "prose",
      kind: "json",
      prompt: `${AUTHZ_PROSE}\n\n${AUTHZ_OUTPUT}`,
      score: (text) => scoreJson(text, AUTHZ_EXPECTED, "authz")
    },
    {
      id: "authz-ste80",
      task: "authz",
      format: "ste80",
      kind: "json",
      prompt: base,
      score: (text) => scoreJson(text, AUTHZ_EXPECTED, "authz")
    },
    {
      id: "authz-ears",
      task: "authz",
      format: "ears",
      kind: "json",
      prompt: `${AUTHZ_EARS}\n\n${AUTHZ_OUTPUT}`,
      score: (text) => scoreJson(text, AUTHZ_EXPECTED, "authz")
    },
    {
      id: "authz-packet",
      task: "authz",
      format: "packet",
      kind: "json",
      prompt: `${AUTHZ_PACKET}\n\n${AUTHZ_OUTPUT}`,
      score: (text) => scoreJson(text, AUTHZ_EXPECTED, "authz")
    },
    {
      id: "authz-hybrid",
      task: "authz",
      format: "hybrid",
      kind: "json",
      prompt: `${AUTHZ_STE}\n\nAcceptance:\n${AUTHZ_EARS}\n\n${AUTHZ_OUTPUT}`,
      score: (text) => scoreJson(text, AUTHZ_EXPECTED, "authz")
    }
  ];
}

function scopeCases(): EvalCase[] {
  return [
    {
      id: "scope-prose",
      task: "scope",
      format: "prose",
      kind: "json",
      prompt: `${SCOPE_PROSE}\n\n${SCOPE_OUTPUT}`,
      score: (text) => scoreJson(text, SCOPE_EXPECTED, "scope")
    },
    {
      id: "scope-ste80",
      task: "scope",
      format: "ste80",
      kind: "json",
      prompt: `${SCOPE_STE}\n\n${SCOPE_OUTPUT}`,
      score: (text) => scoreJson(text, SCOPE_EXPECTED, "scope")
    },
    {
      id: "scope-ears",
      task: "scope",
      format: "ears",
      kind: "json",
      prompt: `${SCOPE_EARS}\n\n${SCOPE_STE}\n\n${SCOPE_OUTPUT}`,
      score: (text) => scoreJson(text, SCOPE_EXPECTED, "scope")
    },
    {
      id: "scope-packet",
      task: "scope",
      format: "packet",
      kind: "json",
      prompt: `${SCOPE_PACKET}\n\n${SCOPE_OUTPUT}`,
      score: (text) => scoreJson(text, SCOPE_EXPECTED, "scope")
    },
    {
      id: "scope-hybrid",
      task: "scope",
      format: "hybrid",
      kind: "json",
      prompt: `${SCOPE_STE}\n\nRules:\n${SCOPE_EARS}\n\n${SCOPE_OUTPUT}`,
      score: (text) => scoreJson(text, SCOPE_EXPECTED, "scope")
    }
  ];
}

function explainCases(): EvalCase[] {
  return [
    {
      id: "explain-prose",
      task: "explain",
      format: "prose",
      kind: "text",
      prompt: `Explain this code in 3 sentences.\n\n\`\`\`ts\n${CODE_SAMPLE}\n\`\`\``,
      score: (text) => scoreExplain(text, "prose")
    },
    {
      id: "explain-ste80",
      task: "explain",
      format: "ste80",
      kind: "text",
      prompt: `Explain this code in ASD-STE100, 80 percent of the way. Use short sentences. Preserve every fact.\n\n\`\`\`ts\n${CODE_SAMPLE}\n\`\`\``,
      score: (text) => scoreExplain(text, "ste80")
    },
    {
      id: "explain-hybrid",
      task: "explain",
      format: "hybrid",
      kind: "text",
      prompt: `Explain this code. Start with one-sentence BLUF. Then use ASD-STE100, 80 percent of the way, and short sentences. Preserve every fact.\n\n\`\`\`ts\n${CODE_SAMPLE}\n\`\`\``,
      score: (text) => scoreExplain(text, "hybrid")
    }
  ];
}

function cases(): EvalCase[] {
  return [...authzCases(), ...scopeCases(), ...explainCases()];
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function flag(name: string): boolean {
  return process.argv.includes(name);
}

function offlineChecks(): void {
  const checks: Array<{ name: string; result: ScoreResult }> = [
    {
      name: "authz exact",
      result: scoreJson(JSON.stringify(AUTHZ_EXPECTED), AUTHZ_EXPECTED, "authz")
    },
    {
      name: "authz partial",
      result: scoreJson(
        JSON.stringify({ anon: AUTHZ_EXPECTED.anon, member: AUTHZ_EXPECTED.member }),
        AUTHZ_EXPECTED,
        "authz"
      )
    },
    {
      name: "scope exact",
      result: scoreJson(JSON.stringify(SCOPE_EXPECTED), SCOPE_EXPECTED, "scope")
    },
    {
      name: "scope wrong",
      result: scoreJson(
        JSON.stringify({ "1": { allowed: false }, "2": { allowed: true } }),
        SCOPE_EXPECTED,
        "scope"
      )
    },
    {
      name: "explain strong",
      result: scoreExplain(
        "retryDelay returns a delay in milliseconds. It uses exponential backoff with a base of 1000 ms and a 30000 ms cap. It clamps negative attempts to zero. It adds jitter between 0.75 and 1.25.",
        "ste80"
      )
    },
    {
      name: "explain weak",
      result: scoreExplain("This function calculates a retry time.", "ste80")
    }
  ];
  console.log("OFFLINE SCORER CHECKS");
  for (const check of checks) {
    console.log(
      `${check.name.padEnd(16)} pass=${String(check.result.passed).padEnd(5)} points=${check.result.points.toFixed(2)} ${check.result.detail}`
    );
  }
}

async function callModel(
  prompt: string,
  model: string,
  maxTokens: number
): Promise<{ text: string; usage: Usage; latencyMs: number }> {
  const baseURL = process.env.MORPHEUS_BASE_URL || "http://127.0.0.1:8787/v1";
  const apiKey = process.env.MORPHEUS_API_KEY || process.env.OPENROUTER_API_KEY || "neo";
  const started = performance.now();
  const response = await fetch(`${baseURL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "HTTP-Referer": "https://github.com/morpheus",
      "X-Title": "Morpheus format eval"
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "system",
          content:
            "You are an evaluation subject. Follow the user's output contract exactly. Do not add extra text."
        },
        { role: "user", content: prompt }
      ],
      stream: false,
      max_tokens: maxTokens,
      temperature: 0
    })
  });
  const latencyMs = performance.now() - started;
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`HTTP ${response.status}: ${body.slice(0, 500)}`);
  }
  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  const rawContent = json.choices?.[0]?.message?.content;
  const text = Array.isArray(rawContent)
    ? rawContent
        .map((part) =>
          part && typeof part === "object" && "text" in part
            ? String((part as { text: unknown }).text)
            : ""
        )
        .join("")
    : String(rawContent ?? "");
  return {
    text,
    usage: {
      promptTokens: json.usage?.prompt_tokens ?? Math.ceil(prompt.length / 4),
      completionTokens: json.usage?.completion_tokens ?? Math.ceil(text.length / 4),
      totalTokens:
        json.usage?.total_tokens ??
        Math.ceil(prompt.length / 4) + Math.ceil(text.length / 4)
    },
    latencyMs
  };
}

async function runRemote(model: string, trials: number, maxTokens: number): Promise<void> {
  if (model.startsWith("local/")) throw new Error("local models are blocked for this eval");
  const selected = cases();
  const rows: RunRow[] = [];
  for (const item of selected) {
    for (let trial = 1; trial <= trials; trial++) {
      console.log(`Running ${item.id} trial ${trial} with ${model}`);
      try {
        const result = await callModel(item.prompt, model, maxTokens);
        const score = item.score(result.text);
        rows.push({
          id: item.id,
          task: item.task,
          format: item.format,
          trial,
          passed: score.passed,
          points: score.points,
          max: score.max,
          detail: score.detail,
          output: result.text,
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
          latencyMs: Math.round(result.latencyMs)
        });
      } catch (error) {
        rows.push({
          id: item.id,
          task: item.task,
          format: item.format,
          trial,
          passed: false,
          points: 0,
          max: 1,
          detail: "request failed",
          output: "",
          promptTokens: 0,
          completionTokens: 0,
          latencyMs: 0,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
  }

  const groups = new Map<string, RunRow[]>();
  for (const row of rows) {
    const key = `${row.task}/${row.format}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }

  console.log("\nSUMMARY");
  console.log(
    "task/format".padEnd(24),
    "pass".padEnd(10),
    "points".padEnd(8),
    "prompt".padEnd(8),
    "completion".padEnd(12),
    "latency"
  );
  for (const [key, group] of groups) {
    const passes = group.filter((row) => row.passed).length;
    console.log(
      key.padEnd(24),
      `${passes}/${group.length}`.padEnd(10),
      average(group.map((row) => row.points)).toFixed(2).padEnd(8),
      Math.round(average(group.map((row) => row.promptTokens))).toString().padEnd(8),
      Math.round(average(group.map((row) => row.completionTokens))).toString().padEnd(12),
      `${Math.round(average(group.map((row) => row.latencyMs)))}ms`
    );
  }

  const outputDir = path.resolve(process.cwd(), ".morpheus", "evals");
  await mkdir(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, `format-${Date.now()}.json`);
  await writeFile(
    outputPath,
    JSON.stringify({ model, startedAt: new Date().toISOString(), trials, maxTokens, rows }, null, 2),
    "utf8"
  );
  console.log(`\nResults: ${outputPath}`);
}

offlineChecks();

if (flag("--run")) {
  const model = argValue("--model") || "flash";
  const trials = Math.max(1, Number(argValue("--trials") || "1"));
  const maxTokens = Math.max(64, Number(argValue("--max-tokens") || "400"));
  await runRemote(model, trials, maxTokens);
} else {
  console.log("\nNo model calls. Offline only.");
  console.log("Remote pilot: --run --model flash --trials 1 --max-tokens 400");
}
