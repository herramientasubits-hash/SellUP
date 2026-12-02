// Agente 2A — lee de la cuenta lo que hace falta para buscar con la identidad completa de la
// empresa (todos los dominios, LinkedIn, país e industria). Sin cuenta (empresa sólo en
// HubSpot) o si la lectura falla, se queda con el dominio y el país de la corrida.
//
// Dueña 02-12 — también suma los dominios de correo de los contactos que la corrida ya conoce
// (HubSpot + SellUp, guardados en `existing_contacts_snapshot` al crearla), sin los personales y
// sin los que ya son de OTRA ficha de SellUp. Sólo lectura; si algo falla, se buscan sin ellos.

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildCompanySearchDomains,
  buildCompanySearchIdentity,
  deriveContactEmailDomains,
  snapshotEmailsFromRunSummary,
  type CompanySearchIdentity,
  type CompanySearchIdentityAccount,
  type CompanySearchIdentityRun,
} from './company-search-identity';

export const COMPANY_SEARCH_IDENTITY_ACCOUNT_SELECT = 'domain, additional_domains, linkedin_url, country_code, industry';

type IdentityRun = CompanySearchIdentityRun & {
  account_id?: string | null;
  company_name?: string | null;
  summary?: unknown;
};

/** Dominios (de la lista) que son principal o secundario de OTRA ficha activa de SellUp. */
async function domainsOwnedByOtherAccounts(
  admin: SupabaseClient,
  accountId: string | null,
  domains: readonly string[],
): Promise<Set<string>> {
  const owned = new Set<string>();
  if (domains.length === 0) return owned;
  const withWww = [...domains, ...domains.map((d) => `www.${d}`)];
  const [byPrimary, bySecondary] = await Promise.all([
    admin.from('accounts').select('id, domain').in('domain', withWww).is('archived_at', null).limit(200),
    admin.from('accounts').select('id, additional_domains').overlaps('additional_domains', domains).is('archived_at', null).limit(200),
  ]);
  for (const row of (byPrimary.data ?? []) as Array<{ id: string; domain: string | null }>) {
    if (row.id === accountId || !row.domain) continue;
    owned.add(row.domain.toLowerCase().replace(/^www\./, ''));
  }
  for (const row of (bySecondary.data ?? []) as Array<{ id: string; additional_domains: string[] | null }>) {
    if (row.id === accountId) continue;
    for (const d of row.additional_domains ?? []) if (domains.includes(d)) owned.add(d);
  }
  return owned;
}

export async function loadCompanySearchIdentity(
  admin: SupabaseClient,
  run: IdentityRun,
): Promise<CompanySearchIdentity> {
  const accountId = typeof run.account_id === 'string' && run.account_id ? run.account_id : null;
  let account: CompanySearchIdentityAccount | null = null;
  if (accountId) {
    try {
      const { data } = await admin
        .from('accounts')
        .select(COMPANY_SEARCH_IDENTITY_ACCOUNT_SELECT)
        .eq('id', accountId)
        .maybeSingle();
      account = (data as CompanySearchIdentityAccount | null) ?? null;
    } catch {
      account = null;
    }
  }

  let contactDomains: string[] = [];
  try {
    const knownDomains = buildCompanySearchDomains(run.company_domain, account?.domain, account?.additional_domains ?? []);
    const candidates = deriveContactEmailDomains({
      emails: snapshotEmailsFromRunSummary(run.summary),
      companyName: run.company_name ?? null,
      knownDomains,
    });
    if (candidates.length > 0) {
      const owned = await domainsOwnedByOtherAccounts(admin, accountId, candidates);
      contactDomains = candidates.filter((d) => !owned.has(d));
    }
  } catch {
    contactDomains = [];
  }

  return buildCompanySearchIdentity(account, run, contactDomains);
}
