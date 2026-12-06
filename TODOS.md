<!--
Copyright (c) 2026 Bhaaratxa Technologies Private Limited.
Licensed under the Apache License, Version 2.0 (see LICENSE).
-->

# Bhaaratxa Workforce — Deferred Engineering & Release Roadmap (`TODOS.md`)

Tracked post-`v0.3.1` engineering, packaging, and commercial distribution items deferred intentionally during `/autoplan` gates:

## Completed in v0.3.1 (2026-12-06)
- **P0 Security & CLI Trust Hardening:** Outbound `out/cli/package.json` ESM fix, pre-egress secret scrubbing (`AWS` + full/partial `PEM`), `--local-only` strict loopback enforcement, Win32 containment fuzz suite (`test/fsContainmentFuzz.test.ts`), SHA-256 chained `.bhaaratxa/audit/exec.jsonl` + `bw audit`/`bw replay`, `--dry-run` propose-only mode, `bw undo` merged-commit guard, `CONTRIBUTING.md`, `CHANGELOG.md`, `.github/ISSUE_TEMPLATE/`, and live `www.bhaaratxa.com/eula` + `/privacy` cross-links.

## Release, Signing & Distribution
- **Windows Authenticode / Azure Trusted Signing (`LD4`):** Provision `WIN_CSC_LINK` + `WIN_CSC_KEY_PASSWORD` (or configure `azureSignOptions` + `AZURE_TENANT_ID` / `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET`) in GitHub Actions before removing `prerelease: true` on stable installers.
- **Standalone `@bhaaratxa/cli` npm Package (`d2`/`d15`):** Decouple `src/cli` + `src/shared` + non-UI runtime core into a standalone cross-platform npm package so macOS, Linux, and Docker users can `npm install -g @bhaaratxa/cli` without Electron.
- **External Billing & License Fulfillment Automation:** Connect `www.bhaaratxa.com/workforce` Stripe/billing webhook provisioning cleanly to offline Ed25519 signing keys (`BHAARATXA_SIGNING_KEY_B64` stored strictly outside repo).

## Security & Runtime Evolution
- **OS / Container Sandbox Backend (`d4`):** Add optional Docker / Linux bubblewrap / Windows Job Object container runner underneath `ApprovalGate` for untrusted third-party repositories (alongside today's per-repo trusted ergonomics allowlist).
- **CI & PR Automation (`gh` Integration):** Add opt-in `bw pr` / `gh pr create` handoff for merged sprint branches and headless GitHub Actions sprint runner recipes.
- **Enterprise Governance Plane:** Add centralized OTLP fleet aggregation, SSO team policy bundles, and signed custom role pack registries for commercial `Pro`/`Agency` deployments.
