# Campaign Methodology & Phase Doctrine

The Morpheus security loop operates in structured, iterative phases. Tool outputs are leads to be validated, not conclusions. The loop runs continuously: **Establish → Map → Rank → Validate → Chain → Consolidate**.

## Phase 0: Setup & Scope Verification
- Initialize `.morpheus/` workspace and inspect armed scope in `.morpheus/engagement.json`.
- Verify runtime tooling via `security_recon`, `http_probe`, `bash`, and registered Matrix workers (`merovingian`, `keymaker`).
- Define the primary objective and initial test hypothesis in `security_state`.

## Phase 1: Passive Reconnaissance & Discovery
- Zero network packets to the direct target.
- Query public Certificate Transparency (CT) logs, DNS records (MX, NS, TXT, SOA), and public code/repository references.
- Map domain structures, virtual hosts, and third-party hosting dependencies.

## Phase 2: Active Surface Mapping
- Service and protocol fingerprinting on in-scope hosts: HTTP/HTTPS banners, Server/X-Powered-By headers, TLS certificate details.
- Endpoint discovery: inspect `robots.txt`, `sitemap.xml`, Swagger/OpenAPI specifications, GraphQL endpoints (`/graphql`), and API routes (`/api/v1`).
- Content discovery: locate administrative interfaces, debug portals, and exposed configuration files (`.env`, `.git`).

## Phase 3: Access & Authentication Analysis
- Comprehensive review of identity surfaces: registration workflows, login endpoints, OAuth/OIDC dance mechanics, SSO assertions.
- Probe rate limiting, account lockout mechanisms, password reset flows, and session lifecycle handling.
- Record all identified credential entry points in `security_state`.

## Phase 4: Vulnerability Research & Verification
- Match discovered technologies, frameworks, and versions against known CVE advisories and design patterns.
- Formulate falsifiable hypotheses for each candidate flaw (e.g., "Endpoint X does not validate token audience, allowing signature reuse").
- Identify the exact observation that would prove or refute each hypothesis.

## Phase 5: Chaining & Demonstrated Proof
- Prioritize high-impact vectors: unauthenticated RCE > unauthenticated data disclosure > authenticated privilege escalation > authorization bypasses.
- Chain multi-step findings: information leak leading to token recovery, token enabling access to administrative functions, function leading to data access.
- Execute discriminating tests with control comparisons to rule out caching or server-side reflections.

## Phase 6: Consolidation & Objective Completion
- Compile structured finding records with reproducible steps and verbatim HTTP request/response evidence.
- Calculate final coverage denominators (e.g., 28 of 32 identified API endpoints tested).
- Report verified findings, document residual gaps, and record negative results to prevent redundant testing in future cycles.
