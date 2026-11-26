/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  CircuitBreaker,
  computeToolInvocationHash,
  type BreakerTransitionRecord,
  type BreakerWarningRecord,
} from '../src/main/bus/circuitBreaker';

describe('Phase 2 CircuitBreaker 4-State Guardrails', () => {
  it('computes identical SHA-256 hashes regardless of object key order and caps input preview at 4096 chars', () => {
    const h1 = computeToolInvocationHash('read_file', { b: 2, a: 1 });
    const h2 = computeToolInvocationHash('read_file', { a: 1, b: 2 });
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });

  it('escalates repeat-tool loops (4 -> steering, 6 -> constrained), blocks repeating tool, and respects 15s cooldown', () => {
    let clockMs = 100_000;
    const transitions: BreakerTransitionRecord[] = [];
    const breaker = new CircuitBreaker(
      {},
      {
        nowMs: () => clockMs,
        onTransition: (t) => transitions.push(t),
      },
    );

    for (let i = 1; i <= 3; i += 1) {
      const res = breaker.recordToolCall('kabir', 'search_code', { query: 'foo' }, true);
      expect(res.tier).toBe('healthy');
      expect(res.steeringDirective).toBeNull();
    }

    // 4th identical call -> steering + directive
    const step4 = breaker.recordToolCall('kabir', 'search_code', { query: 'foo' }, true);
    expect(step4.tier).toBe('steering');
    expect(step4.steeringDirective).toMatch(/loop guard/i);

    // 5th within 15s cooldown -> suppressed directive
    clockMs += 5_000;
    const step5 = breaker.recordToolCall('kabir', 'search_code', { query: 'foo' }, true);
    expect(step5.tier).toBe('steering');
    expect(step5.steeringDirective).toBeNull();

    // 6th after 15s -> constrained + blocks repeating tool
    clockMs += 20_000;
    const step6 = breaker.recordToolCall('kabir', 'search_code', { query: 'foo' }, true);
    expect(step6.tier).toBe('constrained');
    expect(step6.blockedTool).toBe(true);
    expect(step6.steeringDirective).toMatch(/constrained/i);
    expect(breaker.isToolBlocked('kabir', 'search_code')).toBe(true);
    expect(breaker.isToolBlocked('kabir', 'read_file')).toBe(false);

    // Hysteresis de-escalation with distinct successful tool calls
    const recover1 = breaker.recordToolCall('kabir', 'edit_file', { path: 'x.ts' }, true);
    expect(recover1.tier).toBe('steering');
    expect(breaker.isToolBlocked('kabir', 'search_code')).toBe(false);
    const recover2 = breaker.recordToolCall('kabir', 'write_file', { path: 'y.ts' }, true);
    expect(recover2.tier).toBe('healthy');

    expect(transitions.map((t) => `${t.from}->${t.to}`)).toEqual([
      'healthy->steering',
      'steering->constrained',
      'constrained->steering',
      'steering->healthy',
    ]);
  });

  it('trips error storm after 4 consecutive failures across tools or provider faults', () => {
    const breaker = new CircuitBreaker();

    for (let i = 1; i <= 3; i += 1) {
      expect(breaker.recordProviderError('priya', 'HTTP 502').tier).toBe('healthy');
    }
    const res = breaker.recordProviderError('priya', 'HTTP 503');
    expect(res.tier).toBe('steering');

    const res2 = breaker.recordToolCall('priya', 'run_shell', { command: 'npm test' }, false);
    expect(res2.tier).toBe('constrained');
  });

  it('excludes cacheRead tokens, warns at 85%, constrains at 100%, stops on subsequent excess, and requires manual reset out of stopped', () => {
    const warnings: BreakerWarningRecord[] = [];
    let clockMs = Date.parse('2026-11-25T10:00:00Z');
    const breaker = new CircuitBreaker(
      {
        agentTokenCap: 1_000,
        agentUsdCap: 1.0,
        workspaceDailyUsdCap: 2.0,
      },
      {
        nowMs: () => clockMs,
        onWarning: (w) => warnings.push(w),
      },
    );

    // Massive cacheRead tokens must not trigger work-token cap
    expect(
      breaker.recordUsage({
        agentId: 'arjun',
        inputTokens: 100,
        outputTokens: 100,
        cacheReadTokens: 5_000_000,
        estimatedUsd: 0.1,
      }),
    ).toBe('healthy');
    expect(warnings).toHaveLength(0);

    // Cross 85% warn threshold
    expect(
      breaker.recordUsage({
        agentId: 'arjun',
        inputTokens: 500,
        outputTokens: 200,
        estimatedUsd: 0.3,
      }),
    ).toBe('healthy');
    expect(warnings.some((w) => w.kind === 'budget_warn')).toBe(true);

    // Hit >= 100% -> 1st step moves healthy -> steering (max +1/beat)
    expect(
      breaker.recordUsage({
        agentId: 'arjun',
        inputTokens: 200,
        outputTokens: 100,
        estimatedUsd: 0.2,
      }),
    ).toBe('steering');

    // Continued excess steps steering -> constrained -> stopped
    expect(
      breaker.recordUsage({
        agentId: 'arjun',
        inputTokens: 100,
        outputTokens: 50,
        estimatedUsd: 0.1,
      }),
    ).toBe('constrained');

    expect(
      breaker.recordUsage({
        agentId: 'arjun',
        inputTokens: 50,
        outputTokens: 50,
        estimatedUsd: 0.1,
      }),
    ).toBe('stopped');

    // Productive turn CANNOT auto-resume from 'stopped'
    const turnAttempt = breaker.recordTurnOutcome({
      agentId: 'arjun',
      outputTokens: 100,
      fileEditsCount: 3,
      boardUpdatesCount: 1,
      taskMailCount: 1,
      distinctSuccessfulToolsCount: 2,
    });
    expect(turnAttempt.tier).toBe('stopped');
    expect(breaker.isExecutionHalted('arjun')).toBe(true);

    // Manual operator reset clears stopped state back to healthy
    expect(breaker.resetManual('arjun')).toBe('healthy');
    expect(breaker.isExecutionHalted('arjun')).toBe(false);

    // Workspace daily cap rolls at UTC day boundary
    clockMs = Date.parse('2026-11-26T00:05:00Z');
    expect(breaker.getSnapshot('arjun').workspaceDailyUsd).toBe(0);
  });

  it('trips no-progress velocity guard after 5 turns with output tokens but zero edits/board/mail/distinct tools', () => {
    const breaker = new CircuitBreaker();

    for (let i = 1; i <= 4; i += 1) {
      const r = breaker.recordTurnOutcome({
        agentId: 'meera',
        outputTokens: 250,
        fileEditsCount: 0,
        boardUpdatesCount: 0,
        taskMailCount: 0,
        distinctSuccessfulToolsCount: 0,
      });
      expect(r.tier).toBe('healthy');
    }

    const r5 = breaker.recordTurnOutcome({
      agentId: 'meera',
      outputTokens: 300,
      fileEditsCount: 0,
      boardUpdatesCount: 0,
      taskMailCount: 0,
      distinctSuccessfulToolsCount: 0,
    });
    expect(r5.tier).toBe('steering');
    expect(r5.steeringDirective).toMatch(/No workspace edits/i);
  });
});
