// Regla comercial 04-12 — quién trabajó la empresa en HubSpot en los últimos 3 meses (E/S).
// Sólo lectura de HubSpot. Devuelve el resumen y el usuario de SellUp que le corresponde.

import type { SupabaseClient } from '@supabase/supabase-js';
import { readHubSpotActivity } from '@/server/integrations/hubspot-lookup/hubspot-lookup.server';
import { getHubSpotOwnerEmailById } from '@/server/integrations/hubspot-company-search';
import { decideRecentActivityOwner, isOwnerAssignedOnPurpose } from './account-owner-recent-activity';
import type { HubSpotActivityOwnerSnapshot } from './account-owner-hubspot';
import { findActiveInternalUserIdByEmail } from './hubspot-company-profile-sync.server';

/** `null` si no hubo actividad con dueño en la ventana o HubSpot no respondió. */
export async function loadHubSpotActivityOwner(
  admin: SupabaseClient,
  hubspotCompanyId: string,
  nowIso: string,
): Promise<HubSpotActivityOwnerSnapshot | null> {
  try {
    const { items } = await readHubSpotActivity('companies', hubspotCompanyId);
    const activity = decideRecentActivityOwner(items, Date.parse(nowIso));
    if (!activity) return null;
    const email = await getHubSpotOwnerEmailById(activity.hubspotOwnerId);
    const sellupUserId = await findActiveInternalUserIdByEmail(admin, email);
    return {
      hubspot_owner_id: activity.hubspotOwnerId,
      email,
      sellup_user_id: sellupUserId,
      count: activity.count,
      total: activity.total,
      last_activity_at: activity.lastActivityAt,
      read_at: nowIso,
    };
  } catch (error) {
    console.warn('[account-owner-recent-activity] no se pudo leer la actividad', {
      hubspotCompanyId,
      error: error instanceof Error ? error.message : error,
    });
    return null;
  }
}

/**
 * ¿Alguien asignó la empresa a su responsable actual? Entonces la regla por actividad no la
 * mueve. Si el historial no se puede leer, se protege: ante la duda no se le quita a nadie.
 */
export async function isAccountOwnerProtected(
  admin: SupabaseClient,
  account: { id: string; owner_id: string | null; metadata: unknown },
): Promise<boolean> {
  const { data, error } = await admin
    .from('account_audit')
    .select('created_at, details')
    .eq('account_id', account.id)
    .eq('action_type', 'account_owner_changed')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error('[account-owner-recent-activity] historial no disponible', { accountId: account.id, error: error.message });
    return true;
  }
  return isOwnerAssignedOnPurpose({
    ownerId: account.owner_id,
    lastChange: data ? { at: data.created_at as string, details: data.details } : null,
    metadata: account.metadata,
  });
}
