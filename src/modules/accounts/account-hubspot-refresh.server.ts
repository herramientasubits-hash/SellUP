// Bryan 02-12 — Completar la empresa con su ficha de HubSpot al consultarla (E/S).
//
// Sólo lectura de HubSpot. En SellUp sólo llena lo VACÍO (`buildAccountFillPatch`): nunca pisa
// un dato ni los otros dominios. Lee HubSpot como mucho una vez cada 10 minutos por empresa
// (`metadata.hubspot_profile_sync.synced_at`).
//
// Regla comercial 04-12: guarda quién trabajó la empresa en los últimos 3 meses y, SÓLO con
// `ENABLE_ACCOUNT_OWNER_FROM_ACTIVITY` encendida, le pasa el responsable a esa persona.
// HUBSPOT-OWNER-GUARD-1 (dueña 11-12, caso Coppel): y SÓLO si la empresa está libre en
// HubSpot. Si es de una persona activa, la actividad de otro nunca se la quita.
//
// HUBSPOT-OWNER-FOLLOW-1 (16-12): si en HubSpot la pasaron a otra persona, el responsable la sigue.
// Y si alguien la asignó (a mano, Llamatón, HubSpot), la regla por actividad no la mueve.

import type { SupabaseClient } from '@supabase/supabase-js';
import { buildAccountFillPatch } from './hubspot-company-profile-mapping';
import {
  ACCOUNT_PROFILE_SNAPSHOT_SELECT,
  insertOwnerChangeAudit,
  loadHubSpotAccountProfile,
  type AccountProfileSnapshot,
} from './hubspot-company-profile-sync.server';
import { isHubSpotProfileSyncStale } from './account-hubspot-refresh';
import { isAccountOwnerProtected, loadHubSpotActivityOwner } from './account-owner-recent-activity.server';
import { buildHubSpotOwnerSnapshot, describeOwnerVsHubSpot, ownerVsHubSpotCopy } from './account-owner-hubspot';
import { handedOverAtMs, resolveHubSpotOwnerFollow } from './account-owner-hubspot-follow.server';
import { decideActivityOwnerChange } from './account-owner-recent-activity';
import { isAccountOwnerFromActivityEnabled } from '@/lib/feature-flags.server';

export interface AccountHubSpotRefreshResult {
  /** Columnas de SellUp que se llenaron con HubSpot. Vacío = nada cambió. */
  filled: string[];
  /** `notice_changed` = no se llenó nada, pero el aviso del responsable ya no es el mismo. */
  status: 'filled' | 'notice_changed' | 'unchanged' | 'fresh' | 'not_linked' | 'unavailable';
}

export async function refreshAccountFromHubSpotIfStale(
  admin: SupabaseClient,
  input: { accountId: string; hubspotCompanyId: string | null; nowIso: string },
): Promise<AccountHubSpotRefreshResult> {
  if (!input.hubspotCompanyId?.trim()) return { filled: [], status: 'not_linked' };
  const { data, error } = await admin
    .from('accounts')
    .select(ACCOUNT_PROFILE_SNAPSHOT_SELECT)
    .eq('id', input.accountId)
    .maybeSingle();
  if (error || !data) return { filled: [], status: 'unavailable' };
  const account = data as unknown as AccountProfileSnapshot;
  if (!isHubSpotProfileSyncStale(account.metadata, Date.parse(input.nowIso))) {
    return { filled: [], status: 'fresh' };
  }

  const load = await loadHubSpotAccountProfile(admin, input.hubspotCompanyId);
  if (load.status !== 'found') return { filled: [], status: 'unavailable' };
  const patch = buildAccountFillPatch(account, load.mapping.fields);
  const filled = Object.keys(patch);
  const followedOwnerId = await resolveHubSpotOwnerFollow(admin, account, load);
  // Regla comercial 04-12: quién trabajó la empresa en los últimos 3 meses. Se guarda siempre
  // (la ficha lo avisa); el responsable sólo cambia con la bandera encendida.
  const activityOwner = await loadHubSpotActivityOwner(admin, input.hubspotCompanyId, input.nowIso);
  const ownerChange = decideActivityOwnerChange({
    currentOwnerId: followedOwnerId ?? account.owner_id,
    activity: activityOwner ? { hubspotOwnerId: activityOwner.hubspot_owner_id, count: activityOwner.count, total: activityOwner.total, lastActivityAt: activityOwner.last_activity_at } : null,
    activityOwnerUserId: activityOwner?.sellup_user_id ?? null,
    ownership: load.ownership,
    handedOverAtMs: handedOverAtMs(load, followedOwnerId ?? account.owner_id),
  });
  const byActivity =
    !followedOwnerId &&
    ownerChange.change &&
    isAccountOwnerFromActivityEnabled() &&
    !(await isAccountOwnerProtected(admin, account))
      ? ownerChange.ownerId
      : null;
  const newOwnerId = followedOwnerId ?? byActivity;
  const ownerSource = followedOwnerId ? 'hubspot_owner_changed' : 'recent_activity';
  const previous =
    account.metadata?.hubspot_profile_sync && typeof account.metadata.hubspot_profile_sync === 'object'
      ? (account.metadata.hubspot_profile_sync as Record<string, unknown>)
      : {};

  const metadata = {
    ...(account.metadata ?? {}),
    hubspot_activity_owner: activityOwner,
    ...(newOwnerId
      ? { owner_origin: { source: ownerSource, decided_at: input.nowIso, previous_owner_id: account.owner_id } }
      : {}),
    // El dueño de HubSpot se guarda al día cuando la empresa es de una persona; si está
    // libre, ese dueño puede ser el vendedor anterior y sólo se guarda al seguir un traspaso.
    ...(followedOwnerId || load.ownership.kind === 'person'
      ? {
          hubspot_owner: buildHubSpotOwnerSnapshot({
            hubspotOwnerId: load.mapping.hubspotOwnerId,
            hubspotOwnerEmail: load.mapping.hubspotOwnerEmail,
            hubspotOwnerUserId: load.hubspotOwnerUserId,
            nowIso: input.nowIso,
          }),
        }
      : {}),
    hubspot_profile_sync: {
      ...previous,
      synced_at: input.nowIso,
      hubspot_company_id: input.hubspotCompanyId,
      profile_status: 'found',
      filled_columns: filled,
      trigger: 'account_view',
    },
  };
  const { error: updateError } = await admin
    .from('accounts')
    .update({
      ...patch,
      ...(newOwnerId ? { owner_id: newOwnerId } : {}),
      metadata,
    })
    .eq('id', input.accountId);
  if (updateError) {
    console.error('[account-hubspot-refresh] account update failed', {
      accountId: input.accountId,
      error: updateError.message,
    });
    return { filled: [], status: 'unavailable' };
  }
  if (newOwnerId) {
    await insertOwnerChangeAudit(admin, {
      accountId: input.accountId,
      actorUserId: null,
      from: account.owner_id,
      to: newOwnerId,
      source: ownerSource,
    });
    console.info('[account-hubspot-refresh] responsable actualizado', { source: ownerSource, accountId: input.accountId, from: account.owner_id, to: newOwnerId });
  }
  if (filled.length > 0 || newOwnerId) return { filled, status: 'filled' };
  const noticeOf = (metadata: unknown) => {
    const notice = describeOwnerVsHubSpot({ ownerId: account.owner_id, metadata });
    return notice ? ownerVsHubSpotCopy(notice) : null;
  };
  const noticeChanged = JSON.stringify(noticeOf(account.metadata)) !== JSON.stringify(noticeOf(metadata));
  return { filled, status: noticeChanged ? 'notice_changed' : 'unchanged' };
}
