/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentActivityEvent } from '@shared/events';
import { BHAARATXA_ROLE_TEMPLATES } from '@shared/roles';
import { CircuitBreaker } from '../src/main/bus/circuitBreaker';
import { WorkspaceBus } from '../src/main/bus/workspaceBus';
import { ApprovalGate } from '../src/main/runtime/approvalGate';
import {
  OpenCodePtyRunner,
  PTY_COALESCE_FLUSH_BYTES,
  PTY_RING_BUFFER_MAX_CHARS,
  type PtyHandleLike,
} from '../src/main/runtime/pty/openCodePtyRunner';
import { SseHookServer } from '../src/main/runtime/pty/sseHookServer';
import {
  attachNavigationGuard,
  isOwnPageUrl,
  isSafeExternalHttpsUrl,
} from '../src/main/security/navigationGuard';

function createTempBusDir(): { dir: string; bus: WorkspaceBus } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-sse-hook-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  const bus = new WorkspaceBus(dir, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
  return { dir, bus };
}

function postRawExpectStatus(
  targetUrl: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    let settled = false;
    let statusCode = 0;
    const chunks: Buffer[] = [];
    const finish = (status: number): void => {
      if (settled) return;
      settled = true;
      resolve({ status, body: Buffer.concat(chunks).toString('utf8') });
    };
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        headers: {
          ...headers,
          'Content-Length': String(Buffer.byteLength(body, 'utf8')),
        },
      },
      (res) => {
        statusCode = res.statusCode ?? 0;
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => finish(statusCode));
        res.on('close', () => finish(statusCode));
      },
    );
    // Win32 TCP stack can raise ECONNRESET on remaining body chunks after server sends 413 + Connection: close.
    req.on('error', (err) => {
      if (statusCode > 0) {
        finish(statusCode);
        return;
      }
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    req.end(body);
  });
}

describe('Phase 3 Mode B Loopback SSE Hooks, PTY Coalescing, Wake/Delivery Proof & Navigation Guard', () => {
  const servers: SseHookServer[] = [];
  const tempDirs: string[] = [];
  const buses: WorkspaceBus[] = [];

  afterEach(async () => {
    for (const s of servers.splice(0)) {
      await s.stop().catch(() => undefined);
    }
    for (const b of buses.splice(0)) {
      await b.shutdown().catch(() => undefined);
    }
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('rejects unauthenticated requests (401), oversized >1MB payloads (413), falls back on port collision, streams SSE, and holds permission.ask until resolved', async () => {
    const events: AgentActivityEvent[] = [];
    const gate = new ApprovalGate();

    const srv1 = new SseHookServer({
      port: 0,
      approvalGate: gate,
      onActivityEvent: (e) => events.push(e),
    });
    servers.push(srv1);
    const boundPort = await srv1.start();
    expect(boundPort).toBeGreaterThan(0);
    expect(srv1.hookUrl).toBe(`http://127.0.0.1:${boundPort}/hooks/event`);

    // Second instance binding the same occupied port must fall back cleanly to an ephemeral port
    const srv2 = new SseHookServer({ port: boundPort, approvalGate: gate });
    servers.push(srv2);
    const fallbackPort = await srv2.start();
    expect(fallbackPort).toBeGreaterThan(0);
    expect(fallbackPort).not.toBe(boundPort);

    // Missing/invalid bearer token -> 401
    const unauthRes = await fetch(srv1.hookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'session.start', agentId: 'kabir' }),
    });
    expect(unauthRes.status).toBe(401);
    await unauthRes.body?.cancel();

    const wrongTokRes = await fetch(srv1.hookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer wrong-token-000',
      },
      body: JSON.stringify({ event: 'session.start', agentId: 'kabir' }),
    });
    expect(wrongTokRes.status).toBe(401);
    await wrongTokRes.body?.cancel();

    // Payload > 1 MB -> 413
    const oversizeBody = JSON.stringify({
      event: 'tool.before',
      agentId: 'kabir',
      summary: 'A'.repeat(1_100_000),
    });
    const oversizeRes = await postRawExpectStatus(
      srv1.hookUrl,
      {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${srv1.bearerToken}`,
      },
      oversizeBody,
    );
    expect(oversizeRes.status).toBe(413);

    // Open live GET /hooks/stream SSE connection
    const streamAbort = new AbortController();
    const sseResponse = await fetch(srv1.streamUrl, {
      headers: { Authorization: `Bearer ${srv1.bearerToken}` },
      signal: streamAbort.signal,
    });
    expect(sseResponse.status).toBe(200);
    const reader = sseResponse.body!.getReader();
    const decoder = new TextDecoder();

    // Send normal hook event and verify broadcast
    const okRes = await fetch(srv1.hookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${srv1.bearerToken}`,
      },
      body: JSON.stringify({ event: 'tool.before', agentId: 'kabir', toolName: 'edit_file', summary: 'Updating route' }),
    });
    expect(okRes.status).toBe(200);
    expect(events.some((e) => e.type === 'tool.started' && e.toolName === 'edit_file')).toBe(true);

    // Read SSE stream chunks until tool.started appears
    let sseTranscript = '';
    for (let i = 0; i < 10 && !sseTranscript.includes('tool.started'); i += 1) {
      const chunk = await reader.read();
      if (chunk.done) break;
      sseTranscript += decoder.decode(chunk.value);
    }
    expect(sseTranscript).toContain('event: tool.started');
    expect(sseTranscript).toContain('Updating route');
    streamAbort.abort();

    // Blocking HTTP long-poll on permission.ask until ApprovalGate resolves
    let resolvedFlag = false;
    const permPromise = fetch(srv1.hookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${srv1.bearerToken}`,
      },
      body: JSON.stringify({
        event: 'permission.ask',
        agentId: 'kabir',
        action: 'run_shell',
        preview: 'npm test',
        cwd: process.cwd(),
      }),
    }).then(async (res) => {
      resolvedFlag = true;
      return res.json() as Promise<{ ok: boolean; decision: string; approved: boolean }>;
    });

    // Wait briefly until gate registers pending request
    while (gate.listPending().length === 0) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(resolvedFlag).toBe(false);

    const pendingReq = gate.listPending()[0]!;
    gate.resolve(pendingReq.requestId, 'approve_session');
    const permResult = await permPromise;
    expect(permResult).toMatchObject({ ok: true, decision: 'approve_session', approved: true });
  });

  it('maintains 256 KB PTY ring buffer, 16 ms / 64 KB output coalescing, HumanQuestion wake suppression, and inbox/.done/ delivery proof', async () => {
    const { dir, bus } = createTempBusDir();
    tempDirs.push(dir);
    buses.push(bus);
    await bus.init();

    const role = BHAARATXA_ROLE_TEMPLATES[2]!;
    await bus.registerAgent({
      agentId: 'kabir',
      displayName: role.defaultPersona,
      roleId: role.roleId,
      executionMode: 'opencode_pty',
      avatar: role.defaultAvatar,
      hiredAt: new Date().toISOString(),
    });

    let clockMs = 1_000_000;
    const events: AgentActivityEvent[] = [];
    const breaker = new CircuitBreaker();
    const gate = new ApprovalGate();
    const hookServer = new SseHookServer({
      port: 0,
      approvalGate: gate,
      onActivityEvent: (e) => events.push(e),
      onDeliveryProof: (agentId, kind, file) => {
        void runner.handleDeliveryProof(agentId, kind, file);
      },
    });
    servers.push(hookServer);
    await hookServer.start();

    let dataCb: ((d: string) => void) | null = null;
    const writtenChunks: string[] = [];
    let injectedEnv: Record<string, string | undefined> = {};

    const runner = new OpenCodePtyRunner({
      bus,
      breaker,
      approvalGate: gate,
      hookServer,
      emitEvent: (e) => events.push(e),
      nowMs: () => clockMs,
      identitySettleMs: 50,
      wakeTiming: {
        bootGraceMs: 1_000,
        cooldownMs: 2_000,
        hitlRearmMs: 3_000,
        idleSilenceMs: 500,
        stallBypassMs: 5_000,
      },
      resolveBinaryDeps: {
        platform: 'win32',
        fallbackDirs: [],
        execLookup: async () => ['C:\\Tools\\opencode.exe'],
        existsSync: (p) => p === 'C:\\Tools\\opencode.exe',
      },
      spawnPty: (_cmd, _args, opts): PtyHandleLike => {
        injectedEnv = opts.env;
        return {
          pid: 55111,
          write: (d) => writtenChunks.push(d),
          resize: () => undefined,
          kill: () => undefined,
          onData: (cb) => {
            dataCb = cb;
          },
          onExit: () => undefined,
        };
      },
    });

    await runner.startSession({ agentId: 'kabir', taskId: 'BW-401', worktreeRoot: dir });
    expect(injectedEnv.BHAARATXA_HOOK_URL).toBe(hookServer.hookUrl);
    expect(injectedEnv.BHAARATXA_HOOK_TOKEN).toBe(hookServer.bearerToken);
    expect(injectedEnv.BHAARATXA_AGENT_ID).toBe('kabir');

    // Emit large PTY chunk -> must immediately flush at 64 KB and cap ring buffer at 256 KB
    dataCb!('A'.repeat(PTY_COALESCE_FLUSH_BYTES + 10));
    dataCb!('B'.repeat(PTY_RING_BUFFER_MAX_CHARS + 50));
    const tail = runner.getRingBufferTail('kabir');
    expect(tail.length).toBe(PTY_RING_BUFFER_MAX_CHARS);
    expect(events.some((e) => e.type === 'pty.output')).toBe(true);

    // Queue incoming task mail while an open HumanQuestion exists -> wake MUST be suppressed
    await bus.upsertTask({
      id: 'BW-401',
      title: 'Need clarification',
      description: 'Open human question blocks wake',
      column: 'blocked',
      priority: 'P0',
      assigneeId: 'kabir',
      reviewerId: 'arjun',
      dependsOn: [],
      humanQuestion: { id: 'hq_1', prompt: 'Pick port?' },
      createdAt: new Date(clockMs).toISOString(),
      updatedAt: new Date(clockMs).toISOString(),
    });
    const mailFile = await bus.sendTaskMail({
      taskId: 'BW-401',
      fromAgentId: 'arjun',
      toAgentId: 'kabir',
      speechAct: 'assign',
      subject: 'Check BW-401',
      body: 'Please verify.',
      createdAt: new Date(clockMs).toISOString(),
    });

    clockMs += 5_000;
    expect(await runner.evaluateWakeCycle()).toEqual([]);
    expect(writtenChunks).toHaveLength(0);

    // Resolve HumanQuestion -> next wake cycle writes prompt into PTY, keeping file out of .done/ until proof!
    const currentTask = (await bus.loadBoard()).tasks[0]!;
    await bus.upsertTask({
      ...currentTask,
      column: 'in_progress',
      humanQuestion: { ...currentTask.humanQuestion!, answer: '4920', resolvedAt: new Date(clockMs).toISOString() },
    });

    expect(await runner.evaluateWakeCycle()).toEqual(['kabir']);
    expect(writtenChunks).toHaveLength(1);
    expect((await bus.listPendingInbox('kabir')).map((i) => i.filename)).toEqual([mailFile]);

    // Proof-of-consumption arrival via tool.before -> archives to inbox/.done/
    await fetch(hookServer.hookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hookServer.bearerToken}`,
      },
      body: JSON.stringify({ event: 'tool.before', agentId: 'kabir', toolName: 'read_file' }),
    });
    await new Promise((r) => setTimeout(r, 60));
    expect(await bus.listPendingInbox('kabir')).toHaveLength(0);
    expect(fs.existsSync(path.join(bus.busRoot, 'agents', 'kabir', 'inbox', '.done', mailFile))).toBe(true);

    await runner.stopAll();
  });

  it('enforces navigationGuard top-frame locks, credential-less https:// external opens, and webview denial', () => {
    const entryHtml = path.resolve(process.cwd(), 'dist/renderer/index.html');
    const policy = { devServerOrigin: 'http://localhost:5173', entryHtmlPath: entryHtml };

    expect(isOwnPageUrl('http://localhost:5173/index.html', policy)).toBe(true);
    expect(isOwnPageUrl('https://evil.example.com', policy)).toBe(false);
    expect(isSafeExternalHttpsUrl('https://bhaaratxa.com/docs')).toBe(true);
    expect(isSafeExternalHttpsUrl('https://user:pass@bhaaratxa.com')).toBe(false);
    expect(isSafeExternalHttpsUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalHttpsUrl('http://insecure.example.com')).toBe(false);

    const listeners: Record<string, (...args: any[]) => void> = {};
    let openHandler: ((d: { url: string }) => { action: 'deny' }) | null = null;
    const openedUrls: string[] = [];

    attachNavigationGuard(
      {
        on: (ev, fn) => {
          listeners[ev] = fn;
        },
        setWindowOpenHandler: (fn) => {
          openHandler = fn;
        },
      },
      {
        ...policy,
        openExternalHttps: (u) => {
          openedUrls.push(u);
        },
      },
    );

    let preventedNav = false;
    listeners['will-navigate']!({ preventDefault: () => { preventedNav = true; } }, 'https://bhaaratxa.com/launch');
    expect(preventedNav).toBe(true);
    expect(openedUrls).toEqual(['https://bhaaratxa.com/launch']);

    let preventedWebview = false;
    listeners['will-attach-webview']!({ preventDefault: () => { preventedWebview = true; } }, {}, { src: 'https://x' });
    expect(preventedWebview).toBe(true);

    expect(openHandler!({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' });
    expect(openedUrls).toEqual(['https://bhaaratxa.com/launch']);
  });
});
