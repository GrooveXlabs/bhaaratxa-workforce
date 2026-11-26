/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AgentActivityEvent } from '@shared/events';
import type { AgentTelemetrySnapshot, TelemetrySpanRecord } from '@shared/ipc';
import { CircuitBreaker } from '../bus/circuitBreaker';

export const OTLP_MAX_BODY_BYTES = 8 * 1024 * 1024; // 8 MB strict ceiling
export const OTLP_SPAN_RING_CAP = 200;

const PII_KEY_RE =
  /^(?:.*(?:email|account_?id|org_?id|organization|api_?key|secret|password|authorization|cookie|access_token|auth_token|bearer_token|refresh_token|id_token|session_token).*)$/i;

export interface OtlpCollectorOptions {
  busRoot?: string;
  breaker: CircuitBreaker;
  emitEvent?: (event: AgentActivityEvent) => void;
  port?: number;
}

interface AgentTelemetrySlot {
  spans: TelemetrySpanRecord[];
  cacheReadTokens: number;
  lastRecordedTotalTokens: number;
  lastRecordedUsd: number;
}

function readBoundedJsonBody(req: http.IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const contentLengthRaw = req.headers['content-length'];
    if (contentLengthRaw !== undefined) {
      const declared = Number.parseInt(String(contentLengthRaw), 10);
      if (Number.isFinite(declared) && declared > maxBytes) {
        reject(Object.assign(new Error('OTLP payload exceeds 8 MB limit'), { statusCode: 413 }));
        return;
      }
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        settled = true;
        req.destroy();
        reject(Object.assign(new Error('OTLP payload exceeds 8 MB limit'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const text = Buffer.concat(chunks, totalBytes).toString('utf8');
        const parsed = JSON.parse(text) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('Expected OTLP JSON object'), { statusCode: 400 }));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(Object.assign(new Error('Malformed OTLP JSON payload'), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

type AttrMap = Record<string, string | number | boolean>;

function parseOtlpAttributes(rawAttrs: unknown): AttrMap {
  const out: AttrMap = {};
  if (!Array.isArray(rawAttrs)) {
    return out;
  }
  for (const item of rawAttrs) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { key?: unknown; value?: Record<string, unknown> };
    if (typeof rec.key !== 'string' || PII_KEY_RE.test(rec.key)) {
      continue; // Explicitly strip PII / credential attributes before ingestion
    }
    const val = rec.value;
    if (!val || typeof val !== 'object') continue;
    if (typeof val.stringValue === 'string') {
      out[rec.key] = val.stringValue.slice(0, 256);
    } else if (typeof val.intValue === 'number' || typeof val.intValue === 'string') {
      const n = Number(val.intValue);
      if (Number.isFinite(n)) out[rec.key] = n;
    } else if (typeof val.doubleValue === 'number') {
      if (Number.isFinite(val.doubleValue)) out[rec.key] = val.doubleValue;
    } else if (typeof val.boolValue === 'boolean') {
      out[rec.key] = val.boolValue;
    }
  }
  return out;
}

function readNumAttr(attrs: AttrMap, ...keys: string[]): number {
  for (const k of keys) {
    const v = attrs[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      return v;
    }
  }
  return 0;
}

function readStrAttr(attrs: AttrMap, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = attrs[k];
    if (typeof v === 'string' && v.trim().length > 0) {
      return v.trim();
    }
  }
  return undefined;
}

/**
 * PII-free loopback OTLP/HTTP JSON collector (`127.0.0.1:<port>`) enforcing an 8 MB body ceiling,
 * strict PII attribute stripping, bounded 200-span ring buffers per agent, deduplicated `cost-ledger.jsonl`
 * persistence, and live `CircuitBreaker` telemetry feeding.
 */
export class LoopbackOtlpCollector {
  private readonly busRoot?: string;
  private readonly breaker: CircuitBreaker;
  private readonly emitEvent?: (event: AgentActivityEvent) => void;
  private readonly requestedPort: number;

  private server: http.Server | null = null;
  private boundPort: number | null = null;
  private readonly agents = new Map<string, AgentTelemetrySlot>();
  private writeChain: Promise<void> = Promise.resolve();

  constructor(options: OtlpCollectorOptions) {
    this.busRoot = options.busRoot;
    this.breaker = options.breaker;
    this.emitEvent = options.emitEvent;
    this.requestedPort = options.port ?? 0;
  }

  get endpointUrl(): string | null {
    return this.boundPort !== null ? `http://127.0.0.1:${this.boundPort}` : null;
  }

  async start(): Promise<string> {
    if (this.server && this.boundPort !== null) {
      return `http://127.0.0.1:${this.boundPort}`;
    }

    const srv = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(this.requestedPort, '127.0.0.1', () => {
        srv.removeListener('error', reject);
        resolve();
      });
    });

    const addr = srv.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Unexpected OTLP collector socket address');
    }
    this.server = srv;
    this.boundPort = addr.port;
    return `http://127.0.0.1:${this.boundPort}`;
  }

  async stop(): Promise<void> {
    await this.writeChain.catch(() => undefined);
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.boundPort = null;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  private getSlot(agentId: string): AgentTelemetrySlot {
    let slot = this.agents.get(agentId);
    if (!slot) {
      slot = {
        spans: [],
        cacheReadTokens: 0,
        lastRecordedTotalTokens: -1,
        lastRecordedUsd: -1,
      };
      this.agents.set(agentId, slot);
    }
    return slot;
  }

  recordUsageSample(params: {
    agentId: string;
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheCreationTokens?: number;
    estimatedUsd: number;
  }): void {
    const slot = this.getSlot(params.agentId);
    slot.cacheReadTokens += Math.max(0, params.cacheReadTokens);
    const snap = this.breaker.getSnapshot(params.agentId);
    this.appendCostLedgerIfChanged(params.agentId, slot, snap.cumulativeWorkTokens, snap.cumulativeUsd);
  }

  getAgentSnapshot(agentId: string): AgentTelemetrySnapshot {
    const slot = this.agents.get(agentId);
    const snap = this.breaker.getSnapshot(agentId);
    const ws = this.breaker.getWorkspaceBudgetSnapshot();
    return {
      agentId,
      otlpEndpoint: this.endpointUrl,
      cumulativeWorkTokens: snap.cumulativeWorkTokens,
      cumulativeCacheReadTokens: slot?.cacheReadTokens ?? 0,
      cumulativeUsd: snap.cumulativeUsd,
      workspace5hTokens: ws.tokens5h,
      workspaceDailyTokens: ws.tokensDaily,
      workspaceWeeklyTokens: ws.tokensWeekly,
      workspaceMonthlyTokens: ws.tokensMonthly,
      workspaceDailyUsd: ws.dailyUsd,
      inCompactionGrace: this.breaker.isInCompactionGrace(agentId),
      recentSpans: slot ? [...slot.spans] : [],
    };
  }

  private appendCostLedgerIfChanged(
    agentId: string,
    slot: AgentTelemetrySlot,
    cumulativeWorkTokens: number,
    cumulativeUsd: number,
  ): void {
    if (!this.busRoot) return;
    const roundedUsd = Math.round(cumulativeUsd * 1_000_000) / 1_000_000;
    if (
      slot.lastRecordedTotalTokens === cumulativeWorkTokens &&
      slot.lastRecordedUsd === roundedUsd
    ) {
      return; // Deduplicate identical cumulative snapshots
    }
    slot.lastRecordedTotalTokens = cumulativeWorkTokens;
    slot.lastRecordedUsd = roundedUsd;

    const line = `${JSON.stringify({
      ts: new Date().toISOString(),
      agentId,
      workTokens: cumulativeWorkTokens,
      cacheReadTokens: slot.cacheReadTokens,
      estimatedUsd: roundedUsd,
    })}\n`;

    const ledgerPath = path.join(this.busRoot, 'cost-ledger.jsonl');
    this.writeChain = this.writeChain
      .then(async () => {
        await fs.promises.mkdir(path.dirname(ledgerPath), { recursive: true });
        await fs.promises.appendFile(ledgerPath, line, 'utf8');
      })
      .catch(() => undefined);
  }

  private ingestTracesPayload(payload: Record<string, unknown>): number {
    const resourceSpans = Array.isArray(payload.resourceSpans) ? payload.resourceSpans : [];
    let accepted = 0;

    for (const rs of resourceSpans) {
      if (!rs || typeof rs !== 'object') continue;
      const rsObj = rs as { resource?: { attributes?: unknown }; scopeSpans?: unknown[] };
      const resAttrs = parseOtlpAttributes(rsObj.resource?.attributes);
      const resAgentId = readStrAttr(resAttrs, 'bhaaratxa.agent_id', 'agent.id', 'service.instance.id');

      const scopeSpans = Array.isArray(rsObj.scopeSpans) ? rsObj.scopeSpans : [];
      for (const ss of scopeSpans) {
        if (!ss || typeof ss !== 'object') continue;
        const spans = Array.isArray((ss as { spans?: unknown[] }).spans)
          ? ((ss as { spans?: unknown[] }).spans as unknown[])
          : [];

        for (const rawSpan of spans) {
          if (!rawSpan || typeof rawSpan !== 'object') continue;
          const sp = rawSpan as {
            spanId?: unknown;
            name?: unknown;
            startTimeUnixNano?: unknown;
            endTimeUnixNano?: unknown;
            status?: { code?: unknown };
            attributes?: unknown;
          };

          const spanAttrs = parseOtlpAttributes(sp.attributes);
          const mergedAttrs: AttrMap = { ...resAttrs, ...spanAttrs };
          const agentId = readStrAttr(mergedAttrs, 'bhaaratxa.agent_id', 'agent.id') ?? resAgentId ?? 'default';
          const spanName = typeof sp.name === 'string' && sp.name.trim().length > 0 ? sp.name.trim() : 'otlp.span';
          const spanId =
            typeof sp.spanId === 'string' && sp.spanId.trim().length > 0
              ? sp.spanId.trim()
              : `sp_${crypto.randomUUID().slice(0, 8)}`;

          const startNs = Number(sp.startTimeUnixNano ?? 0);
          const endNs = Number(sp.endTimeUnixNano ?? startNs);
          const durationMs =
            Number.isFinite(startNs) && Number.isFinite(endNs) && endNs >= startNs
              ? Math.round((endNs - startNs) / 1_000_000)
              : 0;

          const status: 'ok' | 'error' = sp.status?.code === 2 ? 'error' : 'ok';
          const toolName = readStrAttr(mergedAttrs, 'tool.name', 'gen_ai.tool.name');
          const model = readStrAttr(mergedAttrs, 'gen_ai.request.model', 'model');
          const provider = readStrAttr(mergedAttrs, 'gen_ai.system', 'provider') ?? 'otlp';

          const inputTokens = readNumAttr(mergedAttrs, 'gen_ai.usage.input_tokens', 'llm.token_count.prompt', 'input_tokens');
          const outputTokens = readNumAttr(mergedAttrs, 'gen_ai.usage.output_tokens', 'llm.token_count.completion', 'output_tokens');
          const cacheReadTokens = readNumAttr(mergedAttrs, 'gen_ai.usage.cache_read_tokens', 'cache_read_tokens');
          const cacheCreationTokens = readNumAttr(mergedAttrs, 'gen_ai.usage.cache_creation_tokens', 'cache_creation_tokens');
          const estimatedUsd = readNumAttr(mergedAttrs, 'bhaaratxa.cost_usd', 'gen_ai.usage.cost_usd');

          const slot = this.getSlot(agentId);
          const ts = new Date().toISOString();
          const record: TelemetrySpanRecord = {
            spanId,
            agentId,
            spanName,
            ts,
            durationMs,
            status,
            ...(toolName ? { toolName } : {}),
            ...(model ? { model } : {}),
          };

          slot.spans.push(record);
          if (slot.spans.length > OTLP_SPAN_RING_CAP) {
            slot.spans.splice(0, slot.spans.length - OTLP_SPAN_RING_CAP);
          }

          this.emitEvent?.({
            type: 'telemetry.span',
            ts,
            agentId,
            spanId,
            spanName,
            durationMs,
            ...(toolName ? { toolName } : {}),
            status,
          });

          if (inputTokens > 0 || outputTokens > 0 || cacheReadTokens > 0 || estimatedUsd > 0) {
            slot.cacheReadTokens += cacheReadTokens;
            this.breaker.recordUsage({
              agentId,
              inputTokens,
              outputTokens,
              cacheCreationTokens,
              cacheReadTokens,
              estimatedUsd,
            });
            this.emitEvent?.({
              type: 'telemetry.usage',
              ts,
              agentId,
              provider,
              model: model ?? 'otlp',
              inputTokens,
              outputTokens,
              cacheReadTokens,
              estimatedUsd,
            });
            const snap = this.breaker.getSnapshot(agentId);
            this.appendCostLedgerIfChanged(agentId, slot, snap.cumulativeWorkTokens, snap.cumulativeUsd);
          }

          accepted += 1;
        }
      }
    }

    return accepted;
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const urlPath = (req.url ?? '/').split('?')[0];
    if (req.method !== 'POST' || (urlPath !== '/v1/traces' && urlPath !== '/v1/metrics')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not Found' }));
      return;
    }

    try {
      const payload = await readBoundedJsonBody(req, OTLP_MAX_BODY_BYTES);
      const accepted = urlPath === '/v1/traces' ? this.ingestTracesPayload(payload) : 0;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ partialSuccess: {}, accepted }));
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 400;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Bad request' }));
    }
  }
}
