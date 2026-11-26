/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { SafeEntityIdSchema } from '@shared/busTypes';
import type { AgentActivityEvent } from '@shared/events';
import type { CircuitBreaker } from '../../bus/circuitBreaker';
import type { WorkspaceBus } from '../../bus/workspaceBus';
import { resolveAgyBinary, type AgyBinaryDeps } from '../../system/preflight';
import { buildScrubbedShellEnv } from '../native/toolExecutor';

export interface AgyRunParams {
  agentId: string;
  taskId: string;
  worktreeRoot: string;
  prompt: string;
  model?: string;
  conversationId?: string;
  signal?: AbortSignal;
  timeoutSeconds?: number;
}

export interface AgyRunResult {
  completed: boolean;
  haltedByBreaker: boolean;
  conversationId: string | null;
  finalResponse: string;
  error: string | null;
  exitCode: number;
}

export interface AgyRunnerOptions {
  bus: WorkspaceBus;
  breaker: CircuitBreaker;
  emitEvent: (event: AgentActivityEvent) => void;
  resolveBinaryDeps?: AgyBinaryDeps;
  spawnProcess?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
}

interface AgyStreamJsonLine {
  event?: string;
  conversation_id?: string;
  init?: {
    cwd?: string;
    tools?: string[];
    permission_mode?: string;
  };
  step_update?: {
    conversation_id?: string;
    step_index?: number;
    state?: string;
    step_type?: string;
    text_delta?: string;
    summary?: string;
    duration_seconds?: number;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      thinking_tokens?: number;
      cache_read_tokens?: number;
      total_tokens?: number;
    };
  };
  result?: {
    conversation_id?: string;
    status?: string;
    response?: string;
    error?: string;
    duration_seconds?: number;
    num_turns?: number;
    finished_reason?: string;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      thinking_tokens?: number;
      cache_read_tokens?: number;
      total_tokens?: number;
    };
  };
}

function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid || pid <= 0) {
    return;
  }
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      shell: false,
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.unref();
    return;
  }
  try {
    child.kill('SIGTERM');
  } catch {
    // Already exited.
  }
}

/**
 * First-class local Antigravity (`agy.exe`) CLI runner.
 * Spawns `agy -p ... --output-format stream-json --mode accept-edits` inside the bound task
 * git worktree using a scrubbed environment and closed stdin, streaming real NDJSON step updates,
 * tool executions, token telemetry, and conversation IDs back to the Command Center.
 */
export class AgyRunner {
  private readonly bus: WorkspaceBus;
  private readonly breaker: CircuitBreaker;
  private readonly emitEvent: (event: AgentActivityEvent) => void;
  private readonly resolveBinaryDeps?: AgyBinaryDeps;
  private readonly spawnProcess: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  private readonly activeChildren = new Map<string, ChildProcess>();

  constructor(options: AgyRunnerOptions) {
    this.bus = options.bus;
    this.breaker = options.breaker;
    this.emitEvent = options.emitEvent;
    this.resolveBinaryDeps = options.resolveBinaryDeps;
    this.spawnProcess =
      options.spawnProcess ??
      ((command, args, spawnOptions) => spawn(command, args, spawnOptions));
  }

  hasActiveRun(agentId: string): boolean {
    return this.activeChildren.has(agentId);
  }

  stopAgent(agentId: string): void {
    const child = this.activeChildren.get(agentId);
    if (child) {
      killProcessTree(child);
    }
  }

  stopAll(): void {
    for (const child of this.activeChildren.values()) {
      killProcessTree(child);
    }
    this.activeChildren.clear();
  }

  async runTask(params: AgyRunParams): Promise<AgyRunResult> {
    SafeEntityIdSchema.parse(params.agentId);
    SafeEntityIdSchema.parse(params.taskId);

    if (params.signal?.aborted) {
      throw new Error(`AGY task "${params.taskId}" was aborted prior to spawn.`);
    }

    const agyBinary = await resolveAgyBinary(this.resolveBinaryDeps);
    if (params.signal?.aborted) {
      throw new Error(`AGY task "${params.taskId}" was aborted prior to spawn.`);
    }
    const timeoutSeconds = Math.max(30, Math.min(1800, params.timeoutSeconds ?? 600));
    const args = [
      '-p',
      params.prompt,
      '--output-format',
      'stream-json',
      '--mode',
      'accept-edits',
      '--disable-slash-commands',
      '--print-timeout',
      `${timeoutSeconds}s`,
    ];
    if (params.model?.trim()) {
      args.push('--model', params.model.trim());
    }
    if (params.conversationId?.trim()) {
      args.push('--conversation', params.conversationId.trim());
    }

    const useCmdWrapper = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(agyBinary);
    const command = useCmdWrapper ? process.env.COMSPEC || 'cmd.exe' : agyBinary;
    const spawnArgs = useCmdWrapper ? ['/d', '/s', '/c', agyBinary, ...args] : args;

    this.emitEvent({
      type: 'agent.lifecycle',
      ts: new Date().toISOString(),
      agentId: params.agentId,
      mode: 'agy_cli',
      state: 'spawning',
      detail: `Spawning AGY CLI (${agyBinary}) for task ${params.taskId}`,
    });

    await this.bus.updateCursor(params.agentId, {
      activeTaskId: params.taskId,
      activeWorktreePath: params.worktreeRoot,
      lastTurnAt: new Date().toISOString(),
    });

    return new Promise<AgyRunResult>((resolve, reject) => {
      const child = this.spawnProcess(command, spawnArgs, {
        cwd: params.worktreeRoot,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: buildScrubbedShellEnv(),
      });

      this.activeChildren.set(params.agentId, child);

      let stdoutLineBuf = '';
      let thoughtDeltaBuf = '';
      let stderrTail = '';
      let conversationId: string | null = params.conversationId ?? null;
      let finalResponse = '';
      let resultStatus: string | null = null;
      let resultError: string | null = null;
      let haltedByBreaker = false;
      let fileOrToolSuccessCount = 0;
      const openTools = new Map<number, { callId: string; toolName: string; summary: string; startedMs: number }>();

      const flushThoughtBuffer = (streaming = false): void => {
        const text = thoughtDeltaBuf.trim();
        thoughtDeltaBuf = '';
        if (!text) return;
        this.emitEvent({
          type: 'agent.thought',
          ts: new Date().toISOString(),
          agentId: params.agentId,
          text,
          streaming,
        });
      };

      const onAbort = (): void => {
        killProcessTree(child);
      };
      params.signal?.addEventListener('abort', onAbort, { once: true });

      const processLine = (rawLine: string): void => {
        const line = rawLine.trim();
        if (!line) return;

        if (!line.startsWith('{')) {
          this.emitEvent({
            type: 'agent.thought',
            ts: new Date().toISOString(),
            agentId: params.agentId,
            text: line,
            streaming: true,
          });
          return;
        }

        let parsed: AgyStreamJsonLine;
        try {
          parsed = JSON.parse(line) as AgyStreamJsonLine;
        } catch {
          this.emitEvent({
            type: 'agent.thought',
            ts: new Date().toISOString(),
            agentId: params.agentId,
            text: line,
            streaming: true,
          });
          return;
        }

        if (parsed.conversation_id) {
          conversationId = parsed.conversation_id;
        }

        if (parsed.event === 'init') {
          this.emitEvent({
            type: 'agent.lifecycle',
            ts: new Date().toISOString(),
            agentId: params.agentId,
            mode: 'agy_cli',
            state: 'working',
            detail: `AGY session active (${conversationId ?? 'local'}, mode=${parsed.init?.permission_mode ?? 'accept-edits'})`,
          });
          return;
        }

        if (parsed.event === 'step_update' && parsed.step_update) {
          const step = parsed.step_update;
          if (step.conversation_id) conversationId = step.conversation_id;
          const stepType = step.step_type ?? 'step';
          const stepIdx = step.step_index ?? 0;

          if (stepType === 'user_input') {
            return;
          }

          if (stepType === 'agent_response' || stepType === 'agent_thinking' || stepType === 'thought') {
            if (step.text_delta) {
              thoughtDeltaBuf += step.text_delta;
            }
            if (step.state === 'DONE' || thoughtDeltaBuf.length >= 256 || thoughtDeltaBuf.includes('\n')) {
              flushThoughtBuffer(step.state !== 'DONE');
            }
            return;
          }

          flushThoughtBuffer(true);
          const callId = `agy_${params.taskId}_${stepIdx}`;
          const summary = step.summary ?? step.text_delta ?? stepType;
          if (step.state === 'ACTIVE' && !openTools.has(stepIdx)) {
            openTools.set(stepIdx, { callId, toolName: stepType, summary, startedMs: Date.now() });
            this.emitEvent({
              type: 'tool.started',
              ts: new Date().toISOString(),
              agentId: params.agentId,
              callId,
              toolName: stepType,
              summary,
            });
          } else if (step.state === 'DONE' || step.state === 'ERROR') {
            const started = openTools.get(stepIdx);
            if (!started) {
              this.emitEvent({
                type: 'tool.started',
                ts: new Date().toISOString(),
                agentId: params.agentId,
                callId,
                toolName: stepType,
                summary,
              });
            }
            openTools.delete(stepIdx);
            const ok = step.state === 'DONE';
            if (ok) {
              fileOrToolSuccessCount += 1;
            }
            const durationMs =
              typeof step.duration_seconds === 'number'
                ? Math.max(0, Math.round(step.duration_seconds * 1_000))
                : started
                  ? Math.max(0, Date.now() - started.startedMs)
                  : 0;
            this.emitEvent({
              type: 'tool.finished',
              ts: new Date().toISOString(),
              agentId: params.agentId,
              callId,
              toolName: started?.toolName ?? stepType,
              ok,
              durationMs,
              summary: started?.summary ?? summary,
            });
          }
          return;
        }

        if (parsed.event === 'result' && parsed.result) {
          flushThoughtBuffer(false);
          const res = parsed.result;
          if (res.conversation_id) conversationId = res.conversation_id;
          resultStatus = res.status ?? null;
          finalResponse = res.response ?? '';
          resultError = res.error ?? null;

          if (res.usage) {
            const inputTokens = res.usage.input_tokens ?? 0;
            const outputTokens = res.usage.output_tokens ?? 0;
            const thinkingTokens = res.usage.thinking_tokens ?? 0;
            const cacheReadTokens = res.usage.cache_read_tokens ?? 0;
            this.emitEvent({
              type: 'telemetry.usage',
              ts: new Date().toISOString(),
              agentId: params.agentId,
              provider: 'agy_cli',
              model: params.model ?? 'agy-cli',
              inputTokens: inputTokens + thinkingTokens,
              outputTokens,
              cacheReadTokens,
              estimatedUsd: 0,
            });
            this.breaker.recordUsage({
              agentId: params.agentId,
              inputTokens: inputTokens + thinkingTokens,
              outputTokens,
              cacheReadTokens,
              estimatedUsd: 0,
            });
            this.breaker.recordTurnOutcome({
              agentId: params.agentId,
              outputTokens,
              fileEditsCount: /write|edit|file/i.test(finalResponse) ? 1 : 0,
              boardUpdatesCount: 0,
              taskMailCount: 0,
              distinctSuccessfulToolsCount: Math.max(fileOrToolSuccessCount, resultStatus === 'SUCCESS' ? 1 : 0),
            });
            if (this.breaker.isExecutionHalted(params.agentId)) {
              haltedByBreaker = true;
              killProcessTree(child);
            }
          }
        }
      };

      let settled = false;

      child.stdout?.on('data', (chunk: Buffer | string) => {
        const chunkStr = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        if (stdoutLineBuf.length + chunkStr.length > 2 * 1024 * 1024) {
          stdoutLineBuf = `${stdoutLineBuf}${chunkStr}`.slice(-2 * 1024 * 1024);
        } else {
          stdoutLineBuf += chunkStr;
        }
        const lines = stdoutLineBuf.split(/\r?\n/);
        stdoutLineBuf = lines.pop() ?? '';
        for (const line of lines) {
          processLine(line);
        }
      });

      child.stderr?.on('data', (chunk: Buffer | string) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        stderrTail = (stderrTail + text).slice(-4096);
        const trimmed = text.trim();
        if (trimmed) {
          this.emitEvent({
            type: 'agent.thought',
            ts: new Date().toISOString(),
            agentId: params.agentId,
            text: trimmed,
            streaming: true,
          });
        }
      });

      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        this.activeChildren.delete(params.agentId);
        params.signal?.removeEventListener('abort', onAbort);
        reject(err);
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        this.activeChildren.delete(params.agentId);
        params.signal?.removeEventListener('abort', onAbort);
        if (stdoutLineBuf.trim()) {
          processLine(stdoutLineBuf);
        }
        flushThoughtBuffer(false);

        const exitCode = code ?? 1;
        const completed =
          !params.signal?.aborted &&
          !haltedByBreaker &&
          (resultStatus === 'SUCCESS' ? exitCode === 0 : resultStatus === null && exitCode === 0);
        const errorText =
          resultError ??
          (!completed && stderrTail.trim() ? stderrTail.trim() : null) ??
          (!completed && params.signal?.aborted ? 'Aborted by operator.' : null);

        this.emitEvent({
          type: 'agent.lifecycle',
          ts: new Date().toISOString(),
          agentId: params.agentId,
          mode: 'agy_cli',
          state: params.signal?.aborted ? 'stopped' : completed ? 'idle' : 'error',
          detail: completed
            ? `Task ${params.taskId} completed via AGY CLI`
            : errorText ?? `AGY exited with code ${exitCode}`,
        });

        resolve({
          completed,
          haltedByBreaker,
          conversationId,
          finalResponse,
          error: errorText,
          exitCode,
        });
      });
    });
  }
}
