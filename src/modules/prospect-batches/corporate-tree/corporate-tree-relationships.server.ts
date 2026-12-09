/**
 * Agente 1 · Búsqueda en árbol — las asociaciones de UN lote, para su página
 * (sólo lectura con la sesión; RLS de la migración 148). Nunca lanza.
 */

import { createClient } from '@/lib/supabase/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { pickHubSpotLinkId } from './corporate-tree-associations';
import {
  isOwnWebsiteRow,
  ownDomainsWithoutCandidate,
  type CorporateTreeBatchRelationship,
  type CorporateTreeNotWritten,
} from './corporate-tree-batch-groups';

const MAX_ROWS = 300;
const BASE_COLUMNS =
  'related_candidate_id, related_name, related_country_code, related_domain, root_domain, relation_type, relation_detail, evidence_url, matched_hubspot_company_id';
/** FASE C (157): el nivel y de quién depende. Sin la 157 aplicada se lee como antes. */
const LEVEL_COLUMNS = 'id, parent_name, parent_relationship_id, depth';

/**
 * «Ver en HubSpot» en el árbol del lote (Bryan 09-12): el Company ID de HubSpot de la cuenta en
 * que se convirtió cada empresa ya aprobada. Sólo lectura con la sesión; nunca lanza (sin datos,
 * el botón usa el ID de la empresa o de la asociación).
 */
export async function loadConvertedAccountHubSpotIds(
  candidates: ReadonlyArray<{ id: string; converted_account_id?: string | null }>,
): Promise<Map<string, string>> {
  const byCandidate = new Map<string, string>();
  const accountIds = [...new Set(candidates.map((c) => c.converted_account_id).filter((id): id is string => !!id))];
  if (accountIds.length === 0) return byCandidate;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.from('accounts').select('id, hubspot_company_id').in('id', accountIds.slice(0, MAX_ROWS));
    if (error) return byCandidate;
    const byAccount = new Map<string, string>();
    for (const row of data ?? []) {
      const id = pickHubSpotLinkId(row.hubspot_company_id as string | null);
      if (id) byAccount.set(row.id as string, id);
    }
    for (const c of candidates) {
      const id = c.converted_account_id ? byAccount.get(c.converted_account_id) : undefined;
      if (id) byCandidate.set(c.id, id);
    }
  } catch {
    // Sin la cuenta no se pierde nada: queda el ID de la empresa o de la asociación.
  }
  return byCandidate;
}

export async function loadCorporateTreeBatchRelationships(batchId: string): Promise<CorporateTreeBatchRelationship[]> {
  try {
    const supabase = await createClient();
    const read = (columns: string) =>
      supabase.from('agent1_company_relationships').select(columns).eq('batch_id', batchId).limit(MAX_ROWS);
    let { data, error } = await read(`${BASE_COLUMNS}, ${LEVEL_COLUMNS}`);
    if (error) ({ data, error } = await read(BASE_COLUMNS));
    if (error) return [];
    const relationships = (data ?? []) as unknown as CorporateTreeBatchRelationship[];
    // Por qué está en «Descartadas» la que no entró (sin web o posible duplicado en HubSpot).
    const { data: discards } = await supabase
      .from('prospect_discarded_dispositions')
      .select('name, reason_code, rescue_decision:evidence->claude_rescue->>decision, rescue_skipped:evidence->claude_domain_search->>skipped')
      .eq('batch_id', batchId)
      .limit(MAX_ROWS);
    const discardByName = new Map(
      (discards ?? []).map((d) => [
        String(d.name).trim().toLowerCase(),
        {
          reason: (d.reason_code as string | null) ?? null,
          rescue: ((d as { rescue_decision?: unknown }).rescue_decision as string | null) ?? null,
          skipped: ((d as { rescue_skipped?: unknown }).rescue_skipped as string | null) ?? null,
        },
      ]),
    );
    const withReasons = relationships.map((rel) => {
      if (rel.related_candidate_id) return rel;
      const discard = discardByName.get(rel.related_name.trim().toLowerCase());
      return {
        ...rel,
        discard_reason_code: discard?.reason ?? null,
        rescue_decision: discard?.rescue ?? null,
        rescue_skipped: discard?.skipped ?? null,
      };
    });
    // Las que tienen web propia y no entraron porque esa web ya está en otra búsqueda o
    // cuenta («una empresa, un vendedor»). Prod 15-10, Citigroup: aparecían como «web del grupo».
    const ownDomains = ownDomainsWithoutCandidate(withReasons);
    if (ownDomains.length === 0) return withReasons;
    // Por qué el escritor no las escribió (lo guarda la corrida en el lote).
    const { data: batch } = await supabase
      .from('prospect_batches')
      .select('not_written:metadata->corporate_tree->not_written')
      .eq('id', batchId)
      .maybeSingle();
    const notWritten = Array.isArray((batch as { not_written?: unknown } | null)?.not_written)
      ? ((batch as { not_written: CorporateTreeNotWritten[] }).not_written)
      : [];
    const valid = notWritten.filter((n) => typeof n?.reason === 'string' && typeof n?.name === 'string');
    const reasonByDomain = new Map(valid.filter((n) => typeof n.domain === 'string').map((n) => [n.domain!.toLowerCase(), n.reason]));
    // Lotes del 15-10 sin la web en el motivo: por nombre y país.
    const reasonByName = new Map(valid.map((n) => [`${n.name.trim().toLowerCase()}|${n.countryCode}`, n.reason]));
    // Migración 166: «ya está en SellUp» mira TODO SellUp (una empresa, un vendedor), no
    // sólo lo que la sesión ve. Sólo devuelve dominios: sí/no por empresa.
    const everyone = createSupabaseAdminClient();
    // Fase 2 (migración 171): una empresa de SellUp que tiene esa web como dominio SECUNDARIO
    // (ficha fusionada en HubSpot) también cuenta como «ya está en SellUp».
    const [candidates, accounts, bySecondary] = await Promise.all([
      everyone.from('prospect_candidates').select('domain').in('domain', ownDomains).neq('batch_id', batchId).limit(MAX_ROWS),
      everyone.from('accounts').select('domain').in('domain', ownDomains).is('archived_at', null).limit(MAX_ROWS),
      everyone.from('accounts').select('additional_domains').overlaps('additional_domains', ownDomains).is('archived_at', null).limit(MAX_ROWS),
    ]);
    const secondaryDomains = (bySecondary.data ?? []).flatMap((r) =>
      Array.isArray(r.additional_domains) ? (r.additional_domains as unknown[]).map((d) => String(d)) : [],
    );
    const known = new Set(
      [...[...(candidates.data ?? []), ...(accounts.data ?? [])].map((r) => String(r.domain ?? '')), ...secondaryDomains]
        .map((d) => d.toLowerCase())
        .filter(Boolean),
    );
    return withReasons.map((rel) => {
      const own = !rel.related_candidate_id && !!rel.related_domain && ownDomains.includes(rel.related_domain) && isOwnWebsiteRow(rel, withReasons);
      if (!own) return rel;
      const domain = (rel.related_domain as string).toLowerCase();
      return {
        ...rel,
        own_website: true,
        known_in_sellup: known.has(domain),
        not_written_reason:
          reasonByDomain.get(domain) ?? reasonByName.get(`${rel.related_name.trim().toLowerCase()}|${rel.related_country_code}`) ?? null,
      };
    });
  } catch {
    return [];
  }
}

/** El árbol de arriba de un lote que se buscó desde una filial («Buscar su árbol»). */
export type CorporateTreeParentTree = { batchId: string; rootName: string; branchName: string };

/** FASE C — de qué árbol es rama este lote (`null` si es una búsqueda directa o sin la 157). Nunca lanza. */
export async function loadCorporateTreeParent(
  relationships: readonly CorporateTreeBatchRelationship[],
): Promise<CorporateTreeParentTree | null> {
  const parentId = relationships.find((r) => r.parent_relationship_id)?.parent_relationship_id;
  if (!parentId) return null;
  try {
    const supabase = await createClient();
    const { data } = await supabase
      .from('agent1_company_relationships')
      .select('batch_id, root_name, related_name')
      .eq('id', parentId)
      .maybeSingle();
    const row = data as { batch_id?: string; root_name?: string; related_name?: string } | null;
    return row?.batch_id && row.root_name && row.related_name
      ? { batchId: row.batch_id, rootName: row.root_name, branchName: row.related_name }
      : null;
  } catch {
    return null;
  }
}
