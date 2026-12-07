<!--
Copyright (c) 2026 Bhaaratxa Technologies Private Limited.
Licensed under the Apache License, Version 2.0 (see LICENSE).
-->

# Bhaaratxa Workforce — Error Code Reference

Every structured error returned by `bw` CLI (`--json`), IPC handlers, and native tool boundaries conforms to `CliErrorEnvelope` (`ok: false`, `code`, `what`, `fix`, `docsUrl`, `recovery`, optional `context`, optional `tracePath`). All credentials and Bearer headers are automatically scrubbed before error emission.

---

## Precondition & Workspace Errors

### `BW_EXECUTION_CONSENT_REQUIRED`
- **What:** Execution safety consent has not been accepted in OS config (`~/.bhaaratxa/config.json`).
- **Fix:** Run `bw consent accept`, pass `--accept-execution-consent`, set `BHAARATXA_ACCEPT_EXECUTION_CONSENT=1`, or confirm the Workspace Readiness card in Desktop.
- **Side Effects:** `none` (zero files, tasks, or branches mutated).

### `BW_NOT_GIT_REPO` / `BW_NO_HEAD_COMMIT`
- **What:** Target workspace lacks an initialized `.git` repo or baseline `HEAD` commit.
- **Fix:** Run `bw init --git-init` or `git init -b main && git add -A && git commit -m "init"`.

### `BW_NO_PROVIDER_OR_RUNTIME` / `BW_MISSING_API_KEY`
- **What:** No BYOK provider key or CLI agent (`agy`, `opencode`, `ollama`) was found for the selected model.
- **Fix:** Export `AIROUTER_API_KEY` (default `deepseek/deepseek-v4-flash-0731`), `OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, or configure a key inside **API Keys & Settings** and verify via **Test Key**.

---

## Terminal & Approval Gate Errors (`CAP4`)

### `BW_TTY_REQUIRED`
- **What:** `bw chat` was launched without an interactive TTY.
- **Fix:** Use `bw sprint "<goal>" -y --accept-execution-consent` or `bw ask "<prompt>"` in non-interactive shells/CI.

### `BW_APPROVAL_REQUIRED_NON_TTY`
- **What:** A shell or destructive tool requested confirmation while `stdin` is non-interactive.
- **Fix:** Pass `-y` (`--approve-all`) for non-destructive shell commands, or `-y --allow-destructive` when `delete_file` is explicitly intended.

### `BW_HUMAN_INPUT_REQUIRED`
- **What:** A sprint worker asked a clarification question (`humanQuestion`) while running headlessly or with `--on-question=fail`.
- **Fix:** Resolve the blocked question via `bw answer <taskId> --reply "<answer>" --question-id <id>`, or run `bw sprint` interactively.

---

## Runtime, Containment & Provider Errors

### `BW_TASK_ALREADY_ACTIVE` / `BW_AGENT_BUSY` / `BOARD_REVISION_CONFLICT`
- **What:** Concurrent dispatch attempted on an already-active task/agent or stale board revision.
- **Fix:** Reload board state (`bw status`) or wait for active workers to finish.

### `BW_TOOL_INVALID_ARG` / `PATH_PROTECTED` / `RACE_DETECTED` / `BW_ROLE_FORBIDDEN`
- **What:** A model tool attempted an out-of-bounds write/delete (`.git`, `.bhaaratxa/`, `.env*`), symlink escape, inode swap, or Lead-only task creation from a worker role.
- **Fix:** Restrict file edits to source paths inside the assigned worktree and delegate subtask creation to the Engineering Lead.

### `BW_AUTH_FAILED` / `BW_RATE_LIMITED` / `BW_STREAM_IDLE_TIMEOUT` / `BW_TIMEOUT`
- **What:** Upstream provider rejected credentials (`401/403`), throttled (`429`), stalled past the 90s idle stream timeout, or hit `--timeout`.
- **Fix:** Run **Test Key** to verify credentials/model ID, check upstream quota, or inspect `.bhaaratxa/logs/sprint-<id>.log`.

### `BW_LOCAL_ONLY_EGRESS_BLOCKED`
- **What:** Strict `--local-only` mode blocked a cloud AI provider (`airouter`, `gemini`, `openai`, `anthropic`, `openrouter`, `groq`), external CLI runtime, or non-loopback `OLLAMA_HOST`.
- **Fix:** Use `--provider ollama` with loopback `OLLAMA_HOST=http://127.0.0.1:11434`, or omit `--local-only`.

### `BW_DRY_RUN_NATIVE_ONLY`
- **What:** `--dry-run` propose-only mode was invoked with an external CLI agent (`agy_cli` / `opencode_pty`) whose subprocess tools cannot be intercepted cleanly.
- **Fix:** Use Mode A native execution (`--provider airouter` or `--provider ollama`) alongside `--dry-run`.

### `BW_AUDIT_CHAIN_INVALID` / `BW_AUDIT_KEY_UNAVAILABLE` / `BW_AUDIT_WRITE_FAILED` / `BW_UNDO_MERGED_COMMIT_PROTECTED`
- **What:** `.bhaaratxa/audit/exec.jsonl` failed SHA-256/HMAC chain verification, `~/.bhaaratxa/audit-hmac.key` failed Windows DPAPI unprotect or schema validation, pre-execution audit write readiness failed (blocking execution fail-closed), or `bw undo` refused to rewrite commits already integrated onto the base branch.
- **Fix:** Inspect `.bhaaratxa/audit/exec.jsonl` via `bw audit --verify --json`, confirm write permissions on `.bhaaratxa/audit` and Windows `CurrentUser` DPAPI access for `~/.bhaaratxa/audit-hmac.key`, and use explicit `git revert <sha>` for already-merged branches.

### `BW_UNTRUSTED_TOOL_PATH` / `BW_TOCTOU_MANIFEST_MUTATED`
- **What:** `resolveWin32DirectSpawn` rejected a workspace-local override of a global toolchain (`node`, `npm`, `npx`, `git`, `python`, `cargo`, `go`, `bw`), or `package.json`/`package-lock.json` changed between shell command approval and execution.
- **Fix:** Remove untrusted toolchain shims inside workspace `node_modules/.bin`, re-inspect package manifests cleanly, and request fresh operator approval before running package scripts.

---

## Installer, PATH & Updater Diagnostics

### `BW_CLI_ENTRYPOINT_MISSING`
- **What:** `bw.cmd` could not locate compiled `out/cli/index.js` (or `resources/cli/index.js` in packaged builds).
- **Fix:** Run `npm run build:cli` in a repo checkout, or reinstall using `Bhaaratxa-Workforce-Setup-<version>.exe`.

### `BW_PATH_WRITE_FAILED`
- **What:** Adding `resources/bin` (`bw.cmd`) to Windows User `PATH` failed via PowerShell `.NET` `[Environment]::SetEnvironmentVariable`.
- **Fix:** Open **API Keys & Settings -> Runtime & Safety** to inspect the target directory path and add it manually under Windows **Edit environment variables for your account**.

### `BW_UPDATER_PRERELEASE_HIDDEN`
- **What:** Unsigned preview releases tagged `prerelease: true` on GitHub are skipped while `allowPrerelease` is `false`.
- **Fix:** Enable **Include Opt-In Pre-release Channels** inside **API Keys & Settings -> Diagnostics & Updates**, or download directly from [GitHub Releases](https://github.com/GrooveXlabs/bhaaratxa-workforce/releases).
