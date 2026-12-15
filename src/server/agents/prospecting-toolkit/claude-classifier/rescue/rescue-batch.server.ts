/**
 * Agente 1 · Rescate con Claude — dependencias reales (sólo servidor).
 *
 * Todo con el cliente ADMINISTRATIVO: el rescate corre en segundo plano y la
 * tabla de reclamos globales sólo admite `service_role` (igual que Lusha).
 *
 * Escrituras: sólo `prospect_candidates` (metadata, tamaño estimado y, si Claude
 * demuestra que no cumple, `status='discarded'`), `prospect_discarded_dispositions`
 * (evidencia o paso a revisión), el reclamo de identidad y, con la búsqueda llena,
 * el banco gratuito (dueña 14-11). Nunca aprueba nada.
 */

import { withCorporateTreeGroupOpportunity } from '@/modules/prospect-batches/corporate-tree/corporate-tree-group-signal';
import { resolveMacroIndustryKey } from '@/modules/macro-industry-catalog/macro-industry-resolution';
import { isDeliveryCapExemptBatch, isRescueRecoveryUncappedBatch } from '@/modules/prospect-batches/delivery-cap';
import { resolveApolloCompanyBankPort } from '@/server/prospect-batches/company-bank/apollo-company-bank-port.server';
import { isAgent1ClaudeDomainFinderEnabled } from '@/lib/feature-flags.server';
import { buildLiveRescueOfficialIdentityResolver } from './rescue-official-identity.server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { resolveMaxDeliveredCandidates } from '@/modules/prospect-batches/delivery-cap';
import { BATCH_IDENTITY_BLOCKING_CANDIDATE_STATUSES } from '../../batch-identity-registry';
import { checkProviderQuotaAvailable } from '@/modules/budgets/budget-resolution';
import { logProviderUsage } from '@/modules/usage-tracking/logging';
import { sendDispositionToReviewCore } from '@/modules/prospect-discards/send-to-review-core';
import { claimGlobalIdentitiesForPersistedCandidates } from '@/server/prospect-batches/global-identity-claims-store';
import { checkCompanyDuplicate } from '../../duplicate-checker';
import { fetchSafePageHtml } from '../../website-verifier';
import { CLAUDE_PAGE_MAX_HTML_BYTES } from '../page-text';
import type { ClassifiableCandidateRow } from '../classification-metadata';
import { buildLiveClassifyCompanyDeps } from '../classify-company';
import { findOfficialWebsite } from '../domain-finder';
import {
  CLASSIFIER_PAGE_TIMEOUT_MS,
  classifyCompanyLive,
  loadClassifierCatalog,
  resolveActiveAnthropicModel,
} from '../classify-batch-candidates.server';
import { CLAUDE_CLASSIFIER_PROVIDER_KEY } from '../types';
import {
  CLAUDE_DOMAIN_SEARCH_EVIDENCE_KEY,
  CLAUDE_DOMAIN_SEARCH_OPERATION_KEY,
  DOMAIN_SEARCH_REASON_CODE,
  WEBSITE_SEARCH_REASON_CODES,
  asWebsiteSearchRow,
  pickRecentDomainSearch,
  RECENT_SEARCH_WINDOW_DAYS,
  type DomainDuplicateCheck,
  type PriorDomainSearchRow,
  type RecentDomainSearch,
  type RecentDomainSearchRow,
} from './domain-search';
import { findKnownCompanyMatch, type KnownCompanyRow } from './known-company-guard';
import { RESCUE_BATCH_MAX_COST_USD, RESCUE_BATCH_MAX_DOMAIN_SEARCHES, type RescueBatchDeps } from './rescue-batch';
import { RESCUABLE_DISPOSITION_REASON_CODES, type RescuableDispositionRow } from './rescue-dispositions';
import { SECTOR_MISMATCH_DISCARD_REASON } from './reassign-stored';
import { attachIndustryCatalogVersion, CLAUDE_RESCUE_METADATA_KEY, type CandidateRescuePatch } from './rescue-patch';
import { recheckCandidateDuplicates } from '@/server/prospect-batches/candidate-duplicate-recheck.server';
import { importRescueCaps, isImportBatchMetadata } from './import-rescue-caps';

/** Versión de catálogo de una macroindustria (la tabla exige industria + versión). */
async function loadIndustryCatalogVersion(industryId: string): Promise<string | null> {
  const { data, error } = await createSupabaseAdminClient()
    .from('industries')
    .select('catalog_version_id')
    .eq('id', industryId)
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error('[claude-rescue] industry catalog version read failed:', error.message);
    return null;
  }
  const version = (data as { catalog_version_id?: unknown } | null)?.catalog_version_id;
  return typeof version === 'string' && version ? version : null;
}

/** Añade `catalog_version_id` a unas columnas que cambian la industria (si la cambian). */
async function withCatalogVersion<T extends Record<string, unknown>>(columns: T): Promise<Record<string, unknown>> {
  if (typeof columns.industry_id !== 'string') return columns;
  return attachIndustryCatalogVersion(columns, await loadIndustryCatalogVersion(columns.industry_id));
}

/** Reintentos si otro proceso escribió la fila entre la lectura y la escritura. */
const WRITE_MAX_ATTEMPTS = 3;

async function patchCandidate(
  candidateId: string,
  buildPatch: Parameters<RescueBatchDeps['patchCandidate']>[1],
  expectedStatus: 'needs_review' | 'discarded' = 'needs_review',
): Promise<boolean> {
  const admin = createSupabaseAdminClient();
  for (let attempt = 0; attempt < WRITE_MAX_ATTEMPTS; attempt++) {
    const current = await admin
      .from('prospect_candidates')
      .select('metadata, status, updated_at')
      .eq('id', candidateId)
      .maybeSingle();
    if (current.error || !current.data) return false;
    const row = current.data as { metadata: Record<string, unknown> | null; status: string; updated_at: string };
    if (row.status !== expectedStatus) return false;
    const built = buildPatch(row.metadata);
    if (!built) return false;
    const patch = (await withCatalogVersion(built)) as CandidateRescuePatch;

    const { data, error } = await admin
      .from('prospect_candidates')
      .update(patch)
      .eq('id', candidateId)
      .eq('status', expectedStatus)
      .eq('updated_at', row.updated_at)
      .select('id');
    if (error) {
      console.error('[claude-rescue] candidate write failed:', error.message);
      return false;
    }
    if (Array.isArray(data) && data.length === 1) return true;
  }
  return false;
}

async function patchDispositionEvidence(
  dispositionId: string,
  buildEvidence: Parameters<RescueBatchDeps['patchDispositionEvidence']>[1],
): Promise<boolean> {
  const admin = createSupabaseAdminClient();
  for (let attempt = 0; attempt < WRITE_MAX_ATTEMPTS; attempt++) {
    const current = await admin
      .from('prospect_discarded_dispositions')
      .select('evidence, status, updated_at')
      .eq('id', dispositionId)
      .maybeSingle();
    if (current.error || !current.data) return false;
    const row = current.data as { evidence: Record<string, unknown> | null; status: string; updated_at: string };
    if (row.status !== 'discarded') return false;
    const evidence = buildEvidence(row.evidence);
    if (!evidence) return false;

    const { data, error } = await admin
      .from('prospect_discarded_dispositions')
      .update({ evidence })
      .eq('id', dispositionId)
      .eq('status', 'discarded')
      .eq('updated_at', row.updated_at)
      .select('id');
    if (error) {
      console.error('[claude-rescue] disposition write failed:', error.message);
      return false;
    }
    if (Array.isArray(data) && data.length === 1) return true;
  }
  return false;
}

/** SellUp + HubSpot en sólo lectura. Si alguna no se pudo revisar, NO se admite. */
async function checkDuplicateStrict(
  input: Parameters<NonNullable<RescueBatchDeps['domainSearch']>['checkDuplicate']>[0],
): Promise<DomainDuplicateCheck> {
  const result = await checkCompanyDuplicate(input);
  if (result.errors?.length) throw new Error(`duplicate_check_errors:${result.errors.join(' | ')}`);
  if (!result.checkedSources.includes('sellup') || !result.checkedSources.includes('hubspot')) {
    throw new Error(`duplicate_check_incomplete:${result.checkedSources.join(',')}`);
  }
  return { status: result.status, summary: result.summary };
}

/**
 * SOURCES-EC-CLOSE-2 — fuentes con el nombre comercial y la sigla OFICIALES por
 * número fiscal, por país. Sólo lectura, una consulta acotada por empresa.
 */
const OFFICIAL_NAME_SOURCE_KEYS: Readonly<Record<string, readonly string[]>> = {
  EC: ['ec_sri_trade_name_registry', 'ec_scvs_alias_registry'],
  // SOURCES-BO-CLOSE-1 — siglas oficiales por NIT (TELECEL, DMC, ENTEL de gob.bo).
  BO: ['bo_name_alias'],
};

async function loadOfficialNames(input: { countryCode: string; taxId: string }): Promise<string[]> {
  const sourceKeys = OFFICIAL_NAME_SOURCE_KEYS[input.countryCode];
  if (!sourceKeys) return [];
  try {
    const { data, error } = await createSupabaseAdminClient()
      .from('source_company_snapshots')
      .select('normalized_legal_name')
      .eq('country_code', input.countryCode)
      .in('source_key', [...sourceKeys])
      .eq('normalized_tax_id', input.taxId)
      .limit(5);
    if (error || !Array.isArray(data)) return [];
    return [
      ...new Set(
        (data as Array<{ normalized_legal_name: string | null }>)
          .map((row) => row.normalized_legal_name?.trim() ?? '')
          .filter((name) => name.length >= 3),
      ),
    ];
  } catch {
    return [];
  }
}

const liveDomainSearch: NonNullable<RescueBatchDeps['domainSearch']> = {
  officialNames: loadOfficialNames,
  findWebsite: (input, active) =>
    findOfficialWebsite(
      input,
      active.model,
      buildLiveClassifyCompanyDeps(active.apiKey, (website) => fetchSafePageHtml(website, CLASSIFIER_PAGE_TIMEOUT_MS, CLAUDE_PAGE_MAX_HTML_BYTES)),
    ),
  checkDuplicate: checkDuplicateStrict,
  findKnownCompany,
  findPriorSearches: (input) => findPriorDomainSearches(createSupabaseAdminClient(), input),
  findRecentSearch,
};

/** Filas de la misma empresa que se miran como mucho por cada criterio. */
const PRIOR_SEARCH_MAX_ROWS = 5;

/**
 * 21-10 — otras filas de Descartadas de la MISMA empresa con búsqueda del sitio ya
 * hecha (cualquier lote y estado): por número fiscal y por nombre normalizado + país.
 * Sólo lectura, dos consultas acotadas; la elección la hace `reusablePriorDomainSearch`.
 */
export async function findPriorDomainSearches(
  client: Pick<ReturnType<typeof createSupabaseAdminClient>, 'from'>,
  input: { dispositionId: string; taxId: string | null; name: string; countryCode: string | null },
): Promise<PriorDomainSearchRow[]> {
  const base = () =>
    client
      .from('prospect_discarded_dispositions')
      .select('id, evidence')
      .eq('reason_code', DOMAIN_SEARCH_REASON_CODE)
      .neq('id', input.dispositionId)
      .not(`evidence->${CLAUDE_DOMAIN_SEARCH_EVIDENCE_KEY}`, 'is', null);
  const queries = [
    ...(input.taxId ? [base().eq('provider_identifier', `tax:${input.taxId}`)] : []),
    ...(input.name && input.countryCode ? [base().eq('name', input.name).eq('country_code', input.countryCode)] : []),
  ].map((q) => q.order('updated_at', { ascending: false }).limit(PRIOR_SEARCH_MAX_ROWS));
  const results = await Promise.all(queries);
  const rows = new Map<string, PriorDomainSearchRow>();
  for (const { data, error } of results) {
    if (error) throw new Error(`prior_domain_search_read_failed:${error.message}`);
    for (const row of (data ?? []) as PriorDomainSearchRow[]) rows.set(row.id, row);
  }
  return [...rows.values()];
}

/**
 * 21-10 — búsquedas del sitio ya PAGADAS en un lote (filas de uso de
 * `company_domain_search`). Sólo lectura; `null` si no se puede leer.
 */
export async function readBatchDomainSearchCount(
  client: Pick<ReturnType<typeof createSupabaseAdminClient>, 'from'>,
  batchId: string,
): Promise<number | null> {
  const { count, error } = await client
    .from('provider_usage_logs')
    .select('id', { count: 'exact', head: true })
    .eq('batch_id', batchId)
    .eq('provider_key', CLAUDE_CLASSIFIER_PROVIDER_KEY)
    .eq('operation_key', CLAUDE_DOMAIN_SEARCH_OPERATION_KEY);
  return error || typeof count !== 'number' ? null : count;
}

/** Filas de «Descartadas» del país que se miran como mucho (las de los últimos 30 días). */
const RECENT_SEARCH_ROWS = 500;

/**
 * ¿La misma empresa ya tuvo una búsqueda de web pagada que no sirvió hace menos de 30 días?
 * Sólo lectura (admin: cualquier lote, cualquier vendedor; el gasto es del mismo presupuesto).
 * Las del país con decisión final en la ventana; la comparación por número fiscal o nombre la
 * hace `pickRecentDomainSearch`.
 */
async function findRecentSearch(input: {
  dispositionId: string;
  countryCode: string | null;
  taxId: string | null;
  name: string | null;
}): Promise<RecentDomainSearch | null> {
  if (!input.countryCode) return null;
  const since = new Date(Date.now() - RECENT_SEARCH_WINDOW_DAYS * 86_400_000).toISOString();
  const { data, error } = await createSupabaseAdminClient()
    .from('prospect_discarded_dispositions')
    .select('id, batch_id, name, provider_identifier, evidence')
    .eq('country_code', input.countryCode)
    .gte('updated_at', since)
    .in('evidence->claude_rescue->>decision', ['website_not_found', 'duplicate'])
    .order('updated_at', { ascending: false })
    .limit(RECENT_SEARCH_ROWS);
  if (error) throw new Error(`recent_search_read_failed:${error.message}`);
  return pickRecentDomainSearch(
    { id: input.dispositionId, name: input.name, taxId: input.taxId },
    (data ?? []) as RecentDomainSearchRow[],
    Date.now(),
  );
}

/**
 * AGENT1-RESCUE-KNOWN-COMPANY-GUARD-1 — candidatas del mismo lote (cualquier estado)
 * y candidatas vivas con el mismo número fiscal. Sólo lectura, dos consultas acotadas.
 */
async function findKnownCompany(input: {
  batchId: string;
  taxId: string | null;
  names: readonly string[];
}): Promise<DomainDuplicateCheck | null> {
  const client = createSupabaseAdminClient();
  const batch = await client
    .from('prospect_candidates')
    .select('name, tax_identifier, status')
    .eq('batch_id', input.batchId)
    .limit(KNOWN_COMPANY_BATCH_ROWS);
  if (batch.error) throw new Error(`known_company_batch_read_failed:${batch.error.message}`);
  let taxRows: KnownCompanyRow[] = [];
  if (input.taxId) {
    const sameTax = await client
      .from('prospect_candidates')
      .select('name, tax_identifier, status')
      .eq('tax_identifier', input.taxId)
      .in('status', [...BATCH_IDENTITY_BLOCKING_CANDIDATE_STATUSES])
      .limit(5);
    if (sameTax.error) throw new Error(`known_company_tax_read_failed:${sameTax.error.message}`);
    taxRows = (sameTax.data ?? []) as KnownCompanyRow[];
  }
  return findKnownCompanyMatch({
    names: input.names,
    taxId: input.taxId,
    batchRows: (batch.data ?? []) as KnownCompanyRow[],
    taxRows,
  });
}

/** Un lote tiene a lo sumo decenas de candidatas; el tope sólo acota la lectura. */
const KNOWN_COMPANY_BATCH_ROWS = 500;

/**
 * Búsqueda en árbol (FASE D): la que entra por el rescate en un lote cuyo grupo ya es cliente
 * de UBITS (o lo trabaja alguien) lleva la misma marca de oportunidad que las demás. Sólo
 * lectura del lote y una escritura en la propia candidata; otro lote ⇒ nada.
 */
async function tagRescuedTreeCandidate(candidateId: string): Promise<void> {
  const admin = createSupabaseAdminClient();
  const { data: candidate } = await admin
    .from('prospect_candidates')
    .select('batch_id, metadata, status')
    .eq('id', candidateId)
    .maybeSingle();
  const row = candidate as { batch_id: string | null; metadata: Record<string, unknown> | null; status: string } | null;
  if (!row?.batch_id || row.status !== 'needs_review') return;
  const { data: batch } = await admin.from('prospect_batches').select('metadata').eq('id', row.batch_id).maybeSingle();
  const next = withCorporateTreeGroupOpportunity(row.metadata, (batch as { metadata?: unknown } | null)?.metadata);
  if (!next) return;
  const { error } = await admin.from('prospect_candidates').update({ metadata: next }).eq('id', candidateId);
  if (error) throw new Error(error.message);
}

/** Filas de uso que se suman como mucho (un lote con más ya pasó el tope de sobra). */
const RESCUE_SPENT_MAX_ROWS = 5_000;

/**
 * AUDIT-A1-WS7 — lo gastado por el rescate de un lote en TODAS sus corridas: suma de
 * `provider_usage_logs` (Anthropic, `metadata.flow = 'claude_rescue'`). Sólo lectura;
 * `null` si no se puede leer.
 */
export async function readBatchRescueSpentUsd(
  client: Pick<ReturnType<typeof createSupabaseAdminClient>, 'from'>,
  batchId: string,
): Promise<number | null> {
  const { data, error } = await client
    .from('provider_usage_logs')
    .select('estimated_cost_usd')
    .eq('batch_id', batchId)
    .eq('provider_key', CLAUDE_CLASSIFIER_PROVIDER_KEY)
    .eq('metadata->>flow', 'claude_rescue')
    .limit(RESCUE_SPENT_MAX_ROWS);
  if (error || !Array.isArray(data)) return null;
  const total = (data as Array<{ estimated_cost_usd: number | string | null }>).reduce((acc, row) => {
    const n = Number(row.estimated_cost_usd ?? 0);
    return acc + (Number.isFinite(n) ? n : 0);
  }, 0);
  return Math.round(total * 1_000_000) / 1_000_000;
}

/** Lo que dura el candado si la vuelta muere sin soltarlo (una función de Vercel: 300 s). */
const RESCUE_LEASE_TTL_SECONDS = 330;

export function buildLiveRescueBatchDeps(triggeredBy: string | null): RescueBatchDeps {
  const domainSearchEnabled = isAgent1ClaudeDomainFinderEnabled();
  const reasonCodes = domainSearchEnabled
    ? [...RESCUABLE_DISPOSITION_REASON_CODES, ...WEBSITE_SEARCH_REASON_CODES]
    : [...RESCUABLE_DISPOSITION_REASON_CODES];
  return {
    ...(domainSearchEnabled ? { domainSearch: liveDomainSearch } : {}),
    resolveActiveModel: resolveActiveAnthropicModel,
    checkQuota: () => checkProviderQuotaAvailable(CLAUDE_CLASSIFIER_PROVIDER_KEY),
    loadBatchRescueSpentUsd: (batchId) => readBatchRescueSpentUsd(createSupabaseAdminClient(), batchId),
    loadBatchDomainSearchCount: (batchId) => readBatchDomainSearchCount(createSupabaseAdminClient(), batchId),
    // El rescate también corre SIN sesión (vueltas en cadena desde la ruta del cron):
    // el catálogo se lee con el cliente de servicio, sólo lectura.
    loadCatalog: () => loadClassifierCatalog(createSupabaseAdminClient()),
    loadReviewCandidates: async (batchId) => {
      const { data, error } = await createSupabaseAdminClient()
        .from('prospect_candidates')
        .select('id, industry_id, industry, source_primary, name, website, domain, country_code, country, status, metadata, tax_identifier, employee_count, company_size')
        .eq('batch_id', batchId)
        .eq('status', 'needs_review');
      if (error) throw new Error(`candidates_read_failed:${error.message}`);
      return (data ?? []) as ClassifiableCandidateRow[];
    },
    // AGENT1-DELIVERY-CAP-HARD-1 — máximo 10 por búsqueda: tope menos lo que ya está
    // vivo en el lote (los MISMOS estados que cuenta el escritor común).
    // Dueña 16-11 — TODAS las que están en revisión ocupan lugar, también las de otra
    // industria (antes no contaban y la búsqueda pasaba de 10: Prod d037c29a, 12). Las
    // de otra industria que el rescate encuentre ya no entran a revisión: van al banco.
    deliverySlots: async (batchId) => {
      const cap = resolveMaxDeliveredCandidates();
      if (cap === null) return null;
      // Dueña 14-11 — el tope de 10 es de «Empresas por criterios»: Árbol, Competidores
      // y Proveedores entregan todo lo que la IA rescate.
      const { data: batch } = await createSupabaseAdminClient()
        .from('prospect_batches')
        .select('metadata')
        .eq('id', batchId)
        .maybeSingle();
      if (isDeliveryCapExemptBatch((batch as { metadata?: unknown } | null)?.metadata)) return null;
      // Dueña 10-12 — recuperación puntual de descartadas: entra todo (la marca vence).
      if (isRescueRecoveryUncappedBatch((batch as { metadata?: unknown } | null)?.metadata, Date.now())) return null;
      const { count, error } = await createSupabaseAdminClient()
        .from('prospect_candidates')
        .select('id', { count: 'exact', head: true })
        .eq('batch_id', batchId)
        .in('status', [...BATCH_IDENTITY_BLOCKING_CANDIDATE_STATUSES]);
      // Revisión 16-11 — con tope y sin poder contar, NO hay lugar (al banco): antes `null`
      // dejaba la búsqueda sin tope y un fallo puntual permitía pasar de 10.
      if (error || count === null) return 0;
      return Math.max(0, cap - count);
    },
    loadDispositions: async (batchId) => {
      const { data, error } = await createSupabaseAdminClient()
        .from('prospect_discarded_dispositions')
        .select('id, batch_id, candidate_id, status, name, domain, country_code, industry, reason_code, evidence, round_origin, provider_identifier, source_primary')
        .eq('batch_id', batchId)
        .eq('status', 'discarded')
        .in('reason_code', reasonCodes);
      if (error) throw new Error(`dispositions_read_failed:${error.message}`);
      // Dueña 16-11 — la web rechazada (no es de la empresa) no se usa: se busca la correcta.
      return ((data ?? []) as RescuableDispositionRow[]).map(asWebsiteSearchRow);
    },
    loadBatchIndustryId: async (batchId) => {
      const { data } = await createSupabaseAdminClient()
        .from('prospect_batches')
        .select('metadata')
        .eq('id', batchId)
        .maybeSingle();
      const id = (data as { metadata?: { industry_id?: unknown } } | null)?.metadata?.industry_id;
      return typeof id === 'string' && id ? id : null;
    },
    // FEEDBACK 24-11 — «más de 300 empleados» escrito en la búsqueda: umbral del rescate.
    loadBatchAdditionalCriteria: async (batchId) => {
      const { data } = await createSupabaseAdminClient()
        .from('prospect_batches')
        .select('metadata->additional_criteria')
        .eq('id', batchId)
        .maybeSingle();
      const raw = (data as { additional_criteria?: unknown } | null)?.additional_criteria;
      return typeof raw === 'string' && raw.trim() ? raw : null;
    },
    loadSectorMismatchDiscards: async (batchId) => {
      const admin = createSupabaseAdminClient();
      const [candidates, dispositions] = await Promise.all([
        admin
          .from('prospect_candidates')
          .select('id, industry_id, industry, source_primary, name, website, domain, country_code, country, status, metadata')
          .eq('batch_id', batchId)
          .eq('status', 'discarded')
          .eq('metadata->claude_rescue->>discard_reason', SECTOR_MISMATCH_DISCARD_REASON),
        admin
          .from('prospect_discarded_dispositions')
          .select('id, batch_id, candidate_id, status, name, domain, country_code, industry, reason_code, evidence, round_origin, provider_identifier')
          .eq('batch_id', batchId)
          .eq('status', 'discarded')
          .eq('evidence->claude_rescue->>discard_reason', SECTOR_MISMATCH_DISCARD_REASON),
      ]);
      if (candidates.error) throw new Error(`sector_discards_read_failed:${candidates.error.message}`);
      if (dispositions.error) throw new Error(`sector_dispositions_read_failed:${dispositions.error.message}`);
      return {
        candidates: (candidates.data ?? []) as ClassifiableCandidateRow[],
        dispositions: (dispositions.data ?? []) as RescuableDispositionRow[],
      };
    },
    reopenDiscardedCandidate: (candidateId, buildPatch) => patchCandidate(candidateId, buildPatch, 'discarded'),
    patchDiscardedCandidate: (candidateId, buildPatch) => patchCandidate(candidateId, buildPatch, 'discarded'),
    // AGENT1-IMPORT-SAME-PIPELINE-1 — también los lotes importados: sus filas no traen
    // `target_completeness` y las vueltas siguientes (función nueva) lo leen de aquí.
    loadBatchHasClaudeCompanySearch: async (batchId) => {
      const { data } = await createSupabaseAdminClient()
        .from('prospect_batches')
        .select('source, metadata')
        .eq('id', batchId)
        .maybeSingle();
      const batch = data as { source?: string | null; metadata?: Record<string, unknown> | null } | null;
      return !!batch?.metadata?.claude_company_search || batch?.source === 'external_import';
    },
    // AGENT1-CORPORATE-TREE-8 — la web del grupo de un lote del árbol: la de la empresa de
    // partida y las que comparten dos o más filiales (citibank.com). Otro lote ⇒ [].
    loadBatchIsCorporateTree: async (batchId) => {
      const { data } = await createSupabaseAdminClient()
        .from('prospect_batches')
        .select('metadata')
        .eq('id', batchId)
        .maybeSingle();
      const metadata = (data as { metadata?: Record<string, unknown> | null } | null)?.metadata ?? null;
      return !!metadata && (metadata.search_mode === 'corporate_tree' || !!metadata.corporate_tree);
    },
    loadBatchGroupDomains: async (batchId) => {
      const admin = createSupabaseAdminClient();
      const { data } = await admin.from('prospect_batches').select('metadata').eq('id', batchId).maybeSingle();
      const tree = (data as { metadata?: { corporate_tree?: { root_domain?: unknown } } } | null)?.metadata?.corporate_tree;
      if (!tree) return [];
      const domains = new Set<string>();
      if (typeof tree.root_domain === 'string' && tree.root_domain) domains.add(tree.root_domain);
      const { data: rels } = await admin
        .from('agent1_company_relationships')
        .select('related_domain')
        .eq('batch_id', batchId)
        .not('related_domain', 'is', null)
        .limit(300);
      const uses = new Map<string, number>();
      for (const rel of rels ?? []) {
        const domain = String((rel as { related_domain?: unknown }).related_domain ?? '').toLowerCase();
        if (domain) uses.set(domain, (uses.get(domain) ?? 0) + 1);
      }
      for (const [domain, count] of uses) if (count >= 2) domains.add(domain);
      return [...domains];
    },
    classify: classifyCompanyLive,
    // SOURCES-CL-RESCUE-OFFICIAL-IDENTITY-1 — número fiscal oficial de lo que se admite.
    resolveOfficialIdentity: buildLiveRescueOfficialIdentityResolver(),
    logUsage: logProviderUsage,
    patchCandidate: (candidateId, buildPatch) => patchCandidate(candidateId, buildPatch),
    loadBatchImportCaps: async (batchId) => {
      const admin = createSupabaseAdminClient();
      const { data: batch, error } = await admin.from('prospect_batches').select('metadata').eq('id', batchId).maybeSingle();
      if (error || !isImportBatchMetadata((batch as { metadata?: unknown } | null)?.metadata)) return null;
      const { count, error: countError } = await admin
        .from('prospect_candidates')
        .select('id', { count: 'exact', head: true })
        .eq('batch_id', batchId)
        .eq('status', 'needs_review');
      if (countError || count === null) return null;
      return importRescueCaps(count, { costUsd: RESCUE_BATCH_MAX_COST_USD, domainSearches: RESCUE_BATCH_MAX_DOMAIN_SEARCHES });
    },
    recheckCandidateDuplicates: async (candidateId) => {
      const outcome = await recheckCandidateDuplicates(createSupabaseAdminClient(), candidateId);
      if (!outcome.ok) console.error('[claude-rescue] candidate duplicate recheck:', outcome.reason);
    },
    patchDispositionEvidence,
    admitDisposition: async (dispositionId, origin) => {
      const outcome = await sendDispositionToReviewCore(
        {
          supabase: createSupabaseAdminClient(),
          actorUserId: triggeredBy as string,
          // El lote es de quien corrió la búsqueda: el rescate no cruza de lote.
          isBatchInScope: async () => true,
          // FEEDBACK 29-10 — la rescatada se verifica en SellUp y HubSpot al volver: antes
          // quedaba «sin verificar» y no se podía aprobar (Casa Brugal, Ron Barceló).
          recheckDuplicates: (candidateId: string) =>
            recheckCandidateDuplicates(createSupabaseAdminClient(), candidateId),
        },
        dispositionId,
        origin.columns ? { ...origin, columns: await withCatalogVersion(origin.columns) } : origin,
      );
      if (outcome.outcome === 'sent' || outcome.outcome === 'idempotent') {
        await tagRescuedTreeCandidate(outcome.candidateId).catch((err: unknown) =>
          console.error('[claude-rescue] tree group tag failed:', err instanceof Error ? err.message : err),
        );
        return outcome.candidateId;
      }
      console.error('[claude-rescue] admit failed:', outcome.outcome);
      return null;
    },
    // Revisión 16-11 — candado por búsqueda (migración 167): una vuelta a la vez. Sin la
    // función (migración sin aplicar) responde `unavailable` y el rescate sigue igual.
    acquireBatchLease: async (batchId) => {
      const { data, error } = await createSupabaseAdminClient().rpc('agent1_try_claude_rescue_lease', {
        p_batch_id: batchId,
        p_ttl_seconds: RESCUE_LEASE_TTL_SECONDS,
      });
      if (error) return 'unavailable';
      return data === true ? 'acquired' : 'busy';
    },
    releaseBatchLease: async (batchId) => {
      await createSupabaseAdminClient().rpc('agent1_release_claude_rescue_lease', { p_batch_id: batchId });
    },
    // Dueña 14-11 — lo rescatado que no cabe en la búsqueda va al banco gratuito.
    loadBatchBankTarget: async (batchId) => {
      const { data } = await createSupabaseAdminClient()
        .from('prospect_batches')
        .select('industry, metadata')
        .eq('id', batchId)
        .maybeSingle();
      const batch = data as { industry?: string | null; metadata?: Record<string, unknown> | null } | null;
      const fromMeta = batch?.metadata?.macro_industry_key;
      const industryName = typeof batch?.industry === 'string' && batch.industry ? batch.industry : null;
      const macroIndustryKey =
        typeof fromMeta === 'string' && fromMeta
          ? fromMeta
          : industryName
            ? resolveMacroIndustryKey({ slug: null, displayName: industryName })
            : null;
      return { macroIndustryKey, industryName };
    },
    depositToBank: async (item) => {
      const port = resolveApolloCompanyBankPort();
      if (!port) return 'failed';
      const result = await port.store.deposit([item]);
      if (result.status !== 'ok') {
        console.error('[claude-rescue] bank deposit unavailable:', result.reason);
        return 'failed';
      }
      if (result.deposited > 0) return 'deposited';
      if (result.skippedInBank > 0) return 'already_in_bank';
      if (result.skippedClaimed > 0) return 'claimed';
      return 'failed';
    },
    markDispositionSent: async (dispositionId, rescue) => {
      const admin = createSupabaseAdminClient();
      const current = await admin
        .from('prospect_discarded_dispositions')
        .select('evidence, status')
        .eq('id', dispositionId)
        .maybeSingle();
      const row = current.data as { evidence: Record<string, unknown> | null; status: string } | null;
      if (current.error || !row || row.status !== 'sent_to_review') return;
      const { error } = await admin
        .from('prospect_discarded_dispositions')
        .update({ evidence: { ...(row.evidence ?? {}), [CLAUDE_RESCUE_METADATA_KEY]: rescue } })
        .eq('id', dispositionId)
        .eq('status', 'sent_to_review');
      if (error) console.error('[claude-rescue] disposition mark failed:', error.message);
    },
    claimIdentities: async (batchId, candidateIds) => {
      // AGENT1-CLAIMS-OWN-RECLAIM-1 — `admitDisposition` devuelve el id también en
      // `idempotent` (ya admitida y reclamada antes) y los vivos que ganaron NIT ya
      // tienen sus reclamos: lo que la fila ya tiene no se reenvía, para que no
      // choque consigo misma y quede `duplicate`.
      const outcome = await claimGlobalIdentitiesForPersistedCandidates(
        createSupabaseAdminClient(),
        batchId,
        candidateIds,
        { excludeClaimsAlreadyHeld: true },
      );
      if (outcome.degraded) console.error('[claude-rescue] identity claims degraded for batch', batchId);
    },
    nowIso: () => new Date().toISOString(),
    nowMs: () => Date.now(),
  };
}
