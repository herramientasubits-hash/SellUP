'use server';

// AGENT1-DISCARDED-PROSPECTS-REVIEW-1 — read-only, commercial-scope-filtered
// queries for the "Descartadas" tab. Unifies two sources into one list:
//
//   - 'disposition' rows from `prospect_discarded_dispositions` (pipeline
//     auto-rejects that never got a `prospect_candidates` row).
//   - 'candidate' rows from `prospect_candidates` at status='discarded' (the
//     existing human "Descartar" flow in prospect-review) — reused via the
//     EXISTING `getGlobalCandidatesList`, which already applies commercial
//     scope. This module does not reimplement that scoping.
//
// No provider calls, no writes — this file only reads already-persisted data.

import { isBankedByRescue } from './banked-by-rescue';
import {
  companyFromCandidateRow,
  companyFromEvidence,
  mergeDiscardedCompany,
  type DiscardedCandidateCompanyRow,
} from './discarded-company-fields';
import { createClient } from '@/lib/supabase/server';
import { loadDirectoryNames } from '@/modules/access/user-directory.server';
import { canActOnCandidate } from '@/modules/access/record-scope.server';
import {
  importDuplicateToItem,
  isDuplicateCandidate,
  matchesDispositionFilter,
  type ImportDuplicateCandidateRow,
} from './import-duplicate-items';
import {
  requireActiveUser,
  resolveAllowedBatchIds,
  getGlobalCandidatesList,
} from '@/modules/prospect-batches/actions';
import type {
  DiscardDispositionCode,
  DiscardedDispositionRow,
  DiscardedProspectItem,
  DiscardedProspectsListFilters,
  DiscardedProspectsListResult,
  DiscardedProspectItemSource,
} from './types';
import {
  COMPETITOR_SMALL_SEND_TO_REVIEW_BLOCKED,
  isCompetitorSmallCompany,
} from '@/modules/prospect-batches/competitor-search/competitor-small-companies';

function toDispositionRow(raw: Record<string, unknown>): DiscardedDispositionRow {
  return {
    id: raw.id as string,
    batchId: raw.batch_id as string,
    candidateId: (raw.candidate_id as string | null) ?? null,
    providerIdentifier: (raw.provider_identifier as string | null) ?? null,
    sourceKey: raw.source_key as string,
    name: raw.name as string,
    domain: (raw.domain as string | null) ?? null,
    countryCode: (raw.country_code as string | null) ?? null,
    industry: (raw.industry as string | null) ?? null,
    sourcePrimary: (raw.source_primary as string | null) ?? null,
    roundOrigin: (raw.round_origin as string | null) ?? null,
    disposition: raw.disposition as DiscardDispositionCode,
    reasonCode: (raw.reason_code as string | null) ?? null,
    reasonDetail: (raw.reason_detail as string | null) ?? null,
    evidence: (raw.evidence as Record<string, unknown>) ?? {},
    status: raw.status as DiscardedDispositionRow['status'],
    resultingCandidateId: (raw.resulting_candidate_id as string | null) ?? null,
    sentToReviewBy: (raw.sent_to_review_by as string | null) ?? null,
    sentToReviewAt: (raw.sent_to_review_at as string | null) ?? null,
    createdAt: raw.created_at as string,
    updatedAt: raw.updated_at as string,
  };
}

function dispositionToItem(
  row: DiscardedDispositionRow,
  batchName: string | null,
): DiscardedProspectItem {
  return {
    itemId: `disposition:${row.id}`,
    itemSource: 'disposition',
    sourceId: row.id,
    batchId: row.batchId,
    batchName,
    candidateId: row.candidateId,
    name: row.name,
    domain: row.domain,
    countryCode: row.countryCode,
    industry: row.industry,
    sourcePrimary: row.sourcePrimary,
    roundOrigin: row.roundOrigin,
    disposition: row.disposition,
    reasonCode: row.reasonCode,
    reasonDetail: row.reasonDetail,
    evidence: row.evidence,
    status: row.status,
    resultingCandidateId: row.resultingCandidateId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** A manually-discarded `prospect_candidates` row, normalized to the same shape. */
function readClaudeRescueDiscard(metadata: Record<string, unknown> | null | undefined): {
  disposition: DiscardDispositionCode;
  reasonCode: string;
  detail: string | null;
  sourceUrl: string | null;
} | null {
  const rescue = metadata?.claude_rescue as
    | { decision?: unknown; discard_reason?: unknown; discard_detail?: unknown; discard_source_url?: unknown }
    | undefined;
  if (rescue?.decision !== 'discard' || typeof rescue.discard_reason !== 'string') return null;
  return {
    disposition: rescue.discard_reason === 'claude_sector_mismatch' ? 'sector_rejected' : 'other',
    reasonCode: rescue.discard_reason,
    detail: typeof rescue.discard_detail === 'string' ? rescue.discard_detail : null,
    sourceUrl: typeof rescue.discard_source_url === 'string' ? rescue.discard_source_url : null,
  };
}

function candidateToItem(candidate: {
  id: string;
  batch_id: string;
  batch: { name: string; source: string; created_at: string } | null;
  name: string;
  domain: string | null;
  country_code: string | null;
  industry: string | null;
  source_primary: string | null;
  review_notes: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  metadata?: Record<string, unknown> | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
}): DiscardedProspectItem {
  // AGENT1-CLAUDE-RESCUE-1 — un descarte hecho por el rescate de Claude es un
  // descarte AUTOMÁTICO por filtro (sector o tamaño), no una decisión manual.
  const claudeDiscard = readClaudeRescueDiscard(candidate.metadata);
  return {
    itemId: `candidate:${candidate.id}`,
    itemSource: 'candidate',
    sourceId: candidate.id,
    batchId: candidate.batch_id,
    batchName: candidate.batch?.name ?? null,
    candidateId: candidate.id,
    name: candidate.name,
    domain: candidate.domain,
    countryCode: candidate.country_code,
    industry: candidate.industry,
    sourcePrimary: candidate.source_primary,
    roundOrigin: null,
    disposition: claudeDiscard?.disposition ?? 'manual_discard',
    reasonCode: claudeDiscard?.reasonCode ?? null,
    reasonDetail: claudeDiscard?.detail ?? candidate.review_notes,
    evidence: claudeDiscard ? { claude_rescue_source_url: claudeDiscard.sourceUrl } : {},
    status: 'discarded',
    resultingCandidateId: null,
    createdAt: candidate.created_at,
    updatedAt: candidate.updated_at,
    // Descarte manual: quién y cuándo (el nombre se completa en la lectura).
    ...(!claudeDiscard && candidate.reviewed_by
      ? { discardedById: candidate.reviewed_by, discardedAt: candidate.reviewed_at ?? null }
      : {}),
    // Competidora pequeña (decisión de la dueña 21-10): se ve, pero no vuelve a revisión.
    ...(isCompetitorSmallCompany(candidate.metadata)
      ? { sendToReviewBlockedReason: COMPETITOR_SMALL_SEND_TO_REVIEW_BLOCKED }
      : {}),
  };
}

/**
 * Scoped list of discarded items for the "Descartadas" tab. Merges both
 * sources, sorts by most-recent first, and applies limit/offset over the
 * merged set. Commercial scope is enforced by `resolveAllowedBatchIds` (this
 * function) and by `getGlobalCandidatesList` (the candidate source) — never
 * by a client-supplied filter.
 */
export async function getDiscardedProspectsList(
  filters: DiscardedProspectsListFilters = {},
): Promise<DiscardedProspectsListResult> {
  await requireActiveUser();

  const allowedBatchIds = await resolveAllowedBatchIds();
  if (allowedBatchIds !== null && allowedBatchIds.length === 0) {
    return { items: [], total: 0 };
  }

  const supabase = await createClient();

  // ── Source A: pipeline auto-rejects (prospect_discarded_dispositions) ──
  let dispositionQuery = supabase
    .from('prospect_discarded_dispositions')
    .select(
      `*, batch:prospect_batches!prospect_discarded_dispositions_batch_id_fkey(name, owner_id, created_by)`,
    )
    .eq('status', 'discarded')
    // Dueña 14-11 — la que la IA rescató y se fue al banco (la búsqueda ya tenía sus
    // 10) no es una descartada: espera en el banco para búsquedas futuras.
    .or('evidence->claude_rescue->>banked.is.null,evidence->claude_rescue->>banked.neq.true');

  if (filters.batchId) {
    if (allowedBatchIds !== null && !allowedBatchIds.includes(filters.batchId)) {
      dispositionQuery = dispositionQuery.eq('batch_id', '00000000-0000-0000-0000-000000000000');
    } else {
      dispositionQuery = dispositionQuery.eq('batch_id', filters.batchId);
    }
  } else if (allowedBatchIds !== null) {
    dispositionQuery = dispositionQuery.in('batch_id', allowedBatchIds);
  }
  if (filters.search) {
    dispositionQuery = dispositionQuery.ilike('name', `%${filters.search.trim()}%`);
  }
  if (filters.country) {
    const clean = filters.country.trim();
    dispositionQuery =
      clean.length === 2
        ? dispositionQuery.eq('country_code', clean.toUpperCase())
        : dispositionQuery.ilike('country_code', `%${clean}%`);
  }
  if (filters.industry) {
    dispositionQuery = dispositionQuery.eq('industry', filters.industry);
  }
  if (filters.disposition) {
    dispositionQuery = dispositionQuery.eq('disposition', filters.disposition);
  }

  const limit = filters.limit ?? 2000;
  dispositionQuery = dispositionQuery.order('created_at', { ascending: false }).limit(limit);

  const { data: dispositionRows, error: dispositionError } = await dispositionQuery;
  if (dispositionError) {
    throw new Error(`Error al consultar disposiciones descartadas: ${dispositionError.message}`);
  }

  // Propuesta 09-12 — el dueño de la búsqueda de cada disposición (columna «Responsable»).
  const batchOwnerByBatchId = new Map<string, string | null>();
  const dispositionItems = (dispositionRows ?? []).map((raw) => {
    const batch = raw.batch as { name: string; owner_id?: string | null; created_by?: string | null } | null;
    const row = toDispositionRow(raw as Record<string, unknown>);
    batchOwnerByBatchId.set(row.batchId, batch?.owner_id ?? batch?.created_by ?? null);
    return dispositionToItem(row, batch?.name ?? null);
  });
  // Propuesta 09-12 — la ficha completa de cada candidato descartado (datos de empresa y
  // responsable), para las columnas nuevas. La rellenan las fuentes B y C.
  const candidateRowsById = new Map<string, CandidateListRow>();

  // ── Source B: manual discards already in prospect_candidates ───────────
  // 'manual_discard' filter means "show only Source B"; any other named
  // disposition filter means "show only Source A" (manual discards never
  // carry a pipeline disposition code).
  let candidateItems: DiscardedProspectItem[] = [];
  if (!filters.disposition || filters.disposition === 'manual_discard') {
    const { candidates } = await getGlobalCandidatesList({
      search: filters.search,
      country: filters.country,
      industry: filters.industry,
      batchId: filters.batchId,
      ownerUserIds: filters.ownerUserIds,
      statuses: ['discarded'],
      limit,
      offset: 0,
    });
    for (const c of candidates) candidateRowsById.set(c.id, c as unknown as CandidateListRow);
    candidateItems = candidates
      // Dueña 14-11 — la que la IA sacó por ser de otra industria y guardó en el banco
      // no es una descartada: espera en el banco para quien busque esa industria.
      .filter((c) => !isBankedByRescue((c as { metadata?: unknown }).metadata))
      .map((c) =>
        candidateToItem(
          c as unknown as Parameters<typeof candidateToItem>[0],
        ),
      );
  }

  // ── Source C: importados que quedaron `duplicate` (AGENT1-IMPORT-DUPLICATES-VISIBLE-1)
  // La importación no escribe en el ledger de disposiciones (su CHECK no admite
  // `external_import`), así que sin esto sus duplicados eran invisibles.
  let importDuplicateItems: DiscardedProspectItem[] = [];
  if (filters.disposition !== 'manual_discard') {
    const { candidates: importDuplicates } = await getGlobalCandidatesList({
      search: filters.search,
      country: filters.country,
      industry: filters.industry,
      batchId: filters.batchId,
      ownerUserIds: filters.ownerUserIds,
      // FEEDBACK 14-12 — todas las fuentes: también los duplicados de las búsquedas.
      statuses: ['duplicate'],
      limit,
      offset: 0,
    });
    for (const c of importDuplicates) candidateRowsById.set(c.id, c as unknown as CandidateListRow);
    importDuplicateItems = importDuplicates
      .map((c) => c as unknown as ImportDuplicateCandidateRow)
      .filter(isDuplicateCandidate)
      .map(importDuplicateToItem)
      .filter((item) => matchesDispositionFilter(item, filters.disposition));
  }

  const merged = [...dispositionItems, ...candidateItems, ...importDuplicateItems].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );

  const offset = filters.offset ?? 0;
  const page = await withCompanyAndResponsible(
    await withDiscardedByNames(merged.slice(offset, offset + limit)),
    { candidateRowsById, batchOwnerByBatchId, supabase },
  );

  return { items: page, total: merged.length };
}

/** La ficha de un candidato tal como la devuelve la lista global (fila completa + responsable). */
type CandidateListRow = DiscardedCandidateCompanyRow & {
  id: string;
  batch_id: string;
  assigned_to?: string | null;
  responsible?: { id: string; name: string } | null;
};

/** Columnas de la ficha que hacen falta para las columnas nuevas de «Descartadas». */
const CANDIDATE_COMPANY_COLUMNS =
  'id, batch_id, assigned_to, website, city, region, company_size, employee_count, linkedin_url, tax_identifier, tax_identifier_type, matched_hubspot_company_id, metadata';

/**
 * Propuesta 09-12 — datos de empresa y responsable de cada fila de la página:
 *  - con candidato: de su ficha (si la disposición apunta a un candidato que no vino en la
 *    lista, se lee con la sesión: está en una búsqueda del alcance);
 *  - sin candidato: de su `evidence` (si no lo trae, «—»).
 * Responsable: el del candidato o, si no hay, el dueño de la búsqueda. Sólo lee SellUp; si una
 * lectura falla, la fila sale igual sin ese dato.
 */
async function withCompanyAndResponsible(
  items: DiscardedProspectItem[],
  ctx: {
    candidateRowsById: Map<string, CandidateListRow>;
    batchOwnerByBatchId: Map<string, string | null>;
    supabase: Awaited<ReturnType<typeof createClient>>;
  },
): Promise<DiscardedProspectItem[]> {
  if (items.length === 0) return items;
  const missing = [
    ...new Set(
      items
        .map((item) => item.candidateId)
        .filter((id): id is string => !!id && !ctx.candidateRowsById.has(id)),
    ),
  ];
  if (missing.length > 0) {
    try {
      const { data } = await ctx.supabase
        .from('prospect_candidates')
        .select(CANDIDATE_COMPANY_COLUMNS)
        .in('id', missing.slice(0, 1000));
      for (const row of (data ?? []) as unknown as CandidateListRow[]) ctx.candidateRowsById.set(row.id, row);
    } catch {
      // Sin la ficha queda lo que traiga la evidencia.
    }
  }

  const responsibleIds = new Map<string, string | null>();
  for (const item of items) {
    const row = item.candidateId ? ctx.candidateRowsById.get(item.candidateId) : undefined;
    responsibleIds.set(
      item.itemId,
      row?.responsible?.id ?? row?.assigned_to ?? ctx.batchOwnerByBatchId.get(item.batchId) ?? null,
    );
  }
  let names = new Map<string, string>();
  try {
    names = await loadDirectoryNames([...responsibleIds.values()]);
  } catch {
    // Sin nombres, la columna «Responsable» sale vacía.
  }

  return items.map((item) => {
    const row = item.candidateId ? ctx.candidateRowsById.get(item.candidateId) : undefined;
    const fromEvidence = companyFromEvidence(item.evidence);
    const company = row ? mergeDiscardedCompany(companyFromCandidateRow(row), fromEvidence) : fromEvidence;
    const responsibleId = responsibleIds.get(item.itemId) ?? null;
    return {
      ...item,
      company,
      responsibleId,
      responsibleName: row?.responsible?.name ?? (responsibleId ? (names.get(responsibleId) ?? null) : null),
    };
  });
}

/**
 * Detail lookup for one item, addressed by its composite `itemId`
 * (`disposition:<id>` or `candidate:<id>`). Applies the same scope guard as
 * the list: an item outside the viewer's allowed batches returns null, same
 * contract as `getProspectBatchById`.
 */
export async function getDiscardedProspectDetail(
  itemId: string,
): Promise<DiscardedProspectItem | null> {
  await requireActiveUser();

  const [source, id] = itemId.split(':', 2) as [DiscardedProspectItemSource | undefined, string | undefined];
  if (!id || (source !== 'disposition' && source !== 'candidate')) return null;

  const allowedBatchIds = await resolveAllowedBatchIds();
  if (allowedBatchIds !== null && allowedBatchIds.length === 0) return null;

  const supabase = await createClient();

  if (source === 'disposition') {
    const { data, error } = await supabase
      .from('prospect_discarded_dispositions')
      .select(`*, batch:prospect_batches!prospect_discarded_dispositions_batch_id_fkey(name)`)
      .eq('id', id)
      .maybeSingle();
    if (error || !data) return null;
    if (allowedBatchIds !== null && !allowedBatchIds.includes(data.batch_id as string)) {
      return null;
    }
    const batch = data.batch as { name: string } | null;
    return dispositionToItem(toDispositionRow(data as Record<string, unknown>), batch?.name ?? null);
  }

  // source === 'candidate'
  const { data, error } = await supabase
    .from('prospect_candidates')
    .select(`*, batch:prospect_batches!prospect_candidates_batch_id_fkey(name, source, created_at)`)
    .eq('id', id)
    .maybeSingle();
  if (error || !data) return null;
  // Misma regla que «Por revisar»: su búsqueda en el alcance, o asignada a alguien
  // del alcance (aunque la búsqueda sea de otro equipo).
  if (
    allowedBatchIds !== null &&
    !allowedBatchIds.includes(data.batch_id as string) &&
    !(await canActOnCandidate(data.id as string))
  ) {
    return null;
  }
  if (isDuplicateCandidate(data as { status?: string })) {
    return importDuplicateToItem(data as unknown as ImportDuplicateCandidateRow);
  }
  if (data.status !== 'discarded') return null;
  const [item] = await withDiscardedByNames([candidateToItem(data as unknown as Parameters<typeof candidateToItem>[0])]);
  return item;
}

/** Completa el nombre de quien descartó (una sola lectura por página). */
async function withDiscardedByNames(items: DiscardedProspectItem[]): Promise<DiscardedProspectItem[]> {
  const ids = items.map((item) => item.discardedById ?? null);
  if (!ids.some(Boolean)) return items;
  // Directorio (cliente de servicio): la RLS no deja a un no-admin leer el nombre
  // de otra persona. Los ítems ya pasaron por el alcance.
  const names = await loadDirectoryNames(ids);
  return items.map((item) =>
    item.discardedById ? { ...item, discardedByName: names.get(item.discardedById) ?? null } : item,
  );
}
