// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import net from 'node:net';
import type { ProviderId } from '@shared/busTypes';
import { BhaaratxaError, scrubSecrets } from '@shared/errors';
import { resolveOllamaEndpoint, type ProviderMessage } from '../runtime/native/providers/types';

export interface OutboundEgressCheckParams {
  providerId: ProviderId;
  localOnly?: boolean;
  endpointUrl?: string;
  env?: NodeJS.ProcessEnv;
}

export interface SanitizedOutboundTurn {
  systemPrompt: string;
  messages: ProviderMessage[];
  redactionsApplied: number;
}

/**
 * Verifies whether a parsed URL targets strictly loopback interfaces (`localhost`, IPv4 `127.0.0.0/8`, IPv6 `::1`),
 * preventing `--local-only` bypass via remote `OLLAMA_HOST` or spoofed endpoint URLs.
 */
export function isStrictLoopbackUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return false;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1') {
    return true;
  }
  if (net.isIPv4(host)) {
    return host.startsWith('127.');
  }
  return false;
}

/**
 * Enforces fail-closed `--local-only` egress lock across both `NativeApiRunner` and `bw ask`.
 */
export function assertAllowedProviderEgress(params: OutboundEgressCheckParams): void {
  if (!params.localOnly) {
    return;
  }
  if (params.providerId !== 'ollama') {
    throw new BhaaratxaError({
      code: 'BW_LOCAL_ONLY_EGRESS_BLOCKED',
      what: `Local-only egress lock blocked remote provider "${params.providerId}".`,
      fix: 'Use "--provider ollama" with a loopback OLLAMA_HOST (127.0.0.1 / localhost), or omit --local-only.',
      recovery: { safeToRetry: false, sideEffects: 'none' },
      context: { providerId: params.providerId },
    });
  }

  const resolvedUrl = resolveOllamaEndpoint(params.endpointUrl, params.env ?? process.env);
  if (!isStrictLoopbackUrl(resolvedUrl)) {
    throw new BhaaratxaError({
      code: 'BW_LOCAL_ONLY_EGRESS_BLOCKED',
      what: `Local-only egress lock blocked non-loopback Ollama endpoint "${scrubSecrets(resolvedUrl)}".`,
      fix: 'Set OLLAMA_HOST=http://127.0.0.1:11434 or remove remote endpoint URL before running --local-only.',
      recovery: { safeToRetry: false, sideEffects: 'none' },
      context: { providerId: params.providerId, endpoint: scrubSecrets(resolvedUrl) },
    });
  }
}

function scrubWithCount(text: string): { text: string; changed: number } {
  const cleaned = scrubSecrets(text);
  return cleaned === text ? { text, changed: 0 } : { text: cleaned, changed: 1 };
}

/**
 * Redacts credentials, AWS keys, PEM private keys, and URL tokens from prompts and tool outputs
 * before leaving localhost to an external model provider.
 */
export function sanitizeOutboundTurn(params: {
  systemPrompt: string;
  messages: readonly ProviderMessage[];
}): SanitizedOutboundTurn {
  let redactionsApplied = 0;
  const sysRes = scrubWithCount(params.systemPrompt);
  redactionsApplied += sysRes.changed;

  const messages: ProviderMessage[] = params.messages.map((msg) => {
    const contentRes = scrubWithCount(msg.content);
    redactionsApplied += contentRes.changed;

    let toolCalls = msg.toolCalls;
    if (msg.toolCalls && msg.toolCalls.length > 0) {
      toolCalls = msg.toolCalls.map((call) => {
        const argRes = scrubWithCount(call.argumentsJson);
        redactionsApplied += argRes.changed;
        return argRes.changed > 0 ? { ...call, argumentsJson: argRes.text } : call;
      });
    }

    if (contentRes.changed === 0 && toolCalls === msg.toolCalls) {
      return msg;
    }
    return {
      ...msg,
      content: contentRes.text,
      ...(toolCalls !== undefined ? { toolCalls } : {}),
    };
  });

  return {
    systemPrompt: sysRes.text,
    messages,
    redactionsApplied,
  };
}
