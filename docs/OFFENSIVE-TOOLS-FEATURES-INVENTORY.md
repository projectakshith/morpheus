# Morpheus offensive tools & features inventory

Rollout list for making Morpheus the strongest security harness: complete tool
arsenal + full execution surface + durable memory/planning + stealth routing +
evidence-grade reporting. Every item lands as its own small `feat:` commit in
the order below, on existing Morpheus rails: one closed-schema capability per
driver, bounded process runner, SHA-256 artifacts, coverage denominators,
`provider_status` readiness reporting.

External binaries are discovered/reported, never silently installed
(`provider_install_plan` stays the mechanism).

## Live today (28 drivers — do not rebuild)

- Recon: `subfinder`, `dnsx`, `httpx`, `katana`, `naabu`, `nmap`, `ffuf`,
  `nuclei`, `uncover`
- Android static: `aapt2`, `aapt2-manifest`, `apksigner`, `jadx`, `apktool`
- Source/supply-chain/appsec: `semgrep`, `gitleaks`, `syft`, `trivy`,
  `osv-scanner`, `grype`, `nikto`, `checkov`, `spectral`
- TLS/API: `sslyze`, `schemathesis`
- Native verifiers: http / dns / jwt

## Stage A — eyes: see everything

1. `web.js-mining` (native driver) — endpoints, params, secrets, sourcemaps
   mined from JS bundles.
2. `web.traffic-record` — recording proxy snapshots (request/response pairs,
   hashed) bindable to findings.
3. `browser.session` — Playwright-class automation: per-identity contexts,
   screenshots/DOM evidence, human takeover/handback.
4. Passive OSINT expansion — CT-log/passive-DNS/Wayback/gau-class drivers,
   GitHub leak search, dangling-CNAME takeover detection, ASN/range expansion,
   zone-transfer probes.
5. Param miner (`web.param-mining`, arjun-class).

## Stage B — hands: execution surface

6. `exec.interactive` — persistent PTY sessions in an ephemeral worker
   (recorded, time/output-capped, cancellable) for REPL tools: DB shells,
   proxies, `msfconsole`, `sliver-client`, `evil-winrm`.
7. `oob.callbacks` — interactsh-class DNS/HTTP callback listener with
   correlation IDs; blind SSRF/SQLi become provable.
8. Dynamic workloads — spawn/stop lifecycle for sidecar services (C2-class,
   BloodHound service, Ghidra service) à la Decepticon `ops_start/stop`.

## Stage C — exploitation-grade validators

9. `api.graphql` — introspection, batching/alias abuse, field-level authz.
10. `api.websocket` — handshake/auth/message fuzzing.
11. `api.spec-import` — OpenAPI/Postman/HAR import into typed targets.
12. `auth.jwt-attack` — alg confusion, kid/jku/x5u, weak secret, claim
    escalation (verify-only exists today; attacks are new).
13. `auth.oauth` — redirect_uri manipulation, state/CSRF gaps, token
    lifecycle/replay.
14. `auth.session-matrix` — session fixation/lifecycle, role × object ×
    method authorization matrix (IDOR/BOLA differential at scale).
15. Injection family (one capability each, paired control tests):
    `injection.sql` (union/blind/time + DB-enumeration proof),
    `injection.nosql`, `injection.command`, `injection.ssti`,
    `injection.xxe`, `injection.ssrf` (→ cloud metadata via OOB),
    `injection.deserialization`, `injection.prototype-pollution`,
    `injection.smuggling`, `injection.cache`, `injection.host-header`.
16. `bizlogic.race` — race/TOCTOU, price/workflow/coupon abuse, token replay,
    state-machine bypass harnesses.

## Stage D — breadth families

17. Cloud/container: `cloud.iam-enumerate` (AWS/Azure/GCP read-only +
    privilege paths, Prowler/ScoutSuite/CloudFox-class), `cloud.bucket-hunt`,
    `k8s.rbac-audit` (kube-bench/kubescape-class), container runtime checks.
18. AD/enterprise: `ad.netexec`, `ad.bloodhound-collect` + graph ingest,
    `ad.impacket`, SMB/LDAP/Kerberos/SNMP deep probes, ADCS checks.
19. Binary/reversing: `binary.ghidra` headless, `binary.rizin`,
    `binary.checksec`, native-lib analysis.
20. Fuzzing: `fuzz.harness-gen` (AFL++/libFuzzer), `fuzz.protocol`
    (boofuzz-class), crash triage/minimization/reproduction.
21. Mobile dynamic: `android.dynamic` (MobSF API, Frida/objection),
    traffic-binding on-device.
22. Data extraction: `data.db-dump` (postgres/mysql/mongo/redis enumerate +
    dump), `data.bucket-harvest`, `data.artifact-hunt`
    (.env/.git/backups/dumps/key material) — per-source manifests + SHA-256.
23. Credential tooling: `secrets.verify` (TruffleHog-class classify),
    `creds.offline-crack` (hashcat/john, local-only), targeted auth-matrix
    tester.
24. Network depth: `network.masscan` (huge ranges), NSE script packs,
    `network.tls-deep` (sslyze follow-ups), service banner/version probes.
25. Wordlist packs: bundled SecLists subsets (subdomains/content/params/
    passwords), structured + bounded per purpose.
26. Exploit framework drivers: `exploit.metasploit`, `exploit.sqlmap-class`
    via the interactive/PTY surface.

## Stage E — stealth routing options (additive)

27. Noise profiles `normal | low-and-slow | stealth`: jittered pacing,
    concurrency caps, template restraint, 429 backoff.
28. WireGuard/netns egress adapter making the existing `wireguard-netns`
    route usable for raw/UDP-capable tools.
29. Per-identity route + fingerprint stability (UA/TLS/browser coherent per
    identity; sessions never cross identities).
30. Leak-preflight probe (egress IP / remote-DNS verification through the
    bound route before first real request).

## Stage F — brain: planning, memory, autonomy quality

31. Persisted ledger — facts (append-only), intents (claim/heartbeat/
    conclude), assets, coverage rows + frontier, retests — in the existing
    SQLite evidence store; `security_state` becomes a projection.
32. Task-graph planner — dependency DAG, new facts auto-spawn downstream
    intents, deterministic frontier scheduler, code-checked termination.
33. Runtime observer/monitor — stall/repetition/budget-drift diagnostics,
    forced replan; drift correction without stopping the worker.
34. Hypothesis tournaments — competing hypotheses with paired negative
    controls (oracle/twins as runtime functions over the ledger).
35. Lessons/memory — failure-pattern auto-prompter (rewrites worker guidance
    per target class), cross-engagement lessons, asset knowledge graph,
    technique/model success-rate scorecards feeding provider selection.
36. App intent model — learn intended workflows from traffic; differential
    testing of price/state/role/workflow invariants (business-logic hunting).
37. Long-haul autonomy — durable jobs, checkpoint/resume, watch-and-wake on
    target change, budget-aware wrap-up reserve, overnight autopilot runs.

## Stage G — proof & reporting

38. Falsifier + blind replay as enforced pipeline stages before `confirmed`;
    retest loop as executed proof (verdict stored separately).
39. Report engine — dedup/novelty fingerprints, CVSS-from-breakdown,
    CVE/CWE format + applicability checks, Markdown + SARIF + JSON export,
    coverage appendix (unexamined cells listed), per-program report formats
    (HackerOne/Bugcrowd/Intigriti/custom), curl/PoC reproduction blocks.
40. Fix forge — PoC → minimal fix → tests → retest → PR (coding-harness
    native; no pure-pentest rival offers the full loop).
41. Run replay/export — full trace + evidence index a second engineer can
    re-derive every finding from.

## Stage H — performance & evaluation

42. Model router — cheap/fast models for recon, frontier models for
    planning/exploit/verify, local fine-tuned specialists for subtasks;
    per-role provider profiles.
43. Context economy — tool-result compaction/summarization with verbatim
    recent turns, evidence-ref retrieval instead of raw dumps.
44. Parallel intents — budgeted parallel workers, parallel independent
    reviews, worktree isolation for code targets.
45. MCP both ways — serve Morpheus providers as MCP tools; ingest external
    MCP security servers (150+-tool catalogues) through the same runtime.
46. Private eval suite — seeded targets + clean controls, pinned
    model/tool versions; metrics: precision, false-confirm-on-controls = 0,
    coverage completeness, replayability, cost/time-to-proof. Denominators
    always published with numbers.
47. Operator UX — live attack-flow view: frontier map, worker timelines,
    budget burn, route health, next intents; one-command engagement
    presets (bug-bounty sweep / deep webapp / cloud / mobile).

## Non-goals

- No fixed persona fleet as architecture (roles are runtime functions).
- No new datastore/service (SQLite + workspace files only).
- No benchmark-percentage chasing; the private eval suite is the measure.
