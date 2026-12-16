// ============================================================
// budgets — domain types for budget resolution (Hito B)
// ============================================================

import type { BudgetOnExceed, BudgetPeriodType, BudgetRule } from '@/modules/usage-tracking/types';
import type { EffectiveConsumptionBreakdown } from './effective-consumption-core';

export type { BudgetOnExceed, BudgetPeriodType };
export type { EffectiveConsumptionBreakdown };

// 'none' = no rule applies; extends the DB enum with the resolution outcome
export type BudgetScopeApplied = 'user' | 'group' | 'role' | 'global' | 'none';

export interface PeriodBounds {
  start: Date;
  end: Date;
}

// ─── Core resolution result ───────────────────────────────────────────────────

export interface MatchedRule {
  id: string;
  providerKey: string;
  scopeType: Exclude<BudgetScopeApplied, 'none'>;
  scopeId: string | null;
  /**
   * El tope en créditos que vale HOY para esta persona: el de la regla más las
   * recargas del período, lo que le aprobaron a ella y la reserva acumulada
   * (ver `credit-balance-core`). Es lo que comparan el preflight y las reservas.
   */
  limitCredits: number | null;
  /** El límite escrito en la regla, sin recargas ni reserva. */
  baseLimitCredits?: number | null;
  /** Cómo se llega a `limitCredits`. `null` = la regla no tiene límite en créditos. */
  creditBalance?: RuleCreditBalance | null;
  limitUsd: number | null;
  periodType: BudgetPeriodType;
  onExceed: BudgetOnExceed;
}

export interface RuleCreditBalance {
  /** Límite escrito en la regla. */
  base: number;
  /** Recargas de un administrador en este período (para todo el pozo). */
  topUps: number;
  /** Créditos que un aprobador le dio a esta persona en este período. */
  grantsForUser: number;
  /** Lo que sobró en períodos anteriores (desde noviembre de 2026). */
  carriedIn: number;
  /** base + topUps + grantsForUser + carriedIn. */
  effective: number;
}

export interface BudgetCheckResult {
  /** Whether the operation is allowed under the active rule (or no rule). */
  allowed: boolean;
  /** Human-readable explanation when not allowed. */
  reason: string | null;
  providerKey: string;
  userId: string;
  periodStart: string;
  periodEnd: string;
  /** Which scope level matched. 'none' = no active rule found. */
  scopeApplied: BudgetScopeApplied;
  /** The rule that was matched, or null when scopeApplied is 'none'. */
  matchedRule: MatchedRule | null;
  /**
   * EFFECTIVE consumption of the period: usage logs that are not already represented by
   * a confirmed phone-reveal reservation, PLUS the credits those reservations confirmed
   * (AGENT2A-PHONE-REVEAL-4N). It is no longer a plain sum over provider_usage_logs,
   * because Apollo does not report what a phone reveal cost and the reservation is then
   * the only economic figure that exists. `consumptionBreakdown` shows the two parts.
   */
  consumedCredits: number;
  consumedUsd: number;
  /**
   * Exposure of authorizations that are still in flight in this pool
   * (SUM of credits_reserved over `reserved` rows). NOT consumption — nobody has been
   * charged yet — but it occupies availability, so a caller sizing a new operation must
   * subtract it too: `available = limit - consumedCredits - reservedCredits`.
   */
  reservedCredits: number;
  /** Audit trail of how consumedCredits was formed. Never feeds allow/block. */
  consumptionBreakdown: EffectiveConsumptionBreakdown;
  /** Projected totals including the operation being checked (consumedX + projectedX). */
  projectedCredits: number;
  projectedUsd: number;
  /** Remaining capacity. null when the matched rule has no limit for that unit. */
  remainingCredits: number | null;
  remainingUsd: number | null;
  /**
   * Whether the USD fields above reflect complete cost data for the period.
   * 'unknown' means the underlying PeriodConsumption had at least one row
   * with no estimated USD cost — consumedUsd/remainingUsd/projectedUsd still
   * hold the known subtotal, but it is not the full picture. Credit budget
   * math (consumedCredits, remainingCredits, allowed) is unaffected either way.
   */
  usdCostTruth: UsdCostTruth;
}

// ─── USD cost truth ─────────────────────────────────────────────────────────

/**
 * 'complete' = no unknown-cost rows participated in the resolved consumption.
 * 'unknown'  = at least one relevant usage row has unknown USD cost.
 * Derived from PeriodConsumption.hasUnknownCost (FAIL_OPEN_INDETERMINATE model).
 */
export type UsdCostTruth = 'complete' | 'unknown';

// ─── Admin summary ─────────────────────────────────────────────────────────────

// Forward-declared to avoid circular import; actual types live in budget-check-parser/activity.
export interface BudgetCheckLogEntry {
  id: string;
  providerKey: string;
  operationKey: string | null;
  creditsUsed: number | null;
  estimatedCostUsd: number | null;
  status: string | null;
  createdAt: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  budgetCheck: any | null;
}

export type QuotaSource = 'manual' | 'api_synced' | 'sync_error';

export interface AdminProviderBudgetRow {
  providerKey: string;
  displayName: string | null;
  activeRules: number;
  /** Null when no rule defines a credit limit. */
  globalLimitCredits: number | null;
  globalLimitUsd: number | null;
  /**
   * EFFECTIVE consumption: usage logs not already represented by a confirmed
   * phone-reveal reservation, plus what those reservations confirmed
   * (AGENT2A-PHONE-REVEAL-4N). See `consumptionBreakdown` for the split.
   */
  consumedCredits: number;
  consumedUsd: number;
  /** True when at least one aggregated row in the period has estimated_cost_usd = NULL (unknown cost). Governs consumedUsd/remainingUsd truthful display. */
  hasUnknownCost: boolean;
  /** In-flight exposure of authorizations still `reserved`. Already subtracted from remainingCredits. */
  reservedCredits: number;
  /** How consumedCredits was formed. Display/audit only — never feeds a limit check. */
  consumptionBreakdown: EffectiveConsumptionBreakdown;
  /** `limit - consumedCredits - reservedCredits`. null when the rule sets no credit limit. */
  remainingCredits: number | null;
  remainingUsd: number | null;
  /** Period used for the consumption aggregation. */
  periodType: BudgetPeriodType | null;
  periodStart: string | null;
  periodEnd: string | null;
  onExceed: BudgetOnExceed | null;
  /** Latest log entry with a budget_check (null = never evaluated). Hito G. */
  latestBudgetCheckLog: BudgetCheckLogEntry | null;
  /** Up to 10 recent log entries with budget_check, newest first. Hito G. */
  recentBudgetCheckLogs: BudgetCheckLogEntry[];
  /** Derived from ai_providers / prospecting_provider_connections / external_integration_connections. Hito I. */
  isConnected: boolean;
  /** Derived measurement state: active | connected | prepared | not_measured. Hito I. */
  measurementStatus: import('./provider-measurement').MeasurementStatus;
  /** External contracted monthly credits quota (tool_catalog). Hito J. */
  providerMonthlyCreditsAllowance: number | null;
  /** External contracted monthly USD budget (tool_catalog). Hito J. */
  providerMonthlyUsdAllowance: number | null;
  /** credits_available_provider = allowance - consumed (null if allowance null). Hito J. */
  providerCreditsAvailable: number | null;
  /** usd_available_provider = usd_allowance - consumed_usd (null if allowance null). Hito J. */
  providerUsdAvailable: number | null;
  /** Source of the quota data. null = not configured. Hito L1. */
  quotaSource: QuotaSource | null;
  /** Timestamp of last successful API sync. null if never synced. Hito L1. */
  quotaSyncedAt: string | null;
  /** Error message from last failed sync attempt. Hito L1. */
  quotaSyncError: string | null;
  /** true = admin has locked quota; API syncs must not overwrite. Hito L1. */
  quotaOverrideManual: boolean;
  /** Credits remaining as reported by the provider's API. null if never synced. Hito L2. */
  creditsRemainingExternal: number | null;
  /** true = lo disponible sale del saldo real de la cuenta, no de la cuota configurada (dueña 16-12). */
  quotaFromLiveBalance?: boolean;
  /** USD cost month-to-date as reported by the provider's API. null if not available. Hito L2.3. */
  usdCostMtd: number | null;
}

export interface AdminBudgetSummary {
  providers: AdminProviderBudgetRow[];
  resolvedAt: string;
}

// ─── Internal helpers ──────────────────────────────────────────────────────────

export interface UserBudgetContext {
  userId: string;
  roleKey: string | null;
  groupId: string | null;
}

export interface PeriodConsumption {
  credits: number;
  /** Known-cost subtotal only — see hasUnknownCost before treating this as a complete total. */
  usd: number;
  /** True when at least one aggregated row has estimated_cost_usd = NULL (unknown cost). */
  hasUnknownCost: boolean;
}

// Re-export BudgetRule for consumers that import from this module
export type { BudgetRule };
