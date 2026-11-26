/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import type { SpeechAct } from './busTypes';

export type ExecutionMode = 'native_byok' | 'opencode_pty' | 'agy_cli' | 'demo_scripted';

export type GuardTier =
  | 'healthy'
  | 'steering'
  | 'constrained'
  | 'stopped';

export type AgentLifecycleState =
  | 'spawning'
  | 'idle'
  | 'working'
  | 'compacting'
  | 'waiting_approval'
  | 'blocked'
  | 'stopped'
  | 'error';

export type PermissionAction =
  | 'run_shell'
  | 'destructive_write'
  | 'external_network'
  | 'budget_override';

export type PermissionDecision = 'approve_once' | 'approve_session' | 'reject';

export type AgentActivityEvent =
  | {
      type: 'agent.lifecycle';
      ts: string;
      agentId: string;
      mode: ExecutionMode;
      state: AgentLifecycleState;
      detail?: string;
    }
  | {
      type: 'agent.thought';
      ts: string;
      agentId: string;
      text: string;
      streaming: boolean;
    }
  | {
      type: 'tool.started';
      ts: string;
      agentId: string;
      callId: string;
      toolName: string;
      summary: string;
    }
  | {
      type: 'tool.finished';
      ts: string;
      agentId: string;
      callId: string;
      toolName: string;
      ok: boolean;
      durationMs: number;
      summary: string;
    }
  | {
      type: 'mail.sent';
      ts: string;
      fromAgentId: string;
      toAgentId: string;
      taskId: string;
      speechAct: SpeechAct;
    }
  | {
      type: 'permission.requested';
      ts: string;
      agentId: string;
      requestId: string;
      action: PermissionAction;
      preview: string;
      cwd: string;
    }
  | {
      type: 'permission.resolved';
      ts: string;
      agentId: string;
      requestId: string;
      decision: PermissionDecision;
      reason?: string;
    }
  | {
      type: 'telemetry.usage';
      ts: string;
      agentId: string;
      provider: string;
      model: string;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      estimatedUsd: number;
    }
  | {
      type: 'telemetry.span';
      ts: string;
      agentId: string;
      spanId: string;
      spanName: string;
      durationMs: number;
      toolName?: string;
      status: 'ok' | 'error';
    }
  | {
      type: 'swarm.handoff';
      ts: string;
      fromAgentId: string;
      toAgentId: string;
      taskId: string;
      trigger: 'mail' | 'dependency_unblocked';
    }
  | {
      type: 'pty.output';
      ts: string;
      agentId: string;
      chunk: string;
    }
  | {
      type: 'breaker.transition';
      ts: string;
      agentId: string;
      from: GuardTier;
      to: GuardTier;
      reason: string;
    };
