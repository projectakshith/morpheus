# Document 20 — Offensive Tool Ecosystem Integration Architecture

## 1. EXECUTIVE OVERVIEW

MORPHEUS currently lacks typed adapters for industry-standard offensive scanners and security utilities. Relying on raw shell execution (`bash`) forces unparsed stdout parsing onto the LLM, burning context tokens and degrading reliability.

This architecture defines the typed adapter layer, execution lifecycle, normalization pipeline, and sandboxing model for integrating offensive tooling natively into MORPHEUS.

---

## 2. CANONICAL TOOL ADAPTER MATRIX

| Category | Tool | Typed Input Schema | Normalized Output Format | Engine Mode |
|---|---|---|---|---|
| **Subdomain Enum** | `subfinder` | `{ domain: string, sources?: string[] }` | `string[]` (resolved subdomains) | Native Go / cyber_jobs |
| **DNS Resolution** | `dnsx` | `{ domains: string[], recordType?: string }` | `{ host: string, ip: string, cname?: string }[]` | Native Go / cyber_jobs |
| **HTTP Probing** | `httpx` | `{ targets: string[], ports?: number[] }` | `{ url: string, status: number, title: string, tech: string[] }[]` | Native Go / cyber_jobs |
| **Port Scanning** | `naabu` | `{ hosts: string[], ports?: string }` | `{ host: string, port: number }[]` | Raw Socket / Rootless SYN |
| **Vuln Scanning** | `nuclei` | `{ targets: string[], templates?: string[], severity?: string[] }` | `{ templateId: string, name: string, severity: string, matched: string }[]` | Sandboxed Engine |
| **Fuzzing & Enum** | `ffuf` | `{ target: string, wordlist: string, statusCodes?: number[] }` | `{ path: string, status: number, words: number, size: number }[]` | High-throughput CLI |
| **Web Crawling** | `katana` | `{ targets: string[], depth?: number }` | `{ endpoint: string, method: string, parameters: string[] }[]` | Headless Chromium / CLI |
| **Token Auditing** | `jwt-hack` | `{ token: string, mode: "decode" \| "scan" \| "crack" \| "payload" }` | `{ header: object, claims: object, vulnerabilities: string[] }` | Node.js Runtime |

---

## 3. ADAPTER PATTERN SPECIFICATION

Each tool adapter implements the canonical `TypedToolAdapter` contract:

```typescript
export interface TypedToolAdapter<TInput, TOutput> {
  name: string;
  description: string;
  schema: JSONSchema;
  validate(input: unknown): TInput;
  execute(input: TInput, context: ExecutionContext): Promise<ToolResult<TOutput>>;
  normalize(rawStdout: string, rawStderr: string, exitCode: number): TOutput;
}
```

### Key Safety and Bounding Invariants:
1. **JSON Output Extraction**: Adapters invoke tools with machine-readable flags (`-json`, `-silent`, `-oJ`) to bypass terminal formatting codes.
2. **Deterministic Output Capping**: Tool outputs exceeding 256 KiB are truncated cleanly with pointers to on-disk artifact stores (`loot/scans/<tool>-<timestamp>.json`).
3. **Graceful Degradation**: If an external binary is absent from `$PATH`, the tool returns a typed `unavailable` status naming the missing binary, allowing MORPHEUS to fallback or trigger the consent gate.
