# Object Authorization Branch — IDOR, BOLA, BFLA, Tenant Isolation

Load this branch when a route accepts a client-controlled object, account, organization, file, job, invoice, project, or tenant identifier, or when a lower-privilege identity can reach a function normally associated with another role. It is an authorization test, not an identifier-guessing exercise. Follow the campaign roadmap; use only supplied/authorized identities and objects. Do not enumerate unrelated customer records.

## Route this hypothesis

```text
Client identifier or privileged operation observed
 ├─ Object read/update/delete? → BOLA / IDOR (test each operation independently)
 ├─ Administrative function? → BFLA / vertical authorization
 ├─ Organization/tenant selector? → tenant boundary
 ├─ Extra writable fields? → mass assignment / property-level authorization
 └─ No distinct owner/role control available? → record blocked; do not infer a pass
```

Related procedures: `skills/security/access-control.md` for access-control testing; `skills/security/api-fuzzing.md` for parameter/content-type discovery; `skills/security/auth-session.md` for identity/session context; `skills/security/impact-assessment.md` for bounded impact. Load the API branch when added and relevant. Use `http_probe` for precise requests where available; use `security_recon` only for route discovery, never as authorization proof. Use code search/Semgrep for a suspected handler or policy bypass if source is in scope. A scanner finding is a candidate until paired identities demonstrate a real boundary failure.

## Step 1 — Establish the test fixture

Record the exact endpoint, method, parameter location (path/query/body/header), content type, object type, and expected policy. Build a matrix from available authorized identities and known objects:

| Actor | Role/tenant | Known object | Ownership | Expected access |
|---|---|---|---|---|
| A | low role / tenant A | object A | A | allowed per normal workflow |
| A | low role / tenant A | object B | B or tenant B | denied unless policy explicitly grants access |
| B | peer role / tenant B | object B | B | owner control: allowed |
| Admin (if provided) | admin | object B | B | privileged control: per policy |

Do not create accounts or obtain another user’s session unless the engagement explicitly provides that setup. If only one identity exists, test function-level policy or static source logic, but mark cross-owner/tenant behavior untested—not confirmed or cleared.

## Step 2 — Discover identifiers without guessing at scale

Start with identifiers legitimately returned in the authenticated user’s own UI/API responses, linked objects, documented schemas, or operator-provided fixtures. Trace where each identifier flows and whether the server derives ownership from the authenticated session or trusts a supplied `owner_id`, `tenant_id`, or role field. Do not brute-force IDs or scrape directory data as a substitute for an authorization fixture.

For each operation, record the normal owner request first. Identify the smallest single-variable substitution that distinguishes authorization enforcement from ordinary not-found behavior. Preserve a benign control (valid owner request) and, where possible, a nonexistent-ID control.

## Step 3 — Discriminating probes

Keep request body, headers, session, and operation constant while changing only the object reference or actor. Test read and write separately; success for one method says nothing about another.

1. **Owner control:** Actor B requests object B using the normal workflow. Capture the expected response shape and ownership-relevant content.
2. **Peer substitution:** Actor A requests that same known object B using A’s session, changing only the identifier. Compare with B’s owner control and an invalid-ID control.
3. **Operation matrix:** For the same object, test only methods exposed by the application workflow or documented API: read, update, delete, download/export and alternate API operations. Begin with read-only checks. Do not alter/delete a target object without explicit authorization; for write authorization, use a designated disposable test object if the engagement provides one.
4. **Tenant control:** Compare an actor’s own tenant-scoped request with a supplied cross-tenant fixture. Test client-controlled tenant selectors only when the application exposes them; compare the session-derived tenant with the supplied value.
5. **Function-level control:** Compare the same operation as the provided lower-role and privileged identity. An unlinked route or hidden button is discovery evidence, not a flaw. Do not attempt role changes or administrative mutations unless explicitly authorized.
6. **Property-level control:** Inspect normal writable fields and server responses. Test a single unauthorized property only on a designated disposable object; verify persisted server-side state through an authorized read. A reflected request field or ignored field is not mass assignment.

## Step 4 — Interpret outcomes

- **Confirmed BOLA/IDOR:** Actor A receives or changes object B’s protected server-side data/state, while B’s owner control demonstrates the object exists and the response is not a generic stub/cache/reflection. For writes, prove the changed state using an authorized readback; never use destructive objects.
- **Confirmed BFLA:** Lower-role identity invokes the function and demonstrates a privilege-restricted server-side effect or protected result; route reachability alone does not qualify.
- **Confirmed tenant isolation failure:** A request authenticated in tenant A accesses or changes a known tenant-B resource, with tenant-B owner control and server-side content/state evidence.
- **Confirmed mass assignment:** A protected property is accepted and persisted by the server, and changes an effective privilege/security property; echoed JSON is insufficient.
- **Rejected for tested cell:** The relevant actor/operation consistently receives an authorization denial or indistinguishable not-found response, and controls show the probe exercised the intended route/object. Do not generalize to untested methods, objects, or roles.
- **Inconclusive/blocked:** Missing second identity, unknown ownership, stale session, opaque cache behavior, route not reached, or no safe readback. Record the precise limitation and leave that matrix cell uncovered.

HTTP 200/403/404 alone is not decisive. Inspect body semantics, response size/shape, object-specific fields, state readback, identity claims, and applicable caching. Compare equivalent requests. Do not claim access from a client-side UI change or an identifier echoed back by the server.

## Step 5 — Minimal impact and chain decision

Once a boundary failure is demonstrated, prove the minimum objective-relevant impact: one known test record, one restricted field, or one designated state transition. Avoid collecting unrelated records. Before a next chain edge (e.g. record disclosure → downloadable file; member object access → tenant-level operation), state the observed prerequisite, scope status, identity used, and a separate discriminating test. Stop when objective evidence is satisfied or the next edge requires an unprovided identity, an out-of-scope asset, or an unapproved mutation.

## Evidence and return to roadmap

Attach: exact route/method and redacted request; actor/role/tenant; object provenance and owner; owner/negative controls; response evidence or authorized state readback; tested matrix cells and untested denominator; observed effect; inference and limitations; lifecycle state; next branch question. Never include raw session tokens or credentials in findings/state. Return to the campaign roadmap with the next ranked hypothesis, not a broad identifier scan.
