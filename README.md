<!--
Copyright (c) 2026 Bhaaratxa Technologies Private Limited.
Licensed under the Apache License, Version 2.0 (see LICENSE).
-->

# Bhaaratxa Workforce

> Open-Core Autonomous Multi-Agent Engineering Studio & Terminal CLI (`bw`) - orchestrating AI engineers inside isolated Git worktrees with zero token markup, OS-gated execution consent, and local credential custody.

Bhaaratxa Workforce coordinates autonomous AI software engineers (**Arjun**, **Priya**, **Kabir**, **Ananya**, **Vikram**) inside isolated per-task Git branches (`bw/<taskId>-<role>`) stacked onto clean sprint branches (`bw/sprint/<sprintId>`), backed by a deterministic filesystem/Git coordination bus (`.bhaaratxa/`), tri-engine runtime support, human-in-the-loop approvals, OTLP span telemetry, and a procedural PixiJS v8 virtual studio.

**Product & Downloads:** [bhaaratxa.com/workforce](https://www.bhaaratxa.com/workforce) &middot; **Docs & CLI Reference:** [bhaaratxa.com/workforce/docs](https://www.bhaaratxa.com/workforce/docs) &middot; **Latest Release:** [v0.3.0 Preview](https://github.com/GrooveXlabs/bhaaratxa-workforce/releases/tag/v0.3.0)

---

## Walkthrough Demo & Screenshots (`v0.3.0`)

![BhaaratXa Workforce v0.3.0 Walkthrough](docs/media/workforce-demo.gif)

- [Download 1080p-aspect Walkthrough Video (MP4)](docs/media/workforce-demo.mp4)

| Studio Floor & Lead Bar | Tasks & Kanban | Preflight & CLI Diagnostics |
|---|---|---|
| ![Studio Floor](docs/media/01-studio-command-center.png) | ![Tasks & Kanban](docs/media/02-tasks-kanban.png) | ![Preflight & Keys](docs/media/03-preflight-and-cli.png) |

| DPAPI Key Vault | Safety Consent & `bw` PATH | Diagnostics & Pre-release Channel |
|---|---|---|
| ![API Keys](docs/media/04-settings-api-keys.png) | ![CLI PATH](docs/media/05-settings-cli-path.png) | ![Updates & Releases](docs/media/06-settings-updates-prerelease.png) |

---

## 60-Second Quickstart (Desktop + Portable CLI)

Install dependencies (or unpack the Windows release ZIP containing `bw.cmd` + `out/cli/`), configure a BYOK provider key, and run an autonomous sprint in an isolated Git repository:

```powershell
# 1. Configure your AiRouter key (default model: deepseek/deepseek-v4-flash-0731)
$env:AIROUTER_API_KEY = "sk-ar-..."

# 2. Initialize workspace bus inside any clean Git repository
node out/cli/index.js init --repo .
# Or with portable Windows shim on PATH:
bw init --repo .

# 3. Record one-time OS execution consent (~/.bhaaratxa/config.json)
bw consent accept

# 4. Launch an autonomous Lead-planned sprint inside bw/sprint/<id>
bw sprint "Add healthcheck endpoint with unit tests" --repo . --yes

# 5. Inspect stacked sprint diff and fast-forward / merge onto main
bw diff <sprintId> --repo .
bw merge <sprintId> --repo .
```

In the Desktop app, open **API Keys & Settings** in the bottom-left rail to store encrypted keys, test provider connectivity (`/models`), accept execution consent, trust per-repo test scripts, and launch multi-agent sprints from the command bar.

---

## Key Architecture Capabilities

- **Tri-Engine Execution Core (`src/main/runtime/`):**
  - **Mode A (`NativeApiRunner`):** Direct HTTPS BYOK tool-calling against AiRouter (`deepseek/deepseek-v4-flash-0731`), Gemini, OpenAI, Anthropic, Groq, OpenRouter, and local Ollama (`127.0.0.1:11434`), bounded by synchronous `SprintBudgetLedger` reservation (`$5.00` default cap) and 90 s stream idle timeouts.
  - **Mode B (`OpenCodePtyRunner`):** Windows-hardened ConPTY integration for `$0` OpenCode CLI sessions, 256 KB ring buffers, serialized 5-stage `PtySubmitter`, and loopback `127.0.0.1:4920` SSE hook tracking.
  - **AGY CLI (`AgyRunner`):** Optional local Antigravity CLI adapter inside bound task worktrees.
- **Standalone & Portable CLI (`src/cli/`, `bw` / `scripts/bw.cmd`):**
  - Full terminal workflow: `bw init`, `bw consent`, `bw status`, `bw hire`, `bw sprint`, `bw chat`, `bw answer`, `bw task add`, `bw run`, `bw diff`, `bw merge`, `bw discard`, `bw undo`, `bw audit`, `bw replay`, and `bw ask`, with `--local-only`, `--dry-run`, and structured `CliErrorEnvelope` remediation codes (`--json`).
- **Filesystem & Git Bus Enclave (`src/main/bus/` & `src/main/security/`):**
  - Cross-process locked OS safety store (`~/.bhaaratxa/config.json`), 4-stage lexical + canonical symlink containment (`fsContainment.ts` blocking Win32 `C:foo`, ADS `:`, trailing dots), `.git`/`.env*` mutation blocks, pre-egress AWS/PEM scrubbing + strict `--local-only` loopback lock (`egressPolicy.ts`), SHA-256 hash-chained `.bhaaratxa/audit/exec.jsonl` (`execAuditLedger.ts`), `shell: false` direct execution, stacked `bw/sprint/<id>` branches, and 4-tier hysteresis loop protection (`circuitBreaker.ts`).
- **Write-Only Encrypted KeyVault & Zero-Trust Shell (`src/main/index.ts`, `src/main/security/keyVault.ts`):**
  - Electron `safeStorage` (Windows DPAPI) encrypted credential storage with zero plaintext key exposure across IPC/preload; `contextIsolation: true`, `sandbox: true`, strict CSP (`script-src 'self'`), and opt-in prerelease updates (`allowPrerelease: false` default).
- **Procedural 2D Studio (`src/renderer/`):**
  - Offscreen Canvas2D procedural assets uploaded into PixiJS v8 across 3 visual themes and 5 studio zones, sharing domain contracts cleanly via `src/shared/`.

---

## Documentation

- [CONTRIBUTING.md](CONTRIBUTING.md) - Contributor setup, verification gates, SPDX headers, and security review boundaries.
- [CHANGELOG.md](CHANGELOG.md) - Release notes (`v0.3.1` & `v0.3.0`).
- [ARCHITECTURE_MAP.md](ARCHITECTURE_MAP.md) - Subsystems, trust boundaries, and architectural rationale.
- [TECHNICAL_SOP.md](TECHNICAL_SOP.md) - Toolchain baseline, validation gates, and incident recovery runbook.
- [SECURITY.md](SECURITY.md) - Vulnerability disclosure policy and security architecture controls.
- [docs/ERRORS.md](docs/ERRORS.md) - Structured CLI and runtime error code catalog (`BW_*`).
- [TODOS.md](TODOS.md) - Deferred roadmap (signing, `@bhaaratxa/cli` split, OS sandbox).
- **Legal & Privacy Disclosures:** [bhaaratxa.com/eula](https://www.bhaaratxa.com/eula/) &middot; [bhaaratxa.com/privacy](https://www.bhaaratxa.com/privacy/) &middot; [bhaaratxa.com/terms](https://www.bhaaratxa.com/terms/)

---

## Development & Verification

**Requirements:** Node.js `>=22.0.0` (verified on Node `v24.14.0` Windows x64), Git `>=2.40`.

```powershell
# 1. Install dependencies
npm ci

# 2. Strict TypeScript type-checking (Main, CLI, Renderer DOM)
npm run typecheck

# 3. Run unit & integration test suite (Vitest)
npm test

# 4. Run zero-API-key deterministic 12-step sprint demo
npm run demo

# 5. Build Electron Main + Sandboxed Preload + Renderer & CLI bundles
npm run build

# 6. Open-Core manifest & secret leak audit
npm run audit:ci

# 7. Package Windows x64 NSIS installer into release/
npm run dist:win
```

---

## Release & Licensing Operations

### Windows Installer Releases & Authenticode Signing

Tagging a semantic version on `main` triggers [release.yml](.github/workflows/release.yml) to verify all gates, package the Windows x64 NSIS installer, generate `SHA256SUMS.txt` and CycloneDX `sbom.cdx.json`, and publish the GitHub Release (marked `prerelease: true` whenever unsigned):

```powershell
git tag -a v0.3.0 -m "Release v0.3.0"
git push origin main v0.3.0
```

Configure `WIN_CSC_LINK` + `WIN_CSC_KEY_PASSWORD` (base64 `.pfx`) or Azure Trusted Signing secrets (`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT_NAME`, `AZURE_SIGNING_CERT_PROFILE`, `AZURE_SIGNING_PUBLISHER_NAME`) in **Repository Settings -> Secrets and variables -> Actions** for SmartScreen-verified signed stable builds before linking `bhaaratxa.com` public CTA traffic.

#### Verify Release Downloads & Terminal `bw` Registration

```powershell
# 1. Verify installer SHA-256 integrity against published SHA256SUMS.txt
Get-FileHash -Algorithm SHA256 .\Bhaaratxa-Workforce-Setup-0.3.1.exe

# 2. Verify Windows Authenticode publisher signature (signed stable releases)
signtool verify /pa /v .\Bhaaratxa-Workforce-Setup-0.3.1.exe

# 3. Verify SLSA GitHub build provenance attestation
gh attestation verify .\Bhaaratxa-Workforce-Setup-0.3.1.exe --repo GrooveXlabs/bhaaratxa-workforce
```

Packaged Windows builds include `resources/cli/index.js` and `resources/bin/bw.cmd` (using `ELECTRON_RUN_AS_NODE=1` so no external Node.js installation is required). In Desktop **API Keys & Settings -> Runtime & Safety**, click **Add bw to User PATH** to register `bw` cleanly via Windows `.NET` User PATH APIs without NSIS string-length truncation. Unsigned preview updates require enabling **Include Opt-In Pre-release Channels** in **Diagnostics & Updates**.

### Offline License Minting (`scripts/mint-license.ts`)

```powershell
# Reads Ed25519 private key from BHAARATXA_SIGNING_KEY_B64 or external --key-file (strictly outside repo)
npx tsx --tsconfig tsconfig.node.json scripts/mint-license.ts `
  --tier pro `
  --email customer@company.com `
  --days 365 `
  --key-file "$env:USERPROFILE\.bhaaratxa-signing\ed25519-prod-v1.private.b64"
```

---

## License & Ownership

Open-Core licensed under the **Apache License, Version 2.0** (see [LICENSE](LICENSE)). The Apache-2.0 core imposes zero artificial cap on local concurrent agents.  
Copyright © 2026 Bhaaratxa Technologies Private Limited. Commercial Pro and Agency Ed25519 license envelopes strictly unlock commercial capabilities (`otlpTelemetryExport`, `customRolePacks`, `commercialSupportSla`) under separate commercial terms.
