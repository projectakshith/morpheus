# MORPHEUS — THE 99 SURFACES (TECHNICAL ATTACK SURFACE MAP)

## PRINCIPLE

A non-responsive port or an initial 401/403 status is not a barrier; it is baseline diagnostic telemetry. When one entry point is restricted, evaluate the complete matrix of 99 technical surfaces across the target architecture.

## MATRIX CATEGORIES

### 1. IDENTITY, TOKENS & SESSIONS
- Cryptographic algorithm degradation (e.g., public-key confusion in HMAC validation, `none` parameter handling).
- Key identifier parameter manipulation (`kid`, `jku`, `x5u` injection, directory traversal within header lookups).
- Secret entropy audit (brute-force validation against high-performance dictionaries).
- Assertion substitution (SAML entity mismatch, comment stripping, signature wrapping).
- OAuth redirect manipulation, state validation omission, code reuse, PKCE downgrade paths.
- Cookie lifecycle (session fixation, missing rotation post-privilege elevation, lifetime gaps).

### 2. OBJECT & BOUNDARY CONTROLS
- Predictable object identifiers (BOLA/IDOR on sequential, UUID, composite, and slug parameters).
- Hidden administrative operations (undocumented verbs, path parameter overrides like `X-Original-URL`, `X-Rewrite-URL`, `_method`).
- Multi-tenant tenant boundary checks via cross-tenant identifier swapping in API payloads.
- Role matrix gaps (testing privileged endpoints under low-privilege sessions or unsigned tokens).

### 3. INPUT INTERPRETATION & INJECTION
- Structured query injection across SQL dialect boundaries (stacked queries, out-of-band extraction, time delays, error induction).
- Document-store injection (NoSQL query operators, regex evaluation vectors).
- Directory filter evaluation (LDAP null-bytes, wildcard expansions).
- Command string parsing (evaluation through environment variables, filenames, headers, subshells).
- Template evaluation engines (Jinja2, Twig, Velocity, FreeMarker, SpEL, OGNL syntax).
- XML entity parsing (external DTD retrieval, parameter entity expansion, local file disclosures).

### 4. MEMORY, DESERIALIZATION & STATE
- Object graph deserialization across runtimes (Python pickle, Java serialization streams, PHP unserialize, .NET BinaryFormatter).
- Prototype pollution in JSON parsers (`__proto__`, `constructor.prototype`).
- State mismatch and concurrency (TOCTOU, race conditions in coupon/balance/redemption logic).

### 5. NETWORK, ROUTING & HOST INTERACTION
- Server-side request routing (SSRF targeting IMDSv1/IMDSv2, cloud metadata, internal control planes, loopback APIs).
- HTTP request desynchronization (TE.CL, CL.TE, H2.TE smuggling, header normalization discrepancies).
- Cache poisoning via unkeyed header evaluation.
- Reverse proxy and gateway bypass via path normalization anomalies (`/.;/`, `%2e%2e/`, URL-encoded slashes).

## EXECUTION DISCIPLINE

Every surface is audited via exact, reproducible network probes. Record the raw command, headers, status, response length, and observed delay. An unexploited surface remains an active hypothesis until disproven by definitive control checks.
