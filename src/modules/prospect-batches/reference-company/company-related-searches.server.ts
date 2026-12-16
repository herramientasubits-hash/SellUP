// Sin 'server-only' (como record-scope.server): lo importa una acción ('use server') que el cliente referencia.
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { isAgent1SupplierSearchEnabled } from '@/lib/feature-flags.server';
import { canReviewCandidate } from '@/modules/access/capabilities';
import { loadCandidateReviewContext } from '@/modules/access/capabilities.server';
import { loadDirectoryUsers } from '@/modules/access/user-directory.server';
import { resolveCandidateResponsibleId } from '@/modules/assignment/assignment-core';
import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import { resolveFoundCompanyAccess } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-core';
import {
  COMPANY_RELATED_SEARCHES_MAX,
  foundCompanyStatusLabel,
  type CompanyRelatedSearch,
  type CompanyRelatedSearchesResult,
  type CompanySearchMode,
  type FoundCompanyRow,
} from './company-related-searches';
import {
  hubspotIdOrNull,
  isUuid,
  matchBatchToCompany,
  normalizeReferenceCompanyDomain,
  readBatchReferenceSignals,
  type ViewedCompanyIdentity,
} from './reference-company';

/**
 * Propuesta 15-12 (secciones 6, 8 y 9) — lo que se buscó de una empresa y lo que
 * puede hacer quien mira con cada empresa encontrada.
 *
 * Regla final de Bryan (15-12): CUALQUIER persona activa ve el árbol, los competidores
 * y los proveedores de cualquier empresa, sea o no su dueña. Por eso se lee con el
 * cliente de servicio (después de comprobar que quien pide está activo). Ver no da
 * permiso de actuar: cada empresa encontrada trae su `access` (sección 6), y cada
 * acción lo vuelve a validar en el servidor.
 */

type Admin = ReturnType<typeof createSupabaseAdminClient>;

const BATCH_COLUMNS = 'id, created_at, created_by, owner_id, country, metadata';
const CANDIDATE_COLUMNS =
  'id, batch_id, name, country_code, domain, status, assigned_to, matched_hubspot_company_id, converted_account_id, matched_account_id, metadata';
const MAX_CANDIDATES = 600;

type BatchRow = {
  id: string;
  created_at: string;
  created_by: string | null;
  owner_id: string | null;
  country: string | null;
  metadata: Record<string, unknown> | null;
};

type CandidateRow = {
  id: string;
  batch_id: string;
  name: string;
  country_code: string | null;
  domain: string | null;
  status: string | null;
  assigned_to: string | null;
  matched_hubspot_company_id: string | null;
  converted_account_id: string | null;
  matched_account_id: string | null;
  metadata: Record<string, unknown> | null;
};

/** La empresa que se mira, con lo que la identifica (de quien sea). */
async function loadViewedCompany(
  admin: Admin,
  ref: { accountId: string | null; candidateId: string | null },
): Promise<ViewedCompanyIdentity | null> {
  if (ref.accountId) {
    const { data } = await admin.from('accounts').select('id, name, domain, hubspot_company_id').eq('id', ref.accountId).maybeSingle();
    if (!data) return null;
    const { data: converted } = await admin.from('prospect_candidates').select('id').eq('converted_account_id', ref.accountId).limit(50);
    const domain = normalizeReferenceCompanyDomain(data.domain as string | null);
    return {
      accountId: data.id as string,
      candidateIds: ((converted as Array<{ id: string }> | null) ?? []).map((row) => row.id),
      hubspotCompanyId: hubspotIdOrNull(data.hubspot_company_id),
      domains: domain ? [domain] : [],
      name: (data.name as string | null) ?? null,
    };
  }
  if (!ref.candidateId) return null;
  const { data } = await admin
    .from('prospect_candidates')
    .select('id, name, domain, matched_hubspot_company_id, converted_account_id')
    .eq('id', ref.candidateId)
    .maybeSingle();
  if (!data) return null;
  const domain = normalizeReferenceCompanyDomain(data.domain as string | null);
  return {
    accountId: (data.converted_account_id as string | null) ?? null,
    candidateIds: [data.id as string],
    hubspotCompanyId: hubspotIdOrNull(data.matched_hubspot_company_id),
    domains: domain ? [domain] : [],
    name: (data.name as string | null) ?? null,
  };
}

/** Los lotes de esta forma que pueden ser de esta empresa (se confirman después, uno por uno). */
async function findCandidateBatches(admin: Admin, mode: CompanySearchMode, company: ViewedCompanyIdentity): Promise<BatchRow[]> {
  const base = () =>
    admin
      .from('prospect_batches')
      .select(BATCH_COLUMNS)
      .eq('metadata->>search_mode', mode)
      .order('created_at', { ascending: false })
      .limit(COMPANY_RELATED_SEARCHES_MAX);
  const queries: Array<PromiseLike<{ data: unknown }>> = [];
  if (company.accountId) {
    queries.push(base().eq('metadata->reference_company->>account_id', company.accountId));
    if (mode === 'competitors') queries.push(base().eq('metadata->competitor_search->reference->>account_id', company.accountId));
  }
  if (company.candidateIds.length > 0) {
    queries.push(base().in('metadata->reference_company->>candidate_id', company.candidateIds.slice(0, 50)));
  }
  if (company.hubspotCompanyId) {
    queries.push(base().eq('metadata->reference_company->>hubspot_company_id', company.hubspotCompanyId));
  }
  for (const domain of company.domains.slice(0, 3)) {
    queries.push(base().contains('metadata', { reference_company: { domains: [domain] } }));
    if (mode === 'competitors') queries.push(base().eq('metadata->competitor_search->reference->>domain', domain));
  }
  // Proveedores viejos: sólo guardaban el nombre. Se enlazan si coincide exacto.
  if (mode === 'suppliers' && company.name && company.name.trim().length >= 2) {
    const escaped = company.name.trim().replace(/[\\%_]/g, (c) => `\\${c}`);
    queries.push(base().ilike('metadata->supplier_search->>reference_company_name', escaped));
  }
  const results = await Promise.all(queries.map((query) => Promise.resolve(query).catch(() => ({ data: null }))));
  const byId = new Map<string, BatchRow>();
  for (const result of results) for (const row of (result.data as BatchRow[] | null) ?? []) byId.set(row.id, row);
  return [...byId.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, COMPANY_RELATED_SEARCHES_MAX);
}

function countryLabels(batch: BatchRow): string[] {
  const codes = new Set<string>();
  const meta = batch.metadata ?? {};
  const code = typeof meta.country_code === 'string' ? meta.country_code : null;
  if (code) codes.add(code);
  const fromCode = [...codes].map((c) => LATAM_COUNTRIES.find((country) => country.code === c)?.name ?? c);
  if (fromCode.length > 0) return fromCode;
  return batch.country ? [batch.country] : [];
}

/**
 * Las empresas encontradas por estos lotes, con lo que quien mira puede hacer con cada
 * una (sección 6). Lo usan los apartados de la empresa y el desplegable por lotes.
 */
export async function loadFoundCompaniesByBatch(
  batches: ReadonlyArray<Pick<BatchRow, 'id' | 'owner_id' | 'created_by'>>,
): Promise<Map<string, FoundCompanyRow[]>> {
  const out = new Map<string, FoundCompanyRow[]>();
  if (batches.length === 0) return out;
  const admin = createSupabaseAdminClient();
  const { data } = await admin
    .from('prospect_candidates')
    .select(CANDIDATE_COLUMNS)
    .in('batch_id', batches.map((batch) => batch.id))
    .order('created_at', { ascending: true })
    .limit(MAX_CANDIDATES);
  const candidates = (data as CandidateRow[] | null) ?? [];
  const batchById = new Map(batches.map((batch) => [batch.id, batch]));

  const accountIds = [
    ...new Set(
      candidates
        .map((row) => row.converted_account_id ?? (row.status === 'duplicate' ? row.matched_account_id : null))
        .filter((id): id is string => !!id),
    ),
  ];
  const { data: accountRows } = accountIds.length
    ? await admin.from('accounts').select('id, owner_id').in('id', accountIds)
    : { data: [] };
  const accountOwner = new Map(((accountRows as Array<{ id: string; owner_id: string | null }> | null) ?? []).map((row) => [row.id, row.owner_id]));

  const responsibleOf = (row: CandidateRow) => {
    const batch = batchById.get(row.batch_id);
    return resolveCandidateResponsibleId({
      assignedTo: row.assigned_to,
      batchOwnerId: batch?.owner_id ?? null,
      batchCreatedBy: batch?.created_by ?? null,
    });
  };
  const peopleIds = [...candidates.map(responsibleOf), ...accountOwner.values()];
  const [people, review, activeRows] = await Promise.all([
    loadDirectoryUsers(peopleIds).catch(() => new Map()),
    loadCandidateReviewContext(),
    admin
      .from('internal_users')
      .select('id, access_status')
      .in('id', [...new Set([...accountOwner.values()].filter((id): id is string => !!id))]),
  ]);
  const activeOwners = new Set(
    ((activeRows.data as Array<{ id: string; access_status: string }> | null) ?? [])
      .filter((row) => row.access_status === 'active')
      .map((row) => row.id),
  );

  for (const row of candidates) {
    const batch = batchById.get(row.batch_id);
    const accountId = row.converted_account_id ?? (row.status === 'duplicate' ? row.matched_account_id : null);
    const ownerId = accountId ? (accountOwner.get(accountId) ?? null) : null;
    const responsibleId = accountId ? ownerId : responsibleOf(row);
    const responsibleName = responsibleId ? (people.get(responsibleId)?.name ?? null) : null;
    const hubspotCompanyId = hubspotIdOrNull(row.matched_hubspot_company_id);
    const viewerCanReview = canReviewCandidate(
      review.access,
      { assignedTo: row.assigned_to, batchOwnerId: batch?.owner_id ?? null, batchCreatedBy: batch?.created_by ?? null },
      { enforced: review.enforced, team: review.team },
    );
    const access = resolveFoundCompanyAccess({
      viewerCanReview,
      account: accountId
        ? {
            ownerIsViewer: !!ownerId && ownerId === review.access.userId,
            hasOwner: !!ownerId,
            ownerActive: !!ownerId && activeOwners.has(ownerId),
            ownerName: ownerId ? (people.get(ownerId)?.name ?? null) : null,
          }
        : null,
      // En HubSpot: libre si llegó a «Por revisar» (pasó «una empresa, un vendedor») o si
      // salió de las empresas libres de HubSpot; una duplicada de HubSpot la tiene otro.
      hubspot: hubspotCompanyId
        ? { free: row.status !== 'duplicate' || Boolean(row.metadata?.hubspot_free_pool), ownerName: null }
        : null,
      candidateResponsibleName: people.get(responsibleOf(row) ?? '')?.name ?? null,
    });
    const list = out.get(row.batch_id) ?? [];
    list.push({
      candidateId: row.id,
      name: row.name,
      countryCode: row.country_code,
      domain: row.domain,
      statusLabel: foundCompanyStatusLabel(row),
      responsibleName,
      hubspotCompanyId,
      accountId,
      access,
    });
    out.set(row.batch_id, list);
  }
  return out;
}

/** Sección 9 — las búsquedas de Competidores o Proveedores de una empresa, más nuevas arriba. */
export async function loadCompanyRelatedSearches(input: {
  accountId?: string | null;
  candidateId?: string | null;
  mode: CompanySearchMode;
}): Promise<CompanyRelatedSearchesResult> {
  const suppliersEnabled = isAgent1SupplierSearchEnabled();
  const accountId = isUuid(input.accountId) ? input.accountId : null;
  const candidateId = !accountId && isUuid(input.candidateId) ? input.candidateId : null;
  if (!accountId && !candidateId) return { ok: false, message: 'No encontré la empresa.' };
  if (input.mode === 'suppliers' && !suppliersEnabled) return { ok: true, searches: [], suppliersEnabled };

  const admin = createSupabaseAdminClient();
  const company = await loadViewedCompany(admin, { accountId, candidateId });
  if (!company) return { ok: false, message: 'No encontré la empresa.' };

  const candidatesBatches = await findCandidateBatches(admin, input.mode, company);
  const matched = candidatesBatches
    .map((batch) => ({ batch, match: matchBatchToCompany(readBatchReferenceSignals(batch.metadata), company) }))
    .filter((entry) => entry.match !== null);
  if (matched.length === 0) return { ok: true, searches: [], suppliersEnabled };

  const [found, people] = await Promise.all([
    loadFoundCompaniesByBatch(matched.map(({ batch }) => batch)),
    loadDirectoryUsers(matched.map(({ batch }) => batch.created_by)).catch(() => new Map()),
  ]);
  const searches: CompanyRelatedSearch[] = matched.map(({ batch, match }) => {
    const companies = found.get(batch.id) ?? [];
    return {
      batchId: batch.id,
      mode: input.mode,
      createdAt: batch.created_at,
      countryLabels: countryLabels(batch),
      createdByName: batch.created_by ? (people.get(batch.created_by)?.name ?? null) : null,
      found: companies.length,
      matchedByName: match === 'by_name',
      companies,
    };
  });
  return { ok: true, searches, suppliersEnabled };
}
