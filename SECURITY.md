<!--
Copyright (c) 2026 Bhaaratxa Technologies Private Limited.
Licensed under the Apache License, Version 2.0.
-->

# Security Policy

## Supported Versions

| Version | Supported |
|---|---|
| `0.3.x` | Yes |
| `0.2.x` | Yes |
| `0.1.x` | Security fixes only |

---

## Reporting a Vulnerability

**Do not open public GitHub issues for security vulnerabilities.**

Please report suspected vulnerabilities confidentially through one of:

1. GitHub **Security Advisories** (*Security -> Report a vulnerability*) on `GrooveXlabs/bhaaratxa-workforce`.
2. Direct security contact at **admin@bhaaratxa.com** with reproduction steps, impact assessment, and affected component paths.

We acknowledge security reports within **48 hours** and prioritize fixes prior to public release advisories.

---

## Core Security Invariants Enforced by Design

1. **Write-Only Secret Storage (`src/main/security/keyVault.ts`) & DPAPI Audit Key (`src/main/security/execAuditLedger.ts`):** Provider API keys and license envelopes are encrypted at rest using Electron `safeStorage` (Windows DPAPI). No IPC handler exposes plaintext keys to renderer state. Execution audit signing keys (`~/.bhaaratxa/audit-hmac.key`) are protected with Windows `CurrentUser` DPAPI envelopes on `win32`, and `run_shell` / `bw replay` prepare and append `.bhaaratxa/audit/exec.jsonl` fail-closed before executing commands.
2. **Renderer Containment (`src/main/index.ts`, `src/preload/index.ts`, `src/main/security/navigationGuard.ts`):** `BrowserWindow` runs with `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`, strict CSP (`script-src 'self'`), Zod schema validation on every IPC channel, and blocked cross-origin navigation.
3. **Filesystem & Worktree Isolation (`src/main/security/fsContainment.ts`):** Lexical canonicalization, `realpath` boundary checks, per-segment `lstat` symlink inspection, kernel `O_NOFOLLOW`, Windows reserved device-name blocking, protected mutable path rules (blocking `.git`, `.bhaaratxa`, `.bhaaratxa-worktrees`, `.env*`), and `dev+ino` check-to-unlink guards prevent directory escape and TOCTOU races across parallel agent worktrees.
4. **OS Consent, SSRF & Subprocess Controls (`src/main/security/osConfig.ts`, `src/main/runtime/`):**
   - Execution consent and per-repo auto-test trust (`allowRepoTests`) live strictly inside OS config (`~/.bhaaratxa/config.json`) under cross-process locks, never trusting cloned repository configuration alone.
   - Cloud providers enforce HTTPS and host allowlists (`x-goog-api-key` header transport for Gemini), 90 s idle stream timeouts, and secret redaction across HTTP error payloads; Ollama defaults strictly to `127.0.0.1` (or validated `OLLAMA_HOST`) and blocks link-local `169.254.0.0/16` metadata ranges.
   - `run_shell` executes with `shell: false` (resolving Windows `.cmd` Node shims directly without cmd.exe injection), strips host credentials from child environments, rejects flags/path traversal/`npx --no-install` bypass vectors from auto-approved commands, and strictly isolates `destructive_write` (`delete_file`) from `approve_session` and `-y` unless explicitly enabled.
   - `SprintBudgetLedger` enforces synchronous worst-case turn reservation (`$5.00` default cap) before dispatch.
5. **Fail-Closed Licensing & Safe Updates (`src/shared/licensing.ts`, `src/main/index.ts`):** `@noble/ed25519` license signature verification runs in Electron Main and fails closed to `starter` capabilities on any missing, malformed, tampered, or expired envelope. Commercial capabilities (`otlpTelemetryExport`, `customRolePacks`, `commercialSupportSla`) stay off while local agent concurrency remains uncapped in Apache-2.0. Auto-updates default to `allowPrerelease: false`, `autoDownload: false`, and strict HTTPS GitHub Releases origin validation.
