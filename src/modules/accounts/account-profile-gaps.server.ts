import 'server-only';

// Ficha de empresa (propuesta 02-12) — al terminar «Buscar contactos», ¿a la empresa le faltan
// otros dominios o LinkedIn? El aviso lo usa para sugerir completarlos. Nunca lanza.

import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { currentScopeUserIds } from '@/modules/access/record-scope.server';
import { accountProfileGaps, canEditAccountProfile, type AccountProfileGaps } from './account-profile-edit';

export async function loadAccountProfileGapsForRequest(requestId: string): Promise<AccountProfileGaps | null> {
  try {
    const admin = createSupabaseAdminClient();
    const { data: request } = await admin
      .from('contact_enrichment_requests')
      .select('account_id')
      .eq('id', requestId)
      .maybeSingle();
    const accountId = (request?.account_id as string | null | undefined)?.trim() || null;
    if (!accountId) return null;
    const { data: account } = await admin
      .from('accounts')
      .select('id, owner_id, linkedin_url, additional_domains')
      .eq('id', accountId)
      .maybeSingle();
    if (!account) return null;
    const scopeIds = await currentScopeUserIds();
    return accountProfileGaps({
      accountId,
      additionalDomains: (account.additional_domains as string[] | null) ?? null,
      linkedinUrl: (account.linkedin_url as string | null) ?? null,
      canEdit: canEditAccountProfile(scopeIds, account.owner_id as string | null),
    });
  } catch (err) {
    console.error('[account-profile-gaps] failed', { requestId, error: err instanceof Error ? err.message : err });
    return null;
  }
}
