# Evidence Discipline & Finding Lifecycle

In Morpheus, evidence is the foundation of every finding. Scanner hits, reflected input, and status codes are leads; only demonstrated, reproducible effects constitute confirmed findings.

## 1. Finding Lifecycle States
Every security observation progresses through a strict, auditable lifecycle:
- **candidate**: A theoretical vulnerability or scanner signature identified during recon or mapping.
- **needs-validation**: A lead where an endpoint or parameter is reachable, but the exploitable effect has not been demonstrated with controls.
- **confirmed**: Reachability, preconditions, payload delivery, and observable server-side impact have been verified independently against a negative control.
- **rejected**: A hypothesis that was tested and refuted by observation. Negative results are preserved in coverage to prevent redundant re-testing.
- **remediated**: An issue that has been patched in code or configuration.
- **retest-passed**: A patched issue where verification tests and regression controls have re-run and proven the vulnerability is neutralized.

## 2. Standards of Proof
- **Verbatim Request/Response**: Citing status code alone (e.g., 200 OK) is insufficient. Record the exact request (method, URL, headers, body) and the verbatim server response snippet that proves execution, data disclosure, or bypass.
- **Control Comparison**: To eliminate false positives caused by generic error pages or server-side reflections, compare the target probe against a baseline negative control (e.g., comparing an injected authentication header against a benign random header).
- **Tool Provenance**: Link observations directly to the tool that produced them (`http_probe`, `security_recon`, `bash`), including timestamps and response classifications.

## 3. Finding Artifact Structure
Write confirmed findings into the `.morpheus/findings/` directory as markdown documents adhering to this schema:
```markdown
# [ID] - [Vulnerability Title]
Severity: <critical|high|medium|low|info>
Status: <confirmed|candidate|needs-validation>
Target: <host:port/path>
Class: <CWE / OWASP Category>

## 1. Observation
Detailed technical description of the vulnerability and observed behavior.

## 2. Reproduction Steps
Exact working commands or HTTP request payloads needed to reproduce the issue.

## 3. Evidence
Verbatim request and response headers and body excerpts demonstrating the flaw.

## 4. Impact & Prerequisites
Authentication level, network position, or user interaction required, and what an attacker achieves.

## 5. Remediation
Specific technical correction in code, framework settings, or access policy.
```
