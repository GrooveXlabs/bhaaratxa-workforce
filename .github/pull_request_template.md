## Summary
Describe the behavioral, security, or UI change and the architectural reason behind it.

## Type of Change
- [ ] Bug fix
- [ ] Feature / UX enhancement
- [ ] Security hardening / dependency update
- [ ] Documentation / build tooling

## Verification Checklist
- [ ] `npm run typecheck` passes cleanly
- [ ] `npm test` passes with zero skipped or relaxed assertions
- [ ] `npm run demo` passes (`--headless`)
- [ ] `npm run build` and `npm --prefix apps/web-launch run build` succeed
- [ ] `npm run audit:ci` passes (`private: true`, `license: "UNLICENSED"`, zero brand/code leaks)
- [ ] `npm audit --omit=dev --audit-level=moderate` reports zero runtime vulnerabilities

## Security Pre-Release Review
- [ ] Every new IPC handler validates input with Zod schemas in `src/shared/ipc.ts`
- [ ] Zero plaintext secrets, API keys, PII, or unredacted environment variables cross IPC or enter logs
- [ ] File paths touched inside agent tools enforce `fsContainment.ts`
