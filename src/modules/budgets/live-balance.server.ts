/**
 * Lee el saldo real de Apollo y Lusha para el control de cupo (dueña 16-12).
 *
 * El último saldo leído se guarda en `tool_catalog` (las columnas de la
 * sincronización), así todas las instancias del servidor comparten la lectura y
 * hay un último saldo conocido si el proveedor no responde. Sólo escribe el saldo
 * leído: nunca la cuota configurada ni los límites.
 *
 * Los endpoints de saldo no cobran créditos. Nunca lanza.
 */

import { fetchApolloQuota } from '@/server/services/apollo-quota-sync';
import { fetchLushaQuota } from '@/server/services/lusha-quota-sync';
import {
  isLastKnownUsable,
  isLiveBalanceProvider,
  LIVE_BALANCE_FRESH_MS,
  type LiveBalanceProvider,
  type ProviderBalanceReading,
} from './live-balance-core';
import { getAdminClient } from './queries';

/** Quien espera es una persona que dio clic: pasado esto manda el último saldo conocido. */
const LIVE_READ_TIMEOUT_MS = 6_000;
/** Tras una falla no se insiste enseguida: cada clic esperaría el tope completo. */
const FAILURE_BACKOFF_MS = 2 * 60 * 1000;

export interface BalanceCatalogEntry {
  providerKey: string;
  creditsRemainingExternal: number | null;
  quotaSyncedAt: string | null;
  billingPeriodEnd: string | null;
}

export interface LiveBalanceFetch {
  remaining: number;
  total: number | null;
  billingPeriodEnd: string | null;
}

export interface LiveBalanceDeps {
  now: () => Date;
  fetchLive: (provider: LiveBalanceProvider) => Promise<LiveBalanceFetch | null>;
  save: (provider: LiveBalanceProvider, reading: LiveBalanceFetch & { readAt: string }) => Promise<void>;
}

const failedAt = new Map<LiveBalanceProvider, number>();

export function resetLiveBalanceFailures(): void {
  failedAt.clear();
}

async function fetchLiveBalance(provider: LiveBalanceProvider): Promise<LiveBalanceFetch | null> {
  if (provider === 'apollo') {
    const result = await fetchApolloQuota();
    // Sin el tope de la llave, Apollo informa la bolsa de TODO el equipo, que es
    // mucho mayor que lo que SellUp puede gastar: no sirve como cupo.
    if (!result.ok || result.data.remainingScope !== 'user_cap') return null;
    const { creditsRemaining, planLimitCredits, billingPeriodEnd } = result.data;
    return { remaining: creditsRemaining, total: planLimitCredits, billingPeriodEnd };
  }
  const result = await fetchLushaQuota();
  if (!result.ok) return null;
  const { creditsRemaining, totalCredits, renewalDate } = result.data;
  return { remaining: creditsRemaining, total: totalCredits, billingPeriodEnd: renewalDate };
}

function toDay(raw: string | null): string | null {
  const ms = raw ? Date.parse(raw) : Number.NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

async function saveLiveBalance(
  provider: LiveBalanceProvider,
  reading: LiveBalanceFetch & { readAt: string },
): Promise<void> {
  const periodEnd = toDay(reading.billingPeriodEnd);
  const { error } = await getAdminClient()
    .from('tool_catalog')
    .update({
      credits_remaining_external: reading.remaining,
      quota_synced_at: reading.readAt,
      quota_sync_error: null,
      ...(periodEnd ? { billing_period_end: periodEnd } : {}),
    })
    .eq('provider_key', provider);
  if (error) throw new Error(error.message);
}

const DEFAULT_DEPS: LiveBalanceDeps = { now: () => new Date(), fetchLive: fetchLiveBalance, save: saveLiveBalance };

async function withTimeout<T>(work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), LIVE_READ_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

async function tryFetch(provider: LiveBalanceProvider, deps: LiveBalanceDeps): Promise<LiveBalanceFetch | null> {
  try {
    const live = await withTimeout(deps.fetchLive(provider));
    if (live && Number.isFinite(live.remaining)) return live;
    console.error(`[live-balance] ${provider}: saldo no disponible`);
  } catch (error) {
    console.error(`[live-balance] ${provider}:`, error instanceof Error ? error.message.slice(0, 200) : 'error');
  }
  return null;
}

/**
 * El saldo con el que se decide: el de hace menos de 10 minutos, el que responda
 * el proveedor ahora o, si no responde, el último conocido de este ciclo. `null` =
 * no hay ninguno (o el proveedor no informa saldo): manda la cuota configurada.
 */
export async function readProviderBalance(
  entry: BalanceCatalogEntry,
  deps: LiveBalanceDeps = DEFAULT_DEPS,
  options: { forceFresh?: boolean } = {},
): Promise<ProviderBalanceReading | null> {
  const provider = entry.providerKey;
  if (!isLiveBalanceProvider(provider)) return null;
  const now = deps.now();

  const stored =
    entry.creditsRemainingExternal !== null &&
    entry.quotaSyncedAt !== null &&
    isLastKnownUsable({ readAt: entry.quotaSyncedAt, billingPeriodEnd: entry.billingPeriodEnd }, now)
      ? { remaining: entry.creditsRemainingExternal, total: null, readAt: entry.quotaSyncedAt }
      : null;
  if (stored && !options.forceFresh && now.getTime() - Date.parse(stored.readAt) < LIVE_BALANCE_FRESH_MS) {
    return { ...stored, source: 'live' };
  }

  const lastFailure = failedAt.get(provider);
  const isBackingOff = lastFailure !== undefined && now.getTime() - lastFailure < FAILURE_BACKOFF_MS;
  const live = isBackingOff && !options.forceFresh ? null : await tryFetch(provider, deps);
  if (!live) {
    if (!isBackingOff) failedAt.set(provider, now.getTime());
    return stored ? { ...stored, source: 'last_known' } : null;
  }

  failedAt.delete(provider);
  // La hora es la de ANTES de preguntar: lo gastado mientras tanto se descuenta de más, nunca de menos.
  const readAt = now.toISOString();
  try {
    await deps.save(provider, { ...live, readAt });
  } catch (error) {
    console.error(`[live-balance] ${provider}: no se guardó el saldo:`, error instanceof Error ? error.message.slice(0, 200) : 'error');
  }
  return { remaining: live.remaining, total: live.total, readAt, source: 'live' };
}
