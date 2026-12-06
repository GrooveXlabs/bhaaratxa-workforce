// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import {
  assertAllowedCloudEndpoint,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  iterateSseFrames,
  safeParseJsonObject,
  scrubSecrets,
  type ProviderAdapter,
  type ProviderStreamChunk,
  type ProviderTurnRequest,
} from './types';

const ANTHROPIC_HOSTS = new Set(['api.anthropic.com']);
const ANTHROPIC_VERSION = '2023-06-01';

export interface AnthropicAdapterOptions {
  endpointUrl?: string;
  fetchFn?: typeof fetch;
  allowMockEndpoint?: boolean;
  streamIdleTimeoutMs?: number;
}

/**
 * Anthropic `/v1/messages` SSE streaming adapter supporting `text_delta`,
 * `input_json_delta` tool-use assembly, and prompt-cache token accounting.
 */
export class AnthropicProviderAdapter implements ProviderAdapter {
  readonly id = 'anthropic' as const;
  private readonly endpointUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly allowMockEndpoint: boolean;
  private readonly streamIdleTimeoutMs: number;

  constructor(options: AnthropicAdapterOptions = {}) {
    this.endpointUrl = options.endpointUrl ?? 'https://api.anthropic.com/v1/messages';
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
      throw new Error('Anthropic API key is required for Native BYOK execution.');
    }

    const url = this.allowMockEndpoint
      ? new URL(this.endpointUrl)
      : assertAllowedCloudEndpoint(this.endpointUrl, ANTHROPIC_HOSTS);

    const messages = req.messages.map((m) => {
      if (m.role === 'tool') {
        return {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: m.toolCallId ?? '', content: m.content }],
        };
      }
      if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
        const blocks: Array<Record<string, unknown>> = [];
        if (m.content.length > 0) blocks.push({ type: 'text', text: m.content });
        for (const tc of m.toolCalls) {
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input: safeParseJsonObject(tc.argumentsJson || '{}'),
          });
        }
        return { role: 'assistant', content: blocks };
      }
      return { role: m.role, content: m.content };
    });

    const payload = {
      model: req.model,
      system: req.systemPrompt,
      max_tokens: req.maxTokens ?? 4096,
      stream: true,
      messages,
      ...(req.tools.length > 0
        ? {
            tools: req.tools.map((t) => ({
              name: t.name,
              description: t.description,
              input_schema: t.jsonSchema,
            })),
          }
        : {}),
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    };

    const response = await this.fetchFn(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Anthropic HTTP ${response.status}: ${scrubSecrets(errText).slice(0, 400)}`);
    }

    const toolBlocks = new Map<number, { id: string; name: string; jsonBuf: string }>();
    let inputTokens = 0;
    let cacheReadTokens = 0;
    let cacheCreationTokens = 0;

    for await (const frame of iterateSseFrames(response.body, this.streamIdleTimeoutMs)) {
      let parsed: {
        type?: string;
        index?: number;
        message?: { usage?: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } };
        content_block?: { type?: string; id?: string; name?: string };
        delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
        usage?: { output_tokens?: number };
      };
      try {
        parsed = JSON.parse(frame.data) as typeof parsed;
      } catch {
        continue;
      }

      const evtType = parsed.type ?? frame.event;
      if (evtType === 'message_start' && parsed.message?.usage) {
        inputTokens = parsed.message.usage.input_tokens ?? 0;
        cacheReadTokens = parsed.message.usage.cache_read_input_tokens ?? 0;
        cacheCreationTokens = parsed.message.usage.cache_creation_input_tokens ?? 0;
      } else if (evtType === 'content_block_start' && parsed.content_block?.type === 'tool_use') {
        const idx = parsed.index ?? 0;
        toolBlocks.set(idx, {
          id: parsed.content_block.id ?? `ant_${idx}`,
          name: parsed.content_block.name ?? '',
          jsonBuf: '',
        });
      } else if (evtType === 'content_block_delta' && parsed.delta) {
        if (parsed.delta.type === 'text_delta' && parsed.delta.text) {
          yield { textDelta: parsed.delta.text };
        } else if (parsed.delta.type === 'input_json_delta' && parsed.delta.partial_json) {
          const blk = toolBlocks.get(parsed.index ?? 0);
          if (blk) blk.jsonBuf += parsed.delta.partial_json;
        }
      } else if (evtType === 'content_block_stop') {
        const idx = parsed.index ?? 0;
        const blk = toolBlocks.get(idx);
        if (blk) {
          toolBlocks.delete(idx);
          yield {
            toolCalls: [{ id: blk.id, name: blk.name, argumentsJson: blk.jsonBuf || '{}' }],
          };
        }
      } else if (evtType === 'message_delta') {
        const stopReason = parsed.delta?.stop_reason;
        yield {
          usage: {
            inputTokens,
            outputTokens: parsed.usage?.output_tokens ?? 0,
            cacheReadTokens,
            cacheCreationTokens,
          },
          finishReason:
            stopReason === 'tool_use'
              ? 'tool_calls'
              : stopReason === 'max_tokens'
                ? 'length'
                : 'stop',
        };
      }
    }
  }
}
