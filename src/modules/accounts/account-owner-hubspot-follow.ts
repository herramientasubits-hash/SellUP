// HUBSPOT-OWNER-FOLLOW-1 (Rosario 16-12, caso Moderna Alimentos) — si en HubSpot la empresa
// pasa a otra persona, el responsable en SellUp la sigue. Antes SellUp sólo tomaba el dueño de
// HubSpot al crear o vincular la empresa: leía el cambio, pero no lo aplicaba.
//
// Sólo cuenta un cambio POSTERIOR a la última vez que SellUp decidió el responsable. Si no,
// una empresa libre que un vendedor tomó en SellUp volvería a su dueño viejo de HubSpot.
//
// Núcleo puro: recibe lo leído y decide. No lee ni escribe nada.

import { parseHubSpotTimestamp } from '@/server/integrations/hubspot-free-company-policy';
import type { HubSpotCompanyOwnership } from './hubspot-owner-guard';

export type HubSpotOwnerFollow =
  | { change: false; reason: 'unknown_ownership' | 'not_sellup_user' | 'same_owner' | 'no_date' | 'older_than_sellup' | 'open_without_change' }
  | { change: true; ownerId: string };

/** La última vez que se decidió el responsable en SellUp; `null` si ninguna fecha sirve. */
export function latestOwnerDecisionMs(dates: ReadonlyArray<string | null | undefined>): number | null {
  const times = dates.map((value) => (value ? Date.parse(value) : Number.NaN)).filter(Number.isFinite);
  return times.length > 0 ? Math.max(...times) : null;
}

export function decideHubSpotOwnerFollow(input: {
  currentOwnerId: string | null;
  /** Usuario ACTIVO de SellUp que es el dueño en HubSpot, o `null`. */
  hubspotOwnerUserId: string | null;
  /** `hubspot_owner_assigneddate`. */
  hubspotOwnerAssignedAt: string | null;
  ownership: HubSpotCompanyOwnership;
  hubspotOwnerId: string | null;
  /** Dueño de HubSpot que SellUp tenía guardado (`metadata.hubspot_owner`), o `null`. */
  previousHubspotOwnerId: string | null;
  sellupDecidedAtMs: number | null;
}): HubSpotOwnerFollow {
  if (input.ownership.kind === 'unknown') return { change: false, reason: 'unknown_ownership' };
  if (!input.hubspotOwnerUserId) return { change: false, reason: 'not_sellup_user' };
  if (input.hubspotOwnerUserId === input.currentOwnerId) return { change: false, reason: 'same_owner' };
  const assignedAtMs = parseHubSpotTimestamp(input.hubspotOwnerAssignedAt);
  if (assignedAtMs === null || input.sellupDecidedAtMs === null) return { change: false, reason: 'no_date' };
  if (assignedAtMs <= input.sellupDecidedAtMs) return { change: false, reason: 'older_than_sellup' };
  // Empresa LIBRE: su dueño en HubSpot puede ser el vendedor anterior. Sólo cuenta si SellUp
  // ya conocía a otro dueño, es decir, si de verdad hubo un traspaso.
  if (
    input.ownership.kind === 'open' &&
    (!input.previousHubspotOwnerId || input.previousHubspotOwnerId === input.hubspotOwnerId)
  ) {
    return { change: false, reason: 'open_without_change' };
  }
  return { change: true, ownerId: input.hubspotOwnerUserId };
}
