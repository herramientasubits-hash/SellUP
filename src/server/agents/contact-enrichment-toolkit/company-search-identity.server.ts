// Agente 2A — lee de la cuenta lo que hace falta para buscar con la identidad completa de la
// empresa (todos los dominios, LinkedIn, país e industria). Sin cuenta (empresa sólo en
// HubSpot) o si la lectura falla, se queda con el dominio y el país de la corrida.

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildCompanySearchIdentity,
  type CompanySearchIdentity,
  type CompanySearchIdentityAccount,
  type CompanySearchIdentityRun,
} from './company-search-identity';

export const COMPANY_SEARCH_IDENTITY_ACCOUNT_SELECT = 'domain, additional_domains, linkedin_url, country_code, industry';

export async function loadCompanySearchIdentity(
  admin: SupabaseClient,
  run: CompanySearchIdentityRun & { account_id?: string | null },
): Promise<CompanySearchIdentity> {
  let account: CompanySearchIdentityAccount | null = null;
  if (typeof run.account_id === 'string' && run.account_id) {
    try {
      const { data } = await admin
        .from('accounts')
        .select(COMPANY_SEARCH_IDENTITY_ACCOUNT_SELECT)
        .eq('id', run.account_id)
        .maybeSingle();
      account = (data as CompanySearchIdentityAccount | null) ?? null;
    } catch {
      account = null;
    }
  }
  return buildCompanySearchIdentity(account, run);
}
