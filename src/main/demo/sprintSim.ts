/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as ed from '@noble/ed25519';
import type { BoardTask } from '@shared/busTypes';
import type { AgentActivityEvent } from '@shared/events';
import { bytesToBase64, serializeLicenseSigningPayload } from '@shared/licensing';
import { BHAARATXA_ROLE_TEMPLATES } from '@shared/roles';
import { WorkspaceBus } from '../bus/workspaceBus';
import { ApprovalGate } from '../runtime/approvalGate';
import { UnifiedAgentRuntime } from '../runtime/unifiedRuntime';

export interface DemoSprintOptions {
  headless?: boolean;
  keepWorkspace?: boolean;
  quiet?: boolean;
}

export interface DemoSprintSummary {
  workspaceDir: string;
  keptWorkspace: boolean;
  headless: boolean;
  stepsExecuted: number;
  agentsHired: string[];
  doneTasks: string[];
  retainedWorktrees: string[];
  eventsRecorded: number;
}

function logStep(quiet: boolean, step: number, message: string): void {
  if (!quiet) {
    console.log(`[demo step ${String(step).padStart(2, '0')}/12] ${message}`);
  }
}

function initDemoGitProject(dir: string): void {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Bhaaratxa Demo'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'demo@bhaaratxa.local'], { cwd: dir, stdio: 'ignore' });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Bhaaratxa Zero-Key Sprint Demo Workspace\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Initial repository baseline'], { cwd: dir, stdio: 'ignore' });
}

/**
 * Deterministic 12-step zero-API-key sprint simulation exercising real WorkspaceBus,
 * GitStateCommitter, WorktreeManager, CircuitBreaker, ApprovalGate, and UnifiedAgentRuntime
 * across 5 original Bhaaratxa employees (Arjun, Priya, Kabir, Ananya, Vikram).
 */
export async function runDeterministicDemoSprint(options: DemoSprintOptions = {}): Promise<DemoSprintSummary> {
  const headless = options.headless !== false;
  const keepWorkspace = options.keepWorkspace ?? false;
  const quiet = options.quiet ?? false;

  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bhaaratxa-demo-'));
  let runtime: UnifiedAgentRuntime | null = null;
  let eventsRecorded = 0;

  try {
    initDemoGitProject(workspaceDir);

    // Ephemeral Ed25519 demo license envelope exercised cleanly against real Main-process verification
    const demoKeys = await ed.keygenAsync();
    const unsignedDemoLic = {
      v: 1 as const,
      licenseId: 'lic_demo_session',
      tier: 'pro' as const,
      customerEmailHash: '0'.repeat(64),
      issuedAt: '2026-11-01T00:00:00.000Z',
      expiresAt: '2027-11-01T00:00:00.000Z',
    };
    const demoSig = await ed.signAsync(serializeLicenseSigningPayload(unsignedDemoLic), demoKeys.secretKey);
    const demoEnvelope = JSON.stringify({ ...unsignedDemoLic, signatureB64: bytesToBase64(demoSig) });

    const bus = new WorkspaceBus(workspaceDir, {
      projectName: 'Bhaaratxa Billing Gateway',
      sprintGoal: 'Ship audited webhook signature verifier & status endpoint',
      committerOptions: { coalesceMs: 15, maxWaitMs: 60 },
    });

    const approvalGate = new ApprovalGate({
      headlessAutoApprove: headless,
      onRequested: (summary) => {
        runtime?.publishEvent({
          type: 'permission.requested',
          ts: summary.requestedAt,
          agentId: summary.agentId,
          requestId: summary.requestId,
          action: summary.action,
          preview: summary.preview,
          cwd: summary.cwd,
        });
      },
      onResolved: (outcome, agentId) => {
        runtime?.publishEvent({
          type: 'permission.resolved',
          ts: new Date().toISOString(),
          agentId,
          requestId: outcome.requestId,
          decision: outcome.decision,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
        });
      },
    });

    runtime = new UnifiedAgentRuntime({
      bus,
      approvalGate,
      hookPort: 0,
      verifyLicenseOptions: { publicKeyB64: bytesToBase64(demoKeys.publicKey) },
    });

    const capturedEvents: AgentActivityEvent[] = [];
    runtime.onEvent((ev) => {
      capturedEvents.push(ev);
    });

    await runtime.start();
    await runtime.setLicenseEnvelope(demoEnvelope);

    // Hire the 5 core Bhaaratxa sprint roles
    const demoRoster = [
      { id: 'arjun', roleId: 'engineering-lead', mode: 'demo_scripted' as const },
      { id: 'priya', roleId: 'staff-frontend-architect', mode: 'demo_scripted' as const },
      { id: 'kabir', roleId: 'backend-systems-engineer', mode: 'demo_scripted' as const },
      { id: 'ananya', roleId: 'qa-test-automation-engineer', mode: 'demo_scripted' as const },
      { id: 'vikram', roleId: 'security-appsec-auditor', mode: 'demo_scripted' as const },
    ];

    // Step 1: Hire & assemble team
    logStep(quiet, 1, 'Hiring 5 original Bhaaratxa engineers (Arjun, Priya, Kabir, Ananya, Vikram)...');
    for (const member of demoRoster) {
      const tpl = BHAARATXA_ROLE_TEMPLATES.find((r) => r.roleId === member.roleId)!;
      await runtime.hireAgent({
        agentId: member.id,
        displayName: tpl.defaultPersona,
        roleId: tpl.roleId,
        executionMode: member.mode,
        avatar: tpl.defaultAvatar,
      });
    }

    const ts = (): string => new Date().toISOString();

    // Step 2: Arjun decomposes founder sprint goal into 3 dependent tasks
    logStep(quiet, 2, 'Arjun (Command Suite) decomposes sprint goal into BW-101, BW-102, BW-103...');
    const tasks: BoardTask[] = [
      {
        id: 'BW-101',
        title: 'Build Obsidian status widget',
        description: 'Zero-dependency frontend widget displaying live gateway health.',
        column: 'todo',
        priority: 'P0',
        assigneeId: 'priya',
        reviewerId: 'arjun',
        dependsOn: [],
        createdAt: ts(),
        updatedAt: ts(),
      },
      {
        id: 'BW-102',
        title: 'Implement HMAC webhook verification handler',
        description: 'Constant-time HMAC-SHA256 verification inside isolated API handler.',
        column: 'todo',
        priority: 'P0',
        assigneeId: 'kabir',
        reviewerId: 'ananya',
        dependsOn: [],
        createdAt: ts(),
        updatedAt: ts(),
      },
      {
        id: 'BW-103',
        title: 'Execute QA suite & AppSec sign-off',
        description: 'Verify constant-time comparison and zero secret leakage before release.',
        column: 'todo',
        priority: 'P1',
        assigneeId: 'ananya',
        reviewerId: 'vikram',
        dependsOn: ['BW-101', 'BW-102'],
        createdAt: ts(),
        updatedAt: ts(),
      },
    ];
    for (const t of tasks) {
      await bus.upsertTask(t);
    }

    // Step 3: Arjun assigns work via TaskMail
    logStep(quiet, 3, 'Arjun dispatches assignment TaskMail to Priya & Kabir...');
    const priyaMail = await bus.sendTaskMail({
      taskId: 'BW-101',
      fromAgentId: 'arjun',
      toAgentId: 'priya',
      speechAct: 'assign',
      subject: 'Start BW-101 Obsidian status widget',
      body: 'Provision worktree and scaffold status widget.',
    });
    const kabirMail = await bus.sendTaskMail({
      taskId: 'BW-102',
      fromAgentId: 'arjun',
      toAgentId: 'kabir',
      speechAct: 'assign',
      subject: 'Start BW-102 HMAC verifier',
      body: 'Provision worktree and implement timingSafeEqual verifier.',
    });
    await bus.markInboxMailConsumed('priya', priyaMail);
    await bus.markInboxMailConsumed('kabir', kabirMail);

    // Step 4: Priya acquires isolated worktree for BW-101 & implements widget
    logStep(quiet, 4, 'Priya (Engineering Pods) provisions worktree bw/priya/BW-101 and writes widget...');
    await bus.transitionTaskColumn('BW-101', 'in_progress', 'priya');
    const priyaWt = await runtime.worktrees.ensureWorktree('priya', 'BW-101', 'main');
    fs.mkdirSync(path.join(priyaWt.worktreePath, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(priyaWt.worktreePath, 'src', 'statusWidget.ts'),
      'export const renderGatewayBadge = (ok: boolean): string => (ok ? "NOMINAL" : "DEGRADED");\n',
      'utf8',
    );
    execFileSync('git', ['add', 'src/statusWidget.ts'], { cwd: priyaWt.worktreePath, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'BW-101 widget'], { cwd: priyaWt.worktreePath, stdio: 'ignore' });
    runtime.breaker.recordTurnOutcome({
      agentId: 'priya',
      outputTokens: 180,
      fileEditsCount: 1,
      boardUpdatesCount: 1,
      taskMailCount: 0,
      distinctSuccessfulToolsCount: 1,
    });

    // Step 5: Kabir acquires isolated worktree for BW-102 & writes HMAC handler
    logStep(quiet, 5, 'Kabir (Engineering Pods) provisions worktree bw/kabir/BW-102 and writes verifier...');
    await bus.transitionTaskColumn('BW-102', 'in_progress', 'kabir');
    const kabirWt = await runtime.worktrees.ensureWorktree('kabir', 'BW-102', 'main');
    fs.mkdirSync(path.join(kabirWt.worktreePath, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(kabirWt.worktreePath, 'src', 'hmacVerifier.ts'),
      'import crypto from "node:crypto";\nexport function verifySig(expected: Buffer, actual: Buffer): boolean { return expected.length === actual.length && crypto.timingSafeEqual(expected, actual); }\n',
      'utf8',
    );
    execFileSync('git', ['add', 'src/hmacVerifier.ts'], { cwd: kabirWt.worktreePath, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'BW-102 verifier'], { cwd: kabirWt.worktreePath, stdio: 'ignore' });

    // Step 6: Kabir triggers ApprovalGate check for run_shell test command
    logStep(quiet, 6, `Kabir triggers permission.requested (run_shell) — mode: ${headless ? '--headless auto-approve' : 'interactive'}...`);
    const approval = await approvalGate.requestApproval({
      agentId: 'kabir',
      action: 'run_shell',
      preview: 'node --version',
      cwd: kabirWt.worktreePath,
    });
    if (approval.decision === 'reject') {
      throw new Error('Demo approval gate rejected run_shell step.');
    }

    // Step 7: Priya & Kabir hand off deliverables for review -> merge to main -> mark BW-101 & BW-102 done
    logStep(quiet, 7, 'Merging validated worktrees to main & dispatching handoff mail...');
    execFileSync('git', ['merge', '--no-ff', priyaWt.branchName, '-m', 'Merge BW-101'], { cwd: workspaceDir, stdio: 'ignore' });
    execFileSync('git', ['merge', '--no-ff', kabirWt.branchName, '-m', 'Merge BW-102'], { cwd: workspaceDir, stdio: 'ignore' });

    await bus.transitionTaskColumn('BW-101', 'done');
    await bus.transitionTaskColumn('BW-102', 'done');

    const ananyaMail = await bus.sendTaskMail({
      taskId: 'BW-103',
      fromAgentId: 'kabir',
      toAgentId: 'ananya',
      speechAct: 'review_request',
      subject: 'BW-101 and BW-102 merged — ready for QA & AppSec gate',
      body: 'Both feature modules committed and tests ready.',
    });
    await bus.markInboxMailConsumed('ananya', ananyaMail);

    // Step 8: Ananya runs QA verification in QA Test Lab (BW-103 now unblocked!)
    logStep(quiet, 8, 'Ananya (QA Test Lab) runs verification checks for BW-103...');
    await bus.transitionTaskColumn('BW-103', 'in_progress', 'ananya');
    await bus.appendMemory(
      'agent',
      '## Recent Context',
      'Verified BW-101 status widget and BW-102 timingSafeEqual HMAC check on main.',
      'ananya',
    );
    await bus.transitionTaskColumn('BW-103', 'review', 'vikram');

    // Step 9: Ananya hands off to Vikram in Security & Review Desk
    logStep(quiet, 9, 'Ananya routes review_request to Vikram (Security & Review Desk)...');
    const vikramMail = await bus.sendTaskMail({
      taskId: 'BW-103',
      fromAgentId: 'ananya',
      toAgentId: 'vikram',
      speechAct: 'handoff',
      subject: 'QA green — awaiting AppSec sign-off',
      body: 'Zero secret exposure; constant-time comparison confirmed.',
    });
    await bus.markInboxMailConsumed('vikram', vikramMail);

    // Step 10: Vikram completes AppSec audit & records Architecture Decision in company.md
    logStep(quiet, 10, 'Vikram completes AppSec sign-off and updates shared memory/company.md...');
    await bus.appendMemory(
      'company',
      '## Architecture Decisions',
      'Approved billing gateway webhook verifier (BW-102) with constant-time HMAC validation.',
    );
    await bus.transitionTaskColumn('BW-103', 'done');
    await bus.sendTaskMail({
      taskId: 'BW-103',
      fromAgentId: 'vikram',
      toAgentId: 'arjun',
      speechAct: 'approve',
      subject: 'Sprint BW-101..103 signed off for release',
      body: 'All security & QA checks passed.',
    });

    // Step 11: Clean up merged worktrees safely via WorktreeManager
    logStep(quiet, 11, 'Finalizing merged git worktrees via WorktreeManager safety check...');
    const retainedWorktrees: string[] = [];
    for (const [ag, tid] of [
      ['priya', 'BW-101'],
      ['kabir', 'BW-102'],
    ] as const) {
      const fin = await runtime.worktrees.finalizeWorktree(ag, tid, 'main');
      if (fin.worktreeRetained) {
        retainedWorktrees.push(fin.worktreePath);
      }
    }

    // Step 12: Flush single-writer Git ledger & inspect final state
    logStep(quiet, 12, 'Flushing .bhaaratxa GitStateCommitter ledger & validating final board...');
    await bus.committer.flush();
    const finalBoard = await bus.loadBoard();
    const doneTasks = finalBoard.tasks.filter((t) => t.column === 'done').map((t) => t.id);
    if (doneTasks.length !== 3) {
      throw new Error(`Expected all 3 sprint tasks done, observed: ${doneTasks.join(', ')}`);
    }

    const eventsJsonlPath = path.join(bus.busRoot, 'events.jsonl');
    const diskEventLines = fs.existsSync(eventsJsonlPath)
      ? fs.readFileSync(eventsJsonlPath, 'utf8').split(/\r?\n/).filter((l) => l.trim().length > 0).length
      : 0;
    eventsRecorded = Math.max(capturedEvents.length, diskEventLines);
    await runtime.shutdown();
    runtime = null;

    const summary: DemoSprintSummary = {
      workspaceDir,
      keptWorkspace: keepWorkspace,
      headless,
      stepsExecuted: 12,
      agentsHired: demoRoster.map((d) => d.id),
      doneTasks,
      retainedWorktrees,
      eventsRecorded,
    };

    if (!quiet) {
      console.log('=== BHAARATXA DEMO SPRINT COMPLETE ===');
      console.log(JSON.stringify(summary, null, 2));
    }
    return summary;
  } finally {
    if (runtime) {
      await runtime.shutdown().catch(() => undefined);
    }
    if (!keepWorkspace) {
      fs.rmSync(workspaceDir, { recursive: true, force: true });
    }
  }
}

const isMainEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainEntry) {
  const args = new Set(process.argv.slice(2));
  const keepWorkspace = args.has('--keep-workspace');
  const interactive = args.has('--interactive');

  runDeterministicDemoSprint({
    headless: !interactive,
    keepWorkspace,
    quiet: false,
  }).catch((err) => {
    console.error('Demo sprint failed:', err);
    process.exit(1);
  });
}
