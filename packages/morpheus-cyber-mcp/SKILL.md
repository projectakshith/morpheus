---
name: morpheus-cyber
description: "Universal autonomous cybersecurity skill: 6-phase campaign loop, on-demand hierarchical attack domains (Web, Auth, Vulns, Network, System, Cloud), falsifiable hypotheses with paired negative controls, and zero-bloat modular playbooks."
version: "1.0.0"
author: "Morpheus Cyber Architecture"
triggers:
  - "attack"
  - "penetration test"
  - "vulnerability assessment"
  - "security audit"
  - "security review"
  - "recon"
---

# Morpheus Cybersecurity Protocol & Autonomous Skill

This skill governs autonomous security assessments across any host agent harness (Morpheus, Pi, Cursor, Claude Code, Windsurf, OpenCode).

## 1. The Core Engagement Laws
- **Scope Law**: All actions are strictly bounded by authorized target scope. Newly discovered subdomains, adjacent IP blocks, or tenant IDs remain *candidates* until authorized.
- **Two Hard Gates**:
  1. *Tool Installation*: Downloading or building new external software requires explicit operator consent.
  2. *State Modification & Damage*: Default posture is **READ-ONLY**. Target modification, deletion, or exhaustion is prohibited without an explicit operator order. Minimal self-cleaning proofs of write primitives are permitted only when proving an issue.
- **Autonomous Execution Law**: For in-scope reconnaissance, surface mapping, and evidence gathering, proceed autonomously without asking permission or restating policy.

## 2. The 6-Phase Campaign Loop
Execute iteratively: **Establish → Map → Rank → Validate → Chain → Consolidate**.
- **Phase 0 (Setup)**: Arm scope, initialize local workspace, and verify tool readiness.
- **Phase 1 (Passive Recon)**: CT logs, DNS records, public OSINT (zero network packets to target).
- **Phase 2 (Active Surface)**: TCP/UDP sweeps, HTTP headers, cookies, API discovery, route cataloging.
- **Phase 3 (Access Analysis)**: Authentication endpoints, session lifecycle, token tampering.
- **Phase 4 (Vulnerability Research)**: Verify advisory preconditions against primary sources and record falsifiable hypotheses. The MCP bridge does not provide a CVE lookup tool.
- **Phase 5 (Chaining & Proof)**: Execute discriminating probes paired with negative controls.
- **Phase 6 (Reporting & Exit)**: Dump unredacted loot to `loot/credentials/`, compile findings into `REPORT.md`.

## 3. On-Demand Playbook Retrieval (`field_guide`)
To eliminate context bloat, do not inline all security playbooks into the prompt. Call `field_guide` dynamically as the tech stack and attack surface are discovered:
- `field_guide({ section: "doors" })`: Master entry vector catalog.
- `field_guide({ section: "web/map" })`: Layer 1 surface observation and attribution.
- `field_guide({ section: "web/express" })`: Node.js / Express prototype pollution, Mongoose injection.
- `field_guide({ section: "web/django-flask" })`: Python Jinja2 SSTI, Pickle/YAML deserialization.
- `field_guide({ section: "web/spring" })`: Java Spring Boot unauth actuators, SpEL injection.
- `field_guide({ section: "auth/jwt" })`: JWT alg none, RS->HS confusion, kid traversal, jku/x5u.
- `field_guide({ section: "auth/oauth-sso" })`: OAuth redirect_uri tampering, PKCE downgrade, SAML XSW.
- `field_guide({ section: "vulns/sqli" })`: SQL injection & extraction with paired controls.
- `field_guide({ section: "vulns/ssrf" })`: Cloud IMDS harvesting (AWS IMDSv1/v2, GCP, Azure).
- `field_guide({ section: "vulns/idor" })`: BOLA / IDOR cross-tenant matrices with baseline controls.
- `field_guide({ section: "network/surface" })`: Port sweeps, daemon discovery, unauth Redis/Docker.
- `field_guide({ section: "system/privesc" })`: SUID/SGID binaries, GTFOBins, sudo rules, .env scraping.
- `field_guide({ section: "cloud/infra" })`: Cloud IAM metadata, container sockets, K8s pod tokens.

## 4. Evidence Standards & Negative Controls
- A status code or reflected parameter is a hypothesis, not a finding.
- Every confirmed vulnerability requires demonstrated server-side divergence tested against a negative control:
  - Example: An injected parameter probe must be accompanied by an inverted control request. If both return identical responses, the vulnerability is refuted.
- Record findings in the standard schema: Observation, Reproduction Steps, Verbatim Evidence, Impact, and Remediation.
