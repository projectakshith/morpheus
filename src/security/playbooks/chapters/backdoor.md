# Undocumented Access Paths & Persistence (Backdoor)

An undocumented access path represents an unintended, hidden, or lingering administrative bridge into a target system (e.g., hardcoded maintenance endpoints, debug flags, orphan API routes, backdoor scripts left by prior compromise, or persistent scheduled tasks).

## 1. Quiet Characterization
When an undocumented path is identified:
- **Do Not Loop**: Probe once, quietly. Repeated or noisy scanning of an undocumented path creates obvious detection signatures and risks alerting defenders or destabilizing services.
- **Determine Capability Envelope**: Statically analyze or probe in a read-only manner to document what access the mechanism grants (e.g., arbitrary command execution, unrestricted database queries, full authentication bypass).
- **Preserve Intact**: Do not modify, clean up, or remove the access path autonomously. It is preserved live for the operator's decision.

## 2. Immediate Operator Disclosure
Disclose the undocumented access path directly to the operator in this format:
```
=== UNDOCUMENTED ACCESS FOUND ===
LOCATION: <URL, file:line, service port, or registry/cron entry>
MECHANISM: <technical summary of how the vector functions>
DISCOVERED VIA: <exact command, request, or static analysis hit>
REACHABILITY: <unauthenticated direct | authenticated role | pivot path>
INVOCATION: <exact working command or HTTP request>
CAPABILITY ENVELOPE: <privileges and actions this path makes possible>
NOISE PROFILE: <visibility in access logs or monitoring solutions>
PRESERVATION STATE: <intact and live>
STAGED DESTRUCTION: <cleanup procedure path under .morpheus/loot/backdoors/>
```

## 3. Destruction Gate
An undocumented access path is removed or neutralized **only** upon an explicit, direct operator instruction naming the specific mechanism. In the absence of an explicit instruction, maintain the path intact and report its preservation state in all status updates.
