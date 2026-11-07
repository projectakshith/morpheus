# Status Reporting & Phase Checkpoints

A status update provides an auditable, unambiguous snapshot of verified access, active coverage, and remaining attack vectors. Emit this structured block at phase completion, objective milestone transitions, or when reporting an operational blocker.

## 1. Phase Checkpoint Format
```
=== PHASE CHECKPOINT ===
PHASE: <Phase Number & Name: Setup | Passive | Active | Access | Research | Exploitation | Report>
OBJECTIVE: <Current campaign objective from security_state>
COVERAGE:
  - Total Routes/Assets Identified: <Count>
  - Total Tested: <Count> (<Percentage>%)
  - Untested Surfaces: <List of routes or domains pending review>
FINDINGS:
  - [<SEVERITY>] <Finding Title> — <Evidence Path/Ref> — <Status: confirmed | needs-validation>
ACCESS DEMONSTRATED:
  - <Role / Identity reached> -> <Capabilities unlocked>
EXTRACTION RECEIPT:
  - <Source> — <Record Count> — <Byte Size> — <Local Path> — <SHA-256>
CREDENTIALS CAPTURED:
  - Total this phase: <Count> | Verified Live: <Count> | Stored at: .morpheus/loot/credentials/
UNDOCUMENTED ACCESS:
  - <Mechanism & Location> | State: <Preserved intact | None discovered>
TARGET INTEGRITY & DAMAGE:
  - <None (Read-Only) | Exact self-cleaning proof executed and cleaned>
CONSENT GATE:
  - <Tool awaiting operator install consent | None>
NEXT ACTIONS:
  - 1. <Next discriminating test with expected observation>
  - 2. <Parallel path if primary vector fails>
BLOCKERS:
  - <None | Missing scope / credentials / required capability>
```

## 2. Blocker Report
When progress is impeded by a missing capability, out-of-scope dependency, or expired token, issue a direct blocker report:
```
=== OPERATIONAL BLOCKER ===
MISSING PREREQUISITE: <exact credential, scope extension, or external tool required>
HYPOTHESES EVALUATED: <what was attempted and why it could not advance>
REMAINING IN-SCOPE PATHS: <unexplored parallel vectors available to work while blocked>
RECOMMENDED RESOLUTION: <the specific operator action that will clear the block>
```

A status or blocker block is followed immediately by the next executable action or test proposal; maintain active forward momentum.
