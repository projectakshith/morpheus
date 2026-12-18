# MORPHEUS Offensive Tools Implementation Plan

**Status:** delegation-ready implementation plan  
**Repository:** `/Users/akshithrajesh/Developer/morpheus`  
**Branch baseline:** `fix/attack-mode-autonomy`  
**Purpose:** give MORPHEUS broad, reliable offensive capability through operation-oriented interfaces and best-fit providers without cloning pi-cyber or exposing raw binaries as the planner abstraction.

## 1. Outcome

MORPHEUS attack mode must be able to request an operation such as `android.decompile`, `http.probe`, or `ad.graph`, select a compatible runtime provider, pass a deterministic authorization gate, execute within reserved budgets, preserve raw and normalized artifacts, independently verify material claims, and report exact coverage and failures.

This is not complete when tools merely appear in a registry. A capability is complete only when:

1. runtime readiness and version are discovered;
2. arguments are schema-validated and bounded;
3. the action proposal passes the deterministic gate;
4. execution has timeout, cancellation, concurrency, and output limits;
5. partial artifacts survive nonzero exit, timeout, cancellation, and parser failure;
6. raw output, stderr, normalized observations, hashes, and provenance are retained;
7. coverage records intended, completed, skipped, and unresolved inputs;
8. at least one independent verifier exists for material claims;
9. attack mode can invoke it end to end;
10. coding mode remains unchanged.

## 2. Existing foundation — do not rebuild

| Component | Location | State |
|---|---|---|
| Canonical task identity | `src/core/history.ts` | implemented |
| Typed action proposal and deterministic gate | `src/core/actionGate.ts` | implemented, not connected to dispatch |
| Capability/provider catalog | `src/security/capabilities.ts` | implemented |
| Runtime executable/version discovery | `src/security/providerDiscovery.ts` | implemented |
| Core recon provider descriptors | `src/security/reconProviders.ts` | implemented |
| Existing evidence database | `src/security/evidence/db.ts` | inspect and extend where appropriate |
| Existing scoped HTTP/recon | `src/tools/http.ts`, `src/tools/security.ts` | preserve behavior |

Relevant commits: `6d2dbad`, `f561f98`, `0c0a56b`, `169d33d`. Current validated baseline after the latest slice: 562/562 tests, typecheck, and build passed.

`src/tools/offensiveScanners.ts` contains placeholder tools that only echo arguments. Do not treat them as providers or evidence. Replace or retire them only after real drivers are connected.

## 3. Architecture to implement

```mermaid
flowchart LR
  M[Model/planner] --> R[CapabilityRequest]
  R --> S[Provider selector]
  D[Runtime discovery] --> S
  S --> P[Hash-bound ExecutionPlan]
  P --> G[Deterministic action gate]
  G -->|approved| B[Atomic budget reservation]
  B --> X[Bounded provider driver]
  X --> A[ArtifactSet]
  A --> N[Normalizer]
  N --> V[Independent verifier]
  V --> E[Evidence + coverage commit]
  G -->|rejected| Q[Typed diagnostics]
  X -->|partial/failure| A
```

### 3.1 Required contracts

Create these as small modules under `src/security/runtime/`:

- `CapabilityRequest`: operation, target refs, required features, constraints, expected evidence.
- `ProviderDescriptor`: ID, capabilities, runtime requirements, credentials, quality, parser version.
- `ExecutionPlan`: task/contract/proposal hashes, selected provider/version, sanitized argv, environment refs, budgets, artifact paths, parser ID.
- `BudgetReservation`: requests, wall time, concurrency, target count, bytes; states `reserved | committed | released`.
- `ProviderRun`: timestamps, exit/signal, timeout/cancel flags, stdout/stderr artifacts, parser diagnostics.
- `ArtifactSet`: immutable references and SHA-256 hashes, never bulk bytes in session state.
- `Observation`: `OBSERVED | DERIVED | HYPOTHESIS | UNKNOWN`, source artifact and exact record/line reference.
- `Coverage`: intended denominator, attempted, completed, skipped, unresolved, blind spots.
- `ProviderFailure`: `EXECUTABLE_MISSING | VERSION_UNSUPPORTED | CREDENTIAL_MISSING | INVALID_ARGUMENTS | SCOPE_REJECTED | TIMEOUT | CANCELLED | NONZERO_EXIT | PARSER_FAILURE | PARTIAL_SUCCESS | TARGET_FAILURE | INSUFFICIENT_EVIDENCE`.
- `VerificationResult`: claim, independent method, result, evidence refs, confounders.

All serialized records need a schema version. Hash canonical JSON, not insertion-order JSON.

### 3.2 Driver boundary

One generic process runner owns spawning. Provider drivers only declare:

- executable and supported version range;
- typed argument schema and safe argv builder;
- effects and budget estimate;
- parser and partial-output strategy;
- credential requirements;
- independent verification suggestions.

Never invoke through a shell. Use `spawn(executable, argv, { shell: false })`. Bound stdout/stderr independently and stream raw bytes to artifacts. Kill the process tree on timeout/cancellation. Redact secrets from event summaries while retaining protected raw artifacts where explicitly required.

## 4. Provider portfolio

Selection labels:

- **P0:** foundational; implement first.
- **P1:** high-value expansion.
- **P2:** specialist or environment-heavy.
- **Adopt:** wrap the mature provider.
- **Build:** MORPHEUS-native semantics are preferable.
- **Compose:** orchestrate multiple providers.

### 4.1 Reconnaissance and web

| Priority | Capability | Primary provider | Secondary/verification | Strategy |
|---|---|---|---|---|
| P0 | `subdomains.passive` | subfinder | amass passive, DNS verification | adopt |
| P0 | `dns.resolve` | dnsx | system resolver / authoritative query | adopt |
| P0 | `http.probe` | httpx | scoped native HTTP request | adopt |
| P0 | `web.crawl` | katana | browser/network capture | adopt |
| P0 | `network.ports` | naabu | nmap connect/service probe | compose |
| P0 | `web.content-discovery` | ffuf | direct HTTP control request | adopt |
| P0 | `vulnerabilities.scan` | nuclei | finding-specific manual verifier | adopt |
| P0 | `internet.assets` | uncover | provider-specific API query | adopt |
| P1 | `network.services` | nmap | protocol-specific probe | adopt |
| P1 | `subdomains.permute` | alterx + puredns/shuffledns | authoritative DNS controls | compose |
| P1 | `web.parameters` | Arjun | route-aware manual requests | adopt |
| P1 | `tls.assess` | testssl.sh or sslyze | OpenSSL/native TLS handshake | choose after fixture comparison |
| P1 | `oob.interactions` | interactsh | unique-marker replay | adopt |
| P2 | broad high-rate ports | masscan | nmap validation | only when budgets explicitly permit |

Do not infer service versions from open ports. Do not promote nuclei matches to confirmed findings without effect-specific verification.

### 4.2 API testing

| Priority | Capability | Provider | Notes |
|---|---|---|---|
| P0 | `api.schema-test` | Schemathesis | OpenAPI, GraphQL, gRPC; generated cases and stateful workflows |
| P1 | `api.rest-sequence` | RESTler | compile OpenAPI then bounded request sequence generation |
| P1 | `graphql.inspect` | MORPHEUS-native + graphql-cop/graphqlmap candidate | introspection, operation map, auth/ownership matrix |
| P1 | `api.route-import` | OpenAPI/Postman/HAR native parsers | deterministic normalized operation inventory |
| P1 | `api.authorization-matrix` | MORPHEUS-native | signed-out, same-role cross-account, cross-tenant, admin; opaque credential refs |

### 4.3 Source, dependency, secrets, and supply chain

| Priority | Capability | Primary | Secondary |
|---|---|---|---|
| P0 | `source.sast` | Semgrep | CodeQL for deep supported-language analysis |
| P0 | `source.secrets` | Gitleaks | TruffleHog verified-secret mode |
| P0 | `dependencies.vulnerabilities` | OSV-Scanner | Trivy filesystem scan/ecosystem-native audit |
| P0 | `artifacts.sbom` | Syft | Trivy SBOM |
| P1 | `artifacts.vulnerabilities` | Grype | Trivy |
| P1 | `repository.history-secrets` | TruffleHog | Gitleaks git mode |
| P1 | `code.dataflow` | CodeQL | Semgrep Pro where available |

Raw credentials go to protected loot/evidence storage; task/session state receives only opaque references and fingerprints.

### 4.4 Cloud, containers, and Kubernetes

| Priority | Capability | Provider | Verification |
|---|---|---|---|
| P1 | `cloud.aws-enumerate` | CloudFox | native AWS API control query |
| P1 | `cloud.posture` | Prowler | individual cloud API checks |
| P1 | `cloud.multicloud-posture` | ScoutSuite | provider API verification |
| P0 | `container.image-scan` | Trivy | Grype |
| P0 | `container.sbom` | Syft | Trivy |
| P1 | `kubernetes.benchmark` | kube-bench | direct config/API evidence |
| P1 | `kubernetes.exposure` | kubescape or kube-hunter | Kubernetes API verification |
| P1 | `iac.scan` | Checkov | Trivy config / tfsec where still appropriate |

Cloud providers require explicit identity and account/tenant binding. Discovery must report credential presence through opaque refs, never secret values.

### 4.5 Active Directory and enterprise protocols

| Priority | Capability | Provider | Notes |
|---|---|---|---|
| P1 | `ad.enumerate` | NetExec | bounded protocol modules; no implicit credential reuse |
| P1 | `ad.graph` | BloodHound CE collectors | preserve collector inputs and graph import artifact |
| P1 | `windows.protocols` | Impacket | expose operation-specific capabilities, not arbitrary example scripts |
| P1 | `smb.enumerate` | NetExec + smbclient | independent listing/control |
| P1 | `ldap.query` | ldapsearch or native LDAP library | typed filter/base/attributes |
| P1 | `snmp.query` | snmpwalk | bound OIDs, versions, and target count |
| P2 | `kerberos.analyze` | Impacket/NetExec | explicit identity and effects |

### 4.6 Authentication, credentials, and injection

| Priority | Capability | Provider | Rules |
|---|---|---|---|
| P0 | `jwt.analyze` | jwt-hack or mature JOSE library + MORPHEUS verifier | decode before tamper; generated carriers are not proof |
| P1 | `sqli.assess` | sqlmap | targeted parameters only; manual control required |
| P1 | `password.audit` | hashcat | offline artifacts only by default; strict compute budgets |
| P1 | `password.audit-cpu` | John the Ripper | offline artifacts only |
| P1 | `oauth.inspect` | MORPHEUS-native | redirect, PKCE, state/nonce, token audience/issuer matrix |
| P1 | `session.inspect` | MORPHEUS-native | cookie/token lifecycle and role-bound replay |

### 4.7 Binary analysis and fuzzing

| Priority | Capability | Primary | Secondary |
|---|---|---|---|
| P1 | `binary.metadata` | file/readelf/objdump/checksec | LIEF |
| P1 | `binary.decompile` | Ghidra headless | Binary Ninja provider if licensed |
| P1 | `binary.quick-analysis` | radare2/rizin | Ghidra verification |
| P1 | `binary.symbolic` | angr | focused paths only |
| P2 | `binary.fuzz` | AFL++ | libFuzzer/Honggfuzz based on harness |
| P2 | `protocol.fuzz` | boofuzz | custom deterministic fixture |

Untrusted binaries are data. Run analyzers in an isolated workspace/container with network disabled unless the task requires it.

### 4.8 Controlled egress and OPSEC profiles

MORPHEUS must support operator-owned egress routing for engagements that require source-network separation or low-noise execution. Call this **controlled egress**, not anonymity or “untraceability”: target logs, proxy/VPN logs, account identity, TLS/application fingerprints, timing correlation, endpoint telemetry, and operator mistakes can still identify or link activity.

#### Prior art and selection

| Candidate | Official source | Verdict | MORPHEUS use |
|---|---|---|---|
| Tor SOCKS | `https://spec.torproject.org/path-spec/stream-isolation.html` | adopt | Optional TCP egress. Use application-provided SOCKS isolation tokens so unrelated engagements, identities, and sessions do not share circuits. |
| Tor `SafeSocks`/`TestSocks` | `https://support.torproject.org/little-t-tor/troubleshooting/check-for-leaks/` | adopt | Startup validation and fail-closed DNS-leak detection for Tor profiles. |
| libcurl proxy support | `https://curl.se/libcurl/c/CURLOPT_PROXY.html` | adopt | Native HTTP transport. `socks5h://` delegates hostname resolution to the proxy; plain `socks5://` may resolve locally. Explicit proxy options override ambient environment variables. |
| WireGuard + Linux network namespaces | `https://www.wireguard.com/netns/` | compose | Strong process/container egress boundary. A namespace can expose only a WireGuard interface, preventing ordinary direct fallback. |
| mitmproxy modes | `https://docs.mitmproxy.org/stable/concepts/modes/` | adopt for capture | HTTP(S), local, WireGuard, TUN, transparent, upstream, SOCKS, and DNS capture for authorized traffic analysis. It is an inspection provider, not an anonymity guarantee. |
| proxychains-ng | `https://github.com/rofl0r/proxychains-ng` | compatibility fallback | Wrap dynamically linked TCP clients that lack proxy support. Not the primary boundary: preload hooks can be bypassed, static/setuid programs are problematic, and UDP coverage is limited. |
| MORPHEUS egress controller | this plan | build | Own profiles, policy, credential refs, provider compatibility, health checks, leak tests, fail-closed dispatch, evidence, and cleanup. Do not build a new onion network, VPN protocol, or generic proxy server. |

#### Architecture

```mermaid
flowchart LR
  R[Capability request] --> P[Egress profile resolver]
  P --> C[Compatibility and leak-policy check]
  C --> H[Non-target health and egress verification]
  H --> X[Bounded provider execution]
  X -->|native proxy support| S[SOCKS5h / HTTP CONNECT]
  X -->|whole-process boundary| N[Network namespace / container]
  S --> E[Operator-owned proxy, Tor, or VPN egress]
  N --> E
  E --> T[Scoped target]
  C -->|unsupported or unhealthy| B[Fail closed: no direct fallback]
```

#### Required contracts

- `EgressProfile`: opaque ID, type `direct | http-connect | socks5h | tor | wireguard-netns`, endpoint reference, credential reference, DNS policy, isolation policy, health-check policy, permitted capabilities, and lifecycle state.
- `EgressRequirement`: `direct-allowed | proxy-required | isolated-required`, declared by the engagement and copied into the hash-bound execution plan.
- `ProviderTransportSupport`: explicit support for HTTP proxy, remote-DNS SOCKS, TCP-only, UDP, raw sockets, browser transport, namespace execution, and unsupported modes.
- `EgressVerification`: timestamp, profile fingerprint, route type, observed egress address or opaque verifier result, DNS-leak result, transport fingerprint where measurable, and evidence refs. Never store proxy credentials in state or diagnostics.
- `IsolationKey`: engagement ID plus identity/session reference. For Tor, map this to SOCKS authentication isolation tokens; do not rotate circuits per request because that increases correlation/noise and destroys session consistency.

#### Mandatory behavior

1. **Fail closed.** If a request requires an egress profile and it is unavailable, unhealthy, unsupported by the provider, or fails leak verification, return `EGRESS_UNAVAILABLE`, `EGRESS_UNSUPPORTED`, or `EGRESS_LEAK_DETECTED`. Never silently run direct.
2. **Remote DNS where required.** SOCKS profiles use `socks5h` or an equivalent proxy-resolved hostname path. Disable or isolate local resolver access in namespace profiles. Tor profiles enable and verify `SafeSocks`; `TestSocks` is used during validation.
3. **No ambient proxy inheritance.** Clear inherited `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, and `NO_PROXY` unless the execution plan explicitly binds them. Provider-specific proxy arguments win over environment variables.
4. **One route per execution plan.** Bind profile fingerprint and verification receipt into the plan/evidence. Redirects, OOB callbacks, browser subresources, and provider child processes must retain the same route or be blocked.
5. **Session isolation, not random churn.** Keep authenticated workflows on a stable profile/session. Separate different engagements, tenants, accounts, and browser profiles. Record route changes as explicit events.
6. **Low-noise controls are separate from identity routing.** Rate, concurrency, deterministic delay/jitter bounds, retries, and stop-on-429 belong to execution budgets. They reduce noise but do not create anonymity.
7. **Protocol honesty.** Tor and ordinary SOCKS profiles are TCP-centric. UDP, raw SYN scans, ICMP, QUIC, DNS, and OOB transports require an explicitly compatible VPN/namespace profile or are blocked.
8. **No public “free proxy” automation.** Use operator-owned or contractually approved infrastructure. Unknown relays can observe, alter, log, or inject traffic.
9. **No stealth guarantee.** Reports state the route used and residual attribution risks; they never claim activity was untraceable.

#### Capabilities

| Priority | Capability | Strategy | Output |
|---|---|---|---|
| P0 | `egress.profile.validate` | MORPHEUS-native | readiness, protocol support, remote-DNS/leak result, profile fingerprint |
| P0 | `egress.route.verify` | MORPHEUS-native through selected route | route receipt and observed egress without contacting the target |
| P0 | `egress.execute` | compose with generic process runner | hash-bound route, sanitized environment, cleanup receipt |
| P1 | `egress.tor` | Tor SOCKS + isolation tokens | circuit-isolation policy and SafeSocks/TestSocks evidence |
| P1 | `egress.wireguard-netns` | WireGuard + network namespace/container | sole-egress interface proof, DNS policy, namespace cleanup |
| P1 | `traffic.capture` | mitmproxy | bounded flow/HAR artifacts for authorized inspection; separate from anonymity |
| P2 | `egress.compatibility-wrap` | proxychains-ng | typed fallback only for validated dynamically linked TCP providers |

## 5. Android/APK capability suite

Android analysis must be a composite workflow, because no single decompiler handles Java/Kotlin, resources, smali, native libraries, dynamic behavior, and anti-analysis reliably.

### 5.1 Selected providers

| Priority | Capability | Provider | Why / required output |
|---|---|---|---|
| P0 | `android.inventory` | apkanalyzer + aapt2 | package, SDK levels, permissions, components, files, DEX/native inventory |
| P0 | `android.decompile.dex` | JADX CLI | Java-like source, resources, manifest, deobfuscation, call graph/JSON where supported |
| P0 | `android.decode.resources` | Apktool | decoded resources and smali; rebuild support must be a separate write-effect capability |
| P0 | `android.static-scan` | MobSF API | normalized static report across APK/APKS/XAPK/AAB/DEX/SO and hybrid content |
| P0 | `android.signing.inspect` | apksigner | signer/certificate/scheme verification |
| P0 | `android.native.inventory` | readelf/objdump/checksec | architecture, exports/imports, hardening, JNI bridge map |
| P1 | `android.native.decompile` | Ghidra headless | decompile `.so`, call graph, strings/xrefs, scripted export |
| P1 | `android.dynamic.instrument` | Frida | spawn/attach, method/native hooks, controlled traces |
| P1 | `android.runtime-explore` | objection | filesystem, heap, key material, pinning checks, runtime exploration |
| P1 | `android.traffic` | mitmproxy | HAR/flows/certs; pair with device instrumentation |
| P1 | `android.rules.scan` | Semgrep + custom mobile rules | source/smali patterns with exact file/line evidence |
| P2 | `android.native-interactive` | r2frida/rizin | native runtime exploration where Ghidra+Frida is insufficient |
| P2 | `android.malware-triage` | YARA | bounded rule packs with rule provenance |

Official-source facts supporting the selection:

- JADX supports APK, DEX, AAB, APKS, APKM, XAPK, JAR/AAR/class/smali, resource/manifest decoding, deobfuscation, JSON output, and call graphs; its maintainers explicitly warn that decompilation is not always complete. Therefore store decompiler warnings and retain smali as the fallback truth source. Source: `https://github.com/skylot/jadx`.
- Apktool is purpose-built for reverse engineering APK resources and smali. Source: `https://apktool.org/`.
- MobSF supports static analysis of APK/APKS/XAPK/AAB/JAR/AAR/DEX/SO and dynamic Android analysis with REST/CLI integration. Source: `https://github.com/MobSF/Mobile-Security-Framework-MobSF`.
- Frida supports Android dynamic instrumentation, including rooted devices, Frida Gadget repackaging, or debugger-based setups. Source: `https://frida.re/docs/android/`.
- objection is Frida-powered and supports Android/iOS runtime exploration, container filesystem inspection, pinning tests, memory tasks, heap exploration, and keychain work. Source: `https://github.com/sensepost/objection`.
- Ghidra supports automated/headless disassembly, decompilation, graphing, scripting, broad architectures, and executable formats. Source: `https://github.com/NationalSecurityAgency/ghidra`.

### 5.2 Android composite pipeline

```mermaid
flowchart TD
  APK[APK/AAB/APKS/XAPK] --> H[SHA-256 + archive safety inspection]
  H --> I[aapt2/apkanalyzer inventory]
  H --> J[JADX decompile]
  H --> A[Apktool resource + smali decode]
  H --> M[MobSF static scan]
  I --> C[Component/permission/export map]
  J --> X[Java/Kotlin source observations]
  A --> X
  M --> X
  H --> SO[Extract native libraries]
  SO --> N[readelf/checksec inventory]
  N --> G[Ghidra headless when indicated]
  C --> V[Cross-tool verifier]
  X --> V
  G --> V
  V --> R[Evidence, coverage, report]
  R -->|explicit dynamic task| F[Frida/objection + traffic capture]
```

### 5.3 Mandatory APK safeguards and semantics

- Reject archive traversal, symlinks escaping the workspace, zip bombs, excessive entry counts, and excessive expansion ratio before extraction.
- Hash the original package and every derived artifact.
- Record package format, split APK relationships, ABI set, SDK levels, signer, and signing schemes.
- Keep JADX output, Apktool output, MobSF report, and native analysis separate; do not merge away contradictory observations.
- Map exported activities/services/receivers/providers, intent filters, deep links, permissions, network security config, backup/debug flags, WebViews, file providers, dynamic loading, reflection, crypto, storage, and embedded endpoints/secrets.
- Treat strings as leads. Confirm actual use with references/call paths or runtime evidence.
- Decompiler failures are coverage gaps, not absence of behavior. Fall back to smali and native disassembly.
- Rebuild/re-sign/repackage is a `write` effect and must be distinct from read-only analysis.
- Device/emulator actions require an explicit device identity in the execution plan. Persist installed package/version and cleanup state.
- Dynamic bypass output is an observation; confirm the security effect with a control run.

### 5.4 Android normalized outputs

- `AndroidPackageInventory`
- `AndroidSigningReport`
- `AndroidComponentMap`
- `AndroidPermissionMap`
- `AndroidDeepLinkMap`
- `AndroidNetworkPolicy`
- `AndroidEmbeddedEndpoint`
- `AndroidSensitiveMaterialLead`
- `AndroidNativeLibrary`
- `AndroidJniBinding`
- `AndroidRuntimeTrace`
- `AndroidCoverage` with DEX classes attempted/decompiled/failed, resources decoded/failed, ABIs and `.so` files analyzed/unresolved.

## 6. Agent work packages

Assign one writer per worktree. Agents must not edit the untracked `docs/opus-research/` tree. Each package starts with tests and ends with a small conventional commit.

### WP-A — Runtime contracts and artifact lifecycle

**Files:** `src/security/runtime/contracts.ts`, `artifacts.ts`, tests.  
**Deliver:** executable schemas, canonical hashing, immutable artifact manifest, typed failures, coverage.  
**Acceptance:** malformed records rejected; artifact hash verified; partial manifests serializable; secrets represented by opaque refs.

### WP-B — Process runner and budget ledger

**Files:** `runner.ts`, `budgetLedger.ts`, tests.  
**Deliver:** shell-free spawn, stream-to-artifact, independent stdout/stderr caps, timeout/cancel/process-tree cleanup, atomic reserve/commit/release.  
**Acceptance:** fixtures for timeout, cancellation, huge output, nonzero exit, malformed output, and concurrent reservation conflicts.

### WP-C — Deterministic dispatch integration

**Files:** security dispatch boundary in `src/core/agent.ts` or a dedicated wrapper; tests.  
**Deliver:** construct/validate proposals for attack-mode providers; immutable execution-decision event.  
**Acceptance:** rejected actions never spawn; approved actions bind proposal/contract/task/provider hashes; coding-mode dispatch is byte-for-byte behaviorally unchanged in regression tests.

### WP-D — Core recon drivers

**Providers:** subfinder, dnsx, httpx, katana, naabu, ffuf, nuclei, uncover.  
**Deliver:** descriptors, argument schemas, argv builders, parsers, fixtures, normalizers, verification hooks.  
**Acceptance:** no placeholder output; runtime readiness controls visibility; malformed JSONL salvages valid records; out-of-scope discovered assets remain candidates and are not automatically scanned.

### WP-E — Recon evidence and verification

**Deliver:** raw/normalized artifacts, source attribution, coverage denominator, controls for DNS/HTTP/ports/nuclei leads.  
**Acceptance:** open ports remain observations; scanner matches never auto-confirm findings; raw output linked by hash.

### WP-F — Android static foundation

**Providers:** apkanalyzer/aapt2, JADX, Apktool, apksigner.  
**Deliver:** archive safety gate, package inventory, decompile/decode/signature drivers, normalized Android records, fixture APKs.  
**Acceptance:** split/multidex/native APK fixtures; traversal/zip-bomb fixtures; decompiler partial failure retained; deterministic output manifest.

### WP-G — Android broad and native analysis

**Providers:** MobSF API, readelf/checksec, Ghidra headless.  
**Deliver:** service readiness/credentials, report parser, `.so` inventory, JNI mapping, Ghidra script exports.  
**Acceptance:** MobSF unavailable does not block JADX/Apktool branches; Ghidra only runs on indicated native artifacts; contradictory results remain explicit.

### WP-H — Android dynamic analysis

**Providers:** Frida, objection, mitmproxy.  
**Deliver:** device/emulator descriptor, package/process binding, bounded scripts/actions, traffic artifact import, cleanup events.  
**Acceptance:** wrong device/package rejected; version compatibility checked; attach/spawn failure typed; controls distinguish instrumentation from demonstrated effect.

### WP-I — Source/supply-chain providers

**Providers:** Semgrep, Gitleaks, TruffleHog, OSV-Scanner, Syft, Trivy, Grype.  
**Acceptance:** SARIF/JSON normalized; verified and unverified secrets distinct; raw secrets never enter state/events; ecosystem coverage recorded.

### WP-J — API providers

**Providers:** Schemathesis, RESTler, native OpenAPI/Postman/HAR importer and auth matrix.  
**Acceptance:** generated requests remain in scope and budget; state-changing operations require permitted effects; each operation records role/content-type/object ownership coverage.

### WP-K — Cloud/container/Kubernetes

**Providers:** Prowler, CloudFox, ScoutSuite, Checkov, kube-bench, kubescape/kube-hunter.  
**Acceptance:** cloud account/tenant and identity bound to plan; credentials opaque; no inferred permission from credential presence; API verifier for high-impact observations.

### WP-L — AD/enterprise providers

**Providers:** NetExec, BloodHound collectors, Impacket, smbclient, ldapsearch, snmpwalk.  
**Acceptance:** identity and domain/tenant explicit; no credential spray by default; protocol operations individually modeled; graph claims retain source edges.

### WP-M — Binary/fuzzing providers

**Providers:** Ghidra, rizin/radare2, angr, AFL++/libFuzzer, boofuzz.  
**Acceptance:** isolated analysis; network disabled by default; fuzz corpus/crashes hashed; reproduction command and minimization artifact retained.

### WP-N — Controlled egress and OPSEC profiles

**Providers:** native profile controller, libcurl-compatible HTTP/SOCKS transport, Tor, WireGuard/network namespaces, mitmproxy capture; proxychains-ng only as a compatibility fallback.
**Deliver:** typed egress profiles, provider transport matrix, opaque credential refs, remote-DNS policy, Tor stream-isolation keys, non-target route verification, fail-closed dispatch, route evidence, namespace/process cleanup, and residual-risk reporting.
**Acceptance:** a required profile never falls back to direct; local DNS leakage is detected and blocks execution; redirect/child/browser traffic cannot escape the bound route; unsupported UDP/raw-socket operations are rejected before spawn; different engagements/identities receive distinct isolation keys; authenticated sessions retain a stable route; inherited proxy environment cannot override the plan; credentials are redacted; cleanup passes after success, timeout, cancellation, and crash.

## 7. Test strategy

Every provider must have fixture-driven tests that do not require the real binary:

1. supported and unsupported version output;
2. executable absent and permission denied;
3. valid empty output;
4. valid multi-record output;
5. malformed line between valid records;
6. stderr warnings with successful exit;
7. nonzero exit with partial stdout;
8. timeout after partial output;
9. cancellation;
10. output/data cap;
11. parser version mismatch;
12. out-of-scope discovered target;
13. private/link-local resolution policy;
14. credential missing/expired;
15. exact coverage denominator and unresolved set;
16. artifact hashes and provenance;
17. independent verification success/failure/inconclusive;
18. required egress unavailable and no direct fallback;
19. SOCKS remote-DNS success and local-DNS leak rejection;
20. proxy environment scrubbing and explicit-profile precedence;
21. redirect, child-process, browser-resource, and OOB route retention;
22. unsupported UDP/raw-socket transport rejection;
23. Tor isolation-key separation and authenticated-session route stability;
24. namespace/process cleanup after success, timeout, cancellation, and crash.

Required commands per slice:

```bash
npm test
npm run typecheck
npm run build
git diff --check
```

## 8. Implementation order

1. WP-A contracts/artifacts.
2. WP-B runner/budget ledger.
3. WP-C dispatch gate integration.
4. WP-D one vertical provider (`dns.resolve`/dnsx), then expand the remaining seven.
5. WP-E evidence/verification.
6. WP-F Android static foundation.
7. WP-G Android MobSF/native pipeline.
8. WP-I source/supply chain and WP-J API in parallel.
9. WP-N controlled egress after the process runner and dispatch gate are stable; integrate one native HTTP path and one external TCP provider before broad rollout.
10. WP-H dynamic Android after device and egress contracts exist.
11. WP-K cloud/Kubernetes and WP-L AD.
12. WP-M binary/fuzzing.

Do not integrate dozens of binaries before one complete vertical capability proves discovery → selection → authorization → reservation → execution → artifact salvage → normalization → verification → coverage.

## 9. Provider evaluation scorecard

Before adding any provider, score 0–5 and record evidence:

- coverage and depth;
- accuracy/false-positive behavior;
- machine-readable output stability;
- bounded-control quality;
- partial-output and recovery behavior;
- independent verification options;
- maintenance/release health;
- platform support;
- credential and secret handling;
- deterministic/reproducible operation;
- integration and fixture cost;
- license/distribution constraints.

Adopt the provider only when it beats native or composite alternatives for that capability. A famous tool is not automatically the best provider.

## 10. Commit and review discipline

- Use red-green-refactor TDD.
- Keep commits cohesive: `test(security): ...`, `feat(security): ...`, `fix(security): ...`.
- No installation during implementation without operator consent; tests use fixtures and injected runners.
- Do not copy pi-cyber adapters, runner, evidence schema, or package layout. Reference behavior and independently implement MORPHEUS contracts.
- Do not modify unrelated runtime behavior or the untracked research documents.
- Do not claim a provider is usable from manifest/catalog presence. Report `cataloged`, `available`, `validated`, and `end-to-end verified` as distinct states.
- A slice is incomplete if tests pass but attack mode cannot produce a provenance-linked artifact through the deterministic gate.

## 11. Model-facing tool contracts and near-zero invocation errors

Provider breadth is only useful if models can call tools correctly. MORPHEUS must expose a small operation-oriented API with strict schemas, excellent descriptions, deterministic defaults, validation diagnostics, and one bounded repair pass. Models must not construct raw command lines.

### 11.1 Tool design rules

1. **One operation per tool.** Prefer `dns_resolve`, `http_probe`, `web_crawl`, and `apk_decompile` over a generic `run_security_tool` with a large mode switch.
2. **No raw flags.** Never expose `extra`, `flags`, `command`, `argv`, shell fragments, or arbitrary environment variables to the model.
3. **Closed schemas.** Every object uses `additionalProperties: false`; reject misspelled keys instead of silently ignoring them.
4. **Constrained values.** Use enums, formats, patterns, minimum/maximum, `minItems`, `maxItems`, and `uniqueItems`.
5. **Semantic field names.** Use `targets`, `recordTypes`, `maxDepth`, `severity`, and `timeoutMs`; never mirror obscure one-letter CLI flags.
6. **Safe deterministic defaults.** Optional fields have documented runtime defaults. Do not require the model to repeat standard limits.
7. **Separate effects.** Read-only analysis, authentication, write tests, repackaging, and destructive operations are different tools or capabilities.
8. **Opaque references.** Credentials, wordlists, templates, APKs, schemas, and other artifacts are referenced by IDs, never embedded as model-generated paths or raw secrets.
9. **Bound arrays.** Large target sets are artifact references or bounded lists; schemas state exact limits.
10. **Stable output envelope.** Every tool returns the same high-level outcome shape regardless of provider.
11. **Capability visibility follows readiness.** Do not show unavailable tools to the model. If no provider is ready, expose the blocker in capability state, not as a callable tool.
12. **Examples are valid fixtures.** Each description includes one minimal valid call and one sentence explaining when not to use it; examples are schema-tested in CI.

### 11.2 Required JSON Schema support

The current validator in `src/core/toolArguments.ts` only checks primitive types, enums, nested required fields, and array items. Extend it before exposing provider tools. Required keywords:

- `additionalProperties: false`
- `minLength`, `maxLength`, `pattern`, and supported `format`
- `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`
- `minItems`, `maxItems`, `uniqueItems`
- `minProperties`, `maxProperties`
- `const`
- local `$defs` and `$ref`
- `oneOf`, `anyOf`, and `allOf` with unambiguous diagnostics
- conditional requirements through `if`/`then`/`else`, or avoid them by splitting tools
- default metadata without silently coercing malformed values

Use a standards-compliant validator such as Ajv only after dependency approval and a technical comparison. If the existing validator is extended natively, back it with the same conformance fixtures. Validation must never mutate the original model arguments.

### 11.3 Validation and repair pipeline

```mermaid
flowchart LR
  C[Model tool call] --> J[Strict JSON parse]
  J -->|fail| D[Machine-readable diagnostic]
  J --> S[Schema validation]
  S -->|fail| D
  S --> M[Semantic validation]
  M -->|fail| D
  M --> G[Scope/effect/budget gate]
  G -->|reject| D
  D --> R[One bounded corrected call]
  R --> J
  G -->|approve| X[Provider execution]
```

Diagnostics must include:

```ts
interface ToolArgumentDiagnostic {
  code: "INVALID_JSON" | "MISSING_FIELD" | "UNKNOWN_FIELD" | "WRONG_TYPE" |
    "OUT_OF_RANGE" | "INVALID_FORMAT" | "CONFLICTING_FIELDS" |
    "UNRESOLVED_ARTIFACT" | "SEMANTIC_ERROR";
  path: string;             // JSON Pointer, e.g. /targets/0
  expected?: string;
  received?: string;        // bounded and secret-redacted
  message: string;
  correction?: string;
}
```

Rules:

- Return all independent errors up to a documented cap, not only the first.
- Use JSON Pointer paths and stable error codes.
- Never echo raw credentials or full tokens in diagnostics.
- Permit exactly one corrected-call attempt for schema errors.
- Preserve the original proposal/task/contract identity during repair.
- Do not retry scope, effect, stop-condition, or authorization rejection as a syntax problem.
- Repeated invalid output becomes `INVALID_ARGUMENTS`; it must not loop.
- Runtime failures use a separate taxonomy and require changed preconditions or new evidence before retry.

### 11.4 Model-facing result envelope

Every provider tool returns:

```ts
interface SecurityToolResult {
  schemaVersion: 1;
  invocationId: string;
  status: "success" | "partial" | "empty" | "blocked" | "failed" |
    "timed_out" | "cancelled";
  capability: string;
  provider: { id: string; version?: string; parserVersion: string };
  summary: string;
  observations: Observation[];
  artifacts: ArtifactReference[];
  coverage: Coverage;
  diagnostics: ProviderDiagnostic[];
  suggestedNextActions: SuggestedAction[];
  startedAt: string;
  completedAt: string;
}
```

The summary is bounded and safe for context. Bulk output remains in artifacts. `success` with zero records is represented as `empty`, not as a fabricated success observation. `partial` must identify exactly which inputs completed and which did not.

### 11.5 Canonical P0 tool schemas

These are the model-facing operations. Provider-specific argv stays internal.

#### `subdomain_enumerate`

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "domain": { "type": "string", "format": "hostname", "maxLength": 253 },
    "sources": { "type": "array", "items": { "type": "string", "pattern": "^[a-z0-9_-]{1,40}$" }, "maxItems": 20, "uniqueItems": true },
    "recursive": { "type": "boolean", "default": false },
    "timeoutMs": { "type": "integer", "minimum": 1000, "maximum": 120000, "default": 60000 }
  },
  "required": ["domain"]
}
```

#### `dns_resolve`

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "names": { "type": "array", "items": { "type": "string", "format": "hostname", "maxLength": 253 }, "minItems": 1, "maxItems": 256, "uniqueItems": true },
    "recordTypes": { "type": "array", "items": { "type": "string", "enum": ["A", "AAAA", "CNAME", "MX", "NS", "TXT", "SOA", "CAA", "SRV"] }, "minItems": 1, "maxItems": 9, "uniqueItems": true, "default": ["A", "AAAA", "CNAME"] },
    "resolverRefs": { "type": "array", "items": { "type": "string", "pattern": "^artifact:[a-zA-Z0-9_-]+$" }, "maxItems": 3 },
    "timeoutMs": { "type": "integer", "minimum": 1000, "maximum": 120000, "default": 30000 }
  },
  "required": ["names"]
}
```

#### `http_probe`

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "targets": { "type": "array", "items": { "type": "string", "format": "uri", "maxLength": 2048 }, "minItems": 1, "maxItems": 256, "uniqueItems": true },
    "ports": { "type": "array", "items": { "type": "integer", "minimum": 1, "maximum": 65535 }, "maxItems": 32, "uniqueItems": true },
    "followRedirects": { "type": "boolean", "default": true },
    "maxRedirects": { "type": "integer", "minimum": 0, "maximum": 10, "default": 3 },
    "includeTls": { "type": "boolean", "default": true },
    "includeTechnologies": { "type": "boolean", "default": true },
    "timeoutMs": { "type": "integer", "minimum": 1000, "maximum": 120000, "default": 10000 },
    "concurrency": { "type": "integer", "minimum": 1, "maximum": 50, "default": 10 }
  },
  "required": ["targets"]
}
```

#### `web_crawl`

Required fields: `targets`. Optional bounded fields: `maxDepth` 1–10, `maxUrls` 1–10000, `javascript` boolean, `headless` boolean, `formExtraction` boolean, `scope` enum `host|domain|exact`, `timeoutMs`, and `concurrency`. Redirect destinations are revalidated against scope before follow-up.

#### `port_discover`

Required fields: `hosts`. Optional: `ports` as bounded integers, `topPorts` enum `100|1000|full`, `scanType` enum `connect|syn`, `rate` 1–5000, `verify` boolean default true, `timeoutMs`. `syn` is only exposed when runtime privilege discovery confirms support.

#### `content_discover`

Required: one `baseUrl` and `wordlistRef`. Optional: method enum, bounded extensions, headers as secret-safe key/value records, expected status codes, matcher/filter records, request rate, recursion depth, timeout. Raw request bodies use an artifact reference. Never accept arbitrary ffuf flag strings.

#### `vulnerability_scan`

Required: `targets`. Optional: `templateIds`, `templateTags`, `excludeTemplateIds`, severity enum list, rate, concurrency, timeout. Require at least one bounded template selector unless the engagement explicitly permits a broad scan profile. Results are always leads requiring verification.

#### `internet_asset_search`

Required: `query` and provider enum. Optional: result limit 1–200 and credential reference. The query is searched, not automatically scanned. Discovered assets are candidates until scope validation.

### 11.6 Additional operation schemas

Each work package must add schemas following the same rules:

- Web/API: `parameter_discover`, `tls_assess`, `oob_session`, `api_import`, `api_schema_test`, `api_authorization_matrix`, `graphql_inspect`.
- Source/supply chain: `sast_scan`, `secret_scan`, `dependency_scan`, `sbom_generate`, `artifact_vulnerability_scan`.
- Cloud/container/Kubernetes: `cloud_posture_scan`, `aws_enumerate`, `image_scan`, `iac_scan`, `kubernetes_benchmark`, `kubernetes_exposure_scan`.
- Identity/enterprise: `ad_enumerate`, `ad_collect_graph`, `smb_enumerate`, `ldap_query`, `snmp_query`, `kerberos_analyze`.
- Authentication: `jwt_analyze`, `oauth_assess`, `session_assess`, `sqli_assess`, `password_audit`.
- Binary/fuzzing: `binary_inventory`, `binary_decompile`, `binary_analyze`, `binary_fuzz`, `protocol_fuzz`.
- Mobile: `apk_inventory`, `apk_decompile`, `apk_decode_resources`, `apk_static_scan`, `apk_signing_inspect`, `apk_native_analyze`, `android_instrument`, `android_runtime_explore`, `mobile_traffic_capture`.
- Egress/OPSEC: `egress_profile_validate`, `egress_route_verify`; ordinary network operations reference an opaque `egressProfileRef` rather than accepting proxy URLs, credentials, environment variables, or arbitrary routing flags.

For every schema, include: valid minimal call, valid maximal call, each missing required field, unknown field, wrong scalar type, empty array, maximum overflow, malformed target, conflicting options, unresolved artifact reference, and secret-redaction fixture.

### 11.7 Tool-description template

```text
<One sentence describing the observable operation and provider-independent output.>
Use when: <specific prerequisite and question answered>.
Do not use when: <common wrong operation; name the correct tool>.
Required: <fields>.
Defaults: <important defaults>.
Limits: <target/request/time/data bounds>.
Effects: <observe/read/auth/write/destructive/external>.
Output: <normalized observations, artifacts, coverage>.
Example: <one exact schema-valid JSON object>.
```

Descriptions must avoid marketing language and provider flags. Tool names, descriptions, schemas, runtime validators, and generated TypeScript types must originate from one descriptor to prevent drift.

### 11.8 Error-rate quality gates

Track these metrics per model and provider on held-out fixtures:

- JSON parse success rate;
- first-call schema validity;
- corrected-call success after one diagnostic;
- semantic validation success;
- wrong-tool selection rate;
- unsupported provider selection rate;
- scope/effect rejection rate;
- execution failure rate by cause;
- parser salvage rate;
- false completion rate;
- median calls and tokens to a valid execution.

Release gate for P0 tools:

- 100% schema conformance across deterministic fixtures;
- no unknown arguments silently accepted;
- no shell interpolation paths;
- no raw secrets in diagnostics or state;
- ≥99% first-or-single-repair valid calls on the maintained model benchmark set;
- 100% correct rejection for out-of-scope, over-budget, and effect-mismatched fixtures;
- 100% salvage of complete records preceding malformed/truncated output;
- zero false `success` states for failed, empty, partial, timed-out, or cancelled fixtures.

“Almost nil” model-call errors are a measured release criterion, not a prompt claim.

## 12. Definition of program completion

The program is complete when the capability matrix has explicit tested coverage, attack mode dynamically exposes only usable capabilities, every execution is hash-bound to the active contract/task/proposal/provider and any required egress profile, budgets are transactional, partial artifacts survive failures, observations have provenance and epistemic labels, high-impact claims are independently verified, required controlled-egress operations fail closed without DNS or direct-route fallback, all model-facing tools satisfy the error-rate quality gates, and Android analysis handles Java/Kotlin, resources/smali, signatures, native libraries, static findings, and optional dynamic instrumentation as one coverage-accounted workflow.
