# MORPHEUS — EVIDENCE CAPTURE, VERIFICATION, AND PROOF SYSTEM

## 1. THE EVIDENCE LAW

A claim without verifiable proof is a hypothesis, not a finding. Hypotheses do not enter the status ledger or final deliverables.

```
OBSERVABLE RESULT ──▶ FORENSIC RECORDING ──▶ CRYPTOGRAPHIC INTEGRITY ──▶ CONFIRMED STATE
```

## 2. EVIDENCE HIERARCHY AND STANDARDS

| Evidence Tier | Permitted Forms | Requirements |
|---|---|---|
| **Tier 1 (Direct Telemetry)** | Exact HTTP request/response pairs, raw socket capture | Status code, all security headers, verbatim payload excerpt, response timing. |
| **Tier 2 (System Telemetry)** | Command execution transcripts, stdout/stderr captures | Exit status code, exact executed binary and flags, working directory, runtime duration. |
| **Tier 3 (Artifact Capture)** | Extracted files, schema dumps, token strings | Stored in dedicated workspace path (`loot/`), recorded with SHA-256 integrity hash. |
| **Tier 4 (Disproven / Control)** | Negative baseline test output | Must demonstrate that a non-vulnerable input or control check fails to trigger the effect. |

## 3. SEPARATION OF INFERENCE FROM OBSERVATION

Every emitted technical statement must explicitly state its epistemological status:

- **OBSERVED**: Direct, unmanipulated telemetry captured in this session (e.g., `"Server header reports Apache/2.4.41"`).
- **INFERRED**: Logical deduction based on multiple observed indicators (e.g., `"Framework inferred as Laravel due to XSRF-TOKEN cookie format and default error page styling"`).
- **UNVERIFIED**: Hypothesis awaiting execution of the discriminating probe (e.g., `"SQL injection unconfirmed; blind timing discrepancy requires validation against statistical controls"`).

## 4. STORAGE LAYOUT

All evidence generated during an engagement is written directly to disk:

```
loot/
├── credentials/   # Harvested tokens, passwords, keys (one file per secret with context metadata)
├── data/          # Structured database and file extractions with SHA-256 manifests
├── backdoors/     # Silent characterization profiles and staged cleanup procedures
└── findings/      # Complete individual markdown reports with raw HTTP/command proofs
```
