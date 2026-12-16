// HUBSPOT-OWNER-FOLLOW-1 (16-12, caso Moderna Alimentos) — E/S de «el responsable sigue el
// cambio de dueño en HubSpot». Sólo lee HubSpot; en SellUp cambia el responsable y lo deja en
// el historial. Si algo no se puede leer, no cambia nada.

import type { SupabaseClient } from '@supabase/supabase-js';
import { parseHubSpotTimestamp } from '@/server/integrations/hubspot-free-company-policy';
import { buildHubSpotOwnerSnapshot, readHubSpotOwnerSnapshot } from './account-owner-hubspot';
import { decideHubSpotOwnerFollow, latestOwnerDecisionMs } from './account-owner-hubspot-follow';
import {
  insertOwnerChangeAudit,
  loadHubSpotAccountProfile,
  type HubSpotAccountProfileLoad,
} from './hubspot-company-profile-sync.server';

type FoundProfile = Extract<HubSpotAccountProfileLoad, { status: 'found' }>;
type OwnedAccount = { id: string; owner_id: string | null; metadata: Record<string, unknown> | null };

/** Cuándo se decidió por última vez el responsable en SellUp; `null` si no se pudo leer. */
async function loadOwnerDecidedAtMs(admin: SupabaseClient, account: OwnedAccount): Promise<number | null> {
  const [created, changed] = await Promise.all([
    admin.from('accounts').select('created_at').eq('id', account.id).maybeSingle(),
    admin
      .from('account_audit')
      .select('created_at')
      .eq('account_id', account.id)
      .eq('action_type', 'account_owner_changed')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (created.error || changed.error || !created.data) {
    console.error('[account-owner-hubspot-follow] owner history unavailable', { accountId: account.id });
    return null;
  }
  const origin = account.metadata?.owner_origin as { decided_at?: unknown } | null | undefined;
  return latestOwnerDecisionMs([
    created.data.created_at as string,
    (changed.data?.created_at as string | undefined) ?? null,
    typeof origin?.decided_at === 'string' ? origin.decided_at : null,
  ]);
}

/** A quién debe pasar la empresa porque en HubSpot cambió de dueño, o `null` si no cambia. */
export async function resolveHubSpotOwnerFollow(
  admin: SupabaseClient,
  account: OwnedAccount,
  profile: FoundProfile,
): Promise<string | null> {
  if (!profile.hubspotOwnerUserId || profile.hubspotOwnerUserId === account.owner_id) return null;
  const decision = decideHubSpotOwnerFollow({
    currentOwnerId: account.owner_id,
    hubspotOwnerUserId: profile.hubspotOwnerUserId,
    hubspotOwnerAssignedAt: profile.mapping.hubspotOwnerAssignedAt,
    ownership: profile.ownership,
    hubspotOwnerId: profile.mapping.hubspotOwnerId,
    previousHubspotOwnerId: readHubSpotOwnerSnapshot(account.metadata)?.hubspot_owner_id ?? null,
    sellupDecidedAtMs: await loadOwnerDecidedAtMs(admin, account),
  });
  if (decision.change) return decision.ownerId;
  if (decision.reason === 'no_date') {
    console.warn('[account-owner-hubspot-follow] sin fecha para comparar', { accountId: account.id });
  }
  return null;
}

/** Cuándo pasó la empresa a su responsable actual en HubSpot; `null` si el dueño es otro. */
export function handedOverAtMs(profile: FoundProfile, ownerId: string | null): number | null {
  if (!ownerId || profile.hubspotOwnerUserId !== ownerId) return null;
  return parseHubSpotTimestamp(profile.mapping.hubspotOwnerAssignedAt);
}

/**
 * Antes de decirle a alguien «la lleva otra persona»: lee HubSpot EN VIVO y, si la pasaron a
 * otro, actualiza el responsable. `true` si cambió. Nunca lanza: ante un fallo, sigue el bloqueo.
 */
export async function followHubSpotOwnerNow(
  admin: SupabaseClient,
  accountId: string,
  nowIso: string = new Date().toISOString(),
  loadProfile: typeof loadHubSpotAccountProfile = loadHubSpotAccountProfile,
): Promise<boolean> {
  try {
    const { data, error } = await admin
      .from('accounts')
      .select('id, owner_id, hubspot_company_id, metadata')
      .eq('id', accountId)
      .is('archived_at', null)
      .maybeSingle();
    const hubspotCompanyId = (data?.hubspot_company_id as string | null | undefined)?.trim();
    if (error || !data || !hubspotCompanyId) return false;
    const account = data as unknown as OwnedAccount;
    const profile = await loadProfile(admin, hubspotCompanyId);
    if (profile.status !== 'found') return false;
    const newOwnerId = await resolveHubSpotOwnerFollow(admin, account, profile);
    if (!newOwnerId) return false;

    // Leer HubSpot tarda: se relee la metadata para no pisar lo que otra sincronización escribió.
    const { data: fresh, error: freshError } = await admin.from('accounts').select('metadata').eq('id', accountId).maybeSingle();
    if (freshError || !fresh) return false;
    const update = admin
      .from('accounts')
      .update({
        owner_id: newOwnerId,
        metadata: {
          ...((fresh.metadata as Record<string, unknown> | null) ?? {}),
          hubspot_owner: buildHubSpotOwnerSnapshot({
            hubspotOwnerId: profile.mapping.hubspotOwnerId,
            hubspotOwnerEmail: profile.mapping.hubspotOwnerEmail,
            hubspotOwnerUserId: profile.hubspotOwnerUserId,
            nowIso,
          }),
          owner_origin: { source: 'hubspot_owner_changed', decided_at: nowIso, previous_owner_id: account.owner_id },
        },
      })
      .eq('id', accountId);
    // Si alguien la reasignó mientras se leía HubSpot, no se pisa ese cambio.
    const { data: updated, error: updateError } = await (
      account.owner_id ? update.eq('owner_id', account.owner_id) : update.is('owner_id', null)
    ).select('id');
    if (updateError) throw new Error(updateError.message);
    if ((updated ?? []).length === 0) return false;
    await insertOwnerChangeAudit(admin, {
      accountId,
      actorUserId: null,
      from: account.owner_id,
      to: newOwnerId,
      source: 'hubspot_owner_changed',
    });
    return true;
  } catch (error) {
    console.error('[account-owner-hubspot-follow] failed', {
      accountId,
      error: error instanceof Error ? error.message : 'unknown_error',
    });
    return false;
  }
}
