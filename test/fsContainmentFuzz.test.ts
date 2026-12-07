// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OpenAiCompatProviderAdapter } from '../src/main/runtime/native/providers/openaiCompat';
import { scrubSecrets } from '../src/shared/errors';
import {
  assertAllowedProviderEgress,
  isStrictLoopbackUrl,
  sanitizeOutboundTurn,
} from '../src/main/security/egressPolicy';
import {
  appendExecAuditEntry,
  assertVerifiedExecAuditEntries,
  EXEC_AUDIT_REL_PATH,
  prepareExecAuditWrite,
  verifyExecAuditChain,
} from '../src/main/security/execAuditLedger';
import { WorkspaceBus } from '../src/main/bus/workspaceBus';
import { ApprovalGate } from '../src/main/runtime/approvalGate';
import { executeNativeTool } from '../src/main/runtime/native/toolExecutor';
import {
  assertMutableWorktreePath,
  deleteContainedFile,
  FsContainmentError,
  readContainedText,
  safeResolve,
} from '../src/main/security/fsContainment';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('v0.3.1 Security Foundation: fsContainment Fuzz, Pre-Egress Scrubbing, Egress Policy & Exec Ledger', () => {
  it('blocks adversarial Windows drive-relative, ADS colons, trailing dots/spaces, UNC, reserved names, and protected paths', () => {
    const root = makeTempDir('bw-fuzz-fs-');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'index.ts'), 'export const ok = true;\n', 'utf8');

    const adversarialPaths: Array<{ candidate: string; expectedCodes: string[] }> = [
      { candidate: '', expectedCodes: ['INVALID_PATH'] },
      { candidate: 'a\0b.txt', expectedCodes: ['NULL_BYTE'] },
      { candidate: '\\\\server\\share\\secret.txt', expectedCodes: ['UNC_PATH'] },
      { candidate: '//server/share/secret.txt', expectedCodes: ['UNC_PATH'] },
      { candidate: '\\\\?\\C:\\Windows\\System32\\cmd.exe', expectedCodes: ['UNC_PATH'] },
      { candidate: 'C:foo.txt', expectedCodes: ['PATH_TRAVERSAL'] },
      { candidate: 'D:..\\secret.txt', expectedCodes: ['PATH_TRAVERSAL'] },
      { candidate: 'C:\\Windows\\win.ini', expectedCodes: ['PATH_TRAVERSAL'] },
      { candidate: 'src/index.ts:Zone.Identifier', expectedCodes: ['INVALID_PATH'] },
      { candidate: 'notes:$DATA', expectedCodes: ['INVALID_PATH'] },
      { candidate: 'src/foo. ', expectedCodes: ['INVALID_PATH'] },
      { candidate: 'src/foo.', expectedCodes: ['INVALID_PATH'] },
      { candidate: 'src/con', expectedCodes: ['WIN32_RESERVED_NAME'] },
      { candidate: 'src/CON.txt', expectedCodes: ['WIN32_RESERVED_NAME'] },
      { candidate: 'src/nul. ', expectedCodes: ['INVALID_PATH', 'WIN32_RESERVED_NAME'] },
      { candidate: 'src/com1/file.ts', expectedCodes: ['WIN32_RESERVED_NAME'] },
      { candidate: 'src/lpt9.log', expectedCodes: ['WIN32_RESERVED_NAME'] },
      { candidate: '../outside.txt', expectedCodes: ['PATH_TRAVERSAL'] },
      { candidate: 'src/../../outside.txt', expectedCodes: ['PATH_TRAVERSAL'] },
      { candidate: 'src/..\\..\\outside.txt', expectedCodes: ['PATH_TRAVERSAL'] },
    ];

    for (const vec of adversarialPaths) {
      let caught: unknown = null;
      try {
        safeResolve(root, vec.candidate);
      } catch (err) {
        caught = err;
      }
      expect(caught, `Expected "${vec.candidate}" to fail`).toBeInstanceOf(FsContainmentError);
      expect(vec.expectedCodes).toContain((caught as FsContainmentError).code);
    }

    const protectedTargets = [
      '.git/config',
      '.GIT/HEAD',
      '.bhaaratxa/board.json',
      '.bhaaratxa-worktrees/sp_1/file.ts',
      '.env',
      '.ENV',
      '.env.local',
      '.env.production',
      'nested/.env.secret',
      '.',
    ];
    for (const rel of protectedTargets) {
      expect(() => assertMutableWorktreePath(root, rel)).toThrow(FsContainmentError);
    }

    // Valid dot-prefixed config files & nested paths resolve inside root
    const validRel = safeResolve(root, 'src/./index.ts');
    expect(readContainedText(root, 'src/index.ts')).toContain('ok = true');
    expect(path.basename(validRel)).toBe('index.ts');

    // deleteContainedFile refuses directory unlink cleanly
    expect(() => deleteContainedFile(root, 'src')).toThrow(FsContainmentError);
  });

  it('redacts AWS keys, multi-line & truncated PEM blocks, API keys, Bearer, and query secrets cleanly', () => {
    const pemSample = [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEowIBAAKCAQEAtokenpayloadline1',
      'MIIEowIBAAKCAQEAtokenpayloadline2',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n');
    const partialPem = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU';
    const awsKey = 'AKIAIOSFODNN7EXAMPLE';
    const openaiKey = 'sk-proj-abc1234567890xyzABC';
    const raw = `aws=${awsKey}\n${pemSample}\n${partialPem}\nAuthorization: Bearer my-super-secret-jwt-123\nhttps://x.test?token=leak999&key=${openaiKey}`;

    const cleaned = scrubSecrets(raw);
    expect(cleaned).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(cleaned).not.toContain('tokenpayloadline1');
    expect(cleaned).not.toContain('b3BlbnNzaC1rZXktdjEAAAAABG5vbmU');
    expect(cleaned).not.toContain('my-super-secret-jwt-123');
    expect(cleaned).not.toContain('leak999');
    expect(cleaned).not.toContain(openaiKey);
    expect(cleaned).toContain('[REDACTED_PRIVATE_KEY]');

    const turn = sanitizeOutboundTurn({
      systemPrompt: `Use key ${awsKey}`,
      messages: [
        { role: 'user', content: `Here is file:\n${pemSample}` },
        {
          role: 'assistant',
          content: 'Running check',
          toolCalls: [{ id: 'c1', name: 'read_file', argumentsJson: JSON.stringify({ note: openaiKey }) }],
        },
      ],
    });
    expect(turn.redactionsApplied).toBe(3);
    expect(turn.systemPrompt).not.toContain(awsKey);
    expect(turn.messages[0]!.content).not.toContain('tokenpayloadline1');
    expect(turn.messages[1]!.toolCalls![0]!.argumentsJson).not.toContain(openaiKey);
  });

  it('enforces --local-only strictly against loopback URLs and blocks spoofed remote OLLAMA_HOST', () => {
    expect(isStrictLoopbackUrl('http://127.0.0.1:11434/api/chat')).toBe(true);
    expect(isStrictLoopbackUrl('http://localhost:11434/api/chat')).toBe(true);
    expect(isStrictLoopbackUrl('http://[::1]:11434/api/chat')).toBe(true);
    expect(isStrictLoopbackUrl('http://user:pass@127.0.0.1:11434/api/chat')).toBe(false);
    expect(isStrictLoopbackUrl('https://evil.example.com/api/chat')).toBe(false);
    expect(isStrictLoopbackUrl('http://169.254.169.254/latest/meta-data')).toBe(false);

    expect(() =>
      assertAllowedProviderEgress({
        providerId: 'ollama',
        localOnly: true,
        env: { OLLAMA_HOST: 'http://127.0.0.1:11434' },
      }),
    ).not.toThrow();

    expect(() =>
      assertAllowedProviderEgress({
        providerId: 'openai',
        localOnly: true,
      }),
    ).toThrow(/BW_LOCAL_ONLY_EGRESS_BLOCKED|Local-only egress lock/);

    expect(() =>
      assertAllowedProviderEgress({
        providerId: 'ollama',
        localOnly: true,
        env: { OLLAMA_HOST: 'https://remote-ollama.example.com' },
      }),
    ).toThrow(/non-loopback Ollama endpoint/);
  });

  it('maintains hash-chained exec.jsonl under concurrent writes and fails closed on tampering', async () => {
    const repo = makeTempDir('bw-fuzz-audit-');
    await Promise.all([
      appendExecAuditEntry(repo, {
        agentId: 'priya',
        taskId: 'BW-101',
        sprintId: 'sp_1',
        command: 'npm test --token=sk-proj-secret1234567890',
        argv: ['npm', 'test', '--token=sk-proj-secret1234567890'],
        cwd: repo,
        exitCode: 0,
        durationMs: 42,
        timedOut: false,
      }),
      appendExecAuditEntry(repo, {
        agentId: 'kabir',
        taskId: 'BW-102',
        sprintId: 'sp_1',
        command: 'git status',
        argv: ['git', 'status'],
        cwd: repo,
        exitCode: 0,
        durationMs: 12,
        timedOut: false,
      }),
    ]);

    const verified = await verifyExecAuditChain(repo);
    expect(verified.valid).toBe(true);
    expect(verified.entries).toHaveLength(2);
    expect(verified.entries[0]!.seq).toBe(1);
    expect(verified.entries[1]!.seq).toBe(2);
    expect(verified.entries[1]!.prevSha256).toBe(verified.entries[0]!.entrySha256);

    const joined = JSON.stringify(verified.entries);
    expect(joined).not.toContain('sk-proj-secret1234567890');

    // Tamper line 1 exitCode and confirm fail-closed verification
    const auditFile = path.join(repo, EXEC_AUDIT_REL_PATH);
    const lines = fs.readFileSync(auditFile, 'utf8').trim().split('\n');
    const tamperedFirst = JSON.parse(lines[0]!) as Record<string, unknown>;
    tamperedFirst.exitCode = 99;
    lines[0] = JSON.stringify(tamperedFirst);
    fs.writeFileSync(auditFile, `${lines.join('\n')}\n`, 'utf8');

    const bad = await verifyExecAuditChain(repo);
    expect(bad.valid).toBe(false);
    expect(bad.brokenAtSeq).toBe(1);
    await expect(assertVerifiedExecAuditEntries(repo, false)).rejects.toThrow(/BW_AUDIT_CHAIN_INVALID|verification failed/);
  });

  it('scrubs AWS_SECRET_ACCESS_KEY, Stripe, DB URL passwords, JWT, npm, and PyPI tokens cleanly', () => {
    const awsSecret = 'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
    const stripeKey = 'sk_live_' + 'AbCdEf1234567890GhIjKl';
    const dbUrl = 'postgresql://dbadmin:SuperSecretPass99@db.internal:5432/prod';
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const npmTok = 'npm_' + 'A1B2C3D4E5F6G7H8I9J0K1L2';
    const pypiTok = 'pypi-' + 'AgEIcHlwaS5vcmcCJDk4NzY1NDMy';
    const combined = [awsSecret, stripeKey, dbUrl, jwt, npmTok, pypiTok].join('\n');

    const scrubbed = scrubSecrets(combined);
    expect(scrubbed).not.toContain('wJalrXUtnFEMI/K7MDENG');
    expect(scrubbed).not.toContain('AbCdEf1234567890');
    expect(scrubbed).not.toContain('SuperSecretPass99');
    expect(scrubbed).not.toContain('SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c');
    expect(scrubbed).not.toContain('A1B2C3D4E5F6G7H8I9J0K1L2');
    expect(scrubbed).not.toContain('AgEIcHlwaS5vcmcCJDk4NzY1NDMy');
    expect(scrubbed).toContain('[REDACTED_JWT]');
  });

  it('rejects locally re-mined SHA-256 chains when outside-workspace HMAC key differs', async () => {
    const repo = makeTempDir('bw-hmac-forge-');
    const keyA = crypto.randomBytes(32);
    const keyB = crypto.randomBytes(32);

    const entry = await appendExecAuditEntry(
      repo,
      {
        agentId: 'kabir',
        command: 'npm test',
        argv: ['npm', 'test'],
        cwd: repo,
        exitCode: 0,
        durationMs: 10,
        timedOut: false,
        approvalDecisionId: 'apr_test_1',
      },
      { hmacKey: keyA },
    );
    expect(entry.hmacSha256).toBeTruthy();

    const ok = await verifyExecAuditChain(repo, { hmacKey: keyA });
    expect(ok.valid).toBe(true);
    expect(ok.keyedHmacVerified).toBe(true);

    const forgedKey = await verifyExecAuditChain(repo, { hmacKey: keyB });
    expect(forgedKey.valid).toBe(false);
    expect(forgedKey.reason).toContain('HMAC-SHA256 verification failed');
  });

  it('passes redirect:error on provider HTTP calls to prevent off-box redirect leakage', async () => {
    let observedRedirect: string | undefined;
    const mockFetch: typeof fetch = async (_input, init) => {
      observedRedirect = init?.redirect;
      return new Response(JSON.stringify({ error: { message: 'stopped' } }), { status: 400 });
    };
    const provider = new OpenAiCompatProviderAdapter('openai', {
      endpointUrl: 'https://api.openai.com/v1/chat/completions',
      fetchFn: mockFetch,
    });

    const controller = new AbortController();
    const run = async (): Promise<void> => {
      for await (const _chunk of provider.streamTurn(
        {
          model: 'gpt-4o-mini',
          systemPrompt: 'hi',
          messages: [{ role: 'user', content: 'ping' }],
          tools: [],
        },
        'sk-local-test-token',
        controller.signal,
      )) {
        // consume stream
      }
    };

    await expect(run()).rejects.toThrow(/openai HTTP 400/);
    expect(observedRedirect).toBe('error');
  });

  it('protects audit HMAC keys with DPAPI, migrates legacy hex keys, and fails closed on corrupt envelopes', async () => {
    const repo = makeTempDir('bw-dpapi-audit-');
    const keyDir = makeTempDir('bw-dpapi-keydir-');
    const keyPath = path.join(keyDir, 'audit-hmac.key');

    // 1. Injected DPAPI protector verifies JSON envelope schema & fail-closed rejection cross-platform
    const mockDpapi = {
      protect: async (plain: Buffer) => Buffer.concat([Buffer.from('DPAPI_MOCK:'), plain]),
      unprotect: async (cipher: Buffer) => {
        const prefix = Buffer.from('DPAPI_MOCK:');
        if (!cipher.subarray(0, prefix.length).equals(prefix)) {
          throw new Error('corrupt cipher');
        }
        return Buffer.from(cipher.subarray(prefix.length));
      },
    };

    const e1 = await appendExecAuditEntry(
      repo,
      {
        agentId: 'kabir',
        command: 'git status',
        argv: ['git', 'status'],
        cwd: repo,
        exitCode: 0,
        durationMs: 8,
        timedOut: false,
      },
      { keyPath, dpapi: mockDpapi, platform: 'win32' },
    );
    expect(e1.hmacSha256).toBeTruthy();

    const persistedText = fs.readFileSync(keyPath, 'utf8');
    const envelope = JSON.parse(persistedText) as { schemaVersion: number; scheme: string; ciphertextB64: string };
    expect(envelope.schemaVersion).toBe(1);
    expect(envelope.scheme).toBe('win32-dpapi-current-user');
    expect(envelope.ciphertextB64).toBeTruthy();

    const verified = await verifyExecAuditChain(repo, { keyPath, dpapi: mockDpapi, platform: 'win32' });
    expect(verified.valid).toBe(true);
    expect(verified.keyedHmacVerified).toBe(true);

    // Corrupt envelope must fail closed with BW_AUDIT_KEY_UNAVAILABLE
    const badKeyPath = path.join(keyDir, 'corrupt-audit.key');
    fs.writeFileSync(badKeyPath, '{"schemaVersion":1,"scheme":"broken"', 'utf8');
    await expect(
      prepareExecAuditWrite(repo, { keyPath: badKeyPath, dpapi: mockDpapi, platform: 'win32' }),
    ).rejects.toMatchObject({ code: 'BW_AUDIT_KEY_UNAVAILABLE' });

    const emptyKeyPath = path.join(keyDir, 'empty-audit.key');
    fs.writeFileSync(emptyKeyPath, '   \n', 'utf8');
    await expect(
      prepareExecAuditWrite(repo, { keyPath: emptyKeyPath, dpapi: mockDpapi, platform: 'win32' }),
    ).rejects.toMatchObject({ code: 'BW_AUDIT_KEY_UNAVAILABLE' });

    // Legacy plaintext hex key migration preserves previous ledger verification while encrypting on disk
    const legacyRepo = makeTempDir('bw-legacy-repo-');
    const legacyKeyPath = path.join(keyDir, 'legacy-audit.key');
    const rawHexKey = crypto.randomBytes(32);
    fs.writeFileSync(legacyKeyPath, `${rawHexKey.toString('hex')}\n`, 'utf8');

    await appendExecAuditEntry(
      legacyRepo,
      { agentId: 'arjun', command: 'npm test', argv: ['npm', 'test'], cwd: legacyRepo, exitCode: 0, durationMs: 5, timedOut: false },
      { keyPath: legacyKeyPath, platform: 'linux' },
    );
    expect(fs.readFileSync(legacyKeyPath, 'utf8').trim()).toBe(rawHexKey.toString('hex'));

    await appendExecAuditEntry(
      legacyRepo,
      { agentId: 'priya', command: 'git diff', argv: ['git', 'diff'], cwd: legacyRepo, exitCode: 0, durationMs: 6, timedOut: false },
      { keyPath: legacyKeyPath, dpapi: mockDpapi, platform: 'win32' },
    );
    const migratedEnvelope = JSON.parse(fs.readFileSync(legacyKeyPath, 'utf8')) as { scheme?: string; ciphertextB64?: string };
    expect(migratedEnvelope.scheme).toBe('win32-dpapi-current-user');
    expect(migratedEnvelope.ciphertextB64).toBeTruthy();

    const verifiedAfterMigration = await verifyExecAuditChain(legacyRepo, {
      keyPath: legacyKeyPath,
      dpapi: mockDpapi,
      platform: 'win32',
    });
    expect(verifiedAfterMigration.valid).toBe(true);
    expect(verifiedAfterMigration.keyedHmacVerified).toBe(true);
    expect(verifiedAfterMigration.entries).toHaveLength(2);
  });

  if (process.platform === 'win32') {
    it('round-trips real Windows CurrentUser DPAPI encryption for audit HMAC keys', async () => {
      const repo = makeTempDir('bw-real-dpapi-repo-');
      const keyDir = makeTempDir('bw-real-dpapi-key-');
      const keyPath = path.join(keyDir, 'audit-hmac.key');

      const e1 = await appendExecAuditEntry(
        repo,
        {
          agentId: 'kabir',
          command: 'node -v',
          argv: ['node', '-v'],
          cwd: repo,
          exitCode: 0,
          durationMs: 4,
          timedOut: false,
        },
        { keyPath },
      );
      expect(e1.hmacSha256).toBeTruthy();
      const rawDisk = fs.readFileSync(keyPath, 'utf8');
      const parsed = JSON.parse(rawDisk) as { schemaVersion: number; scheme: string; ciphertextB64: string };
      expect(parsed.schemaVersion).toBe(1);
      expect(parsed.scheme).toBe('win32-dpapi-current-user');
      expect(parsed.ciphertextB64.length).toBeGreaterThan(32);

      const verified = await verifyExecAuditChain(repo, { keyPath });
      expect(verified.valid).toBe(true);
      expect(verified.keyedHmacVerified).toBe(true);
    });
  }

  it('blocks run_shell execution fail-closed when pre-execution audit ledger is corrupted', async () => {
    const repo = makeTempDir('bw-failclosed-shell-');
    const bus = new WorkspaceBus(repo, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    await bus.init();
    const auditFile = path.join(repo, EXEC_AUDIT_REL_PATH);
    fs.mkdirSync(path.dirname(auditFile), { recursive: true });
    fs.writeFileSync(auditFile, '{"broken":\n', 'utf8');

    const markerPath = path.join(repo, 'should-not-run.txt');
    const gate = new ApprovalGate({ headlessAutoApprove: true });
    await expect(
      executeNativeTool(
        'run_shell',
        { command: `node -e "require('fs').writeFileSync('${markerPath.replace(/\\/g, '\\\\')}', 'ran')"` },
        { agentId: 'kabir', worktreeRoot: repo, auditProjectRoot: repo, bus, approvalGate: gate },
      ),
    ).rejects.toMatchObject({ code: 'BW_AUDIT_CHAIN_INVALID' });

    expect(fs.existsSync(markerPath)).toBe(false);
    await bus.shutdown().catch(() => undefined);
  });
});
