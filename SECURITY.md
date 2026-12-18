# Security policy

## Reporting a vulnerability

Do not open a public issue for a security problem.

Report privately through
[GitHub Security Advisories](https://github.com/SkinnnyJay/alexandria/security/advisories/new).
If that is unavailable to you, contact the maintainer through their
[GitHub profile](https://github.com/SkinnnyJay) and ask for a private channel. Do not include
details in that first message.

Please include: the version or commit, the transport involved (CLI / MCP / HTTP API / TUI / WS), the
`policyLevel` in effect, and a minimal reproduction. We aim to acknowledge within 72 hours.

## Supported versions

Pre-1.0. Only the latest commit on `main` receives fixes.

## Attack surface

Alexandria handles untrusted input in the areas below.

### Network: SSRF guard

`packages/adapter-fetch/src/ssrf-guard.ts` gates all URL intake. It denies non-`http(s)` schemes,
loopback, RFC1918, link-local, carrier-grade NAT, `.local`/`.internal`, and cloud metadata hostnames.
IPv6 must be global unicast (IPv4-mapped and NAT64 forms are judged by the IPv4 address inside),
and it re-checks after DNS resolution and on every redirect hop. URL intake
additionally requires `policyLevel: research` or `public`, and honours the
`fetchAllowedHostSuffixes` allowlist.

Of interest: a bypass of the deny table, a DNS-rebinding window between resolution and
connection, or a redirect hop that skips re-validation.

### Containers: research runs

`packages/adapter-docker` runs experiments with these limits. It requires `policyLevel: research`
or `public`.

- `--network=none`, `--cap-drop=ALL` and `--security-opt=no-new-privileges`.
- `--memory` (default 512m, `dockerMemory`) and `--pids-limit` (default 256, `dockerPidsLimit`).
- A named container, force-removed on timeout or when output passes the 256 KiB buffer.
- An exact-match image allowlist (`dockerAllowedImages`); empty means deny-all.
- Host volume mounts are rejected unless a caller passes `allowVolumes`. This is the one fail-open
  knob, and nothing in Alexandria sets it.
- An env scrub for credential-shaped variables.

Of interest: an image-allowlist bypass, argument injection into the `docker` argv, or a container
surviving a timeout.

### Plugins: no sandbox

Plugins run in-process with the full privileges of the host process. `tier: worker` is reserved
in ADR-005 and explicitly rejected by the loader; there is no isolation today. The loader validates
the manifest, enforces `capabilities` against `policyLevel`, and refuses entry points that escape the
plugin directory, but once loaded, a plugin is ordinary code in your process.

Only load plugin code you would run yourself. `pluginsDir` is unset by default.

### Transport auth

The HTTP API and WebSocket server bind loopback only. A non-loopback `HOST` requires both
`ALEX_ALLOW_REMOTE=1` and `ALEX_API_TOKEN`; the token is compared with `timingSafeEqual`. There is no
CORS layer and no TLS termination. Authorization is all-or-nothing: when a token is configured every
route requires it except `GET /health`; there are no per-route scopes or roles. Put it behind a
reverse proxy.

### Secrets

API keys are read from environment variables only and must never appear in `alexandria.yaml`.
`.gitignore` excludes `alexandria.yaml`, `.alexandria/`, and `*.sqlite` so local state and config
cannot be committed by accident.

## Out of scope

- Anything requiring an attacker who already has local code execution as the same user.
- Denial of service through deliberately huge local files fed to `intake`.
- Vulnerabilities in a plugin you chose to install (plugins are unsandboxed by design, see above).
