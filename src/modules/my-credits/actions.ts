'use server';

/**
 * «Mis créditos» del menú de cuenta: lo que la persona conectada lleva gastado por
 * fuente este mes, frente a su límite.
 *
 * 🔴 SIN PARÁMETROS a propósito. Es una server action: cualquiera con sesión puede
 * invocarla desde el navegador. Si recibiera un `userId`, cualquiera leería el consumo
 * de otra persona (el mismo agujero que cerró SETTINGS-PROVIDERS-ADMIN-GUARD-1). La
 * identidad sale SIEMPRE de la sesión.
 *
 * «Ver como…» (sólo la persona autorizada, validado en el servidor por
 * readRolePreview contra la identidad real): muestra lo que vería la persona
 * previsualizada — su gasto y el cupo de su grupo —, no el de quien mira. Es sólo
 * lectura y la cookie no puede elegir a nadie si quien la manda no está autorizado.
 */

import { getCurrentActiveUser } from '@/modules/access/actions';
import { readRolePreview } from '@/modules/access/role-preview.server';
import { ACCOUNT_QUOTA_PROVIDERS, getAccountQuota, type AccountQuotaProvider } from './account-quota.server';
import { fetchAllPages } from '@/lib/supabase/paginated-read';
import { checkBudget } from '@/modules/budgets/budget-resolution';
import { getAdminClient, getAllActiveRules, getConsumptionForUser, getToolCatalog } from '@/modules/budgets/queries';
import { getPeriodBounds } from '@/modules/budgets/periods';
import {
  buildMyCreditsRows,
  sumOwnUsage,
  type MyCreditsProviderInput,
  type MyCreditsResult,
} from './core';

interface OwnUsageRow {
  provider_key: string | null;
  credits_used: number | string | null;
  estimated_cost_usd: number | string | null;
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export async function getMyCreditUsage(): Promise<MyCreditsResult | null> {
  const me = await getCurrentActiveUser();
  if (!me) return null;
  const preview = await readRolePreview();
  // De quién son los números: la persona previsualizada o quien está conectado.
  const subjectId = preview && preview.realUserId === me.id ? preview.asUser.id : me.id;

  const admin = getAdminClient();
  const month = getPeriodBounds('monthly');
  const monthStart = month.start.toISOString();
  const monthEnd = month.end.toISOString();

  const [rules, catalog, ownRead] = await Promise.all([
    getAllActiveRules(admin),
    getToolCatalog(admin),
    fetchAllPages<OwnUsageRow>((from, to) =>
      admin
        .from('provider_usage_logs')
        .select('provider_key, credits_used, estimated_cost_usd')
        .eq('triggered_by', subjectId)
        .gte('created_at', monthStart)
        .lt('created_at', monthEnd)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to),
    ),
  ]);

  let partial = Boolean(ownRead.error) || ownRead.truncated;

  // Gasto propio del mes, por fuente.
  const ownByProvider = new Map<string, Array<{ creditsUsed: number | null; estimatedCostUsd: number | null }>>();
  for (const row of ownRead.rows) {
    const key = row.provider_key ?? '';
    if (!key) continue;
    const list = ownByProvider.get(key) ?? [];
    list.push({ creditsUsed: toNumber(row.credits_used), estimatedCostUsd: toNumber(row.estimated_cost_usd) });
    ownByProvider.set(key, list);
  }

  // Todos ven siempre Apollo, Lusha, Claude y Tavily: con su cupo si lo tienen, o
  // con el saldo de la cuenta de SellUp si no (decisión de la dueña, 14-12: esos
  // créditos se agotan para todos aunque no haya tope por persona).
  const providerKeys = [
    ...new Set([...rules.map((r) => r.provider_key), ...ownByProvider.keys(), ...ACCOUNT_QUOTA_PROVIDERS]),
  ].filter(Boolean);

  const inputs = await Promise.all(
    providerKeys.map(async (providerKey): Promise<MyCreditsProviderInput | null> => {
      try {
        const check = await checkBudget(providerKey, subjectId);
        const rule = check.matchedRule;
        const shared = rule !== null && rule.scopeType !== 'user';

        // Con cupo compartido, «tú usaste» se mide en el MISMO período que la regla.
        let own = sumOwnUsage(ownByProvider.get(providerKey) ?? []);
        if (shared && rule && rule.periodType !== 'monthly' && rule.periodType !== 'custom') {
          own = sumOwnUsage(
            await getConsumptionForUser(admin, providerKey, subjectId, check.periodStart, check.periodEnd),
          );
        }

        // Sin cupo propio, cualquiera ve el saldo de la cuenta de SellUp en la fuente:
        // gastado y total, del proveedor o de lo cargado en Integraciones (sólo
        // lectura, gratis; no toca el presupuesto).
        const account =
          !rule && (ACCOUNT_QUOTA_PROVIDERS as readonly string[]).includes(providerKey)
            ? await getAccountQuota(admin, providerKey as AccountQuotaProvider, { start: monthStart, end: monthEnd })
            : null;

        return {
          providerKey,
          displayName: catalog.get(providerKey) ?? providerKey,
          account,
          rule: rule
            ? {
                scope: rule.scopeType,
                periodType: rule.periodType,
                limitCredits: rule.limitCredits,
                limitUsd: rule.limitUsd,
                onExceed: rule.onExceed,
                balance: rule.creditBalance ?? null,
                // Solo lo gastado: lo apartado por un revelado en curso (reservedCredits)
                // no cuenta hasta que se gasta (decisión del dueño, 27-nov).
                poolCredits: check.consumedCredits,
                poolUsd: check.consumedUsd,
              }
            : null,
          own,
        };
      } catch {
        partial = true;
        return null;
      }
    }),
  );

  return {
    periodStart: monthStart,
    periodEnd: monthEnd,
    rows: buildMyCreditsRows(inputs.filter((i): i is MyCreditsProviderInput => i !== null)),
    partial,
  };
}
