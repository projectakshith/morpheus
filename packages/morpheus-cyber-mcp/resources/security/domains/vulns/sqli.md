# Database Query Injection Branch — SQL Injection

Load this branch only when an observed input plausibly reaches a SQL query: source code/dataflow, database-specific error behavior, a query-backed feature, or a scanner lead. A database banner elsewhere does not establish an injectable sink. Follow the campaign roadmap and test only in-scope routes with the engagement's method/rate/effect limits.

## Routing tree

```text
Observed query-backed input
 ├─ Source available? Trace input → query construction → parameter binding → response/side effect
 ├─ No source? Establish normal baseline and identify input grammar / response controls
 ├─ Error differences? Validate parser context; errors alone are weak evidence
 ├─ Boolean/content difference? Compare true/false pair, baseline, and unrelated input control
 ├─ Timing hypothesis? Use only if cheaper observable paths fail; paired randomized controls
 ├─ Reproducible DB-dependent behavior? Confirm narrowly; stop at objective minimum
 └─ No effect / blocked / noisy? Reject tested hypothesis or mark inconclusive; route elsewhere
```

Related: `skills/security/api-fuzzing.md` for input and content-type mapping; `skills/security/impact-assessment.md` for minimal proof; `skills/security/evidence-report.md` for findings; `web/map` for app context. Use `http_probe` for one controlled request at a time when available; `security_recon` can help identify routes/technology but cannot confirm SQLi. For source review, trace the specific handler into query construction and database driver; static patterns are candidates until reachable behavior is established. Use specialists (`The Keymaker` for protocol/schema context, `The Oracle` for controls, `The Verifier` for evidence challenge) only when the task benefits from them; they do not replace observable proof.

## Step 1 — Establish sink, context and baseline

Record route, method, parameter location, content type, authentication identity, normal value, response shape, timing, and any relevant application workflow. Determine whether the value is expected to be numeric, quoted text, sort/filter identifier, JSON field, search expression, or a value that is not actually query-backed. If source is available, follow user input to the executed query and determine whether parameters are bound or concatenated; verify the path is reachable under the tested configuration.

Make a normal baseline request and a benign changed-value control. A generic 500, WAF response, or changed result count is not sufficient evidence. Keep data access out of the test unless the objective explicitly requires a bounded demonstration.

## Step 2 — Pick the least costly discriminator

- **Syntax/parser hypothesis:** use one harmless metacharacter appropriate to the input context, then compare with baseline and a syntactically ordinary alternative. Treat an error as evidence of parser handling only; it does not prove attacker-controlled SQL execution.
- **Expression evaluation hypothesis:** where the input is numeric and the application returns a stable record/result, compare equivalent expressions (e.g. a value and an arithmetic equivalent) against a non-equivalent control. Identical content alone can arise from normalization or application parsing; it is not confirmation.
- **Boolean inference hypothesis:** use a logically true/false pair appropriate to the observed quoting/context. Compare response semantics, not just status: stable content markers, record counts, lengths, and application behavior. Repeat only enough to distinguish normal variability/cache effects.
- **Error-based hypothesis:** inspect server-side error details only when the response exposes them. Match the error to the tested input and control; generic validation failures and framework exceptions do not confirm SQL execution.
- **Time-based hypothesis:** use only when response-based discriminators are unavailable and the engagement budget allows it. Prefer a short, bounded delay (about 2 seconds, not repeated long sleeps). Interleave several baseline and probe observations; compare medians and variance, avoid concurrent requests, and stop on latency/health degradation. A single slow request is noise, not proof. Do not use expensive recursive queries or resource-exhaustion payloads.
- **Out-of-band hypothesis:** use only an operator-controlled listener that is in scope and explicitly permitted; callback evidence can establish server-side interaction, while silence is inconclusive. Do not use third-party callback infrastructure or exfiltrate query results.

Change one variable per request. Avoid broad payload lists, stacked statements, schema enumeration, filesystem primitives, and command-execution features as discovery probes.

## Step 3 — Confirmation threshold

A confirmed SQL injection requires a repeatable, input-dependent server-side behavior consistent with query interpretation, a matched baseline/control, and elimination of plausible alternatives such as reflection, caching, normal parsing, WAF behavior, or unrelated latency. State precisely which input/context and behavior are proven. If only a scanner signature, syntax error, or timing anomaly exists, keep `candidate` or `needs-validation`.

Refute the tested hypothesis when the route is reachable, controls behave as expected, and the suspected input is consistently parameterized/validated or fails to affect query behavior. Scope that rejection to the tested parameter, route, method, identity, and format. Missing auth, unexercised code path, unavailable DB response, or noisy timing means inconclusive—not safe.

## Step 4 — Bound impact and next branch

Once confirmed, identify the minimum objective-relevant impact without broad extraction. If a benign, non-sensitive constant or designated test row establishes query influence, stop there unless the operator’s stated objective requires more. Do not enumerate schemas/tables, retrieve customer records, read server files, pivot to credentials, or invoke command execution merely because the injection could theoretically support them. Any further impact test needs a separate hypothesis, demonstrated prerequisites, explicit data/effect limits, and continued scope.

A demonstrated query effect may route to authorization review (data visibility by identity), but it does not prove authorization failure. Record the exact transition and evidence independently.

## Evidence to return

Record redacted request/response references; endpoint and parameter context; identity; baseline/probe/control results; repeatability and timing distribution if relevant; source trace if available; confounders ruled out; tested coverage cell; exact demonstrated effect; lifecycle state; and a next ranked question. Never store raw credentials, tokens, or unrelated database content. Return to the roadmap with the result and stop condition.
