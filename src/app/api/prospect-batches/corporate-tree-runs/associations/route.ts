import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { canActOnAccount, canActOnCandidate } from '@/modules/access/record-scope.server';
import {
  isAccountInTree,
  isCandidateInTree,
  isTreeBatchVisible,
} from '@/modules/prospect-batches/corporate-tree/tree-visibility.server';
import { treeRowAccountId } from '@/modules/prospect-batches/corporate-tree/tree-company-view';
import {
  buildCorporateTreeViews,
  linkTreeRecordsToCandidates,
  pickHubSpotLinkId,
  type CorporateTreeBatchCandidateRef,
  type CorporateTreeSelf,
  type CorporateTreeAssociationsResponse,
  type CorporateTreeView,
  type CorporateTreeRelationshipRecord,
} from '@/modules/prospect-batches/corporate-tree/corporate-tree-associations';
import { loadCorporateTreeHubSpotFamily } from '@/modules/prospect-batches/corporate-tree/corporate-tree-hubspot-family.server';

/**
 * Agente 1 · Búsqueda en árbol — las asociaciones de UNA empresa para su ficha
 * (pestaña «Asociaciones»): una de «Por revisar» (`candidateId`) o una cuenta
 * (`accountId`). Sólo lectura con la sesión del vendedor (RLS de la migración 148). Sin la 148 responde `available: false` y la ficha lo dice.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ROWS = 300;
const NO_STORE = { 'Cache-Control': 'no-store' };
const COLUMNS =
  'batch_id, root_name, root_candidate_id, root_account_id, related_candidate_id, related_name, related_country_code, relation_type, relation_detail, evidence_url, matched_hubspot_company_id, created_at';


type Reader = Awaited<ReturnType<typeof createClient>>;

/** Cómo encontrar los árboles de una ficha de «Por revisar» o de una cuenta. */
type SelfLookup = { filter: string; self: CorporateTreeSelf; fallbackBatchId: string | null; hubspotCompanyId: string | null };

async function resolveSelf(
  supabase: Reader,
  ref: { candidateId: string | null; accountId: string | null },
): Promise<SelfLookup | null> {
  if (ref.candidateId) {
    const { data } = await supabase
      .from('prospect_candidates')
      .select('batch_id, matched_hubspot_company_id')
      .eq('id', ref.candidateId)
      .maybeSingle();
    return {
      filter: `related_candidate_id.eq.${ref.candidateId},root_candidate_id.eq.${ref.candidateId}`,
      self: { candidateIds: new Set([ref.candidateId]) },
      // La empresa pudo entrar después, con el rescate: su asociación está en su lote, sin id.
      fallbackBatchId: (data?.batch_id as string | undefined) ?? null,
      // Si ya está en HubSpot, la pestaña trae también las asociadas de su ficha.
      hubspotCompanyId: String(data?.matched_hubspot_company_id ?? '').replace(/\D/g, '') || null,
    };
  }
  if (!ref.accountId) return null;
  const account = await supabase.from('accounts').select('id, hubspot_company_id').eq('id', ref.accountId).maybeSingle();
  if (account.error || !account.data) return null;
  const converted = await supabase.from('prospect_candidates').select('id').eq('converted_account_id', ref.accountId).limit(MAX_ROWS);
  const candidateIds = new Set((converted.data ?? []).map((r) => r.id as string).filter((id) => UUID.test(id)));
  const hubspotId = String(account.data.hubspot_company_id ?? '').replace(/\D/g, '') || null;
  const parts = [
    `root_account_id.eq.${ref.accountId}`,
    ...(candidateIds.size > 0 ? [`related_candidate_id.in.(${[...candidateIds].join(',')})`, `root_candidate_id.in.(${[...candidateIds].join(',')})`] : []),
    ...(hubspotId ? [`matched_hubspot_company_id.eq.${hubspotId}`] : []),
  ];
  return {
    filter: parts.join(','),
    self: { candidateIds, hubspotCompanyId: hubspotId, accountId: ref.accountId },
    fallbackBatchId: null,
    hubspotCompanyId: hubspotId,
  };
}

export async function GET(request: NextRequest) {
  const candidateId = request.nextUrl.searchParams.get('candidateId') ?? '';
  const accountId = request.nextUrl.searchParams.get('accountId') ?? '';
  if (!UUID.test(candidateId) && !UUID.test(accountId)) {
    return NextResponse.json({ error: 'invalid_candidate' }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'No autorizado' }, { status: 401 });

  // Usuario ACTIVO y la ficha en su alcance (suya o de su gente): sin esto,
  // cualquiera con sesión leía el árbol de cualquier empresa por su id.
  const { data: me } = await supabase
    .from('internal_users')
    .select('id')
    .eq('auth_user_id', user.id)
    .eq('access_status', 'active')
    .maybeSingle();
  if (!me?.id) return NextResponse.json({ error: 'No autorizado' }, { status: 403 });

  const ref = {
    candidateId: UUID.test(candidateId) ? candidateId : null,
    accountId: UUID.test(candidateId) ? null : accountId,
  };
  const inScope = ref.candidateId ? await canActOnCandidate(ref.candidateId) : await canActOnAccount(ref.accountId ?? '');
  // Propuesta 09-12 (árbol → ficha) — una empresa de otro equipo abierta desde un árbol que la
  // persona sí puede ver: su pestaña «Árbol» se lee (solo lectura), pero sólo con los árboles
  // que esa persona puede ver. Fuera de eso, la regla de siempre: 403.
  const treeBatchId = request.nextUrl.searchParams.get('treeBatchId') ?? '';
  let reader: Reader = supabase;
  let onlyVisibleTrees = false;
  if (!inScope) {
    const viaTree =
      UUID.test(treeBatchId) &&
      (await isTreeBatchVisible(treeBatchId)) &&
      (ref.candidateId ? await isCandidateInTree(treeBatchId, ref.candidateId) : await isAccountInTree(treeBatchId, ref.accountId ?? ''));
    if (!viaTree) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    // La RLS no deja a la sesión leer fichas de otro equipo: cliente de servicio, ya autorizado.
    reader = createSupabaseAdminClient() as unknown as Reader;
    onlyVisibleTrees = true;
  }

  const lookup = await resolveSelf(reader, ref);
  if (!lookup) return NextResponse.json({ available: true, trees: [] } satisfies CorporateTreeAssociationsResponse, { headers: NO_STORE });

  // Las asociadas en HubSpot (sólo lectura) van en paralelo con los árboles de SellUp.
  const [loadedTrees, hubspot] = await Promise.all([loadTrees(reader, lookup), loadCorporateTreeHubSpotFamily(lookup.hubspotCompanyId)]);
  let trees = loadedTrees;
  if (trees && onlyVisibleTrees) {
    const visible = await Promise.all(trees.map((tree) => isTreeBatchVisible(tree.batchId)));
    trees = trees.filter((_, index) => visible[index]);
  }
  const response: CorporateTreeAssociationsResponse = trees ? { available: true, trees, hubspot } : { available: false, trees: [], hubspot };
  return NextResponse.json(response, { headers: NO_STORE });
}

/** Los árboles buscados en SellUp donde aparece la empresa; `null` = la tabla no se pudo leer. */
async function loadTrees(
  supabase: Reader,
  lookup: SelfLookup,
): Promise<CorporateTreeView[] | null> {
  const own = await supabase.from('agent1_company_relationships').select('batch_id').or(lookup.filter).limit(MAX_ROWS);
  if (own.error) return null;

  let batchIds = [...new Set((own.data ?? []).map((r) => r.batch_id as string))];
  if (batchIds.length === 0 && lookup.fallbackBatchId) batchIds = [lookup.fallbackBatchId];
  if (batchIds.length === 0) return [];

  const all = await supabase
    .from('agent1_company_relationships')
    .select(COLUMNS)
    .in('batch_id', batchIds)
    .limit(MAX_ROWS);
  if (all.error) return null;

  const batchCandidates = await supabase
    .from('prospect_candidates')
    .select(`id, batch_id, name, country_code, ${CANDIDATE_STATUS_COLUMNS}`)
    .in('batch_id', batchIds)
    .limit(MAX_ROWS);
  const candidateRows = (batchCandidates.data ?? []) as unknown as Array<CorporateTreeBatchCandidateRef & CandidateStatusRow>;
  const records = linkTreeRecordsToCandidates((all.data ?? []) as CorporateTreeRelationshipRecord[], candidateRows);

  const statusRows: CandidateStatusRow[] = [...candidateRows];
  const known = new Set(candidateRows.map((row) => row.id));
  const missing = [...new Set(records.map((r) => r.related_candidate_id).filter((id): id is string => !!id && !known.has(id)))];
  if (missing.length > 0) {
    const { data } = await supabase.from('prospect_candidates').select(CANDIDATE_STATUS_COLUMNS).in('id', missing);
    statusRows.push(...((data ?? []) as unknown as CandidateStatusRow[]));
  }
  const statusById = new Map<string, string>(statusRows.map((row) => [row.id, row.status]));

  // Propuesta 09-12 (árbol → ficha) — la cuenta de cada empresa: su nombre abre la ficha de cuenta.
  const accountIdByCandidateId = new Map<string, string>();
  for (const row of statusRows) {
    const accountId = treeRowAccountId(row);
    if (accountId) accountIdByCandidateId.set(row.id, accountId);
  }

  return buildCorporateTreeViews(records, lookup.self, statusById, await loadHubSpotIdByCandidateId(supabase, statusRows), accountIdByCandidateId);
}

/** Estado de cada empresa del árbol y lo que hace falta para su «Ver en HubSpot» (Bryan 09-12). */
const CANDIDATE_STATUS_COLUMNS = 'id, status, matched_hubspot_company_id, converted_account_id, matched_account_id';
type CandidateStatusRow = {
  id: string;
  status: string;
  matched_hubspot_company_id: string | null;
  converted_account_id: string | null;
  matched_account_id: string | null;
};

/**
 * «Ver en HubSpot» (Bryan 09-12): el Company ID de cada empresa del árbol, el suyo o, si ya es
 * cuenta, el de la cuenta. Sólo lee SellUp (sin llamadas a HubSpot); si la cuenta no se puede
 * leer, queda el de la empresa.
 */
async function loadHubSpotIdByCandidateId(
  supabase: Reader,
  rows: readonly CandidateStatusRow[],
): Promise<Map<string, string>> {
  const accountIds = [...new Set(rows.map((row) => row.converted_account_id).filter((id): id is string => !!id))];
  const accountHubSpotId = new Map<string, string>();
  if (accountIds.length > 0) {
    const { data } = await supabase.from('accounts').select('id, hubspot_company_id').in('id', accountIds);
    for (const row of data ?? []) {
      const id = pickHubSpotLinkId(row.hubspot_company_id as string | null);
      if (id) accountHubSpotId.set(row.id as string, id);
    }
  }
  const byCandidate = new Map<string, string>();
  for (const row of rows) {
    const id = pickHubSpotLinkId(
      row.matched_hubspot_company_id,
      row.converted_account_id ? accountHubSpotId.get(row.converted_account_id) : null,
    );
    if (id) byCandidate.set(row.id, id);
  }
  return byCandidate;
}
