<!--
Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
-->

# Bhaaratxa Workforce — Proprietary System Architecture & Phase 2–6 Implementation Plan

**Document Classification:** Proprietary & Confidential — Bhaaratxa Technologies Private Limited  
**Product:** Bhaaratxa Workforce (Desktop & Web AI Office Platform)  
**Version:** 1.0.0 (Phase 1 Architectural Specification)  
**Target Baseline:** Node.js 22 LTS (`>=22.0.0`), Electron 34+, React 19, TypeScript 5.7+, Windows x64  

---

## Table of Contents

1. [Executive Overview & Clean-Room Boundary](#1-executive-overview--clean-room-boundary)
2. [System Topology & Code Layout](#2-system-topology--code-layout)
3. [Proprietary Workspace Bus (`src/main/bus/`)](#3-proprietary-workspace-bus-srcmainbus)
4. [Dual Execution Engine (`src/main/runtime/`)](#4-dual-execution-engine-srcmainruntime)
5. [Original 2D Procedural Virtual Office & Command Center UI (`src/renderer/`)](#5-original-2d-procedural-virtual-office--command-center-ui-srcrenderer)
6. [Commercial License Tier Gate (`src/shared/licensing.ts`)](#6-commercial-license-tier-gate-srcsharedlicensingts)
7. [Viral Launch Site (`apps/web-launch/`), Zero-Key `npm run demo`, & Windows Packaging](#7-viral-launch-site-appsweb-launch-zero-key-npm-run-demo--windows-packaging)
8. [Phase 2–6 Implementation & Verification Plan](#8-phase-26-implementation--verification-plan)

---

## 1. Executive Overview & Clean-Room Boundary

### 1.1 Product Purpose
**Bhaaratxa Workforce** is a closed-source, proprietary commercial desktop and web AI software engineering studio built by **Bhaaratxa Technologies Private Limited**. It orchestrates autonomous AI engineering employees inside isolated Git worktrees using a deterministic filesystem/Git state bus, a dual-mode execution engine (direct BYOK HTTPS tool-calling or local OpenCode ConPTY integration), a zero-trust Electron security boundary, and an original 2D procedural virtual office canvas.

### 1.2 Clean-Room Behavioral Foundation
This specification is paired with `docs/REA_EVIDENCE_SPEC.md`, which captures abstract state machines, process boundaries, and behavioral invariants derived through clean-room black-box analysis. All schemas, module hierarchies, TypeScript contracts, visual assets, themes, office zones, character personas, and implementations defined in this document are **100% original Bhaaratxa Technologies Private Limited intellectual property**:
- Zero third-party parody names or inherited character rosters.
- Zero external sprite sheets or third-party tile packs (100% procedural PixiJS v8 / Canvas 2D geometry).
- Zero copied source code, comments, CSS design tokens, or asset files.
- Clean-room compliance is continuously verified in Phase 6 via `scripts/clean-room-audit.ts` against `C:/temp/rea-target/munder-difflin`.

### 1.3 Repository Root & Path Normalization
- The initialized Git repository (`bhaaratxa-workforce`) uses **repository-relative paths** across all tooling, `tsconfig*.json` path aliases, build scripts, and CI workflows so builds, tests, and verification remain portable across developer workstations and CI runners.

### 1.4 Node 22 LTS & Electron Native ABI Strategy
Host environments running newer Node majors (e.g., `Node v24.14.0` verified on the target Windows workstation) differ in native ABI (`NODE_MODULE_VERSION`) from the V8/Node runtime embedded inside Electron 34+. To prevent `NODE_MODULE_VERSION` mismatches and brittle test setups:

1. **Engine Floor:** `package.json` declares `"engines": { "node": ">=22.0.0" }` targeting Node 22 LTS as the supported baseline.
2. **Electron Native Rebuild:** Native addons — specifically `node-pty` (`pty.node`, `conpty.node`, `OpenConsole.exe`) — are rebuilt specifically against Electron's target headers via `@electron/rebuild` during desktop development/build (`postinstall` / `rebuild:electron`) and `npmRebuild: true` in `electron-builder.yml`.
3. **Pure-TS Test Decoupling:** `src/shared/`, `src/main/bus/`, `src/main/security/`, `src/main/runtime/native/`, and `src/renderer/src/studio/` have **zero runtime dependency on `pty.node`**. Consequently, `vitest` unit and integration suites execute natively under the host Node runtime without requiring Electron ABI matching, while PTY spawning is isolated behind `OpenCodePtyRunner` and tested via binary-resolution unit tests and Electron/ConPTY smoke verification.

---

## 2. System Topology & Code Layout

### 2.1 Process & Trust Boundary Architecture

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ Renderer Process (Sandboxed Chromium, contextIsolation: true, sandbox: true) │
│  ├── src/renderer/src/components/ (CommandCenter, Kanban, Diff/xterm, Cards) │
│  ├── src/renderer/src/store/      (Zustand UI state synced via IPC events)   │
│  └── src/renderer/src/studio/     (PixiJS v8 procedural office + A* engine)   │
│         ▲                                                   │                │
│         │ Typed Events (AgentActivityEvent, BoardDelta)     │ Typed Invoke   │
└─────────┼───────────────────────────────────────────────────┼────────────────┘
          │                                                   ▼
┌─────────┴────────────────────────────────────────────────────────────────────┐
│ Preload Bridge (src/preload/index.ts)                                        │
│  - contextBridge.exposeInMainWorld('bhaaratxa', { ... })                     │
│  - Strict channel allowlist; zero raw ipcRenderer, fs, or process exposure   │
└─────────▲───────────────────────────────────────────────────┬────────────────┘
          │                                                   ▼
┌─────────┴────────────────────────────────────────────────────────────────────┐
│ Electron Main Process (Node Runtime — Trusted Enclave)                       │
│  ├── security/  (navigationGuard, fsContainment, safeStorage keyVault)       │
│  ├── bus/       (atomicFs, WorkspaceBus, GitStateCommitter, WorktreeManager, │
│  │               CircuitBreaker)                                             │
│  ├── runtime/   (UnifiedAgentRuntime, ApprovalGate, NativeApiRunner,         │
│  │               OpenCodePtyRunner, SSE Hook Server 127.0.0.1:4920)          │
│  └── licensing  (Ed25519 envelope verifier & main-process capability gate)   │
└─────────┬───────────────────────────────────────────────────┬────────────────┘
          │                                                   │
          ▼                                                   ▼
   .bhaaratxa/ State Repo                           Per-Task Git Worktrees
   (board.json, mail, memory)                       (.bhaaratxa-worktrees/*)
```

### 2.2 Full Planned Repository Tree

```text
bhaaratxa-workforce/
├── package.json                          # Private, UNLICENSED, Bhaaratxa copyright, scripts
├── electron.vite.config.ts               # main, preload, renderer targets + @shared/@studio aliases
├── electron-builder.yml                  # Windows NSIS (.exe), ASAR + node-pty native unpack
├── tsconfig.json                         # Root project references
├── tsconfig.node.json                    # Main, preload, scripts, vitest config
├── tsconfig.web.json                     # Renderer & apps/web-launch config
├── docs/
│   ├── REA_EVIDENCE_SPEC.md              # Clean-room behavioral specification (Phase 1)
│   └── BHAARATXA_ARCHITECTURE.md         # This specification & Phase 2–6 plan (Phase 1)
├── src/
│   ├── shared/                           # Isomorphic TypeScript (ZERO Node/Electron imports)
│   │   ├── licensing.ts                  # LicenseTier, TierCapabilities, Ed25519 envelope & gate
│   │   ├── events.ts                     # Canonical AgentActivityEvent discriminated union
│   │   ├── busTypes.ts                   # BoardDocument, BoardTask, TaskMail, AgentRoster schemas
│   │   ├── roles.ts                      # 12 original Bhaaratxa engineering role templates
│   │   └── ipc.ts                        # Typed IPC channel contracts & WindowBhaaratxaApi
│   ├── main/
│   │   ├── index.ts                      # Electron bootstrap, BrowserWindow, CSP, single-instance lock
│   │   ├── security/
│   │   │   ├── navigationGuard.ts        # Top-frame lock, popup deny, https:// shell.openExternal
│   │   │   ├── fsContainment.ts          # realpath ancestor containment + O_NOFOLLOW + Win32 reserved check
│   │   │   └── keyVault.ts               # Electron safeStorage write-only API key & license store
│   │   ├── bus/
│   │   │   ├── atomicFs.ts               # Same-dir temp + fs.rename + Win32 EPERM/EBUSY retry + quarantine
│   │   │   ├── workspaceBus.ts           # .bhaaratxa/ board, memory, inbox/outbox coordinator
│   │   │   ├── gitCommitter.ts           # Single-writer serialized Git commit queue + index.lock recovery
│   │   │   ├── worktreeManager.ts        # Isolated per-task git worktree create/verify/cleanup
│   │   │   └── circuitBreaker.ts         # 4-state repeat-tool, error-storm, budget & velocity breaker
│   │   ├── runtime/
│   │   │   ├── unifiedRuntime.ts         # UnifiedAgentRuntime orchestrating Mode A, Mode B & Demo
│   │   │   ├── approvalGate.ts           # HITL permission pause/resume promise registry
│   │   │   ├── native/
│   │   │   │   ├── nativeApiRunner.ts    # HTTPS streaming tool-calling loop inside git worktree
│   │   │   │   ├── toolExecutor.ts       # 8 sandboxed worktree + bus tools
│   │   │   │   └── providers/
│   │   │   │       ├── types.ts          # ProviderAdapter & ProviderStreamChunk
│   │   │   │       ├── gemini.ts         # Gemini 2.5 / 3.8 Flash (x-goog-api-key header)
│   │   │   │       ├── openaiCompat.ts   # OpenAI, OpenRouter, Groq (strict host allowlist)
│   │   │   │       ├── anthropic.ts      # Anthropic /v1/messages SSE adapter
│   │   │   │       └── ollama.ts         # Loopback-default Ollama adapter (SSRF-guarded)
│   │   │   └── pty/
│   │   │       ├── openCodeBinary.ts     # Win32-hardened where.exe/.cmd/.exe shim resolver
│   │   │       ├── openCodePtyRunner.ts  # node-pty ConPTY runner + 256KB pre-warm + 16ms/64KB flush
│   │   │       ├── orphanReaper.ts       # Startup survivor reaper (Win32/CIM CreationDate + ExecutablePath)
│   │   │       └── sseHookServer.ts      # Loopback 127.0.0.1:4920 SSE/HTTP hook receiver + bearer auth
│   │   └── demo/
│   │       └── sprintSim.ts              # Deterministic 5-agent zero-key sprint driver (`npm run demo`)
│   ├── preload/
│   │   └── index.ts                      # contextBridge.exposeInMainWorld('bhaaratxa', ...)
│   └── renderer/
│       ├── index.html                    # Strict CSP meta + Obsidian base mount
│       └── src/
│           ├── App.tsx
│           ├── store/
│           │   └── workforceStore.ts     # Zustand store (agents, board, events, drawers, license)
│           ├── studio/                   # Zero Electron imports — shared directly with apps/web-launch
│           │   ├── themes.ts             # Bhaaratxa Modern Tech, Cyber SOC, Minimal List
│           │   ├── officeMap.ts          # 32x20 5-zone tile grid, obstacles, weighted walkability
│           │   ├── pathfinding.ts        # A* binary-heap grid pathfinder + pixel movement budget
│           │   ├── proceduralArt.ts      # Offscreen pixel/isometric tile & avatar synthesizer
│           │   ├── entities.ts           # Avatar state machine, flying task folders, tool bubbles
│           │   └── OfficeCanvas.tsx      # PixiJS v8 / Canvas 2D ticker (30fps cap, visibility pause)
│           └── components/
│               ├── CommandCenter.tsx     # Top bar, theme/floor controls, license status badge
│               ├── HireEmployeeModal.tsx # 12 role templates, avatar customizer, BYOK vs OpenCode
│               ├── KanbanBoard.tsx       # Live board synced with .bhaaratxa/board.json
│               ├── InspectorDrawer.tsx   # Worktree diff + xterm.js/API log + scrollback lock
│               ├── MemoryViewer.tsx      # company.md & agents/<id>/memory.md viewer
│               └── PermissionCard.tsx    # HITL Approve Once / Session / Reject cards
├── apps/
│   └── web-launch/                       # Standalone Vite + React 19 interactive launch site
│       ├── package.json
│       ├── vite.config.ts                # Resolves @studio & @shared directly
│       ├── index.html
│       └── src/
│           ├── App.tsx                   # Playable mini-office hero, toggles, pricing, ?reel=1 mode
│           └── ReelDirector.tsx          # 9:16 aspect-locked choreographed auto-demo controller
├── scripts/
│   └── clean-room-audit.ts               # Automated shingle/token/asset overlap check vs target
└── test/
    ├── bus.test.ts                       # Atomic writes, containment, Git queue, worktree safety
    ├── breaker.test.ts                   # 4-state escalation, hashes, error storms, budget, cooldown
    ├── licensing.test.ts                 # Ed25519 signature verification, fail-closed Starter caps
    ├── pathfinding.test.ts               # A* binary-heap optimality & obstacle avoidance
    ├── openCodeBinary.test.ts            # Win32 POSIX shim filtering, .cmd -> .exe, spaces in path
    ├── orphanReaper.test.ts              # Win32/CIM CreationDate + ExecutablePath & POSIX ps identity proof
    ├── nativeRunner.integration.test.ts  # Mocked HTTPS stream + 8 tools in temp git worktree
    └── sseHook.integration.test.ts       # Real 127.0.0.1:4920 HTTP/SSE loopback + bearer auth
```

---

## 3. Proprietary Workspace Bus (`src/main/bus/`)

The Workspace Bus is the **single source of truth** for sprint coordination, inter-agent mail, persistent memory, and Git history. Agents never mutate shared state concurrently without passing through the Main-process bus mediator.

### 3.1 `.bhaaratxa/` Directory Layout

```text
<projectRoot>/.bhaaratxa/
├── .git/                         # Isolated state-ledger repository (managed solely by GitStateCommitter)
├── board.json                    # Canonical Kanban & dependency ledger (machine source of truth)
├── board.md                      # Deterministic Markdown table regenerated from board.json
├── roster.json                   # Active hired agents, roleId, avatar config, mode, status
├── events.jsonl                  # Append-only structured audit ledger of AgentActivityEvent records
├── memory/
│   └── company.md                # Shared architectural decisions, coding standards, glossary (<= 32 KB)
└── agents/
    └── <agentId>/
        ├── memory.md             # Agent-private working memory & lessons learned (<= 16 KB)
        ├── cursor.json           # Last processed mail ULID, turn timestamp, bound worktree path
        ├── inbox/
        │   ├── <ts>-<ulid>.json  # Pending incoming TaskMail awaiting processing
        │   └── .done/            # Acknowledged/processed TaskMail archive
        └── outbox/
            └── <ts>-<ulid>.json  # Outgoing TaskMail staged prior to bus routing
```

### 3.2 Canonical Bus TypeScript Schemas (`src/shared/busTypes.ts`)

```ts
export type TaskColumn = 'backlog' | 'todo' | 'in_progress' | 'review' | 'blocked' | 'done';

export interface HumanQuestion {
  id: string;
  prompt: string;
  choices?: string[];
  answer?: string;
  resolvedAt?: string;
}

export interface BoardTask {
  id: string;                 // e.g. "BW-101"
  title: string;
  description: string;
  column: TaskColumn;
  priority: 'P0' | 'P1' | 'P2';
  assigneeId: string | null;
  reviewerId: string | null;
  dependsOn: string[];        // Task IDs that must reach 'done' first
  worktreeBranch?: string;    // e.g. "bw/agent-kabir/BW-101"
  worktreePath?: string;
  worktreeRetained?: boolean; // Set true if pre-teardown found dirty/unmerged work
  humanQuestion?: HumanQuestion;
  createdAt: string;          // ISO-8601
  updatedAt: string;          // ISO-8601
}

export interface BoardDocument {
  schemaVersion: 1;
  projectName: string;
  sprintGoal: string;
  revision: number;           // Monotonic optimistic-concurrency counter
  tasks: BoardTask[];
}

export type SpeechAct =
  | 'assign'
  | 'handoff'
  | 'question'
  | 'review_request'
  | 'approve'
  | 'reject'
  | 'status';

export interface TaskMail {
  id: string;                 // ULID
  taskId: string;
  fromAgentId: string;        // Agent ID or "founder"
  toAgentId: string;
  speechAct: SpeechAct;
  subject: string;
  body: string;
  createdAt: string;
}

export interface AgentAvatarConfig {
  skinTone: string;
  hairStyle: 'short' | 'parted' | 'bob' | 'curly' | 'bun' | 'fade';
  hairColor: string;
  outfitStyle: 'hoodie' | 'blazer' | 'turtleneck' | 'vest' | 'utility';
  accentColor: string;
  accessory: 'none' | 'glasses' | 'headset' | 'chai_mug';
}

export interface AgentRosterEntry {
  agentId: string;
  displayName: string;
  roleId: string;
  executionMode: 'native_byok' | 'opencode_pty' | 'demo_scripted';
  provider?: 'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'groq' | 'ollama';
  model?: string;
  avatar: AgentAvatarConfig;
  hiredAt: string;
}

export interface AgentRosterDocument {
  schemaVersion: 1;
  agents: AgentRosterEntry[];
}

export interface PtyProcessIdentity {
  agentId: string;
  pid: number;
  startedAt: string;          // Process CreationDate (Win32/CIM) or POSIX lstart ISO-8601
  executablePath: string;     // Canonical resolved binary path for PID-reuse verification
}

export interface AgentCursor {
  agentId: string;
  lastMailId: string | null;
  lastTurnAt: string | null;
  activeTaskId: string | null;
  activeWorktreePath: string | null;
  ptyIdentity?: PtyProcessIdentity | null;
}
```

- **`.bhaaratxa/board.md` Generation:** Rendered deterministically on every `board.json` mutation as a formatted Markdown sprint summary + status table. It is strictly **write-only derived output** — never parsed back into `board.json`, eliminating dual-source-of-truth drift.
- **Memory Files (`company.md`, `agents/<id>/memory.md`):** Structured UTF-8 Markdown divided into fixed sections (`## Architecture Decisions`, `## Active Constraints`, `## Recent Context`), softly capped at `32 KB` (`company.md`) and `16 KB` (`memory.md`) with oldest-entry compaction when exceeding budget.

### 3.3 Path Containment (`fsContainment.ts`) & Windows-Safe Atomic Writes (`atomicFs.ts`)

1. **Path Containment (`safeResolve(root, relPath)`):**
   - Rejects null bytes (`\0`), UNC network prefixes (`\\` or `//`), and Windows reserved device filenames regardless of extension (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`).
   - Canonicalizes `root` via `fs.realpathSync.native(root)`.
   - Resolves the candidate path and walks every existing ancestor directory with `fs.lstatSync` to verify zero symlinks or NTFS junctions escape `root`.
   - Opens files with `fs.constants.O_NOFOLLOW` where supported by the OS to mitigate TOCTOU symlink swaps.

2. **Windows-Safe Atomic Write (`writeAtomic(targetPath, data)`):**
   - Allocates a temporary file **in the exact same parent directory**:
     `${targetPath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`
     (ensures same NTFS volume so `rename` is atomic and never raises `EXDEV`).
   - Writes UTF-8 bytes, calls `await handle.datasync()` (best-effort durability flush), and closes the file handle before renaming.
   - Calls `await fs.promises.rename(tmpPath, targetPath)` wrapped in a Windows-hardened retry loop: if `EPERM`, `EBUSY`, or `EACCES` occurs (caused by Windows Defender real-time scanning, Windows Search Indexer, or Explorer directory handles), retries up to **6 attempts** with jittered exponential backoff (`20 ms`, `40 ms`, `80 ms`, `160 ms`, `320 ms`, `500 ms`).
   - Always cleans up orphaned `.tmp` files via `unlink` inside a `finally` block.

3. **Corrupt State Quarantine & Git Recovery:**
   - When loading `board.json` or `roster.json`, if `JSON.parse` or Zod schema validation fails:
     1. Atomically quarantine the damaged file to `<name>.corrupt.<epochMs>.json`.
     2. Attempt restoration from the last known good state via `git show HEAD:<relPath>`.
     3. Validate the restored payload; if unavailable (e.g., fresh repo), initialize a clean schema and emit a `bus:corruptRecovered` event to the UI and audit log.

### 3.4 Single-Writer `GitStateCommitter` & `WorktreeManager`

#### `GitStateCommitter` (`src/main/bus/gitCommitter.ts`)
- **Single-Writer Serialization:** Neither agents nor UI components ever execute `git add`/`git commit` inside `.bhaaratxa/`. Every bus mutation calls `committer.requestCommit(reason, paths)`.
- **750 ms Coalesce Window:** Rapid mutations (e.g., task status change + `board.md` regen + mail delivery) enqueue onto a single FIFO promise chain and coalesce for **750 ms** (bounded by a **3000 ms** max-wait ceiling) into one clean commit.
- **Process Hardening:**
  - Checks `git status --porcelain`; resolves immediately as a no-op if clean.
  - Spawns `git` with `shell: false`, `env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }`, and a strict **15,000 ms** execution timeout.
  - On timeout or application shutdown, kills the entire Windows process tree (`taskkill /PID <pid> /T /F` on `win32`; `SIGKILL` process group on POSIX).
- **Stale `.git/index.lock` Recovery:**
  - If `git` fails with `Unable to create '...index.lock': File exists`:
    - Inspects `stat('.bhaaratxa/.git/index.lock').mtimeMs`.
    - If age `< 30,000 ms`, waits and retries up to 4 times (`250 ms * attempt`).
    - If age `>= 30,000 ms` and `GitStateCommitter` holds no active `git.exe` child handle, unlinks the stale `index.lock`, logs the recovery in `events.jsonl`, and retries once.
- **Maintenance:** Executes `git gc --auto` asynchronously only once every 50 commits when the commit queue is idle.

#### `WorktreeManager` (`src/main/bus/worktreeManager.ts`)
- **Outer-Repo Exclusion Registration:** During workspace initialization, `WorkspaceBus` idempotently appends `.bhaaratxa/` and `.bhaaratxa-worktrees/` to the target project's local `.git/info/exclude`, preventing untracked state noise in the outer user repository without modifying committed `.gitignore` files.
- **Creation & Shared Dependency Linking:** Before transitioning a coding task to `in_progress`, `WorktreeManager.ensureWorktree(agentId, taskId, baseBranch)` runs `git worktree add -b bw/<agentId>/<taskId> <projectRoot>/.bhaaratxa-worktrees/<agentId>-<taskId> <baseBranch>`, and optionally links shared root `node_modules` as an NTFS junction (or symlink on POSIX) tracked as a managed link so agents can execute builds/tests immediately.
- **Runner Isolation:** Both `NativeApiRunner` and `OpenCodePtyRunner` receive this worktree directory as their `cwd` and `fsContainment` root, allowing multiple engineering agents to edit code concurrently on separate branches with zero working-tree collisions.
- **Pre-Teardown Dirty & Unmerged Safety Check:**
  - Prior to inspecting working-tree cleanliness or calling `git worktree remove`, `WorktreeManager` **first unlinks any managed `node_modules` junction/symlink** so linked dependencies never trigger false dirty status or suffer recursive deletion during `git worktree remove`.
  - Next, `WorktreeManager` inspects both `git status --porcelain` (uncommitted/untracked edits) and `git rev-list --count <baseBranch>..HEAD` (unmerged commits).
  - If uncommitted files exist, unmerged commits remain, **or** either Git inspection command fails, `WorktreeManager` **refuses teardown**, re-links the managed `node_modules` junction so the preserved workspace remains runnable, leaves the worktree on disk, and sets `worktreeRetained: true` on the `BoardTask` so no agent output is ever silently destroyed.

### 3.5 4-State `CircuitBreaker` (`src/main/bus/circuitBreaker.ts`)

```text
  healthy ──(trip)──▶ steering ──(trip)──▶ constrained ──(trip + hardStop)──▶ stopped
     ▲                   │                     │                                 │
     └──(healthy beat)───┴───(healthy beat)────┴──(explicit user reset only)─────┘
```

| Guardrail | Detection Rule | Escalation Action |
|---|---|---|
| **Repeat-Tool Loop** | Computes `SHA-256("${toolName}::${canonicalJson(input).slice(0, 4096)}")`. `>= 4` consecutive identical hashes (`steering`); `>= 6` (`constrained`). | Injects loop-break directive in `steering`; blocks the repeating tool name in `constrained`. |
| **Error Storm** | `>= 4` consecutive tool failures or provider 4xx/5xx errors without an intervening successful non-error step. | Transitions up 1 state; pauses automated retries at `constrained`/`stopped`. |
| **Token & USD Caps** | Per-agent session budget: default `1,500,000` work tokens (excluding cache reads) or configurable USD cap (default `$5.00`). Workspace daily cap: default `$25.00`. | Emits warning at `85%`; transitions to `constrained` at `100%` and `stopped` if exceeded on next turn. |
| **No-Progress Velocity** | `>= 5` consecutive LLM turns producing output tokens with zero file edits, zero `board.json` updates, zero `send_task_mail` calls, and zero distinct successful tools. | Trips to `steering` with mandatory progress/clarification prompt; escalates on continued stall. |

- **Hysteresis & Cooldown:** Escalates at most 1 level per evaluation beat; de-escalates 1 level (`constrained -> steering -> healthy`) per verified productive beat; enforces a **15-second** cooldown between identical steering injections. Reaching `stopped` halts the runner and requires an explicit **"Resume / Reset Breaker"** command from the user.

---

## 4. Dual Execution Engine (`src/main/runtime/`)

### 4.1 `UnifiedAgentRuntime` & Canonical `AgentActivityEvent` (`src/shared/events.ts`)

`UnifiedAgentRuntime` manages all hired employees via a `Map<agentId, RunnerSession>`, routing turns to `NativeApiRunner` (`native_byok`), `OpenCodePtyRunner` (`opencode_pty`), or `DemoScriptedRunner` (`demo_scripted`). Every runner emits events normalized into the canonical `AgentActivityEvent` union:

```ts
export type ExecutionMode = 'native_byok' | 'opencode_pty' | 'demo_scripted';
export type GuardTier =
  | 'healthy'
  | 'steering'
  | 'constrained'
  | 'stopped';

export type AgentActivityEvent =
  | {
      type: 'agent.lifecycle';
      ts: string;
      agentId: string;
      mode: ExecutionMode;
      state: 'spawning' | 'idle' | 'working' | 'waiting_approval' | 'blocked' | 'stopped' | 'error';
      detail?: string;
    }
  | { type: 'agent.thought'; ts: string; agentId: string; text: string; streaming: boolean }
  | { type: 'tool.started'; ts: string; agentId: string; callId: string; toolName: string; summary: string }
  | {
      type: 'tool.finished';
      ts: string;
      agentId: string;
      callId: string;
      toolName: string;
      ok: boolean;
      durationMs: number;
      summary: string;
    }
  | { type: 'mail.sent'; ts: string; fromAgentId: string; toAgentId: string; taskId: string; speechAct: SpeechAct }
  | {
      type: 'permission.requested';
      ts: string;
      agentId: string;
      requestId: string;
      action: 'run_shell' | 'destructive_write' | 'external_network' | 'budget_override';
      preview: string;
      cwd: string;
    }
  | {
      type: 'permission.resolved';
      ts: string;
      agentId: string;
      requestId: string;
      decision: 'approve_once' | 'approve_session' | 'reject';
      reason?: string;
    }
  | {
      type: 'telemetry.usage';
      ts: string;
      agentId: string;
      provider: string;
      model: string;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      estimatedUsd: number;
    }
  | { type: 'pty.output'; ts: string; agentId: string; chunk: string }
  | { type: 'breaker.transition'; ts: string; agentId: string; from: GuardTier; to: GuardTier; reason: string };
```

All `permission.requested` events suspend execution inside `ApprovalGate` (`src/main/runtime/approvalGate.ts`), an asynchronous promise registry keyed by `requestId` that resolves only when the user submits `approve_once`, `approve_session`, or `reject` via IPC (or auto-resolves in `--headless` demo mode).

### 4.2 Mode A — `NativeApiRunner` (`src/main/runtime/native/`)

`NativeApiRunner` runs an HTTPS streaming tool-calling loop directly from the Main process inside the agent's isolated `git worktree` without spawning an external CLI agent.

#### 8 Sandboxed Worktree & Bus Tools (`toolExecutor.ts`)
1. `read_file({ path, startLine?, endLine? })` — `fsContainment` scoped to the agent's `git worktree` (plus read-only access to `.bhaaratxa/memory/` and `.bhaaratxa/board.json`).
2. `write_file({ path, content })` — `writeAtomic` scoped strictly inside the agent's `git worktree`.
3. `edit_file({ path, target, replacement })` — deterministic exact-match replacement inside the worktree.
4. `list_dir({ path?, depth? })` — bounded directory listing excluding `.git` and `node_modules`.
5. `search_code({ query, glob? })` — regex/ripgrep search inside the worktree, capped at 100 matches.
6. `run_shell({ command, timeoutMs? })` — gated by `ApprovalGate`; runs inside worktree `cwd` with `shell: true` (preserving developer toolchain `PATH`) while **scrubbing sensitive parent environment variables** (stripping all `BHAARATXA_*_KEY` / vault credentials, `BHAARATXA_HOOK_TOKEN`, and provider secrets from child `env`). `approve_session` grants are **scoped to a normalized executable + command prefix** (e.g., `npm test`, `vitest`, `tsc`) rather than blanket arbitrary shell execution; stdout/stderr are capped at 64 KB, with `taskkill /PID <pid> /T /F` (Windows) / process-group kill (POSIX) on timeout or abort.
7. `send_task_mail({ toAgentId, taskId, speechAct, subject, body })` — routes a `TaskMail` message via `WorkspaceBus`, waking idle recipient agents and triggering flying task-folder animations in the UI.
8. `update_memory({ scope: 'agent' | 'company', section, content })` — mediated update through `WorkspaceBus` + `GitStateCommitter`.

#### `ProviderAdapter` Contracts & SSRF Hardening (`src/main/runtime/native/providers/`)

```ts
export interface ProviderTurnRequest {
  model: string;
  systemPrompt: string;
  messages: Array<{ role: 'user' | 'assistant' | 'tool'; content: string; toolCallId?: string; toolName?: string }>;
  tools: Array<{ name: string; description: string; jsonSchema: Record<string, unknown> }>;
  maxTokens?: number;
  temperature?: number;
}

export interface ProviderStreamChunk {
  textDelta?: string;
  toolCalls?: Array<{ id: string; name: string; argumentsJson: string }>;
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number };
  finishReason?: 'stop' | 'tool_calls' | 'length' | 'error';
}

export interface ProviderAdapter {
  readonly id: 'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'groq' | 'ollama';
  streamTurn(req: ProviderTurnRequest, apiKey: string | null, signal: AbortSignal): AsyncIterable<ProviderStreamChunk>;
}
```

- **Gemini (`gemini.ts`):** Targets `https://generativelanguage.googleapis.com/v1beta/models/<model>:streamGenerateContent?alt=sse` (defaulting to `gemini-2.5-flash` / `gemini-3.8-flash`). Passes the API key strictly in the `x-goog-api-key` HTTP header — **never** in the URL query string — so credentials cannot leak into proxy logs or stack traces.
- **OpenAI / OpenRouter / Groq (`openaiCompat.ts`):** Connects to `/v1/chat/completions` (`stream: true`, `stream_options: { include_usage: true }`) enforced against a strict HTTPS hostname allowlist (`api.openai.com`, `openrouter.ai`, `api.groq.com`).
- **Anthropic (`anthropic.ts`):** Connects to `https://api.anthropic.com/v1/messages` (`anthropic-version: 2023-06-01`) parsing `content_block_delta` and `message_delta` SSE frames.
- **Ollama (`ollama.ts`):** Defaults strictly to loopback `http://127.0.0.1:11434/api/chat` to prevent SSRF attacks against cloud metadata or internal corporate networks. Any non-loopback endpoint requires an explicit user settings opt-in and blocks link-local (`169.254.0.0/16`) / metadata IPs.

#### Write-Only Electron `safeStorage` Key Vault (`src/main/security/keyVault.ts`)
- Encrypts each provider key using Electron `safeStorage.encryptString(apiKey)` (Windows DPAPI under the hood) and persists `{ [providerId]: base64Ciphertext }` to `app.getPath('userData')/bhaaratxa-keys.vault.json` via `writeAtomic`.
- **Write-Only IPC Contract:**
  - `secrets:setKey({ provider, apiKey })` → encrypts & stores.
  - `secrets:listConfigured()` → returns `{ provider, maskedLast4, isEncrypted }[]` only.
  - `secrets:clearKey(provider)` → deletes key.
  - **Zero IPC channels ever return a plaintext API key to preload or renderer.** Keys are decrypted transiently in Main-process memory immediately prior to issuing the outbound HTTPS request.

### 4.3 Mode B — `OpenCodePtyRunner` (`src/main/runtime/pty/`)

#### Windows-Hardened Binary & Shim Resolution (`openCodeBinary.ts`)
Host inspection on Windows (`where.exe opencode`) revealed that npm/WinGet installs emit **three** sibling artifacts in the same directory: an extensionless POSIX `#!/bin/sh` script (`opencode`), a batch wrapper (`opencode.cmd`), and a PowerShell shim (`opencode.ps1`), with `where.exe` returning the extensionless POSIX shim **first**. Passing that extensionless script directly to `node-pty` fails under Windows `CreateProcess`/ConPTY.

`resolveOpenCodeBinary()` enforces the following deterministic resolution pipeline:
1. Execute `where.exe opencode` (`win32`) or `which -a opencode` (POSIX) via `execFile` (`shell: false`, 3 s timeout), supplemented by standard fallback directories (`%APPDATA%\npm`, WinGet Node directory, `%USERPROFILE%\.opencode\bin`).
2. On `win32`:
   - **Discard extensionless candidates** lacking `.exe`, `.cmd`, `.bat`, or `.ps1` extensions (eliminating POSIX `#!/bin/sh` shims).
   - **Prefer `.exe` directly** if present.
   - **Parse `.cmd` / `.bat` shims** for direct native `.exe` targets (e.g., `"%dp0%\node_modules\@opencode\cli\bin\opencode.exe"`); if the resolved `.exe` exists on disk, spawn that `.exe` directly via `node-pty` for clean ConPTY signal handling and zero intermediate `cmd.exe` overhead.
   - **Fallback `.cmd` / `.bat` wrapper:** If no direct `.exe` is extracted, spawn via `process.env.COMSPEC || 'cmd.exe'` with `['/d', '/s', '/c', quoteWin32Arg(shimPath), ...args]` so spaces in installation or user-profile paths execute safely.
   - **Fallback `.ps1` wrapper:** Spawn via `powershell.exe` with `['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', shimPath, ...args]`.

#### Background Buffer Pre-Warm & Coalesced Streaming (`openCodePtyRunner.ts`)
- During Main-process startup (when Mode B is available), `OpenCodePtyRunner.prewarm()` runs `resolveOpenCodeBinary()` asynchronously in the background, optionally invokes `<binary> --version` once to warm OS/Defender filesystem caches, and pre-allocates a **256 KB ring buffer** per active terminal slot.
- High-throughput ConPTY data chunks are coalesced in memory and flushed over IPC to the renderer every **16 ms** or **64 KB** (whichever comes first), keeping React and `@xterm/xterm` responsive during noisy builds or test runs.

#### Auto-Wired Loopback SSE Hook Receiver (`127.0.0.1:4920`, `sseHookServer.ts`)
- Binds `http.createServer` strictly to `127.0.0.1` on default port **`4920`** (falling back to ephemeral port `:0` if a second instance holds `4920`).
- Generates a per-session 256-bit CSPRNG token (`crypto.randomBytes(32).toString('hex')`) injected into the PTY child environment:
  - `BHAARATXA_HOOK_URL=http://127.0.0.1:<port>/hooks/event`
  - `BHAARATXA_HOOK_TOKEN=<token>`
  - `BHAARATXA_AGENT_ID=<agentId>`
  - `BHAARATXA_WORKTREE=<worktreePath>`
- Enforces:
  1. `Authorization: Bearer <token>` verified via constant-time `crypto.timingSafeEqual`.
  2. Strict `1 MB` maximum request body limit (`413 Payload Too Large` on overflow).
  3. Zod schema validation on incoming JSON hook payloads (`session.start`, `tool.before`, `tool.after`, `permission.ask`, `session.idle`, `session.error`, `session.end`).
  4. Translation into canonical `AgentActivityEvent` records broadcast to `UnifiedAgentRuntime` and diagnostics subscribers on `GET /hooks/stream`.
  5. Blocking HTTP long-poll on `POST /hooks/event` for `permission.ask`, holding the response open until `ApprovalGate` returns the user's `approve_once` / `approve_session` / `reject` decision.

#### Main-Process Inbox Wake Scheduler & `inbox/.done/` Delivery Proof
- Because Chromium throttles renderer timers when minimized/occluded, the Main process (`UnifiedAgentRuntime` + `OpenCodePtyRunner`) drives idle Mode B wake scheduling directly:
  - **Suppression Guards:** Suppresses wakes during the `35,000 ms` boot grace window, `60,000 ms` per-agent cooldown, `300,000 ms` post-HITL re-arm window, whenever an unresolved `HumanQuestion` or `permission.requested` pause is active, or when `paused`/`halted`. Fires on `12,000 ms` PTY quiescence (or bypasses silence after `90,000 ms` mail stall with zero turn progress).
  - **Delivery-Proof Archival:** Pending `agents/<agentId>/inbox/<ts>-<ulid>.json` files remain staged until `sseHookServer` observes concrete execution proof (`tool.before` prompt consumption or `session.idle` turn completion matching the dispatched turn). Only upon verified consumption does `WorkspaceBus` atomically move the file to `inbox/.done/`; unconfirmed or dropped wakes transition to a diagnostic `doubt`/`dropped` state surfaced to the user without destructive auto-reprint loops.

#### Startup Orphan Process Reaper (`src/main/runtime/pty/orphanReaper.ts`)
- Approximately `1,500 ms` after spawning a Mode B `opencode` ConPTY child (allowing CLI shim `exec` handoff to settle), `OpenCodePtyRunner` persists `{ agentId, pid, startedAt, executablePath }` into `agents/<agentId>/cursor.json` (`ptyIdentity`) via `writeAtomic`, clearing it upon graceful exit.
- On Electron Main-process startup (before launching new runners or cleaning worktrees), `orphanReaper.ts` scans all persisted `ptyIdentity` records and **never terminates by raw PID alone** (preventing PID-reuse collateral kills):
  - **Windows (`win32`):** Executes a bounded (`2,000 ms` timeout, `shell: false`) Win32/CIM process lookup (`Get-CimInstance Win32_Process -Filter "ProcessId=<pid>"` / native Win32 handle query) to extract live `CreationDate` and `ExecutablePath`. Only if **both** creation timestamp (`startedAt`) and normalized `ExecutablePath` match the persisted `ptyIdentity` does it run `taskkill /PID <pid> /T /F`; mismatches clear the stale record safely.
  - **POSIX:** Probes `ps -o pid=,lstart=,comm= -p <pid>` (`2,000 ms` timeout) and sends `SIGTERM` → grace period → `SIGKILL` only on verified start-time + binary match.

---

## 5. Original 2D Procedural Virtual Office & Command Center UI (`src/renderer/`)

### 5.1 100% Procedural PixiJS v8 / Canvas 2D Engine (`src/renderer/src/studio/`)

To guarantee zero external asset licensing risk and zero visual overlap with reference software, the virtual office contains **zero external PNG/JSON sprite sheets**. All floor tiles, architectural walls, furniture, hardware racks, chai station props, tool badges, and character animations are synthesized programmatically onto offscreen HTML5 canvases at boot and uploaded as PixiJS v8 textures (WebGL2 with automatic Canvas 2D fallback) using strictly static shaders/Canvas2D geometry with zero `eval`/`new Function` codegen so Electron's strict `script-src 'self'` CSP holds without exceptions.

- **Procedural Avatar Synthesizer (`proceduralArt.ts`):** Deterministically renders a 4-direction (`N`, `S`, `E`, `W`) walk cycle, seated typing animation, document-review pose, and lounge resting pose from each employee's `AgentAvatarConfig` (`skinTone`, `hairStyle`, `hairColor`, `outfitStyle`, `accentColor`, `accessory`).

### 5.2 5 Original Bhaaratxa Office Zones (`32 × 20` Tile Grid, `32 px` Base Tile)

| Zone | Grid Region | Purpose & Procedural Props |
|---|---|---|
| **1. Command Suite** | Top-Left | Orchestrator oak/obsidian executive desk, wall sprint telemetry display, huddle table. |
| **2. Engineering Pods** | Center | 2×3 ergonomic dual-monitor workstations with subtle animated code-line glow. |
| **3. QA Test Lab** | Top-Right | Device test rack, CI pipeline status beacon (emerald/amber/crimson), verification benches. |
| **4. Security & Review Desk** | Bottom-Right | AppSec audit terminal, compliance ledger display, approval-gate status lamp. |
| **5. Chai & Arcade Break Lounge** | Bottom-Left | Brass chai station, low lounge sofa, retro arcade cabinet, ideation whiteboard. |

### 5.3 3 Switchable Visual Themes (`themes.ts`)

1. **Bhaaratxa Modern Tech (Default):** Deep obsidian `#0A0A0A` surfaces, razor-sharp `1px rgba(255,255,255,0.08)` borders, cool slate architectural grid, muted amber & emerald telemetry highlights.
2. **Cyber SOC:** `#060B14` deep navy-black floor, high-contrast cyan/teal grid lines, crisp security status indicators.
3. **Minimal List:** Automatically pauses the PixiJS rendering ticker (`floorPause`) for near-zero GPU/battery consumption and renders an ultra-clean Linear-style live agent status table + mail timeline.

### 5.4 A* Binary-Heap Pathfinding & Deterministic Simulation (`pathfinding.ts`, `entities.ts`, `OfficeCanvas.tsx`)

- **A* Pathfinder (`pathfinding.ts`):** Uses a **binary min-heap open set** over the `32 × 20` tile grid with octile/Manhattan heuristic `h(n)` and weighted tile traversal costs:
  - `1.0` — standard corridors and walkways
  - `1.5` — lounge rug / decorative floor zones
  - `Infinity` — structural walls, desks, equipment racks, and dynamically occupied chairs
  - Collinear waypoint smoothing yields crisp, natural walking trajectories.
- **Ticker & Power Discipline (`OfficeCanvas.tsx`):**
  - Frame-rate-independent avatar displacement: `speedPxPerSec * Math.min(dt, 0.05)`.
  - Render loop capped at **30 FPS** (`ticker.maxFPS = 30`).
  - **Auto-pauses** whenever `document.hidden` is true, when **Minimal List** theme is active, or when a full-screen inspector covers the canvas.
- **Zero-LLM-Token Visual Sub-Loops (`entities.ts`):**
  - *Flying Task-Folder Handoffs:* `mail.sent` spawns a parabolic quadratic-Bezier folder sprite traveling from sender desk to recipient desk, tinted by `speechAct` (`assign` = cobalt, `question` = amber, `approve` = emerald, `reject` = crimson).
  - *Live Tool-Icon Bubbles:* `tool.started` / `tool.finished` surface compact procedural icon badges (`file`, `edit`, `terminal`, `search`, `mail`, `shield`) directly above the working avatar.
  - *Day/Night Monitor Glow:* Ambient lighting tint and workstation monitor bloom interpolate smoothly based on local time (or manual Day/Night override).
  - *Chai & Arcade Idle Loop:* Idle agents alternate between brief desk rest and A* walks to the Chai & Arcade Break Lounge without emitting any LLM requests.

### 5.5 Command Center UI Components (`src/renderer/src/components/`)

- **12 Original Engineering Role Templates (`src/shared/roles.ts`):**
  1. Engineering Lead / Orchestrator *(default persona: Arjun Mehta)*
  2. Staff Frontend Architect *(Priya Nair)*
  3. Backend & API Systems Engineer *(Kabir Sharma)*
  4. Security & AppSec Auditor *(Vikram Rao)*
  5. QA & Test Automation Engineer *(Ananya Iyer)*
  6. AI/ML Agentic Tooling Engineer *(Meera Krishnan)*
  7. DevOps & Release SRE *(Rohan Deshmukh)*
  8. Systems & Performance Engineer *(Kenji Takahashi)*
  9. Data & Telemetry Engineer *(Tariq Al-Mansoor)*
  10. Product & Spec Analyst *(Nandini Kulkarni)*
  11. Integrations & SDK Engineer *(Sofia Alvarez)*
  12. UX & Accessibility Engineer *(Maya Lin)*
- **`HireEmployeeModal.tsx`:** Lets users pick from the 12 role templates, customize avatar traits, and choose per-employee execution mode (**BYOK Native API** with provider/model selector vs. **Free OpenCode CLI**).
- **`KanbanBoard.tsx`:** Live reactive board synced to `.bhaaratxa/board.json`, showing `dependsOn` blockers, priority tags, assigned avatar pills, `worktreeBranch` badges, and quick task creation/reassignment.
- **`InspectorDrawer.tsx`:** Slide-over inspection drawer with:
  - *Diff Tab:* Live unified Git worktree diff (`git diff <base>..HEAD` + working tree changes).
  - *Terminal / API Stream Tab:* Renders `@xterm/xterm` for Mode B (`pty.output`) or structured thought/tool-waterfall cards for Mode A.
  - *Scrollback Lock:* Tracks `viewportScrollTop + clientHeight >= scrollHeight - 8`; manual scroll-up locks viewport position so incoming output never jumps the reader's view, displaying a `"Jump to Live ↓"` pill.
- **`MemoryViewer.tsx`:** Reads `.bhaaratxa/memory/company.md` and the active agent's `memory.md` alongside last Git commit metadata.
- **`PermissionCard.tsx`:** Surfaces `permission.requested` cards showing exact command/path preview, target worktree `cwd`, scoped executable/command-prefix badge (with explicit session-scope blast-radius warning on **Approve for Session**), and **Approve Once**, **Approve for Session**, or **Reject (with reason)** actions routed to `ApprovalGate`.

### 5.6 Electron Security Hardening (`src/main/index.ts`, `navigationGuard.ts`, `src/preload/index.ts`)

- `BrowserWindow` enforces:
  - `contextIsolation: true`
  - `sandbox: true`
  - `nodeIntegration: false`
  - `webSecurity: true`
  - `allowRunningInsecureContent: false`
- **Strict CSP:** `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`.
- **`navigationGuard.ts`:** Denies all `setWindowOpenHandler` popups, blocks `will-navigate` to any origin outside the local app bundle, and restricts `shell.openExternal` strictly to validated `https://` URLs.
- **Typed Preload (`src/preload/index.ts`):** Exposes `window.bhaaratxa` via `contextBridge.exposeInMainWorld` with explicit typed `invoke` and filtered subscription methods — never exposing `ipcRenderer`, `fs`, `path`, or `child_process`.

---

## 6. Commercial License Tier Gate (`src/shared/licensing.ts`)

### 6.1 Architectural Decision: Hybrid Offline-First Ed25519 Signed License Envelope + Optional Online Lease Refresh

| Option Evaluated | Offline / Air-Gapped Support | Tamper Resistance | Cloud Feature Gating (`24x7 Webhooks`, `Live Share`) | Verdict |
|---|---|---|---|---|
| 1. Pure Online SaaS Check | Fails offline | High | High | Rejected — breaks local-first desktop & zero-backend `web-launch` |
| 2. Unsigned / Obfuscated Local Key | Works offline | Low (easily patched) | None | Rejected — trivial bypass |
| **3. Hybrid Ed25519 Envelope + Optional Online Lease** | **100% offline capable** | **Cryptographic (Ed25519 public key)** | **Supported via optional 14-day lease refresh** | **Selected** |

**Rationale:**
1. **Zero-Friction Local-First Desktop & Web Demo:** Embedding Bhaaratxa's Ed25519 public verifying key inside `src/shared/licensing.ts` (using `@noble/ed25519` pure isomorphic ESM — zero `node:*` built-in imports, WebCrypto-compatible) lets desktop installations and `apps/web-launch/` validate license envelopes deterministically without mandatory network roundtrips (`Integrity mode: demo`).
2. **Cryptographic Integrity & Fail-Closed Defaults:** Forging a Pro/Agency envelope is computationally infeasible without Bhaaratxa's offline private signing key. Missing, malformed, expired, or signature-invalid envelopes **always fail closed to `starter`**.
3. **Clean Cloud Lease Extension:** Pro/Agency cloud-connected capabilities (`scheduledWebhooks24x7`, `clientLiveShareLink`) optionally check a short-lived signed online lease (cached up to 14 days in `safeStorage`) when cloud sync is enabled, without blocking local desktop engineering if the user is temporarily offline.

### 6.2 TypeScript Contract (`src/shared/licensing.ts`)

```ts
export type LicenseTier = 'starter' | 'pro' | 'agency';

export interface TierCapabilities {
  tier: LicenseTier;
  maxAgents: number;                  // starter: 3, pro/agency: Number.POSITIVE_INFINITY
  freeOpenCode: boolean;              // true across all tiers
  byokNativeApi: boolean;             // true across all tiers
  multiProjectFloors: boolean;        // starter: false, pro/agency: true
  scheduledWebhooks24x7: boolean;     // starter: false, pro/agency: true
  floatingCaptureCompanion: boolean;  // starter: false, pro/agency: true
  clientLiveShareLink: boolean;       // starter: false, pro/agency: true
}

export const TIER_MATRIX: Record<LicenseTier, TierCapabilities> = {
  starter: {
    tier: 'starter',
    maxAgents: 3,
    freeOpenCode: true,
    byokNativeApi: true,
    multiProjectFloors: false,
    scheduledWebhooks24x7: false,
    floatingCaptureCompanion: false,
    clientLiveShareLink: false,
  },
  pro: {
    tier: 'pro',
    maxAgents: Number.POSITIVE_INFINITY,
    freeOpenCode: true,
    byokNativeApi: true,
    multiProjectFloors: true,
    scheduledWebhooks24x7: true,
    floatingCaptureCompanion: true,
    clientLiveShareLink: true,
  },
  agency: {
    tier: 'agency',
    maxAgents: Number.POSITIVE_INFINITY,
    freeOpenCode: true,
    byokNativeApi: true,
    multiProjectFloors: true,
    scheduledWebhooks24x7: true,
    floatingCaptureCompanion: true,
    clientLiveShareLink: true,
  },
};

export interface SignedLicenseEnvelope {
  v: 1;
  licenseId: string;
  tier: LicenseTier;
  customerEmailHash: string;          // SHA-256 hex (privacy-preserving)
  issuedAt: string;                   // ISO-8601
  expiresAt: string | null;           // null for perpetual offline or ISO-8601 expiry
  leaseRequiredAfter?: string;        // Optional online lease deadline for cloud features
  signatureB64: string;               // Ed25519 signature over canonical sorted JSON payload
}

export interface LicenseValidationResult {
  valid: boolean;
  tier: LicenseTier;
  capabilities: TierCapabilities;
  reason?: 'none' | 'invalid_signature' | 'expired' | 'malformed' | 'lease_stale';
}
```

### 6.3 Main-Process Enforcement Boundaries
License checks are **always enforced in the Electron Main process** (never merely hidden in renderer CSS/JSX):
- `UnifiedAgentRuntime.hireAgent()`: Rejects hiring a 4th active employee when `activeCount >= capabilities.maxAgents`, returning a typed `LICENSE_AGENT_LIMIT` error that triggers the in-app upgrade modal.
- Multi-project workspace floor switching, 24×7 scheduled webhook triggers, floating screen-capture companion window creation, and read-only client live-share link generation each assert `capabilities.<flag> === true` at the Main-process handler boundary.

---

## 7. Viral Launch Site (`apps/web-launch/`), Zero-Key `npm run demo`, & Windows Packaging

### 7.1 Standalone Interactive Launch Site (`apps/web-launch/`)
- Built as an independent Vite + React 19 application that imports `src/renderer/src/studio/*` and `src/shared/*` directly via `@studio` and `@shared` TypeScript path aliases with **zero Electron or Node runtime dependencies**.
- **Core Sections:**
  1. **Playable Mini-Office Hero:** Interactive 5-zone procedural office where visitors click agents, dispatch a simulated feature sprint, watch A* walking + flying task-folder handoffs, and toggle between **BYOK Native API** and **Free OpenCode**.
  2. **Role & Theme Switcher:** Live switch across `Bhaaratxa Modern Tech`, `Cyber SOC`, and `Minimal List`, plus interactive inspection of all 12 role templates from `src/shared/roles.ts`.
  3. **Feature & Pricing Matrix:** Rendered directly from `TIER_MATRIX` (`src/shared/licensing.ts`), guaranteeing UI pricing tables never drift from runtime capability enforcement.
  4. **`?reel=1` 9:16 Auto-Demo Mode:** When `new URLSearchParams(window.location.search).get('reel') === '1'`, `ReelDirector.tsx` locks the viewport to a centered `9:16` frame (`aspect-ratio: 9 / 16`), hides navigation/scroll chrome, and runs a choreographed 25-second scripted sequence (camera pans across zones, flying task folders, permission card resolution, QA beacon transition) optimized for vertical launch reels.

### 7.2 Deterministic Zero-Key Sprint Simulation (`npm run demo`)
`src/main/demo/sprintSim.ts` enables immediate, API-key-free evaluation of the full backend bus and visual simulation:
- Initializes an isolated temporary project directory (cleaned automatically on exit unless `--keep-workspace` is passed).
- Instantiates the real `WorkspaceBus`, `GitStateCommitter`, `CircuitBreaker`, `ApprovalGate`, and `UnifiedAgentRuntime` using `DemoScriptedRunner` across 5 original employees (`Arjun`, `Priya`, `Kabir`, `Ananya`, `Vikram`).
- Executes a deterministic 12-step sprint:
  1. Founder submits a sprint goal → Arjun (`Command Suite`) decomposes it into 3 tasks in `.bhaaratxa/board.json`.
  2. Priya & Kabir walk to `Engineering Pods`, acquire isolated worktrees, write sample deliverables, and emit `send_task_mail` (`handoff` / `review_request`).
  3. Kabir triggers a `permission.requested` (`run_shell`) card; CLI `npm run demo` defaults to `--headless` mode (logging and auto-approving the scripted check cleanly), whereas Desktop GUI / `--interactive` pauses at `PermissionCard.tsx` for user click.
  4. Ananya executes verification in `QA Test Lab`; Vikram completes AppSec sign-off in `Security & Review Desk`.
  5. All tasks reach `done`, `board.md` and `memory/company.md` commit cleanly through `GitStateCommitter`, and the process exits `0`.

### 7.3 Windows Packaging (`electron-builder.yml` & `npm run dist:win`)
- **`appId`:** `com.bhaaratxa.workforce`
- **`productName`:** `Bhaaratxa Workforce`
- **`copyright`:** `Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.`
- **ASAR & Native Unpack:** `asar: true` with `asarUnpack: ["**/node_modules/node-pty/**"]` so `pty.node`, `conpty.node`, and `OpenConsole.exe` execute directly from disk outside the ASAR archive.
- **Native Rebuild:** `npmRebuild: true` ensures `node-pty` matches the packaged Electron `NODE_MODULE_VERSION`.
- **Installer Target:** Windows `x64` NSIS (`requestedExecutionLevel: "asInvoker"`, `oneClick: false`, `allowToChangeInstallationDirectory: true`, `createDesktopShortcut: true`), emitting the `.exe` installer under `release/`.

---

## 8. Phase 2–6 Implementation & Verification Plan

Implementation proceeds strictly sequentially after user sign-off on Phase 1 deliverables (`docs/REA_EVIDENCE_SPEC.md` and `docs/BHAARATXA_ARCHITECTURE.md`).

### 8.1 Phase Breakdown

| Phase | Deliverables & Exact Files | Dependencies | User-Review Checkpoint |
|---|---|---|---|
| **Phase 2: Workspace Bus, Breaker & Licensing** | `package.json` deps (`typescript`, `vitest`, `zod`, `@noble/ed25519`), `tsconfig*.json`, `src/shared/{busTypes,events,roles,licensing,ipc}.ts`, `src/main/security/fsContainment.ts`, `src/main/bus/{atomicFs,workspaceBus,gitCommitter,worktreeManager,circuitBreaker}.ts`, `test/{bus,breaker,licensing}.test.ts` | Phase 1 approved | Review Bus schemas, Git worktree safety, Breaker ladder, and pure-ESM `@noble/ed25519` Licensing tests passing. |
| **Phase 3: Dual Execution Engine & Electron Security** | `electron.vite.config.ts`, `src/main/index.ts`, `src/preload/index.ts`, `src/main/security/{navigationGuard,keyVault}.ts`, `src/main/runtime/{unifiedRuntime,approvalGate}.ts`, `src/main/runtime/native/{nativeApiRunner,toolExecutor,providers/*}.ts`, `src/main/runtime/pty/{openCodeBinary,openCodePtyRunner,orphanReaper,sseHookServer}.ts`, `test/{openCodeBinary.test,orphanReaper.test,nativeRunner.integration.test,sseHook.integration.test}.ts` | Phase 2 | Review Mode A mocked streaming loop, Mode B Win32 shim + Win32/CIM orphan reaper, and `127.0.0.1:4920` SSE loopback tests. |
| **Phase 4: Procedural Virtual Office & Command Center UI** | `src/renderer/index.html`, `src/renderer/src/App.tsx`, `src/renderer/src/store/workforceStore.ts`, `src/renderer/src/studio/{themes,officeMap,pathfinding,proceduralArt,entities,OfficeCanvas}.tsx`, `src/renderer/src/components/{CommandCenter,HireEmployeeModal,KanbanBoard,InspectorDrawer,MemoryViewer,PermissionCard}.tsx`, `test/pathfinding.test.ts` | Phase 3 | Visual & functional review of 5 zones, 3 themes, A* walking, flying folders, scrollback lock, and permission cards. |
| **Phase 5: Launch Site (`apps/web-launch/`) & `npm run demo`** | `apps/web-launch/{package.json,vite.config.ts,index.html,src/App.tsx,src/ReelDirector.tsx}`, `src/main/demo/sprintSim.ts`, `npm run demo` script wiring | Phase 4 | Review `npm run demo` 5-agent sprint output and `apps/web-launch/?reel=1` 9:16 vertical mode. |
| **Phase 6: Windows Packaging, Full Suite & Clean-Room Audit** | `electron-builder.yml`, `scripts/clean-room-audit.ts`, final `npm run dist:win` build & full verification matrix | Phase 5 | Final release sign-off with passing tests, `.exe` installer artifact, and 0-overlap clean-room audit report. |

### 8.2 Complete Verification Matrix

| Check Category | Target / Command | Verified Behaviors & Pass Criteria |
|---|---|---|
| **Static Type Check** | `npm run typecheck` | Zero TypeScript errors across `tsconfig.node.json`, `tsconfig.web.json`, and `apps/web-launch`. |
| **Full Unit & Integration Suite** | `npm test` (`vitest run`) | 100% pass across all suites listed below. |
| **Bus Unit Tests** | `npx vitest run test/bus.test.ts` | `writeAtomic` `EPERM`/`EBUSY` retry recovery; `fsContainment` rejection of `..`, UNC, symlinks, and Win32 `CON`/`NUL`; corrupt JSON quarantine + Git HEAD recovery; single-writer `GitStateCommitter` 750 ms coalesce & stale `index.lock` unlink; `WorktreeManager` retention when dirty/unmerged. |
| **Circuit Breaker Tests** | `npx vitest run test/breaker.test.ts` | 4-state ladder (`healthy -> steering -> constrained -> stopped`); SHA-256 repeat-tool trip; error storm trip; token/USD 85% warn & 100% hard cap; no-progress velocity guard; 15 s steer cooldown & manual-only exit from `stopped`. |
| **Licensing Gate Tests** | `npx vitest run test/licensing.test.ts` | Valid Ed25519 Pro/Agency envelope unlocks capabilities; invalid signature, tampered JSON, malformed payload, or expired envelope fails closed to `starter` (`maxAgents: 3`). |
| **Pathfinding, Win32 Shim & Orphan Reaper Tests** | `npx vitest run test/pathfinding.test.ts test/openCodeBinary.test.ts test/orphanReaper.test.ts` | A* binary-heap optimal path around obstacles & occupied chairs; `openCodeBinary` filters extensionless POSIX `#!/bin/sh` shims, extracts `@opencode/cli/bin/opencode.exe` from `.cmd`, and quotes paths containing spaces via `COMSPEC`; `orphanReaper` verifies Win32/CIM `CreationDate` + `ExecutablePath` (and POSIX `ps`) before cleanup and refuses PID-reuse mismatches. |
| **Mode A Integration Test** | `npx vitest run test/nativeRunner.integration.test.ts` | Mocked HTTPS streaming provider executes multi-turn tool calls (`write_file`, `edit_file`, `search_code`, `send_task_mail`, `update_memory`) inside a real temporary `git worktree` and updates `.bhaaratxa/board.json`. |
| **Mode B SSE Loopback Integration** | `npx vitest run test/sseHook.integration.test.ts` | Real HTTP server bound to `127.0.0.1:4920` (or ephemeral test port) rejects missing/wrong bearer tokens (`401`), rejects >1 MB payloads (`413`), maps valid hook events to `AgentActivityEvent`, and holds `permission.ask` long-poll until `ApprovalGate` resolves. |
| **Zero-Key Sprint Smoke** | `npm run demo` | 5-agent sprint completes 12 deterministic steps in an isolated temp workspace, commits valid `done` tasks to `.bhaaratxa/board.json`, cleans up scratch files, and exits `0`. |
| **Web Launch & Reel Smoke** | `npm --prefix apps/web-launch run build` + preview `?reel=1` | Clean Vite production build; `?reel=1` renders centered 9:16 frame, runs choreographed 25 s auto-demo, zero console errors, zero Electron imports. |
| **Windows Installer Smoke** | `npm run dist:win` | Produces NSIS `.exe` installer in `release/` with `node-pty` unpacked outside ASAR (`app.asar.unpacked`). |
| **Automated Clean-Room Audit** | `npx tsx scripts/clean-room-audit.ts` | Scans `src/`, `apps/`, `docs/`, and assets against `C:/temp/rea-target/munder-difflin`: confirms **0** copied source shingles, **0** copied comments, **0** copied CSS tokens, and **0** copied sprite/image hashes. |
