/**
 * A1-NAME-SEARCH-2 — «Empresas por nombre»: ¿ya está en SellUp o en HubSpot, y en qué país?
 *
 * Sólo lectura y sin costo. Se mira en TODO SellUp con el cliente de servicio (una empresa
 * la puede llevar otra persona: igual cuenta como «ya está») — Empresas y «Por revisar» —
 * y en HubSpot con el mismo buscador de la consulta general. La decisión de «es la misma»
 * y de qué países quedan tomados es pura (`summarizeNameSearchCheck`).
 */

import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { loadDirectoryNames } from '@/modules/access/user-directory.server';
import { lookupHubSpotSearch } from '@/modules/hubspot-lookup/lookup.server';
import { normalizeRecordsQuery } from '@/modules/global-search/types';
import { corporateTreeCountryCode } from '@/modules/prospect-batches/corporate-tree/corporate-tree-root-lookup';
import {
  summarizeNameSearchCheck,
  typedDomain,
  type NameSearchCheck,
  type NameSearchKnownRecord,
} from '@/modules/prospect-batches/name-search/name-search';

const ROWS_PER_SOURCE = 25;
/** Los estados de «Por revisar» (los mismos que su lista y la búsqueda general). */
const PENDING_PROSPECT_STATUSES = ['needs_review', 'generated', 'normalized'];

type AccountRow = { name: string; domain: string | null; country_code: string | null; country: string | null; owner_id: string | null };
type CandidateRow = { name: string; domain: string | null; country_code: string | null; country: string | null };

function countryOf(code: string | null, name: string | null): string | null {
  return corporateTreeCountryCode(code) ?? corporateTreeCountryCode(name);
}

/** Filtro de PostgREST por nombre (y por dominio si se escribió una web). */
function nameFilter(query: string, domain: string | null): string {
  const filters = [`name.ilike.%${query}%`];
  if (domain) filters.push(`domain.eq.${domain}`);
  return filters.join(',');
}

async function sellUpAccounts(query: string, domain: string | null): Promise<NameSearchKnownRecord[]> {
  const { data, error } = await createSupabaseAdminClient()
    .from('accounts')
    .select('name, domain, country_code, country, owner_id')
    .is('archived_at', null)
    .or(nameFilter(query, domain))
    .limit(ROWS_PER_SOURCE);
  if (error) throw new Error(`accounts: ${error.message}`);
  const rows = (data ?? []) as AccountRow[];
  let owners = new Map<string, string>();
  try {
    owners = await loadDirectoryNames(rows.map((r) => r.owner_id));
  } catch {
    // Sin nombres de responsables: se muestra igual, sin «la lleva …».
  }
  return rows.map((row) => ({
    source: 'sellup' as const,
    name: row.name,
    domain: row.domain,
    countryCode: countryOf(row.country_code, row.country),
    ownerName: row.owner_id ? (owners.get(row.owner_id) ?? null) : null,
  }));
}

async function reviewCandidates(query: string, domain: string | null): Promise<NameSearchKnownRecord[]> {
  const { data, error } = await createSupabaseAdminClient()
    .from('prospect_candidates')
    .select('name, domain, country_code, country')
    .in('status', PENDING_PROSPECT_STATUSES)
    .or(nameFilter(query, domain))
    .limit(ROWS_PER_SOURCE);
  if (error) throw new Error(`prospect_candidates: ${error.message}`);
  return ((data ?? []) as CandidateRow[]).map((row) => ({
    source: 'review' as const,
    name: row.name,
    domain: row.domain,
    countryCode: countryOf(row.country_code, row.country),
    ownerName: null,
  }));
}

async function hubSpotCompanies(query: string): Promise<{ records: NameSearchKnownRecord[]; unavailable: boolean }> {
  const result = await lookupHubSpotSearch(query);
  if (result.status !== 'ok') return { records: [], unavailable: true };
  return {
    unavailable: false,
    records: result.companies.map((hit) => ({
      source: 'hubspot' as const,
      name: hit.name,
      domain: hit.domain,
      countryCode: corporateTreeCountryCode(hit.country),
      ownerName: hit.ownerName,
    })),
  };
}

/**
 * Mira UN nombre. Si SellUp no se puede leer, lanza: sin saber si ya está, no se busca
 * (no pagar fichas de empresas que podrían ser de otra persona).
 */
async function checkOne(name: string): Promise<NameSearchCheck> {
  const domain = typedDomain(name);
  // Con una web, se busca por su nombre corto («postobon.com» → «postobon»).
  const query = normalizeRecordsQuery(domain ? domain.split('.')[0] : name);
  if (!query) return summarizeNameSearchCheck(name, [], false);
  const [accounts, candidates, hubspot] = await Promise.all([
    sellUpAccounts(query, domain),
    reviewCandidates(query, domain),
    hubSpotCompanies(domain ?? query).catch(() => ({ records: [], unavailable: true })),
  ]);
  return summarizeNameSearchCheck(name, [...accounts, ...candidates, ...hubspot.records], hubspot.unavailable);
}

export async function checkNamesInSellUpAndHubSpot(names: readonly string[]): Promise<NameSearchCheck[]> {
  return Promise.all(names.map((name) => checkOne(name)));
}
