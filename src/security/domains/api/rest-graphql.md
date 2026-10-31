# API Branch — REST, GraphQL, RPC and Object Workflows

Load this branch when the map reveals JSON/XML APIs, OpenAPI/Swagger descriptions, GraphQL, RPC endpoints, mobile/client APIs, or browser network calls that carry application state. The task is to turn a route list into an operation/identity/object map and select high-value tests—not to blindly fuzz every route. Return to the main field-guide roadmap after each branch result.

## Route the API surface

```text
API observed
 ├─ Schema/docs or client bundle available? → inventory operations and auth expectations
 ├─ Route + verbs + inputs known? → build route/operation matrix
 ├─ Identity/session present? → map anonymous/member/admin and owner/peer/tenant fixtures
 ├─ Object ID crosses boundary? → vulns/idor
 ├─ Query/input reaches parser or fetcher? → sqli / ssrf / relevant web guide
 ├─ Token or federation controls access? → auth/jwt / auth/oauth-sso
 └─ Business workflow/state transition? → test sequencing, replay, concurrency only when justified
```

Available first-party capabilities include `security_recon` modes `headers`, `paths`, and `subdomains` (GET-oriented and engagement-bound); `http_probe` for a single method/URL/headers/body request; `field_guide` for branch loading; and `security_state` for progress. These do not provide automatic full API schema exploration or an authorization matrix: use captured application requests and operator-provided API docs, then make focused probes with the actual tools. `httpx`, `nuclei`, and other registered scanners are leads; inspect their schemas and scope enforcement before use. Do not claim unavailable scanner capabilities.

## Step 1 — Discover and normalize operations

Sources, in order of cost: observed browser/client requests; operator-provided API documentation; in-scope `security_recon paths`; linked OpenAPI/Swagger documents; client bundles/source maps if they are actually in scope and accessible. Treat discovered URLs and external schema references as candidates, not permission to contact new hosts.

Normalize each operation into: host/base path, route, method, auth requirement, role, content type, parameters (path/query/header/body), object identifiers, state change/read, response type, source of discovery, and evidence ref. Deduplicate route variants while retaining meaningful API versions. Record operations not tested and discovery blind spots. Avoid content-type or method fuzzing without a reason tied to a route hypothesis.

## Step 2 — Build a bounded coverage matrix

Track tested cells, not just endpoint count:

| Operation | Auth state/role | Owner/peer/tenant | Method | Content type | State effect | Status |
|---|---|---|---|---|---|---|
| `/...` | anonymous/member/admin if supplied | self/peer/tenant | GET/POST/... | JSON/form/etc. | read/write | untested/tested/inconclusive/rejected/confirmed |

Prioritize routes that expose sensitive objects, change roles/ownership, initiate exports, perform payments/workflow transitions, or bridge trust boundaries. Preserve a breadth queue for less obvious routes. Do not inflate coverage by counting a route as tested after one role or method.

## Step 3 — Establish controls and identity semantics

For a selected route, capture the normal request and response through the actual client workflow. Record session identity/role from the engagement-provided account context; keep raw cookies/tokens out of evidence text. Determine whether auth is cookie, bearer, API key, mTLS, signed request, or implicit network identity. Use only identities the engagement actually provides. Compare equivalent requests as signed-out and authenticated only where those states are available.

Test one variable at a time: method, parameter, content type, role, object identifier, or workflow state. Use valid and invalid controls. A 200 does not mean authorization passed; a 401/403/404 does not prove all variants are protected. Check response semantics, object ownership, side effects via authorized readback, and cache behavior.

## Step 4 — Select vulnerability branches by observed evidence

- Client-controlled object IDs, file IDs, tenant IDs, ownership selectors → `vulns/idor`.
- Query-like filters/search fields or source-traced SQL sinks → `vulns/sqli`.
- URL import, webhook, preview, proxy or server-side fetch → `vulns/ssrf`.
- JWT/OIDC/SAML or session claims → corresponding `auth/*` guide and `skills/security/auth-session.md`.
- Framework-specific behavior → `web/express`, `web/django-flask`, or `web/spring` only after stack evidence.
- State transitions, prices, approvals, idempotency, replay → focused business-logic hypothesis based on observed workflow; use owner controls and designated test objects.
- GraphQL: inventory operations, arguments and object types from an authorized schema source or observed requests; compare resolver authorization across identity/object boundaries. Do not assume introspection is enabled or brute-force the schema.

For every branch record prerequisites, positive evidence, falsifier, control, cost, and next result-dependent step. Prefer static source traces to narrow runtime probes when source is available, but prove reachability and effect separately.

## Step 5 — API fuzzing and stateful behavior

Use fuzzing only after route and parameter context exist. Bound inputs, request count and concurrency to the engagement. Mutate one input class at a time; preserve a valid request as a control. For race/TOCTOU hypotheses, first establish the state invariant and a disposable/test fixture, then use the lowest concurrency that can distinguish the race; stop on instability. Never use account lockout, payment capture, destructive deletion, or quota exhaustion as a probing shortcut.

For writes, do not infer persistence from an echoed response. Read back through an authorized workflow or use the designated test fixture. Keep creation/update/delete separate in the matrix. Any state-changing test must obey the engagement’s explicit effect allowance.

## Step 6 — Interpret and report

A confirmed API finding identifies the operation, actor, precondition, violated boundary, server-side effect, control comparison, and objective impact. A schema exposure, debug message, stack fingerprint, hidden UI route, or scanner signature alone remains a lead. A 404 can mean routing, auth concealment, or nonexistent object; resolve with controls before conclusion.

Return to the roadmap with: route/operation denominator; tested matrix cells and limitations; evidence references; lifecycle state; ranked next operation/hypothesis; and exact blocker if identities or fixtures are missing. Keep secrets redacted and data retrieval limited to proof needed for the objective.
