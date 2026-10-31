# Server-Side Request Forgery Branch — SSRF and Fetch Boundaries

Load this branch when an application appears to fetch a client-influenced URL or resource: webhook validation/delivery, URL previews, importers, PDF/image converters, proxy endpoints, feed readers, avatar fetches, callbacks, or server-side integrations. A URL field alone is not proof of server-side fetching. The campaign goal is to establish the fetch path, the boundary it crosses, and the smallest objective-relevant impact—not to treat every internal address as a target.

## Routing tree

```text
Fetch-like feature observed
 ├─ Establish ordinary behavior and source of URL
 ├─ Does controlled external endpoint receive a request? → SSRF interaction evidence
 │    ├─ no callback → inconclusive; check async behavior, validation, egress, timing
 │    └─ callback → characterize method/headers/redirect behavior from owned listener
 ├─ Does response content reach caller? → response-mediated SSRF branch
 ├─ Does target resolve/follow redirects/re-parse URL? → parser/redirect branch
 ├─ Is an internal boundary explicitly in scope and relevant? → bounded internal reachability test
 └─ No demonstrated server-side fetch → reject this sink hypothesis or route to client-side URL handling
```

Related guides: `web/map` (route and stack), `network/surface` (services already identified), `infra/cloud-metadata` and `cloud/infra` (cloud trust boundary only after evidence supports it), `skills/security/api-fuzzing.md` (input formats), `skills/security/impact-assessment.md` (minimum proof). Use `http_probe` for a precise endpoint request. Use `interactsh` only when registered and explicitly configured for the engagement, or an operator-controlled callback service. Tool output is evidence only for what was observed. Avoid broad internal port scans through an SSRF sink.

## Step 1 — Establish the fetch sink and baseline

Record the route, method, field, content type, actor, workflow, normal URL type and response. Identify whether the feature fetches during submission, asynchronously, or only when a later job is processed. Check source code when available: trace the value to the HTTP client, redirect policy, DNS resolution, proxy configuration, and response handling. Static flow is a strong lead but confirm the live path when the objective requires runtime behavior.

First make a normal request using the intended workflow and capture its response. Then submit a unique URL on an operator-controlled domain with no sensitive path/query data. Ensure the callback domain itself is in scope/controlled and the test does not trigger email or other third-party effects. Use a unique marker for correlation. Do not start by requesting loopback, cloud metadata, or arbitrary internal hostnames.

## Step 2 — Prove server-side interaction

Observe the controlled listener for DNS and HTTP events. Record timestamp, source metadata exposed by the listener, method, path, headers, and marker; redact sensitive header values. Distinguish a browser/client request from a server request using callback timing, source network characteristics, and the application’s normal client behavior. If the feature is asynchronous, wait its documented processing interval rather than repeatedly submitting requests.

- Callback correlated to the unique marker from the server-side workflow: establishes server-side interaction with the controlled endpoint.
- No callback: inconclusive. Check whether validation requires a later action, callback DNS/egress is available, job processing completed, or the application cached/deduplicated requests. Do not report absence as proof of safety.
- Application merely reflects the URL: not SSRF confirmation.

## Step 3 — Characterize fetch semantics with controlled endpoints

Use only endpoints you control to answer one question at a time:

1. **Method and request shaping:** observe GET/HEAD or documented feature semantics, redirects, content type, and whether application headers/cookies are forwarded. Do not attempt credential capture; redact any incidental secrets.
2. **Response handling:** return a harmless marker body and determine whether the application returns, stores, transforms, or suppresses it. Distinguish server fetch from response disclosure.
3. **Redirect behavior:** if relevant, point the controlled endpoint to another controlled endpoint and observe whether the client follows redirects and revalidates destination policy. Avoid redirecting to private, metadata, or third-party destinations unless that exact boundary is in the authorized objective.
4. **URL parsing and DNS behavior:** assess normalization/validation only with owned endpoints and harmless variants. Do not use parser-confusion payload catalogs as blind bypass attempts; first establish the validator, resolver, and redirect stages from behavior or source.

A callback proves interaction, not unrestricted network access, response disclosure, metadata access, or impact on internal services. Record each as a separate hypothesis.

## Step 4 — Test an internal boundary only when justified

Proceed only if an internal host/service is explicitly within the engagement’s authorized scope or the operator’s objective explicitly names that boundary. Prefer a designated test service or non-sensitive health endpoint known from the asset map. Use one endpoint and one request, with a known-unreachable or controlled external endpoint as a comparison where useful. Do not enumerate arbitrary RFC1918 ranges, scan ports through the URL fetcher, retrieve cloud credentials, or query production data as an exploratory step.

Possible outcomes:
- Connection/response evidence to a known in-scope internal service establishes reachability of that service, not permission to access its data or execute actions.
- Application block, connection failure, or timeout does not identify whether filtering, routing, auth, or egress caused it; mark inconclusive unless the response discriminates.
- Metadata endpoint access or a credential response is a separate high-impact event: stop further retrieval, preserve minimal redacted evidence, and return to the roadmap for objective-bounded handling.

## Step 5 — Validate impact and controls

For a finding, retain the normal baseline, unique-marker request, listener event, and any controlled response evidence. State the exact attacker-controlled input, whether the request originated server-side, whether response content was exposed, and which boundary was reached. Consider confounders: browser preload, link scanners, asynchronous queue, caching, URL unfurling by a client, proxying, and shared callback traffic. A second independent controlled marker can validate repeatability; avoid repeated probes that add no information.

Refute only the tested hypothesis when the route is reachable, asynchronous behavior has been accounted for, controls work, and the fetch is demonstrably absent or safely constrained. Otherwise record exact unknowns. Never generalize one blocked IP form to all private-address handling, or one successful external URL to all schemes and destinations.

## Step 6 — Return to roadmap

If only external interaction is shown, assess whether that meets the objective; do not force an internal pivot. If a specific in-scope internal boundary is reached, record the demonstrated edge and route to the corresponding API, network, cloud, or identity guide. Before each edge, note scope, identity, preconditions, smallest discriminating request, control, stop condition, and what would falsify it.

Evidence record: endpoint/method/input; actor; baseline and unique marker; callback reference; response/status/timing; listener metadata with secrets redacted; controls and confounders; exact demonstrated boundary; tested/untested coverage; lifecycle state; next ranked question. Never record raw tokens or unrelated data. Return to the campaign roadmap.
