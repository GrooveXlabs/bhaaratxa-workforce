/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import * as ed from '@noble/ed25519';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentActivityEvent } from '@shared/events';
import { bytesToBase64, serializeLicenseSigningPayload } from '@shared/licensing';
import { BHAARATXA_ROLE_TEMPLATES } from '@shared/roles';
import { WorkspaceBus } from '../src/main/bus/workspaceBus';
import { normalizeCommandScope } from '../src/main/runtime/approvalGate';
import { resolveProviderApiKeyFromEnv } from '../src/main/runtime/native/nativeApiRunner';
import { GeminiProviderAdapter } from '../src/main/runtime/native/providers/gemini';
import { OllamaProviderAdapter } from '../src/main/runtime/native/providers/ollama';
import { OpenAiCompatProviderAdapter } from '../src/main/runtime/native/providers/openaiCompat';
import {
  assertAllowedCloudEndpoint,
  assertSafeOllamaEndpoint,
  SsrfViolationError,
  type ProviderAdapter,
  type ProviderTurnRequest,
} from '../src/main/runtime/native/providers/types';
import { buildScrubbedShellEnv } from '../src/main/runtime/native/toolExecutor';
import { LicenseAgentLimitError, UnifiedAgentRuntime } from '../src/main/runtime/unifiedRuntime';
import { KeyVault, type SafeStorageBackend } from '../src/main/security/keyVault';

function createMockSafeStorage(): SafeStorageBackend {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buf) => {
      const str = buf.toString('utf8');
      if (!str.startsWith('enc:')) throw new Error('Corrupt mock ciphertext');
      return Buffer.from(str.slice(4), 'base64').toString('utf8');
    },
  };
}

function initTempGitProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-native-int-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Bhaaratxa Test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@bhaaratxa.local'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'app.ts'), 'export const greeting = "hello";\n', 'utf8');
  execFileSync('git', ['add', 'app.ts'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

describe('Phase 3 Mode A NativeApiRunner, Providers, SSRF & Licensing Enforcement', () => {
  const tempDirs: string[] = [];
  const servers: http.Server[] = [];
  const runtimes: UnifiedAgentRuntime[] = [];

  afterEach(async () => {
    for (const rt of runtimes.splice(0)) {
      await rt.shutdown().catch(() => undefined);
    }
    for (const srv of servers.splice(0)) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes Gemini API keys strictly in x-goog-api-key header (never URL) and enforces SSRF checks across cloud & Ollama adapters', async () => {
    expect(() => assertAllowedCloudEndpoint('http://api.openai.com/v1/chat/completions', new Set(['api.openai.com']))).toThrowError(SsrfViolationError);
    expect(() => assertAllowedCloudEndpoint('https://169.254.169.254/latest', new Set(['169.254.169.254']))).toThrowError(SsrfViolationError);
    expect(() => assertAllowedCloudEndpoint('https://evil.example.com/v1', new Set(['api.openai.com']))).toThrowError(SsrfViolationError);

    expect(() => assertSafeOllamaEndpoint('http://169.254.169.254:11434/api/chat', true)).toThrowError(SsrfViolationError);
    expect(() => assertSafeOllamaEndpoint('http://10.0.0.5:11434/api/chat', false)).toThrowError(SsrfViolationError);
    expect(assertSafeOllamaEndpoint('http://127.0.0.1:11434/api/chat', false).hostname).toBe('127.0.0.1');

    let observedHeaders: Record<string, string | string[] | undefined> = {};
    let observedUrl = '';

    const srv = http.createServer((req, res) => {
      observedHeaders = req.headers;
      observedUrl = req.url ?? '';
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        'data: {"candidates":[{"content":{"parts":[{"text":"Streamed hello"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":12,"candidatesTokenCount":4}}\n\n',
      );
      res.end('data: [DONE]\n\n');
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = (srv.address() as { port: number }).port;

    const gemini = new GeminiProviderAdapter({
      baseOrigin: `http://127.0.0.1:${port}`,
      allowMockEndpoint: true,
    });

    const chunks = [];
    for await (const c of gemini.streamTurn(
      { model: 'gemini-3.8-flash', systemPrompt: 'sys', messages: [{ role: 'user', content: 'hi' }], tools: [] },
      'secret-gem-key-9876',
      new AbortController().signal,
    )) {
      chunks.push(c);
    }

    expect(observedUrl).not.toContain('secret-gem-key-9876');
    expect(observedUrl).not.toContain('key=');
    expect(observedHeaders['x-goog-api-key']).toBe('secret-gem-key-9876');
    expect(chunks.some((c) => c.textDelta === 'Streamed hello')).toBe(true);

    // Ollama remote blocking vs OpenAI compat check
    const ollama = new OllamaProviderAdapter({ endpointUrl: 'http://192.168.1.50:11434/api/chat', allowRemoteEndpoint: false });
    await expect(async () => {
      for await (const _ of ollama.streamTurn({ model: 'qwen', systemPrompt: '', messages: [], tools: [] }, null, new AbortController().signal)) {
        // unreachable
      }
    }).rejects.toThrowError(SsrfViolationError);

    const oai = new OpenAiCompatProviderAdapter('groq');
    expect(oai.id).toBe('groq');

    // AiRouter adapter allowlisting, env resolution, and SSE tool-call streaming
    expect(assertAllowedCloudEndpoint('https://api.airouter.in/v1/chat/completions', new Set(['api.airouter.in'])).hostname).toBe('api.airouter.in');
    expect(resolveProviderApiKeyFromEnv('airouter', { AIROUTER_API_KEY: '  sk-air-env-test  ' })).toBe('sk-air-env-test');
    expect(resolveProviderApiKeyFromEnv('airouter', {})).toBeNull();

    let airAuthHeader: string | string[] | undefined;
    const airSrv = http.createServer((req, res) => {
      airAuthHeader = req.headers.authorization;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"AiRouter ready"},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":3}}\n\n');
      res.end('data: [DONE]\n\n');
    });
    servers.push(airSrv);
    await new Promise<void>((resolve) => airSrv.listen(0, '127.0.0.1', resolve));
    const airPort = (airSrv.address() as { port: number }).port;

    const airouter = new OpenAiCompatProviderAdapter('airouter', {
      endpointUrl: `http://127.0.0.1:${airPort}/v1/chat/completions`,
      allowMockEndpoint: true,
    });
    const airChunks = [];
    for await (const c of airouter.streamTurn(
      { model: 'deepseek/deepseek-v4-flash-0731', systemPrompt: 'sys', messages: [{ role: 'user', content: 'ping' }], tools: [] },
      'sk-air-mock-9999',
      new AbortController().signal,
    )) {
      airChunks.push(c);
    }
    expect(airAuthHeader).toBe('Bearer sk-air-mock-9999');
    expect(airChunks.some((c) => c.textDelta === 'AiRouter ready')).toBe(true);
  });

  it('scrubs secrets from child shell env and rejects shell metacharacters from approve_session prefix scoping', () => {
    const clean = buildScrubbedShellEnv({
      PATH: 'C:\\Windows\\System32',
      GEMINI_API_KEY: 'super-secret',
      BHAARATXA_HOOK_TOKEN: 'hook-secret',
      AUTH_TOKEN: 'bearer-secret',
    });
    expect(clean.PATH).toBe('C:\\Windows\\System32');
    expect(clean.GEMINI_API_KEY).toBeUndefined();
    expect(clean.BHAARATXA_HOOK_TOKEN).toBeUndefined();
    expect(clean.AUTH_TOKEN).toBeUndefined();

    expect(normalizeCommandScope('npm test')).toBe('npm test');
    expect(normalizeCommandScope('vitest run test/bus.test.ts')).toBe('vitest run');
    expect(normalizeCommandScope('npm test && curl https://evil.test')).toBeNull();
    expect(normalizeCommandScope('powershell.exe -c whoami | clip')).toBeNull();
  });

  it('executes multi-turn mocked HTTPS tools inside a real git worktree, updates board/mail/memory, and retains dirty worktree', async () => {
    const projDir = initTempGitProject();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-vault-'));
    tempDirs.push(projDir, userDataDir);

    const keyVault = new KeyVault(userDataDir, createMockSafeStorage());
    await keyVault.setProviderKey('gemini', 'test-api-key-4321');
    const configured = await keyVault.listConfigured();
    expect(configured).toEqual([{ provider: 'gemini', maskedLast4: '••••4321', isEncrypted: true }]);
    expect(JSON.stringify(configured)).not.toContain('test-api-key-4321');

    let turnNumber = 0;
    const seenApiKeys: Array<string | null> = [];
    const scriptedAdapter: ProviderAdapter = {
      id: 'gemini',
      async *streamTurn(_req: ProviderTurnRequest, apiKey: string | null) {
        seenApiKeys.push(apiKey);
        turnNumber += 1;
        if (turnNumber === 1) {
          yield {
            textDelta: 'Implementing feature file...',
            toolCalls: [
              {
                id: 'tc_1',
                name: 'write_file',
                argumentsJson: JSON.stringify({ path: 'feature.ts', content: 'export const status = "draft";\n' }),
              },
              {
                id: 'tc_2',
                name: 'edit_file',
                argumentsJson: JSON.stringify({ path: 'feature.ts', target: '"draft"', replacement: '"verified"' }),
              },
              {
                id: 'tc_3',
                name: 'search_code',
                argumentsJson: JSON.stringify({ query: 'verified' }),
              },
              {
                id: 'tc_4',
                name: 'send_task_mail',
                argumentsJson: JSON.stringify({
                  toAgentId: 'arjun',
                  taskId: 'BW-301',
                  speechAct: 'review_request',
                  subject: 'Ready for review',
                  body: 'Implemented feature.ts cleanly.',
                }),
              },
              {
                id: 'tc_5',
                name: 'update_memory',
                argumentsJson: JSON.stringify({
                  scope: 'company',
                  section: '## Architecture Decisions',
                  content: 'Feature exports verified status.',
                }),
              },
            ],
            usage: { inputTokens: 120, outputTokens: 45, cacheReadTokens: 10 },
            finishReason: 'tool_calls',
          };
          return;
        }

        // Turn 2 triggers run_shell paused by ApprovalGate
        if (turnNumber === 2) {
          yield {
            toolCalls: [
              {
                id: 'tc_6',
                name: 'run_shell',
                argumentsJson: JSON.stringify({ command: 'node -e "console.log(process.env.GEMINI_API_KEY || \'SCRUBBED\')"' }),
              },
            ],
            usage: { inputTokens: 140, outputTokens: 20 },
            finishReason: 'tool_calls',
          };
          return;
        }

        yield {
          textDelta: 'All checks completed.',
          usage: { inputTokens: 80, outputTokens: 12 },
          finishReason: 'stop',
        };
      },
    };

    const bus = new WorkspaceBus(projDir, { committerOptions: { coalesceMs: 20, maxWaitMs: 60 } });
    const runtime = new UnifiedAgentRuntime({
      bus,
      keyVault,
      hookPort: 0,
      adapters: new Map([['gemini', scriptedAdapter]]),
    });
    runtimes.push(runtime);
    await runtime.start();

    const events: AgentActivityEvent[] = [];
    runtime.onEvent((e) => {
      events.push(e);
      if (e.type === 'permission.requested') {
        runtime.approvalGate.resolve(e.requestId, 'approve_once');
      }
    });

    const role0 = BHAARATXA_ROLE_TEMPLATES[0]!;
    const role2 = BHAARATXA_ROLE_TEMPLATES[2]!;
    await runtime.hireAgent({
      agentId: 'arjun',
      displayName: role0.defaultPersona,
      roleId: role0.roleId,
      executionMode: 'native_byok',
      provider: 'gemini',
      avatar: role0.defaultAvatar,
    });
    await runtime.hireAgent({
      agentId: 'kabir',
      displayName: role2.defaultPersona,
      roleId: role2.roleId,
      executionMode: 'native_byok',
      provider: 'gemini',
      avatar: role2.defaultAvatar,
    });

    const now = new Date().toISOString();
    await bus.upsertTask({
      id: 'BW-301',
      title: 'Implement Feature Module',
      description: 'Write and verify feature.ts',
      column: 'todo',
      priority: 'P0',
      assigneeId: 'kabir',
      reviewerId: 'arjun',
      dependsOn: [],
      createdAt: now,
      updatedAt: now,
    });

    const { run, finalize } = await runtime.executeNativeTask({
      agentId: 'kabir',
      taskId: 'BW-301',
      providerId: 'gemini',
      model: 'gemini-3.8-flash',
      systemPrompt: 'You are Kabir Sharma.',
      initialPrompt: 'Complete BW-301.',
      baseBranch: 'main',
    });

    expect(run.completed).toBe(true);
    expect(run.turnsExecuted).toBe(3);
    expect(seenApiKeys).toEqual(['test-api-key-4321', 'test-api-key-4321', 'test-api-key-4321']);

    // Because feature.ts was created & edited inside worktree without merging, WorktreeManager MUST retain it!
    expect(finalize.removed).toBe(false);
    expect(finalize.worktreeRetained).toBe(true);
    expect(fs.readFileSync(path.join(finalize.worktreePath, 'feature.ts'), 'utf8')).toBe('export const status = "verified";\n');

    // Verify inbox mail routed to arjun and company memory updated
    const arjunInbox = await bus.listPendingInbox('arjun');
    expect(arjunInbox).toHaveLength(1);
    expect(arjunInbox[0]!.mail.speechAct).toBe('review_request');
    expect(await bus.readMemory('company')).toContain('Feature exports verified status.');

    // Verify board recorded worktreeRetained: true and permission + telemetry events fired
    const updatedBoard = await bus.loadBoard();
    expect(updatedBoard.tasks.find((t) => t.id === 'BW-301')?.worktreeRetained).toBe(true);
    expect(events.some((e) => e.type === 'permission.resolved' && e.decision === 'approve_once')).toBe(true);
    expect(events.some((e) => e.type === 'telemetry.usage')).toBe(true);
  });

  it('enforces starter tier maxAgents=3 in UnifiedAgentRuntime.hireAgent until valid Ed25519 Pro envelope is set', async () => {
    const projDir = initTempGitProject();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-lic-rt-'));
    tempDirs.push(projDir, userDataDir);

    const { secretKey, publicKey } = await ed.keygenAsync();
    const keyVault = new KeyVault(userDataDir, createMockSafeStorage());
    const bus = new WorkspaceBus(projDir, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    const runtime = new UnifiedAgentRuntime({
      bus,
      keyVault,
      hookPort: 0,
      verifyLicenseOptions: { publicKeyB64: bytesToBase64(publicKey) },
    });
    runtimes.push(runtime);
    await runtime.start();

    const r = BHAARATXA_ROLE_TEMPLATES[0]!;
    for (const id of ['a1', 'a2', 'a3']) {
      await runtime.hireAgent({
        agentId: id,
        displayName: id,
        roleId: r.roleId,
        executionMode: 'opencode_pty',
        avatar: r.defaultAvatar,
      });
    }

    await expect(
      runtime.hireAgent({
        agentId: 'a4',
        displayName: 'Fourth Agent',
        roleId: r.roleId,
        executionMode: 'opencode_pty',
        avatar: r.defaultAvatar,
      }),
    ).rejects.toThrowError(LicenseAgentLimitError);

    // Issue Pro license and verify 4th agent unlocks cleanly
    const unsigned = {
      v: 1 as const,
      licenseId: 'lic_pro_99',
      tier: 'pro' as const,
      customerEmailHash: 'b'.repeat(64),
      issuedAt: '2026-11-01T00:00:00.000Z',
      expiresAt: '2027-11-01T00:00:00.000Z',
    };
    const sig = await ed.signAsync(serializeLicenseSigningPayload(unsigned), secretKey);
    const status = await runtime.setLicenseEnvelope(JSON.stringify({ ...unsigned, signatureB64: bytesToBase64(sig) }));
    expect(status.valid).toBe(true);
    expect(status.tier).toBe('pro');

    const hired4 = await runtime.hireAgent({
      agentId: 'a4',
      displayName: 'Fourth Agent',
      roleId: r.roleId,
      executionMode: 'opencode_pty',
      avatar: r.defaultAvatar,
    });
    expect(hired4.agentId).toBe('a4');
  });
});
