# Controlled Egress

MORPHEUS controlled egress selects an explicit route for an engagement. It
records the selected route and prevents an unavailable or incompatible route
from silently becoming direct networking. It does **not** promise anonymity,
concealment, untraceability, or attribution evasion.

## Profile location

Create `.morpheus/egress.json` in the engagement workspace. The profile is
loaded automatically by the shared recon executor. If the file is absent,
existing direct behavior is preserved. If the file exists but is malformed,
unreadable, or internally inconsistent, execution fails closed.

Example direct profile:

```json
{
  "schemaVersion": 1,
  "id": "direct-default",
  "route": "direct",
  "dnsPolicy": "system",
  "requirement": "direct-allowed"
}
```

Example remote-DNS SOCKS profile:

```json
{
  "schemaVersion": 1,
  "id": "engagement-socks",
  "route": "socks5h",
  "endpoint": "socks5h://127.0.0.1:19070",
  "dnsPolicy": "remote-only",
  "requirement": "proxy-required"
}
```

Supported routes are `direct`, `http-connect`, `socks5h`, `tor`, and
`wireguard-netns`. The current Node transport supports direct HTTP(S), HTTP
CONNECT, and SOCKS5h/Tor. `wireguard-netns` remains intentionally refused
until an OS namespace adapter is supplied.

## Rules

- `direct` requires `dnsPolicy: system` and `requirement: direct-allowed`.
- `socks5h` and `tor` require `dnsPolicy: remote-only`.
- HTTP CONNECT profiles cannot use local DNS when the route is required.
- Credentials must never be embedded in `endpoint`.
- Use only an opaque `credentialRef`; native in-process providers may resolve
  it through the configured credential resolver.
- Spawned providers are refused for credentialed routes because process argv is
  observable to local users.
- Providers that cannot carry the selected route are refused before spawn.
- Ambient `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, and `NO_PROXY` variables do
  not select a route.
- Evidence contains a sanitized route receipt and a profile fingerprint, not
  the endpoint or credential value.

## Local-only providers

Offline providers, such as `jwt.verify`, use a synthetic coverage target and
never perform host authorization, DNS resolution, route dispatch, or binary
readiness checks. Their evidence contains derived metadata only. The JWT
provider stores a SHA-256 fingerprint, header/claim key names, algorithm,
expiry state, and weakness labels; it does not persist the raw token or claim
values.

## Fingerprint binding

The canonical SHA-256 profile fingerprint is part of the execution-plan
contract and action-authorization hash. Replacing the profile after an action
is proposed invalidates the proposal rather than changing the route under an
already-authorized operation.

## Evidence

Each routed execution includes a sanitized receipt:

- profile ID
- profile fingerprint
- route
- DNS policy
- authentication state
- `directFallback: false`

Provider argv is retained only with the runtime-injected proxy suffix replaced
by `[bound-egress]`. The raw endpoint remains configuration, not evidence.
