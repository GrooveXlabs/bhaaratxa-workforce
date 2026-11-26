<!--
Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
-->

# Bhaaratxa Workforce

> Proprietary Desktop & Web AI Engineering Studio — Autonomous multi-agent orchestration inside isolated Git worktrees, with zero token markup and local credential custody.

Bhaaratxa Workforce coordinates autonomous AI software engineers (**Arjun**, **Priya**, **Kabir**, **Ananya**, **Vikram**) inside isolated per-task Git branches (`bw/<agent>/<task>`), backed by a deterministic filesystem/Git coordination bus (`.bhaaratxa/`), tri-engine runtime support, human-in-the-loop shell approvals, OTLP span telemetry, and a procedural PixiJS v8 virtual studio.

---

## Key Architecture Capabilities

- **Tri-Engine Execution Core (`src/main/runtime/`):**
  - **Mode A (`NativeApiRunner`):** Direct HTTPS BYOK tool-calling against Gemini, OpenAI, Anthropic, Groq, OpenRouter, and local Ollama (`127.0.0.1:11434`).
  - **Mode B (`OpenCodePtyRunner`):** Windows-hardened ConPTY integration for `$0` OpenCode CLI sessions, 256 KB ring buffers, serialized 5-stage `PtySubmitter`, and loopback `127.0.0.1:4920` SSE hook tracking.
  - **AGY CLI (`AgyRunner`):** Local authenticated Antigravity CLI execution (`agy -p --output-format stream-json --mode accept-edits`) inside bound task worktrees.
- **Filesystem & Git Bus Enclave (`src/main/bus/` & `src/main/security/`):**
  - 4-stage lexical + canonical symlink containment (`fsContainment.ts`), atomic Git-backed crash recovery (`atomicFs.ts`, `gitCommitter.ts`), safe worktree creation/merge/discard (`worktreeManager.ts`), and 4-tier hysteresis loop protection (`circuitBreaker.ts`).
- **Write-Only Encrypted KeyVault & Zero-Trust Shell (`src/main/index.ts`, `src/main/security/keyVault.ts`):**
  - Electron `safeStorage` (Windows DPAPI) encrypted credential storage with zero plaintext key exposure across IPC/preload; `contextIsolation: true`, `sandbox: true`, strict CSP (`script-src 'self'`).
- **Procedural 2D Studio & Web Launch Companion (`src/renderer/`, `apps/web-launch/`):**
  - Offscreen Canvas2D procedural assets uploaded into PixiJS v8 across 3 visual themes and 5 studio zones, sharing domain contracts cleanly via `src/shared/`.

---

## Documentation

- [ARCHITECTURE_MAP.md](ARCHITECTURE_MAP.md) — Subsystems, trust boundaries, and architectural rationale.
- [TECHNICAL_SOP.md](TECHNICAL_SOP.md) — Toolchain baseline, validation gates, and incident recovery runbook.
- [SECURITY.md](SECURITY.md) — Vulnerability disclosure policy and security architecture controls.
- [docs/BHAARATXA_ARCHITECTURE.md](docs/BHAARATXA_ARCHITECTURE.md) — Full systems specification.
- [docs/REA_EVIDENCE_SPEC.md](docs/REA_EVIDENCE_SPEC.md) — Behavioral baseline & coverage specification.

---

## Development & Verification

**Requirements:** Node.js `>=22.0.0` (verified on Node `v24.14.0` Windows x64), Git `>=2.40`.

```powershell
# 1. Install dependencies
npm ci

# 2. Strict TypeScript type-checking (Main, Renderer DOM, apps/web-launch)
npm run typecheck

# 3. Run unit & integration test suite (Vitest)
npm test

# 4. Run zero-API-key deterministic 12-step sprint demo
npm run demo

# 5. Build Electron Main + Sandboxed Preload + Renderer & Web Launch bundle
npm run build
npm --prefix apps/web-launch run build

# 6. Proprietary manifest & leak audit (CI mode)
npm run audit:ci

# 7. Package Windows x64 NSIS installer into release/
npm run dist:win
```

---

## Release & Licensing Operations

### Windows Installer Releases & Authenticode Signing

Tagging a semantic version on `main` triggers [release.yml](.github/workflows/release.yml) to verify all gates, package the Windows x64 NSIS installer, generate `SHA256SUMS.txt` and CycloneDX `sbom.cdx.json`, and publish the GitHub Release:

```powershell
git tag -a v0.2.0 -m "Release v0.2.0"
git push origin v0.2.0
```

Configure `WIN_CSC_LINK` + `WIN_CSC_KEY_PASSWORD` (base64 `.pfx`) or Azure Trusted Signing secrets (`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`) in **Repository Settings -> Secrets and variables -> Actions** for SmartScreen-verified signed builds.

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

`UNLICENSED` — **Copyright © 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.**  
Proprietary & Confidential. Unauthorised copying, distribution, modification, or reverse engineering is strictly prohibited.
