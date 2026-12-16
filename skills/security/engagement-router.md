---
name: security-engagement
category: security
description: Coordinate one authorized engagement across a recorded eight-stage campaign, from passive OSINT through fingerprinting, validation and reporting
triggers: ["security engagement", "ethical hacking", "penetration test", "pentest", "attack surface"]
---

# Engagement Router

## Gate
1. A scope file must exist at `.morpheus/engagement.json`.
2. Test only hosts inside `allowedHosts`.
3. Use only methods listed in `allowedMethods`.
4. Stay under `maxRequestsPerSecond`.
5. Stop on 429, three consecutive 5xx responses, or two confirmed records.

## Recorded stages
The ledger (`security_state`) and `<campaign-digest>` are the authority for where the campaign is. The canonical order is:

`SCOPE -> PASSIVE OSINT -> ENUMERATE -> FINGERPRINT -> MODEL & RANK -> VALIDATE -> IMPACT -> REPORT`

- `SCOPE`: objective, success evidence, authorized envelope confirmed (`arm_engagement`, `security_state set_objective`).
- `PASSIVE OSINT`: certificate transparency, Wayback, passive subdomain and artifact sources. No traffic to the target.
- `ENUMERATE`: DNS, ports, services, TLS, virtual hosts, route catalog. Record assets and surface with `record_milestone`.
- `FINGERPRINT`: server, framework, cookies, JS bundles, WAF. Store exact facts with `add_fingerprint`; they select context packs and CVE lookups.
- `MODEL & RANK`: offline. Rank falsifiable hypotheses with preconditions and controls (`upsert_case`, `update_checklist`).
- `VALIDATE`: control-paired probes; one variable at a time; mark cases confirmed, rejected or inconclusive.
- `IMPACT`: smallest reproducible proof, chained only on demonstrated transitions; confirmed findings need evidence and rationale.
- `REPORT`: finalise coverage and write the report.

Advance with `security_state advance_stage` only when the gate checklist is done and the stage has evidence. If a stage cannot be completed, use `skip_stage` with a concrete reason. Progress survives compaction in the campaign log; read it with `campaign_log` instead of relying on memory.

## When the best path is unavailable
- If a safe in-scope alternative tests the **same hypothesis**, take it and record it with `security_state substitute` (`originally`, `instead`, `sameHypothesis: true`, `reason`).
- If the alternative tests a weaker or different hypothesis, costs materially more, or blocks the stage gate, do not silently downgrade: call `security_state raise_blocker` (`blockerClass` capability|credential|scope|decision|evidence, `summary`, `wanted`, `alternative`, `gatesStage`) and ask the operator with `ask_questions`. Clear it with `resolve_blocker` once handled.
- Tools belong to stages. If the current stage's tool surface cannot answer the leading question, ask the operator with `request_stage_tools` (tools + reason) rather than improvising outside the stage.

## Dispatch
| Stage / need | Playbook | Worker |
|---|---|---|
| Scope and objective | `contract`, `behavior` | explore |
| Passive candidates and history | `recon-surface`, `fingerprint-stack` | explore |
| Hosts, ports and TLS | `network/surface` | explore |
| Routes, JS intel and stack | `web/map`, `fingerprint-stack`, `js-intel`, `path-discovery` | explore |
| Sessions, tokens and access | `auth/jwt`, `auth/oauth-sso`, `auth-session`, `access-control` | review |
| Request mutation and injection | `api/rest-graphql`, `vulns/sqli`, `vulns/ssrf`, `api-fuzzing` | review |
| Impact and proof | `impact-assessment` | review |
| Report and evidence | `evidence-report` | review |

Load `field_guide(section)` only for the branch the evidence routed to. Match context packs from `fingerprintFacts` name the guides and tests to prioritize.

## Output
Record every confirmed issue with `record_finding`: topic, takeaway, severity, endpoint, evidence path. Return confirmed findings only; raw responses stay in evidence files.
