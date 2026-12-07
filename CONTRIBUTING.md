<!--
Copyright (c) 2026 Bhaaratxa Technologies Private Limited.
Licensed under the Apache License, Version 2.0 (see LICENSE).
-->

# Contributing to Bhaaratxa Workforce

Thank you for contributing to Bhaaratxa Workforce. This guide defines local setup, security boundaries, and the verification gates every pull request must pass.

## Local Setup

Requirements: Node.js `>=22.0.0`, Git `>=2.40`.

```powershell
npm ci
```

Always install dependencies with `npm ci` against `package-lock.json`. Never commit unpinned dependencies or introduce packages with unmitigated High/Critical CVEs.

## Mandatory Verification Commands

Every pull request must pass all local gates cleanly before review:

| Command | Purpose |
|---|---|
| `npm run lint` | Blocking static hygiene, workflow SHA-pin, SPDX & strict typecheck gate |
| `npm run typecheck` | Strict TypeScript checking (`tsconfig.node.json` & `tsconfig.web.json`) |
| `npm test` | Full Vitest unit, containment fuzz, runtime & CLI integration suite |
| `npm run demo` | Deterministic zero-API-key multi-agent workflow smoke check |
| `npm run build` | Production Electron Main, Sandboxed Preload, Renderer, and `out/cli/` build |
| `npm run audit:ci` | Clean-room manifest and secret-leak scanner |
| `npm audit --omit=dev --audit-level=moderate` | Production runtime dependency vulnerability gate |

## Source Headers & Clean-Room Rule

1. Every `.ts` and `.tsx` file under `src/`, `test/`, or `scripts/` must start with:

```ts
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.
```

2. All contributions must be original work compatible with Apache License 2.0 (`LICENSE`). Do not copy third-party code without explicit Apache-2.0 compatibility and attribution.
3. Never commit API keys, test tokens, signing keys, or raw customer diagnostics. Keep fixtures strictly synthetic and use `scrubSecrets` before emitting untrusted strings.

## Security-Sensitive Directories

Pull requests modifying any file in the following paths require an explicit threat-model note in the PR description and corresponding adversarial regression tests:

- `src/main/security/` (`fsContainment.ts`, `egressPolicy.ts`, `execAuditLedger.ts`, `keyVault.ts`, `osConfig.ts`, `navigationGuard.ts`)
- `src/main/runtime/approvalGate.ts` & `src/main/runtime/native/toolExecutor.ts`
- `src/main/bus/worktreeManager.ts`
- `src/cli/workforceCli.ts`

## Reporting Security Vulnerabilities

Do **not** report security vulnerabilities through public GitHub issues. Follow [SECURITY.md](SECURITY.md) and contact `admin@bhaaratxa.com`.

## Pull Request Checklist

- [ ] `npm run typecheck` passes with zero errors.
- [ ] `npm test` passes cleanly.
- [ ] `npm run build` and `node out/cli/index.js --version` succeed without module warnings.
- [ ] `npm run audit:ci` reports `passed: true` and `0` leaks.
- [ ] New `.ts` / `.tsx` files include the SPDX header.
- [ ] Documentation or user-facing error additions update [CHANGELOG.md](CHANGELOG.md) and [docs/ERRORS.md](docs/ERRORS.md) when applicable.
