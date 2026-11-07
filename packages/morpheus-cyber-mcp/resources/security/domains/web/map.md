# Layer 1: Surface Observation & Attribution Guide (Web Map)

The initial reconnaissance phase establishes the target inventory and attributes every observation to concrete evidence before probing begins.

## 1. Transport & Edge Layer Identification
- **TLS Handshake & Certificates**:
  - Certificate Subject Alternative Names (SANs) revealing sibling domains and staging hosts (`staging.target.com`, `api-dev.target.com`).
  - Supported TLS versions (e.g., TLS 1.0/1.1 indicating legacy infrastructure).
- **Reverse Proxy & CDN Signatures**:
  - Headers: `Server: cloudflare`, `Via: 1.1 vegur`, `X-Amz-Cf-Id`, `X-Served-By`, `Fastly-Debug-Digest`.
  - WAF/Gateway behavior: inspect standard 403 blocks for vendor signatures (Cloudflare Ray ID, AWS WAF, Akamai Ghost).

## 2. Technology Stack Fingerprinting
- **Runtime & Framework Indicators**:
  - `X-Powered-By`: `Express`, `Next.js`, `ASP.NET`, `PHP/8.1`, `Koa`.
  - Cookies: `connect.sid` (Express), `PHPSESSID` (PHP), `JSESSIONID` (Java/Spring), `csrftoken` (Django), `laravel_session` (Laravel).
  - Error Pages: Trigger a non-existent route (`/404-probe-<timestamp>`) to inspect default framework error templates (Werkzeug debugger, Spring Whitelabel Error Page, Express stack traces).
  - Favicon Hash: Calculate MurmurHash of `/favicon.ico` to identify off-the-shelf software (Spring Boot, Jenkins, Jira).

## 3. Surface Cataloging & Route Inventory
- **Public Entry Points**:
  - Root documents: `robots.txt`, `sitemap.xml`, `security.txt`, `.well-known/openid-configuration`.
  - API Schemas: Search for `/openapi.json`, `/swagger.json`, `/v2/api-docs`, `/graphql` (check schema introspection).
  - Client-Side Scripts: Parse script tags from HTML entry points, extract API route strings (`/api/v1/...`), and look for source maps (`.js.map`).

## 4. Structured Output Format (Attributed Asset Map)
Record initial findings in `security_state` adhering to this schema:
```markdown
| Endpoint / Host | Method | Component / Technology | Detection Mechanism | Evidence Reference |
| :--- | :--- | :--- | :--- | :--- |
| `api.target.com` | HTTPS | Cloudflare Edge + Express | Header `X-Powered-By` + `connect.sid` | HTTP Response #1 |
| `/api/v1/auth/login` | POST | Node.js Auth Handler | Extracted from `main.bundle.js` | Bundle line 412 |
| `/graphql` | POST | Apollo Server 4 | Schema introspection response | Evidence #102 |
```
Next: Use the detected technology to select the Layer 2 domain guide (`web/express`, `web/django-flask`, `web/spring`).
