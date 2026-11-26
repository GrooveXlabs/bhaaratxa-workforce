<!--
Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
-->

# Bhaaratxa Workforce — Architecture Map

## Purpose & Why Behind Every Design Boundary

**Bhaaratxa Workforce** separates untrusted UI rendering, agent execution runtimes, credential storage, and deterministic coordination state across strict security and testability boundaries:

1. **Pure Isomorphic Domain Core (`src/shared/`)**
   - **Why:** Shared Zod contracts ([busTypes.ts](src/shared/busTypes.ts)), event unions ([events.ts](src/shared/events.ts)), engineering role definitions ([roles.ts](src/shared/roles.ts)), IPC bridges ([ipc.ts](src/shared/ipc.ts)), and Ed25519 licensing ([licensing.ts](src/shared/licensing.ts)) must execute identically inside Electron Main, Electron Renderer, and the standalone Vite web app (`apps/web-launch/`).
   - **Enforcement:** `tsconfig.web.json` sets `"types": []`, causing TypeScript to reject any accidental `node:*`, `Buffer`, or `electron` import at compile time.

2. **Filesystem & Git Bus Enclave (`src/main/security/` + `src/main/bus/`)**
   - **Why:** Parallel autonomous agents easily corrupt shared JSON files, trigger Windows Defender `rename` locks, collide on `.git/index.lock`, or attempt `../` / junction traversal out of a worktree.
   - **How:**
     - `fsContainment.ts` enforces 4-stage lexical + canonical `realpath` ancestor + segment `lstat` + kernel `O_NOFOLLOW` verification and rejects UNC/null-byte/Win32 reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1–9`, `LPT1–9`).
     - `atomicFs.ts` writes to same-directory temp files (`datasync()` + 6-attempt Win32 `EPERM`/`EBUSY`/`EACCES` backoff) and quarantines corrupt JSON before recovering from Git `HEAD`.
     - `gitCommitter.ts` funnels all `.bhaaratxa/` commits through one serialized FIFO queue (`750 ms` coalesce / `3,000 ms` ceiling, `15 s` step timeout, stale `index.lock` recovery).
     - `worktreeManager.ts` registers `.bhaaratxa/` & `.bhaaratxa-worktrees/` in `.git/info/exclude`, isolates coding tasks onto dedicated `bw/<agent>/<task>` branches, unlinks managed `node_modules` junctions prior to status inspection, and refuses teardown whenever dirty or unmerged work remains.
     - `circuitBreaker.ts` enforces a 4-tier hysteresis guard (`healthy -> steering -> constrained -> stopped`) over repeat-tool hashes, error storms, work-token/USD caps (excluding `cacheRead`), and zero-progress stalls.

3. **Tri-Engine Execution Core (`src/main/runtime/`)**
   - **Why:** Teams need turnkey zero-CLI HTTPS execution (`NativeApiRunner`, encrypted via Electron `safeStorage` in `keyVault.ts`), `$0` interactive CLI ConPTY execution (`OpenCodePtyRunner`, hardened for Windows `.cmd` shims, space-quoted `COMSPEC`, `256 KB` ring buffers, `16 ms / 64 KB` coalescing, 5-stage serialized `PtySubmitter` with `300 ms` `terminal:probe` readiness gating, live `@xterm/xterm` stdin/resize steering, `127.0.0.1:4920` SSE loopback hooks, and Win32/CIM `orphanReaper.ts` process identity verification), and local authenticated Antigravity CLI orchestration (`AgyRunner` streaming `agy -p --output-format stream-json --mode accept-edits` inside the bound task worktree).
   - **Telemetry & Swarm Control:** `LoopbackOtlpCollector` (`src/main/telemetry/otlpCollector.ts`) ingests PII-free OTLP traces (`<= 8 MB`, `200`-span ring per agent, deduplicated `cost-ledger.jsonl`) feeding compaction-exempted multi-window `CircuitBreaker` budgets (`5h`, `day`, `week`, `month` + output velocity guard), while optional `autoSwarmEnabled` automates Mode A / AGY mail wakes and downstream dependency execution.

4. **Procedural 2D Canvas & Command Center (`src/renderer/src/studio/` & `apps/web-launch/`)**
   - **Why:** Zero third-party sprite sheet licensing risk, zero `eval`/`'unsafe-eval'` CSP relaxations, and instant Web launch reuse.
   - **How:** `studio/` renders all 5 office zones, 3 themes, customizable avatars, tool pills, and parabolic mail folders via offscreen Canvas2D geometry uploaded into PixiJS v8 (with automatic Canvas2D fallback) capped at `30 FPS` and paused cleanly on `document.hidden` or `Minimal List`.

5. **Workspace Switcher, Preflight Guard & Live Branch Delivery (`src/main/workspaceController.ts` + `src/main/system/preflight.ts`)**
   - **Why:** Installed Electron builds cannot trust renderer-supplied paths, crash on missing Git binaries, or strand agent edits unmerged inside hidden worktrees.
   - **How:** `WorkspaceController` owns native Main-only `dialog.showOpenDialog` selection (`workspace:pick`) across non-root canonical directories and shares encrypted `KeyVault` storage across switches. Non-fatal startup preflight (`system:preflight`) surfaces Git/OpenCode/AGY availability inside the mounted window, while `WorktreeManager` (`mergeWorktreeToBase`, `discardWorktree`), roster/task lifecycle controls (`removeAgent`, `deleteTask`), follow-up steering (`promptOverride`), and guided starter seeding (`seedGuidedDemo`) close the full end-to-end daily developer loop.
