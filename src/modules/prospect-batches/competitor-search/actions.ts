'use server';

/**
 * Agente 1 · «Competidores de una empresa» — arma la FICHA de la empresa de
 * referencia para que la vendedora la confirme.
 *
 * Una llamada a Claude con búsqueda web (≈ US$0,03), registrada en Uso de IA como
 * parte de «Claude busca empresas» (`flow: competitor_reference`). No escribe nada
 * más: la referencia sólo se guarda en el lote cuando la búsqueda se lanza.
 */

import { providerFailureNotice } from '@/modules/usage-tracking/provider-failure';
import { z } from 'zod';
import { isAgent1ClaudeCompanySearchAutoEnabled } from '@/lib/feature-flags.server';
import { createClient } from '@/lib/supabase/server';
import { checkProviderQuotaAvailable } from '@/modules/budgets/budget-resolution';
import { loadActiveDiscoveryCatalog } from '@/modules/industry-catalog/discovery-catalog-loader';
import { requireActiveUser } from '@/modules/prospect-batches/actions';
import { canActOnAccount } from '@/modules/access/record-scope.server';
import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import { logProviderUsage } from '@/modules/usage-tracking/logging';
import { runAnthropicConversation } from '@/server/agents/prospecting-toolkit/claude-classifier/anthropic-messages-client';
import { resolveActiveAnthropicModel } from '@/server/agents/prospecting-toolkit/claude-classifier/classify-batch-candidates.server';
import { identifyReferenceCompany } from '@/server/agents/prospecting-toolkit/claude-classifier/reference-company';
import {
  CLAUDE_CLASSIFIER_CONTRACT_VERSION,
  CLAUDE_CLASSIFIER_PROVIDER_KEY,
} from '@/server/agents/prospecting-toolkit/claude-classifier/types';
import { detectPromptInjection } from '@/modules/industry-catalog/schema';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import type { ReferenceCompanyCard } from '@/server/agents/prospecting-toolkit/claude-classifier/reference-company';
import {
  collapseReferenceText,
  normalizeReferenceDomain,
  type CompetitorReferenceCard,
} from './competitor-reference';
import {
  REFERENCE_CARD_CACHE_TTL_MS,
  buildReferenceCardKey,
  readCachedReferenceCard,
  toCachedReferenceCard,
} from './reference-card-cache';

/** Una llamada con hasta 3 búsquedas web tarda 10–30 s. */
const REFERENCE_REQUEST_TIMEOUT_MS = 60_000;
/** Se registra con la operación de «Claude busca empresas» (sin migración). */
const REFERENCE_OPERATION_KEY = 'company_search';

const requestSchema = z
  .object({
    query: z.string().max(200).optional(),
    accountId: z.string().uuid().optional(),
    /** Tras rechazar la ficha: se arma de nuevo, sin la guardada. */
    refresh: z.boolean().optional(),
    /**
     * A1-NAME-SEARCH-1 — «Empresas por nombre» usa la MISMA ficha (y la misma caché):
     * cambian sólo el aviso sin Rumbo y el paso que se registra en Uso de IA.
     */
    purpose: z.enum(['competitors', 'name_search']).optional(),
    /**
     * A1-NAME-SEARCH-2 — «Buscar en otros países»: la ficha de la empresa EN ese país
     * (su operación allí). No reutiliza la ficha guardada por la web: sería la de su sede.
     */
    countryCode: z.string().regex(/^[A-Z]{2}$/).optional(),
  })
  .strict();

export type ResolveCompetitorReferenceResult =
  | { ok: true; reference: CompetitorReferenceCard }
  | { ok: false; message: string };

type AccountRow = {
  id: string;
  name: string;
  domain: string | null;
  country_code: string | null;
};

async function loadAccount(accountId: string): Promise<AccountRow | null> {
  // Sólo una empresa de su alcance (suya o de su gente) sirve de referencia: la
  // ficha se paga con Claude. Fuera del alcance se trata como inexistente.
  if (!(await canActOnAccount(accountId))) return null;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('accounts')
    .select('id, name, domain, country_code')
    .eq('id', accountId)
    .maybeSingle();
  if (error || !data) return null;
  return data as AccountRow;
}

/**
 * La ficha ya pagada (últimos 30 días, misma cuenta o mismo texto). Fallo de
 * lectura ⇒ `null`: se paga una ficha nueva, como antes. Lectura con el cliente de
 * servicio: Uso de IA no es visible para vendedores, y sólo sale la ficha.
 */
async function loadCachedReferenceCard(
  lookup: { referenceKey: string } | { domain: string },
): Promise<ReferenceCompanyCard | null> {
  try {
    const since = new Date(Date.now() - REFERENCE_CARD_CACHE_TTL_MS).toISOString();
    // Por la clave (cuenta o texto) o, si no hubo, por el dominio de una ficha ya
    // pagada: «vecol.com.co» encuentra la que se armó escribiendo «Vecol».
    const [column, value] =
      'referenceKey' in lookup
        ? ['metadata->>reference_key', lookup.referenceKey]
        : ['metadata->reference_card->>domain', lookup.domain];
    const { data, error } = await createSupabaseAdminClient()
      .from('provider_usage_logs')
      .select('metadata')
      .eq('provider_key', CLAUDE_CLASSIFIER_PROVIDER_KEY)
      .eq('metadata->>flow', 'competitor_reference')
      .eq(column, value)
      .eq('status', 'success')
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(1);
    if (error || !data || data.length === 0) return null;
    const metadata = (data[0] as { metadata: Record<string, unknown> | null }).metadata;
    return readCachedReferenceCard(metadata?.reference_card, LATAM_COUNTRIES);
  } catch {
    return null;
  }
}

export async function resolveCompetitorReferenceAction(
  request: unknown,
): Promise<ResolveCompetitorReferenceResult> {
  const { internalUserId } = await requireActiveUser();
  // Sin «Claude busca empresas» la búsqueda de competidores no puede correr: no se
  // paga la ficha de una referencia que después no se podría usar.
  const parsed = requestSchema.safeParse(request);
  if (!parsed.success) return { ok: false, message: 'Solicitud inválida.' };
  const isNameSearch = parsed.data.purpose === 'name_search';
  if (!isAgent1ClaudeCompanySearchAutoEnabled()) {
    return {
      ok: false,
      message: isNameSearch
        ? 'La búsqueda por nombre necesita a Rumbo, que no está activo en este momento.'
        : 'La búsqueda de competidores necesita a Rumbo, que no está activo en este momento.',
    };
  }

  const account = parsed.data.accountId ? await loadAccount(parsed.data.accountId) : null;
  if (parsed.data.accountId && !account) {
    return { ok: false, message: 'No encontramos esa cuenta o no tienes acceso a ella.' };
  }
  const query = collapseReferenceText(account?.name ?? parsed.data.query ?? '');
  if (query.length < 2) return { ok: false, message: 'Escribe el nombre o la web de la empresa.' };
  if (detectPromptInjection(query)) return { ok: false, message: 'Escribe sólo el nombre o la web de la empresa.' };

  const referenceKey = buildReferenceCardKey({ accountId: account?.id ?? null, query });
  const requestedCountryCode =
    parsed.data.countryCode && LATAM_COUNTRIES.some((c) => c.code === parsed.data.countryCode)
      ? parsed.data.countryCode
      : null;
  const typedDomain = requestedCountryCode ? null : normalizeReferenceDomain(account?.domain ?? query);
  const cached =
    parsed.data.refresh === true
      ? null
      : ((await loadCachedReferenceCard({ referenceKey })) ??
        (typedDomain ? await loadCachedReferenceCard({ domain: typedDomain }) : null));
  if (cached) {
    let cachedCatalog;
    try {
      cachedCatalog = await loadActiveDiscoveryCatalog();
    } catch {
      return { ok: false, message: 'No pudimos leer el catálogo de industrias. Intenta de nuevo.' };
    }
    return { ok: true, reference: toReferenceResult(cached, account, cachedCatalog.industries) };
  }

  const active = await resolveActiveAnthropicModel();
  if ('error' in active) {
    return { ok: false, message: 'Rumbo no está configurado en Configuración → IA.' };
  }
  if (!(await checkProviderQuotaAvailable(CLAUDE_CLASSIFIER_PROVIDER_KEY)).allowed) {
    return { ok: false, message: 'Se agotó la cuota de Rumbo de este mes.' };
  }

  let catalog;
  try {
    catalog = await loadActiveDiscoveryCatalog();
  } catch {
    return { ok: false, message: 'No pudimos leer el catálogo de industrias. Intenta de nuevo.' };
  }
  const knownCountryCode =
    requestedCountryCode ??
    (account?.country_code && LATAM_COUNTRIES.some((c) => c.code === account.country_code)
      ? account.country_code
      : null);
  const input = {
    query,
    knownDomain: normalizeReferenceDomain(account?.domain),
    knownCountryCode,
    countries: LATAM_COUNTRIES,
    industries: catalog.industries.map((i) => i.name),
  };

  const startedMs = Date.now();
  const outcome = await identifyReferenceCompany(input, active.model, {
    runConversation: (body) =>
      runAnthropicConversation({ apiKey: active.apiKey, body, timeoutMs: REFERENCE_REQUEST_TIMEOUT_MS }),
  });
  if (outcome.usage) {
    await logProviderUsage({
      provider_key: CLAUDE_CLASSIFIER_PROVIDER_KEY,
      operation_key: REFERENCE_OPERATION_KEY,
      // Reutiliza la operación de «Claude busca empresas»: el paso se declara.
      agent_key: 'agent1',
      agent_step: isNameSearch ? 'empresa_por_nombre' : 'competidores_referencia',
      model: outcome.usage.model,
      input_tokens: outcome.usage.inputTokens,
      output_tokens: outcome.usage.outputTokens,
      results_returned: outcome.card ? 1 : 0,
      estimated_cost_usd: outcome.usage.estimatedCostUsd,
      status: outcome.errorCode ? 'error' : 'success',
      error_code: outcome.errorCode ?? undefined,
      duration_ms: Date.now() - startedMs,
      triggered_by: internalUserId,
      search_mode: isNameSearch ? 'name_search' : 'competitors',
      metadata: {
        contract_version: CLAUDE_CLASSIFIER_CONTRACT_VERSION,
        flow: 'competitor_reference',
        found: outcome.card !== null,
        // La clave y la ficha: la próxima vez la misma referencia no se vuelve a pagar.
        reference_key: referenceKey,
        ...(outcome.card ? { reference_card: toCachedReferenceCard(outcome.card) } : {}),
        web_search_requests: outcome.usage.webSearchRequests,
        pricing_source: outcome.usage.pricingSource,
      },
    }).catch(() => false);
  }

  if (outcome.errorCode) {
    return {
      ok: false,
      message: providerFailureNotice([outcome.errorCode]) ?? 'Rumbo no respondió. Intenta de nuevo en unos segundos.',
    };
  }
  if (!outcome.card) {
    return {
      ok: false,
      message: 'No pudimos identificar la empresa. Prueba con su sitio web (por ejemplo, alpina.com).',
    };
  }
  return { ok: true, reference: toReferenceResult(outcome.card, account, catalog.industries) };
}

function toReferenceResult(
  card: ReferenceCompanyCard,
  account: AccountRow | null,
  industries: ReadonlyArray<{ id: string; name: string }>,
): CompetitorReferenceCard {
  return {
    name: card.name,
    domain: card.domain,
    description: card.description,
    accountId: account?.id ?? null,
    ...(card.keywords.length > 0 ? { keywords: card.keywords } : {}),
    countryCode: card.countryCode,
    industryId: industries.find((i) => i.name === card.industryName)?.id ?? null,
  };
}
