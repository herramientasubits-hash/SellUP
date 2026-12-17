import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { loadDirectoryUsers } from '@/modules/access/user-directory.server';
import { countryCodeFromName } from '@/modules/prospect-batches/import-free-format';
import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import {
  readHubSpotCompany,
  resolveHubSpotOwnerNames,
  searchHubSpotCompaniesAndContacts,
} from '@/server/integrations/hubspot-lookup/hubspot-lookup.server';
import type { HubSpotCompanyView } from '@/server/integrations/hubspot-lookup/hubspot-lookup-core';
import {
  mergeBulkResolution,
  resolveBulkRowFromAccount,
  type BulkResolution,
  type RumboBulkAccountRecord,
  type RumboBulkHubSpotHit,
  type RumboBulkRow,
  type RumboBulkSellUpHit,
} from './rumbo-bulk-core';

/**
 * Sección 3 — búsqueda interna por ID y por nombre de UNA fila del lote, sin mostrarle
 * nada a la persona. Por ID: la ficha de HubSpot y, si ya es cuenta de SellUp, de quien
 * sea. Por nombre: HubSpot y SellUp → otros nombres y webs. Se suman con
 * `mergeBulkResolution`.
 *
 * La cuenta de SellUp se lee con el cliente de servicio SOLO para enlazar (no da
 * permisos). HubSpot es sólo lectura; si no responde, se sigue con lo que haya.
 */

function countryCodeOf(value: string | null): string | null {
  if (!value) return null;
  const upper = value.trim().toUpperCase();
  if (LATAM_COUNTRIES.some((country) => country.code === upper)) return upper;
  return countryCodeFromName(value);
}

function toHit(company: HubSpotCompanyView, ownerNames: ReadonlyMap<string, string>): RumboBulkHubSpotHit {
  return {
    id: company.id,
    name: company.name,
    domain: company.domain,
    countryCode: countryCodeOf(company.country),
    ownerName: company.ownerId ? (ownerNames.get(company.ownerId) ?? null) : null,
  };
}

async function readById(hubspotId: string | null): Promise<HubSpotCompanyView | null> {
  if (!hubspotId) return null;
  try {
    return await readHubSpotCompany(hubspotId);
  } catch {
    return null;
  }
}

async function searchByName(name: string | null): Promise<HubSpotCompanyView[]> {
  if (!name || name.trim().length < 3) return [];
  try {
    return (await searchHubSpotCompaniesAndContacts(name)).companies;
  } catch {
    return [];
  }
}

type AccountRow = {
  id: string;
  name: string;
  domain: string | null;
  country_code: string | null;
  hubspot_company_id: string | null;
  owner_id: string | null;
};

async function searchSellUp(row: RumboBulkRow, hubspotIds: readonly string[]): Promise<RumboBulkSellUpHit[]> {
  const admin = createSupabaseAdminClient();
  const columns = 'id, name, domain, country_code, hubspot_company_id, owner_id';
  const reads: Array<PromiseLike<{ data: unknown }>> = [];
  if (hubspotIds.length > 0) {
    reads.push(admin.from('accounts').select(columns).in('hubspot_company_id', [...hubspotIds]).is('archived_at', null).limit(5));
  }
  const name = row.name?.trim();
  if (name && name.length >= 2) {
    const escaped = name.replace(/[\\%_]/g, (c) => `\\${c}`);
    reads.push(admin.from('accounts').select(columns).ilike('name', `%${escaped}%`).is('archived_at', null).limit(5));
  }
  const results = await Promise.all(reads.map((read) => Promise.resolve(read).catch(() => ({ data: null }))));
  const byId = new Map<string, AccountRow>();
  for (const result of results) for (const account of (result.data as AccountRow[] | null) ?? []) byId.set(account.id, account);
  const accounts = [...byId.values()];
  const owners = await loadDirectoryUsers(accounts.map((account) => account.owner_id)).catch(() => new Map());
  return accounts.map((account) => ({
    accountId: account.id,
    name: account.name,
    domain: account.domain,
    countryCode: account.country_code,
    hubspotCompanyId: String(account.hubspot_company_id ?? '').replace(/\D/g, '') || null,
    ownerName: account.owner_id ? (owners.get(account.owner_id)?.name ?? null) : null,
  }));
}

/**
 * Propuesta 17-12 (2.3) — la cuenta de una fila marcada en la Lista de empresas. Se lee con
 * el cliente de servicio SOLO para revalidar que exista y no esté archivada (no da
 * permisos: cada corrida aplica después las reglas de siempre con la sesión de quien lanzó).
 */
async function readSelectedAccount(accountId: string): Promise<RumboBulkAccountRecord | null> {
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from('accounts')
    .select('id, name, domain, country_code, hubspot_company_id, owner_id, archived_at, pipeline_status')
    .eq('id', accountId)
    .maybeSingle();
  if (error || !data) return null;
  const owners = data.owner_id ? await loadDirectoryUsers([data.owner_id as string]).catch(() => new Map()) : new Map();
  return {
    id: data.id as string,
    name: data.name as string,
    domain: (data.domain as string | null) ?? null,
    countryCode: countryCodeOf((data.country_code as string | null) ?? null),
    hubspotCompanyId: data.hubspot_company_id ? String(data.hubspot_company_id) : null,
    ownerName: data.owner_id ? (owners.get(data.owner_id as string)?.name ?? null) : null,
    archived: Boolean(data.archived_at) || data.pipeline_status === 'archived',
  };
}

/** La empresa de una fila, resuelta por ID y por nombre (nunca lanza). */
export async function resolveBulkReferenceRow(row: RumboBulkRow): Promise<BulkResolution> {
  // Ya es cuenta de SellUp (marcada en la Lista de empresas): no se adivina por ID ni nombre.
  if (row.accountId) {
    const account = await readSelectedAccount(row.accountId).catch(() => null);
    return resolveBulkRowFromAccount(row, account);
  }
  const [byId, byName] = await Promise.all([readById(row.hubspotId), searchByName(row.name)]);
  const ownerNames = await resolveHubSpotOwnerNames([byId?.ownerId ?? null, ...byName.map((company) => company.ownerId)]).catch(
    () => new Map<string, string>(),
  );
  const idHit = byId ? toHit(byId, ownerNames) : null;
  const nameHits = byName.map((company) => toHit(company, ownerNames));
  const sellUp = await searchSellUp(row, [idHit?.id, ...nameHits.slice(0, 3).map((hit) => hit.id)].filter((id): id is string => !!id)).catch(
    () => [],
  );
  return mergeBulkResolution({ row, byId: idHit, hubspotByName: nameHits, sellUp });
}

/** Todas las filas (para el resumen con costo): de a 4, para no saturar HubSpot. */
export async function resolveBulkReferenceRows(rows: readonly RumboBulkRow[]): Promise<BulkResolution[]> {
  const out: BulkResolution[] = [];
  for (let i = 0; i < rows.length; i += 4) {
    out.push(...(await Promise.all(rows.slice(i, i + 4).map((row) => resolveBulkReferenceRow(row)))));
  }
  return out;
}
