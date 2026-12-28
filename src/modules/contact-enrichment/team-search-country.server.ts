import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { groupPathNames, type GroupRow } from '@/modules/sales-quote/quote-access';
import { teamSearchCountryFromGroupPath, type TeamSearchCountry } from './search-country-core';

/** Los países que atiende el equipo de una persona, según su grupo de SellUp. Sólo lee. */
export async function readTeamSearchCountry(internalUserId: string): Promise<TeamSearchCountry> {
  const admin = createSupabaseAdminClient();
  const [membership, groups] = await Promise.all([
    admin.from('internal_users').select('group_id').eq('id', internalUserId).maybeSingle(),
    admin.from('organization_groups').select('id, name, parent_group_id'),
  ]);
  if (membership.error) throw membership.error;
  if (groups.error) throw groups.error;
  const groupId = (membership.data?.group_id as string | null | undefined) ?? null;
  return teamSearchCountryFromGroupPath(groupPathNames(groupId, (groups.data ?? []) as GroupRow[]));
}
