# Layer 3: OAuth 2.0, OIDC & SAML Single Sign-On Guide

Target: Systems implementing delegated authorization or federated identity.

## 1. OAuth 2.0 & OIDC Attack Vectors
- **Redirect URI Manipulation**:
  - Subdomain takeover or open redirect on allowed redirect hosts allowing authorization code theft.
  - Parameter pollution (`redirect_uri=https://target.com/callback&redirect_uri=https://attacker.com`).
  - Path traversal in callback (`/oauth/callback/../../attacker`).
- **CSRF & State Parameter Flaws**:
  - Missing or static `state` parameter allowing login CSRF and account takeover via forced authorization code linking.
- **PKCE Downgrade & Code Interception**:
  - Stripping `code_challenge` / `code_verifier` in authorization requests on servers that do not mandate PKCE for public clients.
- **Implicit Flow Token Exposure**:
  - Access token returned in URI fragment (`#access_token=...`) vulnerable to referer leakage and browser history extraction.

## 2. SAML 2.0 Vulnerability Vectors
- **XML Signature Wrapping (XSW)**:
  - Moving the signed Assertion to an unexpected location (e.g., inside `<Extensions>` or `<SubjectConfirmationData>`) while injecting a forged Assertion in the primary element.
- **Assertion Signature Omission**:
  - Removing `<ds:Signature>` from the Assertion while leaving the Response signature intact (or vice versa).
- **XML Comment Truncation**:
  - Injecting `admin<!--comment-->@target.com` when XML parsers strip comments before identity evaluation.
- **Audience & Recipient Confusion**:
  - Replaying valid SAML assertions issued for Service Provider A against Service Provider B.

## 3. Discriminating Probes
- **Redirect Domain Boundary**: Test authorization endpoint with `redirect_uri=https://target.com.attacker.com` and `redirect_uri=https://target.com/open-redirect?url=...`.
- **State Omission Test**: Initiate the OAuth authorization flow without a `state` parameter; verify if the authorization server accepts or rejects.
- **Signature Exclusion Test**: Strip `<ds:Signature>` from base64-encoded `SAMLResponse` and replay against the assertion consumer service (`/saml/acs`).
