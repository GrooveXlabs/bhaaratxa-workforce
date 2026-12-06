// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import crypto from 'node:crypto';
import {
  assertSafeOllamaEndpoint,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  iterateNdjsonObjects,
  resolveOllamaEndpoint,
  scrubSecrets,
  type ProviderAdapter,
  type ProviderStreamChunk,
  type ProviderTurnRequest,
} from './types';

export interface OllamaAdapterOptions {
  endpointUrl?: string;
  allowRemoteEndpoint?: boolean;
  fetchFn?: typeof fetch;
  streamIdleTimeoutMs?: number;
}

/**
 * SSRF-guarded Ollama `/api/chat` NDJSON streaming adapter.
 * Respects `OLLAMA_HOST` override while defaulting to loopback `http://127.0.0.1:11434/api/chat`
 * and always blocking link-local / cloud metadata addresses.
 */
export class OllamaProviderAdapter implements ProviderAdapter {
  readonly id = 'ollama' as const;
  private readonly explicitEndpointUrl?: string;
  private readonly allowRemoteEndpoint: boolean;
  private readonly fetchFn: typeof fetch;
  private readonly streamIdleTimeoutMs: number;

  constructor(options: OllamaAdapterOptions = {}) {
    this.explicitEndpointUrl = options.endpointUrl;
    this.allowRemoteEndpoint = options.allowRemoteEndpoint ?? false;
    this.fetchFn = options.fetchFn ?? fetch;
    this.streamIdleTimeoutMs = options.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
  }

  async *streamTurn(
    req: ProviderTurnRequest,
    _apiKey: string | null,
    signal: AbortSignal,
  ): AsyncIterable<ProviderStreamChunk> {
    const endpointUrl = resolveOllamaEndpoint(this.explicitEndpointUrl);
    const url = assertSafeOllamaEndpoint(endpointUrl, this.allowRemoteEndpoint);

    const messages = [
      { role: 'system', content: req.systemPrompt },
      ...req.messages.map((m) => {
        if (m.role === 'tool') {
          return { role: 'tool', content: m.content };
        }
        return { role: m.role, content: m.content };
      }),
    ];

    const payload = {
      model: req.model,
      messages,
      stream: true,
      ...(req.tools.length > 0
        ? {
            tools: req.tools.map((t) => ({
              type: 'function',
              function: { name: t.name, description: t.description, parameters: t.jsonSchema },
            })),
          }
        : {}),
      ...(req.temperature !== undefined ? { options: { temperature: req.temperature } } : {}),
    };

    const response = await this.fetchFn(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Ollama HTTP ${response.status}: ${scrubSecrets(errText).slice(0, 400)}`);
    }

    for await (const obj of iterateNdjsonObjects(response.body, this.streamIdleTimeoutMs)) {
      const msg = obj.message as {
        content?: string;
        tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> } }>;
      } | undefined;

      const textDelta = typeof msg?.content === 'string' && msg.content.length > 0 ? msg.content : undefined;
      const toolCalls = (msg?.tool_calls ?? [])
        .filter((tc) => Boolean(tc.function?.name))
        .map((tc) => ({
          id: `oll_${crypto.randomUUID().slice(0, 10)}`,
          name: tc.function!.name!,
          argumentsJson: JSON.stringify(tc.function?.arguments ?? {}),
        }));

      const done = obj.done === true;
      const usage = done
        ? {
            inputTokens: typeof obj.prompt_eval_count === 'number' ? obj.prompt_eval_count : 0,
            outputTokens: typeof obj.eval_count === 'number' ? obj.eval_count : 0,
          }
        : undefined;

      if (textDelta || toolCalls.length > 0 || usage || done) {
        yield {
          ...(textDelta ? { textDelta } : {}),
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
          ...(usage ? { usage } : {}),
          ...(done ? { finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop' } : {}),
        };
      }
    }
  }
}
