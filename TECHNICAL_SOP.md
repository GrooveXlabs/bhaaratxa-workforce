<!--
Copyright (c) 2026 Bhaaratxa Technologies Private Limited.
Licensed under the Apache License, Version 2.0.
-->

# Bhaaratxa Workforce — Technical SOP & Security Operations Runbook

## 1. Environment & Toolchain Baseline
- **Supported Runtime:** Node.js `>=22.0.0` (verified on `.nvmrc` `22` / Node `v24.14.0` Windows x64), Git `>=2.40`.
- **Native Addon ABI Policy:** `node-pty` uses N-API (`node-addon-api`) prebuilt binaries under `node_modules/node-pty/prebuilds/win32-x64` (`conpty.node`, `pty.node`, `OpenConsole.exe`), unpacked cleanly outside ASAR via `electron-builder.yml` (`npmRebuild: false`, `asarUnpack: ["**/node_modules/node-pty/**"]`) so packaging requires zero Visual Studio C++ build toolchain on CI/developer hosts. If building from source in air-gapped environments with VS Build Tools installed, `npm run rebuild:electron` remains available.
- **Portable CLI Packaging (`electron-builder.yml` & `.github/workflows/release.yml`):** NSIS installer and release ZIPs bundle `out/cli/` plus `scripts/bw.cmd` so terminal operators can invoke `bw` without extra Node build steps.

## 2. Standard Verification & Build Commands
Run all validation gates from the repository root (`<repo-root>`):

| Purpose | Command |
|---|---|
| Blocking lint, workflow SHA-pin & static policy gate | `npm run lint` |
| Strict TypeScript check (Main, CLI, Renderer DOM) | `npm run typecheck` |
| Full automated unit & integration suite (`vitest run`) | `npm test` |
| Deterministic 12-step, 5-agent zero-API-key sprint smoke (`--headless` default) | `npm run demo` |
| Electron Main + Sandboxed Preload + Renderer & CLI production bundle | `npm run build` |
| Open-Core manifest & secret leak audit | `npm run audit:ci` |
| Windows x64 NSIS installer package (`release/`) | `npm run dist:win` |
| Production runtime dependency CVE check | `npm audit --omit=dev --audit-level=moderate` |

## 3. Security Operations Invariants
- **Credentials & OS Config (`src/main/security/keyVault.ts`, `src/main/security/osConfig.ts`):** Provider API keys are stored encrypted via OS `safeStorage` (Windows DPAPI) at `<userData>/bhaaratxa-keys.vault.json`; no IPC channel exposes plaintext keys to preload or renderer. Execution consent, canonical per-repo auto-test trust (`allowRepoTests`), update preferences (`allowPrerelease: false` default), and OS command overrides reside strictly under `~/.bhaaratxa/config.json` guarded by cross-process file locks.
- **Process Sandboxing & Safe Updates (`src/main/index.ts`, `src/preload/index.ts`):** `BrowserWindow` enforces `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`, strict CSP (`script-src 'self'`), and `navigationGuard.ts` URL containment. Update checks default to manual/non-blocking `allowPrerelease: false` + `autoDownload: false` (`BHAARATXA_NO_UPDATE_CHECK=1` skips network checks).
- **SSRF, Budgets & Shell Execution:** Cloud provider adapters enforce HTTPS and strict host allowlists (`gemini` transmits credentials strictly via `x-goog-api-key` headers), `90 s` idle stream timeouts, and redacted errors (`docs/ERRORS.md`). Ollama defaults exclusively to `127.0.0.1:11434` (or validated `OLLAMA_HOST`) and blocks link-local `169.254.0.0/16` metadata ranges. `run_shell` executes with `shell: false`, strips parent credentials from child `env`, blocks mutating `.git`/`.env*` paths, isolates `destructive_write` (`delete_file`) from session/`-y` auto-approvals, and enforces synchronous `SprintBudgetLedger` reservation (`$5.00` default cap).
- **Commercial Licensing:** Ed25519 envelopes verified via pure-ESM `@noble/ed25519` verify against the rotated production verifying key (`DEFAULT_BHAARATXA_PUBLIC_KEY_B64` in `src/shared/licensing.ts`) and fail closed to `starter` capabilities on any missing, malformed, tampered, expired, or invalid signature payload. Commercial capabilities (`otlpTelemetryExport`, `customRolePacks`, `commercialSupportSla`) stay gated; the Apache-2.0 core's local agent count is uncapped. Offline minting runs exclusively via `scripts/mint-license.ts` reading `BHAARATXA_SIGNING_KEY_B64` or an external `--key-file` outside the repository.
- **Windows Authenticode Signing & SLSA Provenance (`electron-builder.yml` / `.github/workflows/release.yml`):** Release workflows are 40-char commit SHA-pinned, emit SLSA provenance via `actions/attest-build-provenance`, and run `signtool verify /pa` whenever `WIN_CSC_LINK` + `WIN_CSC_KEY_PASSWORD` (base64 `.pfx`) or Azure Trusted Signing secrets (`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_SIGNING_*`) are configured on release tags.

## 4. Incident & Corruption Recovery Procedures
- **Corrupt Bus JSON (`board.json` / `roster.json`):** Automatic recovery moves damaged JSON to `<file>.corrupt.<epochMs>.json`, restores the latest clean commit from `.bhaaratxa/` Git `HEAD`, emits `bus:corruptRecovered`, and surfaces an inline notification banner.
- **Stale `.git/index.lock`:** `GitStateCommitter` retries transient locks 4 times (`250 ms * attempt`), automatically unlinks locks aged `>= 30 s` when no active `git` child handle is held, and records recovery in `.bhaaratxa/events.jsonl`.
- **Clean-Room & Security Ops (`system:preflight`, `WorktreeManager`):** Startup runs non-blocking binary detection (`git`, `opencode`, `agy`) and mounts the `BrowserWindow` before workspace initialization so missing binaries report actionable remediation cleanly rather than crashing startup. Branch merges (`mergeWorktreeToBase`) execute inside a guarded Git queue that snapshots dirty agent worktrees, checks base cleanliness, runs `git merge --no-ff`, and auto-aborts on conflicts before touching worktree history.
- **Orphaned Mode B ConPTY Processes:** Startup `reapOrphanedPtyProcesses()` probes Win32/CIM `CreationDate` + `ExecutablePath` (or POSIX `ps`) before executing `taskkill /T /F`, refusing termination if PID reuse changed either attribute.
