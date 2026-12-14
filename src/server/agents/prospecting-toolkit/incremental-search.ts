/**
 * Incremental Search Orchestrator (Hito 16T.1 / 16T.3 / 16AB.43.24)
 *
 * Ejecuta búsqueda incremental en hasta 2 rondas:
 *   Ronda 1: queries standard (buildCleanMultiQueryDiscoveryQueries)
 *   Ronda 2 (si persistable < minUsefulCandidates): expanded queries, filtrando seenDomains
 *
 * Hito 16T.3 — Novelty pre-check antes de decidir ronda 2.
 *   La decisión de ejecutar ronda 2 usa estimatePersistableAfterNovelty()
 *   en lugar de usefulSoFar (pre-novelty). Esto evita el bug donde el
 *   orquestador creía tener N útiles pero el writer descartaba la mayoría
 *   por novelty, resultando en muy pocos candidatos persistidos.
 *
 * Hito 16AB.43.24 — Discovery novelty-aware.
 *   - Carga memoria negativa de dominios ya sugeridos (agent_1, últimos 30 días).
 *   - Registra cuántos candidatos por ronda estaban en memoria negativa.
 *   - Detención temprana si R1 encontró 0 dominios nuevos Y no hay additionalCriteria
 *     que abra un ángulo distinto.
 *   - Persiste discovery_strategy en metadata del batch.
 *
 * REGLAS CRÍTICAS:
 * - No llama Tavily directamente (lo hace el pipeline con provider).
 * - No llama LLM ni Apollo ni Lusha.
 * - No escribe en Supabase ni HubSpot.
 * - estimatePersistableAfterNovelty hace solo un SELECT de lectura (no writes).
 * - El writer sigue aplicando novelty como guardia definitiva.
 * - dryRun=true (default) → no llama writeProspectingCandidates, no llama Supabase.
 */

import { createClient as createAdminClient } from '@supabase/supabase-js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { runProspectingPipeline } from './prospecting-pipeline';
import { writeProspectingCandidates, type LinkedInSearchOverride } from './candidate-writer';
import { depositWebSurplusToBank } from '@/server/prospect-batches/company-bank/web-company-bank-deposit.server';
import { resolveMaxDeliveredCandidates } from '@/modules/prospect-batches/delivery-cap';
import type { LinkedInSearchConfig } from './linkedin-company-search';
import { createTavilyLinkedInSearchProvider } from './linkedin-company-search-tavily';
import { createLinkedInUsageLoggerFn } from './tavily-usage-logging';
import {
  loadActiveTavilyLinkedInCompanySearchPricing,
  loadActiveApolloOrganizationEnrichmentPricing,
} from '@/modules/usage-tracking/provider-pricing';
import {
  isLinkedInCompanySearchEnabled,
  resolveApolloMaxEnrichmentsPerRun,
} from '@/lib/feature-flags.server';
import { resolveApolloMaxQueriesPerRun } from './apollo-cost-guardrails';
import { parseAdditionalCriteriaTokens } from '@/modules/prospect-batches/chat-wizard-execution/wizard-context-normalizer';
import { buildNoveltyIndex, evaluateCandidateNovelty } from './novelty-checker';
import {
  buildCleanMultiQueryDiscoveryQueries,
  buildExpandedMultiQueryDiscoveryQueries,
  classifyQuery,
} from './query-builder';
import { buildSearchStrategyFromCatalog } from './search-strategy-builder';
import {
  loadDiscoveryNegativeMemory,
  emptyNegativeMemory,
  countDomainsInNegativeMemory,
} from './discovery-negative-memory';
import { buildDiscoveryQueryPlan, hasDiversificationAvailable } from './query-planner';
import {
  buildSourceGuidedInvestigationQueries,
  getSourceGuidedQueriesForRound,
} from './source-guided-investigation';
import type { SourceGuidedInvestigationOutput } from './source-guided-investigation';
import type { ProspectingPipelineCandidate, ProspectingPipelineOutput, ProspectingPipelineSummary } from './types';
import type { CandidatePersistenceOutcome } from './prospect-candidate-persistence-readiness';
import type {
  IncrementalSearchInput,
  IncrementalSearchOutput,
  IncrementalSearchMetadata,
  IncrementalSearchRoundMeta,
  IncrementalSearchStoppedReason,
  DiscoveryStrategyMetadata,
  AdaptiveDiscoveryMetadata,
  IncrementalSearchPlanMeta,
  SearchStrategyRuntimeMetadata,
  BlockedQuerySample,
  SourceGuidedInvestigationMetadata,
} from './incremental-search-types';
import type { SearchStrategyV1 } from './types';
import type { TavilyUsageContext } from './tavily-usage-logging';
import type { RunCorrelationMetadata } from '@/modules/prospect-batches/chat-wizard-execution/wizard-run-correlation';
import { enrichBatchCandidatesWithTaxResolution } from '@/server/source-catalog/enrichment/tax-identifier-resolution/enrich-with-tax-resolution';
// AGENT1-APOLLO-DEFAULT-PATH-NET-NEW-PAGINATION — reutiliza EXACTAMENTE la
// misma maquinaria que ya cablea el camino de dos rondas: la autoridad
// histórica fuerte previa al pago, el provider Apollo (que ya sabe paginar
// cuando recibe netNewTarget + evaluateCandidateAcceptance) y la valla durable
// de página. Ningún motor nuevo — sólo este llamador nunca los invocaba.
import { type HistoricalCandidateRow } from './apollo-prepaid-historical-parity';
// AGENT1-APOLLO-PAGINATION-USEFULNESS-AUTHORITY-1 — la ÚNICA autoridad que
// decide qué organización consume el objetivo de PAGINACIÓN. Antes este archivo
// escribía su propio cuerpo y contaba NOVEDAD en vez de UTILIDAD.
import { createApolloPaginationAcceptanceEvaluator } from './apollo-pagination-usefulness-authority';
import { normalizeDomain } from './normalization';
import { TAVILY_RESULTS_PER_QUERY, buildTavilyMacroQueryPlan } from './tavily-query-plan';
import { loadTavilyQueryHistory } from './tavily-query-history';
import type { TavilyQueryHistory } from './tavily-query-space';
import { buildTavilyExcludeDomains, type TavilyExcludeDomainsResult } from './tavily-exclude-domains';
import type { ApolloOrgsSearchOptions } from './web-search-providers/apollo-organizations-search-provider';
import {
  readApolloPageFenceEntries,
  upsertApolloPageFenceEntry,
  releaseApolloPageFenceEntryNotCharged,
  type ApolloPageFenceIdentity,
} from './apollo-two-round/page-fence.server';
import {
  toApolloPageFenceOrganization,
  toApolloDurableResumeState,
  buildApolloPageFenceReadFailureBlock,
  type ApolloPageFenceEntry,
} from './apollo-two-round/page-fence';

/**
 * Q3F-5AU.16: Apollo-only fields layered on top of TavilyUsageContext for the
 * organization_enrichment run-level budget/pricing guard. Kept local to this
 * file (never added to tavily-usage-logging.ts, which must stay
 * provider-agnostic — see the "Anti-Apollo" guardrail test in
 * tavily-usage-logging.test.ts). web-search-tool.ts reads these same fields
 * back off the object via its own local intersection type.
 */
type ApolloRoundUsageContext = TavilyUsageContext & {
  remainingEnrichmentBudget?: number;
  organizationEnrichmentUnitCostUsd?: number | null;
  /**
   * A1-APOLLO-BUDGET-RECONCILIATION-1: correlación del run, para que cada
   * provider_usage_logs de Apollo (search y enrichment) quede atado a la MISMA
   * reserva por identificadores, y no por `created_at`.
   */
  runCorrelation?: RunCorrelationMetadata | null;
};

// ─── Defaults ─────────────────────────────────────────────────────────────────

const DEFAULT_MIN_USEFUL = 7;
const DEFAULT_TARGET_INTERNAL = 10;
const DEFAULT_MAX_ROUNDS = 2;
const DEFAULT_TARGET_PERSISTIBLE = 10;
const DEFAULT_MAX_RAW = 50;
const DEFAULT_COOLDOWN_DAYS = 30;
const DEFAULT_NEGATIVE_MEMORY_LOOKBACK_DAYS = 30;

// ─── LinkedIn company search (v1.16K-R) ──────────────────────────────────────
// Strictly-capped config used ONLY when ENABLE_LINKEDIN_COMPANY_SEARCH=true.
// Low caps keep credit exposure minimal for a controlled, opt-in trial:
//   - maxPerBatch 5 (v1.16K-R-I, was 3) → at most 5 candidates searched per batch (hard cap is 5).
//   - minConfidenceScore 65 (v1.16K-R-I, was 70) → admit mid-score candidates for wider coverage.
//   - maxQueriesPerCandidate 1             → 1 Tavily call/candidate.
//   - maxResultsPerQuery 3 (v1.16K-R-D.1) → scan up to 3 results per call to improve recall;
//     billing stays 1 credit/call (Tavily basic search pricing is per-call, not per-result).
// Max cost per batch: 5 credits = USD 0.040 (was USD 0.024 with maxPerBatch=3).
// When the flag is false (default), no override is built and the writer performs
// zero LinkedIn searches — preserving current behavior and cost exactly.
export const LINKEDIN_SEARCH_STRICT_CONFIG: LinkedInSearchConfig = {
  enabled: true,
  provider: 'tavily',
  maxPerBatch: 5,
  minConfidenceScore: 65,
  maxQueriesPerCandidate: 1,
  maxResultsPerQuery: 3,
};

/**
 * Builds the LinkedIn company search override for the writer, gated by the
 * ENABLE_LINKEDIN_COMPANY_SEARCH flag. Returns undefined when the flag is off,
 * so the writer runs with no LinkedIn search (DEFAULT_LINKEDIN_SEARCH_CONFIG,
 * disabled) and makes zero Tavily calls.
 *
 * usageContext is intentionally omitted: the writer injects its own internal
 * batchId (and dryRun/userId) so usage logs bind to the real batch. We DO pass
 * the resolved unitCostUsd, which the writer folds into that default context so
 * each LinkedIn usage log records estimated_cost_usd > 0 (v1.16K-R-B).
 *
 * Pricing (provider_pricing_config: tavily/linkedin_company_search/per_credit)
 * is resolved here. If it is missing, unitCostUsd stays null and a clear warning
 * is logged; the orchestrator then blocks real Tavily calls with
 * skipped_reason='missing_pricing' rather than silently logging $0.
 */
async function buildLinkedInSearchOverride(
  triggeredByUserId: string | null,
): Promise<LinkedInSearchOverride | undefined> {
  if (!isLinkedInCompanySearchEnabled()) return undefined;

  const pricing = await loadActiveTavilyLinkedInCompanySearchPricing();
  const unitCostUsd = pricing?.unitCostUsd ?? null;
  if (unitCostUsd === null) {
    console.warn(
      '[linkedin_company_search] No active provider_pricing_config row for ' +
        'tavily/linkedin_company_search/per_credit. Real Tavily LinkedIn calls ' +
        'will be blocked (skipped_reason=missing_pricing) to avoid logging $0. ' +
        'Apply migration 069 before enabling ENABLE_LINKEDIN_COMPANY_SEARCH.',
    );
  }

  return {
    config: LINKEDIN_SEARCH_STRICT_CONFIG,
    providerFn: createTavilyLinkedInSearchProvider(
      LINKEDIN_SEARCH_STRICT_CONFIG.maxResultsPerQuery ?? 3,
    ),
    usageLoggerFn: createLinkedInUsageLoggerFn(triggeredByUserId),
    unitCostUsd,
  };
}

// ─── Query cap constants (Hito v1.3) ─────────────────────────────────────────
// Standard: máximo 16 queries totales, 4 por ronda. Deep: 36 totales.
// El cap se aplica solo cuando queryOverrides es definido (controlable desde aquí).
export const STANDARD_TOTAL_QUERY_CAP = 16;
export const STANDARD_PER_ROUND_CAP = 4;
export const DEEP_TOTAL_QUERY_CAP = 36;

// ─── Writer gate pass rate assumption (v1.16K-K) ─────────────────────────────
// Conservative factor applied to the novelty-only persistible estimate to get
// a writer-gate-adjusted estimate for stop criterion purposes.
// The novelty precheck does not account for canonical identity, content/intermediary,
// external platform, company ownership, source URL quality, or business-fit gates.
// Using the raw novelty-only count as the sole stop criterion causes false
// target_reached when the writer gates reject most candidates (audit batch
// 42c8d601: 22 novelty-passed → 0 persisted).
export const WRITER_GATE_PASS_RATE_ASSUMPTION = 0.30;

// ─── Tipos internos ───────────────────────────────────────────────────────────

type NoveltyPrecheckResult = {
  persistable_candidates_count: number;
  novelty_skipped_estimated: number;
  pending_recent_suggestion_count: number;
  confirmed_duplicate_count: number;
  rejected_recently_count: number;
};

// ─── Helper: candidato útil ───────────────────────────────────────────────────

function isUsefulCandidate(c: ProspectingPipelineCandidate): boolean {
  return (
    c.scoring.qualityLabel === 'high_quality_new' ||
    c.scoring.qualityLabel === 'needs_review'
  );
}

// ─── Helper: extraer queries ejecutadas desde metadata ───────────────────────

function extractQueriesFromMeta(meta: Record<string, unknown> | undefined): string[] {
  if (!meta) return [];
  const qe = meta['queries_executed'];
  if (Array.isArray(qe) && qe.every((q) => typeof q === 'string')) return qe as string[];
  return [];
}

// ─── Helper: admin client (null si env no configurado) ───────────────────────

function tryGetAdminClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createAdminClient(url, key);
}

// ─── L2.8: Helper: agregar diagnostics Apollo por ronda al batch metadata ────

/**
 * Agrega los diagnósticos Apollo de todas las rondas para incluir en extraBatchMetadata.
 * Suma conteos numéricos, preserva la metadata del gate de la primera ronda significativa.
 * Solo se invoca cuando isApolloProvider=true y hay al menos una ronda ejecutada.
 */
function mergeApolloBatchDiagnostics(rounds: Array<Record<string, unknown>>): Record<string, unknown> {
  let rawResultsCount = 0;
  let normalizedResultsCount = 0;
  let postGateCount = 0;
  let rejectedCount = 0;
  let gateMeta: unknown = undefined;
  let diagnostics: unknown = undefined;

  for (const meta of rounds) {
    rawResultsCount += (typeof meta['apollo_raw_results_count'] === 'number' ? meta['apollo_raw_results_count'] : 0);
    normalizedResultsCount += (typeof meta['apollo_normalized_results_count'] === 'number' ? meta['apollo_normalized_results_count'] : 0);
    postGateCount += (typeof meta['apollo_post_gate_results_count'] === 'number' ? meta['apollo_post_gate_results_count'] : 0);
    rejectedCount += (typeof meta['apollo_sector_rejected_count'] === 'number' ? meta['apollo_sector_rejected_count'] : 0);
    // Tomar gate y diagnostics de la primera ronda que los tenga
    if (gateMeta === undefined && meta['apollo_sector_relevance_gate']) gateMeta = meta['apollo_sector_relevance_gate'];
    if (diagnostics === undefined && meta['apollo_result_diagnostics']) diagnostics = meta['apollo_result_diagnostics'];
  }

  return {
    apollo_raw_results_count: rawResultsCount,
    apollo_normalized_results_count: normalizedResultsCount,
    apollo_post_gate_results_count: postGateCount,
    apollo_sector_rejected_count: rejectedCount,
    ...(gateMeta !== undefined ? { apollo_sector_relevance_gate: gateMeta } : {}),
    ...(diagnostics !== undefined ? { apollo_result_diagnostics: diagnostics } : {}),
  };
}

// ─── estimatePersistableAfterNovelty ─────────────────────────────────────────

/**
 * Estima cuántos candidatos útiles sobrevivirían el novelty filter del writer.
 *
 * Usa la misma lógica (buildNoveltyIndex + evaluateCandidateNovelty) que el
 * writer, pero solo lee — no crea batch ni candidatos.
 *
 * Este es un pre-check estimado para tomar la decisión de ronda 2.
 * El writer SIEMPRE aplica novelty nuevamente como guardia definitiva.
 *
 * Solo se invoca cuando dryRun=false (requiere Supabase admin client).
 */
export async function estimatePersistableAfterNovelty(params: {
  supabase: SupabaseClient;
  candidates: ProspectingPipelineCandidate[];
  cooldownDays?: number;
}): Promise<NoveltyPrecheckResult> {
  const { supabase, candidates, cooldownDays = DEFAULT_COOLDOWN_DAYS } = params;

  if (candidates.length === 0) {
    return {
      persistable_candidates_count: 0,
      novelty_skipped_estimated: 0,
      pending_recent_suggestion_count: 0,
      confirmed_duplicate_count: 0,
      rejected_recently_count: 0,
    };
  }

  const domains = candidates.map((c) => c.domain ?? null);
  const index = await buildNoveltyIndex(supabase, domains);

  let persistable = 0;
  let noveltySkipped = 0;
  let pendingRecent = 0;
  let confirmedDuplicate = 0;
  let rejectedRecently = 0;

  for (const c of candidates) {
    const result = evaluateCandidateNovelty(
      { name: c.name, domain: c.domain, website: c.website },
      index,
      cooldownDays,
    );
    if (result.shouldSkip) {
      noveltySkipped++;
      if (result.status === 'pending_recent_suggestion') pendingRecent++;
      else if (result.status === 'confirmed_duplicate') confirmedDuplicate++;
      else if (result.status === 'rejected_recently') rejectedRecently++;
    } else {
      persistable++;
    }
  }

  return {
    persistable_candidates_count: persistable,
    novelty_skipped_estimated: noveltySkipped,
    pending_recent_suggestion_count: pendingRecent,
    confirmed_duplicate_count: confirmedDuplicate,
    rejected_recently_count: rejectedRecently,
  };
}

// ─── Enrichment post-discovery (Hito FIX-P0 + P1.1) ──────────────────────────

/**
 * Ejecuta enrichment post-discovery para candidatos del batch.
 * Solo para Colombia (CO). Non-blocking — nunca revienta el batch.
 *
 * Hito P1.1: resuelve NIT desde source_company_snapshots (SIIS) antes del
 * enrichment, para que fuentes que requieren tax_identifier puedan matchear.
 *
 * Lee candidatos desde la BD, resuelve tax_identifier si es posible,
 * persiste tax_identifier_resolution y tax_identifier, ejecuta enrichment
 * con el NIT resuelto, y persiste source_enrichment.
 */
/** Candidatas ya guardadas en el lote (de cualquier vuelta). Un fallo cuenta como 0. */
async function countBatchCandidates(
  supabase: NonNullable<Parameters<typeof enrichBatchCandidates>[0]>,
  batchId: string,
): Promise<number> {
  const { count, error } = await supabase
    .from('prospect_candidates')
    .select('id', { count: 'exact', head: true })
    .eq('batch_id', batchId);
  if (error) {
    console.warn('[incremental-search] conteo de candidatas del lote falló:', error.message);
    return 0;
  }
  return count ?? 0;
}

export async function enrichBatchCandidates(
  supabase: SupabaseClient,
  batchId: string,
  countryCode: string,
): Promise<{ candidatesProcessed: number; sourcesApplied: string[]; warnings: string[]; errors: string[]; taxResolutionStatus?: import('@/server/source-catalog/enrichment/tax-identifier-resolution/types').TaxIdentifierResolutionBatchMetadata }> {
  if (countryCode !== 'CO' && countryCode !== 'MX' && countryCode !== 'CL') {
    return { candidatesProcessed: 0, sourcesApplied: [], warnings: [], errors: [] };
  }

  try {
    const result = await enrichBatchCandidatesWithTaxResolution(supabase, batchId, countryCode);

    return {
      candidatesProcessed: result.candidatesProcessed,
      sourcesApplied: result.sourcesApplied,
      warnings: result.warnings,
      errors: result.errors,
      taxResolutionStatus: result.taxResolutionStatus,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { candidatesProcessed: 0, sourcesApplied: [], warnings: [], errors: [msg] };
  }
}

// ─── Strategy query filter (Hito v1.8.1) ────────────────────────────────────

type StrategyFilterResult = {
  allowed: string[];
  blockedSamples: BlockedQuerySample[];
  sourceGuidedAllowed: number;
  sourceGuidedBlocked: number;
  fallbackAllowed: number;
};

/**
 * Filtra queries usando SearchStrategyV1.
 * Bloquea source-guided queries cuyo querySourceKey está en blockedSourceKeys.
 * Standard queries (querySourceKey=null) siempre pasan como fallback_web_query.
 */
function filterQueriesByStrategy(
  queries: string[],
  strategy: SearchStrategyV1,
  country: string,
  industry: string,
): StrategyFilterResult {
  const allowed: string[] = [];
  const blockedSamples: BlockedQuerySample[] = [];
  let sourceGuidedAllowed = 0;
  let sourceGuidedBlocked = 0;
  let fallbackAllowed = 0;

  for (const q of queries) {
    const { queryType, querySourceKey } = classifyQuery(q, country, industry);
    if (queryType === 'source_guided' && querySourceKey !== null) {
      if (strategy.queryStrategy.blockedSourceKeys.includes(querySourceKey)) {
        sourceGuidedBlocked++;
        if (blockedSamples.length < 3) {
          blockedSamples.push({
            query_text: q,
            query_source_key: querySourceKey,
            reason: `source_key_${querySourceKey}_blocked_by_search_strategy`,
          });
        }
      } else {
        sourceGuidedAllowed++;
        allowed.push(q);
      }
    } else {
      fallbackAllowed++;
      allowed.push(q);
    }
  }

  return { allowed, blockedSamples, sourceGuidedAllowed, sourceGuidedBlocked, fallbackAllowed };
}

// ─── Orquestador principal ────────────────────────────────────────────────────

export async function runIncrementalProspectingSearch(
  input: IncrementalSearchInput,
  // For testing only: inject a custom writer to verify existingBatchId forwarding.
  // Production callers always omit this parameter.
  writerOverride?: typeof writeProspectingCandidates,
  // For testing only: inject a custom pipeline to capture per-round usageContext.
  // Production callers always omit this parameter.
  pipelineOverride?: typeof runProspectingPipeline,
  // AGENT1-APOLLO-DEFAULT-PATH-NET-NEW-PAGINATION — for testing only: inject
  // fake page-fence read/write so the durable-fence scenarios (write failure,
  // resume, indeterminate) are deterministic and never depend on whether a
  // real Supabase admin client happens to be resolvable in the process env.
  // Production callers always omit this parameter — the real functions from
  // `apollo-two-round/page-fence.server` are used, exactly like the two-round
  // path uses them.
  pageFenceDepsOverride?: {
    readEntries: typeof readApolloPageFenceEntries;
    writeEntry: typeof upsertApolloPageFenceEntry;
    /** WS6 · F2 — opcional; ausente ⇒ la función real. */
    releaseEntry?: typeof releaseApolloPageFenceEntryNotCharged;
  },
): Promise<IncrementalSearchOutput> {
  const readPageFenceEntriesFn = pageFenceDepsOverride?.readEntries ?? readApolloPageFenceEntries;
  const writePageFenceEntryFn = pageFenceDepsOverride?.writeEntry ?? upsertApolloPageFenceEntry;
  const releasePageFenceEntryFn =
    pageFenceDepsOverride?.releaseEntry ?? releaseApolloPageFenceEntryNotCharged;
  const minUsefulCandidates = input.minUsefulCandidates ?? DEFAULT_MIN_USEFUL;
  const targetInternal = input.targetInternal ?? DEFAULT_TARGET_INTERNAL;
  const maxRounds = input.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const maxTotalRawToEvaluate = input.maxTotalRawToEvaluate ?? DEFAULT_MAX_RAW;
  const dryRun = input.dryRun !== false;
  const targetPersistibleCandidates = input.targetPersistibleCandidates ?? DEFAULT_TARGET_PERSISTIBLE;

  const allCandidates: ProspectingPipelineCandidate[] = [];
  const roundsMeta: IncrementalSearchRoundMeta[] = [];
  const warnings: string[] = [];
  const seenDomains = new Set<string>();
  const usedQueryTexts = new Set<string>();

  let totalRawEvaluated = 0;
  let stoppedReason: IncrementalSearchStoppedReason = 'max_rounds_reached';
  let lastPipelineOutput: ProspectingPipelineOutput | null = null;
  let writerBatchId: string | null = null;
  let writerCandidatesCreated: number | undefined = undefined;
  // A1-APOLLO-PERSISTENCE-READINESS-4 § 7 — resultado real de la escritura. Se
  // captura también cuando el writer falla: ese caso es precisamente el que
  // antes sólo dejaba un `warning` y llegaba a la UI como un vacío normal.
  let writerPersistenceOutcome: CandidatePersistenceOutcome | undefined = undefined;
  let totalExcludedByNegativeMemory = 0;

  // ─── Query cap tracking (Hito v1.3) ─────────────────────────────────────────
  let totalQueriesExecuted = 0;
  let totalQueriesGenerated = 0;
  let totalQueriesSkippedByCap = 0;

  // ─── Apollo global query budget (v1.16K-AC) ──────────────────────────────────
  // Cap que se acumula a lo largo de TODAS las rondas para provider apollo_organizations.
  // Resuelve la causa raíz del consumo excesivo (N rondas × cap_por_invocación).
  // Tavily y mock no se ven afectados.
  const isApolloProvider = input.webSearchProvider === 'apollo_organizations';
  const apolloGlobalCap = isApolloProvider ? resolveApolloMaxQueriesPerRun() : Infinity;
  let apolloQueriesExecutedTotal = 0;

  // ─── Apollo organization_enrichment run-level budget (Q3F-5AU.16) ────────────
  // Fix 1: AGENT1_APOLLO_MAX_ENRICHMENTS_PER_RUN was previously applied per
  // runApolloOrganizationsSearch call (per query), so N queries in one wizard
  // execution could each enrich up to the cap independently — e.g. 3 queries ×
  // 3 enrichments = 9 real enrichment calls. apolloEnrichmentsExecutedTotal
  // accumulates real attempts (from apollo_enrichment_attempted_count_total,
  // reported by web-search-tool.ts) across ALL rounds/queries so the true max
  // per wizard execution equals resolveApolloMaxEnrichmentsPerRun().
  //
  // Fix 2: runtime pricing guard. organization_enrichment must have a live,
  // active provider_pricing_config row before any real enrichment call is
  // allowed. Resolved once per wizard execution (not per round/query) since
  // pricing does not change mid-run. If missing, the budget is forced to 0 for
  // the entire execution — no enrichOrg call, no fabricated cost line.
  let organizationEnrichmentUnitCostUsd: number | null = null;
  if (isApolloProvider) {
    try {
      const pricing = await loadActiveApolloOrganizationEnrichmentPricing();
      organizationEnrichmentUnitCostUsd = pricing?.unitCostUsd ?? null;
    } catch {
      organizationEnrichmentUnitCostUsd = null;
    }
    if (organizationEnrichmentUnitCostUsd === null) {
      console.warn(
        '[organization_enrichment] No active provider_pricing_config row for ' +
          'apollo/organization_enrichment/per_credit. Real Apollo organization ' +
          'enrichment calls are blocked for this run (enrichment budget forced ' +
          'to 0) to avoid logging a fabricated cost. Confirm migration 079 is applied.',
      );
    }
  }
  const apolloEnrichmentGlobalCap = isApolloProvider
    ? (organizationEnrichmentUnitCostUsd === null ? 0 : resolveApolloMaxEnrichmentsPerRun())
    : Number.POSITIVE_INFINITY;
  let apolloEnrichmentsExecutedTotal = 0;

  // ─── L2.8: diagnósticos Apollo por ronda ─────────────────────────────────────
  // Recolecta metadata de trazabilidad del web search output de cada ronda Apollo.
  // Se propaga a extraBatchMetadata para que el batch sea diagnosticable.
  // Tavily y mock no se ven afectados.
  const apolloRoundDiagnostics: Array<Record<string, unknown>> = [];

  const allQueryTraceSummaryEntries: Array<{
    query_text: string;
    query_type: string;
    query_source_key: string | null;
    round_number: number;
  }> = [];

  const writerFn = writerOverride ?? writeProspectingCandidates;
  const pipelineFn = pipelineOverride ?? runProspectingPipeline;

  // Admin client para novelty pre-check y negative memory (solo cuando dryRun=false)
  const adminSupabase: SupabaseClient | null = dryRun ? null : tryGetAdminClient();
  if (!dryRun && !adminSupabase) {
    warnings.push('novelty_precheck_unavailable: Supabase env vars not set; falling back to pre-novelty useful count for round decision.');
  }

  // ── Carga memoria negativa (Hito 16AB.43.24) ─────────────────────────────────
  // Dominios ya sugeridos en corridas previas de agent_1. Se usa para:
  //   a) Registrar cuántos resultados por ronda ya estaban vistos.
  //   b) Informar la decisión de early stop.
  const negativeMemoryScope = {
    countryCode: input.countryCode,
    industryName: input.industry,
    subindustryNames: input.subindustries ?? [],
    lookbackDays: DEFAULT_NEGATIVE_MEMORY_LOOKBACK_DAYS,
  };
  const negativeMemory = adminSupabase
    ? await loadDiscoveryNegativeMemory(adminSupabase, negativeMemoryScope).catch(() => {
        warnings.push('negative_memory_load_error: fallback to empty memory');
        return emptyNegativeMemory(negativeMemoryScope);
      })
    : emptyNegativeMemory(negativeMemoryScope);

  // ── Query planner (Hito 16AB.43.24) ──────────────────────────────────────────
  // Genera metadata de plan sin ejecutar queries. Se actualiza con el count de
  // persistables de R1 antes de planificar R2.
  const basePlan = buildDiscoveryQueryPlan({
    industry: input.industry,
    country: input.country,
    subindustries: input.subindustries ?? [],
    additionalCriteria: input.additionalCriteria ?? null,
  });

  // ── Search strategy (Hito v1.8.1) ───────────────────────────────────────────
  // Materializa SearchStrategyV1 para filtrar source-guided queries en runtime.
  const searchStrategy: SearchStrategyV1 = buildSearchStrategyFromCatalog({
    countryCode: input.countryCode,
    country: input.country,
    industry: input.industry,
    subindustries: input.subindustries ?? [],
    additionalCriteria: input.additionalCriteria ?? null,
  });

  // Runtime counters — acumulados a lo largo de todas las rondas
  let strategySourceGuidedAllowed = 0;
  let strategySourceGuidedBlocked = 0;
  let strategyFallbackAllowed = 0;
  const allBlockedSamples: BlockedQuerySample[] = [];

  // ── Source-Guided Investigation (Hito v1.12) ──────────────────────────────
  // Genera query packs de alta precisión antes del loop de rondas.
  // Los packs se integran al queryOverrides de cada ronda con prioridad alta.
  const sourceGuidedInvestigationOutput: SourceGuidedInvestigationOutput = buildSourceGuidedInvestigationQueries({
    countryCode: input.countryCode,
    country: input.country,
    industry: input.industry,
    subindustries: input.subindustries ?? [],
    searchStrategy,
    additionalCriteria: input.additionalCriteria ?? null,
  });

  let investigationSourceGuidedAdded = 0;
  let investigationSourceGuidedBlocked = 0;
  let investigationFallbackAdded = 0;

  // Acumula el último resultado de pre-check para metadata
  let lastNoveltyPrecheck: NoveltyPrecheckResult | null = null;
  let round1PersistableCount: number | undefined = undefined;

  // ── AGENT1-TAVILY-V2-1 § 1 — plan de consultas sobre la macro industria ────
  // Sólo Tavily. Con una de las 12 macro industrias, el plan es la ÚNICA fuente
  // de consultas de todas las rondas: términos calibrados del catálogo, cada uno
  // una vez, rotados por lote. Industria legacy ⇒ `null` y el camino de siempre.
  //
  // AGENT1-TAVILY-QUERY-SPACE-1 — el plan lee lo que ya buscaron las corridas de
  // Tavily del mismo país e industria (sólo lectura) para no repetir búsquedas
  // entre vendedores ni entre días. Sin cliente o con error ⇒ historial vacío.
  const tavilyPlanNowMs = Date.now();
  let tavilyHistory: TavilyQueryHistory = new Map();
  let tavilyHistoryStatus: 'loaded' | 'unavailable' | 'skipped' = 'skipped';
  let tavilyHistoryBatchesRead = 0;
  if (input.webSearchProvider === 'tavily' && adminSupabase) {
    try {
      const loaded = await loadTavilyQueryHistory(adminSupabase, {
        countryCode: input.countryCode,
        industry: input.industry,
        nowMs: tavilyPlanNowMs,
        excludeBatchId: input.existingBatchId ?? null,
      });
      tavilyHistory = loaded.history;
      tavilyHistoryBatchesRead = loaded.batchesRead;
      tavilyHistoryStatus = 'loaded';
    } catch {
      tavilyHistoryStatus = 'unavailable';
      warnings.push('tavily_query_history_unavailable: plan built as a fresh segment');
    }
  }
  const tavilyMacroQueryPlan = input.webSearchProvider === 'tavily'
    ? buildTavilyMacroQueryPlan({
        industry: input.industry,
        country: input.country,
        countryCode: input.countryCode,
        seedKey: input.existingBatchId ?? `${input.countryCode}:${input.industry}`,
        additionalCriteria: input.additionalCriteria,
        history: tavilyHistory,
        nowMs: tavilyPlanNowMs,
      })
    : null;

  // AGENT1-TAVILY-V2-1 § 2 — la última lista de exclusión enviada, para metadata.
  let lastTavilyExclusion: TavilyExcludeDomainsResult | null = null;

  for (let round = 1; round <= maxRounds; round++) {
    const subindustries = input.subindustries ?? [];

    let queryOverrides: string[] | undefined;
    if (tavilyMacroQueryPlan) {
      queryOverrides = (tavilyMacroQueryPlan.rounds[round - 1] ?? [])
        .filter((q) => !usedQueryTexts.has(q));
      if (queryOverrides.length === 0) {
        stoppedReason = 'novelty_exhausted_no_diversification_available';
        break;
      }
    } else if (round === 1) {
      queryOverrides = subindustries.length > 0
        ? buildCleanMultiQueryDiscoveryQueries(input.industry, input.country, subindustries)
        : undefined;
    } else if (round === 2) {
      // R2: usar planner para obtener queries con SECOP gating correcto
      const excludeSources = basePlan.secop_excluded ? ['co_secop2'] : [];
      queryOverrides = buildExpandedMultiQueryDiscoveryQueries(
        input.industry,
        input.country,
        subindustries,
        { excludeSources },
      );
    } else if (round === 3) {
      // R3: partner/implementation angle — queries de ángulo implementador
      // Hito 16AB.43.27: eliminadas "nosotros" y "contacto" para evitar páginas genéricas
      // Hito 16AB.43.28: eliminado "casos de éxito" para evitar páginas de content/artículo
      const r3Queries = [
        `implementador ${input.industry} ${input.country} clientes corporativos empresa oficial`,
        `partner ${input.industry} ${input.country} soluciones empresariales certificado`,
        `integrador ${input.industry} ${input.country} software empresa oficial corporativo`,
        // Hito v1.5: reemplaza "consultor {industry} {country} transformación digital empresas"
        // — demasiado genérica, atraía artículos de consultoría/medios.
        `consultor ERP CRM ${input.country} implementación empresas`,
        `proveedor ${input.industry} ${input.country} software empresarial clientes`,
      ];
      queryOverrides = r3Queries.filter(q => !usedQueryTexts.has(q));
      if (queryOverrides.length === 0) {
        stoppedReason = 'novelty_exhausted_no_diversification_available';
        break;
      }
    } else if (round === 4) {
      // R4: corporate buyer/ecosystem angle
      // Hito 16AB.43.27: eliminadas "nosotros" y "contacto" para evitar páginas genéricas
      // Hito 16AB.43.28: eliminado "caso de éxito" para evitar páginas de content/artículo
      const r4Queries = [
        `software empresarial ${input.industry} ${input.country} proveedor B2B corporativo`,
        // Hito v1.4: reemplaza "empresa sector corporativo ecosistema" — demasiado genérica,
        // atraía artículos/medios de contenido en lugar de empresas candidato.
        `implementador ERP CRM ${input.country} empresa oficial clientes corporativos`,
        // Hito v1.5: reemplaza "proveedor {industry} {country} transformación digital clientes"
        // — "transformación digital" atraía contenido/medios genéricos.
        `proveedor software ${input.industry} ${input.country} B2B clientes corporativos`,
        `${input.industry} empresa ${input.country} cartera clientes corporativo`,
        // Hito v1.5: reemplaza "{industry} {country} empresa solución tecnológica corporativa"
        // — demasiado genérica; esta versión ancla a productos concretos (ERP/SaaS).
        `${input.industry} ${input.country} empresa software ERP SaaS oficial`,
      ];
      queryOverrides = r4Queries.filter(q => !usedQueryTexts.has(q));
      if (queryOverrides.length === 0) {
        stoppedReason = 'novelty_exhausted_no_diversification_available';
        break;
      }
    }

    // ── Source-Guided Investigation injection (Hito v1.12) ───────────────────
    // Pre-pende queries de alta precisión del investigation pack antes del
    // strategy filter. Así las source-guided se priorizan sobre fallback.
    // Máximo 2 por ronda para no saturar el per-round cap (4) y dejar espacio
    // a queries de subindustria, fintech, y otras señales contextuales.
    // AGENT1-TAVILY-V2-1: con plan de macro industria no se inyecta nada — el plan
    // ya decide las 4 consultas de la ronda y su gasto es predecible.
    if (queryOverrides !== undefined && sourceGuidedInvestigationOutput.enabled && !tavilyMacroQueryPlan) {
      const MAX_INVESTIGATION_PER_ROUND = 2;
      const roundInvestigationQueries = getSourceGuidedQueriesForRound(
        sourceGuidedInvestigationOutput,
        round as 1 | 2,
      );
      const cappedInvestigation = roundInvestigationQueries.slice(0, MAX_INVESTIGATION_PER_ROUND);
      if (cappedInvestigation.length > 0) {
        const beforeLen = queryOverrides.length;
        queryOverrides = [...cappedInvestigation, ...queryOverrides];
        investigationSourceGuidedAdded += cappedInvestigation.length;
        const addedCount = queryOverrides.length - beforeLen;
        investigationFallbackAdded += beforeLen;
      }
    }

    // ── Strategy filter (Hito v1.8.1) ────────────────────────────────────────
    // Bloquea source-guided queries cuyos sourceKey están en blockedSourceKeys.
    // Se aplica antes del query cap para que el cap opere sobre el conjunto ya filtrado.
    if (queryOverrides !== undefined) {
      const filterResult = filterQueriesByStrategy(
        queryOverrides,
        searchStrategy,
        input.country,
        input.industry,
      );
      queryOverrides = filterResult.allowed;
      strategySourceGuidedBlocked += filterResult.sourceGuidedBlocked;
      if (filterResult.blockedSamples.length > 0 && allBlockedSamples.length < 3) {
        allBlockedSamples.push(...filterResult.blockedSamples.slice(0, 3 - allBlockedSamples.length));
      }
    }

    // ── Query cap application (Hito v1.3) ─────────────────────────────────────
    // Cap applies only to explicitly defined queryOverrides (controllable from here).
    // When queryOverrides is undefined, the pipeline uses its own defaults (uncontrolled).
    const hasExplicitOverrides = queryOverrides !== undefined;
    if (hasExplicitOverrides) {
      const rawLen = queryOverrides!.length;
      totalQueriesGenerated += rawLen;
      const remainingBudget = Math.max(0, STANDARD_TOTAL_QUERY_CAP - totalQueriesExecuted);
      const allowedThisRound = Math.min(STANDARD_PER_ROUND_CAP, remainingBudget);
      if (rawLen > allowedThisRound) {
        totalQueriesSkippedByCap += rawLen - allowedThisRound;
        queryOverrides = queryOverrides!.slice(0, allowedThisRound);
      }
      // If no budget remains, stop before calling the pipeline.
      if (allowedThisRound <= 0) {
        stoppedReason = 'max_rounds_reached';
        break;
      }
    }

    // ── Apollo global query budget cap (v1.16K-AC) ────────────────────────────
    // Aplica DESPUÉS del cap por ronda para que ambas restricciones sean respetadas.
    // Garantiza que el total de queries Apollo no supere apolloGlobalCap aunque
    // el orquestador ejecute múltiples rondas.
    if (isApolloProvider) {
      const apolloRemaining = apolloGlobalCap - apolloQueriesExecutedTotal;
      if (apolloRemaining <= 0) {
        stoppedReason = 'max_rounds_reached';
        break;
      }
      if (queryOverrides !== undefined && queryOverrides.length > apolloRemaining) {
        queryOverrides = queryOverrides.slice(0, apolloRemaining);
      } else if (queryOverrides === undefined) {
        // Fallback defensivo: el wizard siempre pasa subindustries, pero si no hay
        // queryOverrides, generamos queries básicas acotadas al presupuesto restante.
        queryOverrides = buildCleanMultiQueryDiscoveryQueries(input.industry, input.country)
          .slice(0, apolloRemaining);
      }
    }

    // ── Post-cap counting for runtime metadata ─────────────────────────────
    // Count only queries that survive the cap, so metadata reflects actual execution.
    if (queryOverrides !== undefined) {
      for (const q of queryOverrides) {
        const { queryType, querySourceKey } = classifyQuery(q, input.country, input.industry);
        if (queryType === 'source_guided' && querySourceKey !== null) {
          strategySourceGuidedAllowed++;
        } else {
          strategyFallbackAllowed++;
        }
      }
    }

    // Record query texts used this round for deduplication across rounds
    (queryOverrides ?? []).forEach(q => usedQueryTexts.add(q));

    // Q3F-5AU.16: remainingEnrichmentBudget/organizationEnrichmentUnitCostUsd
    // are Apollo-only additions to the round usage context — undefined for
    // every other provider, preserving Tavily/mock behavior exactly.
    const roundUsageContext: ApolloRoundUsageContext | null = input.usageInputContext
      ? {
          ...input.usageInputContext,
          roundNumber: round,
          ...(isApolloProvider
            ? {
                remainingEnrichmentBudget: Math.max(0, apolloEnrichmentGlobalCap - apolloEnrichmentsExecutedTotal),
                organizationEnrichmentUnitCostUsd,
                // A1-APOLLO-BUDGET-RECONCILIATION-1 — campo propio, Apollo-only:
                // `usageInputContext` se mantiene agnóstico de proveedor.
                runCorrelation: input.apolloRunCorrelation ?? null,
              }
            : {}),
        }
      : null;

    // L2.7: tokens del criterio adicional para providers estructurados (Apollo).
    // Tavily los ignora — sigue usando el texto original del wizard.
    const additionalCriteriaTokens = parseAdditionalCriteriaTokens(input.additionalCriteria);

    // ── AGENT1-APOLLO-DEFAULT-PATH-NET-NEW-PAGINATION ────────────────────────
    //
    // El defecto: `ENABLE_APOLLO_TWO_ROUND_DISCOVERY=false` es el camino de
    // producción REAL y nunca pasaba `netNewTarget`/`evaluateCandidateAcceptance`
    // a `dispatchToProvider`, así que `apollo-organizations-search-provider.ts`
    // se quedaba fijo en `maxPages: 1` sin importar cuántas páginas más
    // reportara Apollo (`pagination.total_pages`). El motor de paginación YA
    // sabía seguir pidiendo páginas — sólo faltaba que este llamador se lo
    // pidiera, exactamente como ya hace `apollo-two-round/production-runner
    // .server.ts`.
    //
    // netNewTarget: el residual REAL de esta ronda — cuántos candidatos útiles
    // todavía faltan para `targetPersistibleCandidates` (que YA refleja lo que
    // la capa gratuita aportó, vía CUT-2/CUT-6). `Math.max(1, …)` es sólo un
    // piso defensivo: si el objetivo ya estuviera cumplido, el criterio de
    // parada de la línea ~910 ya habría cortado el loop antes de llegar aquí.
    //
    // evaluateCandidateAcceptance: LA MISMA autoridad que usa el camino de dos
    // rondas — `apollo-pagination-usefulness-authority.ts`.
    //
    // ── AGENT1-APOLLO-PAGINATION-USEFULNESS-AUTHORITY-1 ─────────────────────
    //
    // EL DEFECTO QUE CIERRA: este cuerpo comprobaba SÓLO novedad histórica y
    // abría con `if (normalizedDomain === null || !adminSupabase) return true`.
    // Una organización sin dominio —y una con dominio que después moriría por
    // ownership, país o identidad— consumía el objetivo de paginación igual, así
    // que Apollo dejaba de comprar páginas con el objetivo declarado
    // «alcanzado» y 0 empresas útiles.
    //
    // Ahora los gates A (puros, gratis y evaluables con lo que Apollo devuelve
    // en ese instante) corren ANTES de la lectura histórica, desde la autoridad
    // compartida. La clasificación completa A/B/C/D vive en ese módulo.
    //
    // 🔴 Esto NO descarta filas: la página YA PAGADA entra completa al pipeline.
    // WS6 · F8 — y desde X6.13 tampoco decide si se COMPRA la página siguiente
    // (`evaluateApolloPaginationDecision` retiró esa parada): el conteo es sólo
    // observabilidad, y la búsqueda paginada lo evalúa en lote al cerrar cada
    // página, fuera del bucle de recogida.
    //
    // Fail-open — sin `adminSupabase` (dry run) o con una lectura degradada, el
    // eje histórico no afirma nada; nunca se declara duplicidad sin evidencia.
    //
    // 🔴 Esto es aceptación DE PAGINACIÓN, no aceptación FINAL. El writer sigue
    // siendo la única autoridad de `accepted_for_target` (agrega TODAS las
    // consultas después de enrichment/validación/persistencia) — un candidato
    // que aquí cuenta como net-new y luego falla el writer no se re-cuenta
    // retroactivamente en esta llamada; es el loop de RONDAS (más abajo,
    // `writerGateAdjustedEstimate`) quien decide si hace falta otra ronda.
    let apolloSearchOptions: ApolloOrgsSearchOptions | undefined;
    if (isApolloProvider) {
      const usefulAccumulatedBeforeRound = allCandidates.filter(isUsefulCandidate).length;
      // 🔴 X6.13 — se sigue calculando y publicando para observabilidad, pero ya
      // NO detiene la paginación: `evaluateApolloPaginationDecision` retiró esa
      // parada. El gasto lo acotan páginas, créditos, tiempo y universo.
      const netNewTarget = Math.max(1, targetPersistibleCandidates - usefulAccumulatedBeforeRound);

      const evaluateCandidateAcceptance = createApolloPaginationAcceptanceEvaluator({
        targetCountryCode: input.countryCode,
        loadHistoricalRowsForDomain: async (domain) => {
          // Sin cliente admin (dry run) no hay eje histórico que consultar: se
          // declara degradado, que es fail-open — no se afirma duplicidad.
          if (!adminSupabase) return { rows: [], degraded: true };
          try {
            const canonicalDomain = normalizeDomain(domain) ?? domain;
            const index = await buildNoveltyIndex(adminSupabase, [canonicalDomain]);
            return {
              rows: (index.get(canonicalDomain) ?? []) as HistoricalCandidateRow[],
              degraded: false,
            };
          } catch {
            return { rows: [], degraded: true };
          }
        },
      });

      apolloSearchOptions = { netNewTarget, evaluateCandidateAcceptance };

      // ── Valla durable de página ─────────────────────────────────────────
      //
      // Reutiliza la MISMA tabla/clave (`apollo_two_round_page_fence`) que el
      // camino de dos rondas: el nombre es histórico, el mecanismo (identidad +
      // CAS + request_started/succeeded/indeterminate) es genérico y no
      // interpreta qué modalidad lo usa. `round_number` aquí es la ronda
      // legacy (1-4), y como cada ronda redacta su propia consulta, su
      // `search_plan_fingerprint` ya la distingue de cualquier página de la
      // modalidad de dos rondas — nunca corren en la misma corrida.
      //
      // Sólo se activa cuando hay AMBOS: un lote reservado
      // (`existingBatchId`, que el wizard siempre pasa vía
      // `reservedBatchId`) y una correlación de corrida
      // (`apolloRunCorrelation`, con la que se deriva la identidad). Sin
      // alguno de los dos no hay dónde escribir una fila durable ni con qué
      // identidad protegerla — la búsqueda sigue corriendo, sólo sin la valla,
      // exactamente el mismo contrato "ausente ⇒ comportamiento previo" que
      // documenta `ApolloOrgsSearchOptions.durablePageFence`.
      const fenceBatchId = input.existingBatchId ?? null;
      const fenceCorrelation = input.apolloRunCorrelation ?? null;
      if (fenceBatchId && fenceCorrelation) {
        const fenceIdentity: ApolloPageFenceIdentity = {
          idempotencyKey: fenceCorrelation.idempotency_key,
          requestFingerprint: fenceCorrelation.request_fingerprint,
        };
        const fenceReadOutcome = await readPageFenceEntriesFn(fenceBatchId, fenceIdentity);

        // AGENT1-APOLLO-DURABLE-FENCE-HARD-CRASH-FIX · BLOQUEADOR 2 — una
        // lectura que falló NUNCA se trata como "sin páginas previas": no hay
        // forma de saber qué ya se intentó. A diferencia del camino de dos
        // rondas, aquí no hay un punto previo a `pipelineFn` desde el que
        // saltarse Apollo por completo, así que se reutiliza el mismo camino
        // fail-closed que ya prueba `beforeRequest` (ver `page-fence.ts`):
        // `durableResume` se deja AUSENTE (irrelevante — la petición nunca
        // sale) y `durablePageFence.beforeRequest` bloquea la primera página.
        if (fenceReadOutcome.kind === 'failed') {
          apolloSearchOptions.durablePageFence = buildApolloPageFenceReadFailureBlock(
            fenceReadOutcome.reason,
          );
        } else {
          const existingFenceEntries = fenceReadOutcome.entries.filter(
            (entry): entry is ApolloPageFenceEntry => entry.round_number === round,
          );

          apolloSearchOptions.durableResume = toApolloDurableResumeState(existingFenceEntries);

          apolloSearchOptions.durablePageFence = {
            beforeRequest: async ({ page, requestFingerprint }) => {
              const outcome = await writePageFenceEntryFn(fenceBatchId, fenceIdentity, {
                round_number: round,
                search_plan_fingerprint: requestFingerprint,
                page,
                status: 'request_started',
                organizations: [],
                // La página posible ya salió hacia Apollo cuando esta valla se
                // escribe: 1, nunca 0 — un cobro posible nunca se representa
                // como definitivamente gratis.
                credits: 1,
                results_returned: 0,
                total_pages: null,
                accepted_count: null,
              });
              // `upsertApolloPageFenceEntry` nunca lanza: reporta el fallo como
              // `{kind: 'failed'}`. Debe LANZAR aquí — es lo único que el motor
              // de paginación trata como fail-closed antes de emitir la
              // petición HTTP.
              if (outcome.kind === 'failed') {
                throw new Error(`durable_page_fence_write_failed: ${outcome.reason}`);
              }
            },
            onSucceeded: async ({
              page,
              requestFingerprint,
              organizations,
              credits,
              resultsReturned,
              totalPages,
              acceptedCount,
            }) => {
              const outcome = await writePageFenceEntryFn(fenceBatchId, fenceIdentity, {
                round_number: round,
                search_plan_fingerprint: requestFingerprint,
                page,
                status: 'succeeded',
                organizations: organizations.map(toApolloPageFenceOrganization),
                credits,
                results_returned: resultsReturned,
                total_pages: totalPages,
                accepted_count: acceptedCount,
              });
              // BLOQUEADOR 3 — igual que `beforeRequest`: debe LANZAR si falla,
              // porque sólo lo que esta función lanza detiene la paginación
              // (`durable_fence_terminal_write_failed`). Sin esto, la página
              // siguiente se pediría aunque ÉSTA se haya quedado en
              // `request_started` durable — posiblemente cobrada, nunca
              // confirmada.
              if (outcome.kind === 'failed') {
                throw new Error(`durable_page_fence_terminal_write_failed: ${outcome.reason}`);
              }
            },
            onIndeterminate: async ({ page, requestFingerprint }) => {
              await writePageFenceEntryFn(fenceBatchId, fenceIdentity, {
                round_number: round,
                search_plan_fingerprint: requestFingerprint,
                page,
                status: 'indeterminate',
                organizations: [],
                credits: 1,
                results_returned: 0,
                total_pages: null,
                accepted_count: null,
              });
              // BLOQUEADOR 3 — no hace falta inspeccionar el desenlace de esta
              // escritura: `onIndeterminate` sólo se invoca cuando la
              // clasificación ya es `retryable: false` (ver el comentario en
              // `apollo-organizations-paginated-search.ts`), así que el motor
              // YA se detiene para esta página sin importar si esta escritura
              // tuvo éxito. El `request_started` que `beforeRequest` ya dejó
              // durable es la verdad conservadora que protege el reintento.
            },
            // WS6 · F2 — rechazo SIN cobro (401/403/422, 429 o 5xx agotados):
            // se libera el `request_started`, que si no bloqueaba este plan para
            // siempre. Nunca toca `succeeded` ni `indeterminate`.
            onNotCharged: async ({ page, requestFingerprint }) => {
              await releasePageFenceEntryFn(fenceBatchId, fenceIdentity, {
                round_number: round,
                search_plan_fingerprint: requestFingerprint,
                page,
              });
            },
          };
        }
      }
    }

    // ── AGENT1-TAVILY-V2-1 § 2 — lo que Tavily NO debe devolver en esta ronda ──
    // Ruido fijo + dominios ya vistos en rondas previas de esta corrida + memoria
    // negativa del país e industria. Cada exclusión es un hueco que Tavily llena
    // con un resultado distinto, al mismo costo.
    const tavilyExcludeDomains = input.webSearchProvider === 'tavily'
      ? buildTavilyExcludeDomains({
          seenThisRun: seenDomains,
          cellDomains: tavilyMacroQueryPlan?.roundCellDomains[round - 1] ?? [],
          negativeMemory: negativeMemory.excludedDomains,
          countryCode: input.countryCode,
        })
      : null;
    if (tavilyExcludeDomains) lastTavilyExclusion = tavilyExcludeDomains;

    const pipelineOutput = await pipelineFn({
      country: input.country,
      countryCode: input.countryCode,
      industry: input.industry,
      webSearchProvider: input.webSearchProvider ?? 'mock',
      mode: 'multi_query',
      targetCount: targetInternal,
      // AGENT1-TAVILY-FREE-CREDITS-1 — 20 resultados por el mismo crédito.
      ...(tavilyMacroQueryPlan ? { maxResultsPerQuery: TAVILY_RESULTS_PER_QUERY } : {}),
      queryOverrides,
      usageContext: roundUsageContext,
      // L2.7: subindustrias y tokens para Apollo. ProspectingPipelineInput los acepta
      // como campos opcionales y los propaga a runMultiQueryWebSearch.
      subindustries: input.subindustries,
      additionalCriteriaTokens: additionalCriteriaTokens.length > 0 ? additionalCriteriaTokens : undefined,
      // CATALOG SOURCE-OF-TRUTH FINAL ADDENDUM § 2 — resolución de términos de la
      // versión publicada, la MISMA en todas las rondas de la corrida.
      subindustryCatalogTerms: input.subindustryCatalogTerms ?? null,
      selectionCatalogVersion: input.selectionCatalogVersion ?? null,
      // A1-APOLLO-EMPLOYEE-FILTER-200-1 § 3 — el umbral de tamaño acompaña a las
      // subindustrias por la misma vía y con la misma disciplina: viaja el número,
      // la traducción a rangos de Apollo la hace el mapper.
      targetEmployeeThreshold: input.targetEmployeeThreshold ?? null,
      apolloSearchOptions,
      ...(tavilyExcludeDomains ? { excludeDomains: tavilyExcludeDomains.domains } : {}),
    });

    const rawCount = pipelineOutput.webSearch.resultsCount;
    totalRawEvaluated += rawCount;

    // L2.8: Recolectar diagnostics de Apollo por ronda para propagación al batch.
    // pipelineOutput.webSearch.metadata contiene apollo_raw_results_count,
    // apollo_result_diagnostics, apollo_sector_relevance_gate, etc.
    // rawCount = post-gate count (puede ser 0 aunque Apollo devolvió N orgs).
    if (isApolloProvider) {
      const wsMeta = pipelineOutput.webSearch.metadata as Record<string, unknown> | undefined;
      if (wsMeta && typeof wsMeta === 'object') {
        apolloRoundDiagnostics.push(wsMeta);
        // Q3F-5AU.16: acumular intentos reales de organization_enrichment de
        // esta ronda (todas sus queries) hacia el true run-level cap.
        const attemptedThisRound = wsMeta['apollo_enrichment_attempted_count_total'];
        if (typeof attemptedThisRound === 'number') {
          apolloEnrichmentsExecutedTotal += attemptedThisRound;
        }
      }
    }

    // ── Track actual queries executed (Hito v1.3) ─────────────────────────────
    const executedQueriesThisRound = extractQueriesFromMeta(pipelineOutput.metadata);
    totalQueriesExecuted += executedQueriesThisRound.length;
    // For uncontrolled rounds (undefined overrides), generated equals executed.
    if (!hasExplicitOverrides) {
      totalQueriesGenerated += executedQueriesThisRound.length;
    }

    // ── Apollo global query budget: acumular ejecutadas (v1.16K-AC) ──────────
    if (isApolloProvider) {
      // Usar el conteo real si el pipeline lo reporta; si no, usar lo que enviamos.
      const roundExecuted = executedQueriesThisRound.length > 0
        ? executedQueriesThisRound.length
        : (queryOverrides?.length ?? 1);
      apolloQueriesExecutedTotal += roundExecuted;
    }

    // Acumula query_trace_summary de esta ronda anotado con round_number (Hito 16Z.3)
    const roundPipelineMeta = pipelineOutput.metadata ?? {};
    const roundQts = roundPipelineMeta['query_trace_summary'];
    if (roundQts && typeof roundQts === 'object' && 'queries_executed' in roundQts) {
      const qts = roundQts as { queries_executed: Array<{ query_text: string; query_type: string; query_source_key: string | null }> };
      for (const q of qts.queries_executed) {
        allQueryTraceSummaryEntries.push({ ...q, round_number: round });
      }
    }

    // ── Filtro cross-round por seenDomains ───────────────────────────────────
    const seenDomainsAtStart = seenDomains.size;
    const newCandidates: ProspectingPipelineCandidate[] = [];

    for (const c of pipelineOutput.candidates) {
      if (c.domain) {
        if (seenDomains.has(c.domain)) continue;
        seenDomains.add(c.domain);
      }
      newCandidates.push(c);
    }

    // ── Memoria negativa: contar cuántos candidatos nuevos ya estaban vistos ─
    const roundDomains = newCandidates.map((c) => c.domain ?? null);
    const excludedByNegMemCount = countDomainsInNegativeMemory(roundDomains, negativeMemory);
    const newAfterNegMemCount = newCandidates.length - excludedByNegMemCount;
    totalExcludedByNegativeMemory += excludedByNegMemCount;

    // Anota round_number en searchTrace de cada candidato nuevo (Hito 16Z.3)
    const candidatesWithRound: ProspectingPipelineCandidate[] = newCandidates.map((c) => {
      if (!c.searchTrace) return c;
      return { ...c, searchTrace: { ...c.searchTrace, round_number: round } };
    });
    allCandidates.push(...candidatesWithRound);

    const usefulSoFar = allCandidates.filter(isUsefulCandidate).length;

    roundsMeta.push({
      round,
      queriesUsed: executedQueriesThisRound,
      rawResultsCount: rawCount,
      candidatesEvaluated: pipelineOutput.candidates.length,
      candidatesNewAfterDomainFilter: newCandidates.length,
      candidatesAccumulatedTotal: allCandidates.length,
      usefulCandidatesAccumulated: usefulSoFar,
      seenDomainsAtRoundStart: seenDomainsAtStart,
      newDomainsFoundThisRound: seenDomains.size - seenDomainsAtStart,
      excludedByNegativeMemoryCount: excludedByNegMemCount,
      newAfterNegativeMemoryCount: newAfterNegMemCount,
    });

    lastPipelineOutput = pipelineOutput;

    // ── Criterio de parada: 0 resultados en ronda 1 ─────────────────────────
    // AGENT1-TAVILY-EMPTY-ROUND1-1 — con el plan de macro industria la ronda
    // siguiente busca OTROS términos y regiones: una ronda vacía no dice nada de
    // ellas (Prod 05-10, CL×Salud cf324660: 2 búsquedas vacías cortaron el tramo
    // entero de Tavily y la corrida pasó a Apollo sin usar las otras 6).
    const planContinuesAfterEmptyRound =
      tavilyMacroQueryPlan !== null && tavilyMacroQueryPlan.rounds.length > round;
    if (round === 1 && rawCount === 0 && !planContinuesAfterEmptyRound) {
      stoppedReason = 'no_results_round_1';
      break;
    }

    // ── Novelty pre-check (dryRun=false + Supabase disponible) ──────────────
    if (adminSupabase) {
      const usefulCandidates = allCandidates.filter(isUsefulCandidate);
      try {
        lastNoveltyPrecheck = await estimatePersistableAfterNovelty({
          supabase: adminSupabase,
          candidates: usefulCandidates,
        });
      } catch {
        warnings.push(`novelty_precheck_error_round_${round}: fallback to pre-novelty useful count`);
        lastNoveltyPrecheck = null;
      }
    }

    // ── Criterio de parada: mínimo útiles alcanzado ──────────────────────────
    // v1.16K-K: Distinguish novelty-only estimate (what estimatePersistableAfterNovelty
    // returns) from the writer-gate-adjusted estimate (applies conservative pass rate).
    // Only the adjusted estimate triggers target_reached to avoid false stops.
    const noveltyOnlyPersistibleEstimate =
      lastNoveltyPrecheck !== null
        ? lastNoveltyPrecheck.persistable_candidates_count
        : usefulSoFar;

    const writerGateAdjustedEstimate = lastNoveltyPrecheck !== null
      ? Math.floor(noveltyOnlyPersistibleEstimate * WRITER_GATE_PASS_RATE_ASSUMPTION)
      : noveltyOnlyPersistibleEstimate;

    if (round === 1) {
      round1PersistableCount = writerGateAdjustedEstimate;
    }

    // 🔴 X6.13 — LA PARADA DE RONDA POR OBJETIVO SE RETIRA.
    //
    // Aquí vivían las dos: `writerGateAdjustedEstimate >= targetPersistible` y
    // su respaldo para objetivo 0. Las dos cancelaban una ronda ya autorizada
    // por haber ESTIMADO que el mínimo estaba cubierto — y una estimación no es
    // una razón para dejar de buscar cuando el objetivo es un suelo.
    //
    // 🔴 Lo que sigue cerrando el bucle: `maxRounds`, el agotamiento de
    // consultas, la parada temprana por ausencia de dominios nuevos (evidencia
    // de universo agotado, no de objetivo), los topes de páginas y créditos del
    // proveedor y el presupuesto. `stoppedReason = 'target_reached'` deja de
    // poder emitirse desde este bucle.

    // ── Early stop (Hito 16AB.43.24): sin dominios nuevos Y sin diversificación
    // Condición: R1 produjo 0 dominios nuevos fuera de memoria negativa Y
    //   persistable = 0 Y no hay additionalCriteria que abra un ángulo nuevo.
    // Se evita la ronda 2 solo cuando hay evidencia fuerte de que produciría
    // los mismos resultados (ahorro de créditos Tavily).
    // AGENT1-TAVILY-V2-1: con plan de macro industria la ronda siguiente pregunta
    // por OTROS términos del catálogo, así que esa evidencia no existe; el plan
    // se corta solo cuando se agota.
    const macroPlanHasNextRound =
      tavilyMacroQueryPlan !== null && tavilyMacroQueryPlan.rounds.length > round;
    if (
      round < maxRounds &&
      newAfterNegMemCount === 0 &&
      rawCount > 0 &&
      writerGateAdjustedEstimate === 0 &&
      !input.additionalCriteria &&
      !hasDiversificationAvailable(basePlan) &&
      !macroPlanHasNextRound
    ) {
      stoppedReason = 'novelty_exhausted_no_diversification_available';
      break;
    }

    // ── Criterio de parada: raw máximo alcanzado ─────────────────────────────
    if (totalRawEvaluated >= maxTotalRawToEvaluate) {
      stoppedReason = 'max_raw_exceeded';
      break;
    }
  }

  const consolidatedQueryTraceSummary = allQueryTraceSummaryEntries.length > 0
    ? { enabled: true, queries_executed: allQueryTraceSummaryEntries }
    : undefined;

  const usefulCandidatesCount = allCandidates.filter(isUsefulCandidate).length;

  const persistableAfterNovelty = lastNoveltyPrecheck?.persistable_candidates_count;
  const noveltyExhausted =
    lastNoveltyPrecheck !== null &&
    usefulCandidatesCount > 0 &&
    persistableAfterNovelty === 0;

  const targetReached = !dryRun && (writerCandidatesCreated ?? 0) >= targetPersistibleCandidates;

  // ── Construir discovery_strategy metadata (Hito 16AB.43.24) ────────────────
  const allFamiliesUsed = [
    ...(roundsMeta.length >= 1 ? basePlan.families_r1 : []),
    ...(roundsMeta.length >= 2 ? basePlan.families_r2 : []),
  ];

  const discoveryStrategy: DiscoveryStrategyMetadata = {
    version: 'novelty_aware_v1',
    negative_memory_enabled: negativeMemory.excludedDomains.size > 0 || adminSupabase !== null,
    excluded_domains_count: totalExcludedByNegativeMemory,
    excluded_domains_sample: negativeMemory.excludedDomainsSample.slice(0, 10),
    query_families_used: [...new Set(allFamiliesUsed)],
    source_gating_applied: basePlan.secop_excluded || !basePlan.source_gating_decisions.find((d) => d.source_key === 'co_colombia_fintech')?.allowed,
    source_gating_decisions: basePlan.source_gating_decisions,
    secop_excluded: basePlan.secop_excluded,
    ...(roundsMeta.length >= 2 ? { round2_strategy: basePlan.round2_strategy } : {}),
    ...(stoppedReason === 'novelty_exhausted_no_diversification_available'
      ? {
          early_stop_reason: stoppedReason,
          credits_saved_estimate: targetInternal > 0 ? Math.round(targetInternal / 5) : 5,
        }
      : {}),
  };

  // ── Incremental search plan (Hito v1.3) ──────────────────────────────────────
  // Persisted as top-level search_plan in extraBatchMetadata so it lands in
  // prospect_batches.metadata->'search_plan' for SQL querying.
  const queryCapApplied = totalQueriesSkippedByCap > 0;
  const incrementalSearchPlan: IncrementalSearchPlanMeta = {
    version: 'search_planner_v1_3',
    usedForExecution: true,
    fallbackUsed: false,
    querySelectionReason: 'incremental_multi_round',
    queryCap: {
      searchDepth: 'standard',
      totalQueryCap: STANDARD_TOTAL_QUERY_CAP,
      perRoundCap: STANDARD_PER_ROUND_CAP,
      queryCapApplied,
      queriesGeneratedBeforeCap: totalQueriesGenerated,
      queriesExecutedAfterCap: totalQueriesExecuted,
      skippedByQueryCap: totalQueriesSkippedByCap,
    },
    queryFamilies: [...new Set([...basePlan.families_r1, ...basePlan.families_r2])],
    sourceStrategy: basePlan.source_gating_decisions,
  };

  // ── Adaptive discovery — helper + placeholder (Hito 16AB.43.27) ─────────────
  // persisted_count starts at 0 and is reconciled post-writer with actual count.

  // 🔴 X6.13 — `'target_reached'` desapareció de `stoppedReason`, así que la
  // rama que lo traducía ya no puede darse. El vocabulario PUBLICADO conserva el
  // valor —hay lotes históricos que lo llevan y consumidores que lo leen—, pero
  // ninguna corrida nueva puede emitirlo desde aquí.
  const adaptiveStopReason: AdaptiveDiscoveryMetadata['stop_reason'] =
    stoppedReason === 'novelty_exhausted_no_diversification_available'
      ? 'novelty_exhausted_no_diversification_available'
      : stoppedReason === 'max_rounds_reached'
      ? 'max_rounds_reached'
      : 'budget_cap_reached';

  // AGENT1-LOCAL-CUT8 · DECISIÓN A — este bloque es observabilidad de FILAS y de
  // DESCUBRIMIENTO, y ya no emite veredicto de objetivo.
  //
  // `result_status` y `remaining_to_target` salían de comparar filas persistidas
  // contra el objetivo, y una fila persistida no es una empresa aceptada. La
  // pregunta «¿se alcanzó el objetivo?» tiene ahora una sola respuesta en la
  // metadata del lote —el bloque `accepted_for_target`—, así que emitirla también
  // aquí sólo podía crear un segundo veredicto capaz de discrepar del primero.
  //
  // `target_persistible_candidates` SÍ se conserva: es el tope con el que corrió
  // el descubrimiento, no una afirmación sobre lo conseguido.
  const buildAdaptiveDiscovery = (persistedCount: number): AdaptiveDiscoveryMetadata => {
    return {
      enabled: true,
      target_persistible_candidates: targetPersistibleCandidates,
      persisted_count: persistedCount,
      persistible_estimate: lastNoveltyPrecheck?.persistable_candidates_count ?? 0,
      max_rounds: maxRounds,
      rounds_executed: roundsMeta.length,
      stop_reason: adaptiveStopReason,
    };
  };

  const adaptiveDiscovery = buildAdaptiveDiscovery(0); // reconciled after writer

  const metadata: IncrementalSearchMetadata = {
    rounds_executed: roundsMeta.length,
    stopped_reason: stoppedReason,
    total_raw_evaluated: totalRawEvaluated,
    total_candidates_accumulated: allCandidates.length,
    useful_candidates_count: usefulCandidatesCount,
    useful_candidates_count_before_novelty: usefulCandidatesCount,
    estimated_persistable_after_novelty: persistableAfterNovelty,
    estimated_novelty_skipped: lastNoveltyPrecheck?.novelty_skipped_estimated,
    novelty_precheck: lastNoveltyPrecheck
      ? {
          enabled: true,
          estimated_skipped_count: lastNoveltyPrecheck.novelty_skipped_estimated,
          estimated_persistable_count: lastNoveltyPrecheck.persistable_candidates_count,
          novelty_only_persistible_estimate: lastNoveltyPrecheck.persistable_candidates_count,
          writer_gate_adjusted_persistible_estimate: Math.floor(
            lastNoveltyPrecheck.persistable_candidates_count * WRITER_GATE_PASS_RATE_ASSUMPTION,
          ),
          writer_gate_pass_rate_assumption: WRITER_GATE_PASS_RATE_ASSUMPTION,
          stop_criterion_version: 'v2_writer_gate_adjusted',
          stop_criterion_basis: 'writer_gate_adjusted' as const,
        }
      : undefined,
    novelty_exhausted: noveltyExhausted || undefined,
    excluded_by_negative_memory_total: totalExcludedByNegativeMemory > 0
      ? totalExcludedByNegativeMemory
      : undefined,
    discovery_strategy: discoveryStrategy,
    adaptive_discovery: adaptiveDiscovery,
    source_guided_investigation: sourceGuidedInvestigationOutput.enabled
      ? {
          enabled: true,
          version: 'source_guided_investigation_v1_12' as const,
          generated_query_count: sourceGuidedInvestigationOutput.generated_query_count,
          selected_query_count: sourceGuidedInvestigationOutput.selected_query_count,
          source_guided_selected_count: sourceGuidedInvestigationOutput.source_guided_selected_count,
          fallback_selected_count: sourceGuidedInvestigationOutput.fallback_selected_count,
          query_packs: sourceGuidedInvestigationOutput.query_packs.map((q) => ({
            source_key: q.query_source_key,
            intent: q.intent,
            query_text: q.query_text,
            priority: q.priority,
          })),
          blocked_source_query_count: sourceGuidedInvestigationOutput.blocked_source_query_count,
          blocked_sources: sourceGuidedInvestigationOutput.blocked_sources,
        }
      : undefined,
    tavily_exclude_domains: lastTavilyExclusion
      ? {
          last_round_sent: lastTavilyExclusion.domains.length,
          static_count: lastTavilyExclusion.staticCount,
          seen_this_run_count: lastTavilyExclusion.seenThisRunCount,
          negative_memory_count: lastTavilyExclusion.negativeMemoryCount,
          cell_domains_count: lastTavilyExclusion.cellDomainsCount,
          truncated_count: lastTavilyExclusion.truncatedCount,
        }
      : undefined,
    tavily_query_plan: tavilyMacroQueryPlan
      ? {
          version: tavilyMacroQueryPlan.version,
          macro_key: tavilyMacroQueryPlan.macroKey,
          term_count: tavilyMacroQueryPlan.termCount,
          rotation_offset: tavilyMacroQueryPlan.rotationOffset,
          rounds_planned: tavilyMacroQueryPlan.rounds.length,
          queries_planned: tavilyMacroQueryPlan.rounds.flat().length,
          additional_criteria_applied: tavilyMacroQueryPlan.additionalCriteriaApplied,
          regions_count: tavilyMacroQueryPlan.regionsCount,
          // Lo que lee el historial de la próxima corrida.
          cells_used: tavilyMacroQueryPlan.cellsUsed,
          query_space: {
            total: tavilyMacroQueryPlan.space.total,
            fresh: tavilyMacroQueryPlan.space.fresh,
            revisit: tavilyMacroQueryPlan.space.revisit,
            cooling: tavilyMacroQueryPlan.space.cooling,
            retired: tavilyMacroQueryPlan.space.retired,
            exhausted: tavilyMacroQueryPlan.space.exhausted,
            next_available_at: tavilyMacroQueryPlan.space.nextAvailableAtMs === null
              ? null
              : new Date(tavilyMacroQueryPlan.space.nextAvailableAtMs).toISOString(),
            history_status: tavilyHistoryStatus,
            history_batches_read: tavilyHistoryBatchesRead,
          },
        }
      : undefined,
    min_useful_candidates: minUsefulCandidates,
    target_internal: targetInternal,
    max_rounds: maxRounds,
    max_total_raw_to_evaluate: maxTotalRawToEvaluate,
    dry_run: dryRun,
    rounds: roundsMeta,
  };

  // ── Search strategy runtime metadata (Hito v1.8.1) ──────────────────────────
  // Built outside dryRun so tests can verify it without needing a real writer.
  const searchStrategyRuntime: SearchStrategyRuntimeMetadata = {
    enabled: true,
    source_guided_queries_allowed: strategySourceGuidedAllowed,
    source_guided_queries_blocked: strategySourceGuidedBlocked,
    fallback_queries_allowed: strategyFallbackAllowed,
    blocked_samples: allBlockedSamples,
  };

  // ── Writer (Hito 16T.2) ──────────────────────────────────────────────────────
  if (!dryRun) {
    if (!lastPipelineOutput) {
      warnings.push('dryRun=false: no hay resultados del pipeline para persistir.');
    } else {
      const summary: ProspectingPipelineSummary = {
        requested: targetInternal,
        searched: totalRawEvaluated,
        returned: allCandidates.length,
        highQualityNew: allCandidates.filter((c) => c.scoring.qualityLabel === 'high_quality_new').length,
        needsReview: allCandidates.filter((c) => c.scoring.qualityLabel === 'needs_review').length,
        duplicates: allCandidates.filter((c) => c.scoring.qualityLabel === 'duplicate').length,
        insufficientData: allCandidates.filter((c) => c.scoring.qualityLabel === 'insufficient_data').length,
        discarded: allCandidates.filter((c) => c.scoring.qualityLabel === 'discard').length,
        unchecked: 0,
      };

      // AGENT1-TAVILY-OFFICIAL-IDENTITY-1 — identificador fiscal oficial antes
      // del writer. Fail-open: un fallo deja las candidatas como estaban.
      const candidatesForWriter = input.enrichCandidatesBeforeWrite
        ? await input.enrichCandidatesBeforeWrite(allCandidates).catch(() => allCandidates)
        : allCandidates;

      const syntheticPipelineOutput: ProspectingPipelineOutput = {
        input: {
          country: input.country,
          countryCode: input.countryCode,
          industry: input.industry,
          webSearchProvider: input.webSearchProvider ?? 'tavily',
          mode: 'multi_query',
        },
        catalogContext: lastPipelineOutput.catalogContext,
        searchQuery: `incremental_search:${roundsMeta.length}_rounds`,
        webSearch: {
          provider: input.webSearchProvider ?? 'tavily',
          query: `incremental_search:${roundsMeta.length}_rounds`,
          results: [],
          resultsCount: totalRawEvaluated,
          skipped: false,
          estimatedCostUsd: null,
          metadata: {},
        },
        candidates: candidatesForWriter,
        summary,
        warnings,
        metadata: {
          provider: input.webSearchProvider ?? 'tavily',
          search_mode: 'incremental_multi_query',
          pipelineVersion: 'incremental_v1',
          executedAt: new Date().toISOString(),
          generation_mode: 'incremental_search',
          ...(consolidatedQueryTraceSummary ? { query_trace_summary: consolidatedQueryTraceSummary } : {}),
        },
      };

      // Strip adaptive_discovery from the nested incremental_search object (Hito v1.3).
      // Top-level adaptive_discovery (reconciled post-writer) is the source of truth.
      // The placeholder with persisted_count=0 inside incremental_search contradicted it.
      const { adaptive_discovery: _adNested, ...metadataForNestedStorage } = metadata;

      const writerOutput = await writerFn({
        pipelineOutput: syntheticPipelineOutput,
        triggeredByUserId: input.triggeredByUserId ?? null,
        ownerId: input.ownerId ?? null,
        batchName: input.batchName ?? null,
        source: 'agent_1',
        dryRun: false,
        targetPersistibleCandidates: targetPersistibleCandidates,
        // AGENT1-DELIVERY-CAP-1 — tope de ENTREGA por vendedor (env; ausente ⇒ sin tope).
        maxDeliveredCandidates: resolveMaxDeliveredCandidates(),
        extraBatchMetadata: {
          // Q3F-5BB.11E — ADITIVO: caller-provided metadata (p.ej. provider_routing)
          // se esparce PRIMERO para que cualquier clave de diagnóstico interna del
          // pipeline (definida abajo) gane ante una colisión. provider_routing es
          // una clave nueva ⇒ se agrega sin pisar nada. Omitido ⇒ no aporta claves.
          ...(input.extraBatchMetadata ?? {}),
          incremental_search: metadataForNestedStorage as Record<string, unknown>,
          search_plan: incrementalSearchPlan as Record<string, unknown>,
          search_mode: 'incremental_multi_round',
          discovery_strategy: discoveryStrategy as Record<string, unknown>,
          adaptive_discovery: adaptiveDiscovery as Record<string, unknown>,
          search_strategy: searchStrategy as Record<string, unknown>,
          search_strategy_runtime: searchStrategyRuntime as Record<string, unknown>,
          source_guided_investigation: metadata.source_guided_investigation as Record<string, unknown> | undefined,
          ...(input.additionalCriteria != null
            ? { additional_criteria: input.additionalCriteria }
            : {}),
          // Hito 16AB.43.29: subindustrias pasadas al writer para el business-fit gate.
          ...(input.subindustries != null && input.subindustries.length > 0
            ? { subindustries: input.subindustries }
            : {}),
          // L2.8: Apollo result diagnostics — permite diagnosticar en el batch
          // por qué apollo_raw_results_count > 0 pero candidatesEvaluated = 0.
          ...(isApolloProvider && apolloRoundDiagnostics.length > 0
            ? mergeApolloBatchDiagnostics(apolloRoundDiagnostics)
            : {}),
        },
        existingBatchId: input.existingBatchId ?? null,
        // CUT-8 · DECISIÓN B — se reenvía TAL CUAL. El pipeline no la invoca: la
        // aceptación depende de lo que el writer escriba, y aquí eso todavía no
        // ha pasado.
        resolveExtraBatchMetadata: input.resolveExtraBatchMetadata ?? null,
      },
      // v1.16K-R: positional args 2-3 of writeProspectingCandidates.
      // adminClientOverride stays undefined (writer reads env).
      // v1.16K-AC: LinkedIn enrichment is skipped when Apollo is the provider —
      // Apollo already provides structured company data and adding Tavily LinkedIn
      // searches would add cost without proportional benefit during QA runs.
      undefined,
      isApolloProvider
        ? undefined
        : await buildLinkedInSearchOverride(input.triggeredByUserId ?? null),
      );

      writerPersistenceOutcome = writerOutput.persistence;

      // AGENT1-DELIVERY-CAP-HARD-1 — lo que no cupo en los 10 del vendedor va al
      // banco (Apollo guarda el suyo en su propio runner). Best-effort.
      if (!isApolloProvider && writerOutput.status !== 'failed') {
        await depositWebSurplusToBank({
          countryCode: input.countryCode,
          industryName: input.industry,
          sourceBatchId: writerOutput.batchId,
          requestedSubindustries: input.subindustries ?? [],
          capped: writerOutput.deliveryCappedCompanies,
        });
      }

      if (writerOutput.status === 'failed') {
        warnings.push(`Writer error: ${writerOutput.errors.join('; ')}`);
      } else {
        writerBatchId = writerOutput.batchId;
        writerCandidatesCreated = writerOutput.candidatesCreated;

        // Reconcile adaptive_discovery with actual persisted count (Hito 16AB.43.27)
        const reconciledAdaptive = buildAdaptiveDiscovery(writerCandidatesCreated ?? 0);
        metadata.adaptive_discovery = reconciledAdaptive;

        // ── Post-writer enrichment (Hito FIX-P0 / v1.16K-M) ─────────────────
        // CO, MX, CL: enrichment supported. PE, EC and others: skip explicitly.
        const POST_WRITER_ENRICHMENT_COUNTRIES = new Set(['CO', 'MX', 'CL']);
        // FEEDBACK 14-12 (Chile, Diego) — el lote se arma en varias vueltas: si la última
        // no guardó nada, las de las vueltas anteriores igual se completan.
        const batchHasCandidates =
          (writerCandidatesCreated ?? 0) > 0 ||
          (writerBatchId && adminSupabase
            ? await countBatchCandidates(adminSupabase, writerBatchId)
            : 0) > 0;
        if (
          writerBatchId &&
          batchHasCandidates &&
          POST_WRITER_ENRICHMENT_COUNTRIES.has(input.countryCode ?? '') &&
          adminSupabase
        ) {
          const enrichmentResult = await enrichBatchCandidates(
            adminSupabase,
            writerBatchId,
            input.countryCode,
          );

          // Update batch metadata with enrichment status and tax resolution status
          try {
            const { data: currentBatch } = await adminSupabase
              .from('prospect_batches')
              .select('metadata')
              .eq('id', writerBatchId)
              .single();

            if (currentBatch) {
              const batchMeta = (currentBatch.metadata as Record<string, unknown>) ?? {};
              const enrichmentStatus = enrichmentResult.candidatesProcessed > 0
                ? {
                    attempted: true,
                    candidates_processed: enrichmentResult.candidatesProcessed,
                    sources_applied: enrichmentResult.sourcesApplied,
                    warnings: enrichmentResult.warnings.length > 0 ? enrichmentResult.warnings : undefined,
                    errors: enrichmentResult.errors.length > 0 ? enrichmentResult.errors : undefined,
                  }
                : {
                    attempted: false,
                    reason: enrichmentResult.errors.length > 0 ? 'enrichment_error' : 'no_match',
                  };

              const updatedBatchMeta: Record<string, unknown> = {
                ...batchMeta,
                source_enrichment_status: enrichmentStatus,
              };

              if (enrichmentResult.taxResolutionStatus) {
                updatedBatchMeta['tax_identifier_resolution_status'] = enrichmentResult.taxResolutionStatus;
              }

              await adminSupabase
                .from('prospect_batches')
                .update({ metadata: updatedBatchMeta })
                .eq('id', writerBatchId);
            }
          } catch (batchUpdateErr: unknown) {
            console.warn('[incremental-search] batch enrichment status update failed:', batchUpdateErr instanceof Error ? batchUpdateErr.message : batchUpdateErr);
          }
        } else if (
          writerBatchId &&
          (writerCandidatesCreated ?? 0) > 0 &&
          !POST_WRITER_ENRICHMENT_COUNTRIES.has(input.countryCode ?? '') &&
          adminSupabase
        ) {
          // Record that enrichment was explicitly skipped for unsupported country
          try {
            const { data: currentBatch } = await adminSupabase
              .from('prospect_batches')
              .select('metadata')
              .eq('id', writerBatchId)
              .single();

            if (currentBatch) {
              const batchMeta = (currentBatch.metadata as Record<string, unknown>) ?? {};
              await adminSupabase
                .from('prospect_batches')
                .update({
                  metadata: {
                    ...batchMeta,
                    source_enrichment_status: {
                      attempted: false,
                      reason: 'country_not_supported',
                      country_code: input.countryCode,
                    },
                  },
                })
                .eq('id', writerBatchId);
            }
          } catch (batchUpdateErr: unknown) {
            console.warn('[incremental-search] batch enrichment skip metadata update failed:', batchUpdateErr instanceof Error ? batchUpdateErr.message : batchUpdateErr);
          }
        }
      }
    }
  }

  return {
    input,
    candidates: allCandidates,
    candidatesCount: allCandidates.length,
    usefulCandidatesCount,
    candidatesCreated: writerCandidatesCreated,
    metadata,
    warnings,
    batchId: writerBatchId,
    targetReached: dryRun ? undefined : targetReached,
    targetPersistibleCandidates,
    searchStrategyRuntime,
    ...(writerPersistenceOutcome ? { persistenceOutcome: writerPersistenceOutcome } : {}),
  };
}
