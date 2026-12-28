'use server';

import {
  canActOnAccount,
  canActOnAccountFollowingHubSpot,
  currentScopeUserIds,
  explainAccountOutOfScope,
  OUT_OF_SCOPE_MESSAGE,
  requireAccountInScope,
  requireEnrichmentRequestInScope,
  requireEnrichmentRunInScope,
} from '@/modules/access/record-scope.server';
import { loadDirectoryNames } from '@/modules/access/user-directory.server';
import { redirect } from 'next/navigation';
import { getVisibleSince } from '@/lib/visible-since';
import { createClient as createServiceRoleClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { parseAgent2AInput } from './agent2a-input';
import { resolveCompanyForContactEnrichment } from '@/server/agents/contact-enrichment-toolkit/company-resolver-core';
import { startContactEnrichmentRun } from '@/server/agents/contact-enrichment-toolkit/contact-enrichment-runner';
import { executeContactEnrichmentApolloRun } from '@/server/agents/contact-enrichment-toolkit/apollo-enrichment-runner';
import { executeContactEnrichmentLushaRun } from '@/server/agents/contact-enrichment-toolkit/lusha-enrichment-runner';
import { getLushaAccountUsage } from '@/server/integrations/lusha-client';
import { getLushaApiKey } from '@/server/services/lusha-connection';
import {
  isApolloPhoneRevealEnabled,
  isLushaContactEnrichmentEnabled,
  isLushaPhoneRevealFallbackEnabled,
  isPhoneRevealWaterfallEnabled,
  resolveLushaSearchTimeoutMs,
} from '@/lib/feature-flags.server';
import { logContactAudit } from '@/modules/contacts/contact-audit.server';
import { runContactHubSpotAutoPhoneUpdateWired } from '@/modules/contacts/contact-hubspot-sync-runner';
// El informe del PATCH automático viaja en el resultado del merge, fuera de `ok`.
import type { ContactAutoPhoneUpdateReport } from '@/modules/contacts/contact-hubspot-auto-phone-update-core';
import { triggerContactHubSpotSync } from './hubspot-contact-approval-sync';
import {
  resolveExistingContactMergeOffer,
  runApproveCandidate,
  runDiscardCandidate,
  runRestoreCandidateToReview,
  type RestoreToReviewPatch,
  runMergeCandidateIntoExistingContact,
  type CandidateRecord,
  type CandidateReviewPatch,
  type ExistingContactForDedup,
  type ExistingContactMergeOffer,
  type ExistingContactScalarForMerge,
  type IdentityApprovalOverrideInputV1,
  type MergeIntoExistingContactErrorCode,
} from './candidate-review-core';
import { isNextControlFlowSignal } from './next-control-flow-signal';
import { REVIEWABLE_CONTACT_CANDIDATE_STATUSES } from './reviewable-candidate-statuses';
import {
  ACCOUNT_OTHER_DOMAIN_LIMIT,
  OTHER_DOMAIN_COPY,
  OTHER_DOMAIN_PENDING_STATUS,
  classifyOtherDomainEmailSearch,
  markOtherDomainEmailNotFound,
  selectAccountOtherDomainCandidates,
  type AccountOtherDomainCandidatesResult,
  type OtherDomainEmailSearchOutcome,
  type OtherDomainEmailSearchResult,
} from './account-other-domain-candidates-core';
import { revealCandidateEmailAction } from './candidate-identity-completion-actions';
import { buildCandidateScalarFallback } from './official-contact-approval-core';
import { approveContactCandidateWithPhones } from './official-contact-approval-persistence';
import { linkApprovedHubSpotCandidate } from './hubspot-first-approval-link';
import {
  afterCompanyChangeCandidateApproved,
  afterCompanyChangeCandidateDiscarded,
} from './contact-company-change.server';
import { buildIncumbentContactBootstrap } from './existing-contact-merge-core';
import { mergeCandidateIntoExistingContact } from './existing-contact-merge-persistence';
import { resolveOrCreateAccountForHubSpotCandidate } from './hubspot-account-resolver';
import {
  parseGroupSearchCountries,
  resolveRequestSearchCountry,
  SEARCH_COUNTRY_INVALID_COPY,
} from './search-country-core';
import { resolveAccountForEnrichmentRequest } from './request-account-resolution-core';
import {
  buildHubSpotAccountResolutionDeps,
  loadContactSearchTriggeredBy,
} from '@/server/agents/contact-enrichment-toolkit/hubspot-account-resolution-deps';
import { classifyLushaRunOutcome } from './lusha-run-outcome-classifier';
import {
  applyCandidateCompanyReassignment,
  CANDIDATE_COMPANY_REASSIGNMENT_KEY,
  readCandidateCompanyReassignment,
} from './candidate-company-reassignment-core';
import {
  ACCOUNT_OTHER_SOURCES_EXCLUDED_SOURCE,
  ACCOUNT_OTHER_SOURCES_LIMIT,
  ACCOUNT_OTHER_SOURCES_STATUSES,
  collectMatchedContactIds,
  selectAccountOtherSourceCandidates,
  type AccountOtherSourceCandidate,
  type AccountOtherSourcesRow,
} from './account-other-sources-candidates-core';
import { resolveCurrentActor } from './current-actor.server';
import { isPhoneRevealRoleAuthorized } from './phone-reveal-authorized-roles';
import { LUSHA_PHONE_FALLBACK_AUTHORIZED_ROLE_KEYS } from './lusha-phone-fallback-core';
import {
  byIsoDesc,
  CANDIDATE_RUN_EMBED_COLUMNS,
  CANDIDATE_SCOPE_BRANCHES,
  candidateAccountScopeOrClause,
  candidateRunEmbed,
  candidateRunEmbedForBranch,
  isCandidateRunInScope,
  isContactRunInScope,
  mergeScopedCandidateRows,
  type ContactRunScopeFacts,
} from './candidate-scope';
import { COMPANY_CHANGE_OPEN_METADATA_KEY } from './official-contact-review-core';
import {
  canSeeContactCandidate,
  canSeeOfficialContact,
  resolveCandidateScopeIds,
} from './candidate-scope.server';
import {
  collectCandidateAccountIds,
  mergeCandidateAccountContext,
  type CandidateAccountContextRow,
} from './candidate-account-context';
import type {
  Agent2AInput,
  CompanyCandidate,
  CompanyResolutionResult,
  ContactEnrichmentRunResult,
  PendingContactCandidate,
  ContactCandidateEnrichmentMetadata,
  ContactSource,
  ContactCandidateStatus,
  ContactDuplicateStatus,
  ContactEnrichmentRunStatus,
  PhoneRevealStatus,
} from './types';
import { createInitialContactEnrichmentAttempt } from '@/server/agents/contact-enrichment-toolkit/contact-enrichment-attempt-creator';
import {
  resolveAttemptForRequestProvider,
  type ExistingAttemptProviderAndStatus,
} from './request-attempt-resolution-core';
import { createContactEnrichmentRequest } from '@/server/agents/contact-enrichment-toolkit/contact-enrichment-request-creator';
import type { IntendedProvider, CompanyResolutionSource } from './request-attempt-types';
import { requireCapability } from '@/modules/access/capabilities.server';

// ── Auth helper (patrón idéntico a prospect-batches/actions.ts) ───────────────

export async function requireActiveUserForEnrichment(): Promise<{ internalUserId: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    if (process.env.NODE_ENV === 'development') {
      const { data: devUser } = await supabase
        .from('internal_users')
        .select('id')
        .eq('access_status', 'active')
        .limit(1)
        .single();
      if (devUser) return { internalUserId: devUser.id };
    }
    redirect('/login');
  }

  const { data: internalUser } = await supabase
    .from('internal_users')
    .select('id')
    .eq('auth_user_id', user.id)
    .eq('access_status', 'active')
    .single();

  if (!internalUser) {
    if (process.env.NODE_ENV === 'development') {
      const { data: fallback } = await supabase
        .from('internal_users')
        .select('id')
        .eq('access_status', 'active')
        .limit(1)
        .single();
      if (fallback) return { internalUserId: fallback.id };
    }
    redirect('/login');
  }

  return { internalUserId: internalUser.id };
}

// ── Validación de input ───────────────────────────────────────

// Vive en `agent2a-input.ts`: la usan esta acción y la ruta `/api/contact-enrichment/resolve-company`.
const validateAgent2AInput = parseAgent2AInput;

// ── Server Actions ────────────────────────────────────────────

export interface ResolveCompanyActionResult {
  success: boolean;
  data?: CompanyResolutionResult;
  error?: string;
}

export async function resolveContactEnrichmentCompanyAction(
  rawInput: unknown
): Promise<ResolveCompanyActionResult> {
  try {
    await requireActiveUserForEnrichment();
    const input = validateAgent2AInput(rawInput);
    // Sólo se ofrecen cuentas de SellUp propias o del equipo (en cascada).
    const result = await resolveCompanyForContactEnrichment(input, {
      sellupScopeUserIds: await currentScopeUserIds(),
    });
    return { success: true, data: result };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error resolviendo empresa';
    // No exponemos stack trace
    return { success: false, error: message };
  }
}

export interface StartEnrichmentRunActionResult {
  success: boolean;
  data?: ContactEnrichmentRunResult;
  error?: string;
}

export async function startContactEnrichmentRunAction(
  rawInput: unknown
): Promise<StartEnrichmentRunActionResult> {
  try {
    const { internalUserId } = await requireActiveUserForEnrichment();
    const input = validateAgent2AInput(rawInput);

    // Necesitamos la empresa confirmada — re-resolvemos o la recibimos serializada
    const raw = rawInput as Record<string, unknown>;
    const confirmedCompanyRaw = raw.confirmedCompany;

    if (!confirmedCompanyRaw || typeof confirmedCompanyRaw !== 'object') {
      throw new Error('Falta la empresa confirmada para iniciar el run');
    }

    const confirmedCompany = confirmedCompanyRaw as {
      source: 'sellup' | 'hubspot' | 'manual';
      name: string;
      domain?: string | null;
      countryCode?: string | null;
      hubspotCompanyId?: string;
      sellupAccountId?: string;
      matchConfidence: number;
    };

    if (!confirmedCompany.name?.trim()) {
      throw new Error('La empresa confirmada no tiene nombre');
    }
    // Una empresa de SellUp: sólo si es suya o de su equipo (en cascada).
    if (confirmedCompany.sellupAccountId) await requireAccountInScope(confirmedCompany.sellupAccountId, 'search_contacts');

    const result = await startContactEnrichmentRun({
      confirmedCompany,
      originalInput: input,
      triggeredBy: internalUserId,
    });

    return { success: true, data: result };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error iniciando run de enriquecimiento';
    return { success: false, error: message };
  }
}

// ── Apollo: generar candidatos reales (Hito 17A.3A) ───────────

export interface RunApolloActionCostGuardrail {
  phone_completion_enabled: boolean;
  estimated_credits_before_completion: number;
  max_credits_per_run: number;
  guardrail_blocked: boolean;
  blocked_reason?: string;
  actual_credits_email: number;
  actual_credits_phone: number;
  actual_credits_total: number;
  blocked_profiles_count: number;
}

export interface RunApolloActionSearchGuardrail {
  max_search_attempts: number;
  max_results_per_attempt: number;
  max_results_per_run: number;
  estimated_search_credits: number;
  blocked_by_search_budget: boolean;
  stopped_early_reason: 'target_reviewable_reached' | 'search_budget_reached' | 'all_attempts_exhausted' | null;
}

export interface RunApolloActionResult {
  success: boolean;
  status?: 'ready_for_review' | 'completed' | 'skipped' | 'error';
  candidatesCreated?: number;
  duplicatesSkipped?: number;
  possibleDuplicates?: number;
  totalCandidates?: number;
  /** Perfiles crudos encontrados en Apollo (suma de intentos). */
  rawResultsCount?: number;
  /** Perfiles descartados por baja relevancia o datos insuficientes. */
  rejectedByRelevance?: number;
  /** Apollo encontró perfiles pero ninguno pasó el filtro de revisión. */
  noReviewableContactsFound?: boolean;
  /** Candidatos a los que se intentó completar datos vía people/match. */
  completionAttempted?: number;
  /** Candidatos relevantes que quedaron con datos accionables. */
  actionableContactsCount?: number;
  /** Apollo trajo perfiles relevantes pero ninguno quedó accionable. */
  noActionableContactsFound?: boolean;
  providerStatus?: 'success' | 'skipped' | 'error';
  estimatedCostUsd?: number;
  /** Guardrail de costo y completion (Hito 17A.6B). */
  costGuardrail?: RunApolloActionCostGuardrail;
  /** Guardrail de presupuesto de búsqueda (Hito 17A.6D). */
  searchGuardrail?: RunApolloActionSearchGuardrail;
  /** attemptId resuelto (Hito 17B.4X.7C.2) — solo presente cuando el caller
   *  vino de runContactEnrichmentApolloForRequestAction. */
  attemptId?: string;
  error?: string;
}

/**
 * Ejecuta Apollo para un run en ready_to_enrich: busca personas reales,
 * normaliza, deduplica contra el snapshot y crea candidatos en staging.
 * NO crea contactos finales ni escribe en HubSpot. Requiere revisión humana.
 */
export async function runContactEnrichmentApolloAction(
  runId: unknown,
): Promise<RunApolloActionResult> {
  try {
    const { internalUserId } = await requireActiveUserForEnrichment();

    if (typeof runId !== 'string' || !runId.trim()) {
      throw new Error('runId inválido');
    }
    await requireEnrichmentRunInScope(runId.trim());

    const result = await executeContactEnrichmentApolloRun(runId.trim(), internalUserId);

    return {
      success: result.status !== 'error',
      status: result.status,
      candidatesCreated: result.candidatesCreated,
      duplicatesSkipped: result.duplicatesSkipped,
      possibleDuplicates: result.possibleDuplicates,
      totalCandidates: result.totalCandidates,
      rawResultsCount: result.rawResultsCount,
      rejectedByRelevance: result.rejectedByRelevance,
      noReviewableContactsFound: result.noReviewableContactsFound,
      completionAttempted: result.completionAttempted,
      actionableContactsCount: result.actionableContactsCount,
      noActionableContactsFound: result.noActionableContactsFound,
      providerStatus: result.providerStatus,
      estimatedCostUsd: result.estimatedCostUsd,
      costGuardrail: result.costGuardrail,
      searchGuardrail: result.searchGuardrail,
      error: result.error,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error ejecutando Apollo';
    return { success: false, status: 'error', error: message };
  }
}

// ── Candidatos por revisar (Hito 17A.4A) ──────────────────────
// Lectura de staging para el tab "Candidatos por revisar" en /contacts.
// Solo proyecta `pending_review`; NO toca contactos finales ni HubSpot.

const PENDING_CANDIDATES_LIMIT = 500;

interface CandidateRunContext {
  company_name: string | null;
  company_domain: string | null;
  account_id: string | null;
  hubspot_company_id: string | null;
}

/** Supabase devuelve el embed to-one como objeto, pero el tipado del select
 *  puede inferirlo como arreglo: normalizamos ambos casos. */
function firstRun(run: unknown): CandidateRunContext | null {
  const value = Array.isArray(run) ? run[0] : run;
  if (!value || typeof value !== 'object') return null;
  const r = value as Record<string, unknown>;
  return {
    company_name: (r.company_name as string | null) ?? null,
    company_domain: (r.company_domain as string | null) ?? null,
    account_id: (r.account_id as string | null) ?? null,
    hubspot_company_id: (r.hubspot_company_id as string | null) ?? null,
  };
}

/** Columnas proyectadas para revisión humana — sin payloads crudos del
 *  proveedor. Compartido por el listado y el detalle del side panel. */
function candidateSelect(runEmbed: string = candidateRunEmbed(false)): string {
  return `id, full_name, title, email, linkedin_url, source_contact_id, apollo_person_id,
   phone, source, status, country,
   duplicate_status, confidence, enrichment_metadata, enrichment_run_id, created_at,
   reviewed_by, reviewed_at,
   phone_reveal_status, phone_reveal_last_checked_at, phone_reveal_requested_at,
   phone_reveal_request_id, phone_reveal_provider,
   ${runEmbed}`;
}

/** Select + filtro de alcance para una lectura de candidatos. */
/**
 * Corte de visibilidad: los candidatos de antes de la entrega siguen guardados (el banco de
 * contactos los reutiliza) pero no aparecen en las colas ni en sus contadores.
 */
function withVisibleSince<Q extends { gte: (column: string, value: string) => Q }>(query: Q): Q {
  const visibleSince = getVisibleSince();
  return visibleSince ? query.gte('created_at', visibleSince) : query;
}

function unscopedCandidateRead(supabase: Awaited<ReturnType<typeof createClient>>) {
  return withVisibleSince(supabase.from('contact_enrichment_candidates').select(candidateSelect()));
}

type CandidateQuery = ReturnType<typeof unscopedCandidateRead>;
type CandidateRowsResult = { data: unknown; error: { message: string } | null };
type CandidateCountResult = { count: number | null; error: { message: string } | null };
type CandidateListRow = { id: string; created_at?: string | null; reviewed_at?: string | null };

/**
 * Lecturas de una lista con alcance, con la MISMA regla que el acceso por id
 * (`isContactRunInScope`): la búsqueda la lanzó alguien del alcance, o su empresa es de alguien
 * del alcance. Sin alcance (`null`), una sola lectura sin filtro.
 */
function scopedCandidateQueries(
  supabase: Awaited<ReturnType<typeof createClient>>,
  scopeIds: string[] | null,
): CandidateQuery[] {
  if (scopeIds === null) return [unscopedCandidateRead(supabase)];
  const branches = CANDIDATE_SCOPE_BRANCHES.map((branch) => {
    const query = withVisibleSince(
      supabase.from('contact_enrichment_candidates').select(candidateSelect(candidateRunEmbedForBranch(branch))),
    );
    return branch === 'account'
      ? query.or(candidateAccountScopeOrClause(scopeIds), { referencedTable: 'run.account' })
      : query.in('run.triggered_by', scopeIds);
  });
  // AGENT2A-CONTACT-APPROVED-REVIEW (Bryan 19-11) — el candidato de un cambio de empresa cuya
  // empresa nueva no tiene dueño (o no existe) lo ven TODOS hasta que alguien lo apruebe. Va al
  // final: si la base rechazara esta rama, la lista sigue con las de siempre.
  branches.push(
    unscopedCandidateRead(supabase).contains('enrichment_metadata', { [COMPANY_CHANGE_OPEN_METADATA_KEY]: true }),
  );
  return branches;
}

/** Lee la lista (todas las ramas), une sin repetidos, ordena y aplica el tope. */
async function readScopedCandidates(
  supabase: Awaited<ReturnType<typeof createClient>>,
  scopeIds: string[] | null,
  refine: (query: CandidateQuery) => PromiseLike<CandidateRowsResult>,
  compare: (a: CandidateListRow, b: CandidateListRow) => number,
  limit: number,
): Promise<{ data: unknown[]; error: { message: string } | null }> {
  const results = await Promise.all(scopedCandidateQueries(supabase, scopeIds).map((query) => refine(query)));
  // La rama «empresa del alcance» es nueva (13-11): si la base la rechazara, la lista
  // sigue con la regla de siempre (quién lanzó la búsqueda) en vez de caerse entera.
  const [first, ...rest] = results;
  if (first?.error) return { data: [], error: first.error };
  const usable = [first, ...rest.filter((result) => {
    if (!result.error) return true;
    console.warn('[contact-candidates] rama por empresa falló; se usa sólo «quién la lanzó»:', result.error.message);
    return false;
  })];
  const branches = usable.map((result) => (result?.data ?? []) as CandidateListRow[]);
  return { data: mergeScopedCandidateRows(branches, compare, limit), error: null };
}

const COUNT_RUN_TRIGGERED = 'id, run:contact_enrichment_runs!inner ( triggered_by )';
const COUNT_RUN_ACCOUNT =
  'id, run:contact_enrichment_runs!inner ( triggered_by, account:accounts!inner ( owner_id, created_by ) )';

/**
 * Conteo (head) con la misma regla que la lista: |lanzó alguien del alcance| + |empresa del
 * alcance| − |las dos cosas|, para no contar dos veces un mismo candidato.
 */
async function countScopedCandidates(
  supabase: Awaited<ReturnType<typeof createClient>>,
  scopeIds: string[] | null,
  refine: (query: ReturnType<typeof countQuery>) => PromiseLike<CandidateCountResult>,
): Promise<CandidateCountResult> {
  if (scopeIds === null) return refine(countQuery(supabase, 'id'));
  const clause = candidateAccountScopeOrClause(scopeIds);
  const [byTrigger, byAccount, both] = await Promise.all([
    refine(countQuery(supabase, COUNT_RUN_TRIGGERED).in('run.triggered_by', scopeIds)),
    refine(countQuery(supabase, COUNT_RUN_ACCOUNT).or(clause, { referencedTable: 'run.account' })),
    refine(
      countQuery(supabase, COUNT_RUN_ACCOUNT)
        .in('run.triggered_by', scopeIds)
        .or(clause, { referencedTable: 'run.account' }),
    ),
  ]);
  if (byTrigger.error) return { count: null, error: byTrigger.error };
  // Igual que la lista: si la rama por empresa fallara, se cuenta con la regla de siempre.
  if (byAccount.error || both.error) {
    console.warn('[contact-candidates] conteo por empresa falló; se usa sólo «quién la lanzó»:', (byAccount.error ?? both.error)?.message);
    return byTrigger;
  }
  return { count: (byTrigger.count ?? 0) + (byAccount.count ?? 0) - (both.count ?? 0), error: null };
}

function countQuery(supabase: Awaited<ReturnType<typeof createClient>>, select: string) {
  return withVisibleSince(
    supabase.from('contact_enrichment_candidates').select(select, { count: 'exact', head: true }),
  );
}

/** Mapea una fila cruda de Supabase a la proyección de solo lectura. */
function mapPendingContactCandidate(row: unknown): PendingContactCandidate {
  const record = row as Record<string, unknown>;
  // AGENT2A-CANDIDATE-COMPANY-REASSIGN-1: la empresa reasignada a mano (si existe) manda sobre
  // la del run. Sin reasignación, `applyCandidateCompanyReassignment` devuelve el run intacto.
  const runContext = firstRun(record.run);
  const run = runContext
    ? applyCandidateCompanyReassignment(runContext, record.enrichment_metadata)
    : applyCandidateCompanyReassignment(
        { company_name: null, company_domain: null, account_id: null, hubspot_company_id: null },
        record.enrichment_metadata,
      );
  return {
    id: record.id as string,
    full_name: (record.full_name as string | null) ?? '',
    title: (record.title as string | null) ?? null,
    email: (record.email as string | null) ?? null,
    linkedin_url: (record.linkedin_url as string | null) ?? null,
    source_contact_id: (record.source_contact_id as string | null) ?? null,
    // Id opaco de correlación (24 hex), NO PII de contacto. Se proyecta para que la
    // UI pueda evaluar la elegibilidad de identidad del reveal con la MISMA función
    // pura que el servidor (AGENT2A-P0-PREAPPROVAL-PHONE-IDENTITY-2). Nunca se
    // muestra, y nunca se envía de vuelta al server action: allí solo viaja el id
    // del candidato y la fila se relee desde la base.
    apollo_person_id: (record.apollo_person_id as string | null) ?? null,
    phone: (record.phone as string | null) ?? null,
    contact_country: (record.country as string | null) ?? null,
    source: (record.source as ContactSource) ?? 'apollo',
    status: (record.status as ContactCandidateStatus) ?? 'pending_review',
    duplicate_status: (record.duplicate_status as ContactDuplicateStatus) ?? 'unchecked',
    confidence: Number(record.confidence ?? 0),
    enrichment_metadata:
      (record.enrichment_metadata as ContactCandidateEnrichmentMetadata) ?? {},
    enrichment_run_id: (record.enrichment_run_id as string | null) ?? null,
    created_at: record.created_at as string,
    phone_reveal_status:
      (record.phone_reveal_status as PhoneRevealStatus | null) ?? null,
    phone_reveal_last_checked_at:
      (record.phone_reveal_last_checked_at as string | null) ?? null,
    phone_reveal_requested_at:
      (record.phone_reveal_requested_at as string | null) ?? null,
    // Solo la PRESENCIA del id de correlación (APOLLO-PHONE-RECOVERY-L3). El id
    // nunca se proyecta ni llega al cliente: sin él no hay nada que recuperar, así
    // que la UI no ofrece el CTA de revisión manual.
    phone_reveal_recovery_id_present:
      typeof record.phone_reveal_request_id === 'string' &&
      record.phone_reveal_request_id.trim().length > 0,
    // Código mecánico del proveedor del último reveal (apollo | lusha), no PII.
    // Distingue un `no_phone_found` de Apollo de uno de Lusha, que es la condición
    // de la ruta legacy de solo-Lusha (AGENT2A-PHONE-WATERFALL-2).
    phone_reveal_provider: (record.phone_reveal_provider as string | null) ?? null,
    company_name: run?.company_name ?? null,
    company_domain: run?.company_domain ?? null,
    account_id: run?.account_id ?? null,
    hubspot_company_id: run?.hubspot_company_id ?? null,
    reviewed_by: (record.reviewed_by as string | null) ?? null,
    reviewed_at: (record.reviewed_at as string | null) ?? null,
  } satisfies PendingContactCandidate;
}

/**
 * Completa cada candidato con la empresa asociada EN ESTE MOMENTO (página web, y dominio /
 * HubSpot ID cuando el run no los trae), para las columnas «Empresa» de la tabla de revisión.
 * Un fallo aquí no tumba el listado: las columnas simplemente salen vacías.
 */
async function withCandidateAccountContext(
  supabase: Awaited<ReturnType<typeof createClient>>,
  candidates: PendingContactCandidate[],
): Promise<PendingContactCandidate[]> {
  const accountIds = collectCandidateAccountIds(candidates);
  if (accountIds.length === 0) return candidates;
  // Migración 166: las candidatas que se ven (por quien lanzó la búsqueda) pueden ser de
  // una empresa que ya es de otro equipo; sus datos de empresa se leen igual.
  const { data, error } = await createSupabaseAdminClient()
    .from('accounts')
    .select('id, website, domain, hubspot_company_id, country')
    .in('id', accountIds);
  if (error) {
    console.error('[withCandidateAccountContext] read_failed', { code: error.code });
    return candidates;
  }
  return mergeCandidateAccountContext(candidates, (data ?? []) as CandidateAccountContextRow[]);
}

/**
 * Candidatos en `pending_review` con el contexto de empresa de su run.
 * Proyección de solo lectura para revisión humana — sin payloads crudos.
 */
export async function getPendingContactCandidates(
  limit: number = PENDING_CANDIDATES_LIMIT,
): Promise<PendingContactCandidate[]> {
  await requireActiveUserForEnrichment();
  const scopeIds = await resolveCandidateScopeIds();
  if (scopeIds?.length === 0) return [];
  const supabase = await createClient();

  const { data, error } = await readScopedCandidates(
    supabase,
    scopeIds,
    (query) => query.eq('status', 'pending_review').order('created_at', { ascending: false }).limit(limit),
    byIsoDesc((row) => row.created_at),
    limit,
  );

  if (error) throw new Error(`getPendingContactCandidates: ${error.message}`);

  return withCandidateAccountContext(supabase, (data ?? []).map(mapPendingContactCandidate));
}

/**
 * Detalle de un único candidato REVISABLE para el side panel de revisión.
 *
 * Misma proyección de solo lectura que el listado — sin payloads crudos del proveedor — pero
 * filtrada por id. Devuelve `null` si el candidato no existe o ya salió de los estados
 * revisables, para que el panel muestre su estado "no disponible" sin reventar.
 *
 * Antes se llamaba `getReviewableContactCandidateById`. El nombre se corrigió al ampliar el
 * contrato: una función llamada "Pending" que además acepta `duplicate` miente.
 */
export async function getReviewableContactCandidateById(
  candidateId: string,
): Promise<PendingContactCandidate | null> {
  // AGENT2A-4O-H3-B-R1 — por qué el rastro cubre TODA la función y no sólo la query.
  //
  // El diagnóstico que dejó #279 estaba DESPUÉS de la lectura, así que sólo podía ver un fallo
  // de PostgREST. En el fallo real observado en QA (2026-08-12 23:45–23:47 UTC) los logs de
  // Supabase no registran ni la lectura por id ni la comprobación de `internal_users` del guard
  // de sesión: entre 23:45:40 y 23:52 no hubo NINGUNA petición. Es decir, el fallo ocurrió
  // ARRIBA de la query, donde el rastro de #279 no llega — y por eso no hubo nada que leer.
  //
  // Aquí se instrumenta cada frontera (sesión, cliente, lectura, mapeo) con su `stage`, de modo
  // que la próxima vez el log diga en qué punto se rompió. Se registran SÓLO códigos y el id del
  // candidato (un uuid). NUNCA la fila: la proyección lleva nombre, email y teléfono.
  const trimmedId = typeof candidateId === 'string' ? candidateId.trim() : '';

  let stage: 'session' | 'client' | 'read' | 'map' = 'session';
  try {
    await requireActiveUserForEnrichment();

    if (!trimmedId) return null;

    stage = 'client';
    const supabase = await createClient();

    stage = 'read';
    // Alcance comercial por id: autor de la búsqueda o dueño de la empresa (./candidate-scope).
    if (!(await canSeeContactCandidate(supabase, trimmedId))) return null;
    const { data, error } = await unscopedCandidateRead(supabase)
      .eq('id', trimmedId)
      .in('status', REVIEWABLE_CONTACT_CANDIDATE_STATUSES)
      .maybeSingle();

    if (error) {
      console.error('[getReviewableContactCandidateById] read_failed', {
        candidateId: trimmedId,
        stage,
        code: error.code,
        message: error.message,
      });
      throw new Error(`getReviewableContactCandidateById: ${error.message}`);
    }
    if (!data) return null;

    stage = 'map';
    const [withContext] = await withCandidateAccountContext(supabase, [mapPendingContactCandidate(data)]);
    return withContext;
  } catch (caught) {
    // `redirect()` de Next señaliza LANZANDO (`NEXT_REDIRECT`). Si lo tragáramos aquí, una
    // sesión caducada se vería como "no se pudo cargar el candidato" en vez de llevar al login,
    // que es exactamente la clase de confusión que este hito viene a cerrar. Se re-lanza intacto
    // y sin registrarlo: no es un fallo.
    if (isNextControlFlowSignal(caught)) throw caught;

    // Cualquier otro fallo YA quedó registrado si venía de la lectura; el resto (sesión, cliente,
    // mapeo) sólo se veía en el cliente, que tiene prohibido escribir en consola.
    if (stage !== 'read') {
      console.error('[getReviewableContactCandidateById] load_failed', {
        candidateId: trimmedId || null,
        stage,
        errorName: caught instanceof Error ? caught.name : typeof caught,
      });
    }
    throw caught;
  }
}

/**
 * Conteo de candidatos en `pending_review` para el badge del pill.
 * Query indexada (idx ...status); barata para el tab por defecto.
 */
export async function getPendingContactCandidatesCount(): Promise<number> {
  await requireActiveUserForEnrichment();
  const scopeIds = await resolveCandidateScopeIds();
  if (scopeIds?.length === 0) return 0;
  const supabase = await createClient();

  const { count, error } = await countScopedCandidates(supabase, scopeIds, (query) =>
    query.eq('status', 'pending_review'),
  );

  if (error) throw new Error(`getPendingContactCandidatesCount: ${error.message}`);
  return count ?? 0;
}

/**
 * 4O-H3-B-R1 — listado de candidatos DUPLICADOS.
 *
 * Es una cola distinta, no una ampliación de «Por revisar»: se cuenta y se muestra aparte para
 * que el número de pendientes siga significando exactamente lo mismo que antes de este hito.
 * Sin esta lectura un duplicado era inalcanzable — la detección lo movía a `duplicate` y ninguna
 * consulta de la UI volvía a mirar ese estado.
 */
export async function getDuplicateContactCandidates(
  limit = 500,
): Promise<PendingContactCandidate[]> {
  await requireActiveUserForEnrichment();
  const scopeIds = await resolveCandidateScopeIds();
  if (scopeIds?.length === 0) return [];
  const supabase = await createClient();

  const { data, error } = await readScopedCandidates(
    supabase,
    scopeIds,
    (query) => query.eq('status', 'duplicate').order('created_at', { ascending: false }).limit(limit),
    byIsoDesc((row) => row.created_at),
    limit,
  );

  if (error) throw new Error(`getDuplicateContactCandidates: ${error.message}`);

  return withCandidateAccountContext(supabase, (data ?? []).map(mapPendingContactCandidate));
}

// ── Contactos de otras fuentes en la ficha de la empresa (Agente 1, Bryan 25-11) ──

/** Banderas del panel del candidato, resueltas en el servidor (igual que en «Por revisar»). */
export interface AccountOtherSourcesSheetFlags {
  phoneRevealEnabled: boolean;
  phoneRevealAuthorized: boolean;
  lushaPhoneFallbackEnabled: boolean;
  lushaPhoneFallbackAuthorized: boolean;
  phoneRevealWaterfallEnabled: boolean;
  phoneRevealWaterfallAuthorized: boolean;
}

export type AccountOtherSourcesCandidatesResult =
  | { status: 'ok'; candidates: AccountOtherSourceCandidate[]; flags: AccountOtherSourcesSheetFlags }
  | { status: 'error' };

/** El run con lo que pide la regla de alcance (quién lanzó y de quién es su empresa). */
function otherSourcesRunEmbed(inner: boolean): string {
  return `run:contact_enrichment_runs${inner ? '!inner' : ''} ( ${CANDIDATE_RUN_EMBED_COLUMNS}, triggered_by, account:accounts ( owner_id, created_by ) )`;
}

function otherSourcesScopeFacts(run: unknown): ContactRunScopeFacts | null {
  const value = Array.isArray(run) ? run[0] : run;
  if (!value || typeof value !== 'object') return null;
  const record = value as { triggered_by?: string | null; account?: unknown };
  const rawAccount = Array.isArray(record.account) ? record.account[0] : record.account;
  const account = (rawAccount ?? null) as { owner_id?: string | null; created_by?: string | null } | null;
  return {
    triggered_by: record.triggered_by ?? null,
    account_owner_id: account?.owner_id ?? null,
    account_created_by: account?.created_by ?? null,
  };
}

/** Banderas de revelado de la ficha del candidato, resueltas en el servidor para este rol. */
function candidateSheetFlagsFor(roleKey: string | null): AccountOtherSourcesSheetFlags {
  const authorized = isPhoneRevealRoleAuthorized(roleKey);
  return {
    phoneRevealEnabled: isApolloPhoneRevealEnabled(),
    phoneRevealAuthorized: authorized,
    lushaPhoneFallbackEnabled: isLushaPhoneRevealFallbackEnabled(),
    lushaPhoneFallbackAuthorized: !!roleKey && LUSHA_PHONE_FALLBACK_AUTHORIZED_ROLE_KEYS.includes(roleKey),
    phoneRevealWaterfallEnabled: isPhoneRevealWaterfallEnabled(),
    phoneRevealWaterfallAuthorized: authorized,
  };
}

/**
 * AGENT1-HUBSPOT-CONTACTS-REVIEW — las mismas banderas para abrir la ficha del candidato desde
 * «Contactos en HubSpot» de la empresa. Sólo lectura.
 */
export async function getContactCandidateSheetFlags(): Promise<AccountOtherSourcesSheetFlags> {
  await requireActiveUserForEnrichment();
  const actor = await resolveCurrentActor();
  return candidateSheetFlagsFor(actor?.roleKey ?? null);
}

/**
 * «Contactos de otras fuentes» de una empresa: lo que Apollo, Lusha y las demás fuentes (menos
 * HubSpot) trajeron para ella y sigue por revisar o como posible duplicado en el Agente 2A.
 *
 * Dos lecturas, porque la empresa de un candidato puede venir de dos sitios: la de su búsqueda
 * (`run.account_id`) o la que se le reasignó a mano (`enrichment_metadata.company_reassignment`).
 * La selección pura (`selectAccountOtherSourceCandidates`) aplica la reasignación, la regla de
 * alcance de las colas y el orden. Sólo lectura: 0 proveedores, 0 créditos, 0 escrituras.
 */
export async function getAccountCandidatesFromOtherSources(
  accountId: string,
): Promise<AccountOtherSourcesCandidatesResult> {
  await requireActiveUserForEnrichment();
  const trimmedId = typeof accountId === 'string' ? accountId.trim() : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmedId)) return { status: 'error' };

  try {
    const [scopeIds, actor] = await Promise.all([resolveCandidateScopeIds(), resolveCurrentActor()]);
    const flags = candidateSheetFlagsFor(actor?.roleKey ?? null);
    if (scopeIds?.length === 0) return { status: 'ok', candidates: [], flags };

    const supabase = await createClient();
    const read = (inner: boolean) =>
      withVisibleSince(
        supabase
          .from('contact_enrichment_candidates')
          .select(`${candidateSelect(otherSourcesRunEmbed(inner))}, matched_contacts_id`),
      )
        .in('status', [...ACCOUNT_OTHER_SOURCES_STATUSES])
        .neq('source', ACCOUNT_OTHER_SOURCES_EXCLUDED_SOURCE)
        .order('created_at', { ascending: false })
        .limit(ACCOUNT_OTHER_SOURCES_LIMIT);

    const [byRun, byReassignment] = await Promise.all([
      read(true).eq('run.account_id', trimmedId),
      read(false).eq(`enrichment_metadata->${CANDIDATE_COMPANY_REASSIGNMENT_KEY}->>account_id`, trimmedId),
    ]);
    if (byRun.error) {
      console.error('[getAccountCandidatesFromOtherSources] read_failed', { code: byRun.error.code });
      return { status: 'error' };
    }
    // Las reasignadas a mano son la excepción: si esa lectura fallara, el bloque sigue con las demás.
    if (byReassignment.error) {
      console.warn('[getAccountCandidatesFromOtherSources] reassignment_read_failed', { code: byReassignment.error.code });
    }

    const rawRows = [...((byRun.data ?? []) as unknown[]), ...((byReassignment.error ? [] : byReassignment.data ?? []) as unknown[])];
    const rows: AccountOtherSourcesRow[] = rawRows.map((raw) => {
      const record = raw as Record<string, unknown>;
      return {
        candidate: mapPendingContactCandidate(raw),
        scopeFacts: otherSourcesScopeFacts(record.run),
        matchedContactId: (record.matched_contacts_id as string | null) ?? null,
      };
    });

    // Nombre del contacto con el que coincide cada duplicado (sólo esos ids, para el aviso).
    const matchedIds = collectMatchedContactIds(rows);
    const matchedNames = new Map<string, string | null>();
    if (matchedIds.length > 0) {
      const { data: matched, error: matchedError } = await createSupabaseAdminClient()
        .from('contacts')
        .select('id, full_name')
        .in('id', matchedIds);
      if (matchedError) {
        console.warn('[getAccountCandidatesFromOtherSources] matched_contacts_read_failed', { code: matchedError.code });
      }
      for (const contact of (matched ?? []) as Array<{ id: string; full_name: string | null }>) {
        matchedNames.set(contact.id, contact.full_name);
      }
    }

    const selected = selectAccountOtherSourceCandidates(rows, trimmedId, scopeIds, matchedNames);
    // El contexto de empresa conserva cada campo del candidato (también `matched_contact`).
    const candidates = (await withCandidateAccountContext(supabase, selected)) as AccountOtherSourceCandidate[];
    return { status: 'ok', candidates, flags };
  } catch (caught) {
    if (isNextControlFlowSignal(caught)) throw caught;
    console.error('[getAccountCandidatesFromOtherSources] load_failed', {
      errorName: caught instanceof Error ? caught.name : typeof caught,
    });
    return { status: 'error' };
  }
}

/**
 * Propuesta 01-12 — «Posibles contactos con otros dominios» de una empresa: candidatos de Lusha con
 * otro dominio y perfil válido, guardados SIN revelar (`other_domain_pending`). Con la MISMA regla
 * de alcance que las colas. Sólo lectura: 0 proveedores, 0 créditos, 0 escrituras.
 */
export async function getAccountOtherDomainCandidates(
  accountId: string,
): Promise<AccountOtherDomainCandidatesResult<PendingContactCandidate>> {
  await requireActiveUserForEnrichment();
  const trimmedId = typeof accountId === 'string' ? accountId.trim() : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmedId)) return { status: 'error' };
  try {
    const scopeIds = await resolveCandidateScopeIds();
    if (scopeIds?.length === 0) return { status: 'ok', candidates: [] };
    const supabase = await createClient();
    const { data, error } = await withVisibleSince(
      supabase.from('contact_enrichment_candidates').select(candidateSelect(otherSourcesRunEmbed(true))),
    )
      .eq('status', OTHER_DOMAIN_PENDING_STATUS)
      .eq('run.account_id', trimmedId)
      .order('created_at', { ascending: false })
      .limit(ACCOUNT_OTHER_DOMAIN_LIMIT);
    if (error) {
      console.error('[getAccountOtherDomainCandidates] read_failed', { code: error.code });
      return { status: 'error' };
    }
    const visible = ((data ?? []) as unknown[]).filter((raw) =>
      isContactRunInScope(otherSourcesScopeFacts((raw as Record<string, unknown>).run), scopeIds),
    );
    const selected = selectAccountOtherDomainCandidates(visible.map(mapPendingContactCandidate), trimmedId);
    return { status: 'ok', candidates: await withCandidateAccountContext(supabase, selected) };
  } catch (caught) {
    if (isNextControlFlowSignal(caught)) throw caught;
    console.error('[getAccountOtherDomainCandidates] load_failed', {
      errorName: caught instanceof Error ? caught.name : typeof caught,
    });
    return { status: 'error' };
  }
}

/**
 * Pasa un candidato de «otro dominio» a `pending_review` (o lo devuelve), sólo si sigue en el estado
 * esperado. Devuelve `true` si cambió una fila.
 */
async function moveOtherDomainCandidate(
  candidateId: string,
  from: 'other_domain_pending' | 'pending_review',
  to: 'other_domain_pending' | 'pending_review',
  enrichmentMetadata?: Record<string, unknown>,
): Promise<boolean> {
  const { data, error } = await getServiceRoleClient()
    .from('contact_enrichment_candidates')
    .update({ status: to, ...(enrichmentMetadata ? { enrichment_metadata: enrichmentMetadata } : {}) })
    .eq('id', candidateId)
    .eq('status', from)
    .select('id');
  return !error && Array.isArray(data) && data.length === 1;
}

async function loadVisibleOtherDomainCandidate(candidateId: string) {
  const supabase = await createClient();
  if (!(await canSeeContactCandidate(supabase, candidateId))) return null;
  const { data } = await supabase
    .from('contact_enrichment_candidates')
    .select('id, status, email, enrichment_metadata')
    .eq('id', candidateId)
    .maybeSingle();
  return (data as { id: string; status: string; email: string | null; enrichment_metadata: Record<string, unknown> | null } | null) ?? null;
}

/**
 * «Aprobar» desde la ficha en modo «otro dominio»: aprueba DIRECTO, sin pasar por «Por revisar».
 * Se apoya en la aprobación de siempre (116 + revelado posterior); si no se pudo aprobar, el
 * candidato vuelve al apartado (no se queda en «Por revisar» a medias).
 */
export async function approveOtherDomainCandidate(candidateId: string): Promise<ApproveCandidateActionResult> {
  try {
    await requireActiveUserForEnrichment();
    const id = typeof candidateId === 'string' ? candidateId.trim() : '';
    const candidate = id ? await loadVisibleOtherDomainCandidate(id) : null;
    if (!candidate) return { ok: false, error: 'Candidato no encontrado.' };
    if (candidate.status !== OTHER_DOMAIN_PENDING_STATUS) return approveContactCandidate(id);
    if (!(await moveOtherDomainCandidate(id, 'other_domain_pending', 'pending_review'))) {
      return { ok: false, error: 'El candidato cambió mientras lo revisabas. Vuelve a abrirlo.' };
    }
    const result = await approveContactCandidate(id);
    // Duplicado: el servidor ya lo dejó en «Posibles duplicados» (no se devuelve). Otro fallo: al apartado.
    if (!result.ok && !result.duplicate) await moveOtherDomainCandidate(id, 'pending_review', 'other_domain_pending');
    return result;
  } catch (err) {
    if (isNextControlFlowSignal(err)) throw err;
    return { ok: false, error: err instanceof Error ? err.message : 'No fue posible aprobar el candidato.' };
  }
}

/**
 * «Buscar correo» desde la ficha en modo «otro dominio»: reutiliza «Revelar correo». Si encuentra
 * el correo, el contacto queda con él y pasa a «Por revisar». Si no, vuelve al apartado con la
 * marca «Correo no encontrado (fecha)».
 */
export async function searchOtherDomainCandidateEmail(candidateId: string): Promise<OtherDomainEmailSearchResult> {
  const fail = (message: string): OtherDomainEmailSearchResult => ({ ok: false, outcome: 'failed', message });
  try {
    await requireActiveUserForEnrichment();
    const id = typeof candidateId === 'string' ? candidateId.trim() : '';
    const candidate = id ? await loadVisibleOtherDomainCandidate(id) : null;
    if (!candidate || candidate.status !== OTHER_DOMAIN_PENDING_STATUS) return fail('Candidato no encontrado.');
    // Con el correo ya revelado (pedido B con correo de otra empresa) no se vuelve a pagar.
    if (typeof candidate.email === 'string' && candidate.email.trim()) {
      return fail('Este contacto ya tiene correo: apruébalo o descártalo.');
    }
    // «Revelar correo» sólo trabaja sobre candidatos por revisar: se pasa un momento a ese estado.
    if (!(await moveOtherDomainCandidate(id, 'other_domain_pending', 'pending_review'))) {
      return fail('El candidato cambió mientras lo revisabas. Vuelve a abrirlo.');
    }
    let outcome: OtherDomainEmailSearchOutcome = 'failed';
    try {
      const reveal = await revealCandidateEmailAction({ candidateId: id });
      outcome = classifyOtherDomainEmailSearch(reveal);
    } catch (revealError) {
      if (isNextControlFlowSignal(revealError)) throw revealError;
      outcome = 'failed';
    }
    if (outcome === 'found') {
      return { ok: true, outcome, message: OTHER_DOMAIN_COPY.searchedFound };
    }
    const metadata =
      outcome === 'not_found' ? markOtherDomainEmailNotFound(candidate.enrichment_metadata, new Date().toISOString()) : undefined;
    await moveOtherDomainCandidate(id, 'pending_review', 'other_domain_pending', metadata);
    return outcome === 'not_found'
      ? { ok: true, outcome, message: OTHER_DOMAIN_COPY.searchedNotFound }
      : fail('No pudimos buscar el correo. Vuelve a intentarlo.');
  } catch (err) {
    if (isNextControlFlowSignal(err)) throw err;
    return fail('No pudimos buscar el correo. Vuelve a intentarlo.');
  }
}

/** Estados de candidato que la búsqueda general encuentra (Por revisar, duplicados, rechazados). */
const GLOBAL_SEARCH_CANDIDATE_STATUSES = ['pending_review', 'duplicate', 'discarded'] as const;

/**
 * Búsqueda general (dueña 17-11: «que el buscador busque en todo SellUp… de empresas y
 * contactos»): candidatos de contacto por nombre o correo, con la MISMA regla de alcance
 * que sus colas. `term` ya viene limpio (sin comodines) desde quien llama.
 */
export async function searchContactCandidatesForGlobalSearch(
  term: string,
  limit = 8,
): Promise<PendingContactCandidate[]> {
  await requireActiveUserForEnrichment();
  // Es invocable desde el navegador: el tope no lo decide quien llama.
  const cappedLimit = Math.max(1, Math.min(Number.isFinite(limit) ? Math.floor(limit) : 8, 20));
  const safe = typeof term !== 'string' ? '' : term.replace(/[%_\\,()*"]/g, ' ').replace(/\s+/g, ' ').trim();
  if (safe.length < 2) return [];
  const scopeIds = await resolveCandidateScopeIds();
  if (scopeIds?.length === 0) return [];
  const supabase = await createClient();

  const { data, error } = await readScopedCandidates(
    supabase,
    scopeIds,
    (query) =>
      query
        .in('status', [...GLOBAL_SEARCH_CANDIDATE_STATUSES])
        .or(`full_name.ilike.%${safe}%,email.ilike.%${safe}%`)
        .order('created_at', { ascending: false })
        .limit(cappedLimit),
    byIsoDesc((row) => row.created_at),
    cappedLimit,
  );
  if (error) throw new Error(`searchContactCandidatesForGlobalSearch: ${error.message}`);
  return withCandidateAccountContext(supabase, (data ?? []).map(mapPendingContactCandidate));
}

/**
 * AGENT2A-CONTACTOS-RECHAZADOS — candidatos RECHAZADOS en la revisión (`discarded`).
 *
 * Vista de sólo consulta: el más reciente primero por fecha de rechazo. El motivo y la fecha
 * viajan en `enrichment_metadata.review`, que la proyección ya incluye.
 */
export async function getRejectedContactCandidates(
  limit = 500,
): Promise<PendingContactCandidate[]> {
  await requireActiveUserForEnrichment();
  const scopeIds = await resolveCandidateScopeIds();
  if (scopeIds?.length === 0) return [];
  const supabase = await createClient();

  const { data, error } = await readScopedCandidates(
    supabase,
    scopeIds,
    (query) =>
      query
        .eq('status', 'discarded')
        .order('reviewed_at', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false })
        .limit(limit),
    (a, b) => byIsoDesc<CandidateListRow>((row) => row.reviewed_at)(a, b) || byIsoDesc<CandidateListRow>((row) => row.created_at)(a, b),
    limit,
  );

  if (error) throw new Error(`getRejectedContactCandidates: ${error.message}`);

  const candidates = await withCandidateAccountContext(supabase, (data ?? []).map(mapPendingContactCandidate));
  // Quién lo rechazó (dueña 11-11): el líder ve quién descartó cada contacto. Del directorio
  // (cliente de servicio): la RLS de internal_users sólo deja leer la fila propia.
  const names = await loadDirectoryNames(candidates.map((c) => c.reviewed_by));
  return candidates.map((c) => (c.reviewed_by ? { ...c, reviewed_by_name: names.get(c.reviewed_by) ?? null } : c));
}

/** 4O-H3-B-R1 — conteo de duplicados. Separado del de pendientes a propósito (§ 11). */
export async function getDuplicateContactCandidatesCount(): Promise<number> {
  await requireActiveUserForEnrichment();
  const scopeIds = await resolveCandidateScopeIds();
  if (scopeIds?.length === 0) return 0;
  const supabase = await createClient();

  const { count, error } = await countScopedCandidates(supabase, scopeIds, (query) => query.eq('status', 'duplicate'));

  if (error) throw new Error(`getDuplicateContactCandidatesCount: ${error.message}`);
  return count ?? 0;
}

/**
 * 4O-H3-B-R1 — ¿puede el humano AGREGARLE la información de este duplicado al contacto
 * existente? La pregunta se responde de nuevo cada vez que se abre el candidato.
 *
 * Esto es lo que hace DURADERA la decisión de H3-B. Antes la oferta viajaba únicamente en el
 * resultado de la aprobación que acababa de detectar el duplicado, así que cerrar el drawer la
 * perdía para siempre: al reabrir, el candidato ya era `duplicate` y nadie recalculaba nada.
 *
 * Reutiliza EXACTAMENTE el mismo resolutor puro que la detección (`resolveExistingContactMergeOffer`)
 * sobre el mismo conjunto (contactos vivos de la cuenta) y contra el mismo ancla que escribió el
 * servidor (`matched_contacts_id`). No hay una segunda regla de confianza: identidad exacta por
 * email o LinkedIn, contada una sola vez; nombre o señales ambiguas ⇒ `offered: false` con motivo.
 *
 * Lectura pura: 0 escrituras, 0 proveedores, 0 créditos. Cliente de SESIÓN — todo pasa por RLS.
 */
export async function getDuplicateCandidateMergeOffer(
  candidateId: string,
): Promise<ExistingContactMergeOffer | null> {
  await requireActiveUserForEnrichment();

  const trimmedId = typeof candidateId === 'string' ? candidateId.trim() : '';
  if (!trimmedId) return null;

  const supabase = await createClient();
  if (!(await canSeeContactCandidate(supabase, trimmedId))) return null;

  const { data, error } = await supabase
    .from('contact_enrichment_candidates')
    .select(CANDIDATE_REVIEW_SELECT)
    .eq('id', trimmedId)
    .eq('status', 'duplicate')
    .maybeSingle();

  if (error) {
    console.error('[getDuplicateCandidateMergeOffer] read_failed', {
      candidateId: trimmedId,
      code: error.code,
      message: error.message,
    });
    throw new Error(`getDuplicateCandidateMergeOffer: ${error.message}`);
  }
  // No es un duplicado (o ya salió de ese estado): no hay oferta que ofrecer. `null` deja al
  // drawer sin CTA, que es el estado seguro.
  if (!data) return null;

  const candidate = mapCandidateRecord(data);
  const accountId = candidate.account_id;
  // Sin cuenta resuelta no hay conjunto contra el que comparar identidades ⇒ no se ofrece.
  if (!accountId) return { offered: false, reason: 'no_recorded_match' };

  // Migración 166: comparar contra TODOS los contactos de la empresa (la sesión sólo ve los
  // de su alcance). El acceso a la candidata ya se comprobó.
  const { data: contacts, error: contactsError } = await createSupabaseAdminClient()
    .from('contacts')
    .select('id, email, linkedin_url, full_name')
    .eq('account_id', accountId)
    .is('archived_at', null);

  if (contactsError) {
    console.error('[getDuplicateCandidateMergeOffer] contacts_read_failed', {
      candidateId: trimmedId,
      code: contactsError.code,
      message: contactsError.message,
    });
    throw new Error(`getDuplicateCandidateMergeOffer: ${contactsError.message}`);
  }

  return resolveExistingContactMergeOffer({
    candidate: { email: candidate.email, linkedin_url: candidate.linkedin_url },
    existingContacts: (contacts ?? []) as ExistingContactForDedup[],
    recordedMatchContactId: candidate.matched_contacts_id,
  });
}

// ── Revisión humana: aprobar / rechazar (Hito 17A.4B) ─────────
// Crea contacto oficial al aprobar y mueve el candidato fuera de pending_review.
// El UPDATE sobre contact_enrichment_candidates exige service_role (RLS solo da
// SELECT a authenticated), igual que el writer del toolkit. NO toca Apollo ni
// HubSpot.

/** Cliente service_role para mutar staging (mismo patrón que el writer). */
function getServiceRoleClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase service credentials not configured');
  return createServiceRoleClient(url, key);
}

/** Columnas necesarias para mapear candidato → contacto (más que la proyección
 *  de revisión: incluye seniority/department/first_name/last_name y datos de empresa
 *  del run para resolución de cuenta HubSpot-only — Hito 17A.9H/17A.9H.2). */
const CANDIDATE_REVIEW_SELECT =
  `id, status, full_name, first_name, last_name, title, seniority, department,
   email, phone, linkedin_url, source, enrichment_metadata, enrichment_run_id,
   matched_contacts_id,
   run:contact_enrichment_runs ( account_id, hubspot_company_id, company_name, company_domain, company_country_code )`;

function mapCandidateRecord(row: unknown): CandidateRecord {
  const r = row as Record<string, unknown>;
  const runRaw = r.run;
  const runFromDb = (Array.isArray(runRaw) ? runRaw[0] : runRaw) as
    | {
        account_id: string | null;
        hubspot_company_id: string | null;
        company_name: string | null;
        company_domain: string | null;
        company_country_code: string | null;
      }
    | null
    | undefined;
  // AGENT2A-CANDIDATE-COMPANY-REASSIGN-1: con una empresa reasignada a mano, la aprobación usa
  // ESA cuenta (dedupe + transacción) y no la del run, que puede no tener ninguna.
  const runCompany = applyCandidateCompanyReassignment(
    {
      account_id: runFromDb?.account_id ?? null,
      hubspot_company_id: runFromDb?.hubspot_company_id ?? null,
      company_name: runFromDb?.company_name ?? null,
      company_domain: runFromDb?.company_domain ?? null,
      country_code: runFromDb?.company_country_code ?? null,
    },
    r.enrichment_metadata,
  );
  const run = { ...runCompany, company_country_code: runCompany.country_code ?? null };
  return {
    id: r.id as string,
    status: (r.status as ContactCandidateStatus) ?? 'pending_review',
    full_name: (r.full_name as string | null) ?? '',
    first_name: (r.first_name as string | null) ?? null,
    last_name: (r.last_name as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    seniority: (r.seniority as string | null) ?? null,
    department: (r.department as string | null) ?? null,
    email: (r.email as string | null) ?? null,
    phone: (r.phone as string | null) ?? null,
    linkedin_url: (r.linkedin_url as string | null) ?? null,
    source: (r.source as ContactSource) ?? 'apollo',
    enrichment_metadata:
      (r.enrichment_metadata as Record<string, unknown>) ?? {},
    enrichment_run_id: (r.enrichment_run_id as string | null) ?? null,
    account_id: run?.account_id ?? null,
    hubspot_company_id: run?.hubspot_company_id ?? null,
    company_name: run?.company_name ?? null,
    company_domain: run?.company_domain ?? null,
    country_code: run?.company_country_code ?? null,
    // 4O-H3-B: el ancla de confianza del merge. Lo escribió el SERVIDOR al detectar el
    // duplicado, y es lo único contra lo que se valida el contacto destino.
    matched_contacts_id: (r.matched_contacts_id as string | null) ?? null,
  };
}

export interface ApproveCandidateActionResult {
  ok: boolean;
  contactId?: string;
  message?: string;
  error?: string;
  duplicate?: boolean;
  code?: 'IDENTITY_MISMATCH_REQUIRES_REVIEW' | 'IDENTITY_OVERRIDE_REASON_REQUIRED';
  /**
   * 4O-H3-B — sólo acompaña al veredicto `duplicate`. Dice si la UI puede ofrecer «Agregar
   * información al contacto existente». No fusiona nada por sí mismo.
   */
  mergeOffer?: ExistingContactMergeOffer;
}

/** 4O-H3-B — resultado de la decisión humana de fusionar en el contacto existente. */
export interface MergeCandidateIntoExistingContactActionResult {
  ok: boolean;
  contactId?: string;
  message?: string;
  error?: string;
  alreadyMerged?: boolean;
  code?: MergeIntoExistingContactErrorCode;
  /**
   * CUT-3C — informe de la SEGUNDA fase. Fuera de `ok` por la misma razón que en la aprobación:
   * `ok` describe el merge local, que la RPC 117 ya confirmó cuando esta fase empieza, y ningún
   * desenlace de HubSpot puede cambiarlo. Un llamador que ignore este campo obtiene exactamente
   * el contrato de CUT-3A.
   */
  hubspotAutoPhoneUpdate?: ContactAutoPhoneUpdateReport;
}

export interface DiscardCandidateActionResult {
  ok: boolean;
  message?: string;
  error?: string;
}

/**
 * Aprueba un candidato y crea el contacto oficial en `contacts`. Bloquea si no
 * hay cuenta SellUp asociada o si se detecta un duplicado en la cuenta.
 */
export async function approveContactCandidate(
  candidateId: string,
  identityOverride?: IdentityApprovalOverrideInputV1,
): Promise<ApproveCandidateActionResult> {
  try {
    const { internalUserId } = await requireActiveUserForEnrichment();
    const supabase = await createClient();
    const admin = getServiceRoleClient();

    const result = await runApproveCandidate(candidateId, {
      actorId: internalUserId,
      nowIso: new Date().toISOString(),
      loadCandidate: async (id) => {
        // Alcance comercial: un candidato ajeno es, para quien no lo puede ver, inexistente.
        if (!(await canSeeContactCandidate(supabase, id))) return null;
        const { data, error } = await supabase
          .from('contact_enrichment_candidates')
          .select(CANDIDATE_REVIEW_SELECT)
          .eq('id', id)
          .maybeSingle();
        if (error) throw new Error(error.message);
        if (!data) return null;
        const record = mapCandidateRecord(data);
        // Con una empresa reasignada a mano, el contacto nace en ESA cuenta: sólo si es suya o
        // de su equipo (una reasignación vieja pudo apuntar a una cuenta de otro equipo).
        if (
          readCandidateCompanyReassignment(record.enrichment_metadata) &&
          record.account_id &&
          !(await canActOnAccountFollowingHubSpot(record.account_id))
        ) {
          throw new Error(await explainAccountOutOfScope(record.account_id, 'approve_contact'));
        }
        return record;
      },
      loadExistingContacts: async (accountId): Promise<ExistingContactForDedup[]> => {
        // Migración 166: deduplicar contra TODOS los contactos de la empresa; con la sesión
        // se crearía un contacto repetido si la empresa ya es de otro equipo.
        const { data, error } = await createSupabaseAdminClient()
          .from('contacts')
          .select('id, email, linkedin_url, full_name')
          .eq('account_id', accountId)
          .is('archived_at', null);
        if (error) throw new Error(error.message);
        return (data ?? []) as ExistingContactForDedup[];
      },
      // AGENT2A-PHONE-REVEAL-4O-H3 — la ÚNICA escritura de la aprobación. Sustituye al par
      // `contacts` INSERT + patch del candidato, que eran dos llamadas PostgREST independientes
      // con una ventana entre ellas. La RPC vuelve a bloquear el candidato y a comprobar la
      // supresión por persona DENTRO de la transacción: esta capa leyó antes del lock y no
      // puede prometer ninguna de las dos cosas.
      approveTransactionally: async ({
        candidateId: id,
        accountId,
        contactPayload,
        reviewPatch,
        candidate,
      }) => {
        const outcome = await approveContactCandidateWithPhones({
          candidateId: id,
          accountId,
          contactPayload: contactPayload as unknown as Record<string, unknown>,
          reviewPatch: reviewPatch as unknown as Record<string, unknown>,
          // El escalar sólo se promueve cuando su procedencia heredada invierte fielmente hacia
          // el par de la 114. Cuando no —`provider_payload`, `unknown`, ausente— esto es `null`
          // y la colección oficial se queda vacía: exactamente el estado de hoy, sin inventar
          // un proveedor que después sobreviviría a un borrado que debía alcanzarlo.
          scalarFallback: buildCandidateScalarFallback({
            phone: candidate.phone,
            phoneMetadata: candidate.enrichment_metadata?.phone as
              | { type?: unknown; source?: unknown; raw_type?: unknown }
              | null
              | undefined,
            countryCode: candidate.country_code,
          }),
          actorId: internalUserId,
          nowIso: new Date().toISOString(),
        });

        if (outcome.status === 'approved' || outcome.status === 'already_approved') {
          if (!outcome.contactId) {
            return { ok: false, error: 'No fue posible aprobar el candidato.' };
          }
          return {
            ok: true,
            contactId: outcome.contactId,
            alreadyApproved: outcome.status === 'already_approved',
          };
        }
        if (outcome.status === 'person_suppressed') {
          // Mensaje deliberadamente genérico: no confirma ni niega que exista una solicitud de
          // borrado sobre esa persona.
          return {
            ok: false,
            error: 'No fue posible aprobar este candidato.',
            personSuppressed: true,
          };
        }
        return { ok: false, error: 'No fue posible crear el contacto oficial.' };
      },
      updateCandidate: async (id, patch: CandidateReviewPatch) => {
        const { error } = await admin
          .from('contact_enrichment_candidates')
          .update(patch)
          .eq('id', id);
        return { error: error?.message };
      },
      // AGENT2-CONTACT-HUBSPOT-SYNC-STATE-CUT1 — la MISMA fila y la MISMA columna que lee
      // `syncContactToHubSpot` antes de escribir en HubSpot. No es una llamada a HubSpot:
      // aprobar sigue sin tocar la red del proveedor.
      loadAccountHubSpotCompanyId: async (accountId) => {
        const { data, error } = await admin
          .from('accounts')
          .select('hubspot_company_id')
          .eq('id', accountId)
          .maybeSingle();
        if (error) throw new Error(error.message);
        return (data?.hubspot_company_id as string | null) ?? null;
      },
      logAudit: async ({ contactId, accountId, actorUserId, identityOverrideApplied }) => {
        await logContactAudit({
          contactId,
          accountId,
          actorUserId,
          actionType: 'contact_created',
          details: {
            source: 'contact_enrichment_candidate',
            candidate_id: candidateId,
            ...(identityOverrideApplied
              ? { identity_override_used: true, identity_state_at_override: 'mismatch' as const }
              : {}),
          },
        });
      },
      resolveOrCreateAccount: async (args) => {
        const searcherUserId =
          (await loadContactSearchTriggeredBy(admin, { runId: args.run_id })) ?? internalUserId;
        const resolved = await resolveOrCreateAccountForHubSpotCandidate(
          args,
          buildHubSpotAccountResolutionDeps(admin, internalUserId, 'contact_enrichment_approval', searcherUserId),
        );
        // La empresa de HubSpot puede ser una cuenta de SellUp que YA existe y es de otro
        // equipo: el contacto no nace ahí si no es suya o de su equipo (en cascada).
        if (!('error' in resolved) && !(await canActOnAccountFollowingHubSpot(resolved.accountId))) {
          return { error: await explainAccountOutOfScope(resolved.accountId, 'approve_contact') };
        }
        return resolved;
      },
      updateRunAccountId: async (runId, accountId, outcome, countryCodeApplied, countryResolutionSource) => {
        const { data: runRow } = await admin
          .from('contact_enrichment_runs')
          .select('summary')
          .eq('id', runId)
          .single();
        const currentSummary = (runRow?.summary as Record<string, unknown>) ?? {};
        await admin
          .from('contact_enrichment_runs')
          .update({
            account_id: accountId,
            summary: {
              ...currentSummary,
              account_created_on_candidate_approval: outcome === 'created',
              account_linked_on_candidate_approval: outcome !== 'created',
              approval_account_resolution: {
                outcome,
                resolved_account_id: accountId,
                country_code_applied: countryCodeApplied ?? null,
                country_resolution_source: countryResolutionSource ?? 'unknown',
              },
            },
          })
          .eq('id', runId);
      },
    }, identityOverride);

    // ── SEGUNDA FASE — HubSpot: empresa + contacto (AGENT2A-HUBSPOT-CONTACT-APPROVAL-AUTOSYNC)
    //
    // Empieza aquí y no antes por la misma razón de siempre: la transacción de aprobación YA
    // confirmó, así que nada de lo que sigue puede revertirla. Un fallo de HubSpot nunca
    // convierte en fracaso algo que ya está escrito en la base de datos.
    //
    // Reemplaza el hook de CUT-3B: ya NO depende de `isHubSpotContactAutoSyncEnabled()` —
    // siempre activo, decisión explícita del usuario— y antepone la resolución de la empresa
    // (que antes nunca ocurría: el autosync exigía `hubspot_company_id` y ningún camino lo
    // creaba, así que `MISSING_HUBSPOT_COMPANY` era el desenlace normal). El try/catch es el
    // límite de la garantía: `triggerContactHubSpotSync` puede RECHAZAR (no sólo fallar
    // internamente) si `createSupabaseAdminClient()` detecta configuración insegura — ese
    // rechazo NUNCA puede alcanzar a una aprobación que ya ocurrió.
    if (!result.ok) return result;

    // AGENT2-HUBSPOT-FIRST-1 — un candidato que vino de HubSpot ya existe allá: se vincula
    // ANTES del sync para que no se cree un duplicado. No-op para candidatos de Apollo/Lusha.
    await linkApprovedHubSpotCandidate(admin, candidateId, result.contactId);

    try {
      await triggerContactHubSpotSync(result.contactId, internalUserId);
    } catch (error) {
      console.error('[contact-enrichment/actions] triggerContactHubSpotSync failed after approval', {
        contactId: result.contactId,
        error,
      });
    }

    // AGENT2A-CONTACT-EMAIL-VERIFY-COMPANY-CHANGE — si el candidato viene de un cambio de empresa,
    // en HubSpot la empresa nueva queda como principal y el contacto se desasocia de las demás.
    // No-op para el resto; nunca lanza.
    await afterCompanyChangeCandidateApproved(candidateId, result.contactId);

    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error aprobando el candidato';
    return { ok: false, error: message };
  }
}

/**
 * AGENT2A-PHONE-REVEAL-4O-H3-B — agrega la información de un candidato DUPLICADO al contacto
 * existente con el que el servidor lo emparejó, tras una decisión humana explícita.
 *
 * Autorización: la MISMA que la aprobación (`requireActiveUserForEnrichment`). No amplía roles y
 * no introduce un permiso nuevo — es una decisión de revisión de candidatos, igual que aprobar y
 * rechazar, y quien puede crear un contacto oficial desde un candidato puede añadirle números a
 * uno existente.
 *
 * NO llama a Apollo, ni a Lusha, ni a HubSpot. No reserva ni consume créditos. Todo lo que
 * escribe ya estaba almacenado.
 */
export async function mergeContactCandidateIntoExistingContactAction(
  candidateId: string,
  contactId: string,
): Promise<MergeCandidateIntoExistingContactActionResult> {
  try {
    const { internalUserId } = await requireActiveUserForEnrichment();
    // Sólo el cliente del USUARIO: todas las lecturas de este camino pasan por RLS. No hay
    // service role aquí — la única escritura la hace la RPC de la 117, que ya corre con el suyo
    // y bajo el techo de privilegios de la 114.
    const supabase = await createClient();

    const result = await runMergeCandidateIntoExistingContact(candidateId, contactId, {
      actorId: internalUserId,
      nowIso: new Date().toISOString(),
      loadCandidate: async (id) => {
        // Alcance comercial: un candidato ajeno es, para quien no lo puede ver, inexistente.
        if (!(await canSeeContactCandidate(supabase, id))) return null;
        const { data, error } = await supabase
          .from('contact_enrichment_candidates')
          .select(CANDIDATE_REVIEW_SELECT)
          .eq('id', id)
          .maybeSingle();
        if (error) throw new Error(error.message);
        return data ? mapCandidateRecord(data) : null;
      },
      // La MISMA lectura que usa la deduplicación de la aprobación, para que la identidad se
      // resuelva sobre exactamente el mismo conjunto: contactos vivos de la cuenta.
      loadExistingContacts: async (accountId): Promise<ExistingContactForDedup[]> => {
        // Migración 166: deduplicar contra TODOS los contactos de la empresa; con la sesión
        // se crearía un contacto repetido si la empresa ya es de otro equipo.
        const { data, error } = await createSupabaseAdminClient()
          .from('contacts')
          .select('id, email, linkedin_url, full_name')
          .eq('account_id', accountId)
          .is('archived_at', null);
        if (error) throw new Error(error.message);
        return (data ?? []) as ExistingContactForDedup[];
      },
      loadExistingContactScalar: async (
        targetContactId,
        accountId,
      ): Promise<ExistingContactScalarForMerge | null> => {
        const { data, error } = await supabase
          .from('contacts')
          .select('id, phone, phone_type, phone_source, phone_raw_type')
          .eq('id', targetContactId)
          .eq('account_id', accountId)
          .is('archived_at', null)
          .maybeSingle();
        if (error) throw new Error(error.message);
        if (!data) return null;
        const r = data as Record<string, unknown>;
        return {
          id: r.id as string,
          phone: (r.phone as string | null) ?? null,
          phone_type: (r.phone_type as string | null) ?? null,
          phone_source: (r.phone_source as string | null) ?? null,
          phone_raw_type: (r.phone_raw_type as string | null) ?? null,
        };
      },
      mergeTransactionally: async ({
        candidateId: id,
        contactId: targetContactId,
        accountId,
        reviewPatch,
        candidate,
        incumbentScalar,
      }) => {
        const outcome = await mergeCandidateIntoExistingContact({
          candidateId: id,
          contactId: targetContactId,
          accountId,
          reviewPatch: reviewPatch as unknown as Record<string, unknown>,
          // Idéntico al de la aprobación, y por la misma razón: el candidato escalar-only es la
          // mayoría en Producción, y su procedencia sólo se promueve cuando invierte fielmente.
          scalarFallback: buildCandidateScalarFallback({
            phone: candidate.phone,
            phoneMetadata: candidate.enrichment_metadata?.phone as
              | { type?: unknown; source?: unknown; raw_type?: unknown }
              | null
              | undefined,
            countryCode: candidate.country_code,
          }),
          // El escalar HEREDADO del contacto destino. `null` cuando su procedencia no invierte
          // (`provider_payload`, `unknown`, ausente): entonces no se bootstrappea nada y el
          // número que ya tenía el contacto se queda exactamente como está.
          incumbentBootstrap: buildIncumbentContactBootstrap({
            phone: incumbentScalar.phone,
            phoneType: incumbentScalar.phone_type,
            phoneSource: incumbentScalar.phone_source,
            phoneRawType: incumbentScalar.phone_raw_type,
            countryCode: candidate.country_code,
          }),
          actorId: internalUserId,
          nowIso: new Date().toISOString(),
        });

        if (outcome.status === 'merged' || outcome.status === 'already_merged') {
          if (!outcome.contactId) {
            return { ok: false, error: 'No fue posible agregar la información al contacto existente.' };
          }
          return {
            ok: true,
            contactId: outcome.contactId,
            alreadyMerged: outcome.status === 'already_merged',
            phonesInserted: outcome.phonesInserted,
            sourcesInserted: outcome.sourcesInserted,
          };
        }
        if (outcome.status === 'person_suppressed') {
          // Mensaje deliberadamente genérico: no confirma ni niega que exista una solicitud de
          // borrado sobre esa persona.
          return { ok: false, error: 'No fue posible agregar la información al contacto existente.' };
        }
        if (outcome.status === 'contact_mismatch') {
          return {
            ok: false,
            error: 'El contacto indicado no coincide con el que se registró como duplicado.',
            code: 'CONTACT_MISMATCH' as const,
          };
        }
        if (
          outcome.status === 'candidate_not_mergeable' ||
          outcome.status === 'contact_not_mergeable'
        ) {
          return {
            ok: false,
            error: 'Este candidato ya no puede agregarse al contacto existente.',
            code: 'CANDIDATE_NOT_MERGEABLE' as const,
          };
        }
        return { ok: false, error: 'No fue posible agregar la información al contacto existente.' };
      },
      logAudit: async ({
        contactId: targetContactId,
        accountId,
        candidateId: sourceCandidateId,
        actorUserId,
        matchSignal,
        phonesInserted,
        sourcesInserted,
      }) => {
        // `contact_updated` es el miembro que la CHECK de la 039 ya admite para «se le añadió
        // información a un contacto existente». No se extiende el vocabulario para esto.
        // Los detalles son conteos, ids opacos y la señal: ni nombre, ni email, ni teléfono.
        await logContactAudit({
          contactId: targetContactId,
          accountId,
          actorUserId,
          actionType: 'contact_updated',
          details: {
            source: 'contact_enrichment_candidate_merge',
            candidate_id: sourceCandidateId,
            match_signal: matchSignal,
            official_phones_inserted: phonesInserted,
            official_phone_sources_inserted: sourcesInserted,
          },
        });
      },
    });

    // ── CUT-3C · SEGUNDA FASE — PATCH automático hacia HubSpot ────
    //
    // Empieza aquí y no antes porque aquí la RPC 117 YA confirmó: el teléfono está proyectado, el
    // candidato es terminal y el estado durable —si el contacto estaba vinculado y el saliente
    // cambió— ya dice `stale` con `stale_source = 'merge'`, escrito DENTRO de esa misma
    // transacción por CUT-3A.
    //
    // La fase 2 es SÓLO el PATCH. No escribe ni una columna más de `contacts`: el trinquete de
    // 4O-H3-B que prohíbe una segunda escritura local tras la RPC sigue vigente y sigue siendo
    // el que hay que respetar, porque es lo que impide que exista una ventana con el teléfono
    // guardado y la ficha diciendo `synced`. Lo que este corte añade no es una escritura local,
    // es una llamada de red que ocurre después de que esa ventana ya esté cerrada.
    //
    // `result.ok` no se toca. Un HubSpot caído no puede convertir en fracaso un merge que ya
    // está escrito: la persona volvería a fusionar un candidato que ya es terminal y leería un
    // error donde hubo un éxito.
    if (!result.ok || !result.contactId) return result;

    const hubspotAutoPhoneUpdate = await runContactHubSpotAutoPhoneUpdateWired(result.contactId, {
      actorId: internalUserId,
      nowIso: new Date().toISOString(),
    });

    return { ...result, hubspotAutoPhoneUpdate };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Error agregando la información al contacto existente';
    return { ok: false, error: message };
  }
}

// ── Bulk Enrichment Actions (Hito 17A.10C) ───────────────────────────────────

import { checkBulkContactEnrichmentEligibility } from './bulk-enrichment-eligibility';
import { BULK_AUTOMATIC_ROUTING_DISABLED_COPY, CONTACT_ENRICHMENT_BULK_MAX_ACCOUNTS } from './bulk-enrichment-types';
import { getContactEnrichmentRoutingConfigV1 } from '@/modules/contact-enrichment-routing/routing-config.server';
import type { BulkEnrichmentEligibilityResult } from './bulk-enrichment-types';
import { parseBulkEnrichmentOrigin } from './bulk-enrichment-sources-core';

export interface CheckBulkEnrichmentEligibilityActionResult {
  success: boolean;
  data?: BulkEnrichmentEligibilityResult;
  error?: string;
}

/** Las empresas de la lista que son de quien pide o de su equipo (en cascada). */
async function filterAccountIdsInScope(ids: string[]): Promise<string[]> {
  const checks = await Promise.all(ids.map((id) => canActOnAccount(id)));
  return ids.filter((_, i) => checks[i]);
}

/** Guarda técnica de la lectura de abajo (las marcadas en la Lista de empresas). */
const CONTACT_SEARCH_ACCESS_MAX_ACCOUNTS = 1000;

export interface ReadContactSearchAccessActionResult {
  success: boolean;
  /** Las empresas (de las pedidas) en las que su rol le permite buscar contactos. */
  allowedAccountIds?: string[];
  error?: string;
}

/**
 * Propuesta 17-12 (2.5) — con varias empresas marcadas, ¿en cuáles puede buscar contactos
 * quien busca? La misma regla del servidor que al buscar contactos de una empresa y al
 * crear la masiva (alcance de cuenta por rol, en cascada). Sólo lectura: al lanzar,
 * `createBulkContactEnrichmentRunAction` lo vuelve a revisar empresa por empresa.
 */
export async function readContactSearchAccessAction(accountIds: string[]): Promise<ReadContactSearchAccessActionResult> {
  try {
    await requireActiveUserForEnrichment();
    if (!Array.isArray(accountIds)) throw new Error('Se requiere una lista de cuentas');
    const requestedIds = [...new Set(accountIds.filter((id) => typeof id === 'string' && id.trim()))].slice(0, CONTACT_SEARCH_ACCESS_MAX_ACCOUNTS);
    return { success: true, allowedAccountIds: await filterAccountIdsInScope(requestedIds) };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'No se pudo revisar el acceso' };
  }
}

/**
 * Verifica elegibilidad para enriquecimiento bulk. Solo lectura — sin DB writes ni Apollo.
 */
export async function checkBulkEnrichmentEligibilityAction(
  accountIds: string[],
): Promise<CheckBulkEnrichmentEligibilityActionResult> {
  try {
    await requireActiveUserForEnrichment();

    if (!Array.isArray(accountIds) || accountIds.length === 0) {
      throw new Error('Se requiere al menos una cuenta');
    }
    if (accountIds.length > CONTACT_ENRICHMENT_BULK_MAX_ACCOUNTS) {
      throw new Error(
        `Máximo ${CONTACT_ENRICHMENT_BULK_MAX_ACCOUNTS} cuentas por bulk run`,
      );
    }

    // Misma regla que al crear la masiva: sólo empresas suyas o de su equipo (en cascada),
    // para que los conteos que ve coincidan con lo que de verdad se buscará.
    const requestedIds = [...new Set(accountIds.filter((id) => typeof id === 'string' && id.trim()))];
    const uniqueIds = await filterAccountIdsInScope(requestedIds);
    if (uniqueIds.length === 0) throw new Error(OUT_OF_SCOPE_MESSAGE);
    const result = await checkBulkContactEnrichmentEligibility(uniqueIds);
    // Apagada la búsqueda automática, la masiva no corre (igual que la individual).
    const routingDisabled = !getContactEnrichmentRoutingConfigV1().automaticRoutingEnabled;
    return { success: true, data: { ...result, routingDisabled } };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error verificando elegibilidad';
    return { success: false, error: message };
  }
}

export interface CreateBulkContactEnrichmentRunActionResult {
  success: boolean;
  bulkRunId?: string;
  status?: string;
  eligibility?: BulkEnrichmentEligibilityResult;
  executeUrl?: string;
  error?: string;
}

/**
 * Crea el registro bulk_run con elegibilidad calculada.
 * No ejecuta Apollo — retorna executeUrl para llamar la route POST.
 */
export async function createBulkContactEnrichmentRunAction(
  accountIds: string[],
  /** De dónde se lanzó (p. ej. desde una búsqueda de prospectos); queda en `metadata.origin`. */
  options: {
    origin?: unknown;
    /** En qué países buscar (28-12): países y/o «el de cada empresa»; queda en `metadata.search_countries`. */
    searchCountries?: unknown;
  } = {},
): Promise<CreateBulkContactEnrichmentRunActionResult> {
  try {
    const { internalUserId } = await requireActiveUserForEnrichment();
    // Buscar contactos de muchas empresas a la vez es de Growth (y admin) con
    // ENABLE_ROLE_CAPABILITIES; el BD busca los de cada empresa desde su ficha.
    await requireCapability('enriquecerMasivo');

    if (!Array.isArray(accountIds) || accountIds.length === 0) {
      throw new Error('Se requiere al menos una cuenta');
    }
    if (accountIds.length > CONTACT_ENRICHMENT_BULK_MAX_ACCOUNTS) {
      throw new Error(
        `Máximo ${CONTACT_ENRICHMENT_BULK_MAX_ACCOUNTS} cuentas por bulk run`,
      );
    }

    // Sin búsqueda automática no hay masiva: ni corrida ni gasto (igual que la individual).
    if (!getContactEnrichmentRoutingConfigV1().automaticRoutingEnabled) {
      throw new Error(BULK_AUTOMATIC_ROUTING_DISABLED_COPY);
    }

    const requestedIds = [...new Set(accountIds.filter((id) => typeof id === 'string' && id.trim()))];
    // Sólo empresas suyas o de su equipo (en cascada): lo demás se ignora.
    const uniqueIds = await filterAccountIdsInScope(requestedIds);
    if (uniqueIds.length === 0) throw new Error(OUT_OF_SCOPE_MESSAGE);
    const eligibility = await checkBulkContactEnrichmentEligibility(uniqueIds);
    const origin = parseBulkEnrichmentOrigin(options.origin);
    const searchCountries = parseGroupSearchCountries(options.searchCountries);
    if (!searchCountries) throw new Error(SEARCH_COUNTRY_INVALID_COPY);
    const metadata = {
      hito: '17A.10C',
      source: 'bulk_enrichment_action',
      search_countries: searchCountries,
      ...(origin ? { origin } : {}),
    };

    const admin = getServiceRoleClient();

    // Sin elegibles → crear bulk failed, no ejecutar
    if (eligibility.eligible.length === 0) {
      const { data: failedRun, error: insertError } = await admin
        .from('contact_enrichment_bulk_runs')
        .insert({
          triggered_by: internalUserId,
          status: 'failed',
          selected_account_ids: uniqueIds,
          eligible_account_ids: [],
          skipped_accounts: eligibility.skipped,
          total_selected: eligibility.selectedCount,
          total_eligible: 0,
          total_skipped: eligibility.skipped.length,
          estimated_apollo_credits: 0,
          summary: { error: 'Sin cuentas elegibles para enriquecimiento bulk' },
          metadata,
        })
        .select('id')
        .single();

      if (insertError || !failedRun) {
        throw new Error(`No se pudo crear bulk run fallido: ${insertError?.message}`);
      }

      return {
        success: false,
        bulkRunId: failedRun.id as string,
        status: 'failed',
        eligibility,
        error: 'Sin cuentas elegibles para enriquecimiento bulk',
      };
    }

    const eligibleIds = eligibility.eligible.map((e) => e.accountId);

    const { data: bulkRun, error: insertError } = await admin
      .from('contact_enrichment_bulk_runs')
      .insert({
        triggered_by: internalUserId,
        status: 'created',
        selected_account_ids: uniqueIds,
        eligible_account_ids: eligibleIds,
        skipped_accounts: eligibility.skipped,
        total_selected: eligibility.selectedCount,
        total_eligible: eligibility.eligible.length,
        total_skipped: eligibility.skipped.length,
        estimated_apollo_credits: eligibility.estimatedApolloCredits,
        summary: {
          created_by_action: 'createBulkContactEnrichmentRunAction',
          eligible_account_names: eligibility.eligible.map((e) => e.name),
        },
        metadata,
      })
      .select('id')
      .single();

    if (insertError || !bulkRun) {
      throw new Error(`No se pudo crear bulk run: ${insertError?.message}`);
    }

    const bulkRunId = bulkRun.id as string;

    return {
      success: true,
      bulkRunId,
      status: 'created',
      eligibility,
      executeUrl: `/api/contact-enrichment/bulk-runs/${bulkRunId}/execute`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error creando bulk run';
    return { success: false, error: message };
  }
}

/**
 * Rechaza un candidato: lo marca `discarded` y guarda el motivo. No crea contacto.
 */
export async function discardContactCandidate(
  candidateId: string,
  reason: string,
): Promise<DiscardCandidateActionResult> {
  try {
    const { internalUserId } = await requireActiveUserForEnrichment();
    const admin = getServiceRoleClient();
    const supabase = await createClient();

    const result = await runDiscardCandidate(candidateId, reason, {
      actorId: internalUserId,
      nowIso: new Date().toISOString(),
      loadCandidate: async (id) => {
        // Alcance comercial: un candidato ajeno es, para quien no lo puede ver, inexistente.
        if (!(await canSeeContactCandidate(supabase, id))) return null;
        const { data, error } = await supabase
          .from('contact_enrichment_candidates')
          .select(CANDIDATE_REVIEW_SELECT)
          .eq('id', id)
          .maybeSingle();
        if (error) throw new Error(error.message);
        return data ? mapCandidateRecord(data) : null;
      },
      updateCandidate: async (id, patch: CandidateReviewPatch) => {
        const { error } = await admin
          .from('contact_enrichment_candidates')
          .update(patch)
          .eq('id', id);
        return { error: error?.message };
      },
    });

    // AGENT2A-CONTACT-EMAIL-VERIFY-COMPANY-CHANGE — el contacto viejo anota que se rechazó (sigue
    // archivado; HubSpot ya tiene la información nueva). No-op para el resto; nunca lanza.
    if (result.ok) await afterCompanyChangeCandidateDiscarded(candidateId);

    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error rechazando el candidato';
    return { ok: false, error: message };
  }
}

/**
 * AGENT2A-CONTACTOS-RECHAZADOS — devuelve candidatos RECHAZADOS a «Por revisar».
 *
 * Acepta uno o varios ids (la barra de la tabla permite marcar varios). Cada uno pasa por la
 * misma regla pura (`runRestoreCandidateToReview`): sólo un `discarded` vuelve a revisión.
 * No crea contactos, no llama proveedores, no escribe en HubSpot.
 */
export async function sendRejectedCandidatesToReview(
  candidateIds: string[],
): Promise<{ ok: boolean; restored: number; failed: number; message: string }> {
  try {
    const { internalUserId } = await requireActiveUserForEnrichment();
    const admin = getServiceRoleClient();
    const supabase = await createClient();
    const nowIso = new Date().toISOString();

    const ids = Array.from(new Set((candidateIds ?? []).filter((id) => typeof id === 'string' && id.trim())));
    let restored = 0;
    let lastError: string | null = null;

    for (const id of ids) {
      const result = await runRestoreCandidateToReview(id, {
        actorId: internalUserId,
        nowIso,
        loadCandidate: async (candidateId) => {
          if (!(await canSeeContactCandidate(supabase, candidateId))) return null;
          const { data, error } = await supabase
            .from('contact_enrichment_candidates')
            .select(CANDIDATE_REVIEW_SELECT)
            .eq('id', candidateId)
            .maybeSingle();
          if (error) throw new Error(error.message);
          return data ? mapCandidateRecord(data) : null;
        },
        updateCandidate: async (candidateId, patch: RestoreToReviewPatch) => {
          const { error } = await admin
            .from('contact_enrichment_candidates')
            .update(patch)
            .eq('id', candidateId)
            .eq('status', 'discarded');
          return { error: error?.message };
        },
      });
      if (result.ok) restored += 1;
      else lastError = result.error;
    }

    const failed = ids.length - restored;
    const message =
      failed === 0
        ? restored === 1
          ? 'Candidato enviado a «Por revisar».'
          : `${restored} candidatos enviados a «Por revisar».`
        : lastError ?? 'No fue posible enviar los candidatos a revisión.';
    return { ok: failed === 0 && restored > 0, restored, failed, message };
  } catch (err) {
    if (isNextControlFlowSignal(err)) throw err;
    return {
      ok: false,
      restored: 0,
      failed: candidateIds?.length ?? 0,
      message: err instanceof Error ? err.message : 'No fue posible enviar a revisión.',
    };
  }
}

/**
 * AGENT2A-CONTACTOS-RECHAZADOS — detalle de un candidato RECHAZADO para el panel lateral de
 * «Contactos rechazados». Misma proyección que el detalle de revisión; `null` si ya no está
 * rechazado (p. ej. alguien lo acaba de enviar a revisar).
 */
export async function getRejectedContactCandidateById(
  candidateId: string,
): Promise<PendingContactCandidate | null> {
  await requireActiveUserForEnrichment();
  const trimmedId = typeof candidateId === 'string' ? candidateId.trim() : '';
  if (!trimmedId) return null;
  const supabase = await createClient();
  if (!(await canSeeContactCandidate(supabase, trimmedId))) return null;
  const { data, error } = await unscopedCandidateRead(supabase)
    .eq('id', trimmedId)
    .eq('status', 'discarded')
    .maybeSingle();
  if (error) throw new Error(`getRejectedContactCandidateById: ${error.message}`);
  return data ? mapPendingContactCandidate(data) : null;
}

/**
 * AGENT2A-CONTACT-APPROVED-REVIEW (Bryan 19-11) — el candidato de ORIGEN de un contacto aprobado,
 * para abrir su «Revisión» con la MISMA ficha que «Por revisar». El alcance es el del CONTACTO
 * (quien ve la ficha puede revisarla); el candidato tiene que estar aprobado y apuntar a ese
 * contacto. Sin el filtro de antigüedad de las listas: un contacto aprobado hace meses se revisa
 * igual.
 */
export async function getApprovedReviewCandidateForContact(
  candidateId: string,
  contactId: string,
): Promise<PendingContactCandidate | null> {
  await requireActiveUserForEnrichment();
  const id = typeof candidateId === 'string' ? candidateId.trim() : '';
  const officialContactId = typeof contactId === 'string' ? contactId.trim() : '';
  if (!id || !officialContactId) return null;
  const supabase = await createClient();
  if (!(await canSeeOfficialContact(supabase, officialContactId))) return null;
  const { data, error } = await supabase
    .from('contact_enrichment_candidates')
    .select(candidateSelect())
    .eq('id', id)
    .eq('status', 'approved')
    .eq('matched_contacts_id', officialContactId)
    .maybeSingle();
  if (error) throw new Error(`getApprovedReviewCandidateForContact: ${error.message}`);
  if (!data) return null;
  const [withContext] = await withCandidateAccountContext(supabase, [mapPendingContactCandidate(data)]);
  return withContext;
}

// ── Bulk Run Status (Hito 17A.10K) ────────────────────────────────────────────

export type BulkRunStatus =
  | 'created'
  | 'running'
  | 'completed'
  | 'completed_with_errors'
  | 'failed';

export interface GetBulkRunStatusResult {
  ok: true;
  bulkRunId: string;
  status: BulkRunStatus;
  totalSelected: number;
  totalEligible: number;
  totalProcessed: number;
  totalSucceeded: number;
  totalFailed: number;
  totalSkipped: number;
  totalCandidatesCreated: number;
  summary: unknown;
  startedAt: string | null;
  completedAt: string | null;
}

export interface GetBulkRunStatusError {
  ok: false;
  error: 'not_found' | 'unauthorized' | 'unknown';
}

/**
 * Lee el estado actual de un bulk run. Solo lectura — sin Apollo, sin writes.
 */
export async function getBulkContactEnrichmentRunStatusAction(
  bulkRunId: string,
): Promise<GetBulkRunStatusResult | GetBulkRunStatusError> {
  try {
    await requireActiveUserForEnrichment();

    if (!bulkRunId || typeof bulkRunId !== 'string') {
      return { ok: false, error: 'not_found' };
    }

    const admin = getServiceRoleClient();
    const { data, error } = await admin
      .from('contact_enrichment_bulk_runs')
      .select(
        'id, status, total_selected, total_eligible, total_processed, total_succeeded, total_failed, total_skipped, total_candidates_created, summary, started_at, completed_at, triggered_by',
      )
      .eq('id', bulkRunId)
      .maybeSingle();

    if (error || !data) {
      return { ok: false, error: 'not_found' };
    }
    // Alcance comercial: la búsqueda masiva de otro usuario se ve como inexistente.
    const scopeIds = await resolveCandidateScopeIds();
    if (!isCandidateRunInScope(data.triggered_by as string | null, scopeIds)) {
      return { ok: false, error: 'not_found' };
    }

    const knownStatuses: BulkRunStatus[] = [
      'created',
      'running',
      'completed',
      'completed_with_errors',
      'failed',
    ];
    const status: BulkRunStatus = knownStatuses.includes(data.status as BulkRunStatus)
      ? (data.status as BulkRunStatus)
      : 'failed';

    return {
      ok: true,
      bulkRunId: data.id as string,
      status,
      totalSelected: (data.total_selected as number | null) ?? 0,
      totalEligible: (data.total_eligible as number | null) ?? 0,
      totalProcessed: (data.total_processed as number | null) ?? 0,
      totalSucceeded: (data.total_succeeded as number | null) ?? 0,
      totalFailed: (data.total_failed as number | null) ?? 0,
      totalSkipped: (data.total_skipped as number | null) ?? 0,
      totalCandidatesCreated: (data.total_candidates_created as number | null) ?? 0,
      summary: data.summary,
      startedAt: (data.started_at as string | null) ?? null,
      completedAt: (data.completed_at as string | null) ?? null,
    };
  } catch {
    return { ok: false, error: 'unknown' };
  }
}

// ── Lusha Action (17B.4K) ─────────────────────────────────────────────────────
// Proveedor controlado detrás de ENABLE_LUSHA_CONTACT_ENRICHMENT.
// No crea contactos finales. No toca HubSpot. No revela teléfonos.
// Requiere revisión humana antes de crear contacto oficial.

export interface RunLushaActionResult {
  success: boolean;
  status?: 'ready_for_review' | 'completed' | 'no_reviewable_candidate' | 'disabled' | 'missing_api_key' | 'not_found' | 'invalid_account' | 'invalid_run_status' | 'provider_error' | 'error';
  candidatesCreated?: number;
  duplicatesSkipped?: number;
  rawResultsCount?: number;
  creditsUsed?: number | null;
  providerStatus?: 'success' | 'skipped' | 'error';
  noReviewableContactsFound?: boolean;
  /** attemptId resuelto (Hito 17B.4X.7C.2) — solo presente cuando el caller
   *  vino de runContactEnrichmentLushaForRequestAction. */
  attemptId?: string;
  error?: string;
}

/**
 * Ejecuta Lusha para un run en ready_to_enrich: busca personas en la empresa,
 * normaliza, deduplica y crea candidatos en staging.
 * NO crea contactos finales ni escribe en HubSpot. Requiere revisión humana.
 * Gated por ENABLE_LUSHA_CONTACT_ENRICHMENT.
 */
export async function runContactEnrichmentLushaAction(
  runId: unknown,
): Promise<RunLushaActionResult> {
  try {
    const { internalUserId } = await requireActiveUserForEnrichment();

    if (typeof runId !== 'string' || !runId.trim()) {
      throw new Error('runId inválido');
    }
    await requireEnrichmentRunInScope(runId.trim());

    const result = await executeContactEnrichmentLushaRun(runId.trim(), internalUserId);
    const outcome = classifyLushaRunOutcome(result);

    return {
      success: outcome.success,
      status: result.status as RunLushaActionResult['status'],
      candidatesCreated: result.candidatesCreated,
      duplicatesSkipped: result.duplicatesSkipped ?? 0,
      rawResultsCount: result.rawResultsCount ?? 0,
      creditsUsed: result.creditsUsed,
      providerStatus: outcome.providerStatus,
      noReviewableContactsFound: result.candidatesCreated === 0,
      error: outcome.error,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error ejecutando Lusha';
    return { success: false, status: 'error', providerStatus: 'error', error: message };
  }
}

// ── Lusha feature flag check (17B.4K) ────────────────────────────────────────

/**
 * Returns whether the Lusha contact enrichment feature is enabled.
 * Safe to call from client components via server action.
 */
export async function isLushaEnabledAction(): Promise<boolean> {
  return isLushaContactEnrichmentEnabled();
}

// ── Lusha Account Usage Health Check (Agente 2A · 17B.4A) ────────────────────
// Diagnóstico seguro de cuenta Lusha. No busca personas. No crea candidatos.
// No revela emails ni teléfonos. Solo GET /v3/account/usage.

/**
 * Server action para verificar estado de cuenta Lusha.
 * Sin crear candidatos, sin buscar personas, sin revelar PII.
 */
export async function checkLushaAccountUsageAction() {
  await requireActiveUserForEnrichment();

  if (!isLushaContactEnrichmentEnabled()) {
    return {
      ok: false,
      status: 'disabled' as const,
      message: 'Lusha contact enrichment is disabled.',
    };
  }

  const apiKey = await getLushaApiKey();

  if (!apiKey) {
    return {
      ok: false,
      status: 'missing_api_key' as const,
      message: 'Lusha API key is not configured.',
    };
  }

  return getLushaAccountUsage({
    apiKey,
    timeoutMs: resolveLushaSearchTimeoutMs(),
  });
}

// ── Request-level orchestration (Hito 17B.4X.7C.2) ────────────────────────────
// Wires contact_enrichment_requests → contact_enrichment_runs as attempts.
// NO automatic fallback, NO attempt_order=2, NO routing evaluation side
// effects, NO request-level status write (request status is deferred).
// Legacy attempt-id actions (runContactEnrichmentApolloAction/
// runContactEnrichmentLushaAction) and bulk keep working unchanged — both
// now execute through the atomic claim inside the runners.

async function loadExistingAttemptProviderAndStatus(
  attemptId: string,
): Promise<ExistingAttemptProviderAndStatus | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('contact_enrichment_runs')
    .select('intended_provider, status')
    .eq('id', attemptId)
    .maybeSingle();

  if (error || !data) return null;

  return {
    intendedProvider: (data.intended_provider as IntendedProvider | null) ?? null,
    status: data.status as ContactEnrichmentRunStatus,
  };
}

async function resolveAttemptIdForRequestProvider(
  requestId: string,
  provider: IntendedProvider,
  triggeredBy: string,
) {
  return resolveAttemptForRequestProvider(requestId, provider, triggeredBy, {
    createAttempt: (reqId, prov, trig) =>
      createInitialContactEnrichmentAttempt({
        requestId: reqId,
        intendedProvider: prov,
        triggeredBy: trig,
      }),
    loadExistingAttempt: loadExistingAttemptProviderAndStatus,
  });
}

export interface CreateContactEnrichmentRequestActionResult {
  success: boolean;
  requestId?: string;
  error?: string;
}

/**
 * Crea el contact_enrichment_requests de esta empresa confirmada. Context-only:
 * no crea agent_run, no crea contact_enrichment_runs, no toma snapshot de
 * contactos existentes, no llama Apollo/Lusha. El attempt (con snapshot) se
 * crea al ejecutar runContactEnrichmentApolloForRequestAction /
 * runContactEnrichmentLushaForRequestAction.
 *
 * `searchCountryCodes`: en qué países buscar (28-12, caso Gensler). El pedido guarda el principal
 * y la lista completa viaja al lanzar la búsqueda. La cuenta se resuelve siempre con el país
 * propio de la empresa, para no tocar la ficha.
 */
export async function createContactEnrichmentRequestAction(
  confirmedCompany: CompanyCandidate,
  options: { searchCountryCodes?: string[] | null } = {},
): Promise<CreateContactEnrichmentRequestActionResult> {
  try {
    const { internalUserId } = await requireActiveUserForEnrichment();

    if (!confirmedCompany?.name?.trim()) {
      throw new Error('La empresa confirmada no tiene nombre');
    }
    if (confirmedCompany.sellupAccountId) await requireAccountInScope(confirmedCompany.sellupAccountId, 'search_contacts');

    // AGENT2A-HUBSPOT-ID-RESOLUTION — si la empresa viene de HubSpot (tiene Company ID)
    // y aún no tiene cuenta SellUp, se resuelve/crea AQUÍ, antes de buscar contactos:
    // la cuenta aparece en Empresas desde el primer momento, Lusha puede ejecutarse y
    // aprobar candidatos ya no tropieza con «sin cuenta». Nunca bloquea: si falla, la
    // request se crea igual que antes (sin cuenta) y la aprobación lo reintentará.
    const accountResolution = await resolveAccountForEnrichmentRequest(
      {
        source: confirmedCompany.source,
        sellupAccountId: confirmedCompany.sellupAccountId ?? null,
        hubspotCompanyId: confirmedCompany.hubspotCompanyId ?? null,
        name: confirmedCompany.name,
        domain: confirmedCompany.domain ?? null,
        countryCode: confirmedCompany.countryCode ?? null,
      },
      buildHubSpotAccountResolutionDeps(
        getServiceRoleClient(),
        internalUserId,
        'contact_enrichment_request',
      ),
    );
    if (accountResolution.outcome === 'failed') {
      console.warn('[contact-enrichment] cuenta HubSpot no resuelta al crear la request', {
        hubspotCompanyId: confirmedCompany.hubspotCompanyId ?? null,
        reason: accountResolution.reason,
      });
    }
    // Una empresa de HubSpot puede resolver a una cuenta de SellUp que YA existe y es de
    // otro equipo: buscar contactos en ella sólo si es suya o de su equipo (en cascada).
    if (accountResolution.accountId) await requireAccountInScope(accountResolution.accountId, 'search_contacts');

    const accountId = accountResolution.accountId ?? confirmedCompany.sellupAccountId ?? null;
    const searchCountry = resolveRequestSearchCountry({
      chosen: options.searchCountryCodes,
      companyCountryCode: confirmedCompany.countryCode ?? null,
      accountId,
      hubspotCompanyId: confirmedCompany.hubspotCompanyId ?? null,
    });
    if (!searchCountry.ok) return { success: false, error: searchCountry.error };

    const result = await createContactEnrichmentRequest({
      accountId,
      companyName: confirmedCompany.name,
      companyDomain: confirmedCompany.domain ?? null,
      companyCountryCode: searchCountry.countryCode,
      hubspotCompanyId: confirmedCompany.hubspotCompanyId ?? null,
      companyResolutionSource: confirmedCompany.source as CompanyResolutionSource,
      triggeredBy: internalUserId,
    });

    if (result.status !== 'created') {
      return { success: false, error: result.reason };
    }

    return { success: true, requestId: result.request.id };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error creando la request de enriquecimiento';
    return { success: false, error: message };
  }
}

/**
 * Ejecuta Apollo a nivel de request: crea (o reutiliza de forma segura) el
 * attempt_order=1 de esta request y ejecuta el runner existente por
 * attemptId. No crea attempt_order=2, no evalúa routing, no aplica
 * fallback automático.
 */
export async function runContactEnrichmentApolloForRequestAction(
  requestId: unknown,
): Promise<RunApolloActionResult> {
  try {
    const { internalUserId } = await requireActiveUserForEnrichment();

    if (typeof requestId !== 'string' || !requestId.trim()) {
      throw new Error('requestId inválido');
    }
    await requireEnrichmentRequestInScope(requestId.trim());

    const resolved = await resolveAttemptIdForRequestProvider(
      requestId.trim(),
      'apollo',
      internalUserId,
    );

    if (resolved.outcome === 'rejected') {
      return { success: false, status: 'error', error: resolved.message };
    }

    const result = await executeContactEnrichmentApolloRun(resolved.attemptId, internalUserId);

    return {
      success: result.status !== 'error',
      status: result.status,
      candidatesCreated: result.candidatesCreated,
      duplicatesSkipped: result.duplicatesSkipped,
      possibleDuplicates: result.possibleDuplicates,
      totalCandidates: result.totalCandidates,
      rawResultsCount: result.rawResultsCount,
      rejectedByRelevance: result.rejectedByRelevance,
      noReviewableContactsFound: result.noReviewableContactsFound,
      completionAttempted: result.completionAttempted,
      actionableContactsCount: result.actionableContactsCount,
      noActionableContactsFound: result.noActionableContactsFound,
      providerStatus: result.providerStatus,
      estimatedCostUsd: result.estimatedCostUsd,
      costGuardrail: result.costGuardrail,
      searchGuardrail: result.searchGuardrail,
      attemptId: resolved.attemptId,
      error: result.error,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error ejecutando Apollo para la request';
    return { success: false, status: 'error', error: message };
  }
}

/**
 * Ejecuta Lusha a nivel de request: crea (o reutiliza de forma segura) el
 * attempt_order=1 de esta request y ejecuta el runner existente por
 * attemptId. No crea attempt_order=2, no evalúa routing, no aplica
 * fallback automático.
 */
export async function runContactEnrichmentLushaForRequestAction(
  requestId: unknown,
): Promise<RunLushaActionResult> {
  try {
    const { internalUserId } = await requireActiveUserForEnrichment();

    if (typeof requestId !== 'string' || !requestId.trim()) {
      throw new Error('requestId inválido');
    }
    await requireEnrichmentRequestInScope(requestId.trim());

    const resolved = await resolveAttemptIdForRequestProvider(
      requestId.trim(),
      'lusha',
      internalUserId,
    );

    if (resolved.outcome === 'rejected') {
      return { success: false, status: 'error', providerStatus: 'error', error: resolved.message };
    }

    const result = await executeContactEnrichmentLushaRun(resolved.attemptId, internalUserId);
    const outcome = classifyLushaRunOutcome(result);

    return {
      success: outcome.success,
      status: result.status as RunLushaActionResult['status'],
      candidatesCreated: result.candidatesCreated,
      duplicatesSkipped: result.duplicatesSkipped ?? 0,
      rawResultsCount: result.rawResultsCount ?? 0,
      creditsUsed: result.creditsUsed,
      providerStatus: outcome.providerStatus,
      noReviewableContactsFound: result.candidatesCreated === 0,
      attemptId: resolved.attemptId,
      error: outcome.error,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Error ejecutando Lusha para la request';
    return { success: false, status: 'error', providerStatus: 'error', error: message };
  }
}
