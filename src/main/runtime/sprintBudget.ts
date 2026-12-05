// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import crypto from 'node:crypto';
import type { ProviderId } from '@shared/busTypes';
import type { ModelPricingOverride } from '../security/osConfig';

export interface SprintBudgetConfig {
  sprintId: string;
  maxUsd: number | null;
  maxTokens?: number | null;
  pricingOverrides?: Record<string, ModelPricingOverride>;
  onBreach?: (reason: string) => void;
}

export interface BudgetReservation {
  id: string;
  agentId: string;
  reservedUsd: number;
  reservedTokens: number;
}

export interface SprintBudgetSnapshot {
  sprintId: string;
  spentUsd: number;
  reservedUsd: number;
  maxUsd: number | null;
  spentTokens: number;
  reservedTokens: number;
  maxTokens: number | null;
  breached: boolean;
  breachReason: string | null;
}

export function estimateModelUsdCost(
  provider: ProviderId,
  model: string,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  overrides?: Record<string, ModelPricingOverride>,
): number {
  if (provider === 'ollama') {
    return 0;
  }
  const ov = overrides?.[`${provider}/${model}`] ?? overrides?.[model];
  const inputRate = ov ? ov.inputPerM / 1_000_000 : 0.000001;
  const outputRate = ov ? ov.outputPerM / 1_000_000 : 0.000004;
  const cacheRate = inputRate * 0.25;
  return inputTokens * inputRate + outputTokens * outputRate + cacheReadTokens * cacheRate;
}

/**
 * Shared synchronous reservation ledger across all workers inside a single sprint so
 * parallel agents cannot each overshoot `--max-usd` by running simultaneous turns.
 */
export class SprintBudgetLedger {
  readonly sprintId: string;
  readonly maxUsd: number | null;
  readonly maxTokens: number | null;
  readonly pricingOverrides?: Record<string, ModelPricingOverride>;
  private readonly onBreach?: (reason: string) => void;
  private readonly activeReservations = new Map<string, BudgetReservation>();
  private readonly abortListeners = new Set<() => void>();
  private spentUsd = 0;
  private spentTokens = 0;
  private breached = false;
  private breachReason: string | null = null;

  constructor(config: SprintBudgetConfig) {
    this.sprintId = config.sprintId;
    this.maxUsd = config.maxUsd;
    this.maxTokens = config.maxTokens ?? null;
    this.pricingOverrides = config.pricingOverrides;
    this.onBreach = config.onBreach;
  }

  registerAbortHandler(listener: () => void): () => void {
    this.abortListeners.add(listener);
    if (this.breached) {
      listener();
    }
    return () => this.abortListeners.delete(listener);
  }

  isBreached(): boolean {
    return this.breached;
  }

  private get reservedUsd(): number {
    let total = 0;
    for (const r of this.activeReservations.values()) {
      total += r.reservedUsd;
    }
    return total;
  }

  private get reservedTokens(): number {
    let total = 0;
    for (const r of this.activeReservations.values()) {
      total += r.reservedTokens;
    }
    return total;
  }

  /**
   * Synchronously reserves worst-case turn cost BEFORE initiating an upstream request.
   * Returns null and halts all sprint workers immediately if remaining headroom is exhausted.
   */
  reserveTurn(agentId: string, worstCaseUsd: number, worstCaseTokens = 4096): BudgetReservation | null {
    if (this.breached) {
      return null;
    }
    const projectedUsd = this.spentUsd + this.reservedUsd + Math.max(0, worstCaseUsd);
    const projectedTokens = this.spentTokens + this.reservedTokens + Math.max(0, worstCaseTokens);

    if (this.maxUsd !== null && this.spentUsd >= this.maxUsd) {
      this.triggerBreach(`Sprint USD cap ($${this.maxUsd.toFixed(2)}) reached ($${this.spentUsd.toFixed(4)} spent).`);
      return null;
    }
    if (this.maxTokens !== null && this.spentTokens >= this.maxTokens) {
      this.triggerBreach(`Sprint token cap (${this.maxTokens}) reached (${this.spentTokens} used).`);
      return null;
    }
    // Allow final reservation to take remaining positive headroom instead of stranding at 80% unless already >= 100%,
    // EXCEPT when existing active reservations already commit 100% of remaining budget.
    if (this.maxUsd !== null && this.spentUsd + this.reservedUsd >= this.maxUsd) {
      this.triggerBreach(`Sprint USD cap ($${this.maxUsd.toFixed(2)}) committed across parallel agents.`);
      return null;
    }
    if (this.maxTokens !== null && this.spentTokens + this.reservedTokens >= this.maxTokens) {
      this.triggerBreach(`Sprint token cap (${this.maxTokens}) committed across parallel agents.`);
      return null;
    }

    const cappedUsd = this.maxUsd !== null ? Math.min(worstCaseUsd, Math.max(0, this.maxUsd - (this.spentUsd + this.reservedUsd))) : Math.max(0, worstCaseUsd);
    const cappedTokens = this.maxTokens !== null ? Math.min(worstCaseTokens, Math.max(0, this.maxTokens - (this.spentTokens + this.reservedTokens))) : Math.max(0, worstCaseTokens);

    const reservation: BudgetReservation = {
      id: `rsv_${crypto.randomUUID().slice(0, 8)}`,
      agentId,
      reservedUsd: cappedUsd,
      reservedTokens: cappedTokens,
    };
    this.activeReservations.set(reservation.id, reservation);
    return reservation;
  }

  /** Settles actual turn cost, frees reservation headroom, and halts if 100% of budget is reached. */
  settleTurn(reservationId: string | null, actualUsd: number, actualTokens: number): void {
    if (reservationId) {
      this.activeReservations.delete(reservationId);
    }
    this.spentUsd += Math.max(0, actualUsd);
    this.spentTokens += Math.max(0, actualTokens);

    if (this.maxUsd !== null && this.spentUsd >= this.maxUsd) {
      this.triggerBreach(`Sprint USD cap ($${this.maxUsd.toFixed(2)}) reached ($${this.spentUsd.toFixed(4)} spent).`);
    } else if (this.maxTokens !== null && this.spentTokens >= this.maxTokens) {
      this.triggerBreach(`Sprint token cap (${this.maxTokens}) reached (${this.spentTokens} used).`);
    }
  }

  private triggerBreach(reason: string): void {
    if (this.breached) {
      return;
    }
    this.breached = true;
    this.breachReason = reason;
    this.activeReservations.clear();
    for (const cb of [...this.abortListeners]) {
      try {
        cb();
      } catch {
        // Never allow listener failure to skip subsequent workers.
      }
    }
    this.onBreach?.(reason);
  }

  snapshot(): SprintBudgetSnapshot {
    return {
      sprintId: this.sprintId,
      spentUsd: this.spentUsd,
      reservedUsd: this.reservedUsd,
      maxUsd: this.maxUsd,
      spentTokens: this.spentTokens,
      reservedTokens: this.reservedTokens,
      maxTokens: this.maxTokens,
      breached: this.breached,
      breachReason: this.breachReason,
    };
  }
}
