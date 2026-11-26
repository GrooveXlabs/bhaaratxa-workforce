/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import crypto from 'node:crypto';
import http from 'node:http';
import { z } from 'zod';
import type { AgentActivityEvent } from '@shared/events';
import { ApprovalGate } from '../approvalGate';

export const DEFAULT_HOOK_PORT = 4920;
export const MAX_HOOK_BODY_BYTES = 1024 * 1024; // 1 MB strict limit

export const HookEventKindSchema = z.enum([
  'session.start',
  'tool.before',
  'tool.after',
  'permission.ask',
  'compact.before',
  'compact.after',
  'session.idle',
  'session.error',
  'session.end',
]);
export type HookEventKind = z.infer<typeof HookEventKindSchema>;

export const IncomingHookPayloadSchema = z.object({
  event: HookEventKindSchema,
  agentId: z.string().min(1).max(64),
  callId: z.string().min(1).max(128).optional(),
  toolName: z.string().min(1).max(128).optional(),
  summary: z.string().max(4096).optional(),
  ok: z.boolean().optional(),
  durationMs: z.number().nonnegative().optional(),
  action: z.enum(['run_shell', 'destructive_write', 'external_network', 'budget_override']).optional(),
  preview: z.string().max(4096).optional(),
  cwd: z.string().max(1024).optional(),
  mailFilename: z.string().min(1).max(256).optional(),
  errorMessage: z.string().max(4096).optional(),
});
export type IncomingHookPayload = z.infer<typeof IncomingHookPayloadSchema>;

export interface SseHookServerOptions {
  port?: number;
  bearerToken?: string;
  approvalGate: ApprovalGate;
  onActivityEvent?: (event: AgentActivityEvent) => void;
  onDeliveryProof?: (agentId: string, proofKind: 'tool.before' | 'session.idle', mailFilename?: string) => void;
  onCompactionPhase?: (agentId: string, phase: 'pre_compact' | 'post_compact') => void;
}

function timingSafeTokenMatch(expected: string, headerValue: string | undefined): boolean {
  if (!headerValue || !headerValue.startsWith('Bearer ')) {
    return false;
  }
  const actual = headerValue.slice('Bearer '.length).trim();
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(actual, 'utf8');
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function readBoundedJsonBody(req: http.IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const contentLengthRaw = req.headers['content-length'];
    if (contentLengthRaw !== undefined) {
      const declared = Number.parseInt(String(contentLengthRaw), 10);
      if (Number.isFinite(declared) && declared > maxBytes) {
        req.resume();
        reject(Object.assign(new Error('Payload exceeds 1 MB limit'), { statusCode: 413 }));
        return;
      }
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const onData = (chunk: Buffer): void => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        settled = true;
        req.off('data', onData);
        req.resume(); // Drain remaining bytes without triggering Win32 TCP RST during 413 response
        reject(Object.assign(new Error('Payload exceeds 1 MB limit'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    };

    req.on('data', onData);

    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const text = Buffer.concat(chunks, totalBytes).toString('utf8');
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function mapHookToActivityEvent(payload: IncomingHookPayload): AgentActivityEvent {
  const ts = new Date().toISOString();
  switch (payload.event) {
    case 'session.start':
      return {
        type: 'agent.lifecycle',
        ts,
        agentId: payload.agentId,
        mode: 'opencode_pty',
        state: 'working',
        detail: payload.summary,
      };
    case 'tool.before':
      return {
        type: 'tool.started',
        ts,
        agentId: payload.agentId,
        callId: payload.callId ?? `pty_${crypto.randomUUID().slice(0, 8)}`,
        toolName: payload.toolName ?? 'tool',
        summary: payload.summary ?? '',
      };
    case 'tool.after':
      return {
        type: 'tool.finished',
        ts,
        agentId: payload.agentId,
        callId: payload.callId ?? `pty_${crypto.randomUUID().slice(0, 8)}`,
        toolName: payload.toolName ?? 'tool',
        ok: payload.ok ?? true,
        durationMs: payload.durationMs ?? 0,
        summary: payload.summary ?? '',
      };
    case 'permission.ask':
      return {
        type: 'agent.lifecycle',
        ts,
        agentId: payload.agentId,
        mode: 'opencode_pty',
        state: 'waiting_approval',
        detail: payload.preview ?? payload.summary,
      };
    case 'compact.before':
      return {
        type: 'agent.lifecycle',
        ts,
        agentId: payload.agentId,
        mode: 'opencode_pty',
        state: 'compacting',
        detail: payload.summary ?? 'Compacting context window',
      };
    case 'compact.after':
      return {
        type: 'agent.lifecycle',
        ts,
        agentId: payload.agentId,
        mode: 'opencode_pty',
        state: 'working',
        detail: payload.summary ?? 'Context compaction complete',
      };
    case 'session.idle':
      return {
        type: 'agent.lifecycle',
        ts,
        agentId: payload.agentId,
        mode: 'opencode_pty',
        state: 'idle',
      };
    case 'session.error':
      return {
        type: 'agent.lifecycle',
        ts,
        agentId: payload.agentId,
        mode: 'opencode_pty',
        state: 'error',
        detail: payload.errorMessage ?? payload.summary,
      };
    case 'session.end':
      return {
        type: 'agent.lifecycle',
        ts,
        agentId: payload.agentId,
        mode: 'opencode_pty',
        state: 'stopped',
      };
  }
}

/**
 * Loopback-only HTTP & SSE hook receiver (`127.0.0.1:4920` default, `:0` collision fallback).
 * Enforces constant-time bearer verification, 1 MB payload ceilings, Zod validation,
 * and blocking HTTP long-poll resolution via `ApprovalGate`.
 */
export class SseHookServer {
  readonly bearerToken: string;
  private readonly requestedPort: number;
  private readonly approvalGate: ApprovalGate;
  private readonly onActivityEvent?: (event: AgentActivityEvent) => void;
  private readonly onDeliveryProof?: (
    agentId: string,
    proofKind: 'tool.before' | 'session.idle',
    mailFilename?: string,
  ) => void;
  private readonly onCompactionPhase?: (agentId: string, phase: 'pre_compact' | 'post_compact') => void;

  private server: http.Server | null = null;
  private boundPort: number | null = null;
  private readonly sseClients = new Set<http.ServerResponse>();

  constructor(options: SseHookServerOptions) {
    this.requestedPort = options.port ?? DEFAULT_HOOK_PORT;
    this.bearerToken = options.bearerToken ?? crypto.randomBytes(32).toString('hex');
    this.approvalGate = options.approvalGate;
    this.onActivityEvent = options.onActivityEvent;
    this.onDeliveryProof = options.onDeliveryProof;
    this.onCompactionPhase = options.onCompactionPhase;
  }

  get hookUrl(): string {
    if (this.boundPort === null) {
      throw new Error('SseHookServer has not been started.');
    }
    return `http://127.0.0.1:${this.boundPort}/hooks/event`;
  }

  get streamUrl(): string {
    if (this.boundPort === null) {
      throw new Error('SseHookServer has not been started.');
    }
    return `http://127.0.0.1:${this.boundPort}/hooks/stream`;
  }

  get port(): number | null {
    return this.boundPort;
  }

  async start(): Promise<number> {
    if (this.server) {
      return this.boundPort!;
    }

    const listenOn = (port: number): Promise<http.Server> =>
      new Promise((resolve, reject) => {
        const srv = http.createServer((req, res) => {
          void this.handleRequest(req, res);
        });
        srv.once('error', reject);
        srv.listen(port, '127.0.0.1', () => {
          srv.removeListener('error', reject);
          resolve(srv);
        });
      });

    try {
      this.server = await listenOn(this.requestedPort);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE' && this.requestedPort !== 0) {
        this.server = await listenOn(0);
      } else {
        throw err;
      }
    }

    const address = this.server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Unexpected hook server address format.');
    }
    this.boundPort = address.port;
    return this.boundPort;
  }

  async stop(): Promise<void> {
    for (const res of this.sseClients) {
      res.end();
    }
    this.sseClients.clear();

    if (!this.server) {
      return;
    }
    const srv = this.server;
    this.server = null;
    this.boundPort = null;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
      srv.closeAllConnections?.();
    });
  }

  private broadcastSse(event: AgentActivityEvent): void {
    const line = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of this.sseClients) {
      if (!client.writableEnded) {
        client.write(line);
      }
    }
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!timingSafeTokenMatch(this.bearerToken, req.headers.authorization)) {
      res.writeHead(401, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    const urlPath = (req.url ?? '/').split('?')[0];

    if (req.method === 'GET' && urlPath === '/hooks/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      this.sseClients.add(res);
      req.on('close', () => {
        this.sseClients.delete(res);
      });
      return;
    }

    if (req.method === 'POST' && urlPath === '/hooks/event') {
      let rawBody: unknown;
      try {
        rawBody = await readBoundedJsonBody(req, MAX_HOOK_BODY_BYTES);
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode ?? 400;
        req.resume();
        res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Bad request' }));
        return;
      }

      const parsed = IncomingHookPayloadSchema.safeParse(rawBody);
      if (!parsed.success) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid hook payload', issues: parsed.error.issues }));
        return;
      }

      const payload = parsed.data;
      const activity = mapHookToActivityEvent(payload);
      this.onActivityEvent?.(activity);
      this.broadcastSse(activity);

      if (payload.event === 'tool.before' || payload.event === 'session.idle') {
        this.onDeliveryProof?.(payload.agentId, payload.event, payload.mailFilename);
      }

      if (payload.event === 'compact.before') {
        this.onCompactionPhase?.(payload.agentId, 'pre_compact');
      } else if (payload.event === 'compact.after') {
        this.onCompactionPhase?.(payload.agentId, 'post_compact');
      }

      if (payload.event === 'permission.ask') {
        const abortCtrl = new AbortController();
        req.on('close', () => {
          if (!res.writableEnded) {
            abortCtrl.abort();
          }
        });

        const outcome = await this.approvalGate.requestApproval({
          agentId: payload.agentId,
          action: payload.action ?? 'run_shell',
          preview: payload.preview ?? payload.summary ?? 'OpenCode permission check',
          cwd: payload.cwd ?? process.cwd(),
          signal: abortCtrl.signal,
        });

        if (res.writableEnded) {
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            decision: outcome.decision,
            approved: outcome.decision !== 'reject',
            reason: outcome.reason ?? null,
          }),
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not Found' }));
  }
}
