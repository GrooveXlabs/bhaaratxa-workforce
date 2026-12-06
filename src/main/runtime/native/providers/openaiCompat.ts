// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import {
  assertAllowedCloudEndpoint,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  iterateSseFrames,
  scrubSecrets,
  type ProviderAdapter,
  type ProviderStreamChunk,
  type ProviderTurnRequest,
} from './types';

export type OpenAiCompatProviderId = 'openai' | 'openrouter' | 'groq' | 'airouter';

const DEFAULT_BASE_URLS: Record<OpenAiCompatProviderId, string> = {
  openai: 'https://api.openai.com/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  airouter: 'https://api.airouter.in/v1/chat/completions',
};

const ALLOWED_CLOUD_HOSTS = new Set([
  'api.openai.com',
  'openrouter.ai',
  'api.groq.com',
  'api.airouter.in',
]);

export interface OpenAiCompatAdapterOptions {
  endpointUrl?: string;
  fetchFn?: typeof fetch;
  allowMockEndpoint?: boolean;
  streamIdleTimeoutMs?: number;
}

/**
 * Streaming adapter for OpenAI, OpenRouter, Groq, and AiRouter `/v1/chat/completions` endpoints
 * with strict HTTPS host allowlisting and incremental tool-call delta reassembly.
 */
export class OpenAiCompatProviderAdapter implements ProviderAdapter {
  readonly id: OpenAiCompatProviderId;
  private readonly endpointUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly allowMockEndpoint: boolean;
  private readonly streamIdleTimeoutMs: number;

  constructor(id: OpenAiCompatProviderId, options: OpenAiCompatAdapterOptions = {}) {
    this.id = id;
    this.endpointUrl = options.endpointUrl ?? DEFAULT_BASE_URLS[id];
    this.fetchFn = options.fetchFn ?? fetch;
    this.allowMockEndpoint = options.allowMockEndpoint ?? false;
    this.streamIdleTimeoutMs = options.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
  }

  async *streamTurn(
    req: ProviderTurnRequest,
    apiKey: string | null,
    signal: AbortSignal,
  ): AsyncIterable<ProviderStreamChunk> {
    if (!apiKey || apiKey.trim().length === 0) {
      throw new Error(`API key is required for provider "${this.id}".`);
    }

    const url = this.allowMockEndpoint
      ? new URL(this.endpointUrl)
      : assertAllowedCloudEndpoint(this.endpointUrl, ALLOWED_CLOUD_HOSTS);

    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: req.systemPrompt },
      ...req.messages.map((m) => {
        if (m.role === 'tool') {
          return { role: 'tool', tool_call_id: m.toolCallId ?? '', content: m.content };
        }
        if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
          return {
            role: 'assistant',
            content: m.content || null,
            tool_calls: m.toolCalls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: tc.argumentsJson },
            })),
          };
        }
        return { role: m.role, content: m.content };
      }),
    ];

    const payload = {
      model: req.model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
      ...(req.tools.length > 0
        ? {
            tools: req.tools.map((t) => ({
              type: 'function',
              function: { name: t.name, description: t.description, parameters: t.jsonSchema },
            })),
          }
        : {}),
      ...(req.maxTokens !== undefined ? { max_tokens: req.maxTokens } : {}),
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    };

    const response = await this.fetchFn(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`${this.id} HTTP ${response.status}: ${scrubSecrets(errText).slice(0, 400)}`);
    }

    const pendingCalls = new Map<number, { id: string; name: string; args: string }>();

    for await (const frame of iterateSseFrames(response.body, this.streamIdleTimeoutMs)) {
      if (frame.data === '[DONE]') {
        break;
      }
      let parsed: {
        choices?: Array<{
          delta?: {
            content?: string | null;
            tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }>;
          };
          finish_reason?: string | null;
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number };
        };
      };
      try {
        parsed = JSON.parse(frame.data) as typeof parsed;
      } catch {
        continue;
      }

      const choice = parsed.choices?.[0];
      const textDelta = choice?.delta?.content ?? undefined;

      for (const tc of choice?.delta?.tool_calls ?? []) {
        const existing = pendingCalls.get(tc.index) ?? {
          id: tc.id ?? `oai_${tc.index}`,
          name: tc.function?.name ?? '',
          args: '',
        };
        if (tc.id) existing.id = tc.id;
        if (tc.function?.name) existing.name = tc.function.name;
        if (tc.function?.arguments) existing.args += tc.function.arguments;
        pendingCalls.set(tc.index, existing);
      }

      const rawFinish = choice?.finish_reason;
      const emittedCalls =
        (rawFinish === 'tool_calls' || rawFinish === 'stop') && pendingCalls.size > 0
          ? [...pendingCalls.entries()]
              .sort(([a], [b]) => a - b)
              .map(([, v]) => ({ id: v.id, name: v.name, argumentsJson: v.args || '{}' }))
          : undefined;

      if (emittedCalls) {
        pendingCalls.clear();
      }

      const usage = parsed.usage
        ? {
            inputTokens: parsed.usage.prompt_tokens ?? 0,
            outputTokens: parsed.usage.completion_tokens ?? 0,
            cacheReadTokens: parsed.usage.prompt_tokens_details?.cached_tokens ?? 0,
          }
        : undefined;

      const finishReason =
        emittedCalls
          ? 'tool_calls'
          : rawFinish === 'length'
            ? 'length'
            : rawFinish === 'stop'
              ? 'stop'
              : undefined;

      if (textDelta || emittedCalls || usage || finishReason) {
        yield {
          ...(textDelta ? { textDelta } : {}),
          ...(emittedCalls ? { toolCalls: emittedCalls } : {}),
          ...(usage ? { usage } : {}),
          ...(finishReason ? { finishReason } : {}),
        };
      }
    }

    if (pendingCalls.size > 0) {
      const leftover = [...pendingCalls.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, v]) => ({ id: v.id, name: v.name, argumentsJson: v.args || '{}' }));
      pendingCalls.clear();
      yield {
        toolCalls: leftover,
        finishReason: 'tool_calls',
      };
    }
  }
}
