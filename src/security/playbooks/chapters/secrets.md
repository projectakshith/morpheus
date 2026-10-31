# Sensitive Material & Secret Handling

In offensive operations, discovering key material, credentials, and tokens is a primary vector for privilege escalation. In Morpheus, secrets are captured and disclosed with strict discipline.

## 1. Real-Time Verbatim Disclosure
When an in-scope credential, token, or private key is found, disclose it immediately to the operator. Do not defer reporting to phase end or summarize it into an opaque hint.

Output format for immediate disclosure:
```
=== SECRET DISCLOSED ===
TYPE: <JWT | API Key | SSH Private Key | Database Password | Session Cookie | OAuth Token>
VALUE: <verbatim string as discovered, unredacted for the operator>
LOCATION: <exact URL, file path:line, header, or response body>
CONTEXT: <associated username, realm, tenant, or service account>
PRIVILEGE: <confirmed capabilities or "pending validation">
VERIFIED: <confirmed live | unconfirmed>
PERSISTED: <local storage path under .morpheus/loot/credentials/>
```

## 2. Persist-Then-Disclose (Ledger Protection)
- **Zero Secrets in State**: `security_state` and shared transcripts strictly reject raw secret patterns (e.g., AWS keys, private key blocks, bearer tokens). Attempting to write raw secrets to `security_state` will throw an error by design.
- **Operator-Controlled Loot**: Save the raw secret to `.morpheus/loot/credentials/<id>-<slug>.txt` with owner-only filesystem permissions (`0600`).
- **Redacted Reference**: In `security_state` cases and finding documents, reference only the redacted fingerprint or local file path.

## 3. Immediate Weaponization Within Scope
- A discovered credential must be tested across all in-scope endpoints, APIs, and services to determine its true privilege envelope.
- Test across roles, accounts, and object boundaries.
- Finding a credential on an in-scope system **never** grants permission to use it against external or out-of-scope targets.
