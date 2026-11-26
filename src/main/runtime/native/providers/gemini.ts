/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import crypto from 'node:crypto';
import {
  assertAllowedCloudEndpoint,
  iterateSseFrames,
  type ProviderAdapter,
  type ProviderStreamChunk,
  type ProviderTurnRequest,
} from './types';

const GEMINI_HOSTS = new Set(['generativelanguage.googleapis.com']);
const SAFE_MODEL_RE = /^[a-zA-Z0-9._-]+$/;

export interface GeminiAdapterOptions {
  baseOrigin?: string;
  fetchFn?: typeof fetch;
  allowMockEndpoint?: boolean;
}

/**
 * Gemini streaming REST adapter (`gemini-2.5-flash` / `gemini-3.8-flash`).
 * Strictly transmits the API key in the `x-goog-api-key` HTTP header, never URL query params.
 */
export class GeminiProviderAdapter implements ProviderAdapter {
  readonly id = 'gemini' as const;
  private readonly baseOrigin: string;
  private readonly fetchFn: typeof fetch;
  private readonly allowMockEndpoint: boolean;

  constructor(options: GeminiAdapterOptions = {}) {
    this.baseOrigin = options.baseOrigin ?? 'https://generativelanguage.googleapis.com';
    this.fetchFn = options.fetchFn ?? fetch;
    this.allowMockEndpoint = options.allowMockEndpoint ?? false;
  }

  async *streamTurn(
    req: ProviderTurnRequest,
    apiKey: string | null,
    signal: AbortSignal,
  ): AsyncIterable<ProviderStreamChunk> {
    if (!apiKey || apiKey.trim().length === 0) {
      throw new Error('Gemini API key is required for Native BYOK execution.');
    }
    if (!SAFE_MODEL_RE.test(req.model)) {
      throw new Error(`Invalid Gemini model identifier "${req.model}".`);
    }

    const endpointRaw = `${this.baseOrigin.replace(/\/+$/, '')}/v1beta/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`;
    const url = this.allowMockEndpoint
      ? new URL(endpointRaw)
      : assertAllowedCloudEndpoint(endpointRaw, GEMINI_HOSTS);

    const contents = req.messages.map((msg) => {
      if (msg.role === 'tool') {
        return {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: msg.toolName ?? 'tool',
                response: { result: msg.content },
              },
            },
          ],
        };
      }
      if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
        const parts: Array<Record<string, unknown>> = [];
        if (msg.content.length > 0) {
          parts.push({ text: msg.content });
        }
        for (const tc of msg.toolCalls) {
          parts.push({
            functionCall: {
              name: tc.name,
              args: JSON.parse(tc.argumentsJson || '{}') as Record<string, unknown>,
            },
          });
        }
        return { role: 'model', parts };
      }
      return {
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.content }],
      };
    });

    const payload = {
      systemInstruction: { parts: [{ text: req.systemPrompt }] },
      contents,
      tools: req.tools.length > 0
        ? [
            {
              functionDeclarations: req.tools.map((t) => ({
                name: t.name,
                description: t.description,
                parameters: t.jsonSchema,
              })),
            },
          ]
        : undefined,
      generationConfig: {
        ...(req.maxTokens !== undefined ? { maxOutputTokens: req.maxTokens } : {}),
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      },
    };

    const response = await this.fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(`Gemini HTTP ${response.status}: ${errBody.slice(0, 400)}`);
    }

    for await (const frame of iterateSseFrames(response.body)) {
      if (frame.data === '[DONE]') {
        break;
      }
      const parsed = JSON.parse(frame.data) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; functionCall?: { name: string; args?: Record<string, unknown> } }> };
          finishReason?: string;
        }>;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          cachedContentTokenCount?: number;
        };
      };

      const candidate = parsed.candidates?.[0];
      const toolCalls: Array<{ id: string; name: string; argumentsJson: string }> = [];
      let textDelta = '';

      for (const part of candidate?.content?.parts ?? []) {
        if (typeof part.text === 'string' && part.text.length > 0) {
          textDelta += part.text;
        }
        if (part.functionCall?.name) {
          toolCalls.push({
            id: `gem_${crypto.randomUUID().slice(0, 12)}`,
            name: part.functionCall.name,
            argumentsJson: JSON.stringify(part.functionCall.args ?? {}),
          });
        }
      }

      const usage = parsed.usageMetadata
        ? {
            inputTokens: parsed.usageMetadata.promptTokenCount ?? 0,
            outputTokens: parsed.usageMetadata.candidatesTokenCount ?? 0,
            cacheReadTokens: parsed.usageMetadata.cachedContentTokenCount ?? 0,
          }
        : undefined;

      const finishReason =
        toolCalls.length > 0
          ? 'tool_calls'
          : candidate?.finishReason === 'MAX_TOKENS'
            ? 'length'
            : candidate?.finishReason
              ? 'stop'
              : undefined;

      if (textDelta || toolCalls.length > 0 || usage || finishReason) {
        yield {
          ...(textDelta ? { textDelta } : {}),
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
          ...(usage ? { usage } : {}),
          ...(finishReason ? { finishReason } : {}),
        };
      }
    }
  }
}
