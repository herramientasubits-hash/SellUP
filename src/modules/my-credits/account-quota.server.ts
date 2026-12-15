/**
 * Saldo de la CUENTA de SellUp en cada fuente para «Mis créditos» (sólo admins y
 * sólo en las fuentes donde la persona no tiene cupo propio): cuánto se ha
 * gastado y cuánto queda de lo que hay para todos.
 *
 * De dónde sale (ver `resolveProviderAccount` en core.ts):
 *   · Apollo, Lusha y Tavily: el endpoint de saldo del proveedor, que no cobra.
 *     Lusha sólo dice cuánto queda: el total es lo cargado en Integraciones.
 *   · Si el proveedor no responde, o no tiene endpoint de saldo (Claude): lo
 *     cargado en Integraciones para el mes (`tool_catalog`) frente a lo gastado
 *     por todo SellUp este mes en `provider_usage_logs`.
 *
 * Es SÓLO lectura: no escribe `tool_catalog`, `budget_*` ni ninguna tabla (eso
 * lo hace la sincronización de Integraciones, que no se toca aquí).
 *
 * Sólo se importa desde actions.ts ('use server'); no lleva `import 'server-only'`
 * porque las pruebas de la cabecera cargan esa cadena y el paquete no está instalado.
 *
 * El saldo del proveedor se guarda 10 minutos y lo gastado por SellUp 2 minutos
 * en memoria del servidor: abrir y cerrar el menú no vuelve a preguntar.
 */

import { fetchApolloQuota } from '@/server/services/apollo-quota-sync';
import { fetchLushaQuota } from '@/server/services/lusha-quota-sync';
import { fetchTavilyQuota } from '@/server/services/tavily-quota-sync';
import { fetchAllPages } from '@/lib/supabase/paginated-read';
import { getActiveCatalogEntries, type getAdminClient } from '@/modules/budgets/queries';
import {
  resolveProviderAccount,
  sumOwnUsage,
  type LiveAccountReading,
  type MonthlyAllowance,
  type MyCreditsAccount,
} from './core';

export const ACCOUNT_QUOTA_CACHE_MS = 10 * 60 * 1000;
export const ORG_SPEND_CACHE_MS = 2 * 60 * 1000;

export type AccountQuotaProvider = 'apollo' | 'lusha' | 'tavily' | 'anthropic';
export const ACCOUNT_QUOTA_PROVIDERS: readonly AccountQuotaProvider[] = ['apollo', 'lusha', 'anthropic', 'tavily'];

type AdminClient = ReturnType<typeof getAdminClient>;

const liveCache = new Map<AccountQuotaProvider, { at: number; value: LiveAccountReading | null }>();
let orgSpendCache: { at: number; periodStart: string; value: OrgSpend } | null = null;

interface OrgSpend {
  byProvider: Map<string, { credits: number; usd: number }>;
  allowances: Map<string, MonthlyAllowance>;
}

/** Lo que dice la API de saldo del proveedor, o null (Claude no tiene). Nunca lanza. */
async function readLive(provider: AccountQuotaProvider): Promise<LiveAccountReading | null> {
  if (provider === 'apollo') {
    const result = await fetchApolloQuota();
    if (!result.ok) return null;
    return { used: result.data.creditsUsed, total: result.data.planLimitCredits, remaining: result.data.creditsRemaining };
  }
  if (provider === 'lusha') {
    const result = await fetchLushaQuota();
    if (!result.ok) return null;
    return { used: result.data.creditsUsed, total: result.data.totalCredits, remaining: result.data.creditsRemaining };
  }
  if (provider === 'tavily') {
    const result = await fetchTavilyQuota();
    if (!result.ok) return null;
    return { used: result.data.creditsUsed, total: result.data.planLimitCredits, remaining: result.data.creditsRemaining };
  }
  return null;
}

async function cachedLive(provider: AccountQuotaProvider): Promise<LiveAccountReading | null> {
  const hit = liveCache.get(provider);
  if (hit && Date.now() - hit.at < ACCOUNT_QUOTA_CACHE_MS) return hit.value;
  let value: LiveAccountReading | null = null;
  try {
    value = await readLive(provider);
  } catch {
    value = null;
  }
  liveCache.set(provider, { at: Date.now(), value });
  return value;
}

interface SpendRow {
  provider_key: string | null;
  credits_used: number | string | null;
  estimated_cost_usd: number | string | null;
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Lo cargado en Integraciones y lo gastado por todo SellUp este mes, por fuente. */
async function readOrgSpend(admin: AdminClient, periodStart: string, periodEnd: string): Promise<OrgSpend> {
  const [catalog, spend] = await Promise.all([
    getActiveCatalogEntries(admin),
    fetchAllPages<SpendRow>((from, to) =>
      admin
        .from('provider_usage_logs')
        .select('provider_key, credits_used, estimated_cost_usd')
        .in('provider_key', [...ACCOUNT_QUOTA_PROVIDERS])
        .gte('created_at', periodStart)
        .lt('created_at', periodEnd)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to),
    ),
  ]);
  if (spend.error || spend.truncated) throw new Error('No se pudo leer todo el gasto del mes');

  const rowsByProvider = new Map<string, Array<{ creditsUsed: number | null; estimatedCostUsd: number | null }>>();
  for (const row of spend.rows) {
    const key = row.provider_key ?? '';
    if (!key) continue;
    const list = rowsByProvider.get(key) ?? [];
    list.push({ creditsUsed: toNumber(row.credits_used), estimatedCostUsd: toNumber(row.estimated_cost_usd) });
    rowsByProvider.set(key, list);
  }
  const byProvider = new Map<string, { credits: number; usd: number }>();
  for (const [key, list] of rowsByProvider) {
    const { credits, usd } = sumOwnUsage(list);
    byProvider.set(key, { credits, usd });
  }
  const allowances = new Map<string, MonthlyAllowance>(
    catalog.map((c) => [c.providerKey, { credits: c.monthlyCreditsAllowance, usd: c.monthlyUsdAllowance }]),
  );
  return { byProvider, allowances };
}

async function cachedOrgSpend(admin: AdminClient, periodStart: string, periodEnd: string): Promise<OrgSpend | null> {
  if (orgSpendCache && orgSpendCache.periodStart === periodStart && Date.now() - orgSpendCache.at < ORG_SPEND_CACHE_MS) {
    return orgSpendCache.value;
  }
  try {
    const value = await readOrgSpend(admin, periodStart, periodEnd);
    orgSpendCache = { at: Date.now(), periodStart, value };
    return value;
  } catch {
    return null;
  }
}

/**
 * Saldo de la cuenta de SellUp en la fuente (gastado y total), o null si no hay
 * de dónde sacarlo. Nunca lanza.
 */
export async function getAccountQuota(
  admin: AdminClient,
  provider: AccountQuotaProvider,
  period: { start: string; end: string },
): Promise<MyCreditsAccount | null> {
  try {
    const [live, org] = await Promise.all([cachedLive(provider), cachedOrgSpend(admin, period.start, period.end)]);
    return resolveProviderAccount({
      live,
      // Sin poder leer lo gastado por SellUp, no se inventa un saldo con lo cargado.
      allowance: org?.allowances.get(provider) ?? { credits: null, usd: null },
      orgMonth: org?.byProvider.get(provider) ?? { credits: 0, usd: 0 },
    });
  } catch {
    return null;
  }
}
