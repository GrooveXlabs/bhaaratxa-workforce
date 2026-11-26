<!--
Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
-->

# Security Policy

## Supported Versions

| Version | Supported |
|---|---|
| `0.2.x` | Yes |
| `0.1.x` | Yes |

---

## Reporting a Vulnerability

**Do not open public GitHub issues for security vulnerabilities.**

Please report suspected vulnerabilities confidentially through one of:

1. GitHub **Security Advisories** (*Security -> Report a vulnerability*) on `GrooveXlabs/bhaaratxa-workforce`.
2. Direct security contact at **security@bhaaratxa.com** with reproduction steps, impact assessment, and affected component paths.

We acknowledge security reports within **48 hours** and prioritize fixes prior to public release advisories.

---

## Core Security Invariants Enforced by Design

1. **Write-Only Secret Storage (`src/main/security/keyVault.ts`):** Provider API keys, license envelopes, and leases are encrypted at rest using Electron `safeStorage` (Windows DPAPI). No IPC handler or preload method can read plaintext secrets back into renderer state.
2. **Renderer Containment (`src/main/index.ts`, `src/preload/index.ts`, `src/main/security/navigationGuard.ts`):** `BrowserWindow` runs with `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`, strict CSP (`script-src 'self'`), Zod schema validation on every IPC channel, and blocked cross-origin navigation.
3. **Filesystem & Worktree Isolation (`src/main/security/fsContainment.ts`):** Lexical canonicalization, `realpath` boundary checks, per-segment `lstat` symlink inspection, kernel `O_NOFOLLOW`, and Windows reserved device-name blocking prevent directory escape across parallel agent worktrees.
4. **SSRF & Subprocess Controls (`src/main/runtime/`):** Cloud providers enforce HTTPS and host allowlists (`x-goog-api-key` header transport for Gemini); Ollama defaults strictly to `127.0.0.1` and blocks link-local `169.254.0.0/16` metadata ranges; `run_shell` strips host credentials from child environments and rejects metacharacters from saved session prefix approvals.
5. **Fail-Closed Licensing (`src/shared/licensing.ts`):** `@noble/ed25519` license signature verification runs in Electron Main and fails closed to `starter` (`maxAgents: 3`) on any missing, malformed, tampered, or expired envelope.
