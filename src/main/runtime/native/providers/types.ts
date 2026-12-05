// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import net from 'node:net';
import type { ProviderId } from '@shared/busTypes';
import { BhaaratxaError, scrubSecrets } from '@shared/errors';

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 90_000;

export { scrubSecrets };

/** Parses serialized tool/SSE JSON defensively so malformed frames never crash multi-turn loops. */
export function safeParseJsonObject(raw: string): Record<string, unknown> {
  if (!raw || raw.trim().length === 0) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch {
    return { _rawMalformedJson: raw.slice(0, 1024) };
  }
}

export function resolveOllamaEndpoint(explicitUrl?: string, env: NodeJS.ProcessEnv = process.env): string {
  const candidate = explicitUrl?.trim() || env.OLLAMA_HOST?.trim();
  if (!candidate || candidate.length === 0) {
    return 'http://127.0.0.1:11434/api/chat';
  }
  const normalized = /^https?:\/\//i.test(candidate) ? candidate : `http://${candidate}`;
  if (normalized.endsWith('/api/chat')) {
    return normalized;
  }
  return `${normalized.replace(/\/+$/, '')}/api/chat`;
}

export interface ProviderMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: Array<{ id: string; name: string; argumentsJson: string }>;
}

export interface ProviderToolSpec {
  name: string;
  description: string;
  jsonSchema: Record<string, unknown>;
}

export interface ProviderTurnRequest {
  model: string;
  systemPrompt: string;
  messages: ProviderMessage[];
  tools: ProviderToolSpec[];
  maxTokens?: number;
  temperature?: number;
}

export interface ProviderStreamChunk {
  textDelta?: string;
  toolCalls?: Array<{ id: string; name: string; argumentsJson: string }>;
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheCreationTokens?: number };
  finishReason?: 'stop' | 'tool_calls' | 'length' | 'error';
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  streamTurn(req: ProviderTurnRequest, apiKey: string | null, signal: AbortSignal): AsyncIterable<ProviderStreamChunk>;
}

export class SsrfViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfViolationError';
  }
}

function isIpv4InCidr(ip: string, prefixNum: number, maskBits: number): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return false;
  }
  const value = ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
  const mask = maskBits === 0 ? 0 : (0xffffffff << (32 - maskBits)) >>> 0;
  return (value & mask) === (prefixNum & mask);
}

/** Checks if a hostname or literal IP targets loopback, link-local metadata, or private ranges. */
export function isPrivateOrMetadataHost(host: string): boolean {
  const cleaned = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (cleaned === 'localhost' || cleaned.endsWith('.localhost') || cleaned.endsWith('.local')) {
    return true;
  }
  if (cleaned === '::1' || cleaned === '::' || cleaned.startsWith('fe80:') || cleaned.startsWith('fc') || cleaned.startsWith('fd')) {
    return true;
  }
  if (cleaned.startsWith('::ffff:')) {
    return isPrivateOrMetadataHost(cleaned.slice('::ffff:'.length));
  }
  if (net.isIPv4(cleaned)) {
    return (
      isIpv4InCidr(cleaned, 0x7f000000, 8) || // 127.0.0.0/8 loopback
      isIpv4InCidr(cleaned, 0xa9fe0000, 16) || // 169.254.0.0/16 cloud metadata
      isIpv4InCidr(cleaned, 0x0a000000, 8) || // 10.0.0.0/8 private
      isIpv4InCidr(cleaned, 0xac100000, 12) || // 172.16.0.0/12 private
      isIpv4InCidr(cleaned, 0xc0a80000, 16) || // 192.168.0.0/16 private
      isIpv4InCidr(cleaned, 0x00000000, 8) || // 0.0.0.0/8 unspecified
      isIpv4InCidr(cleaned, 0x64400000, 10) // 100.64.0.0/10 CGNAT
    );
  }
  return false;
}

export function isLoopbackHost(host: string): boolean {
  const cleaned = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (cleaned === '127.0.0.1' || cleaned === 'localhost' || cleaned === '::1') {
    return true;
  }
  return net.isIPv4(cleaned) && isIpv4InCidr(cleaned, 0x7f000000, 8);
}

/** Enforces strict HTTPS + host allowlist + SSRF protections for cloud provider requests. */
export function assertAllowedCloudEndpoint(rawUrl: string, allowedHostnames: ReadonlySet<string>): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfViolationError(`Invalid provider endpoint URL "${rawUrl}".`);
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
    throw new SsrfViolationError(`Cloud provider requires clean HTTPS URL without credentials: "${rawUrl}".`);
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!allowedHostnames.has(hostname) || isPrivateOrMetadataHost(hostname)) {
    throw new SsrfViolationError(`Blocked non-allowlisted or internal endpoint host "${hostname}".`);
  }
  return parsed;
}

/** Enforces loopback-only default and strict metadata IP blocking for local/optional remote Ollama endpoints. */
export function assertSafeOllamaEndpoint(rawUrl: string, allowRemoteEndpoint = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfViolationError(`Invalid Ollama URL "${rawUrl}".`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfViolationError(`Ollama endpoint must use http:// or https://: "${rawUrl}".`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new SsrfViolationError('Ollama endpoint must not embed credentials.');
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIPv4(host) && isIpv4InCidr(host, 0xa9fe0000, 16)) {
    throw new SsrfViolationError(`Link-local/cloud metadata address blocked (${host}).`);
  }
  if (host.startsWith('fe80:')) {
    throw new SsrfViolationError(`IPv6 link-local metadata address blocked (${host}).`);
  }
  if (!allowRemoteEndpoint && !isLoopbackHost(host)) {
    throw new SsrfViolationError(
      `Non-loopback Ollama endpoint "${host}" blocked by default; opt in explicitly to enable remote hosts.`,
    );
  }
  return parsed;
}

/** Shared SSE frame iterator decoding `event:` / `data:` blocks with an idle-chunk timeout. */
export async function* iterateSseFrames(
  body: ReadableStream<Uint8Array> | null,
  idleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS,
): AsyncIterable<{ event: string; data: string }> {
  if (!body) {
    return;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const readNextWithTimeout = async () => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            void reader.cancel().catch(() => undefined);
            reject(
              new BhaaratxaError({
                code: 'BW_STREAM_IDLE_TIMEOUT',
                what: `Provider stream stalled with no data for ${idleTimeoutMs}ms.`,
                fix: 'Retry the request or verify upstream provider availability.',
                recovery: { safeToRetry: true, sideEffects: 'none' },
              }),
            );
          }, idleTimeoutMs);
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };

  try {
    while (true) {
      const { value, done } = await readNextWithTimeout();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const frame = parseSseBlock(block);
        if (frame) {
          yield frame;
        }
        boundary = buffer.indexOf('\n\n');
      }
    }
    const tail = (buffer + decoder.decode()).trim();
    if (tail.length > 0) {
      const frame = parseSseBlock(tail);
      if (frame) {
        yield frame;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function parseSseBlock(block: string): { event: string; data: string } | null {
  let event = 'message';
  const dataLines: string[] = [];

  for (const line of block.split('\n')) {
    if (line.startsWith(':') || line.trim().length === 0) {
      continue;
    }
    if (line.startsWith('event:')) {
      event = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) {
    return null;
  }
  return { event, data: dataLines.join('\n') };
}

/** Shared newline-delimited JSON iterator for Ollama streaming responses with idle-chunk timeout. */
export async function* iterateNdjsonObjects(
  body: ReadableStream<Uint8Array> | null,
  idleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS,
): AsyncIterable<Record<string, unknown>> {
  if (!body) {
    return;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const readNextWithTimeout = async () => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            void reader.cancel().catch(() => undefined);
            reject(
              new BhaaratxaError({
                code: 'BW_STREAM_IDLE_TIMEOUT',
                what: `Ollama stream stalled with no data for ${idleTimeoutMs}ms.`,
                fix: 'Check local Ollama service health and retry.',
                recovery: { safeToRetry: true, sideEffects: 'none' },
              }),
            );
          }, idleTimeoutMs);
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };

  try {
    while (true) {
      const { value, done } = await readNextWithTimeout();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        if (line.length > 0) {
          yield JSON.parse(line) as Record<string, unknown>;
        }
        newlineIdx = buffer.indexOf('\n');
      }
    }
    const finalLine = (buffer + decoder.decode()).trim();
    if (finalLine.length > 0) {
      yield JSON.parse(finalLine) as Record<string, unknown>;
    }
  } finally {
    reader.releaseLock();
  }
}
