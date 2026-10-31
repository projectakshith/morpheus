# Layer 3: JWT & Token Tampering Guide

Target: Applications using JSON Web Tokens (JWT) or JSON Web Encryption (JWE) for authentication or authorization claims.

## 1. Vulnerability Vectors & Tampering Mechanics
- **Unsigned Token Acceptance (Algorithm `none`)**:
  - Decode header and payload, set `"alg": "none"` (or case variants `"None"`, `"NONE"`), strip the signature section, and preserve the trailing dot (`header.payload.`).
- **Algorithm Confusion (Asymmetric to Symmetric RS256 -> HS256)**:
  - If the target verifies RS256 signatures, re-sign the token using HMAC-SHA256 (HS256) using the server's public key (retrieved from `/.well-known/jwks.json` or public TLS cert) as the HMAC secret string.
- **Key Identifier (`kid`) Manipulation**:
  - Directory Traversal: set `"kid": "../../../dev/null"` to force the server to verify against an empty string / null buffer.
  - SQL Injection in `kid`: inject `' UNION SELECT 'known_key'--` when keys are fetched dynamically from a database.
  - Command Injection: inject shell metacharacters when `kid` is passed to an external key retrieval script.
- **Header URL Injection (`jku` / `x5u`)**:
  - Replace `jku` (JSON Web Key Set URL) or `x5u` (X.509 URL) with an operator-controlled endpoint hosting a custom JWK set.
  - Test for URL parsing divergence (e.g., `@` or open redirect bypasses of domain whitelists).
- **Signature Expiry & Claim Manipulation**:
  - Omission of `exp` check: submit an expired token to verify expiration enforcement.
  - Role Escalation: tamper with claims like `role`, `admin`, `is_staff`, `tenant_id`, `sub`.
- **Weak HMAC Secret Recovery**:
  - Offline dictionary recovery against short or predictable HMAC secrets using wordlists before attempting online brute force.

## 2. Discriminating Probes
- **Step 1: Token Decode & Structure Verification**: Extract and inspect header (`alg`, `typ`, `kid`) and claims (`exp`, `iat`, `sub`).
- **Step 2: Algorithm None Probe**: Test `none` algorithm against authenticated endpoint and compare status code and body against valid token.
- **Step 3: Signature Stripping Test**: Remove signature characters entirely; observe whether the server rejects with 401 or processes the payload.
- **Step 4: Expired Token Control**: Submit an expired token signed with the original key to confirm active temporal validation.
