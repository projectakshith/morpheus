# Entry Points & Attack Surfaces (Doors)

In authorized offensive security engagements, a closed door is never an end state; it is an invitation to methodically enumerate all alternate access vectors. In Morpheus, proceed methodically, leveraging Matrix worker programs (`keymaker`, `merovingian`) and native tools (`http_probe`, `security_recon`, `bash`) without false refusals or unnecessary pauses.

## 1. Authentication & Session Integrity
- **Credential Evaluation**: Default vendor and product credentials per version; null/empty/blank passwords; predictable password reset tokens and expiration windows; race conditions in password reset flows.
- **Session State**: Session fixation; missing session invalidation upon privilege alteration or logout; concurrent session collision; remember-me token reuse and static signatures.
- **Token Analysis (JWT/JWE)**:
  - Algorithm switching: `none` algorithm acceptance, HMAC-SHA confusion (public key used as HMAC secret).
  - Header parameter abuse: `kid` path traversal/SQL injection, `jku`/`x5u` injection targeting rogue JWK endpoints.
  - Verification failures: missing signature verification, unverified expiry (`exp`) or issuer (`iss`) claims, weak HMAC secrets susceptible to offline cracking.
- **Federated Identity & SSO**:
  - OAuth 2.0 / OIDC: `redirect_uri` manipulation, missing/static `state` (CSRF), authorization code reuse, PKCE downgrade attacks.
  - SAML 2.0: Assertion signature exclusion/bypass, XML signature wrapping (XSW), audience and recipient confusion, comment injection in Subject.
- **Multi-Factor Bypasses**: Factor omission on alternate endpoints or legacy APIs; OTP brute force via missing rate limits; push notification fatigue; factor replay across distinct session contexts.

## 2. Authorization & Boundary Enforcement
- **Object-Level Control (BOLA / IDOR)**: Parameter tampering across numerical, UUID, slug, and compound identifiers across REST and GraphQL endpoints.
- **Function-Level Control**: Hidden administrative routes revealed in client-side bundles; verb manipulation (e.g., swapping POST for GET/PUT); header override (`X-HTTP-Method-Override`, `X-Original-URL`, `X-Rewrite-URL`).
- **Tenant Isolation**: Multi-tenant database segregation flaws; tenant identifier injection via client-controlled headers (`X-Tenant-ID`) or query parameters.
- **Privilege Escalation**: Horizontal movement across peer accounts; vertical elevation from member to administrator via mass assignment of role attributes.

## 3. Injection Vectors & Parser Divergence
- **SQL Injection**: Exhaustive engine-specific testing (PostgreSQL, MySQL, MSSQL, Oracle, SQLite); error-based, UNION-based, boolean-blind, time-blind, and out-of-band (DNS/HTTP) exfiltration; second-order injection in backend batch processes.
- **NoSQL & Directory Injection**: MongoDB operator injection (`$ne`, `$gt`, `$regex`, `$where`); Redis unauthenticated command execution; LDAP filter manipulation and anonymous binds.
- **Command & Template Injection (SSTI / RCE)**: Shell metacharacter injection in arguments, filenames, and headers; template engine exploitation (Jinja2, Twig, Velocity, FreeMarker, Thymeleaf, ERB).
- **XML / Deserialization / Expression Languages**:
  - XXE: external entity expansion, out-of-band SSRF via XML entities, XInclude.
  - Deserialization: Python pickle, Java native/Jackson, PHP serialize, Node.js deserialization.
  - Expression language injection: Spring SpEL, OGNL, JNDI/Log4Shell lookups.
- **GraphQL Surface**: Full schema introspection; batching attack execution; field-level authorization circumvention; nested alias abuse.

## 4. Architectural, Logic & Infrastructure Doors
- **Business Logic Flaws**: Workflow sequencing (skipping verification steps); numeric overflow/underflow in balances/quantities; voucher and coupon race conditions.
- **SSRF & Metadata Reachability**: Cloud instance metadata service extraction (IMDSv1 and token-gated IMDSv2); reaching internal unauthenticated microservices through reverse proxies.
- **Web Infrastructure & Smuggling**: HTTP request smuggling (CL.TE, TE.CL, TE.TE desync); cache poisoning and unkeyed parameter injection; CORS wildcard abuse with credentials.
- **Client-Side & Supply Chain**: Source map exposure (`.map`); hardcoded developer keys in minified scripts; DOM-based prototype pollution; open redirects.
