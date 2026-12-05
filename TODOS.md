<!--
Copyright (c) 2026 Bhaaratxa Technologies Private Limited.
Licensed under the Apache License, Version 2.0 (see LICENSE).
-->

# Bhaaratxa Workforce — Deferred Engineering & Release Roadmap (`TODOS.md`)

Tracked post-`v0.3.0` engineering, packaging, and commercial distribution items deferred intentionally during `/autoplan` gates:

## Release, Signing & Distribution
- **Windows Authenticode / Azure Trusted Signing (`LD4`):** Provision `WIN_CSC_LINK` + `WIN_CSC_KEY_PASSWORD` (or configure `azureSignOptions` + `AZURE_TENANT_ID` / `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET`) in GitHub Actions before removing `prerelease: true` and launching public consumer downloads from `bhaaratxa.com`.
- **External `bhaaratxa.com` Trust & Commercial Funnel:** Publish download verification (`SHA256SUMS.txt` + `Get-FileHash` snippet), CycloneDX SBOM link, SmartScreen status transparency, version-pinned EULA / Privacy Policy / Autonomous Local Shell Execution Risk Disclosure, and external Ed25519 billing fulfillment (`BHAARATXA_SIGNING_KEY_B64` kept strictly outside this repo).
- **Standalone `@bhaaratxa/cli` npm Package (`d2`/`d15`):** Decouple `src/cli` + `src/shared` + non-UI runtime core into a standalone cross-platform npm package so macOS, Linux, and Docker users can `npm install -g @bhaaratxa/cli` without Electron.

## Security & Runtime Evolution
- **OS / Container Sandbox Backend (`d4`):** Add optional Docker / Linux bubblewrap / Windows Job Object container runner underneath `ApprovalGate` for untrusted third-party repositories (alongside today's per-repo trusted ergonomics allowlist).
- **CI & PR Automation (`gh` Integration):** Add opt-in `bw pr` / `gh pr create` handoff for merged sprint branches and headless GitHub Actions sprint runner recipes.
- **Enterprise Governance Plane:** Add centralized OTLP fleet aggregation, SSO team policy bundles, and signed custom role pack registries for commercial `Pro`/`Agency` deployments.
