# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 1.0.x   | Yes       |

## Reporting a Vulnerability

Please do **not** open a public issue for security vulnerabilities.

Use GitHub's private vulnerability reporting: go to the repository's
**Security** tab → **Advisories** → **Report a vulnerability**. You can also
open a private security advisory draft to coordinate a fix before disclosure.

You should receive an acknowledgement within 7 days and a remediation
timeline within 30 days, depending on severity.

## Scope & Threat Model

FigmaBridge is a **local development tool**. The daemon binds to
`127.0.0.1` only and implements **no authentication or TLS by design** —
any local process can connect to port 4300. Do not expose this port to a
network, and do not run the daemon on shared machines with untrusted users.

Security-relevant areas where reports are especially welcome:

- **IR/message parsing** — malformed JSON, oversized payloads, or hostile
  JSON-Patch operations causing crashes or memory exhaustion
  (`figmabridge-core/src/validate.ts`, `figmabridge-engine-unity/Runtime/IR/`).
- **Asset pipeline** — hash-verification bypass, path traversal via crafted
  asset hashes or `localPath` values, decompression bombs
  (`figmabridge-daemon/src/asset-cache.ts`).
- **WebSocket layer** — handshake abuse, backpressure bypass, resource
  exhaustion from rapid reconnects (`figmabridge-daemon/src/server.ts`).
- **Figma plugin** — unexpected data exposure through the extraction of
  document content to local sockets.

If you build a remote/networked deployment on top of FigmaBridge, you are
responsible for adding authentication and transport encryption; see
`docs/recommendations.md` for guidance.
