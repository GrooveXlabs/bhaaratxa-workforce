<!--
Copyright (c) 2026 Bhaaratxa Technologies Private Limited.
Licensed under the Apache License, Version 2.0 (see LICENSE).
-->

# Changelog

All notable changes to Bhaaratxa Workforce are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.3.2] - 2026-12-07

### Changed

- **100% Free & Open Source (Apache-2.0):** Unlocked all Workforce capabilities (`otlpTelemetryExport`, `customRolePacks`, uncapped concurrent local agents, isolated Git worktrees, DPAPI KeyVault, and `bw` CLI) without license-key gates across `src/shared/licensing.ts`, `SettingsVaultModal`, `LeftSidebar`, and documentation.
- **PixiJS Studio & Telemetry Polish:** Added live inter-agent speech bubbles (`handoff`, `@target`, tool completion/error badges), envelope task labels, and `computeStudioSnapshotMetrics` HUD counters in `OfficeCanvas.tsx`, `proceduralArt.ts`, `entities.ts`, and `App.tsx`, with regression coverage across `test/licensing.test.ts`, `test/pathfinding.test.ts`, and `test/v03RuntimeAndSprint.test.ts`.

## [0.3.1] - 2026-12-06

### Fixed

- Configured `vite.cli.config.ts` (`emit-cli-package-json`) to emit `out/cli/package.json` with `"type": "module"`, eliminating Node `MODULE_TYPELESS_PACKAGE_JSON` warnings when invoking `node out/cli/index.js`.
- Remediated lockfile transitive advisories so `npm audit --omit=dev --audit-level=moderate` reports zero runtime vulnerabilities.

### Security

- **Pre-egress secret scrubbing (`src/shared/errors.ts`, `src/main/security/egressPolicy.ts`):** Extended `scrubSecrets` to redact full multi-line and truncated/unterminated PEM private key blocks plus AWS access key prefixes (`AKIA`, `ASIA`, `AROA`, `AIDA`), enforced outbound before model calls in both `NativeApiRunner` and `bw ask`.
- **Strict `--local-only` egress lock:** Added `isStrictLoopbackUrl` and `assertAllowedProviderEgress` (`BW_LOCAL_ONLY_EGRESS_BLOCKED`) across `UnifiedAgentRuntime`, `NativeApiRunner`, and `bw ask/chat/run/sprint`, blocking cloud providers and non-loopback `OLLAMA_HOST` overrides.
- **Filesystem containment hardening (`src/main/security/fsContainment.ts`):** Added `assertLexicalPathSafe` rejecting Win32 drive-letter / drive-relative paths (`C:foo`), NTFS alternate data stream colons (`:`), and trailing dot/whitespace segments, backed by `test/fsContainmentFuzz.test.ts`.
- **Tamper-evident execution ledger & Windows DPAPI key custody (`src/main/security/execAuditLedger.ts`, `src/main/runtime/native/toolExecutor.ts`, `src/cli/workforceCli.ts`):** Recorded `run_shell` and `bw replay` invocations into SHA-256 hash-chained + HMAC-SHA256-signed `.bhaaratxa/audit/exec.jsonl`, protected `~/.bhaaratxa/audit-hmac.key` with Windows `CurrentUser` DPAPI encryption + automatic legacy key migration, and enforced fail-closed audit checks (`prepareExecAuditWrite`) prior to subprocess execution.
- **Deterministic Windows `.cmd`/`.exe` shim resolution (`src/main/runtime/native/toolExecutor.ts`):** Exported `resolveWin32DirectSpawn` with workspace-relative `cwd` resolution and test seams preventing local overrides of global toolchains (`BW_UNTRUSTED_TOOL_PATH`), backed by fixture `.cmd`/`.exe` tests and deterministic `npm` CI checks in `test/v03SecurityAndRelease.test.ts`.
- **Blocking CI hygiene & supply-chain attestation (`scripts/lint.ts`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`):** Added zero-new-dependency `npm run lint` gate (typecheck, SPDX headers, static security hygiene, 40-char Action SHA pinning), SHA-pinned every upstream GitHub Action, wired conditional Azure Trusted Signing + `signtool verify /pa` verification, and added SLSA build provenance (`actions/attest-build-provenance`).

### Added

- **`bw audit [--verify] [--task ID]` & `bw replay <seq|taskId>`:** Verify cryptographic audit chains fail-closed (`BW_AUDIT_CHAIN_INVALID`) and safely replay approved commands (`shell: false`).
- **Propose-only `--dry-run` mode (`bw run`, `bw sprint`, `bw chat`):** Runs read-only inspection and tool proposals without executing file writes, deletes, edits, or shell commands (`BW_DRY_RUN_NATIVE_ONLY`).
- **`bw undo <sprintId|taskId>`:** Safely discards unmerged sprint/task worktrees and blocks history-rewriting rollback of already-merged commits (`BW_UNDO_MERGED_COMMIT_PROTECTED`).
- **Community & Legal Docs:** Added `CONTRIBUTING.md`, `CHANGELOG.md`, and `.github/ISSUE_TEMPLATE/`, alongside `www.bhaaratxa.com/eula` and Workforce custody disclosures on `www.bhaaratxa.com/privacy`.

## [0.3.0] - 2026-12-05

### Added

- Initial open-core public release of Bhaaratxa Workforce Desktop & `bw` Terminal CLI: isolated per-task Git worktrees stacked onto `bw/sprint/<sprintId>`, Mode A BYOK native tool-calling, Mode B ConPTY integration, Windows DPAPI encrypted `KeyVault`, 4-stage containment, `ApprovalGate`, procedural PixiJS v8 studio, and release provenance generation (`SHA256SUMS.txt` + CycloneDX SBOM).
