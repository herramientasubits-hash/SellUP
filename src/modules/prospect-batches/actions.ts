'use server';

import { structuredApprovalBlock } from './structured-approval-gate';
import { listAssignableUsers, loadAssignmentActor, loadAssignmentTarget } from '@/modules/assignment/assignment.server';
import {
  OUT_OF_SCOPE_MESSAGE,
  canActOnBatch,
  requireBatchInScope,
  requireCandidateInScope,
} from '@/modules/access/record-scope.server';
import { loadDirectoryUser, loadDirectoryUsers } from '@/modules/access/user-directory.server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { logProspectCandidateAudit } from './candidate-audit.server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createAdminClient, type SupabaseClient } from '@supabase/supabase-js';
import { formatInAppZone } from '@/lib/format-date';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { randomUUID } from 'node:crypto';
import { isCurrentUserAdmin } from '@/modules/access/actions';
import {
  approvalDeniedMessage,
  checkCandidateApproval,
  checkCapability,
  findCandidatesNeedingAssignee,
  requireCandidateReviewer,
} from '@/modules/access/capabilities.server';
import { decideDuplicateRecheck, DUPLICATE_RECHECK_MESSAGES } from './duplicate-recheck';
import { evaluateConvertApproveEligibility, type ConvertApproveRejectReason } from '@/modules/prospect-review/approve-and-convert-eligibility';
import { evaluateApproveEligibility } from '@/modules/prospect-review/approve-eligibility';
import { evaluateDiscardEligibility } from '@/modules/prospect-review/discard-eligibility';
import { evaluateDuplicateEligibility } from '@/modules/prospect-review/duplicate-eligibility';
import { checkProviderQuotaAvailable } from '@/modules/budgets/budget-resolution';
import { runHubSpotPreCreateGuard, type HubSpotPreCreateGuardResult } from './hubspot-precreate-guard';
import { validateTaxIdentifier } from './tax-identifier-rules';
import { claimFreePoolCompanyForSeller, resolveLiveFreePoolApprovalLink, resolveLiveSellerHubSpotOwnerId } from './hubspot-free-pool-approval.server';
import { blocksHubSpotCreate } from './hubspot-free-pool-approval';
import { runProspectGenerationAgent } from '@/server/agents/prospect-generation';
import { runAgentSourceDiscoveryPreflight, type SourceDiscoveryPreflightResult } from '@/server/agents/prospecting-toolkit/source-discovery-preflight';
import { runIncrementalProspectingSearch } from '@/server/agents/prospecting-toolkit/incremental-search';
import {
  resolveCandidateRecordOriginForWriter,
  toCandidateRecordOriginColumns,
  toCandidateRecordOriginMetadata,
  CANDIDATE_RECORD_ORIGIN_METADATA_KEY,
} from '@/server/agents/prospecting-toolkit/candidate-record-origin';
import {
  isWriterPipelineCTAEnabled,
  buildIncrementalSearchInputFromCTAInput,
  buildWriterPipelineCTABatchMetadata,
} from '@/server/agents/prospecting-toolkit/prospect-cta-bridge';
import {
  isPostApprovalSourceEnrichmentEnabled,
  isCommercialScopeEnabled,
  isLegacyApolloProspectGenerationEnabled,
  isApolloCompanySearchEnabled,
} from '@/lib/feature-flags.server';
import {
  evaluateLegacyApolloPathGate,
  buildLegacyPathBlockedResult,
  logLegacyPathBlocked,
  type LegacyPathBlockedReason,
} from './legacy-apollo-path-gate';
import { resolveCommercialScope } from '@/modules/access/commercial-scope';
import { triggerPostApprovalEnrichment } from '@/server/prospect-batches/post-approval-enrichment-trigger';
import { mergePeruSunatMetadataIntoAccountMetadata } from '@/server/prospect-batches/peru-sunat-metadata-merge';
import { testHubSpotConnection } from '@/server/services/hubspot-connection';
import { detectCandidateDuplicates } from '@/server/prospect-batches/duplicate-detection';
import { lookupTaxIdentifierForCandidate, type TaxIdentifierLookupMetadata } from '@/server/prospect-batches/tax-identifier-lookup';
import {
  findExistingAccountForCandidate,
  sanitizeHubSpotErrorMessage,
  isCandidateAlreadyConverted,
  applyOptimisticCandidateConversionUpdate,
  claimCandidateApprovalLock,
  releaseCandidateApprovalLock,
  buildApprovalOrphanRecord,
  stripApprovalLock,
  resolveApprovalHubSpotLinkTarget,
  resolveExistingAccountOwnerConflict,
  isDuplicateCheckStale,
  withoutStaleDuplicateEvidence,
  type ExistingAccountMatchBy,
} from './approval-idempotency';
import {
  resolveCandidateAccountLinkedInUrl,
  insertAccountWithLinkedInFallback,
} from './account-linkedin';

// Q3F-5BB.7E — fields read from the account row returned by the conversion
// insert. The Supabase client is untyped, so we annotate the returned row.
type ConvertedAccountRow = {
  id: string;
  name: string;
  legal_name: string | null;
  website: string | null;
  domain: string | null;
  country: string | null;
  country_code: string | null;
  city: string | null;
  region: string | null;
  company_size: string | null;
  tax_identifier: string | null;
};
import {
  computeBatchCandidateCounts,
  computeCountsByBatch,
  EMPTY_BATCH_CANDIDATE_COUNTS,
  type BatchCandidateCountRow,
} from '@/server/prospect-batches/batch-candidate-counts';
import { DURABLE_PROSPECT_CANDIDATE_STATUSES } from '@/server/prospect-batches/batch-durable-candidates';
import { checkIsColombiaProviderConfigured } from '@/server/prospect-batches/tax-identifier-providers/colombia';
import {
  applyAutoEnrichmentBatchCap,
  evaluateAutoEnrichmentEligibility,
} from '@/server/prospect-batches/candidate-enrichment-eligibility';
import { AUTO_ENRICH_CONFIG } from '@/modules/prospect-batches/auto-enrich-config';
import {
  IMPORT_VALIDATION_CONCURRENCY,
  memoizeAsync,
  orderByIds,
  runBoundedWithDeadline,
} from './import-validation-scheduler';
import {
  IMPORT_ADMISSION_METADATA_KEY,
  resolveImportExistingCompanyDuplicate,
} from '@/server/prospect-batches/import-identity-admission';
import {
  createHubSpotCompany,
  searchHubSpotCompaniesBeforeCreate,
  type CreateHubSpotCompanySentAudit,
  type CreateHubSpotCompanyResult,
} from '@/server/integrations/hubspot-company-create';
import { completeConvertedAccount } from '@/modules/accounts/complete-converted-account.server';
import {
  buildCandidateOwnershipOrClause,
  intersectOptionalUserIds,
  presentCandidateResponsible,
  resolveCandidateResponsibleId,
  resolveConversionOwnerUserId,
} from '@/modules/assignment/assignment-core';
import { hasCandidateAssignmentColumn } from '@/modules/assignment/assignment.server';
import { isBatchInScope } from '@/modules/prospect-discards/batch-in-scope.server';
import { resolveApprovalAccountOwner } from './approval-hubspot-owner-guard.server';
import { requireOwnerForCreate } from '@/lib/ownership/resolve-owner-for-create';
import {
  APPROVE_BLOCK_MESSAGES,
  isStructuredCandidate,
  type ProspectBatch,
  type ProspectBatchWithMeta,
  type ProspectCandidate,
  type ProspectCandidateWithReviewer,
  type CandidateResponsible,
  type ProspectCandidateAudit,
  type BatchesSummary,
  type BatchDetailSummary,
  type CreateBatchInput,
  type UpdateBatchInput,
  type CreateCandidateInput,
  type UpdateCandidateInput,
  type MarkDuplicateInput,
  type InternalUserOption,
  type BatchStatus,
  type DuplicateStatus,
} from './types';

// ── HubSpot sync types ─────────────────────────────────────────

export type HubSpotSyncStatus =
  | 'skipped_flag_off'
  | 'skipped_no_connection'
  | 'skipped_missing_write_scope'
  | 'skipped_rollback'
  | 'blocked_duplicate'
  | 'blocked_inactive_or_liquidation'
  | 'failed_lookup'
  | 'failed_create'
  | 'synced';

export interface HubSpotSyncResult {
  attempted: boolean;
  status: HubSpotSyncStatus;
  hubspotCompanyId?: string;
  message?: string;
  sentPropertyKeys?: string[];
  sentPropertiesAudit?: CreateHubSpotCompanySentAudit | null;
  skippedProperties?: string[];
  ownerMappingStatus?: 'mapped' | 'skipped_missing_mapping' | 'skipped';
  owner_assigned?: boolean;
  owner_id?: string;
  owner_email?: string;
  account_executive_assigned?: boolean;
  account_executive_property?: string;
  account_executive_value?: string;
  properties_sent?: Record<string, string>;
  properties_skipped?: string[];
  warnings?: string[];
}

// ── Auth helpers ──────────────────────────────────────────────

export async function requireActiveUser(): Promise<{ internalUserId: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    if (process.env.NODE_ENV === 'development') {
      const { data: internalUser } = await supabase
        .from('internal_users')
        .select('id')
        .eq('access_status', 'active')
        .limit(1)
        .single();
      if (internalUser) return { internalUserId: internalUser.id };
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
      const { data: fallbackUser } = await supabase
        .from('internal_users')
        .select('id')
        .eq('access_status', 'active')
        .limit(1)
        .single();
      if (fallbackUser) return { internalUserId: fallbackUser.id };
    }
    redirect('/login');
  }
  return { internalUserId: internalUser.id };
}

// Respeta «Ver como…»: mientras se prueba otro rol, no es administrador.
async function requireAdmin(): Promise<{ internalUserId: string }> {
  const { internalUserId } = await requireActiveUser();
  if (!(await isCurrentUserAdmin().catch(() => false))) {
    throw new Error('Acceso restringido: se requiere rol admin');
  }
  return { internalUserId };
}

/**
 * A1-LEGACY-PATH-FENCE-1 — non-throwing admin probe for the legacy capability
 * gate.
 *
 * `requireAdmin` above redirects or throws, which is right for admin screens but
 * wrong here: the legacy gate must return a typed blocked result so the caller
 * can render a safe state, and it must never surface an authorization detail to
 * the client. Returns a boolean only — never the role, never the user id.
 */
async function resolveIsAdminForLegacyGate(): Promise<boolean> {
  // Respeta «Ver como…» (isCurrentUserAdmin). Fail-closed: si no se puede leer, no es admin.
  return isCurrentUserAdmin().catch(() => false);
}

/**
 * AGENT1-AUDIT-WS4 — puerta admin de `convertCandidateToAccount` (sin llamadores
 * en la UI). Aprobar, descartar y marcar duplicado ya no la usan: deciden con
 * `requireCandidateReviewer` (admin, Growth o el dueño de la candidata).
 *
 * Historia: era la puerta DENTRO de las acciones canónicas de revisión
 * (aprobar, descartar, marcar duplicado). Antes sólo pedían `requireActiveUser`
 * y, al ser server actions importadas desde un componente cliente, cualquier
 * usuario activo podía invocarlas saltándose los envoltorios seguros de
 * Prospectos. Misma comprobación que esos envoltorios (`isCurrentUserAdmin`).
 * Un admin ve todo el alcance comercial, así que esto también cubre el alcance.
 */
async function requireReviewAdmin(): Promise<void> {
  const isAdmin = await isCurrentUserAdmin().catch(() => false);
  if (!isAdmin) throw new Error('Acceso restringido: se requiere rol admin');
}

/**
 * AGENT1-AUDIT-WS4 — ¿quiénes de estas personas siguen activas? Para no crear la
 * empresa a nombre de alguien dado de baja. `undefined` si no se pudo leer: en
 * ese caso se aplica la regla de siempre (una caída de lectura no debe cambiar
 * el responsable ni frenar la aprobación).
 */
async function loadActiveUserPredicate(
  ids: Array<string | null | undefined>,
): Promise<((userId: string) => boolean) | undefined> {
  const unique = [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))];
  if (unique.length === 0) return undefined;
  try {
    const { data, error } = await getHubSpotAdminClient()
      .from('internal_users')
      .select('id')
      .in('id', unique)
      .eq('access_status', 'active');
    if (error || !Array.isArray(data)) {
      console.error('[approval] no se pudo leer quién está activo:', error?.message ?? 'sin datos');
      return undefined;
    }
    const active = new Set(data.map((row) => String((row as { id: string }).id)));
    return (userId) => active.has(userId);
  } catch (err) {
    console.error('[approval] no se pudo leer quién está activo:', err);
    return undefined;
  }
}

/** AGENT1-AUDIT-WS4 — la guarda única antes de crear en HubSpot, con la búsqueda real. */
function runApprovalHubSpotPreCreateGuard(input: Parameters<typeof runHubSpotPreCreateGuard>[0]) {
  return runHubSpotPreCreateGuard(input, {
    liveDuplicateCheck: (query) => searchHubSpotCompaniesBeforeCreate(query),
  });
}

// ── Utilidades ────────────────────────────────────────────────

function normalizeName(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractDomain(website: string): string | null {
  try {
    const url = website.startsWith('http') ? website : `https://${website}`;
    const { hostname } = new URL(url);
    return hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

// ── Auditoría ─────────────────────────────────────────────────

// La auditoría vive en `candidate-audit.server.ts`: exportada desde este
// archivo 'use server' sería una acción invocable por el cliente con cualquier
// actor (permisos 13-11).

// ── Summaries ─────────────────────────────────────────────────

// ── Conteo honesto de candidatos por lote (CUT4-A1) ───────────────────────────
//
// La verdad de EXISTENCIA de un lote es el contrato durable de CUT-1, no el
// clasificador de calidad de UI `isUsefulReviewCandidate`. Un candidato CO sin
// NIT persistido por Apollo/Lusha/web_ai es una fila real: puede seguir siendo
// «no útil» para la tabla accionable heredada, pero no puede valer CERO en el
// conteo del lote (Gate 0 midió 100 candidatos en 24 lotes contados como 0).
//
// Semántica de conteo, no «longitud de lo que PostgREST devolvió»: se filtra
// por estados durables en el servidor y se pagina hasta agotar el conjunto, de
// modo que un `max-rows` del backend no pueda truncar el total en silencio.

const CANDIDATE_COUNT_COLUMNS = 'batch_id, status, duplicate_status';
const CANDIDATE_COUNT_PAGE_SIZE = 1000;
/** Tope de seguridad: 100 páginas. Alcanzarlo es un error, nunca un truncado mudo. */
const CANDIDATE_COUNT_MAX_PAGES = 100;

type CandidateCountRow = BatchCandidateCountRow & { batch_id?: string | null };

async function fetchDurableCandidateCountRows(
  filter: { batchId: string } | { batchIds: string[] },
  /** Sólo las candidatas asignadas a estas personas (la parte de una búsqueda que le tocó a alguien). */
  assignedTo?: readonly string[],
): Promise<CandidateCountRow[]> {
  if ('batchIds' in filter && filter.batchIds.length === 0) return [];
  if (assignedTo && assignedTo.length === 0) return [];

  const supabase = await createClient();
  const rows: CandidateCountRow[] = [];
  let from = 0;

  for (let page = 0; page < CANDIDATE_COUNT_MAX_PAGES; page++) {
    let query = supabase
      .from('prospect_candidates')
      .select(CANDIDATE_COUNT_COLUMNS)
      .in('status', [...DURABLE_PROSPECT_CANDIDATE_STATUSES]);

    query =
      'batchId' in filter
        ? query.eq('batch_id', filter.batchId)
        : query.in('batch_id', filter.batchIds);
    if (assignedTo) query = query.in('assigned_to', [...assignedTo]);

    const { data, error } = await query
      .order('id', { ascending: true })
      .range(from, from + CANDIDATE_COUNT_PAGE_SIZE - 1);

    if (error) throw new Error(`Error al contar candidatos del lote: ${error.message}`);

    const pageRows = (data ?? []) as CandidateCountRow[];
    // Una página vacía es el ÚNICO fin de conjunto fiable: si el backend
    // recorta la ventana (`max-rows` por debajo del tamaño pedido), parar en
    // «devolvió menos de lo que pedí» truncaría el conteo en la primera página.
    if (pageRows.length === 0) return rows;
    rows.push(...pageRows);
    from += pageRows.length;
  }

  throw new Error(
    `Conteo de candidatos abortado: más de ${CANDIDATE_COUNT_MAX_PAGES * CANDIDATE_COUNT_PAGE_SIZE} filas`,
  );
}

export async function getProspectBatchesSummary(): Promise<BatchesSummary> {
  await requireActiveUser();
  const supabase = await createClient();

  // Alcance comercial: sólo los lotes al alcance del usuario (null = todos).
  const allowedBatchIds = await resolveAllowedBatchIds();
  if (allowedBatchIds !== null && allowedBatchIds.length === 0) {
    return { total: 0, ready_for_review: 0, in_review: 0, completed: 0, total_approved_candidates: 0 };
  }

  let batchesQuery = supabase
    .from('prospect_batches')
    .select('status, metadata')
    .is('archived_at', null);
  if (allowedBatchIds !== null) batchesQuery = batchesQuery.in('id', allowedBatchIds);
  const { data: batches } = await batchesQuery;

  // CUT4-A1: total persistido, con semántica de conteo exacta. Antes se traía la
  // tabla entera y se filtraba por calidad de UI, así que un aprobado CO sin NIT
  // desaparecía de un total que dice contar aprobados.
  let approvedQuery = supabase
    .from('prospect_candidates')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'approved');
  if (allowedBatchIds !== null) approvedQuery = approvedQuery.in('batch_id', allowedBatchIds);
  const { count: approvedCount } = await approvedQuery;

  const list = batches ?? [];

  return {
    total: list.length,
    ready_for_review: list.filter((b) => {
      const meta = b.metadata as Record<string, unknown> | null;
      return b.status === 'ready_for_review' && meta?.review_ready !== false;
    }).length,
    in_review: list.filter((b) => b.status === 'in_review').length,
    completed: list.filter((b) => b.status === 'completed').length,
    total_approved_candidates: typeof approvedCount === 'number' ? approvedCount : 0,
  };
}

// ── Listado de lotes ──────────────────────────────────────────

export async function getProspectBatchesList(): Promise<ProspectBatchWithMeta[]> {
  await requireActiveUser();
  const supabase = await createClient();

  // Alcance comercial: sólo los lotes al alcance del usuario (null = todos).
  const allowedBatchIds = await resolveAllowedBatchIds();
  if (allowedBatchIds !== null && allowedBatchIds.length === 0) return [];

  let batchesQuery = supabase
    .from('prospect_batches')
    .select('*')
    .is('archived_at', null);
  if (allowedBatchIds !== null) batchesQuery = batchesQuery.in('id', allowedBatchIds);
  const { data: batches, error } = await batchesQuery.order('created_at', { ascending: false });

  if (error) throw new Error(`Error al cargar lotes: ${error.message}`);
  if (!batches) return [];

  const batchIds = batches.map((b) => b.id);

  const countsByBatch = computeCountsByBatch(
    await fetchDurableCandidateCountRows({ batchIds }),
  );

  return (await attachBatchPeople(batches)).map((b) => {
    const counts = countsByBatch.get(b.id) ?? EMPTY_BATCH_CANDIDATE_COUNTS;

    return {
      ...b,
      total_candidates: counts.total,
      approved_count: counts.approved,
      discarded_count: counts.discarded,
      converted_count: counts.converted,
      needs_review_count: counts.needsReview,
      duplicate_count: counts.duplicates,
    } as ProspectBatchWithMeta;
  });
}

// ── Búsquedas de quien mira (Empresas › Búsquedas) ──────────────

/** Una búsqueda en «Búsquedas»: entera, o sólo la parte que le asignaron a quien mira. */
export type SearchForViewer = ProspectBatchWithMeta & {
  /** `full`: la lanzó o es responsable (él o su equipo). `assigned`: sólo le asignaron empresas de ella. */
  visibility: 'full' | 'assigned';
};

/**
 * Las búsquedas que ve cada persona (dueña 28-10), respetando los roles del alcance
 * comercial (cada uno lo suyo, el líder su equipo, Growth y admin todo):
 *  - las que lanzó o de las que es responsable → enteras;
 *  - las que no, pero de las que le asignaron empresas → sólo esa parte (las cifras
 *    cuentan únicamente las empresas asignadas).
 */
export async function getSearchesForViewer(): Promise<SearchForViewer[]> {
  await requireActiveUser();
  const supabase = await createClient();
  const scopeUserIds = await resolveCandidateScopeUserIds();

  const SELECT = '*';
  const withCounts = (
    batches: Array<Record<string, unknown> & { id: string }>,
    counts: Map<string, typeof EMPTY_BATCH_CANDIDATE_COUNTS>,
    visibility: SearchForViewer['visibility'],
  ): SearchForViewer[] =>
    batches.map((b) => {
      const c = counts.get(b.id) ?? EMPTY_BATCH_CANDIDATE_COUNTS;
      return {
        ...b,
        total_candidates: c.total,
        approved_count: c.approved,
        discarded_count: c.discarded,
        converted_count: c.converted,
        needs_review_count: c.needsReview,
        duplicate_count: c.duplicates,
        visibility,
      } as SearchForViewer;
    });

  // Sin restricción (admin, Growth, alcance apagado): todas, enteras.
  if (scopeUserIds === null) {
    const { data, error } = await supabase
      .from('prospect_batches')
      .select(SELECT)
      .is('archived_at', null)
      .order('created_at', { ascending: false });
    if (error) throw new Error(`Error al cargar las búsquedas: ${error.message}`);
    const batches = (data ?? []) as Array<Record<string, unknown> & { id: string }>;
    const counts = computeCountsByBatch(await fetchDurableCandidateCountRows({ batchIds: batches.map((b) => b.id) }));
    return withCounts(await attachBatchPeople(batches), counts, 'full');
  }
  if (scopeUserIds.length === 0) return [];

  // 1. Las que lanzó o de las que es responsable (él o su equipo): enteras.
  const ownerClause = BATCH_OWNER_COLUMNS.map((col) => `${col}.in.(${scopeUserIds.join(',')})`).join(',');
  const { data: ownedData, error: ownedError } = await supabase
    .from('prospect_batches')
    .select(SELECT)
    .is('archived_at', null)
    .or(ownerClause)
    .order('created_at', { ascending: false });
  if (ownedError) throw new Error(`Error al cargar las búsquedas: ${ownedError.message}`);
  const owned = (ownedData ?? []) as Array<Record<string, unknown> & { id: string }>;
  const ownedIds = new Set(owned.map((b) => b.id));

  // 2. Las de otros de las que le asignaron empresas: sólo esa parte.
  const assignedBatchIds = new Set<string>();
  for (let from = 0; ; from += CANDIDATE_COUNT_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('prospect_candidates')
      .select('batch_id')
      .in('assigned_to', scopeUserIds)
      .not('batch_id', 'is', null)
      .order('id', { ascending: true })
      .range(from, from + CANDIDATE_COUNT_PAGE_SIZE - 1);
    if (error) throw new Error(`Error al cargar las búsquedas asignadas: ${error.message}`);
    const rows = (data ?? []) as Array<{ batch_id: string | null }>;
    for (const row of rows) if (row.batch_id && !ownedIds.has(row.batch_id)) assignedBatchIds.add(row.batch_id);
    if (rows.length === 0 || from / CANDIDATE_COUNT_PAGE_SIZE >= CANDIDATE_COUNT_MAX_PAGES) break;
  }

  let assigned: Array<Record<string, unknown> & { id: string }> = [];
  if (assignedBatchIds.size > 0) {
    const ids = [...assignedBatchIds];
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await supabase
        .from('prospect_batches')
        .select(SELECT)
        .is('archived_at', null)
        .in('id', ids.slice(i, i + 100));
      if (error) throw new Error(`Error al cargar las búsquedas asignadas: ${error.message}`);
      assigned = assigned.concat((data ?? []) as Array<Record<string, unknown> & { id: string }>);
    }
  }

  const [ownedCounts, assignedCounts] = await Promise.all([
    fetchDurableCandidateCountRows({ batchIds: [...ownedIds] }).then(computeCountsByBatch),
    fetchDurableCandidateCountRows({ batchIds: assigned.map((b) => b.id) }, scopeUserIds).then(computeCountsByBatch),
  ]);

  const [ownedWithPeople, assignedWithPeople] = await Promise.all([attachBatchPeople(owned), attachBatchPeople(assigned)]);
  return [
    ...withCounts(ownedWithPeople, ownedCounts, 'full'),
    ...withCounts(assignedWithPeople, assignedCounts, 'assigned'),
  ].sort(
    (a, b) => String(b.created_at).localeCompare(String(a.created_at)),
  );
}

// ── Commercial scope ──────────────────────────────────────────
//
// prospect_candidates has no direct owner column. The only user attribution is
// indirect, via batch_id → prospect_batches.owner_id / created_by. So a
// non-admin's visible candidates are exactly those whose batch they (or someone
// in their scope) own or created. Candidates without a batch are therefore not
// visible to non-admins. This is reported as a model gap to reconcile (a direct
// created_by on prospect_candidates would let us scope candidates that live
// outside a batch). Gated behind ENABLE_COMMERCIAL_SCOPE.

const BATCH_OWNER_COLUMNS = ['owner_id', 'created_by'] as const;

/**
 * Dueño y creador de cada búsqueda, por el directorio (cliente de servicio): la
 * RLS de `internal_users` no deja a un no-admin leer a otra persona y el embed
 * volvía vacío. Misma forma que el embed de antes (`owner`, `created_by_user`).
 * Las filas ya pasaron por el alcance.
 */
async function attachBatchPeople<T extends object>(
  batches: T[],
): Promise<Array<T & Pick<ProspectBatchWithMeta, 'owner' | 'created_by_user'>>> {
  const idOf = (value: unknown) => (typeof value === 'string' && value.length > 0 ? value : null);
  const ids = (b: T) => {
    const row = b as { owner_id?: unknown; created_by?: unknown };
    return { ownerId: idOf(row.owner_id), creatorId: idOf(row.created_by) };
  };
  const people = await loadDirectoryUsers(batches.flatMap((b) => Object.values(ids(b))));
  return batches.map((b) => {
    const { ownerId, creatorId } = ids(b);
    const owner = ownerId ? people.get(ownerId) : undefined;
    const creator = creatorId ? people.get(creatorId) : undefined;
    return {
      ...b,
      owner: owner ? { id: owner.id, full_name: owner.fullName, email: owner.email ?? '' } : null,
      created_by_user: creator ? { id: creator.id, full_name: creator.fullName } : null,
    };
  });
}

/**
 * ¿Tiene el alcance de quien mira candidatas ASIGNADAS en esta búsqueda ajena?
 * Es la búsqueda «Sólo las que te asignaron» de Búsquedas: se abre, pero sólo con
 * esa parte (misma regla que `canActOnCandidate`).
 */
async function hasAssignedCandidatesInBatch(batchId: string, scopeUserIds: readonly string[]): Promise<boolean> {
  if (scopeUserIds.length === 0) return false;
  const { data, error } = await createSupabaseAdminClient()
    .from('prospect_candidates')
    .select('id')
    .eq('batch_id', batchId)
    .in('assigned_to', [...scopeUserIds])
    .limit(1);
  if (error) {
    console.error('[prospect-batches] no se pudo leer la parte asignada de la búsqueda:', error.message);
    return false;
  }
  return (data ?? []).length > 0;
}

/**
 * Resolve the prospect_batches.ids whose candidates the current user may see.
 *  - `null` → no constraint (scope flag off, or admin / view-all).
 *  - `[]`   → nothing visible.
 *  - `[ids]`→ restrict candidates to these batch ids.
 *
 * Exported (AGENT1-DISCARDED-PROSPECTS-REVIEW-1) so `prospect-discards`
 * queries can apply the exact same commercial-scope filter over
 * `prospect_discarded_dispositions`, which is scoped via its `batch_id` the
 * same way `prospect_candidates` is — no second scope implementation.
 */
export async function resolveAllowedBatchIds(): Promise<string[] | null> {
  if (!isCommercialScopeEnabled()) return null;
  const scope = await resolveCommercialScope();
  if (!scope) return [];
  if (scope.canViewAll) return null;

  const allowed = scope.allowedUserIds;
  if (allowed.length === 0) return [];

  const supabase = await createClient();
  const orClause = BATCH_OWNER_COLUMNS.map(
    (col) => `${col}.in.(${allowed.join(',')})`,
  ).join(',');
  const { data } = await supabase
    .from('prospect_batches')
    .select('id')
    .or(orClause);
  return (data ?? []).map((b: { id: string }) => b.id as string);
}

/**
 * BULK-COMPANY-ASSIGNMENT-1 — personas cuyos prospectos ve el usuario actual,
 * para el alcance por responsable (asignado o dueño del lote).
 *  - `null` → sin restricción (alcance apagado, o admin).
 *  - `[]`   → nada visible.
 */
async function resolveCandidateScopeUserIds(): Promise<string[] | null> {
  if (!isCommercialScopeEnabled()) return null;
  const scope = await resolveCommercialScope();
  if (!scope) return [];
  if (scope.canViewAll) return null;
  return scope.allowedUserIds;
}

/**
 * Cláusula `.or()` del alcance por responsable (asignado o dueño del lote), compartida por el
 * listado de Prospectos y sus KPIs para que los números cuadren con la lista.
 *  - `null`  → sin restricción.
 *  - `''`    → nada visible (el llamador corta sin consultar).
 *  - `'...'` → la cláusula a aplicar.
 */
async function resolveCandidateOwnershipClause(
  supabase: Awaited<ReturnType<typeof createClient>>,
  ownerUserIds?: string[] | null,
): Promise<string | null> {
  const userIds = intersectOptionalUserIds(
    await resolveCandidateScopeUserIds(),
    ownerUserIds && ownerUserIds.length > 0 ? ownerUserIds : null,
  );
  if (userIds === null) return null;
  if (userIds.length === 0) return '';
  const orClause = BATCH_OWNER_COLUMNS.map((col) => `${col}.in.(${userIds.join(',')})`).join(',');
  const { data: ownedBatches } = await supabase.from('prospect_batches').select('id').or(orClause);
  return buildCandidateOwnershipOrClause(
    userIds,
    (ownedBatches ?? []).map((b: { id: string }) => b.id),
  );
}

// ── Detalle de lote ───────────────────────────────────────────

export async function getProspectBatchById(id: string): Promise<ProspectBatchWithMeta | null> {
  await requireActiveUser();
  const supabase = await createClient();

  const { data: batch, error } = await supabase
    .from('prospect_batches')
    .select('*')
    .eq('id', id)
    .single();

  if (error || !batch) return null;

  // Scope guard: a non-admin must not open a batch (or its candidates via a
  // ?sourceId= deep link) outside their allowed owner/creator set — salvo que le
  // hayan asignado empresas de ella («Sólo las que te asignaron»): entonces se
  // abre y las cifras cuentan sólo esa parte.
  let assignedOnlyTo: string[] | undefined;
  if (isCommercialScopeEnabled()) {
    const scope = await resolveCommercialScope();
    if (!scope) return null;
    if (!scope.canViewAll) {
      const allowed = new Set(scope.allowedUserIds);
      const ownerInScope = batch.owner_id != null && allowed.has(batch.owner_id);
      const creatorInScope =
        batch.created_by != null && allowed.has(batch.created_by);
      if (!ownerInScope && !creatorInScope) {
        if (!(await hasAssignedCandidatesInBatch(id, scope.allowedUserIds))) return null;
        assignedOnlyTo = [...scope.allowedUserIds];
      }
    }
  }

  const counts = computeBatchCandidateCounts(
    await fetchDurableCandidateCountRows({ batchId: id }, assignedOnlyTo),
  );
  const [withPeople] = await attachBatchPeople([batch]);

  return {
    ...withPeople,
    total_candidates: counts.total,
    approved_count: counts.approved,
    discarded_count: counts.discarded,
    converted_count: counts.converted,
    needs_review_count: counts.needsReview,
    duplicate_count: counts.duplicates,
  } as ProspectBatchWithMeta;
}

export async function getBatchDetailSummary(batchId: string): Promise<BatchDetailSummary> {
  await requireActiveUser();
  // Alcance comercial: un lote ajeno se cuenta como vacío.
  if (!(await isBatchInScope(batchId))) {
    return { total_candidates: 0, needs_review: 0, approved: 0, discarded: 0, converted: 0, duplicates: 0 };
  }

  const counts = computeBatchCandidateCounts(
    await fetchDurableCandidateCountRows({ batchId }),
  );

  return {
    total_candidates: counts.total,
    needs_review: counts.needsReview,
    approved: counts.approved,
    discarded: counts.discarded,
    converted: counts.converted,
    duplicates: counts.duplicates,
  };
}

// ── CRUD lotes ────────────────────────────────────────────────

const MVP_MAX_CANDIDATES = 25;

export async function createProspectBatch(input: CreateBatchInput): Promise<ProspectBatch> {
  const { internalUserId } = await requireActiveUser();
  // Un responsable elegido que no es quien crea pasa por la regla de «Asignar a…»
  // (vendedor: sólo a sí mismo; la persona tiene que estar activa).
  if (input.owner_id && input.owner_id !== internalUserId) {
    const actor = await loadAssignmentActor();
    const check = actor ? await loadAssignmentTarget(actor, input.owner_id) : null;
    if (!check?.ok) throw new Error(check?.error ?? 'Tu sesión no está activa. Vuelve a entrar.');
  }
  const supabase = await createClient();

  if (input.target_count !== undefined && input.target_count > MVP_MAX_CANDIDATES) {
    throw new Error(`El máximo permitido en el MVP es ${MVP_MAX_CANDIDATES} empresas candidatas por lote`);
  }

  const { data, error } = await supabase
    .from('prospect_batches')
    .insert({
      name: input.name,
      description: input.description ?? null,
      country: input.country ?? null,
      country_code: input.country_code ?? null,
      industry: input.industry ?? null,
      target_count: input.target_count ?? null,
      search_depth: input.search_depth ?? 'standard',
      status: 'draft',
      source: 'manual',
      owner_id: requireOwnerForCreate(
        { chosenOwnerId: input.owner_id, actorUserId: internalUserId },
        'el lote',
      ),
      created_by: internalUserId,
    })
    .select()
    .single();

  if (error || !data) throw new Error(`Error al crear lote: ${error?.message}`);

  await logProspectCandidateAudit({
    batchId: data.id,
    actorUserId: internalUserId,
    actionType: 'batch_created',
    details: { name: data.name, source: data.source },
  });

  revalidatePath('/prospect-batches');
  return data as ProspectBatch;
}

export async function updateProspectBatch(
  id: string,
  input: UpdateBatchInput
): Promise<ProspectBatch> {
  const { internalUserId } = await requireActiveUser();
  await requireBatchInScope(id);
  const supabase = await createClient();

  if (input.target_count !== undefined && input.target_count > MVP_MAX_CANDIDATES) {
    throw new Error(`El máximo permitido en el MVP es ${MVP_MAX_CANDIDATES} empresas candidatas por lote`);
  }

  const { data: existing } = await supabase
    .from('prospect_batches')
    .select('status')
    .eq('id', id)
    .single();

  const { data, error } = await supabase
    .from('prospect_batches')
    .update({
      ...input,
      ...(input.status && existing?.status !== input.status
        ? { completed_at: input.status === 'completed' ? new Date().toISOString() : null }
        : {}),
    })
    .eq('id', id)
    .select()
    .single();

  if (error || !data) throw new Error(`Error al actualizar lote: ${error?.message}`);

  const auditAction =
    input.status && input.status !== existing?.status
      ? 'batch_status_changed'
      : 'batch_updated';

  await logProspectCandidateAudit({
    batchId: id,
    actorUserId: internalUserId,
    actionType: auditAction,
    details: input.status
      ? { from_status: existing?.status, to_status: input.status }
      : { updated_fields: Object.keys(input) },
  });

  revalidatePath('/prospect-batches');
  revalidatePath(`/prospect-batches/${id}`);
  return data as ProspectBatch;
}

export async function archiveProspectBatch(id: string): Promise<void> {
  const { internalUserId } = await requireAdmin();
  const supabase = await createClient();

  const { error } = await supabase
    .from('prospect_batches')
    .update({ archived_at: new Date().toISOString(), archived_by: internalUserId })
    .eq('id', id);

  if (error) throw new Error(`Error al archivar lote: ${error.message}`);

  await logProspectCandidateAudit({
    batchId: id,
    actorUserId: internalUserId,
    actionType: 'batch_updated',
    details: { action: 'archived' },
  });

  revalidatePath('/prospect-batches');
}

// ── Candidatos ────────────────────────────────────────────────

/**
 * AGENT1-CUT4-C — las filas que la ficha del lote MUESTRA.
 *
 * Antes devolvía lo que PostgREST quisiera darle en una sola ventana y la
 * página recortaba después con `isUsefulReviewCandidate`, un clasificador de
 * CALIDAD DE UI: un candidato CO sin `tax_identifier` existía, contaba y
 * bloqueaba identidad, pero no se veía. Dos verdades sobre el mismo lote.
 *
 * Ahora la pertenencia sale del MISMO contrato durable del que ya salían los
 * conteos (`DURABLE_PROSPECT_CANDIDATE_STATUSES`, CUT-1) y se pagina hasta
 * agotar el conjunto, con la misma disciplina que
 * `fetchDurableCandidateCountRows`: una página vacía es el único fin de
 * conjunto fiable, porque parar en «me devolvió menos de lo que pedí» trunca en
 * silencio si el backend recorta la ventana. Conteo y filas comparten origen,
 * así que no pueden discrepar.
 *
 * Este helper NO decide accionabilidad: eso lo hace la política de Prospectos
 * reutilizada en la fila y revalidada en el servidor.
 */
const BATCH_CANDIDATE_PAGE_SIZE = 1000;

/**
 * Quién revisó cada candidata, por el directorio (cliente de servicio), con la
 * forma del embed de antes (`reviewer: { id, full_name, email }`).
 */
async function attachCandidateReviewers<T extends { reviewed_by?: string | null }>(
  candidates: T[],
): Promise<Array<T & { reviewer: ProspectCandidateWithReviewer['reviewer'] }>> {
  const people = await loadDirectoryUsers(candidates.map((c) => c.reviewed_by ?? null));
  return candidates.map((c) => {
    const reviewer = c.reviewed_by ? people.get(c.reviewed_by) : undefined;
    return { ...c, reviewer: reviewer ? { id: reviewer.id, full_name: reviewer.fullName, email: reviewer.email ?? '' } : null };
  });
}
/** Tope de seguridad: alcanzarlo es un error, nunca un truncado mudo. */
const BATCH_CANDIDATE_MAX_PAGES = 100;

export async function getCandidatesByBatch(
  batchId: string
): Promise<ProspectCandidateWithReviewer[]> {
  await requireActiveUser();
  // Alcance comercial propio: no depende de que la página haya verificado antes el lote.
  // Búsqueda ajena con empresas asignadas a su alcance: sólo esas (misma regla que
  // `canActOnCandidate`); sin ninguna, nada.
  let assignedOnlyTo: string[] | null = null;
  if (!(await isBatchInScope(batchId))) {
    const scopeUserIds = await resolveCandidateScopeUserIds();
    if (!scopeUserIds || !(await hasAssignedCandidatesInBatch(batchId, scopeUserIds))) return [];
    assignedOnlyTo = scopeUserIds;
  }
  const supabase = await createClient();

  const rows: ProspectCandidateWithReviewer[] = [];
  let from = 0;
  // Qué candidatas no se pueden aprobar todavía por falta de responsable (lote de Growth
  // sin asignar). Si no se puede leer, no se marca nada: el servidor lo exige al aprobar.
  const batchOwner = await (async () => {
    try {
      const { data } = await supabase.from('prospect_batches').select('owner_id, created_by').eq('id', batchId).maybeSingle();
      return data as { owner_id?: string | null; created_by?: string | null } | null;
    } catch {
      return null;
    }
  })();
  const withAssigneeFlag = async (candidates: ProspectCandidateWithReviewer[]) => {
    if (!batchOwner) return candidates;
    const needing = await findCandidatesNeedingAssignee(
      candidates.map((candidate) => ({
        id: candidate.id,
        status: candidate.status,
        assignedTo: candidate.assigned_to ?? null,
        batchOwnerId: batchOwner.owner_id ?? null,
        batchCreatedBy: batchOwner.created_by ?? null,
      })),
    );
    return candidates.map((candidate) => ({ ...candidate, needs_assignee: needing.has(candidate.id) }));
  };

  for (let page = 0; page < BATCH_CANDIDATE_MAX_PAGES; page++) {
    let pageQuery = supabase
      .from('prospect_candidates')
      .select('*')
      .eq('batch_id', batchId)
      .in('status', [...DURABLE_PROSPECT_CANDIDATE_STATUSES]);
    if (assignedOnlyTo) pageQuery = pageQuery.in('assigned_to', assignedOnlyTo);
    const { data, error } = await pageQuery
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + BATCH_CANDIDATE_PAGE_SIZE - 1);

    if (error) throw new Error(`Error al cargar candidatos: ${error.message}`);

    const pageRows = await attachCandidateReviewers((data ?? []) as Array<Omit<ProspectCandidateWithReviewer, 'reviewer'>>);
    if (pageRows.length === 0) return rows;
    rows.push(...(await withAssigneeFlag(pageRows)));
    from += pageRows.length;
  }

  throw new Error(
    `Carga de candidatos abortada: más de ${BATCH_CANDIDATE_MAX_PAGES * BATCH_CANDIDATE_PAGE_SIZE} filas`,
  );
}

/**
 * AGENT1-CUT4-B2-CORRECTION-1 § 2 — el contexto MÍNIMO que el clasificador
 * canónico necesita para decidir la procedencia de una fila que cuelga de un
 * lote. Viaja con el lote ADOPTADO; no es una segunda lectura ni una segunda
 * política de selección.
 *
 * No se exporta a propósito: este archivo es `'use server'` y sus exports son
 * la superficie de acciones del servidor.
 */
type AdoptedBatchProvenance = {
  id: string;
  source: string | null;
  name: string | null;
  metadata: Record<string, unknown> | null;
};

/**
 * Proyecta la fila del lote adoptado a su contexto de procedencia. No clasifica
 * nada: sólo normaliza ausencias a `null` para que la decisión siga siendo del
 * clasificador canónico y de nadie más.
 */
function toAdoptedBatchProvenance(row: {
  id: string;
  source?: string | null;
  name?: string | null;
  metadata?: Record<string, unknown> | null;
}): AdoptedBatchProvenance {
  return {
    id: row.id,
    source: row.source ?? null,
    name: row.name ?? null,
    metadata: row.metadata ?? null,
  };
}

export async function createProspectCandidate(
  input: CreateCandidateInput
): Promise<ProspectCandidate> {
  const { internalUserId } = await requireActiveUser();
  if (input.batch_id) await requireBatchInScope(input.batch_id);
  const supabase = await createClient();

  const domain = input.website ? extractDomain(input.website) : null;
  const normalizedName = normalizeName(input.name);

  // Validate tax identifier server-side
  if (input.tax_identifier && input.tax_identifier.trim().length > 0) {
    const validation = validateTaxIdentifier(input.tax_identifier, input.country_code);
    if (!validation.valid) {
      throw new Error(validation.error);
    }
    input.tax_identifier = validation.normalized;
  }

  // ── AGENT1-CUT4-B2-CORRECTION-1 § 2/§ 3 — el lote ADOPTADO trae su procedencia
  //
  // El defecto que cierra: este writer insertaba `status='needs_review'` sin
  // tocar `record_origin`, así que la columna quedaba en NULL por OMISIÓN. Pero
  // arreglarlo mirando SÓLO los campos del candidato sería peor que el defecto:
  // `source_primary='manual'` + `status='needs_review'` cae en la regla de
  // estado limpio (R7) y ascendería a `production` CUALQUIER creación manual —
  // incluida una que adopte un lote de smoke, de QA o de una corrida que nunca
  // se ejecutó. Eso es una PROMOCIÓN FALSA.
  //
  // La procedencia de una fila manual no la decide la fila: la decide la corrida
  // de la que cuelga. Por eso entra en la decisión el lote REALMENTE adoptado.
  //
  // § 2 — la adopción EXISTENTE devuelve ahora ese contexto: es el MISMO lote que
  // el writer ya decidió adoptar el que transporta su procedencia. No se añade
  // una segunda lectura, no cambia qué lote gana, no cambia el fallback.
  let adoptedBatch: AdoptedBatchProvenance;

  if (!input.batch_id) {
    adoptedBatch = await getOrCreateTechnicalManualBatch(internalUserId);
  } else {
    // El lote lo eligió el llamador: aquí NO hay una selección previa de la que
    // colgarse, así que su procedencia hay que leerla. Ésta es la única lectura,
    // y sólo existe en la rama donde no había ninguna.
    const { data: callerBatchRow, error: callerBatchError } = await supabase
      .from('prospect_batches')
      .select('id, source, name, metadata')
      .eq('id', input.batch_id)
      .maybeSingle();

    // ── § 3 — fail-closed REAL: sin procedencia no hay fila ───────────────────
    //
    // Que la lectura falle es ausencia de evidencia, no evidencia de una corrida
    // limpia. Antes esto suprimía la afirmación de producción y persistía igual,
    // con `record_origin` sin resolver — es decir, conservaba una variante del
    // MISMO defecto que este corte cierra: una fila nacida sin procedencia.
    //
    // No hay tercera salida honesta. Persistir con la columna vacía reproduce el
    // defecto; escribir `production` sería una promoción falsa; inventar
    // `unknown` por nuestra cuenta o marcar la metadata sería crear una
    // clasificación LOCAL fuera de la autoridad canónica. Así que no se
    // persiste: se falla antes de la puerta de persistencia, con CERO inserts.
    if (callerBatchError) {
      console.error(
        '[createProspectCandidate] no se pudo leer la procedencia del lote:',
        input.batch_id,
        callerBatchError.message,
      );
      throw new Error(
        'Error al crear candidato: no se pudo resolver la procedencia del lote indicado',
      );
    }

    if (!callerBatchRow) {
      console.error('[createProspectCandidate] lote no resoluble:', input.batch_id);
      throw new Error(
        'Error al crear candidato: el lote indicado no existe o no es accesible',
      );
    }

    const callerBatch = callerBatchRow as {
      id?: string | null;
      source?: string | null;
      name?: string | null;
      metadata?: Record<string, unknown> | null;
    };

    if (!callerBatch.id) {
      console.error('[createProspectCandidate] lote sin identidad utilizable:', input.batch_id);
      throw new Error(
        'Error al crear candidato: el lote indicado no existe o no es accesible',
      );
    }

    adoptedBatch = {
      id: callerBatch.id,
      source: callerBatch.source ?? null,
      name: callerBatch.name ?? null,
      metadata: callerBatch.metadata ?? null,
    };
  }

  const batchId = adoptedBatch.id;

  // La metadata del candidato se construye ANTES de resolver la procedencia
  // (§ 4): el clasificador tiene que ver exactamente lo que se va a persistir.
  const candidateBaseMetadata: Record<string, unknown> = {};

  // ── § 4 — autoridad canónica ÚNICA ───────────────────────────────
  //
  // Llegados aquí el contexto del lote adoptado está resuelto, así que no queda
  // ninguna rama en la que el writer tenga que decidir por su cuenta. Se persiste
  // EXACTAMENTE lo que dictamine el clasificador — incluido `unknown` con
  // `matched_rule='unexecuted_or_unauthorized'` para los marcadores de ejecución
  // no ocurrida o no autorizada, que es su resultado real: el vocabulario no
  // tiene un valor `unexecuted` y este writer no lo inventa.
  const recordOriginResolution = resolveCandidateRecordOriginForWriter({
    // Esta acción no tiene modo seco: si llega hasta aquí, escribe.
    dryRun: false,
    candidate: {
      status: 'needs_review',
      source_primary: input.source_primary ?? 'manual',
      review_notes: input.review_notes ?? null,
      metadata: candidateBaseMetadata,
    },
    batch: {
      source: adoptedBatch.source,
      name: adoptedBatch.name,
      metadata: adoptedBatch.metadata,
    },
  });

  const recordOriginColumns = toCandidateRecordOriginColumns(recordOriginResolution);

  const { data, error } = await supabase
    .from('prospect_candidates')
    .insert({
      batch_id: batchId,
      name: input.name,
      legal_name: input.legal_name ?? null,
      normalized_name: normalizedName,
      website: input.website ?? null,
      domain: input.domain ?? domain,
      country: input.country ?? null,
      country_code: input.country_code ?? null,
      city: input.city ?? null,
      region: input.region ?? null,
      industry: input.industry ?? null,
      company_size: input.company_size ?? null,
      tax_identifier: input.tax_identifier ?? null,
      tax_identifier_type: input.tax_identifier_type ?? null,
      source_primary: input.source_primary ?? 'manual',
      status: 'needs_review',
      review_notes: input.review_notes ?? null,
      // § 7 — la procedencia viaja en el MISMO payload que ya persiste la fila.
      // Ni segundo INSERT, ni UPDATE posterior, ni parche: una sola puerta.
      ...recordOriginColumns,
      metadata: {
        ...candidateBaseMetadata,
        // § 4 — derivación auditable. ADITIVO: no pisa ninguna clave anterior.
        [CANDIDATE_RECORD_ORIGIN_METADATA_KEY]:
          toCandidateRecordOriginMetadata(recordOriginResolution),
      },
    })
    .select()
    .single();

  if (error || !data) throw new Error(`Error al crear candidato: ${error?.message}`);

  await logProspectCandidateAudit({
    batchId: batchId,
    candidateId: data.id,
    actorUserId: internalUserId,
    actionType: 'candidate_created',
    details: { name: data.name, source_primary: data.source_primary },
  });

  revalidatePath(`/prospect-batches/${batchId}`);
  revalidatePath('/prospects');
  return data as ProspectCandidate;
}

export async function updateProspectCandidate(
  id: string,
  input: UpdateCandidateInput
): Promise<ProspectCandidate> {
  const { internalUserId } = await requireActiveUser();
  await requireCandidateInScope(id);
  const supabase = await createClient();

  const { data: existing } = await supabase
    .from('prospect_candidates')
    .select('batch_id, name, country_code, tax_identifier')
    .eq('id', id)
    .single();

  const updates: Record<string, unknown> = { ...input };
  if (input.name) updates.normalized_name = normalizeName(input.name);
  if (input.website) updates.domain = extractDomain(input.website);

  const effectiveCountryCode = input.country_code ?? existing?.country_code;
  if (updates.tax_identifier && typeof updates.tax_identifier === 'string' && updates.tax_identifier.trim().length > 0) {
    const validation = validateTaxIdentifier(updates.tax_identifier, effectiveCountryCode);
    if (!validation.valid) {
      throw new Error(validation.error);
    }
    updates.tax_identifier = validation.normalized;
  }

  const { data, error } = await supabase
    .from('prospect_candidates')
    .update(updates)
    .eq('id', id)
    .select()
    .single();

  if (error || !data) {
    // AGENT1-AUDIT-WS4 — el detalle de PostgREST se queda en el log del servidor.
    console.error('[updateProspectCandidate] update falló:', error?.message ?? 'sin datos');
    throw new Error('No se pudo actualizar el candidato.');
  }

  if (existing) {
    await logProspectCandidateAudit({
      batchId: existing.batch_id,
      candidateId: id,
      actorUserId: internalUserId,
      actionType: 'candidate_updated',
      details: { updated_fields: Object.keys(input) },
    });
    revalidatePath(`/prospect-batches/${existing.batch_id}`);
  }

  return data as ProspectCandidate;
}

export async function approveCandidate(
  id: string,
  options: { confirmPossibleDuplicate?: boolean } = {},
): Promise<ProspectCandidate> {
  const { internalUserId } = await requireActiveUser();
  // Aprobar pide más que decidir: el dueño solo aprueba lo limpio (un posible
  // duplicado o una coincidencia con HubSpot la decide Growth).
  const approval = await checkCandidateApproval(id);
  if (!approval.ok) throw new Error(approvalDeniedMessage(approval) ?? 'No tienes permiso para aprobar esta candidata.');
  const supabase = await createClient();

  // ── Guardia server-side: rechaza si duplicate_status bloquea la aprobación ──
  const { data: current } = await supabase
    .from('prospect_candidates')
    .select('status, record_origin, duplicate_status, review_status, review_flags')
    .eq('id', id)
    .single();

  // AGENT1-AUDIT-WS4 — la MISMA política que el envoltorio de Prospectos, aquí
  // dentro: sólo `needs_review`, origen revisable y confirmación explícita de
  // posible duplicado. Antes cualquier status pasaba.
  const approveDecision = evaluateApproveEligibility(
    {
      status: (current?.status as string | null | undefined) ?? null,
      recordOrigin: (current?.record_origin as string | null | undefined) ?? null,
      duplicateStatus: (current?.duplicate_status as string | null | undefined) ?? null,
    },
    options,
  );
  if (approveDecision.decision !== 'approve') {
    throw new Error('Este candidato no se puede aprobar en su estado actual.');
  }

  if (current?.duplicate_status) {
    const blockMsg = APPROVE_BLOCK_MESSAGES[current.duplicate_status as DuplicateStatus];
    if (blockMsg) {
      throw new Error(blockMsg);
    }
  }

  // Candidatas de fuente pública: aprobar ES la revisión humana (sin «Marcar revisado»).
  const currentReviewStatus = (current as Record<string, unknown> | null)?.review_status as string | null | undefined;
  const structuredBlock = structuredApprovalBlock(
    currentReviewStatus,
    (current as Record<string, unknown> | null)?.review_flags as string[] | null | undefined,
  );
  if (structuredBlock) throw new Error(structuredBlock);
  // ── Fin guardia ───────────────────────────────────────────────────────────

  const approveUpdates: Record<string, unknown> = {
    status: 'approved',
    reviewed_by: internalUserId,
    reviewed_at: new Date().toISOString(),
  };
  // Sincronizar review_status para candidatos estructurados
  if (currentReviewStatus !== null && currentReviewStatus !== undefined) {
    approveUpdates.review_status = 'approved';
  }

  const { data, error } = await supabase
    .from('prospect_candidates')
    .update(approveUpdates)
    .eq('id', id)
    .eq('status', 'needs_review')
    .select()
    .single();

  if (error || !data) {
    console.error('[approveCandidate] update falló:', error?.message ?? 'sin datos');
    throw new Error('No se pudo aprobar el candidato.');
  }

  await logProspectCandidateAudit({
    batchId: data.batch_id,
    candidateId: id,
    actorUserId: internalUserId,
    actionType: 'candidate_approved',
    details: { candidate_name: data.name },
  });

  revalidatePath(`/prospect-batches/${data.batch_id}`);
  revalidatePath('/prospects');
  return data as ProspectCandidate;
}

export async function discardCandidate(id: string, reason?: string): Promise<ProspectCandidate> {
  const { internalUserId } = await requireActiveUser();
  await requireCandidateReviewer(id);
  const supabase = await createClient();

  const { data: currentForDiscard } = await supabase
    .from('prospect_candidates')
    .select('status, record_origin, review_status')
    .eq('id', id)
    .single();
  // AGENT1-AUDIT-WS4 — nunca se descarta lo ya convertido en empresa (ni lo que
  // no está pendiente): misma política que el envoltorio, aquí dentro.
  const discardDecision = evaluateDiscardEligibility({
    status: (currentForDiscard?.status as string | null | undefined) ?? null,
    recordOrigin: (currentForDiscard?.record_origin as string | null | undefined) ?? null,
  });
  if (discardDecision.decision !== 'discard') {
    throw new Error('Este candidato no se puede descartar en su estado actual.');
  }
  const currentDiscardReviewStatus = (currentForDiscard as Record<string, unknown> | null)?.review_status as string | null | undefined;

  const discardUpdates: Record<string, unknown> = {
    status: 'discarded',
    review_notes: reason ?? null,
    reviewed_by: internalUserId,
    reviewed_at: new Date().toISOString(),
  };
  if (currentDiscardReviewStatus !== null && currentDiscardReviewStatus !== undefined) {
    discardUpdates.review_status = 'rejected';
  }

  const { data, error } = await supabase
    .from('prospect_candidates')
    .update(discardUpdates)
    .eq('id', id)
    .eq('status', currentForDiscard?.status as string)
    .select()
    .single();

  if (error || !data) {
    console.error('[discardCandidate] update falló:', error?.message ?? 'sin datos');
    throw new Error('No se pudo descartar el candidato.');
  }

  await logProspectCandidateAudit({
    batchId: data.batch_id,
    candidateId: id,
    actorUserId: internalUserId,
    actionType: 'candidate_discarded',
    details: { candidate_name: data.name, reason: reason ?? null },
  });

  revalidatePath(`/prospect-batches/${data.batch_id}`);
  revalidatePath('/prospects');
  return data as ProspectCandidate;
}

export async function markCandidateReadyForApprovalAction(
  candidateId: string
): Promise<{ ok: boolean; error?: string; candidateId?: string; reviewStatus?: string }> {
  try {
    const { internalUserId } = await requireActiveUser();
    // Dejar una candidata lista para aprobar es revisarla: admin o Growth.
    const allowed = await checkCapability('revisarTodasLasCandidatas');
    if (!allowed.ok) return { ok: false, error: allowed.message };
    const supabase = await createClient();

    if (!candidateId || !/^[0-9a-f-]{36}$/i.test(candidateId)) {
      return { ok: false, error: 'ID de candidato inválido' };
    }

    const { data: candidate } = await supabase
      .from('prospect_candidates')
      .select('id, batch_id, name, status, duplicate_status, review_status, review_flags, metadata')
      .eq('id', candidateId)
      .single();

    if (!candidate) return { ok: false, error: 'Candidato no encontrado' };

    const reviewStatus = (candidate as Record<string, unknown>).review_status as string | null | undefined;
    const reviewFlags = (candidate as Record<string, unknown>).review_flags as string[] | null | undefined;

    if (reviewStatus === null || reviewStatus === undefined) {
      return { ok: false, error: 'Esta acción solo aplica a candidatos de fuentes oficiales estructuradas' };
    }

    if (candidate.status !== 'needs_review') {
      return { ok: false, error: `El candidato debe estar en estado "necesita revisión" para marcarlo como listo (estado actual: ${candidate.status})` };
    }

    if (reviewStatus !== 'needs_manual_review') {
      return { ok: false, error: `El candidato ya fue procesado (review_status: ${reviewStatus})` };
    }

    // ── Bloqueos de negocio ───────────────────────────────────────
    if (Array.isArray(reviewFlags) && reviewFlags.includes('liquidation_signal')) {
      return { ok: false, error: 'No se puede marcar como listo: la empresa tiene señal de liquidación o disolución en su razón social.' };
    }
    if (Array.isArray(reviewFlags) && reviewFlags.includes('inactive_company')) {
      return { ok: false, error: 'No se puede marcar como listo: la empresa puede estar inactiva o disuelta. Verifica el estado antes de continuar.' };
    }
    if (candidate.duplicate_status === 'exact_duplicate') {
      return { ok: false, error: 'No se puede marcar como listo: el candidato está marcado como duplicado exacto.' };
    }
    if (Array.isArray(reviewFlags) && reviewFlags.includes('no_tax_id')) {
      return { ok: false, error: 'No se puede marcar como listo: el candidato no tiene NIT/identificación fiscal.' };
    }
    // ── Fin bloqueos ──────────────────────────────────────────────

    const { data, error } = await supabase
      .from('prospect_candidates')
      .update({
        review_status: 'ready_for_approval',
        reviewed_by: internalUserId,
        reviewed_at: new Date().toISOString(),
      })
      .eq('id', candidateId)
      .select()
      .single();

    if (error || !data) {
      console.error('[markCandidateReadyForApprovalAction] update falló:', error?.message ?? 'sin datos');
      return { ok: false, error: 'No se pudo marcar el candidato como listo.' };
    }

    // Audit — acción no crítica; usa 'candidate_updated' porque 'candidate_marked_ready_for_approval'
    // aún no está en el CHECK constraint de prospect_candidate_audit (migration 040).
    try {
      await logProspectCandidateAudit({
        batchId: data.batch_id,
        candidateId,
        actorUserId: internalUserId,
        actionType: 'candidate_updated',
        details: { candidate_name: data.name, action: 'marked_ready_for_approval' },
      });
    } catch (auditErr) {
      console.warn('[markCandidateReadyForApprovalAction] Audit non-critical failure:', auditErr);
    }

    revalidatePath(`/prospect-batches/${data.batch_id}`);
    revalidatePath('/prospects');
    return { ok: true, candidateId: data.id, reviewStatus: 'ready_for_approval' };
  } catch (err) {
    console.error('[markCandidateReadyForApprovalAction] Unexpected error:', err);
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Error inesperado al marcar candidato como listo',
    };
  }
}

export async function markCandidateDuplicateReviewedAction(
  candidateId: string
): Promise<{ ok: boolean; error?: string; message?: string; candidateId?: string; duplicateStatus?: string }> {
  try {
    const { internalUserId } = await requireActiveUser();
    // Decir «no es duplicada» es de admin o Growth, no del dueño de la candidata.
    const allowed = await checkCapability('revisarTodasLasCandidatas');
    if (!allowed.ok) return { ok: false, error: allowed.message };
    const supabase = await createClient();

    if (!candidateId || !/^[0-9a-f-]{36}$/i.test(candidateId)) {
      return { ok: false, error: 'ID de candidato inválido' };
    }

    const { data: candidate } = await supabase
      .from('prospect_candidates')
      .select('id, batch_id, name, website, domain, country_code, tax_identifier, normalized_name, metadata, duplicate_status, review_status, commercial_trace')
      .eq('id', candidateId)
      .single();

    if (!candidate) return { ok: false, error: 'Candidato no encontrado' };

    const reviewStatus = (candidate as Record<string, unknown>).review_status as string | null | undefined;

    if (reviewStatus === null || reviewStatus === undefined) {
      return { ok: false, error: 'Esta acción solo aplica a candidatos de fuentes oficiales estructuradas' };
    }

    if (reviewStatus !== 'ready_for_approval' && reviewStatus !== 'needs_manual_review') {
      return { ok: false, error: 'El candidato debe estar pendiente de revisión para marcar duplicidad revisada' };
    }

    if (candidate.duplicate_status !== 'unchecked') {
      return { ok: false, error: `La duplicidad ya fue verificada (estado actual: ${candidate.duplicate_status})` };
    }

    // Se vuelve a correr la revisión de duplicados (SellUp + HubSpot) en vez de
    // pasar a «no_match» a ciegas: lo que se guarda es lo que la revisión encuentra.
    const candidateMeta = (candidate.metadata || {}) as unknown as ActionsCandidateMeta;
    const recheck = decideDuplicateRecheck(
      await detectCandidateDuplicates({
        // Migración 166: los duplicados se buscan en TODO SellUp (la sesión sólo ve su
        // alcance). El acceso a esta candidata ya se comprobó arriba.
        supabase: createSupabaseAdminClient(),
        candidate: {
          id: candidate.id,
          name: candidate.name,
          website: candidate.website,
          domain: candidate.domain,
          country_code: candidate.country_code,
          tax_identifier: candidate.tax_identifier,
          normalized_name: candidate.normalized_name,
          linkedin_url: candidateMeta.linkedin_url || candidateMeta.import?.linkedin_url || null,
        },
        includeHubSpot: true,
      }),
    );
    if (recheck.kind === 'unknown') {
      return { ok: false, error: DUPLICATE_RECHECK_MESSAGES.unknown };
    }

    const existingTrace = ((candidate as Record<string, unknown>).commercial_trace as Record<string, unknown> | null) ?? {};
    const updatedTrace = {
      ...existingTrace,
      duplicateReviewedBy: internalUserId,
      duplicateReviewedAt: new Date().toISOString(),
      duplicateReviewMethod: 'recheck',
    };

    const { data, error } = await supabase
      .from('prospect_candidates')
      .update({
        duplicate_status: recheck.duplicateStatus,
        matched_account_id: recheck.matchedAccountId,
        matched_hubspot_company_id: recheck.matchedHubSpotCompanyId,
        confidence_score: recheck.confidenceScore,
        updated_at: new Date().toISOString(),
        commercial_trace: updatedTrace,
      })
      .eq('id', candidateId)
      .select()
      .single();

    if (error || !data) {
      console.error('[markCandidateDuplicateReviewedAction] update falló:', error?.message ?? 'sin datos');
      return { ok: false, error: 'No se pudo marcar la duplicidad como revisada.' };
    }

    try {
      await logProspectCandidateAudit({
        batchId: data.batch_id,
        candidateId,
        actorUserId: internalUserId,
        actionType: 'candidate_updated',
        details: {
          candidate_name: data.name,
          action: 'duplicate_rechecked',
          previous_duplicate_status: 'unchecked',
          new_duplicate_status: recheck.duplicateStatus,
          matched_account_id: recheck.matchedAccountId,
          matched_hubspot_company_id: recheck.matchedHubSpotCompanyId,
        },
      });
    } catch (auditErr) {
      console.warn('[markCandidateDuplicateReviewedAction] Audit non-critical failure:', auditErr);
    }

    revalidatePath(`/prospect-batches/${data.batch_id}`);
    revalidatePath('/prospects');
    return {
      ok: true,
      candidateId: data.id,
      duplicateStatus: recheck.duplicateStatus,
      message: DUPLICATE_RECHECK_MESSAGES[recheck.duplicateStatus],
    };
  } catch (err) {
    console.error('[markCandidateDuplicateReviewedAction] Unexpected error:', err);
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Error inesperado al marcar duplicidad revisada',
    };
  }
}

export async function markCandidateDuplicate(
  id: string,
  matchData: MarkDuplicateInput
): Promise<ProspectCandidate> {
  const { internalUserId } = await requireActiveUser();
  await requireCandidateReviewer(id);
  const supabase = await createClient();

  const { data: currentForDup } = await supabase
    .from('prospect_candidates')
    .select('status, record_origin, review_status')
    .eq('id', id)
    .single();
  // AGENT1-AUDIT-WS4 — nunca se marca como duplicado lo ya convertido en empresa
  // (ni lo que no está pendiente): misma política que el envoltorio.
  const duplicateDecision = evaluateDuplicateEligibility({
    status: (currentForDup?.status as string | null | undefined) ?? null,
    recordOrigin: (currentForDup?.record_origin as string | null | undefined) ?? null,
  });
  if (duplicateDecision.decision !== 'mark_duplicate') {
    throw new Error('Este candidato no se puede marcar como duplicado en su estado actual.');
  }
  const currentDupReviewStatus = (currentForDup as Record<string, unknown> | null)?.review_status as string | null | undefined;

  const dupUpdates: Record<string, unknown> = {
    status: 'duplicate',
    duplicate_status: matchData.duplicate_status,
    matched_account_id: matchData.matched_account_id ?? null,
    matched_hubspot_company_id: matchData.matched_hubspot_company_id ?? null,
    review_notes: matchData.review_notes ?? null,
    reviewed_by: internalUserId,
    reviewed_at: new Date().toISOString(),
  };
  if (currentDupReviewStatus !== null && currentDupReviewStatus !== undefined) {
    dupUpdates.review_status = matchData.duplicate_status === 'exact_duplicate'
      ? 'blocked_duplicate'
      : 'rejected';
  }

  const { data, error } = await supabase
    .from('prospect_candidates')
    .update(dupUpdates)
    .eq('id', id)
    .eq('status', currentForDup?.status as string)
    .select()
    .single();

  if (error || !data) {
    console.error('[markCandidateDuplicate] update falló:', error?.message ?? 'sin datos');
    throw new Error('No se pudo marcar el candidato como duplicado.');
  }

  await logProspectCandidateAudit({
    batchId: data.batch_id,
    candidateId: id,
    actorUserId: internalUserId,
    actionType: 'candidate_marked_duplicate',
    details: {
      candidate_name: data.name,
      duplicate_status: matchData.duplicate_status,
      matched_account_id: matchData.matched_account_id ?? null,
    },
  });

  revalidatePath(`/prospect-batches/${data.batch_id}`);
  revalidatePath('/prospects');
  return data as ProspectCandidate;
}

// ── HubSpot liquidation / inactive guardrails ─────────────────
// AGENT1-AUDIT-WS4 — viven en `hubspot-precreate-guard.ts` (una sola guarda
// para la conversión antigua y para la aprobación actual).

// ── HubSpot sync helper ───────────────────────────────────────

function getHubSpotAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase service credentials not configured');
  return createAdminClient(url, key);
}

async function updateAccountHubSpotMeta(
  accountId: string,
  metaPatch: Record<string, unknown>,
  existingMeta: Record<string, unknown>
): Promise<void> {
  const admin = getHubSpotAdminClient();
  await admin
    .from('accounts')
    .update({
      metadata: { ...existingMeta, ...metaPatch },
      updated_at: new Date().toISOString(),
    })
    .eq('id', accountId);
}

/**
 * Busca en Supabase si existe un mapeo activo entre el email del usuario y un hubspot_owner_id.
 * Normaliza el email a lowercase y remueve espacios en blanco.
 * En caso de error o de no encontrar el mapeo, retorna null para aplicar el fallback seguro.
 */
// Sin `export`: en un archivo 'use server' sería una acción pública.
async function getHubSpotOwnerMapping(email: string | null | undefined): Promise<string | null> {
  if (!email) return null;
  const cleanEmail = email.toLowerCase().trim();
  if (!cleanEmail) return null;

  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('hubspot_owner_mappings')
      .select('hubspot_owner_id')
      .eq('internal_user_email', cleanEmail)
      .eq('is_active', true)
      .maybeSingle();

    if (error) {
      console.warn('[getHubSpotOwnerMapping] Error al consultar mapeo en Supabase:', error.message);
      return null;
    }

    if (data?.hubspot_owner_id) {
      console.log(`[getHubSpotOwnerMapping] Mapeo encontrado para ${cleanEmail}: ${data.hubspot_owner_id}`);
    } else {
      console.log(`[getHubSpotOwnerMapping] No se encontró mapeo activo para ${cleanEmail}`);
    }

    return data?.hubspot_owner_id ?? null;
  } catch (err) {
    console.warn('[getHubSpotOwnerMapping] Error inesperado resolviendo owner:', err);
    return null;
  }
}

async function attemptHubSpotSync(params: {
  accountId: string;
  accountName: string;
  accountMeta: Record<string, unknown>;
  accountCountry: string | null;
  accountCountryCode: string | null;
  accountTaxIdentifier: string | null;
  accountWebsite: string | null;
  accountDomain: string | null;
  accountCity: string | null;
  accountRegion: string | null;
  accountLegalName?: string | null;
  accountCompanySize?: string | null;
  candidateDuplicateStatus: string | null;
  candidateReviewFlags?: string[] | null;
  hubspotOwnerId?: string | null;
  linkedinUrl?: string | null;
  industry?: string | null;
  approvedByEmail?: string | null;
  approvedByName?: string | null;
  description?: string | null;
}): Promise<HubSpotSyncResult> {
  const {
    accountId,
    accountName,
    accountMeta,
    accountCountry,
    accountCountryCode,
    accountTaxIdentifier,
    accountWebsite,
    accountDomain,
    accountCity,
    accountRegion,
    accountLegalName,
    accountCompanySize,
    candidateDuplicateStatus,
    candidateReviewFlags,
    hubspotOwnerId,
    linkedinUrl,
    industry,
    approvedByEmail,
    approvedByName,
    description,
  } = params;

  const nowStr = new Date().toISOString();

  // 1. Feature flag
  const flagEnabled = process.env.HUBSPOT_COMPANY_AUTO_CREATE_ENABLED === 'true';
  if (!flagEnabled) {
    await updateAccountHubSpotMeta(accountId, { hubspot_sync_status: 'skipped_flag_off', hubspot_sync_method: 'auto', hubspot_sync_attempted_at: nowStr }, accountMeta);
    return { attempted: false, status: 'skipped_flag_off' };
  }

  // 2. Rollback guard
  if (accountMeta.rollback_logical === true) {
    await updateAccountHubSpotMeta(accountId, { hubspot_sync_status: 'skipped_rollback', hubspot_sync_method: 'auto', hubspot_sync_attempted_at: nowStr }, accountMeta);
    return { attempted: false, status: 'skipped_rollback' };
  }

  // 3. (AGENT1-AUDIT-WS4) La señal de liquidación/inactividad y la búsqueda en
  //    vivo viven ahora en la guarda única, justo antes de crear (paso 6).
  const reviewFlagsAtConversion = Array.isArray(accountMeta.review_flags_at_conversion)
    ? (accountMeta.review_flags_at_conversion as string[])
    : null;

  // 4. Validate HubSpot connection + write scope
  let connectionResult;
  try {
    connectionResult = await testHubSpotConnection();
  } catch {
    await updateAccountHubSpotMeta(accountId, { hubspot_sync_status: 'skipped_no_connection', hubspot_sync_method: 'auto', hubspot_sync_attempted_at: nowStr }, accountMeta);
    return { attempted: false, status: 'skipped_no_connection' };
  }

  if (!connectionResult.success) {
    await updateAccountHubSpotMeta(accountId, { hubspot_sync_status: 'skipped_no_connection', hubspot_sync_method: 'auto', hubspot_sync_attempted_at: nowStr }, accountMeta);
    return { attempted: false, status: 'skipped_no_connection' };
  }

  if (!connectionResult.hubspotScopes?.canWriteCompanies) {
    await updateAccountHubSpotMeta(accountId, { hubspot_sync_status: 'skipped_missing_write_scope', hubspot_sync_method: 'auto', hubspot_sync_attempted_at: nowStr }, accountMeta);
    return { attempted: false, status: 'skipped_missing_write_scope' };
  }

  // 4. Candidate duplicate guard — only proceed if no_match
  if (candidateDuplicateStatus !== 'no_match') {
    await updateAccountHubSpotMeta(accountId, {
      hubspot_sync_status: 'blocked_duplicate',
      hubspot_sync_blocked_reason: `candidate_duplicate_status:${candidateDuplicateStatus ?? 'null'}`,
      hubspot_sync_method: 'auto',
      hubspot_sync_attempted_at: nowStr,
    }, accountMeta);
    return { attempted: true, status: 'blocked_duplicate', message: `candidate.duplicate_status=${candidateDuplicateStatus}` };
  }

  // 5. Colombia requires tax_identifier
  if (accountCountryCode === 'CO' && !accountTaxIdentifier) {
    await updateAccountHubSpotMeta(accountId, {
      hubspot_sync_status: 'blocked_duplicate',
      hubspot_sync_blocked_reason: 'co_missing_tax_identifier',
      hubspot_sync_method: 'auto',
      hubspot_sync_attempted_at: nowStr,
    }, accountMeta);
    return { attempted: false, status: 'blocked_duplicate', message: 'Colombia requires tax_identifier' };
  }

  // 6. Guarda única antes de crear (AGENT1-AUDIT-WS4): liquidación/inactividad
  //    + búsqueda EN VIVO; un error o una coincidencia ⇒ no se crea.
  const domain = accountDomain ?? (accountWebsite ? (() => {
    try {
      const url = accountWebsite.startsWith('http') ? accountWebsite : `https://${accountWebsite}`;
      return new URL(url).hostname.replace(/^www\./, '');
    } catch { return null; }
  })() : null);

  const preCreate = await runApprovalHubSpotPreCreateGuard({
    name: accountName,
    legalName: accountLegalName ?? null,
    domain: domain ?? null,
    taxIdentifier: accountTaxIdentifier ?? null,
    countryCode: accountCountryCode ?? null,
    linkedinUrl: linkedinUrl ?? null,
    reviewFlagsAtConversion,
    candidateReviewFlags: candidateReviewFlags ?? null,
  });
  if (!preCreate.allowed) {
    if (preCreate.syncStatus === 'blocked_inactive_or_liquidation') {
      await updateAccountHubSpotMeta(accountId, {
        hubspot_sync_status: 'blocked_inactive_or_liquidation',
        hubspot_sync_blocked_reason: 'inactive_or_liquidation_signal',
        hubspot_sync_method: 'auto',
        hubspot_sync_attempted_at: nowStr,
      }, accountMeta);
      return { attempted: false, status: 'blocked_inactive_or_liquidation', message: 'Empresa con señal de liquidación o inactividad' };
    }
    if (preCreate.syncStatus === 'failed_lookup') {
      await updateAccountHubSpotMeta(accountId, {
        hubspot_sync_status: 'failed_lookup',
        hubspot_sync_error: sanitizeHubSpotErrorMessage(preCreate.error),
        hubspot_sync_method: 'auto',
        hubspot_sync_attempted_at: nowStr,
      }, accountMeta);
      return { attempted: true, status: 'failed_lookup' };
    }
    await updateAccountHubSpotMeta(accountId, {
      hubspot_sync_status: 'blocked_duplicate',
      hubspot_sync_blocked_reason: 'hubspot_live_match',
      hubspot_match_status_at_sync: 'hubspot_live_match',
      hubspot_live_match_company_ids: preCreate.companyIds,
      hubspot_sync_method: 'auto',
      hubspot_sync_attempted_at: nowStr,
    }, accountMeta);
    return { attempted: true, status: 'blocked_duplicate', message: 'HubSpot match: hubspot_live_match' };
  }

  // 7. Create company in HubSpot with enriched mapping
  const createResult = await createHubSpotCompany({
    name: accountName,
    country: accountCountry ?? null,
    countryCode: accountCountryCode ?? null,
    taxIdentifier: accountTaxIdentifier ?? null,
    website: accountWebsite ?? null,
    domain: domain ?? null,
    city: accountCity ?? null,
    region: accountRegion ?? null,
    legalName: accountLegalName ?? null,
    numberOfEmployees: accountCompanySize ?? null,
    hubspotOwnerId: hubspotOwnerId ?? null,
    linkedinUrl: linkedinUrl ?? null,
    industry: industry ?? null,
    approvedByEmail: approvedByEmail ?? null,
    approvedByName: approvedByName ?? null,
    description: description ?? null,
  });

  if (createResult.ok && createResult.hubspotCompanyId) {
    const admin = getHubSpotAdminClient();
    await admin
      .from('accounts')
      .update({
        hubspot_company_id: createResult.hubspotCompanyId,
        metadata: {
          ...accountMeta,
          hubspot_sync_status: 'synced',
          hubspot_sync_method: 'auto',
          hubspot_sync_attempted_at: nowStr,
          hubspot_synced_at: nowStr,
          hubspot_company_id: createResult.hubspotCompanyId,
          hubspot_match_status_at_sync: 'no_match',
          hubspot_sync_source: 'candidate_conversion',
          // Full audit object for diagnosing HubSpot property issues
          hubspot_sync: {
            status: 'synced',
            company_id: createResult.hubspotCompanyId,
            sent_property_keys: createResult.sentPropertyKeys ?? null,
            sent_properties_audit: createResult.sentPropertiesAudit ?? null,
            skipped_properties: createResult.skippedProperties ?? null,
            blocked_reason: null,
            owner_mapping_status: createResult.ownerMappingStatus ?? 'skipped',
            owner_assigned: createResult.owner_assigned ?? false,
            owner_id: createResult.owner_id ?? null,
            owner_email: createResult.owner_email ?? null,
            account_executive_assigned: createResult.account_executive_assigned ?? false,
            account_executive_property: createResult.account_executive_property ?? null,
            account_executive_value: createResult.account_executive_value ?? null,
            lifecyclestage_sent: 'marketingqualifiedlead',
            properties_sent: createResult.properties_sent ?? null,
            properties_skipped: createResult.properties_skipped ?? null,
            warnings: createResult.warnings ?? [],
            synced_at: nowStr,
          },
          // Flat keys kept for backwards compatibility
          hubspot_sent_property_keys: createResult.sentPropertyKeys ?? null,
          hubspot_sent_country: createResult.sentPropertiesAudit?.country ?? null,
          hubspot_sent_nit: createResult.sentPropertiesAudit?.nit ?? null,
          hubspot_sent_domain: createResult.sentPropertiesAudit?.domain ?? null,
        },
        updated_at: nowStr,
      })
      .eq('id', accountId);

    return {
      attempted: true,
      status: 'synced',
      hubspotCompanyId: createResult.hubspotCompanyId,
      sentPropertyKeys: createResult.sentPropertyKeys,
      sentPropertiesAudit: createResult.sentPropertiesAudit,
      skippedProperties: createResult.skippedProperties,
      ownerMappingStatus: createResult.ownerMappingStatus,
      owner_assigned: createResult.owner_assigned,
      owner_id: createResult.owner_id,
      owner_email: createResult.owner_email,
      account_executive_assigned: createResult.account_executive_assigned,
      account_executive_property: createResult.account_executive_property,
      account_executive_value: createResult.account_executive_value,
      properties_sent: createResult.properties_sent,
      properties_skipped: createResult.properties_skipped,
      warnings: createResult.warnings,
    };
  }

  await updateAccountHubSpotMeta(accountId, {
    hubspot_sync_status: 'failed_create',
    hubspot_sync_method: 'auto',
    hubspot_sync_attempted_at: nowStr,
    hubspot_sync_error: createResult.error?.slice(0, 200) ?? 'unknown',
  }, accountMeta);
  return {
    attempted: true,
    status: 'failed_create',
    message: 'Error al crear en HubSpot',
    sentPropertyKeys: createResult.sentPropertyKeys,
    sentPropertiesAudit: createResult.sentPropertiesAudit,
    skippedProperties: createResult.skippedProperties,
    ownerMappingStatus: createResult.ownerMappingStatus,
    owner_assigned: createResult.owner_assigned,
    owner_id: createResult.owner_id,
    owner_email: createResult.owner_email,
    account_executive_assigned: createResult.account_executive_assigned,
    account_executive_property: createResult.account_executive_property,
    account_executive_value: createResult.account_executive_value,
    properties_sent: createResult.properties_sent,
    properties_skipped: createResult.properties_skipped,
    warnings: createResult.warnings,
  };
}

// ── Conversión candidate → account ───────────────────────────

export async function convertCandidateToAccount(id: string): Promise<{ accountId: string; hubspotSync: HubSpotSyncResult }> {
  const { internalUserId } = await requireActiveUser();
  // AGENT1-AUDIT-WS4 — server action sin llamadores en la UI que crea cuentas:
  // sólo admin (antes, cualquier usuario activo).
  await requireReviewAdmin();
  const supabase = await createClient();

  const { data: candidate } = await supabase
    .from('prospect_candidates')
    .select('*, batch:prospect_batches!prospect_candidates_batch_id_fkey(source, owner_id, created_by)')
    .eq('id', id)
    .single();

  if (!candidate) throw new Error('Candidato no encontrado');
  if (candidate.status !== 'approved') {
    throw new Error('Solo se pueden convertir candidatos aprobados');
  }

  const batchSource = (candidate.batch as { source?: string })?.source ?? 'manual';
  const accountSource = batchSource === 'agent_1' ? 'agent_1' : 'manual';

  const candidateRaw = candidate as ProspectCandidate & Record<string, unknown>;
  const isStructured = isStructuredCandidate({
    review_status: (candidateRaw.review_status as ProspectCandidate['review_status']) ?? null,
    source_primary: candidate.source_primary,
  });

  const sourceTrace = candidateRaw.source_trace as Record<string, unknown> | null ?? null;
  const accountMeta: Record<string, unknown> = {
    converted_from_candidate_id: id,
    batch_id: candidate.batch_id,
  };
  if (isStructured) {
    accountMeta.source_trace = sourceTrace;
    accountMeta.source_key = sourceTrace?.sourceKey ?? null;
    accountMeta.source_provider = sourceTrace?.sourceProvider ?? null;
    accountMeta.review_flags_at_conversion = (candidateRaw.review_flags as string[] | null) ?? null;
    accountMeta.commercial_fit_status = (candidateRaw.commercial_fit_status as string | null) ?? null;
  }

  // Perú.5I — propagate pe_sunat_bulk from candidate to new account if present
  const candidateMetaForMerge = (candidateRaw.metadata as Record<string, unknown> | null) ?? {};
  const accountMetaFinal = mergePeruSunatMetadataIntoAccountMetadata(accountMeta, candidateMetaForMerge);

  // Q3F-5BB.7E — corporate LinkedIn transferred to the account on creation
  // (company URL only; null when absent). Insert falls back without the column
  // if migration 096 has not been applied yet.
  const candidateLinkedInUrl = resolveCandidateAccountLinkedInUrl({
    metadata: candidate.metadata as Record<string, unknown> | null,
    linkedin_url: (candidate as Record<string, unknown>).linkedin_url,
  });

  // ALWAYS-OWNER-ON-CREATE-1 — la empresa nace con responsable: el asignado del
  // prospecto, si no el dueño de la búsqueda (o su creador), si no quien convierte.
  const convertBatchRaw = (candidate as Record<string, unknown>).batch;
  const convertBatchRow = (Array.isArray(convertBatchRaw) ? convertBatchRaw[0] : convertBatchRaw) as
    | { owner_id?: string | null; created_by?: string | null }
    | null
    | undefined;
  const convertAssignedTo = (candidate as Record<string, unknown>).assigned_to as string | null | undefined;
  const convertProposedOwnerId = resolveConversionOwnerUserId({
    assignedTo: convertAssignedTo,
    batchOwnerId: convertBatchRow?.owner_id,
    batchCreatedBy: convertBatchRow?.created_by,
    approverUserId: internalUserId,
    isActiveUser: await loadActiveUserPredicate([
      convertAssignedTo,
      convertBatchRow?.owner_id,
      convertBatchRow?.created_by,
    ]),
  });
  // HUBSPOT-OWNER-GUARD-1 — misma regla que la aprobación: si en HubSpot es de otra persona
  // y no está libre, nace a nombre de esa persona; si no se puede comprobar, no se crea.
  const convertOwnerDecision = await resolveApprovalAccountOwner(createSupabaseAdminClient(), {
    companyName: candidate.name ?? null,
    domain: candidate.domain ?? null,
    proposedOwnerId: convertProposedOwnerId,
    linkedHubSpotCompanyId: (candidate.matched_hubspot_company_id as string | null | undefined) ?? null,
    freePoolLink: null,
  });
  if (!convertOwnerDecision.ok) throw new Error(convertOwnerDecision.message);
  const convertedAccountOwnerId = requireOwnerForCreate(
    { chosenOwnerId: convertOwnerDecision.ownerId, actorUserId: internalUserId },
    'la empresa',
  );

  const { data: account, error: accountError } = await insertAccountWithLinkedInFallback<ConvertedAccountRow>(
    async (payload) => {
      const res = await supabase.from('accounts').insert(payload).select().single();
      return { data: res.data as ConvertedAccountRow | null, error: res.error };
    },
    {
      name: candidate.name,
      legal_name: candidate.legal_name ?? null,
      normalized_name: candidate.normalized_name ?? null,
      website: candidate.website ?? null,
      domain: candidate.domain ?? null,
      country: candidate.country ?? null,
      country_code: candidate.country_code ?? null,
      city: candidate.city ?? null,
      region: candidate.region ?? null,
      industry: candidate.industry ?? null,
      company_size: candidate.company_size ?? null,
      tax_identifier: candidate.tax_identifier ?? null,
      tax_identifier_type: candidate.tax_identifier_type ?? null,
      source: accountSource,
      pipeline_status: 'new',
      owner_id: convertedAccountOwnerId,
      created_by: internalUserId,
      metadata: accountMetaFinal,
    },
    candidateLinkedInUrl,
  );

  if (accountError || !account) {
    console.error('[convertCandidateToAccount] insert de cuenta falló:', accountError?.message ?? 'sin datos');
    throw new Error('No se pudo crear la cuenta en SellUp.');
  }

  const { error: updateError } = await supabase
    .from('prospect_candidates')
    .update({
      status: 'converted_to_account',
      converted_account_id: account.id,
      reviewed_by: internalUserId,
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', id);

  if (updateError) {
    console.error('[convertCandidateToAccount] update del candidato falló:', updateError.message);
    throw new Error('No se pudo actualizar el candidato.');
  }

  // ── Resolver mapeo de owner antes del audit ──
  const { data: userRow } = await supabase
    .from('internal_users')
    .select('email, full_name')
    .eq('id', internalUserId)
    .single();
  const userEmail = userRow?.email?.toLowerCase().trim() ?? '';
  const userFullName = userRow?.full_name ?? '';

  let mappedOwnerId: string | null = null;
  let ownerMappingResolution: 'resolved_supabase' | 'missing_supabase' | 'error_supabase' | 'empty_email' = 'missing_supabase';

  if (!userEmail) {
    ownerMappingResolution = 'empty_email';
  } else {
    try {
      mappedOwnerId = await getHubSpotOwnerMapping(userEmail);
      if (mappedOwnerId) {
        ownerMappingResolution = 'resolved_supabase';
      } else {
        ownerMappingResolution = 'missing_supabase';
      }
    } catch (err) {
      console.error('[convertCandidateToAccount] Error resolving owner mapping:', err);
      ownerMappingResolution = 'error_supabase';
    }
  }

  await logProspectCandidateAudit({
    batchId: candidate.batch_id,
    candidateId: id,
    actorUserId: internalUserId,
    actionType: 'candidate_converted_to_account',
    details: {
      candidate_name: candidate.name,
      account_id: account.id,
      account_source: accountSource,
      hubspot_owner_mapping: {
        email: userEmail,
        resolution: ownerMappingResolution,
        owner_id: mappedOwnerId,
      }
    },
  });

  revalidatePath(`/prospect-batches/${candidate.batch_id}`);
  revalidatePath('/accounts');

  // HubSpot auto-sync — never throws; failure does not fail the conversion
  let hubspotSync: HubSpotSyncResult;
  try {
    const metadata = (candidate.metadata as Record<string, unknown> | null) ?? {};
    const enrichment = (metadata.enrichment as Record<string, unknown> | null) ?? {};
    const webEnrichment = (enrichment.web as Record<string, unknown> | null) ?? {};

    const getLinkedInUrl = () => {
      if (candidate.linkedin_url) return candidate.linkedin_url;
      const meta = (candidate.metadata as Record<string, unknown> | null) ?? {};
      const importObj = meta.import as Record<string, unknown> | undefined;
      if (importObj?.linkedin_url && typeof importObj.linkedin_url === 'string') {
        return importObj.linkedin_url;
      }
      const externalObj = meta.external as Record<string, unknown> | undefined;
      if (externalObj?.linkedin_url && typeof externalObj.linkedin_url === 'string') {
        return externalObj.linkedin_url;
      }
      const validationObj = meta.validation as Record<string, unknown> | undefined;
      const normalizedKeys = validationObj?.normalized_keys as Record<string, unknown> | undefined;
      const normUrl = normalizedKeys?.normalized_linkedin_url;
      if (normUrl && typeof normUrl === 'string' && normUrl.includes('/company/')) {
        return normUrl;
      }
      return null;
    };
    const linkedinUrl = getLinkedInUrl();

    const publicDescObj = webEnrichment.public_description as Record<string, unknown> | null;
    const description =
      (publicDescObj?.text as string | undefined) ??
      (enrichment.description as string | undefined) ??
      (enrichment.public_description as string | undefined) ??
      ((candidate.metadata?.ai_evaluation as Record<string, unknown> | null)?.description as string | undefined) ??
      null;

    hubspotSync = await attemptHubSpotSync({
      accountId: account.id,
      accountName: account.name,
      accountMeta,
      accountCountry: account.country ?? null,
      accountCountryCode: account.country_code ?? null,
      accountTaxIdentifier: account.tax_identifier ?? null,
      accountWebsite: account.website ?? null,
      accountDomain: account.domain ?? null,
      accountCity: account.city ?? null,
      accountRegion: account.region ?? null,
      accountLegalName: (account as Record<string, unknown>).legal_name as string | null ?? null,
      accountCompanySize: (account as Record<string, unknown>).company_size as string | null ?? null,
      candidateDuplicateStatus: (candidateRaw.duplicate_status as string | null) ?? null,
      candidateReviewFlags: (candidateRaw.review_flags as string[] | null) ?? null,
      hubspotOwnerId: mappedOwnerId,
      linkedinUrl,
      industry: candidate.industry ?? null,
      approvedByEmail: mappedOwnerId ? null : userEmail,
      approvedByName: userFullName,
      description,
    });
  } catch {
    hubspotSync = { attempted: false, status: 'failed_create', message: 'Error inesperado en sync' };
  }

  if (hubspotSync) {
    const { data: currentCandidate } = await supabase
      .from('prospect_candidates')
      .select('metadata')
      .eq('id', id)
      .single();

    const existingMeta = currentCandidate?.metadata && typeof currentCandidate.metadata === 'object'
      ? (currentCandidate.metadata as Record<string, unknown>)
      : {};

    const updatedMeta = {
      ...existingMeta,
      hubspot_sync: {
        status: hubspotSync.status,
        company_id: hubspotSync.hubspotCompanyId ?? null,
        sent_property_keys: hubspotSync.sentPropertyKeys ?? null,
        sent_properties_audit: hubspotSync.sentPropertiesAudit ?? null,
        skipped_properties: hubspotSync.skippedProperties ?? null,
        blocked_reason: hubspotSync.status === 'blocked_duplicate' || hubspotSync.status === 'blocked_inactive_or_liquidation'
          ? hubspotSync.message ?? null
          : null,
        owner_mapping_status: hubspotSync.ownerMappingStatus ?? 'skipped',
        owner_assigned: hubspotSync.owner_assigned ?? false,
        owner_id: hubspotSync.owner_id ?? null,
        owner_email: hubspotSync.owner_email ?? null,
        account_executive_assigned: hubspotSync.account_executive_assigned ?? false,
        account_executive_property: hubspotSync.account_executive_property ?? null,
        account_executive_value: hubspotSync.account_executive_value ?? null,
        lifecyclestage_sent: hubspotSync.status === 'synced' ? 'marketingqualifiedlead' : null,
        properties_sent: hubspotSync.properties_sent ?? null,
        properties_skipped: hubspotSync.properties_skipped ?? null,
        warnings: hubspotSync.warnings ?? [],
        synced_at: new Date().toISOString(),
      },
    };

    await supabase
      .from('prospect_candidates')
      .update({ metadata: updatedMeta })
      .eq('id', id);
  }

  if (hubspotSync.status === 'synced') {
    revalidatePath(`/accounts/${account.id}`);
  }

  return { accountId: account.id, hubspotSync };
}

// ── Approve + convert unificado (16AK.14) ────────────────────

export interface CandidateApprovalResult {
  success: boolean;
  sellup: {
    approved: boolean;
    account_created: boolean;
    account_id?: string;
    status: 'approved' | 'failed';
    /**
     * AGENT1-AUDIT-WS4 — la aprobación enlazó una cuenta de SellUp que ya era
     * de OTRA persona (antes era silencioso). No se cambia su responsable.
     */
    linked_to_other_owner?: boolean;
    existing_owner_id?: string | null;
  };
  hubspot: {
    attempted: boolean;
    action: 'created' | 'linked_existing' | 'skipped_possible_match' | 'skipped_not_configured' | 'failed' | 'not_required';
    company_id?: string;
    company_name?: string;
    error?: string;
  };
  message: string;
}

/** AGENT1-AUDIT-WS4 — opciones de confirmación humana (las mismas del envoltorio). */
export interface ApproveAndConvertCandidateOptions {
  confirmPossibleDuplicate?: boolean;
  confirmHubSpotMatch?: boolean;
}

function buildApprovalFailure(message: string, hubspotError?: string): CandidateApprovalResult {
  return {
    success: false,
    sellup: { approved: false, account_created: false, status: 'failed' },
    hubspot: { attempted: false, action: 'failed', error: hubspotError ?? message },
    message,
  };
}

/** Mensajes para los rechazos de la política de elegibilidad (sin detalles internos). */
const CONVERT_REJECT_MESSAGES: Record<ConvertApproveRejectReason, string> = {
  not_clean_production: 'Este prospecto no está en la cola de revisión.',
  status_conflict: 'Este prospecto ya no está pendiente de revisión.',
  approved_only_requires_remediation: 'Este prospecto quedó aprobado sin empresa; requiere revisión manual.',
  duplicate_blocked: 'Este prospecto está bloqueado por duplicidad.',
  needs_duplicate_confirmation: 'Confirma que no es un duplicado antes de aprobar.',
  needs_hubspot_match_confirmation: 'Confirma el enlace con la empresa existente en HubSpot antes de aprobar.',
};

/**
 * Lo que la aprobación ya CREÓ (cuenta en SellUp, empresa en HubSpot). Si la
 * aprobación no termina, se anota como huérfano en el candidato para revisión.
 */
type ApprovalEffects = {
  accountId: string | null;
  accountCreated: boolean;
  hubspotCompanyId: string | null;
  hubspotCompanyCreated: boolean;
};

/**
 * Aprueba un candidato y lo convierte a cuenta SellUp en un solo paso.
 * Sincroniza o vincula con HubSpot de forma segura sin crear duplicados.
 */
export async function approveAndConvertCandidateAction(
  id: string,
  options: ApproveAndConvertCandidateOptions = {},
): Promise<CandidateApprovalResult> {
  const { internalUserId } = await requireActiveUser();

  // AGENT1-AUDIT-WS4 — puerta AQUÍ, no sólo en el envoltorio: esta server
  // action se publicaba al cliente y cualquier usuario activo podía llamarla.
  // Decide quien puede revisar ESTA candidata (`canReviewCandidateId`): admin
  // y Growth sobre cualquiera; con ENABLE_ROLE_CAPABILITIES, también su dueño.
  const approval = await checkCandidateApproval(id).catch(
    () => ({ ok: false, reason: 'not_allowed' }) as const,
  );
  if (!approval.ok) {
    return buildApprovalFailure(
      approvalDeniedMessage(approval) ?? 'No tienes permiso para aprobar esta candidata.',
      'not_allowed',
    );
  }

  const supabase = await createClient();

  // 1. Cargar candidato
  const { data: candidate, error: candidateErr } = await supabase
    .from('prospect_candidates')
    .select('*, batch:prospect_batches!prospect_candidates_batch_id_fkey(source, owner_id, created_by)')
    .eq('id', id)
    .single();

  if (candidateErr || !candidate) {
    return {
      success: false,
      sellup: { approved: false, account_created: false, status: 'failed' },
      hubspot: { attempted: false, action: 'failed', error: 'Candidato no encontrado' },
      message: 'Candidato no encontrado en SellUp.',
    };
  }

  // Q3F-5AW.2 (Phase 1) — Corte idempotente: si el candidato ya fue convertido a
  // cuenta (status + converted_account_id), devolver éxito idempotente SIN crear
  // una segunda cuenta ni llamar a HubSpot. Cubre la re-aprobación secuencial.
  if (isCandidateAlreadyConverted(candidate)) {
    return {
      success: true,
      sellup: {
        approved: true,
        account_created: false,
        account_id: candidate.converted_account_id as string,
        status: 'approved',
      },
      hubspot: { attempted: false, action: 'not_required' },
      message:
        'Candidato ya convertido a cuenta; se devuelve el resultado idempotente sin crear una nueva cuenta.',
    };
  }

  // AGENT1-AUDIT-WS4 — la MISMA política de elegibilidad que el envoltorio de
  // Prospectos (origen revisable, sólo `needs_review`, duplicados y confirmación
  // del enlace con HubSpot), aplicada aquí dentro.
  const eligibility = evaluateConvertApproveEligibility(
    {
      status: (candidate.status as string | null | undefined) ?? null,
      recordOrigin: (candidate.record_origin as string | null | undefined) ?? null,
      duplicateStatus: (candidate.duplicate_status as string | null | undefined) ?? null,
      convertedAccountId: (candidate.converted_account_id as string | null | undefined) ?? null,
      matchedHubspotCompanyId: (candidate.matched_hubspot_company_id as string | null | undefined) ?? null,
    },
    options,
  );
  if (eligibility.decision === 'reject') {
    return buildApprovalFailure(CONVERT_REJECT_MESSAGES[eligibility.reason], eligibility.reason);
  }

  // Q3F-5AW.2 (Phase 1) — status original para el UPDATE condicional optimista.
  const originalCandidateStatus = (candidate.status as string | null | undefined) ?? null;

  // 2. Guardia server-side: rechaza si duplicate_status bloquea la aprobación
  if (candidate.duplicate_status) {
    const blockMsg = APPROVE_BLOCK_MESSAGES[candidate.duplicate_status as DuplicateStatus];
    if (blockMsg) {
      return {
        success: false,
        sellup: { approved: false, account_created: false, status: 'failed' },
        hubspot: { attempted: false, action: 'failed', error: blockMsg },
        message: blockMsg,
      };
    }
  }

  // Candidatas de fuente pública: aprobar ES la revisión humana (sin «Marcar revisado»).
  const reviewStatus = candidate.review_status ?? null;
  const structuredBlock = structuredApprovalBlock(reviewStatus, candidate.review_flags as string[] | null);
  if (structuredBlock) {
    return {
      success: false,
      sellup: { approved: false, account_created: false, status: 'failed' },
      hubspot: { attempted: false, action: 'failed', error: structuredBlock },
      message: structuredBlock,
    };
  }

  const nowStr = new Date().toISOString();

  // AGENT1-AUDIT-WS4 — TOMAR el candidato antes de cualquier efecto externo.
  // Antes el corte idempotente sólo miraba al principio y el UPDATE condicional
  // iba al final, DESPUÉS de crear la cuenta y la empresa en HubSpot: dos clics
  // simultáneos creaban dos de cada una y el perdedor respondía «éxito».
  const lockToken = randomUUID();
  const claim = await claimCandidateApprovalLock(supabase, {
    candidateId: id,
    expectedStatus: originalCandidateStatus as string,
    metadata: candidate.metadata as Record<string, unknown> | null,
    token: lockToken,
    actorUserId: internalUserId,
    nowIso: nowStr,
  });
  if (claim.outcome === 'error') {
    return buildApprovalFailure('No se pudo iniciar la aprobación. Inténtalo de nuevo.', 'approval_lock_error');
  }
  if (claim.outcome === 'busy') {
    // ¿Otra operación ya terminó la conversión? Esta no hizo NADA, así que
    // devolver el resultado idempotente es verdad.
    const { data: reread } = await supabase
      .from('prospect_candidates')
      .select('status, converted_account_id')
      .eq('id', id)
      .maybeSingle();
    if (isCandidateAlreadyConverted(reread as { status?: string | null; converted_account_id?: string | null } | null)) {
      return {
        success: true,
        sellup: {
          approved: true,
          account_created: false,
          account_id: (reread as { converted_account_id: string }).converted_account_id,
          status: 'approved',
        },
        hubspot: { attempted: false, action: 'not_required' },
        message: 'Este candidato ya había sido convertido por otra operación.',
      };
    }
    return buildApprovalFailure(
      'Este prospecto se está aprobando en otra operación. Espera unos segundos y recarga.',
      'approval_in_progress',
    );
  }

  const effects: ApprovalEffects = {
    accountId: null,
    accountCreated: false,
    hubspotCompanyId: null,
    hubspotCompanyCreated: false,
  };
  const releaseWithOrphans = (reason: string) =>
    releaseCandidateApprovalLock(supabase, {
      candidateId: id,
      token: lockToken,
      orphan: buildApprovalOrphanRecord({ nowIso: new Date().toISOString(), reason, ...effects }),
    });

  try {
    const result = await convertClaimedCandidate({
      supabase,
      id,
      candidate,
      internalUserId,
      originalCandidateStatus,
      reviewStatus,
      nowStr,
      lockToken,
      effects,
    });
    if (!result.success) {
      if (effects.accountCreated || effects.hubspotCompanyCreated) {
        console.error('[approveAndConvertCandidateAction] la aprobación no terminó y dejó efectos huérfanos:', {
          candidateId: id,
          ...effects,
        });
      }
      await releaseWithOrphans('approval_not_completed');
    }
    return result;
  } catch (err) {
    console.error('[approveAndConvertCandidateAction] error inesperado tras tomar el candidato:', {
      candidateId: id,
      ...effects,
      error: err instanceof Error ? err.message : String(err),
    });
    await releaseWithOrphans('approval_threw');
    return buildApprovalFailure('No se pudo completar la aprobación. Inténtalo de nuevo.', 'unexpected_error');
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fila sin tipar del cliente Supabase (como en el resto del módulo)
type ApprovalCandidateRow = any;

/**
 * AGENT1-AUDIT-WS4 — el cuerpo de la aprobación, ya con el candidato TOMADO
 * (candado `metadata.approval_lock`). Registra en `effects` lo que crea, para
 * que quien llama pueda anotar huérfanos si algo falla.
 */
async function convertClaimedCandidate(ctx: {
  supabase: Awaited<ReturnType<typeof createClient>>;
  id: string;
  candidate: ApprovalCandidateRow;
  internalUserId: string;
  originalCandidateStatus: string | null;
  reviewStatus: string | null;
  nowStr: string;
  lockToken: string;
  effects: ApprovalEffects;
}): Promise<CandidateApprovalResult> {
  const { supabase, id, candidate, internalUserId, originalCandidateStatus, reviewStatus, nowStr, lockToken, effects } = ctx;
  // Migración 166 (RLS por alcance): la empresa existente puede ser de otro equipo y la
  // sesión ya no la ve. Leerla (y actualizarla) con la sesión dejaba `accountId` en null y
  // se creaba una cuenta DUPLICADA. El alcance de quien aprueba ya se comprobó antes
  // (`checkCandidateApproval` + candado de la candidata), así que aquí se lee con servicio.
  const accountsDb = createSupabaseAdminClient();

  // AGENT1-AUDIT-WS4 — si cambió el NIT, las comprobaciones de duplicados
  // guardadas están desactualizadas (`metadata.duplicate_check_stale`): no se usa
  // ninguna coincidencia guardada; SellUp se re-deriva en vivo y en HubSpot
  // deciden la búsqueda de ficha libre y la guarda previa a crear, en vivo.
  const duplicateCheckStale = isDuplicateCheckStale(candidate.metadata as Record<string, unknown> | null);
  const trustedCandidateMetadata: Record<string, unknown> = duplicateCheckStale
    ? withoutStaleDuplicateEvidence(candidate.metadata as Record<string, unknown> | null)
    : ((candidate.metadata ?? {}) as Record<string, unknown>);
  const trustedValidation = (trustedCandidateMetadata.validation || {}) as Record<string, unknown>;
  const trustedSellUpCheck = (trustedValidation.sellup_duplicate_check || {}) as Record<string, unknown>;

  // 3. Resolver/Vincular cuenta en SellUp
  let accountId: string | null = duplicateCheckStale ? null : candidate.matched_account_id;
  if (!accountId && trustedSellUpCheck.matched_account_id) {
    accountId = trustedSellUpCheck.matched_account_id as string | null;
  }

  let accountCreated = false;
  let accountMeta = (candidate.metadata || {}) as Record<string, unknown>;
  // 16K-O FIX 1 — cómo se resolvió la cuenta (para audit/metadata)
  let accountMatchedBy: ExistingAccountMatchBy | null = null;
  // AGENT1-AUDIT-WS4 — la cuenta existente YA enlazada a HubSpot manda: se enlaza
  // a esa ficha y NUNCA se crea otra ni se pisa su `hubspot_company_id`.
  let existingAccountHubSpotCompanyId: string | null = null;
  // AGENT1-AUDIT-WS4 — responsable de la cuenta existente (para avisar si es otro).
  let existingAccountOwnerId: string | null = null;

  if (accountId) {
    const { data: existingAccount } = await accountsDb
      .from('accounts')
      .select('id, name, metadata, hubspot_company_id, owner_id')
      .eq('id', accountId)
      .single();

    if (existingAccount) {
      accountId = existingAccount.id;
      accountMeta = (existingAccount.metadata || {}) as Record<string, unknown>;
      existingAccountHubSpotCompanyId = (existingAccount.hubspot_company_id as string | null) ?? null;
      existingAccountOwnerId = (existingAccount.owner_id as string | null) ?? null;
    } else {
      accountId = null;
    }
  }

  // 16K-O FIX 1 — Si no hay matched_account_id, re-derivar cuenta existente por
  // tax_identifier+country o dominio antes de insertar una nueva. Evita crear una
  // segunda cuenta para una empresa que ya existe (caso SITECO-like).
  if (!accountId) {
    const existingMatch = await findExistingAccountForCandidate(accountsDb, {
      tax_identifier: candidate.tax_identifier,
      country_code: candidate.country_code,
      domain: candidate.domain,
      website: candidate.website,
    });

    if (existingMatch) {
      const { data: existingAccount } = await accountsDb
        .from('accounts')
        .select('id, name, metadata, hubspot_company_id, owner_id')
        .eq('id', existingMatch.accountId)
        .single();

      if (existingAccount) {
        accountId = existingAccount.id;
        accountMeta = (existingAccount.metadata || {}) as Record<string, unknown>;
        accountMatchedBy = existingMatch.matchedBy;
        existingAccountHubSpotCompanyId = (existingAccount.hubspot_company_id as string | null) ?? null;
        existingAccountOwnerId = (existingAccount.owner_id as string | null) ?? null;
      }
    }
  }

  // ALWAYS-OWNER-ON-CREATE-1 — se resuelve ANTES de crear la empresa: nace con este
  // responsable (y HubSpot, si ya tiene dueño que es usuario de SellUp, lo corrige
  // después en `completeConvertedAccount`).
  // HUBSPOT-ACCOUNT-SYNC-1 — quien lanzó la búsqueda del Agente 1 (creador del lote).
  // BULK-COMPANY-ASSIGNMENT-1 — si alguien asignó el prospecto a otra persona,
  // la empresa queda a nombre del asignado (la apruebe quien la apruebe).
  const batchRaw = (candidate as Record<string, unknown>).batch;
  const batchRow = (Array.isArray(batchRaw) ? batchRaw[0] : batchRaw) as
    | { owner_id?: string | null; created_by?: string | null }
    | null
    | undefined;
  const candidateAssignedTo = (candidate as Record<string, unknown>).assigned_to as string | null | undefined;
  const searcherUserId: string = resolveConversionOwnerUserId({
    assignedTo: candidateAssignedTo,
    batchOwnerId: batchRow?.owner_id,
    batchCreatedBy: batchRow?.created_by,
    approverUserId: internalUserId,
    // AGENT1-AUDIT-WS4 — una persona inactiva se salta (pasa a la siguiente opción).
    isActiveUser: await loadActiveUserPredicate([candidateAssignedTo, batchRow?.owner_id, batchRow?.created_by]),
  });

  // 4a. HUBSPOT-OWNER-GUARD-1 — la ficha de HubSpot se resuelve ANTES de crear la empresa,
  // para que nunca nazca a nombre de quien buscó si en HubSpot es de otra persona.
  const hsCheck = (trustedValidation.hubspot_duplicate_check || {}) as Record<string, unknown>;
  const hsStatus = hsCheck.status as string | undefined;
  const matchedCompanyId = (hsCheck.matched_company_id ||
    (duplicateCheckStale ? null : candidate.matched_hubspot_company_id)) as string | null | undefined;
  const matchedCompanyName = hsCheck.matched_company_name as string | null | undefined;
  // HUBSPOT-FREE-POOL-SOURCE-1 — la empresa estaba LIBRE en HubSpot: se enlaza a esa
  // ficha (nunca se crea otra). Con la bandera apagada, `null` y todo como antes.
  const freePoolLink = await resolveLiveFreePoolApprovalLink({
    candidateMetadata: trustedCandidateMetadata,
    matchedCompanyId,
    hubspotCheckStatus: hsStatus,
    name: candidate.name,
    domain: candidate.domain,
    taxIdentifier: candidate.tax_identifier,
    countryCode: candidate.country_code,
  });
  // AGENT1-AUDIT-WS4 — la ficha que YA tiene la cuenta de SellUp manda; si no, la
  // ficha libre marcada (con la que se cambia el dueño); si no, la de siempre.
  const linkTarget = resolveApprovalHubSpotLinkTarget({
    existingAccountHubSpotCompanyId,
    freePoolLinkCompanyId: freePoolLink?.kind === 'link' ? freePoolLink.hubspotCompanyId : null,
    matchedCompanyId,
  });
  const linkedHubSpotCompanyId = linkTarget.companyId;

  // HUBSPOT-OWNER-GUARD-1 (dueña 11-12) — empresa NUEVA: si en HubSpot es de una persona y
  // no está libre, nace a nombre de esa persona; si no se puede comprobar, no se crea.
  let newAccountOwnerId = searcherUserId;
  if (!accountId) {
    const ownerDecision = await resolveApprovalAccountOwner(accountsDb, {
      companyName: candidate.name ?? null,
      domain: candidate.domain ?? null,
      proposedOwnerId: searcherUserId,
      linkedHubSpotCompanyId,
      freePoolLink,
    });
    if (!ownerDecision.ok) return buildApprovalFailure(ownerDecision.message, 'hubspot_owner_guard');
    newAccountOwnerId = ownerDecision.ownerId;
  }

  if (!accountId) {
    const batchSource = (candidate.batch as { source?: string })?.source ?? 'manual';
    const accountSource = batchSource === 'agent_1' ? 'agent_1' : 'manual';
    const sourceTrace = candidate.source_trace as Record<string, unknown> | null ?? null;
    const newAccountMeta: Record<string, unknown> = {
      converted_from_candidate_id: id,
      batch_id: candidate.batch_id,
    };
    if (reviewStatus !== null && reviewStatus !== undefined) {
      newAccountMeta.source_trace = sourceTrace;
      newAccountMeta.source_key = sourceTrace?.sourceKey ?? null;
      newAccountMeta.source_provider = sourceTrace?.sourceProvider ?? null;
      newAccountMeta.review_flags_at_conversion = (candidate.review_flags as string[] | null) ?? null;
      newAccountMeta.commercial_fit_status = (candidate.commercial_fit_status as string | null) ?? null;
    }

    // Q3F-5BB.7E — corporate LinkedIn transferred to the new account (company
    // URL only; null when absent). Backward-compatible insert: retries without
    // linkedin_url if migration 096 has not been applied yet.
    const candidateLinkedInUrl = resolveCandidateAccountLinkedInUrl({
      metadata: candidate.metadata as Record<string, unknown> | null,
      linkedin_url: (candidate as Record<string, unknown>).linkedin_url,
    });

    const { data: newAccount, error: accountError } = await insertAccountWithLinkedInFallback<ConvertedAccountRow>(
      async (payload) => {
        const res = await supabase.from('accounts').insert(payload).select().single();
        return { data: res.data as ConvertedAccountRow | null, error: res.error };
      },
      {
        name: candidate.name,
        legal_name: candidate.legal_name ?? null,
        normalized_name: candidate.normalized_name ?? null,
        website: candidate.website ?? null,
        domain: candidate.domain ?? null,
        country: candidate.country ?? null,
        country_code: candidate.country_code ?? null,
        city: candidate.city ?? null,
        region: candidate.region ?? null,
        industry: candidate.industry ?? null,
        company_size: candidate.company_size ?? null,
        tax_identifier: candidate.tax_identifier ?? null,
        tax_identifier_type: candidate.tax_identifier_type ?? null,
        source: accountSource,
        pipeline_status: 'new',
        owner_id: requireOwnerForCreate(
          { chosenOwnerId: newAccountOwnerId, actorUserId: internalUserId },
          'la empresa',
        ),
        created_by: internalUserId,
        metadata: newAccountMeta,
      },
      candidateLinkedInUrl,
    );

    if (accountError || !newAccount) {
      // AGENT1-AUDIT-WS4 — el detalle de PostgREST se queda en el log del servidor.
      console.error('[approveAndConvertCandidateAction] insert de cuenta falló:', {
        candidateId: id,
        message: accountError?.message ?? 'sin datos',
      });
      return buildApprovalFailure('No se pudo crear la empresa en SellUp. Inténtalo de nuevo.', 'account_insert_failed');
    }

    accountId = newAccount.id;
    accountCreated = true;
    accountMeta = newAccountMeta;
    effects.accountId = newAccount.id;
    effects.accountCreated = true;
  }

  // AGENT1-AUDIT-WS4 — ¿se enlazó una cuenta que ya era de otra persona?
  const accountOwnerConflict = resolveExistingAccountOwnerConflict({
    accountCreated,
    existingOwnerId: existingAccountOwnerId,
    searcherUserId,
  });

  // 4. Resolver sincronización / vinculación a HubSpot (la ficha ya se resolvió antes de
  // crear la empresa: HUBSPOT-OWNER-GUARD-1).

  let isHubSpotConfigured = false;
  let hasWriteScope = false;
  let connectionError: string | undefined;

  try {
    const connTest = await testHubSpotConnection();
    isHubSpotConfigured = connTest.success;
    hasWriteScope = !!connTest.hubspotScopes?.canWriteCompanies;
    if (!connTest.success) {
      connectionError = connTest.message || connTest.error;
    }
  } catch (e) {
    connectionError = e instanceof Error ? e.message : 'Error al conectar con HubSpot';
  }

  let hubspotAttempted = false;
  let hubspotAction: 'created' | 'linked_existing' | 'skipped_possible_match' | 'skipped_not_configured' | 'failed' | 'not_required' = 'not_required';
  let hubspotCompanyId: string | null = null;
  let hubspotCompanyName: string | null = null;
  let hubspotError: string | null = null;
  let createResult: CreateHubSpotCompanyResult | null = null;
  let ownerMappingDetails: Record<string, unknown> | null = null;
  // AGENT1-AUDIT-WS4 — por qué la guarda previa a crear no dejó crear (si aplica).
  let preCreateBlock: Exclude<HubSpotPreCreateGuardResult, { allowed: true }> | null = null;

  // Caso A — match HubSpot confirmado
  if (hsStatus === 'match' || linkedHubSpotCompanyId) {
    hubspotAttempted = true;
    hubspotAction = 'linked_existing';
    hubspotCompanyId = linkedHubSpotCompanyId ?? null;
    hubspotCompanyName = linkTarget.source === 'sellup_account' && linkedHubSpotCompanyId !== matchedCompanyId
      ? null
      : matchedCompanyName ?? null;
  }
  // Caso B — possible_match HubSpot. HUBSPOT-FREE-POOL-SOURCE-1: también si HubSpot ya
  // tiene ese dominio (dos fichas, o de otro vendedor) o no respondió: nunca se crea a ciegas.
  else if (hsStatus === 'possible_match' || blocksHubSpotCreate(freePoolLink)) {
    hubspotAttempted = false;
    hubspotAction = 'skipped_possible_match';
    hubspotCompanyName = matchedCompanyName ?? null;
    if (freePoolLink && freePoolLink.kind !== 'link') {
      hubspotError = `hubspot_free_pool:${freePoolLink.kind}`;
    }
  }
  // Caso C / D — no_match HubSpot u otros estados (e.g. unchecked, error en validación previa)
  else {
    if (!isHubSpotConfigured || !hasWriteScope) {
      hubspotAttempted = false;
      hubspotAction = 'skipped_not_configured';
      hubspotError = connectionError ?? 'HubSpot no configurado o sin permisos de escritura';
    } else {
      // AGENT1-AUDIT-WS4 — guarda única antes de crear (la misma que la conversión
      // antigua): liquidación/inactividad + búsqueda EN VIVO en HubSpot, siempre.
      // Coincidencia ⇒ revisión humana; error o duda ⇒ no se crea (HubSpot queda
      // pendiente con el motivo a la vista en la ficha).
      const preCreate = await runApprovalHubSpotPreCreateGuard({
        name: candidate.name,
        legalName: candidate.legal_name ?? null,
        domain: candidate.domain ?? null,
        taxIdentifier: candidate.tax_identifier ?? null,
        countryCode: candidate.country_code ?? null,
        linkedinUrl: typeof candidate.linkedin_url === 'string' ? candidate.linkedin_url : null,
        reviewFlagsAtConversion: Array.isArray(accountMeta.review_flags_at_conversion)
          ? (accountMeta.review_flags_at_conversion as string[])
          : null,
        candidateReviewFlags: (candidate.review_flags as string[] | null) ?? null,
      });
      if (!preCreate.allowed) preCreateBlock = preCreate;
    }
    if (preCreateBlock) {
      hubspotAttempted = preCreateBlock.syncStatus !== 'blocked_inactive_or_liquidation';
      if (preCreateBlock.syncStatus === 'failed_lookup') {
        hubspotAction = 'failed';
        hubspotError = 'hubspot_precreate_lookup_failed';
        console.error('[approveAndConvertCandidateAction] búsqueda en vivo antes de crear falló; no se crea:', {
          candidateId: id,
          error: sanitizeHubSpotErrorMessage(preCreateBlock.error),
        });
      } else {
        hubspotAction = 'skipped_possible_match';
        hubspotError = preCreateBlock.syncStatus === 'blocked_duplicate'
          ? 'hubspot_precreate_live_match'
          : 'hubspot_precreate_inactive_or_liquidation';
      }
    } else if (isHubSpotConfigured && hasWriteScope) {
      hubspotAttempted = true;

      // Enriquecimiento y fallbacks para campos adicionales
      const enrichment = (candidate.metadata?.enrichment as Record<string, unknown> | null) ?? {};
      const webEnrichment = (enrichment.web as Record<string, unknown> | null) ?? {};

      const getLinkedInUrl = () => {
        if (candidate.linkedin_url) return candidate.linkedin_url;
        const meta = (candidate.metadata as Record<string, unknown> | null) ?? {};
        const importObj = meta.import as Record<string, unknown> | undefined;
        if (importObj?.linkedin_url && typeof importObj.linkedin_url === 'string') {
          return importObj.linkedin_url;
        }
        const externalObj = meta.external as Record<string, unknown> | undefined;
        if (externalObj?.linkedin_url && typeof externalObj.linkedin_url === 'string') {
          return externalObj.linkedin_url;
        }
        const validationObj = meta.validation as Record<string, unknown> | undefined;
        const normalizedKeys = validationObj?.normalized_keys as Record<string, unknown> | undefined;
        const normUrl = normalizedKeys?.normalized_linkedin_url;
        if (normUrl && typeof normUrl === 'string' && normUrl.includes('/company/')) {
          return normUrl;
        }
        return null;
      };
      const linkedinUrl = getLinkedInUrl();

      const publicDescObj = webEnrichment.public_description as Record<string, unknown> | null;
      const description =
        (publicDescObj?.text as string | undefined) ??
        (enrichment.description as string | undefined) ??
        (enrichment.public_description as string | undefined) ??
        ((candidate.metadata?.ai_evaluation as Record<string, unknown> | null)?.description as string | undefined) ??
        null;

      // HUBSPOT-ACCOUNT-SYNC-1 — el dueño en HubSpot es quien LANZÓ la búsqueda del
      // Agente 1 (creador del lote), no quien aprueba. Sin creador, cae en quien aprueba.
      // Directorio (cliente de servicio): la RLS no deja a un líder leer el correo
      // de su vendedor y la empresa nacía en HubSpot sin dueño. El alcance ya se
      // comprobó al decidir la candidata.
      const userRow = await loadDirectoryUser(searcherUserId);
      const userEmail = userRow?.email?.toLowerCase().trim() ?? '';
      const userFullName = userRow?.fullName ?? '';

      // Resolviendo el mapping dinámicamente desde Supabase
      let mappedOwnerId: string | null = null;
      let ownerMappingResolution: 'resolved_supabase' | 'missing_supabase' | 'error_supabase' | 'empty_email' = 'missing_supabase';

      if (!userEmail) {
        ownerMappingResolution = 'empty_email';
      } else {
        try {
          mappedOwnerId = await getHubSpotOwnerMapping(userEmail);
          if (mappedOwnerId) {
            ownerMappingResolution = 'resolved_supabase';
          } else {
            ownerMappingResolution = 'missing_supabase';
          }
        } catch (err) {
          console.error('[approveAndConvertCandidateAction] Error resolving owner mapping:', err);
          ownerMappingResolution = 'error_supabase';
        }
      }

      ownerMappingDetails = {
        email: userEmail,
        resolution: ownerMappingResolution,
        owner_id: mappedOwnerId,
      };

      // 16K-O FIX 2 — HubSpot nunca debe romper la conversión local. Si
      // createHubSpotCompany lanza, registramos 'failed' y continuamos para
      // completar la conversión en SellUp (sin dejar cuenta huérfana).
      try {
        createResult = await createHubSpotCompany({
          name: candidate.name,
          country: candidate.country ?? null,
          countryCode: candidate.country_code ?? null,
          taxIdentifier: candidate.tax_identifier ?? null,
          website: candidate.website ?? null,
          domain: candidate.domain ?? null,
          city: candidate.city ?? null,
          region: candidate.region ?? null,
          legalName: candidate.legal_name ?? null,
          numberOfEmployees: candidate.company_size ?? null,
          hubspotOwnerId: mappedOwnerId,
          linkedinUrl,
          industry: candidate.industry ?? null,
          description,
          approvedByEmail: mappedOwnerId ? null : userEmail,
          approvedByName: userFullName,
        });

        if (createResult.ok && createResult.hubspotCompanyId) {
          hubspotAction = 'created';
          hubspotCompanyId = createResult.hubspotCompanyId;
          hubspotCompanyName = candidate.name;
          effects.hubspotCompanyId = createResult.hubspotCompanyId;
          effects.hubspotCompanyCreated = true;
        } else {
          hubspotAction = 'failed';
          hubspotError = sanitizeHubSpotErrorMessage(createResult.error || 'Error al crear en HubSpot');
        }
      } catch (hubspotErr) {
        createResult = null;
        hubspotAction = 'failed';
        hubspotError = sanitizeHubSpotErrorMessage(hubspotErr);
        console.error('[approveAndConvertCandidateAction] HubSpot create threw (non-blocking):', hubspotError);
      }
    }
  }

  // HUBSPOT-FREE-POOL-SOURCE-1 — el vendedor pasa a ser el dueño en HubSpot, sólo si
  // la empresa SIGUE libre en este momento (bandera de escritura aparte).
  const freePoolClaim =
    freePoolLink?.kind === 'link' && hubspotAction === 'linked_existing' && hubspotCompanyId === freePoolLink.hubspotCompanyId
      ? await claimFreePoolCompanyForSeller({
          link: freePoolLink,
          nowIso: nowStr,
          resolveSellerHubSpotOwnerId: async () => {
            const sellerRow = await loadDirectoryUser(searcherUserId);
            return resolveLiveSellerHubSpotOwnerId(sellerRow?.email, getHubSpotOwnerMapping);
          },
        })
      : null;

  // 5. Aplicar cambios a las tablas en Supabase
  const accountMetadataPatch: Record<string, unknown> = {};
  if (freePoolClaim) accountMetadataPatch.hubspot_free_pool = freePoolClaim;
  else if (freePoolLink && freePoolLink.kind !== 'link') {
    // Por qué no se enlazó ni se creó en HubSpot (revisión humana).
    accountMetadataPatch.hubspot_free_pool = { outcome: freePoolLink.kind, checked_at: nowStr, detail: freePoolLink };
  }
  if (hubspotAction === 'created' || hubspotAction === 'linked_existing') {
    accountMetadataPatch.hubspot_sync_status = 'synced';
    accountMetadataPatch.hubspot_sync_method = 'auto';
    accountMetadataPatch.hubspot_sync_attempted_at = nowStr;
    accountMetadataPatch.hubspot_synced_at = nowStr;
    accountMetadataPatch.hubspot_company_id = hubspotCompanyId;
    accountMetadataPatch.hubspot_match_status_at_sync = hubspotAction === 'created' ? 'no_match' : 'match';
    accountMetadataPatch.hubspot_sync_source = 'candidate_conversion';
    accountMetadataPatch.hubspot_sync = {
      status: 'synced',
      company_id: hubspotCompanyId,
      synced_at: nowStr,
      owner_mapping_status: hubspotAction === 'created' ? (createResult?.ownerMappingStatus ?? 'mapped') : 'skipped',
      owner_assigned: createResult?.owner_assigned ?? false,
      owner_id: createResult?.owner_id ?? null,
      owner_email: createResult?.owner_email ?? null,
      account_executive_assigned: createResult?.account_executive_assigned ?? false,
      account_executive_property: createResult?.account_executive_property ?? null,
      account_executive_value: createResult?.account_executive_value ?? null,
      lifecyclestage_sent: 'marketingqualifiedlead',
      properties_sent: createResult?.properties_sent ?? null,
      properties_skipped: createResult?.properties_skipped ?? null,
      warnings: createResult?.warnings ?? [],
    };
  } else if (preCreateBlock) {
    // AGENT1-AUDIT-WS4 — la guarda previa a crear frenó la creación.
    accountMetadataPatch.hubspot_sync_status = preCreateBlock.syncStatus;
    accountMetadataPatch.hubspot_sync_blocked_reason = preCreateBlock.reason;
    accountMetadataPatch.hubspot_sync_method = 'auto';
    accountMetadataPatch.hubspot_sync_attempted_at = nowStr;
    if (preCreateBlock.syncStatus === 'blocked_duplicate') {
      accountMetadataPatch.hubspot_live_match_company_ids = preCreateBlock.companyIds;
      accountMetadataPatch.hubspot_live_match_by = preCreateBlock.matchedBy;
    } else if (preCreateBlock.syncStatus === 'failed_lookup') {
      accountMetadataPatch.hubspot_sync_error = sanitizeHubSpotErrorMessage(preCreateBlock.error);
    }
  } else if (hubspotAction === 'skipped_possible_match') {
    accountMetadataPatch.hubspot_sync_status = 'blocked_duplicate';
    accountMetadataPatch.hubspot_sync_blocked_reason = 'skipped_possible_match';
    accountMetadataPatch.hubspot_sync_method = 'auto';
    accountMetadataPatch.hubspot_sync_attempted_at = nowStr;
  } else if (hubspotAction === 'skipped_not_configured') {
    accountMetadataPatch.hubspot_sync_status = 'skipped_no_connection';
    accountMetadataPatch.hubspot_sync_method = 'auto';
    accountMetadataPatch.hubspot_sync_attempted_at = nowStr;
  } else if (hubspotAction === 'failed') {
    accountMetadataPatch.hubspot_sync_status = 'failed_create';
    accountMetadataPatch.hubspot_sync_method = 'auto';
    accountMetadataPatch.hubspot_sync_attempted_at = nowStr;
    accountMetadataPatch.hubspot_sync_error = hubspotError?.slice(0, 200) || 'unknown';
  }

  // Perú.5I — propagate pe_sunat_bulk from candidate to account metadata if present
  const candidateMetaForSunat = (candidate.metadata || {}) as Record<string, unknown>;
  const updatedAccountMetadata = mergePeruSunatMetadataIntoAccountMetadata(
    { ...accountMeta, ...accountMetadataPatch },
    candidateMetaForSunat,
  );

  const accountUpdates: Record<string, unknown> = {
    metadata: updatedAccountMetadata,
    updated_at: nowStr,
  };

  // AGENT1-AUDIT-WS4 — nunca se pisa un `hubspot_company_id` que la cuenta ya tenía.
  if (hubspotCompanyId && !existingAccountHubSpotCompanyId) {
    accountUpdates.hubspot_company_id = hubspotCompanyId;
  }

  const { error: accountUpdateError } = await accountsDb
    .from('accounts')
    .update(accountUpdates)
    .eq('id', accountId);
  if (accountUpdateError) {
    console.error('[approveAndConvertCandidateAction] no se pudo actualizar la cuenta tras aprobar:', {
      candidateId: id,
      accountId,
      message: accountUpdateError.message,
    });
  }

  // HUBSPOT-ACCOUNT-SYNC-1 — responsable + lo que HubSpot ya sabe de la empresa
  // (industria, tamaño, NIT… sólo lo vacío) y, después de responder, las fuentes
  // oficiales gratuitas del Agente 1. Nunca rompe la aprobación.
  await completeConvertedAccount({
    accountId,
    hubspotCompanyId: hubspotCompanyId ?? null,
    searcherUserId,
    // ALWAYS-OWNER-ON-CREATE-1 — la empresa recién creada nace con responsable
    // provisional (quien buscó): el dueño de HubSpot, si es usuario de SellUp, manda.
    ownerIsProvisional: accountCreated,
    // AUDIT-HARDENING-1 — la ficha enlazada estaba LIBRE en HubSpot y la toma no se
    // escribió (bandera apagada, sin mapeo, error, la tomó otro): su dueño en HubSpot
    // es el vendedor anterior y no debe quitarle la empresa a quien la aprobó.
    ignoreHubSpotOwner:
      freePoolLink?.kind === 'link' &&
      hubspotCompanyId === freePoolLink.hubspotCompanyId &&
      freePoolClaim?.owner_written !== true,
    actorUserId: internalUserId,
    nowIso: nowStr,
  });

  // Formatear candidate.metadata.hubspot_sync para compatibilidad del panel de detalle
  const candidateHubspotSync: Record<string, unknown> = {
    status: preCreateBlock ? preCreateBlock.syncStatus :
            hubspotAction === 'created' || hubspotAction === 'linked_existing' ? 'synced' :
            hubspotAction === 'skipped_possible_match' ? 'blocked_duplicate' :
            hubspotAction === 'skipped_not_configured' ? 'skipped_no_connection' :
            hubspotAction === 'failed' ? 'failed_create' : 'skipped_flag_off',
    company_id: hubspotCompanyId ?? null,
    blocked_reason: preCreateBlock ? preCreateBlock.reason :
                    hubspotAction === 'skipped_possible_match' ? 'skipped_possible_match' :
                    hubspotAction === 'skipped_not_configured' ? 'HubSpot no está configurado' :
                    hubspotAction === 'failed' ? hubspotError : null,
    synced_at: hubspotAction === 'created' || hubspotAction === 'linked_existing' ? nowStr : null,
    owner_assigned: createResult?.owner_assigned ?? false,
    owner_id: createResult?.owner_id ?? null,
    owner_email: createResult?.owner_email ?? null,
    account_executive_assigned: createResult?.account_executive_assigned ?? false,
    account_executive_property: createResult?.account_executive_property ?? null,
    account_executive_value: createResult?.account_executive_value ?? null,
    lifecyclestage_sent: hubspotAction === 'created' ? 'marketingqualifiedlead' : null,
    properties_sent: createResult?.properties_sent ?? null,
    properties_skipped: createResult?.properties_skipped ?? null,
    warnings: createResult?.warnings ?? [],
  };

  // 16K-O FIX 1 — origen de la cuenta para audit/metadata
  const sellupAccountSource: 'created' | 'matched_existing' | 'linked_existing' = accountCreated
    ? 'created'
    : accountMatchedBy
      ? 'matched_existing'
      : 'linked_existing';

  const approvalMetadata = {
    approved_at: nowStr,
    approved_by: internalUserId,
    sellup: {
      account_created: accountCreated,
      account_id: accountId,
      action: sellupAccountSource,
      account_source: sellupAccountSource,
      matched_by: accountMatchedBy,
      linked_to_other_owner: accountOwnerConflict.linkedToOtherOwner,
      existing_owner_id: accountOwnerConflict.existingOwnerId,
    },
    // AGENT1-AUDIT-WS4 — las comprobaciones guardadas estaban desactualizadas
    // (cambió el NIT) y se ignoraron: todo se decidió en vivo.
    duplicate_check_stale_at_approval: duplicateCheckStale,
    hubspot: {
      attempted: hubspotAttempted,
      link_source: hubspotAction === 'linked_existing' ? linkTarget.source : null,
      action: hubspotAction,
      company_id: hubspotCompanyId ?? undefined,
      company_name: hubspotCompanyName ?? undefined,
      error: hubspotError ?? undefined,
      owner_assigned: createResult?.owner_assigned ?? false,
      owner_id: createResult?.owner_id ?? null,
      owner_email: createResult?.owner_email ?? null,
      account_executive_assigned: createResult?.account_executive_assigned ?? false,
      account_executive_property: createResult?.account_executive_property ?? null,
      account_executive_value: createResult?.account_executive_value ?? null,
      properties_sent: createResult?.properties_sent ?? null,
      properties_skipped: createResult?.properties_skipped ?? null,
      warnings: createResult?.warnings ?? [],
      synced_at: nowStr,
    },
  };

  // AGENT1-AUDIT-WS4 — se escribe SIN el candado (soltarlo es parte del éxito).
  const candidateMeta = stripApprovalLock(candidate.metadata as Record<string, unknown> | null);
  const updatedCandidateMeta = {
    ...candidateMeta,
    approval: approvalMetadata,
    hubspot_sync: candidateHubspotSync,
  };

  const candidateUpdates: Record<string, unknown> = {
    status: 'converted_to_account',
    converted_account_id: accountId,
    reviewed_by: internalUserId,
    reviewed_at: nowStr,
    metadata: updatedCandidateMeta,
    updated_at: nowStr,
  };

  if (reviewStatus !== null && reviewStatus !== undefined) {
    candidateUpdates.review_status = (hubspotAction === 'created' || hubspotAction === 'linked_existing')
      ? 'synced_to_hubspot'
      : 'approved';
  }

  // Q3F-5AW.2 (Phase 1) — UPDATE condicional optimista sobre el status esperado.
  // Evita la doble conversión concurrente del mismo candidate.id: solo una
  // operación puede transicionar el status; el resto detecta 0 filas y resuelve
  // idempotentemente (o reporta conflicto de concurrencia controlado).
  const conversionUpdate = await applyOptimisticCandidateConversionUpdate(supabase, {
    candidateId: id,
    expectedStatus: originalCandidateStatus,
    updates: candidateUpdates,
    // AGENT1-AUDIT-WS4 — sólo quien tiene el candado puede convertir.
    lockToken,
  });

  if (conversionUpdate.outcome === 'update_failed') {
    // La base falló al cerrar la conversión: quien llama anota lo creado como
    // huérfano y suelta el candado.
    return buildApprovalFailure(
      'No se pudo completar la aprobación en SellUp. Inténtalo de nuevo.',
      'candidate_update_failed',
    );
  }

  if (conversionUpdate.outcome === 'idempotent_success' && (effects.accountCreated || effects.hubspotCompanyCreated)) {
    // AGENT1-AUDIT-WS4 — otra operación convirtió el candidato mientras ESTA ya
    // había creado cosas: no es un éxito idempotente, es un huérfano.
    return buildApprovalFailure(
      'Otra operación aprobó este prospecto al mismo tiempo. Lo creado aquí quedó registrado para revisión.',
      'concurrent_conversion',
    );
  }

  if (conversionUpdate.outcome === 'idempotent_success') {
    return {
      success: true,
      sellup: {
        approved: true,
        account_created: false,
        account_id: conversionUpdate.accountId ?? undefined,
        status: 'approved',
      },
      hubspot: { attempted: false, action: 'not_required' },
      message:
        'Este candidato ya había sido convertido por otra operación; se devuelve el resultado idempotente sin registrar una segunda conversión.',
    };
  }

  if (conversionUpdate.outcome === 'concurrency_conflict') {
    return {
      success: false,
      sellup: { approved: false, account_created: false, status: 'failed' },
      hubspot: {
        attempted: false,
        action: 'failed',
        error: 'Conflicto de concurrencia al aprobar el candidato',
      },
      message:
        'Otra operación cambió el estado de este candidato mientras se aprobaba. Recárgalo e inténtalo de nuevo.',
    };
  }

  // 6. Registrar logs de auditoría
  try {
    await logProspectCandidateAudit({
      batchId: candidate.batch_id,
      candidateId: id,
      actorUserId: internalUserId,
      actionType: 'candidate_approved',
      details: { candidate_name: candidate.name },
    });

    await logProspectCandidateAudit({
      batchId: candidate.batch_id,
      candidateId: id,
      actorUserId: internalUserId,
      actionType: 'candidate_converted_to_account',
      details: {
        candidate_name: candidate.name,
        account_id: accountId,
        account_source: sellupAccountSource,
        matched_by: accountMatchedBy,
        linked_to_other_owner: accountOwnerConflict.linkedToOtherOwner,
        existing_owner_id: accountOwnerConflict.existingOwnerId,
        ...(ownerMappingDetails ? { hubspot_owner_mapping: ownerMappingDetails } : {}),
      },
    });
  } catch (auditErr) {
    console.warn('[approveAndConvertCandidateAction] Non-critical audit error:', auditErr);
  }

  // 7. Post-approval source enrichment trigger (detrás de flag, non-blocking)
  // AGENT1-AUDIT-WS4 — `after()` (Next) en vez de `void`: la plataforma espera a
  // que termine después de responder, en vez de poder congelar la función con la
  // promesa a medias.
  if (isPostApprovalSourceEnrichmentEnabled()) {
    const enrichmentAccountId = accountId!;
    after(async () => {
      try {
        await triggerPostApprovalEnrichment({
          candidate: candidate as unknown as Record<string, unknown>,
          candidateId: id,
          batchId: candidate.batch_id,
          accountId: enrichmentAccountId,
          internalUserId,
          supabase,
        });
      } catch (err) {
        console.error('[approveAndConvertCandidateAction] enriquecimiento posterior falló:', err);
      }
    });
  }

  revalidatePath(`/prospect-batches/${candidate.batch_id}`);
  revalidatePath('/accounts');

  let responseMessage = '';
  if (hubspotAction === 'created') {
    if (createResult?.owner_assigned === false || createResult?.ownerMappingStatus === 'skipped_missing_mapping') {
      responseMessage = 'Candidato aprobado y empresa creada en HubSpot, pero no se encontró owner para asignar.';
    } else {
      responseMessage = 'Candidato aprobado y empresa creada en HubSpot.';
    }
    if (createResult?.properties_skipped && createResult.properties_skipped.length > 0) {
      responseMessage += ' Algunos campos no existen en HubSpot y fueron omitidos.';
    }
  } else if (hubspotAction === 'linked_existing') {
    responseMessage = 'Candidato aprobado y vinculado a empresa existente en HubSpot.';
  } else if (hubspotAction === 'skipped_possible_match') {
    responseMessage = 'Candidato aprobado en SellUp, pero HubSpot requiere revisión por posible coincidencia.';
  } else if (hubspotAction === 'skipped_not_configured') {
    responseMessage = 'Candidato aprobado en SellUp. HubSpot no está configurado.';
  } else if (hubspotAction === 'failed') {
    responseMessage = `Candidato aprobado en SellUp, pero falló la creación en HubSpot.`;
  } else {
    responseMessage = 'Candidato aprobado en SellUp.';
  }
  if (preCreateBlock?.syncStatus === 'blocked_inactive_or_liquidation') {
    responseMessage = 'Candidato aprobado en SellUp. No se creó en HubSpot: la empresa tiene señal de liquidación o inactividad.';
  } else if (preCreateBlock?.syncStatus === 'blocked_duplicate') {
    responseMessage = 'Candidato aprobado en SellUp. No se creó en HubSpot: ya existe una empresa igual; requiere revisión.';
  } else if (preCreateBlock?.syncStatus === 'failed_lookup') {
    responseMessage = 'Candidato aprobado en SellUp. HubSpot quedó pendiente: no se pudo comprobar si la empresa ya existe.';
  }
  if (duplicateCheckStale) {
    responseMessage += ' Las comprobaciones de duplicados estaban desactualizadas (cambió el NIT) y se repitieron en vivo.';
  }
  if (accountOwnerConflict.linkedToOtherOwner) {
    responseMessage += ' La empresa ya existía en SellUp a nombre de otra persona; no se cambió su responsable.';
  }

  return {
    success: true,
    sellup: {
      approved: true,
      account_created: accountCreated,
      account_id: accountId,
      status: 'approved',
      linked_to_other_owner: accountOwnerConflict.linkedToOtherOwner,
      existing_owner_id: accountOwnerConflict.existingOwnerId,
    },
    hubspot: {
      attempted: hubspotAttempted,
      action: hubspotAction,
      company_id: hubspotCompanyId ?? undefined,
      company_name: hubspotCompanyName ?? undefined,
      // AGENT1-AUDIT-WS4 — código genérico; el detalle saneado queda en la metadata.
      error: hubspotAction === 'failed'
        ? 'hubspot_sync_failed'
        : hubspotAction === 'skipped_not_configured'
          ? 'hubspot_not_configured'
          : hubspotError ?? undefined,
    },
    message: responseMessage,
  };
}

// ── Usuarios para selectores ──────────────────────────────────

/** Igual que en Empresas: según el rol (admin, manager, líder y Growth: todos; vendedor: sólo él). */
export async function getActiveUsers(): Promise<InternalUserOption[]> {
  await requireActiveUser();
  return (await listAssignableUsers()) as InternalUserOption[];
}

// ── Auditoría de un lote ──────────────────────────────────────

export async function getBatchAudit(batchId: string): Promise<ProspectCandidateAudit[]> {
  await requireActiveUser();
  if (!(await isBatchInScope(batchId))) return [];
  const supabase = await createClient();

  const { data } = await supabase
    .from('prospect_candidate_audit')
    .select('*')
    .eq('batch_id', batchId)
    .order('created_at', { ascending: false });

  // Autor por el directorio (la RLS no deja a un no-admin leer a otra persona).
  const rows = (data ?? []) as ProspectCandidateAudit[];
  const actors = await loadDirectoryUsers(rows.map((row) => row.actor_user_id));
  return rows.map((row) => {
    const actor = row.actor_user_id ? actors.get(row.actor_user_id) : undefined;
    return { ...row, actor: actor ? { full_name: actor.fullName, email: actor.email ?? '' } : null };
  });
}

// ── Cambio de estado de lote (shortcut) ───────────────────────

export async function changeBatchStatus(id: string, status: BatchStatus): Promise<void> {
  await updateProspectBatch(id, { status });
}

// ── Agente 1: Generación asistida de empresas candidatas ──────

export interface GenerateAIBatchInput {
  country: string;
  countryCode: string;
  industry: string;
  targetCount: number;
  searchDepth: 'basic' | 'standard';
  /** Hito 16AJ.6 — apagado por defecto. Si true, ejecuta preflight read-only de fuentes estructuradas. */
  structuredSourcePreflight?: boolean;
  /** Hito 16AJ.6 — fuente explícita. Si omitido, se resuelve por countryCode. */
  structuredSourceKey?: string | null;
  /** Hito 16AJ.9 — Crear también lote estructurado */
  createStructuredSourceBatch?: boolean;
  /** Hito 16AK.2D — Página de paginación RUES (1-5). Default: 1. Solo en modo manual. */
  structuredSourcePage?: number;
  /** Hito 16AK.7C — Si true, auto-pagina RUES (páginas 1–5) hasta encontrar candidatos nuevos. */
  structuredSourcePageAuto?: boolean;
}

export interface GenerateAIBatchResult {
  ok?: boolean;
  batchId: string | null;
  candidatesCreated: number;
  estimatedCostUsd: number;
  /** Hito 16AJ.6 — presente solo si structuredSourcePreflight=true. Read-only, no escribe candidatos. */
  structuredSourcePreflight?: SourceDiscoveryPreflightResult;
  /** Hito 16AJ.9 — Lote estructurado creado opcionalmente */
  structuredSourceBatch?: {
    ok: boolean;
    batchId?: string | null;
    sourceKey?: string;
    candidatesWritten?: number;
    candidatesSkipped?: number;
    warnings?: string[];
    errors?: string[];
    /** Hito 16AK.7C — página efectiva usada */
    pageUsed?: number;
    /** Hito 16AK.7C — páginas revisadas en auto-paginación */
    pagesScanned?: number[];
    /** Hito 16AK.7C — true si se usó auto-paginación */
    autoMode?: boolean;
  };
  /** Hito 16AK.10 — Estrategia de fuentes aplicada en esta generación */
  sourceStrategy?: 'official_source_satisfied' | 'official_plus_commercial' | 'commercial_fallback' | 'commercial_only' | 'no_useful_candidates' | 'official_source_only_no_useful_candidates';
  /** Hito 16AK.10 — Disposición de la fuente comercial (Apollo) */
  commercialBatch?: {
    skipped: boolean;
    reason?: 'official_source_satisfied' | 'official_source_failed' | 'insufficient_official_results' | 'chile_preview_no_apollo';
    batchId?: string | null;
  };
  message?: string;
  omittedCandidatesCount?: number;
  usefulCandidatesCount?: number;
  /**
   * A1-LEGACY-PATH-FENCE-1 — present and true when the legacy path gate refused
   * to run. Zero batch, zero agent run, zero provider call, zero credits.
   */
  blocked?: boolean;
  /** Static reason code for a blocked legacy invocation. No PII. */
  blockedReason?: LegacyPathBlockedReason;
}

export async function runProspectPreflight(params: {
  country: string;
  countryCode: string;
  industry: string;
  targetCount: number;
  searchDepth: 'basic' | 'standard';
}): Promise<SourceDiscoveryPreflightResult> {
  await requireActiveUser();
  return await runAgentSourceDiscoveryPreflight({
    countryCode: params.countryCode,
    country: params.country,
    industry: params.industry,
    targetCount: Math.min(params.targetCount, 5),
    searchDepth: params.searchDepth,
    enabled: true,
  });
}

export async function generateAIProspectBatch(
  input: GenerateAIBatchInput
): Promise<GenerateAIBatchResult> {
  const { internalUserId } = await requireActiveUser();

  if (!input.country || !input.countryCode) {
    throw new Error('País requerido para la generación asistida');
  }
  if (!input.industry) {
    throw new Error('Industria requerida para la generación asistida');
  }
  const isColombia = input.countryCode === 'CO';
  const isChileInput = input.countryCode === 'CL';
  const minTargetCount = (isColombia || isChileInput) ? 5 : 10;
  if (input.targetCount < minTargetCount || input.targetCount > MVP_MAX_CANDIDATES) {
    throw new Error(`La cantidad debe estar entre ${minTargetCount} y ${MVP_MAX_CANDIDATES}`);
  }

  // ── A1-LEGACY-PATH-FENCE-1: legacy capability gate (P0) ────────────────────
  // This action is the legacy Agente 1 CTA surface. Its only runtime caller was
  // the legacy form, which the experience resolver no longer selects — but the
  // action is a server action, so it stays directly invocable. The gate below is
  // therefore the authoritative defence, and it MUST run before the first write:
  // everything after this point creates batches, agent runs, provider calls and
  // usage logs.
  //
  // `impliesApollo` mirrors the branch selection immediately below: the writer
  // pipeline runs on Tavily, the legacy path calls Apollo.
  const legacyGate = await evaluateLegacyApolloPathGate(
    { impliesApollo: !isWriterPipelineCTAEnabled() },
    {
      isAdmin: resolveIsAdminForLegacyGate,
      isLegacyCapabilityEnabled: isLegacyApolloProspectGenerationEnabled,
      isApolloCompanySearchEnabled,
      logBlocked: logLegacyPathBlocked,
    },
  );
  if (!legacyGate.allowed) {
    return buildLegacyPathBlockedResult(legacyGate.reason);
  }

  // ── Feature flag: writer pipeline (flujo B) ────────────────────────────────
  if (isWriterPipelineCTAEnabled()) {
    console.log('[generateAIProspectBatch] execution_path=writer_pipeline_cta provider=tavily');

    const now = new Date();
    const batchName = `IA CTA · ${input.country} · ${input.industry} · ${formatInAppZone(now, { day: '2-digit', month: 'short', year: 'numeric' })}`;

    const writerInput = buildIncrementalSearchInputFromCTAInput(input, internalUserId, batchName, 'tavily');
    const writerResult = await runIncrementalProspectingSearch(writerInput);

    if (!writerResult.batchId) {
      const firstWarning = writerResult.warnings[0] ?? 'El pipeline writer no pudo generar candidatos';
      throw new Error(firstWarning);
    }

    // Stamp CTA metadata on batch — non-critical, best-effort
    try {
      const supabase = await createClient();
      const { data: batchRow } = await supabase
        .from('prospect_batches')
        .select('metadata')
        .eq('id', writerResult.batchId)
        .single();
      if (batchRow) {
        const existingMeta = (batchRow.metadata as Record<string, unknown>) ?? {};
        await supabase
          .from('prospect_batches')
          .update({ metadata: { ...existingMeta, ...buildWriterPipelineCTABatchMetadata() } })
          .eq('id', writerResult.batchId);
      }
    } catch (err) {
      console.warn('[generateAIProspectBatch] Non-critical: could not stamp CTA metadata on batch', err);
    }

    console.log(`[generateAIProspectBatch] execution_path=writer_pipeline_cta batch_id=${writerResult.batchId} candidates_persisted=${writerResult.candidatesCreated ?? 0}`);

    revalidatePath('/prospect-batches');
    revalidatePath('/prospects');
    revalidatePath(`/prospect-batches/${writerResult.batchId}`);

    return {
      ok: true,
      batchId: writerResult.batchId,
      candidatesCreated: writerResult.candidatesCreated ?? writerResult.usefulCandidatesCount,
      estimatedCostUsd: 0,
      message: `Writer pipeline CTA: ${writerResult.candidatesCreated ?? 0} candidatos generados`,
    };
  }

  // ── Legacy Apollo path (flag off — default) ────────────────────────────────
  console.log('[generateAIProspectBatch] execution_path=legacy_apollo');

  const result = await runProspectGenerationAgent({
    country: input.country,
    countryCode: input.countryCode,
    industry: input.industry,
    targetCount: input.targetCount,
    searchDepth: input.searchDepth,
    internalUserId,
    structuredSourcePreflight: input.structuredSourcePreflight ?? false,
    structuredSourceKey: input.structuredSourceKey ?? null,
    createStructuredSourceBatch: input.createStructuredSourceBatch ?? false,
    structuredSourcePage: input.structuredSourcePage ?? 1,
    structuredSourcePageAuto: input.structuredSourcePageAuto ?? false,
  });

  if (!result.success) {
    throw new Error(result.error ?? 'El agente no pudo generar candidatos');
  }

  revalidatePath('/prospect-batches');
  revalidatePath('/prospects');
  if (result.batchId) {
    revalidatePath(`/prospect-batches/${result.batchId}`);
  }
  if (result.structuredSourceBatch?.batchId) {
    revalidatePath(`/prospect-batches/${result.structuredSourceBatch.batchId}`);
  }

  return {
    ok: result.ok,
    batchId: result.batchId,
    candidatesCreated: result.candidatesCreated,
    estimatedCostUsd: result.estimatedCostUsd,
    structuredSourcePreflight: result.structuredSourcePreflight,
    structuredSourceBatch: result.structuredSourceBatch,
    sourceStrategy: result.sourceStrategy,
    commercialBatch: result.commercialBatch,
    message: result.message,
    omittedCandidatesCount: result.omittedCandidatesCount,
    usefulCandidatesCount: result.usefulCandidatesCount,
  };
}

// ── Agente 1 (Tavily): Búsqueda web multi-query ───────────────

export interface GenerateTavilyBatchInput {
  country: string;
  countryCode: string;
  industry: string;
}

const TAVILY_TARGET_COUNT = 10;

export interface GenerateTavilyBatchResult {
  batchId: string;
  candidatesCreated: number;
  status: string;
}

export async function generateTavilyProspectBatch(
  input: GenerateTavilyBatchInput
): Promise<GenerateTavilyBatchResult> {
  const { internalUserId } = await requireActiveUser();

  // AGENT1-AUDIT-WS4 — server action sin bandera ni tope de gasto: cualquier
  // usuario activo podía disparar Tavily. Su único llamador
  // (`GenerateTavilyBatchDrawer`) no está montado en ninguna pantalla; el
  // camino vivo es el asistente, con su propia reserva de presupuesto. Fail-
  // closed: sólo admin, y sólo si la cuota de Tavily en Proveedores lo permite.
  if (!(await resolveIsAdminForLegacyGate())) {
    throw new Error('Acceso restringido: se requiere rol admin');
  }
  const tavilyQuota = await checkProviderQuotaAvailable('tavily').catch((err) => {
    console.error('[generateTavilyProspectBatch] no se pudo leer la cuota de Tavily:', err);
    return null;
  });
  if (!tavilyQuota?.allowed) {
    throw new Error('No hay cuota disponible de búsqueda web este mes.');
  }

  if (!input.country || !input.countryCode) {
    throw new Error('País requerido para la búsqueda web');
  }
  if (!input.industry) {
    throw new Error('Industria requerida para la búsqueda web');
  }

  const now = new Date();
  const batchName = `IA web · ${input.country} · ${input.industry} · ${formatInAppZone(now, { day: '2-digit', month: 'short', year: 'numeric' })}`;

  const result = await runIncrementalProspectingSearch({
    country: input.country,
    countryCode: input.countryCode,
    industry: input.industry,
    webSearchProvider: 'tavily',
    targetInternal: TAVILY_TARGET_COUNT,
    dryRun: false,
    triggeredByUserId: internalUserId,
    ownerId: internalUserId,
    batchName,
  });

  if (!result.batchId) {
    const firstWarning = result.warnings[0] ?? 'La búsqueda incremental no pudo generar candidatos';
    throw new Error(firstWarning);
  }

  revalidatePath('/prospect-batches');
  revalidatePath(`/prospect-batches/${result.batchId}`);

  return {
    batchId: result.batchId,
    candidatesCreated: result.candidatesCreated ?? result.usefulCandidatesCount,
    status: result.metadata.stopped_reason,
  };
}

// ── Rollback lógico de conversión candidate → account ─────────

export async function rollbackCandidateAccountConversionAction(
  candidateId: string,
  reason: string
): Promise<{
  ok: boolean;
  candidateId?: string;
  accountId?: string;
  accountRolledBack?: boolean;
  candidateStatus?: string;
  error?: string;
}> {
  try {
    const { internalUserId } = await requireAdmin();
    const supabase = await createClient();

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!candidateId || !uuidRegex.test(candidateId)) {
      return { ok: false, error: 'ID de candidato inválido' };
    }

    const trimmedReason = reason?.trim();
    if (!trimmedReason) {
      return { ok: false, error: 'El motivo del rollback es obligatorio' };
    }

    // 1. Leer candidato
    const { data: candidate } = await supabase
      .from('prospect_candidates')
      .select('id, batch_id, name, status, review_status, source_primary, converted_account_id, commercial_trace, metadata')
      .eq('id', candidateId)
      .single();

    if (!candidate) {
      return { ok: false, error: 'Candidato no encontrado' };
    }

    // 2. Validar estado del candidato
    if (candidate.status !== 'converted_to_account') {
      return {
        ok: false,
        error: `Solo se puede revertir una conversión. El candidato está en estado: ${candidate.status}`,
      };
    }

    if (!candidate.converted_account_id) {
      return { ok: false, error: 'El candidato no tiene account vinculada para revertir' };
    }

    // 3. Validar que es candidato estructurado
    const candidateRaw = candidate as typeof candidate & Record<string, unknown>;
    const candidateReviewStatus = candidateRaw.review_status as string | null | undefined;
    const candidateSource = candidateRaw.source_primary as string | null | undefined;
    const isStructured = candidateReviewStatus !== null && candidateReviewStatus !== undefined;
    const isStructuredSource = candidateSource === 'socrata_colombia' || candidateSource === 'denue_mexico';

    if (!isStructured && !isStructuredSource) {
      return {
        ok: false,
        error: 'Esta acción solo aplica a candidatos de fuentes estructuradas oficiales (RUES, DENUE)',
      };
    }

    const accountId = candidate.converted_account_id;

    // 4. Leer account
    const { data: account } = await supabase
      .from('accounts')
      .select('id, name, hubspot_company_id, metadata')
      .eq('id', accountId)
      .single();

    if (!account) {
      return { ok: false, error: 'La cuenta vinculada no fue encontrada' };
    }

    // 5. Bloquear si ya tiene rollback aplicado
    const accountMeta = (account.metadata as Record<string, unknown>) ?? {};
    if (accountMeta.rollback_logical === true) {
      return {
        ok: false,
        error: 'Esta conversión ya fue revertida previamente',
      };
    }

    // 6. Bloquear si la account está sincronizada a HubSpot
    if (account.hubspot_company_id) {
      return {
        ok: false,
        error: 'No se puede revertir una cuenta ya sincronizada con HubSpot desde este flujo.',
      };
    }
    // También revisar metadata por si hay referencia HubSpot en metadata
    if (accountMeta.hubspot_id || accountMeta.hubspot_company_id) {
      return {
        ok: false,
        error: 'No se puede revertir una cuenta con referencia HubSpot en metadata.',
      };
    }

    const nowStr = new Date().toISOString();

    // 7. Actualizar account — rollback lógico en metadata
    const updatedAccountMeta: Record<string, unknown> = {
      ...accountMeta,
      rollback_logical: true,
      rollback_scope: 'candidate_to_account_conversion',
      rollback_reason: trimmedReason,
      rollback_by: internalUserId,
      rollback_at: nowStr,
      converted_candidate_id: candidateId,
      operational_status: 'rolled_back',
      hidden_from_active_pipeline: true,
    };

    const { error: accountUpdateError } = await supabase
      .from('accounts')
      .update({
        metadata: updatedAccountMeta,
        updated_at: nowStr,
      })
      .eq('id', accountId);

    if (accountUpdateError) {
      return {
        ok: false,
        error: `Error al marcar la cuenta como rollback: ${accountUpdateError.message}`,
      };
    }

    // 8. Actualizar candidato — vuelve a approved, commercial_trace registra rollback
    // Se conserva converted_account_id para trazabilidad (Opción C)
    const existingTrace = ((candidateRaw.commercial_trace) as Record<string, unknown> | null) ?? {};
    const updatedTrace: Record<string, unknown> = {
      ...existingTrace,
      conversionRollback: true,
      conversionRollbackAt: nowStr,
      conversionRollbackBy: internalUserId,
      conversionRollbackReason: trimmedReason,
      rolledBackAccountId: accountId,
    };

    const candidateUpdates: Record<string, unknown> = {
      status: 'approved',
      commercial_trace: updatedTrace,
      updated_at: nowStr,
    };

    // Mantener review_status en approved si era estructurado
    if (isStructured) {
      candidateUpdates.review_status = 'approved';
    }

    const { error: candidateUpdateError } = await supabase
      .from('prospect_candidates')
      .update(candidateUpdates)
      .eq('id', candidateId);

    if (candidateUpdateError) {
      return {
        ok: false,
        error: `Error al actualizar el candidato: ${candidateUpdateError.message}`,
      };
    }

    // 9. Audit log
    try {
      await logProspectCandidateAudit({
        batchId: candidate.batch_id,
        candidateId,
        actorUserId: internalUserId,
        actionType: 'candidate_updated',
        details: {
          candidate_name: candidate.name,
          action: 'conversion_rollback',
          rolled_back_account_id: accountId,
          rollback_reason: trimmedReason,
          previous_status: 'converted_to_account',
          new_status: 'approved',
        },
      });
    } catch (auditErr) {
      console.warn('[rollbackCandidateAccountConversionAction] Audit non-critical failure:', auditErr);
    }

    revalidatePath(`/prospect-batches/${candidate.batch_id}`);
    revalidatePath('/accounts');

    return {
      ok: true,
      candidateId,
      accountId,
      accountRolledBack: true,
      candidateStatus: 'approved',
    };
  } catch (err) {
    console.error('[rollbackCandidateAccountConversionAction] Unexpected error:', err);
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Error inesperado al aplicar rollback',
    };
  }
}

export async function rollbackStructuredAgentBatchAction(
  batchId: string,
  reason?: string
): Promise<{
  ok: boolean;
  batchId: string;
  candidatesUpdated: number;
  batchStatus: string;
  rollbackLogical: boolean;
  error?: string;
}> {
  const { internalUserId } = await requireAdmin();
  const supabase = await createClient();

  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(batchId)) {
    return {
      ok: false,
      batchId,
      candidatesUpdated: 0,
      batchStatus: '',
      rollbackLogical: false,
      error: 'El ID del lote no es un UUID válido.',
    };
  }

  // 1. Leer lote
  const { data: batch, error: batchErr } = await supabase
    .from('prospect_batches')
    .select('*')
    .eq('id', batchId)
    .single();

  if (batchErr || !batch) {
    return {
      ok: false,
      batchId,
      candidatesUpdated: 0,
      batchStatus: '',
      rollbackLogical: false,
      error: 'El lote de prospección no existe.',
    };
  }

  // 2. Validar que es lote estructurado de Agente 1 (socrata_colombia / co_rues)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const meta = (batch.metadata as Record<string, any>) || {};
  const isAgent1 = meta.initiated_by === 'agent_1';
  const isStructured = meta.batch_type === 'structured';
  const isCoRues = meta.source_key === 'co_rues';
  const isSocrata = batch.source === 'socrata_colombia';

  if (!isAgent1 || !isStructured || !isCoRues || !isSocrata) {
    return {
      ok: false,
      batchId,
      candidatesUpdated: 0,
      batchStatus: batch.status,
      rollbackLogical: false,
      error: 'Esta acción solo está permitida para lotes estructurados de co_rues creados por el Agente 1.',
    };
  }

  // 3. Validar que no está ya cancelado
  if (batch.status === 'cancelled') {
    return {
      ok: false,
      batchId,
      candidatesUpdated: 0,
      batchStatus: batch.status,
      rollbackLogical: false,
      error: 'El lote ya se encuentra cancelado.',
    };
  }

  // 4. Validar que el estado actual permita rollback
  const allowedStatuses = ['ready_for_review', 'preview', 'draft', 'in_review'];
  if (!allowedStatuses.includes(batch.status)) {
    return {
      ok: false,
      batchId,
      candidatesUpdated: 0,
      batchStatus: batch.status,
      rollbackLogical: false,
      error: `No se puede aplicar rollback a un lote en estado '${batch.status}'.`,
    };
  }

  // 5. Validar candidatos convertidos o vinculados a cuentas
  const { data: candidates, error: candErr } = await supabase
    .from('prospect_candidates')
    .select('id, name, converted_account_id, account_id, metadata')
    .eq('batch_id', batchId);

  if (candErr) {
    return {
      ok: false,
      batchId,
      candidatesUpdated: 0,
      batchStatus: batch.status,
      rollbackLogical: false,
      error: 'Error al consultar las empresas candidatas del lote.',
    };
  }

  const hasConverted = candidates?.some((c) => c.converted_account_id !== null);
  if (hasConverted) {
    return {
      ok: false,
      batchId,
      candidatesUpdated: 0,
      batchStatus: batch.status,
      rollbackLogical: false,
      error: 'No se puede aplicar rollback porque existen candidatos convertidos.',
    };
  }

  const hasAccountLinked = candidates?.some((c) => c.account_id !== null);
  if (hasAccountLinked) {
    return {
      ok: false,
      batchId,
      candidatesUpdated: 0,
      batchStatus: batch.status,
      rollbackLogical: false,
      error: 'No se puede aplicar rollback porque existen candidatos asociados a una cuenta.',
    };
  }

  const rollbackReason = reason || '16AJ.10 structured co_rues agent_1 QA rollback';
  const nowStr = new Date().toISOString();

  // 6. Actualizar candidatos de forma secuencial segura
  let candidatesUpdated = 0;
  if (candidates && candidates.length > 0) {
    const updatePromises = candidates.map((c) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const currentMeta = (c.metadata as Record<string, any>) || {};
      const updatedMeta = {
        ...currentMeta,
        rollback_logical: true,
        rollback_logical_at: nowStr,
        rollback_reason: rollbackReason,
        rollback_scope: 'agent_1_structured_batch',
        rollback_by: internalUserId,
      };

      return supabase
        .from('prospect_candidates')
        .update({
          status: 'discarded',
          review_status: 'rejected',
          updated_at: nowStr,
          metadata: updatedMeta,
        })
        .eq('id', c.id);
    });

    const updateResults = await Promise.all(updatePromises);
    const errors = updateResults.filter((r) => r.error);
    if (errors.length > 0) {
      console.error('Error al actualizar candidatos durante rollback:', errors);
      return {
        ok: false,
        batchId,
        candidatesUpdated: 0,
        batchStatus: batch.status,
        rollbackLogical: false,
        error: 'Error al actualizar uno o más candidatos durante el rollback lógico.',
      };
    }
    candidatesUpdated = candidates.length;
  }

  // 7. Actualizar el lote
  const updatedBatchMeta = {
    ...meta,
    rollback_logical: true,
    rollback_logical_at: nowStr,
    rollback_reason: rollbackReason,
    rollback_scope: 'agent_1_structured_batch',
    rollback_by: internalUserId,
  };

  const { error: batchUpdateErr } = await supabase
    .from('prospect_batches')
    .update({
      status: 'cancelled',
      updated_at: nowStr,
      metadata: updatedBatchMeta,
    })
    .eq('id', batchId);

  if (batchUpdateErr) {
    console.error('Error al actualizar lote durante rollback:', batchUpdateErr);
    return {
      ok: false,
      batchId,
      candidatesUpdated,
      batchStatus: batch.status,
      rollbackLogical: false,
      error: 'Error al cancelar el lote de prospección.',
    };
  }

  // 8. Log de auditoría
  await logProspectCandidateAudit({
    batchId,
    actorUserId: internalUserId,
    actionType: 'batch_status_changed',
    details: {
      from_status: batch.status,
      to_status: 'cancelled',
      rollback: true,
      reason: rollbackReason,
      candidates_count: candidatesUpdated,
    },
  });

  revalidatePath('/prospect-batches');
  revalidatePath(`/prospect-batches/${batchId}`);

  return {
    ok: true,
    batchId,
    candidatesUpdated,
    batchStatus: 'cancelled',
    rollbackLogical: true,
  };
}

// ── Rehydrate structured batch candidates ─────────────────────

export type RehydrateBatchResult = {
  ok: boolean;
  updatedCount: number;
  skippedCount: number;
  warnings: string[];
  errors: string[];
  error?: string;
};

/**
 * Recalcula enrichment (sector, review_flags, completitud, metadata.enrichment)
 * para candidatos RUES/co_rues existentes en un lote estructurado.
 *
 * GARANTÍAS:
 *   - Solo admin.
 *   - Solo lotes structured/co_rues/socrata_colombia.
 *   - NO cambia status/review_status/duplicate_status/converted_account_id.
 *   - NO toca HubSpot ni accounts.
 *   - NO crea deals, contactos, tasks ni notes.
 */
export async function rehydrateStructuredBatchCandidatesAction(
  batchId: string,
): Promise<RehydrateBatchResult> {
  // Importación dinámica para evitar bundle en cliente
  const { rehydrateStructuredCandidateEnrichment } =
    await import('@/server/agents/prospecting-toolkit/rehydrate-structured-candidate');

  const { internalUserId } = await requireAdmin();
  const supabase = await createClient();

  if (!batchId || !/^[0-9a-f-]{36}$/.test(batchId)) {
    return { ok: false, updatedCount: 0, skippedCount: 0, warnings: [], errors: [], error: 'UUID de lote inválido' };
  }

  // Cargar lote
  const { data: batchRaw, error: batchError } = await supabase
    .from('prospect_batches')
    .select('id, status, metadata, source')
    .eq('id', batchId)
    .single();

  if (batchError || !batchRaw) {
    return { ok: false, updatedCount: 0, skippedCount: 0, warnings: [], errors: [], error: 'Lote no encontrado' };
  }

  const batchMeta = (batchRaw.metadata ?? {}) as Record<string, unknown>;
  const batchType = batchMeta.batch_type as string | undefined;
  const sourceKey = batchMeta.source_key as string | undefined;
  const sourceProvider = batchMeta.source_provider as string | undefined;
  const batchSource = batchRaw.source as string | undefined;

  const isRues =
    batchType === 'structured' &&
    (sourceKey === 'co_rues' || sourceProvider === 'socrata_colombia' || batchSource === 'socrata_colombia');

  if (!isRues) {
    return {
      ok: false,
      updatedCount: 0,
      skippedCount: 0,
      warnings: [],
      errors: [],
      error: 'Este lote no es de tipo structured RUES/co_rues. Solo se pueden reprocesar lotes de fuente oficial colombiana.',
    };
  }

  // Cargar candidatos del lote
  const { data: candidatesRaw, error: candidatesError } = await supabase
    .from('prospect_candidates')
    .select('id, name, tax_identifier, website, city, region, review_flags, metadata, sector_code, sector_description, legal_status, converted_account_id')
    .eq('batch_id', batchId);

  if (candidatesError) {
    return { ok: false, updatedCount: 0, skippedCount: 0, warnings: [], errors: [], error: `Error al cargar candidatos: ${candidatesError.message}` };
  }

  const candidates = candidatesRaw ?? [];
  const warnings: string[] = [];
  const errors: string[] = [];
  let updatedCount = 0;
  let skippedCount = 0;

  for (const rawCandidate of candidates) {
    try {
      const candidate = rawCandidate as {
        id: string;
        name: string;
        tax_identifier: string | null;
        website: string | null;
        city: string | null;
        region: string | null;
        review_flags: string[] | null;
        metadata: Record<string, unknown>;
        sector_code: string | null;
        sector_description: string | null;
        legal_status: string | null;
        converted_account_id: string | null;
      };

      const enrichment = rehydrateStructuredCandidateEnrichment({
        id: candidate.id,
        name: candidate.name,
        tax_identifier: candidate.tax_identifier,
        website: candidate.website,
        city: candidate.city,
        region: candidate.region,
        review_flags: candidate.review_flags as import('@/server/agents/prospecting-toolkit/structured-candidate-types').ReviewFlag[] | null,
        metadata: candidate.metadata ?? {},
        sector_code: candidate.sector_code,
        sector_description: candidate.sector_description,
        legal_status: candidate.legal_status,
      });

      const updatedMetadata: Record<string, unknown> = {
        ...candidate.metadata,
        enrichment: enrichment.metadata_enrichment_patch,
      };

      const { error: updateError } = await supabase
        .from('prospect_candidates')
        .update({
          sector_description: enrichment.sector_description,
          review_flags: enrichment.review_flags,
          data_completeness_score: enrichment.data_completeness_score,
          metadata: updatedMetadata,
          updated_at: new Date().toISOString(),
        })
        .eq('id', candidate.id);

      if (updateError) {
        errors.push(`${candidate.name}: ${updateError.message}`);
        skippedCount++;
      } else {
        updatedCount++;
        if (candidate.city === null && !candidate.sector_code) {
          warnings.push(`${candidate.name}: sin ciudad ni sector en DB — enrichment parcial.`);
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error desconocido';
      errors.push(`${rawCandidate.name ?? rawCandidate.id}: ${msg}`);
      skippedCount++;
    }
  }

  await logProspectCandidateAudit({
    batchId,
    actorUserId: internalUserId,
    actionType: 'batch_updated',
    details: {
      action: 'rehydrate_enrichment',
      updated_count: updatedCount,
      skipped_count: skippedCount,
      warnings_count: warnings.length,
      errors_count: errors.length,
    },
  });

  revalidatePath(`/prospect-batches/${batchId}`);

  return { ok: true, updatedCount, skippedCount, warnings, errors };
}

// ── Importación externa de candidatos ────────────────────────
//
// AGENT1-IMPORT-PARITY-5 — `createExternalCandidatesBatch` y
// `checkImportDuplicates` se eliminaron: no tenían llamadores y, al ser
// acciones `use server`, eran endpoints invocables que se saltaban las reglas
// de la importación (reclamo global, duplicados, identificador fiscal, avisos).
// La ÚNICA escritura de importación es `POST /api/prospect-batches/create-import-batch`.


interface ActionsImportMeta {
  confidence?: string;
  company_size?: string;
  source_url?: string;
  source_evidence?: string;
  linkedin_url?: string;
}

interface ActionsCandidateMeta {
  linkedin_url?: string;
  import?: ActionsImportMeta;
  source_url?: string;
  confidence?: string;
  tax_identifier_lookup?: Record<string, unknown>;
}

/**
 * AGENT1-AUDIT-WS5-IMPORT-DEADLINE-1 — opciones de la validación post-import.
 *   · `deadlineAtMs`: después de este instante no se EMPIEZAN filas nuevas; las
 *     que no alcanzaron quedan `pending_revalidation` (nunca a medias).
 *   · `candidateOrder`: ids en el orden del archivo. La inserción ahora es en
 *     bloque (mismo `created_at` para todo el bloque), así que el orden por
 *     fecha ya no basta para que el tope de IA sea determinístico.
 */
interface ValidateImportedCandidatesOptions {
  deadlineAtMs?: number | null;
  candidateOrder?: readonly string[] | null;
}

/** Lo que la fase de red lee de cada candidato importado. */
interface ImportCandidateRow {
  id: string;
  name: string;
  website: string | null;
  domain: string | null;
  country_code: string | null;
  tax_identifier: string | null;
  source_primary: string | null;
  normalized_name: string | null;
  metadata: unknown;
}

type ImportCandidateDetection =
  | { failed: true }
  | {
      failed: false;
      currentMetadata: ActionsCandidateMeta;
      linkedinUrl: string | null;
      taxIdentifierCandidate: string | null;
      lookupAttempted: boolean;
      lookupOutcome: 'success' | 'fail' | 'provider_not_configured' | 'none';
      lookupCandidatesFound: number;
      lookupBestCandidateFound: boolean;
      dupResult: Awaited<ReturnType<typeof detectCandidateDuplicates>>;
    };

/** Fase de red de una fila: búsqueda de NIT (si aplica) + duplicados SellUp/HubSpot. */
async function detectImportedCandidate(
  candidate: ImportCandidateRow,
  ctx: { supabase: SupabaseClient; userId: string; isColombiaProviderConfigured: () => Promise<boolean> },
): Promise<ImportCandidateDetection> {
  try {
    const candidateMeta = (candidate.metadata || {}) as unknown as ActionsCandidateMeta;
    const linkedinUrl = candidateMeta.linkedin_url || candidateMeta.import?.linkedin_url || null;

    // Búsqueda automática de NIT (Socrata/RUES) si aplica
    let taxIdentifierCandidate: string | null = null;
    const currentMetadata = { ...candidateMeta };
    let lookupAttempted = false;
    let lookupOutcome: 'success' | 'fail' | 'provider_not_configured' | 'none' = 'none';
    let lookupCandidatesFound = 0;
    let lookupBestCandidateFound = false;

    const isCO = candidate.country_code?.toUpperCase() === 'CO';
    const hasNoTaxId = !candidate.tax_identifier || candidate.tax_identifier.trim() === '';
    const isExternalImport = candidate.source_primary === 'external_import';
    const hasCompanyName = !!candidate.name && candidate.name.trim().length > 0;

    const lookup = currentMetadata.tax_identifier_lookup as TaxIdentifierLookupMetadata | undefined;
    const hasValidLookup =
      !!lookup &&
      lookup.status !== 'failed' &&
      (lookup.best_candidate !== undefined ||
       lookup.best_candidate_skip_reason !== undefined);

    if (isCO && hasNoTaxId && isExternalImport && hasCompanyName && !hasValidLookup) {
      lookupAttempted = true;
      // Una sola consulta de disponibilidad por petición (antes: una por fila).
      const isProviderConfigured = await ctx.isColombiaProviderConfigured();
      if (isProviderConfigured) {
        try {
          const lookupResult = await lookupTaxIdentifierForCandidate({
            candidateId: candidate.id,
            userId: ctx.userId,
            supabase: ctx.supabase,
          });
          if (lookupResult.success && lookupResult.lookup) {
            lookupOutcome = 'success';
            currentMetadata.tax_identifier_lookup = lookupResult.lookup as unknown as Record<string, unknown>;
            const bestCandidate = lookupResult.lookup.best_candidate;
            if (bestCandidate) {
              taxIdentifierCandidate = bestCandidate.normalized_tax_identifier;
              lookupBestCandidateFound = true;
            }
            lookupCandidatesFound = lookupResult.lookup.candidates?.length ?? 0;
          } else {
            lookupOutcome = 'fail';
          }
        } catch (lookupErr) {
          lookupOutcome = 'fail';
          console.error(`[validateImportedCandidatesBatch] Automated NIT lookup failed for candidate ${candidate.id}:`, lookupErr);
        }
      } else {
        lookupOutcome = 'provider_not_configured';
      }
    } else if (hasValidLookup && lookup) {
      const bestCandidate = lookup.best_candidate;
      if (bestCandidate) {
        taxIdentifierCandidate = bestCandidate.normalized_tax_identifier as string | null;
      }
    }

    // --- Detección universal de duplicados ---
    const dupResult = await detectCandidateDuplicates({
      // Migración 166: duplicados contra TODO SellUp, no sólo lo que la sesión ve. Quien
      // valida ya pasó `checkImportValidationActor`; esto sólo lee.
      supabase: createSupabaseAdminClient(),
      candidate: {
        id: candidate.id,
        name: candidate.name,
        website: candidate.website,
        domain: candidate.domain,
        country_code: candidate.country_code,
        tax_identifier: candidate.tax_identifier,
        tax_identifier_candidate: taxIdentifierCandidate,
        normalized_name: candidate.normalized_name,
        linkedin_url: linkedinUrl,
      },
      includeHubSpot: true,
    });

    return {
      failed: false,
      currentMetadata,
      linkedinUrl,
      taxIdentifierCandidate,
      lookupAttempted,
      lookupOutcome,
      lookupCandidatesFound,
      lookupBestCandidateFound,
      dupResult,
    };
  } catch (candErr) {
    console.error(`Error validando candidato ${candidate.id}:`, candErr);
    return { failed: true };
  }
}

/** `null` si quien llama es el usuario activo de la sesión y el lote es de su alcance. */
async function checkImportValidationActor(batchId: string, userId: string): Promise<string | null> {
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user) return 'No autorizado';
  const { data: me } = await session
    .from('internal_users')
    .select('id')
    .eq('auth_user_id', user.id)
    .eq('access_status', 'active')
    .maybeSingle();
  if (!me?.id || me.id !== userId) return 'No autorizado';
  if (!(await canActOnBatch(batchId))) return OUT_OF_SCOPE_MESSAGE;
  return null;
}

export async function validateImportedCandidatesBatch(
  batchId: string,
  userId: string,
  supabaseClient?: SupabaseClient,
  options?: ValidateImportedCandidatesOptions,
): Promise<{ success: boolean; error?: string; pendingRevalidationCount?: number }> {
  try {
    // Exportada desde un archivo 'use server' (la usan dos rutas): es invocable
    // como acción. Guarda explícita: el actor tiene que ser quien tiene la sesión
    // y el lote tiene que estar en su alcance (permisos 13-11).
    const guard = await checkImportValidationActor(batchId, userId);
    if (guard) return { success: false, error: guard };

    const supabase = supabaseClient || (await createClient());

    // 1. Cargar batch
    const { data: batch, error: batchError } = await supabase
      .from('prospect_batches')
      .select('*')
      .eq('id', batchId)
      .single();

    if (batchError || !batch) {
      return { success: false, error: `Batch no encontrado: ${batchError?.message}` };
    }

    // 2. Verificar source === 'external_import'
    if (batch.source !== 'external_import') {
      return { success: false, error: 'El lote no es de tipo importación externa' };
    }

    // 3. Cargar candidates — en orden de inserción (= orden del archivo), para
    // que el tope de IA (AGENT1-IMPORT-PARITY-9) sea determinístico. Con
    // `candidateOrder` (inserción en bloque) manda el orden explícito.
    const { data: loadedCandidates, error: candidatesError } = await supabase
      .from('prospect_candidates')
      .select('*')
      .eq('batch_id', batchId)
      .order('created_at', { ascending: true });

    if (candidatesError || !loadedCandidates) {
      return { success: false, error: `Error al cargar candidatos: ${candidatesError?.message}` };
    }
    const candidates = orderByIds(loadedCandidates, options?.candidateOrder);

    let validated_candidates = 0;
    let sellup_matches_count = 0;
    let hubspot_matches_count = 0;
    let hubspot_possible_matches_count = 0;
    let hubspot_checked_candidates_count = 0;
    let hubspot_errors_count = 0;
    let possible_duplicates_count = 0;
    let no_match_count = 0;
    let warnings_count = 0;
    let failed_count = 0;
    let hubspotStatusForBatch = 'not_configured';

    let lookup_attempted = false;
    let lookup_reason_skipped: string | null = null;
    let lookup_success_count = 0;
    let lookup_fail_count = 0;
    let lookup_total_candidates_found = 0;
    let lookup_best_candidate_found = false;
    let lookup_used_for_duplicate_detection = false;
    let autoEnrichQueuedCount = 0;

    // 3a. Fase de red, con concurrencia acotada y plazo (AGENT1-AUDIT-WS5-IMPORT-DEADLINE-1).
    const isColombiaProviderConfigured = memoizeAsync(checkIsColombiaProviderConfigured);
    const detection = await runBoundedWithDeadline(
      candidates,
      (candidate) => detectImportedCandidate(candidate, { supabase, userId, isColombiaProviderConfigured }),
      { concurrency: IMPORT_VALIDATION_CONCURRENCY, deadlineAtMs: options?.deadlineAtMs ?? null },
    );

    // 3b. Decisiones en el orden del archivo (contadores y tope de IA
    // determinísticos); las escrituras se arman aquí y se aplican en 3c.
    const writes: Array<() => Promise<void>> = [];

    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index];
      const detected = detection.results.get(index);
      if (!detected) continue; // no alcanzó el plazo: se marca abajo
      if (detected.failed) {
        failed_count++;
        continue;
      }
      try {
        const { currentMetadata, linkedinUrl, taxIdentifierCandidate, dupResult } = detected;
        const candidateMeta = (candidate.metadata || {}) as unknown as ActionsCandidateMeta;

        if (detected.lookupAttempted) lookup_attempted = true;
        if (detected.lookupOutcome === 'success') {
          lookup_success_count++;
          lookup_total_candidates_found += detected.lookupCandidatesFound;
          if (detected.lookupBestCandidateFound) lookup_best_candidate_found = true;
        } else if (detected.lookupOutcome === 'fail') {
          lookup_fail_count++;
        } else if (detected.lookupOutcome === 'provider_not_configured') {
          lookup_reason_skipped = 'provider_not_configured';
        }

        if (taxIdentifierCandidate) {
          lookup_used_for_duplicate_detection = true;
        }

        // Actualizar contadores de batch HubSpot
        if (dupResult.hubspot_connected) {
          hubspotStatusForBatch = 'connected';
          hubspot_checked_candidates_count++;
          const hsStatus = dupResult.hubspot_duplicate_check.status;
          if (hsStatus === 'match') hubspot_matches_count++;
          else if (hsStatus === 'possible_match') hubspot_possible_matches_count++;
          else if (hsStatus === 'error') hubspot_errors_count++;
        }

        // --- Quality Check ---
        const missing_fields: string[] = [];
        const warnings: string[] = [];

        const has_website = !!candidate.website;
        const has_linkedin = !!linkedinUrl;
        const has_country = !!candidate.country_code;
        const has_industry = !!candidate.industry;
        const has_tax_identifier = !!candidate.tax_identifier;
        const has_company_size = !!candidate.company_size;
        const has_external_evidence = !!(
          candidateMeta.source_url ||
          candidateMeta.import?.source_url ||
          candidateMeta.import?.source_evidence
        );

        const import_confidence = candidateMeta.import?.confidence || candidateMeta.confidence || 'alta';

        if (!has_tax_identifier) {
          missing_fields.push('tax_identifier');
          warnings.push('missing_tax_identifier');
        }
        if (!has_linkedin) {
          missing_fields.push('linkedin_url');
          warnings.push('missing_linkedin');
        }
        if (!has_website) {
          missing_fields.push('website');
          warnings.push('missing_website');
        }
        if (!has_industry) {
          missing_fields.push('industry');
          warnings.push('missing_industry');
        }

        const lowerConf = String(import_confidence).toLowerCase();
        if (lowerConf === 'baja' || lowerConf === 'low') {
          warnings.push('low_confidence');
        } else if (lowerConf === 'media' || lowerConf === 'medium') {
          warnings.push('medium_confidence');
        }

        if (candidate.review_notes) {
          warnings.push('external_review_note');
        }

        const quality_check = {
          missing_fields,
          warnings,
          import_confidence,
          has_website,
          has_linkedin,
          has_country,
          has_industry,
          has_tax_identifier,
          has_external_evidence,
          has_company_size,
        };

        // --- Contadores de batch ---
        const sellupStatus = dupResult.sellup_duplicate_check.status;

        if (sellupStatus === 'duplicate') {
          sellup_matches_count++;
        }
        if (dupResult.db_duplicate_status === 'possible_duplicate') {
          possible_duplicates_count++;
        } else if (dupResult.db_duplicate_status === 'no_match') {
          no_match_count++;
        }

        warnings_count += warnings.length;

        // --- Guardar metadata por candidato ---
        const validation = {
          validated_at: new Date().toISOString(),
          validated_by: userId,
          validation_source: 'post_import_auto',
          validation_status: 'validated',
          sellup_duplicate_check: dupResult.sellup_duplicate_check,
          hubspot_duplicate_check: dupResult.hubspot_duplicate_check,
          normalized_keys: dupResult.normalized_keys,
          quality_check,
        };

        const updatedMetadata = {
          ...currentMetadata,
          validation,
        };

        // AGENT1-IMPORT-PARITY-1 — paridad con Apollo/Tavily: lo que ya existe
        // en SellUp (cuenta) o en HubSpot (coincidencia exacta) es `duplicate`.
        // Y una fila que la admisión de la importación YA dejó `duplicate`
        // (repetida en el archivo o activa en otro lote) no se rebaja aquí.
        const wasDuplicateOnImport = candidate.status === 'duplicate';
        const existingCompanyReason = resolveImportExistingCompanyDuplicate(dupResult);
        const isDuplicate = wasDuplicateOnImport || existingCompanyReason !== null;
        const effectiveDuplicateStatus = isDuplicate
          ? 'exact_duplicate'
          : dupResult.db_duplicate_status;

        const tempCandidateForElig = {
          ...candidate,
          ...(isDuplicate ? { status: 'duplicate' } : {}),
          duplicate_status: effectiveDuplicateStatus,
          matched_account_id: dupResult.db_matched_account_id,
          matched_hubspot_company_id: dupResult.db_matched_hubspot_company_id,
          confidence_score: dupResult.db_confidence_score,
          metadata: updatedMetadata,
        };

        // AGENT1-IMPORT-PARITY-9 — el tope de IA por importación, en el orden del archivo.
        const eligibility = applyAutoEnrichmentBatchCap(
          evaluateAutoEnrichmentEligibility(tempCandidateForElig),
          autoEnrichQueuedCount,
          AUTO_ENRICH_CONFIG.maxCandidatesPerBatch,
        );
        if (eligibility.status === 'pending') autoEnrichQueuedCount++;

        const updatedMetadataWithEnrichment = {
          ...updatedMetadata,
          enrichment: {
            status: eligibility.status,
            ...(eligibility.reason ? { skip_reason: eligibility.reason } : {}),
            updated_at: new Date().toISOString(),
          },
        };

        const candidateUpdate = {
          ...(existingCompanyReason !== null && !wasDuplicateOnImport ? { status: 'duplicate' } : {}),
          duplicate_status: effectiveDuplicateStatus,
          matched_account_id: dupResult.db_matched_account_id,
          matched_hubspot_company_id: dupResult.db_matched_hubspot_company_id,
          confidence_score: dupResult.db_confidence_score,
          metadata: existingCompanyReason !== null && !wasDuplicateOnImport
            ? {
                ...updatedMetadataWithEnrichment,
                [IMPORT_ADMISSION_METADATA_KEY]: {
                  decision: 'duplicate',
                  reason: existingCompanyReason,
                },
              }
            : updatedMetadataWithEnrichment,
        };

        // Registrar o actualizar el trabajo de enriquecimiento automático de forma duradera en la base de datos.
        // Si el candidato no es elegible, se registra como omitido (skipped) para tener trazabilidad duradera.
        const isEnrichmentPending = eligibility.status === 'pending';
        const enrichmentJob: Record<string, unknown> = isEnrichmentPending
          ? {
              candidate_id: candidate.id,
              import_source: candidate.source_primary || 'external_import',
              user_id: userId,
              execution_type: 'automatic_post_import_enrichment',
              status: 'pending',
              attempts: 0,
              locked_at: null,
              locked_by: null,
              started_at: null,
              completed_at: null,
              next_retry_at: new Date().toISOString(),
              error_code: null,
              metadata: {
                batch_id: batchId,
              },
            }
          : {
              candidate_id: candidate.id,
              import_source: candidate.source_primary || 'external_import',
              user_id: userId,
              execution_type: 'automatic_post_import_enrichment',
              status: 'skipped',
              attempts: 0,
              locked_at: null,
              locked_by: null,
              started_at: null,
              completed_at: new Date().toISOString(),
              next_retry_at: new Date().toISOString(),
              error_code: null,
              metadata: {
                batch_id: batchId,
                skip_reason: eligibility.reason || 'No elegible',
              },
            };

        writes.push(async () => {
          // Actualizar candidato
          const { error: updateErr } = await supabase
            .from('prospect_candidates')
            .update(candidateUpdate)
            .eq('id', candidate.id);
          if (updateErr) {
            console.error(`[validateImportedCandidatesBatch] Error updating candidate ${candidate.id}:`, updateErr);
          }

          const { error: jobErr } = await supabase
            .from('prospect_enrichment_jobs')
            .upsert(enrichmentJob, { onConflict: 'candidate_id' });

          if (jobErr) {
            console.error(`[validateImportedCandidatesBatch] Error ${isEnrichmentPending ? 'creating' : 'skipping'} enrichment job for candidate ${candidate.id}:`, jobErr);
          }
        });

        validated_candidates++;
      } catch (candErr) {
        console.error(`Error validando candidato ${candidate.id}:`, candErr);
        failed_count++;
      }
    }

    // 3c. Filas que no alcanzaron el plazo: se marcan para revalidar (no se
    // dejan como si se hubieran validado). Ni enriquecimiento ni duplicado.
    const pendingRevalidationIds = detection.skippedIndexes.map((i) => candidates[i].id as string);
    for (const index of detection.skippedIndexes) {
      const candidate = candidates[index];
      writes.push(async () => {
        const { error: pendingErr } = await supabase
          .from('prospect_candidates')
          .update({
            metadata: {
              ...((candidate.metadata as Record<string, unknown> | null) ?? {}),
              validation: {
                validation_source: 'post_import_auto',
                validation_status: 'pending_revalidation',
                pending_reason: 'import_deadline',
                marked_at: new Date().toISOString(),
              },
            },
          })
          .eq('id', candidate.id);
        if (pendingErr) {
          console.error(`[validateImportedCandidatesBatch] Error marking candidate ${candidate.id} for revalidation:`, pendingErr);
        }
      });
    }

    // Las escrituras ya están decididas: se aplican con la misma concurrencia
    // acotada y SIN plazo (son rápidas y dejarlas a medias es peor).
    await runBoundedWithDeadline(writes, (write) => write(), { concurrency: IMPORT_VALIDATION_CONCURRENCY });

    // 4. Actualizar metadata del lote
    const batchMeta = (batch.metadata || {}) as Record<string, unknown>;
    if (process.env.NODE_ENV === 'development') {
      console.info('[validateImportedCandidatesBatch] hubspot_config_detected:', hubspotStatusForBatch !== 'not_configured');
      console.info('[validateImportedCandidatesBatch] hubspot_checked_candidates_count:', hubspot_checked_candidates_count);
      console.info('[validateImportedCandidatesBatch] hubspot_matches_count:', hubspot_matches_count);
      console.info('[validateImportedCandidatesBatch] hubspot_possible_matches_count:', hubspot_possible_matches_count);
      console.info('[validateImportedCandidatesBatch] hubspot_errors_count:', hubspot_errors_count);
    }

    let autoLookupStatus: "completed" | "no_result" | "failed" | "skipped" = "skipped";
    if (lookup_attempted) {
      if (lookup_success_count > 0) {
        if (lookup_total_candidates_found > 0) {
          autoLookupStatus = "completed";
        } else {
          autoLookupStatus = "no_result";
        }
      } else if (lookup_fail_count > 0) {
        autoLookupStatus = "failed";
      }
    } else {
      if (candidates.length === 0) {
        lookup_reason_skipped = "no_candidates";
      } else if (!candidates.some(c => c.country_code?.toUpperCase() === 'CO')) {
        lookup_reason_skipped = "not_colombia_batch";
      } else if (!candidates.some(c => !c.tax_identifier || c.tax_identifier.trim() === '')) {
        lookup_reason_skipped = "all_candidates_have_tax_identifier";
      } else {
        lookup_reason_skipped = "already_validated";
      }
    }

    const tax_identifier_auto_lookup = {
      attempted: lookup_attempted,
      reason_skipped: lookup_reason_skipped,
      status: autoLookupStatus,
      candidates_count: lookup_total_candidates_found,
      best_candidate_found: lookup_best_candidate_found,
      used_for_duplicate_detection: lookup_used_for_duplicate_detection,
    };

    const import_validation = {
      validated_at: new Date().toISOString(),
      validation_source: 'post_import_auto',
      total_candidates: candidates.length,
      validated_candidates,
      sellup_matches_count,
      hubspot_matches_count,
      hubspot_possible_matches_count,
      hubspot_checked_candidates_count,
      hubspot_errors_count,
      possible_duplicates_count,
      no_match_count,
      warnings_count,
      failed_count,
      // AGENT1-AUDIT-WS5-IMPORT-DEADLINE-1 — filas que quedaron para revalidar.
      pending_revalidation_count: pendingRevalidationIds.length,
      hubspot_status: hubspotStatusForBatch,
      tax_identifier_auto_lookup,
    };

    const updatedBatchMeta = {
      ...batchMeta,
      import_validation,
    };

    await supabase
      .from('prospect_batches')
      .update({
        metadata: updatedBatchMeta,
      })
      .eq('id', batchId);

    try {
      revalidatePath('/prospect-batches');
      revalidatePath('/prospects');
      revalidatePath(`/prospect-batches/${batchId}`);
    } catch (revalErr) {
      console.warn('[validateImportedCandidatesBatch] revalidatePath skipped/failed:', revalErr);
    }

    return { success: true, pendingRevalidationCount: pendingRevalidationIds.length };
  } catch (err) {
    console.error('Error en validateImportedCandidatesBatch:', err);
    return { success: false, error: err instanceof Error ? err.message : 'Error desconocido' };
  }
}

// ── Bandeja de Prospectos (Rearquitectura) ────────────────────

export interface GlobalCandidatesFilters {
  statuses?: string[];
  reviewStatuses?: string[];
  batchId?: string;
  country?: string;
  industry?: string;
  duplicateStatus?: string;
  source?: string;
  search?: string;
  limit?: number;
  offset?: number;
  /** Restrict to candidates whose responsible is one of these user ids (the
   *  assignee, or the batch owner/creator when unassigned — migration 145).
   *  Always intersected with commercial scope — cannot widen visibility. */
  ownerUserIds?: string[];
}

export interface GlobalCandidatesResult {
  candidates: (ProspectCandidate & {
    reviewer: { id: string; full_name: string | null; email: string } | null;
    batch: {
      name: string;
      source: string;
      created_at: string;
      owner_id?: string | null;
      created_by?: string | null;
    } | null;
    responsible?: CandidateResponsible | null;
    needs_assignee?: boolean;
    account_hubspot_company_id?: string | null;
    search_created_by?: { id: string; name: string } | null;
  })[];
  total: number;
}

/**
 * Obtiene o crea un lote técnico mensual para creaciones manuales de candidatos.
 *
 * AGENT1-CUT4-B2-CORRECTION-1 § 2 — devuelve el CONTEXTO del lote que adopta, no
 * sólo su id. La procedencia de un candidato manual la decide la corrida de la
 * que cuelga, así que el mismo lote que esta función decide adoptar tiene que
 * transportar `source`, `name` y `metadata` hasta el clasificador canónico. Sin
 * esto el writer necesitaría una SEGUNDA lectura del lote que acaba de resolver.
 *
 * Lo que NO cambia: qué lote gana. El criterio de búsqueda (nombre del mes,
 * `created_by`, `source='manual'`, sin archivar) y el fallback a creación son
 * exactamente los de antes; sólo se amplían las columnas que se traen de vuelta.
 */
// Sin `export`: en un archivo 'use server' sería una acción con un userId cualquiera.
async function getOrCreateTechnicalManualBatch(
  userId: string,
): Promise<AdoptedBatchProvenance> {
  const supabase = await createClient();

  const now = new Date();
  const monthNames = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
  ];
  const monthName = monthNames[now.getMonth()];
  const year = now.getFullYear();
  const batchName = `Creaciones manuales · ${monthName} ${year}`;

  // 1. Buscar lote técnico existente y activo
  const { data: existingBatch, error: findError } = await supabase
    .from('prospect_batches')
    .select('id, source, name, metadata')
    .eq('name', batchName)
    .eq('created_by', userId)
    .eq('source', 'manual')
    .is('archived_at', null)
    .maybeSingle();

  if (findError) {
    console.error('[getOrCreateTechnicalManualBatch] Error buscando lote manual:', findError);
  }

  if (existingBatch?.id) {
    return toAdoptedBatchProvenance(existingBatch);
  }

  // 2. Crear lote técnico
  const { data: newBatch, error: createError } = await supabase
    .from('prospect_batches')
    .insert({
      name: batchName,
      description: 'Bandeja técnica para candidatos creados manualmente.',
      status: 'ready_for_review',
      source: 'manual',
      created_by: userId,
      owner_id: requireOwnerForCreate({ actorUserId: userId }, 'el lote manual'),
      metadata: {
        is_technical_manual: true,
        manual_tray: true,
      },
    })
    .select('id, source, name, metadata')
    .single();

  if (createError || !newBatch) {
    throw new Error(`Error al crear lote manual técnico: ${createError?.message ?? 'Sin datos'}`);
  }

  // Loggear auditoría
  try {
    await logProspectCandidateAudit({
      batchId: newBatch.id,
      actorUserId: userId,
      actionType: 'batch_created',
      details: { name: batchName, source: 'manual', is_technical_manual: true },
    });
  } catch (auditErr) {
    console.warn('[getOrCreateTechnicalManualBatch] No se pudo loggear auditoría:', auditErr);
  }

  return toAdoptedBatchProvenance(newBatch);
}

/**
 * Consulta candidatos globales (prospect_candidates) cruzando su información con el lote y revisor.
 */
export async function getGlobalCandidatesList(
  filters: GlobalCandidatesFilters = {}
): Promise<GlobalCandidatesResult> {
  await requireActiveUser();
  const supabase = await createClient();

  // BULK-COMPANY-ASSIGNMENT-1 — con la migración 145 aplicada, el responsable de
  // un prospecto es el asignado o, si no hay, el del lote: el alcance y el
  // filtro por persona se aplican sobre ese responsable. Sin la 145, igual que
  // antes (por lote).
  const assignmentEnabled = await hasCandidateAssignmentColumn(supabase);

  let ownershipClause: string | null = null;
  let allowedBatchSet: Set<string> | null = null;

  if (assignmentEnabled) {
    ownershipClause = await resolveCandidateOwnershipClause(supabase, filters.ownerUserIds);
    if (ownershipClause === '') return { candidates: [], total: 0 };
  } else {
    // Commercial scope: restrict candidates to batches inside the viewer's reach.
    // null = no constraint (admin / flag off); [] = nothing visible.
    const allowedBatchIds = await resolveAllowedBatchIds();
    if (allowedBatchIds !== null && allowedBatchIds.length === 0) {
      return { candidates: [], total: 0 };
    }
    allowedBatchSet = allowedBatchIds !== null ? new Set(allowedBatchIds) : null;

    // ownerUserIds filter: narrow to batches belonging to specific users, always
    // intersected with scope so it can never widen visibility.
    if (filters.ownerUserIds && filters.ownerUserIds.length > 0) {
      const orClause = BATCH_OWNER_COLUMNS.map(
        (col) => `${col}.in.(${filters.ownerUserIds!.join(',')})`,
      ).join(',');
      const { data: ownerBatches } = await supabase
        .from('prospect_batches')
        .select('id')
        .or(orClause);
      const ownerBatchIds = (ownerBatches ?? []).map((b: { id: string }) => b.id);
      const ownerSet = new Set(ownerBatchIds);
      if (allowedBatchSet) {
        // Intersect: only batches that are both in scope and match the owner filter.
        const intersected = ownerBatchIds.filter((id) => allowedBatchSet!.has(id));
        if (intersected.length === 0) return { candidates: [], total: 0 };
        allowedBatchSet = new Set(intersected);
      } else {
        // Admin (no scope constraint): restrict to owner-matching batches only.
        if (ownerSet.size === 0) return { candidates: [], total: 0 };
        allowedBatchSet = ownerSet;
      }
    }
  }

  let query = supabase
    .from('prospect_candidates')
    .select(`
      *,
      batch:prospect_batches!prospect_candidates_batch_id_fkey(name, source, created_at, owner_id, created_by)
    `, { count: 'exact' });

  if (ownershipClause) query = query.or(ownershipClause);

  // 1. Filtrar por batch_id (deep link). Honra el scope: un batch fuera de
  //    alcance no devuelve filas.
  if (filters.batchId) {
    if (allowedBatchSet && !allowedBatchSet.has(filters.batchId)) {
      return { candidates: [], total: 0 };
    }
    query = query.eq('batch_id', filters.batchId);
  }

  // 2. Filtrar por source (batch source), intersectado con el scope.
  if (filters.source) {
    const { data: matchingBatches, error: batchErr } = await supabase
      .from('prospect_batches')
      .select('id')
      .eq('source', filters.source);

    if (batchErr) {
      console.error('[getGlobalCandidatesList] Error al buscar lotes por source:', batchErr);
    }

    let matchingIds = (matchingBatches ?? []).map((b: { id: string }) => b.id);
    if (allowedBatchSet) {
      matchingIds = matchingIds.filter((bid) => allowedBatchSet.has(bid));
    }
    if (matchingIds.length > 0) {
      query = query.in('batch_id', matchingIds);
    } else {
      // Sin lotes que cumplan source ∩ scope → vacío inmediato.
      return { candidates: [], total: 0 };
    }
  } else if (!filters.batchId && allowedBatchSet !== null) {
    // 3. Sin filtro de batch/source: limitar a los lotes en alcance (ya incorpora
    //    ownerUserIds si se aplicó ese filtro adicional).
    query = query.in('batch_id', [...allowedBatchSet]);
  }

  // 3. Filtrar por status (candidato)
  let statusFilter = filters.statuses;
  if (!statusFilter || statusFilter.length === 0) {
    // Valor por defecto seguro para performance
    statusFilter = ['needs_review', 'generated', 'normalized'];
  }
  query = query.in('status', statusFilter);

  // 4. Filtrar por review_status (candidato estructurado)
  if (filters.reviewStatuses && filters.reviewStatuses.length > 0) {
    query = query.in('review_status', filters.reviewStatuses);
  }

  // 5. Filtrar por country
  if (filters.country) {
    const cleanCountry = filters.country.trim();
    if (cleanCountry.length === 2) {
      query = query.eq('country_code', cleanCountry.toUpperCase());
    } else {
      query = query.ilike('country', `%${cleanCountry}%`);
    }
  }

  // 6. Filtrar por industry
  if (filters.industry) {
    query = query.eq('industry', filters.industry);
  }

  // 7. Filtrar por duplicate_status
  if (filters.duplicateStatus) {
    query = query.eq('duplicate_status', filters.duplicateStatus);
  }

  // 8. Búsqueda por texto (nombre de la empresa)
  if (filters.search) {
    query = query.ilike('name', `%${filters.search.trim()}%`);
  }

  // 9. Paginación y ordenamiento
  const limit = filters.limit ?? 50;
  const offset = filters.offset ?? 0;

  query = query
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  const { data, error, count } = await query;

  if (error) {
    throw new Error(`Error al consultar candidatos globales: ${error.message}`);
  }

  // Quién la revisó, por el directorio (antes un embed que volvía vacío a un no-admin).
  const candidates = (await attachCandidateReviewers(
    (data ?? []) as Array<Omit<GlobalCandidatesResult['candidates'][number], 'reviewer'>>,
  )) as GlobalCandidatesResult['candidates'];
  const needing = await findCandidatesNeedingAssignee(
    candidates.map((candidate) => ({
      id: candidate.id,
      status: candidate.status,
      assignedTo: candidate.assigned_to ?? null,
      batchOwnerId: candidate.batch?.owner_id ?? null,
      batchCreatedBy: candidate.batch?.created_by ?? null,
    })),
  );
  const withResponsibles = await attachCandidateListExtras(
    supabase,
    await attachCandidateResponsibles(candidates, needing),
  );
  return {
    candidates: withResponsibles.map((candidate) => ({ ...candidate, needs_assignee: needing.has(candidate.id) })),
    total: count ?? 0,
  };
}

/**
 * Propuesta 09-12 (más columnas en «Por revisar» y «Descartadas»): lo que las columnas nuevas
 * necesitan y la fila no trae. Sólo lee SellUp (nada de HubSpot):
 *  - el Company ID de HubSpot de su cuenta (la que coincide o en la que se convirtió), con la
 *    sesión, como «Ver en HubSpot» (#978);
 *  - el nombre de quien creó la búsqueda, por el directorio (la fila ya pasó el alcance).
 * Si algo falla, la lista sale igual sin ese dato.
 */
async function attachCandidateListExtras(
  supabase: Awaited<ReturnType<typeof createClient>>,
  candidates: GlobalCandidatesResult['candidates'],
): Promise<GlobalCandidatesResult['candidates']> {
  if (candidates.length === 0) return candidates;
  const accountOf = (c: GlobalCandidatesResult['candidates'][number]) => c.converted_account_id ?? c.matched_account_id ?? null;
  const accountIds = [...new Set(candidates.map(accountOf).filter((id): id is string => !!id))];
  const creatorIds = candidates.map((c) => c.batch?.created_by ?? c.batch?.owner_id ?? null);

  const [hubspotByAccount, creators] = await Promise.all([
    (async () => {
      const out = new Map<string, string>();
      for (let i = 0; i < accountIds.length; i += 500) {
        const { data, error } = await supabase
          .from('accounts')
          .select('id, hubspot_company_id')
          .in('id', accountIds.slice(i, i + 500));
        if (error) break;
        for (const row of data ?? []) {
          const id = String(row.hubspot_company_id ?? '').trim();
          if (/^\d{1,20}$/.test(id)) out.set(row.id as string, id);
        }
      }
      return out;
    })().catch(() => new Map<string, string>()),
    loadDirectoryUsers(creatorIds).catch(() => new Map<string, { name: string }>()),
  ]);

  return candidates.map((candidate) => {
    const accountId = accountOf(candidate);
    const creatorId = candidate.batch?.created_by ?? candidate.batch?.owner_id ?? null;
    const creator = creatorId ? creators.get(creatorId) : undefined;
    return {
      ...candidate,
      account_hubspot_company_id: accountId ? (hubspotByAccount.get(accountId) ?? null) : null,
      search_created_by: creatorId && creator ? { id: creatorId, name: creator.name } : null,
    };
  });
}

/**
 * BULK-COMPANY-ASSIGNMENT-1 — responsable efectivo de cada prospecto (el
 * asignado o el del lote) con su nombre, para la columna «Responsable». Una
 * sola lectura de nombres; si falla, la lista sale igual sin la columna.
 *
 * Dice lo mismo que la regla de aprobación (#804): si la candidata necesita
 * responsable (`needing`), quien lanzó la búsqueda (Growth o admin) NO es su
 * responsable; va como `launchedBy` y la columna dice «Sin asignar».
 */
async function attachCandidateResponsibles(
  candidates: GlobalCandidatesResult['candidates'],
  needing: ReadonlySet<string> = new Set(),
): Promise<GlobalCandidatesResult['candidates']> {
  const withIds = candidates.map((candidate) => ({
    candidate,
    responsibleId: resolveCandidateResponsibleId({
      assignedTo: candidate.assigned_to,
      batchOwnerId: candidate.batch?.owner_id,
      batchCreatedBy: candidate.batch?.created_by,
    }),
  }));
  const userIds = [...new Set(withIds.map((row) => row.responsibleId).filter((id): id is string => !!id))];
  if (userIds.length === 0) return candidates.map((candidate) => ({ ...candidate, responsible: null, launchedBy: null }));

  // Directorio (cliente de servicio): con la sesión, un líder sólo leía su
  // propio nombre y la columna «Responsable» salía vacía para su equipo.
  let users: Map<string, { fullName: string | null; email: string | null }>;
  try {
    users = await loadDirectoryUsers(userIds);
  } catch (error) {
    console.error('[getGlobalCandidatesList] responsible names read failed:', error instanceof Error ? error.message : error);
    return candidates;
  }
  const names = new Map(
    [...users.entries()].map(([id, u]) => [id, u.fullName?.trim() || u.email || 'Sin nombre']),
  );
  return withIds.map(({ candidate, responsibleId }) => ({
    ...candidate,
    ...presentCandidateResponsible({
      responsibleId,
      name: responsibleId ? (names.get(responsibleId) ?? 'Sin nombre') : null,
      assignedTo: candidate.assigned_to,
      needsAssignee: needing.has(candidate.id),
    }),
  }));
}

export interface ProspectsKPIs {
  needsReview: number;
  readyForApproval: number;
  possibleDuplicates: number;
  importedRecently: number;
}

export async function getGlobalProspectsKPIs(): Promise<ProspectsKPIs> {
  await requireActiveUser();
  const supabase = await createClient();

  const empty = { needsReview: 0, readyForApproval: 0, possibleDuplicates: 0, importedRecently: 0 };

  // Commercial scope: the SAME rule as getGlobalCandidatesList, so the KPIs add up
  // to what the list shows — by responsible (assignee or batch owner) when
  // migration 145 is applied, by batch otherwise.
  const assignmentEnabled = await hasCandidateAssignmentColumn(supabase);
  const ownershipClause = assignmentEnabled ? await resolveCandidateOwnershipClause(supabase) : null;
  const allowedBatchIds = assignmentEnabled ? null : await resolveAllowedBatchIds();
  if (ownershipClause === '' || (allowedBatchIds !== null && allowedBatchIds.length === 0)) {
    return empty;
  }

  // Calculate 7 days ago timestamp
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  // Apply the scope to each count query when active.
  const scoped = <
    T extends { in: (col: string, vals: string[]) => T; or: (filters: string) => T },
  >(q: T): T => {
    if (ownershipClause) return q.or(ownershipClause);
    return allowedBatchIds !== null ? q.in('batch_id', allowedBatchIds) : q;
  };

  const [needsReviewRes, readyForApprovalRes, possibleDuplicatesRes, importedRecentlyRes] = await Promise.all([
    // 1. Pendientes de revisión (candidates with status needs_review, generated, normalized)
    scoped(
      supabase
        .from('prospect_candidates')
        .select('*', { count: 'exact', head: true })
        .in('status', ['needs_review', 'generated', 'normalized']),
    ),

    // 2. Listos para aprobar (status in needs_review, generated, normalized AND (review_status is null, ready_for_approval or needs_manual_review) AND not blocked by exact duplicate / unchecked / insufficient data)
    scoped(
      supabase
        .from('prospect_candidates')
        .select('*', { count: 'exact', head: true })
        .in('status', ['needs_review', 'generated', 'normalized'])
        .or('review_status.is.null,review_status.eq.ready_for_approval,review_status.eq.needs_manual_review')
        .in('duplicate_status', ['no_match', 'related_company', 'possible_duplicate']),
    ),

    // 3. Posibles duplicados (duplicate_status = possible_duplicate in active review states)
    scoped(
      supabase
        .from('prospect_candidates')
        .select('*', { count: 'exact', head: true })
        .in('status', ['needs_review', 'generated', 'normalized'])
        .eq('duplicate_status', 'possible_duplicate'),
    ),

    // 4. Importados recientemente (source_primary = external_import in the last 7 days)
    scoped(
      supabase
        .from('prospect_candidates')
        .select('*', { count: 'exact', head: true })
        .eq('source_primary', 'external_import')
        .gte('created_at', sevenDaysAgo),
    ),
  ]);

  return {
    needsReview: needsReviewRes.count ?? 0,
    readyForApproval: readyForApprovalRes.count ?? 0,
    possibleDuplicates: possibleDuplicatesRes.count ?? 0,
    importedRecently: importedRecentlyRes.count ?? 0,
  };
}

