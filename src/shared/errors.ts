// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

/** Recovery contract attached to all CLI and Main-process agent-facing errors. */
export interface ErrorRecoveryHint {
  readonly safeToRetry: boolean;
  readonly sideEffects: 'none' | 'partial' | 'mutated';
  readonly retryBound?: string;
}

/** Structured error envelope shared across CLI (`--json`), IPC, and native tool failures. */
export interface CliErrorEnvelope {
  readonly ok: false;
  readonly code: string;
  readonly what: string;
  readonly fix: string;
  readonly docsUrl: string;
  readonly recovery: ErrorRecoveryHint;
  readonly context?: Record<string, unknown>;
  readonly tracePath?: string;
}

const DEFAULT_DOCS_BASE =
  'https://github.com/GrooveXlabs/bhaaratxa-workforce/blob/main/docs/ERRORS.md';

export class BhaaratxaError extends Error {
  readonly code: string;
  readonly envelope: CliErrorEnvelope;

  constructor(params: {
    code: string;
    what: string;
    fix: string;
    docsAnchor?: string;
    recovery?: Partial<ErrorRecoveryHint>;
    context?: Record<string, unknown>;
    tracePath?: string;
    cause?: unknown;
  }) {
    const cleanWhat = scrubSecrets(params.what.trim());
    const cleanFix = scrubSecrets(params.fix.trim());
    super(`${cleanFix}\n${cleanWhat}`);
    this.name = 'BhaaratxaError';
    this.code = params.code;
    this.envelope = {
      ok: false,
      code: params.code,
      what: cleanWhat,
      fix: cleanFix,
      docsUrl: params.docsAnchor ? `${DEFAULT_DOCS_BASE}#${params.docsAnchor}` : DEFAULT_DOCS_BASE,
      recovery: {
        safeToRetry: params.recovery?.safeToRetry ?? false,
        sideEffects: params.recovery?.sideEffects ?? 'none',
        ...(params.recovery?.retryBound ? { retryBound: params.recovery.retryBound } : {}),
      },
      ...(params.context ? { context: scrubRecord(params.context) } : {}),
      ...(params.tracePath ? { tracePath: params.tracePath } : {}),
    };
    if (params.cause !== undefined) {
      (this as { cause?: unknown }).cause = params.cause;
    }
  }
}

/** Masks API keys, AWS/PEM/Stripe/JWT/DB/npm/PyPI secrets, bearer tokens, URL query secrets, and key-value headers before logging or egress. */
export function scrubSecrets(input: string): string {
  if (!input) {
    return input;
  }
  return input
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[^\r\n]*[\r\n]+[A-Za-z0-9+/=]{12,})*[^\r\n]*/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    .replace(/((?:x-api-key|x-goog-api-key|authorization)\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    .replace(/((?:AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|SECRET_KEY|CLIENT_SECRET|PRIVATE_KEY|DATABASE_URL|API_KEY|AUTH_TOKEN|PASS(?:WORD|WD))\s*[:=]\s*["']?)[^\s"']+/gi, '$1[REDACTED]')
    .replace(/([?&](?:key|api_key|token|access_token|secret)=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?):\/\/[^:\s/@]+:)[^@\s]+@/gi, '$1[REDACTED]@')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(/\b(?:A(?:KIA|SIA|ROA|IDA)[0-9A-Z]{16})\b/g, '[REDACTED]')
    .replace(/\b(?:sk-[a-zA-Z0-9_-]{12,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|gsk_[a-zA-Z0-9]{16,}|ar[-_][a-zA-Z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{12,}|npm_[A-Za-z0-9]{20,}|pypi-[A-Za-z0-9_-]{20,})/g, '[REDACTED]');
}

function scrubRecord(record: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(record)) {
    if (typeof val === 'string') {
      clean[key] = /key|token|secret|password|auth/i.test(key) ? '[REDACTED]' : scrubSecrets(val);
    } else if (Array.isArray(val)) {
      clean[key] = val.map((item) => (typeof item === 'string' ? scrubSecrets(item) : item));
    } else {
      clean[key] = val;
    }
  }
  return clean;
}

/** Places the actionable `Fix` on the first and last lines of plain-text CLI error output. */
export function formatCliErrorText(envelope: CliErrorEnvelope): string {
  const lines = [
    `Fix: ${envelope.fix}`,
    `[${envelope.code}] ${envelope.what}`,
    `Recovery: sideEffects=${envelope.recovery.sideEffects}, safeToRetry=${String(envelope.recovery.safeToRetry)}${envelope.recovery.retryBound ? `, bound=${envelope.recovery.retryBound}` : ''}`,
    `Docs: ${envelope.docsUrl}`,
  ];
  if (envelope.tracePath) {
    lines.push(`Trace: ${envelope.tracePath}`);
  }
  lines.push(`Next: ${envelope.fix}`);
  return lines.join('\n');
}

export function toCliErrorEnvelope(err: unknown, fallbackCode = 'BW_UNEXPECTED_ERROR', tracePath?: string): CliErrorEnvelope {
  if (err instanceof BhaaratxaError) {
    if (tracePath && !err.envelope.tracePath) {
      return { ...err.envelope, tracePath };
    }
    return err.envelope;
  }
  const msg = scrubSecrets(err instanceof Error ? err.message : String(err));
  return {
    ok: false,
    code: fallbackCode,
    what: msg || 'An unexpected error occurred.',
    fix: 'Check the command arguments, workspace state, and trace log, then re-run.',
    docsUrl: `${DEFAULT_DOCS_BASE}#${fallbackCode.toLowerCase().replace(/_/g, '-')}`,
    recovery: {
      safeToRetry: false,
      sideEffects: 'partial',
    },
    ...(tracePath ? { tracePath } : {}),
  };
}
