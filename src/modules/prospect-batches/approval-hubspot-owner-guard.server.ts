// HUBSPOT-OWNER-GUARD-1 (dueña 11-12) — al APROBAR un prospecto que crea una empresa nueva
// en SellUp: si en HubSpot ya es de una persona y no está libre, nace a nombre de esa
// persona (nunca de quien buscó o del asignado). Si esa persona no usa SellUp, o HubSpot no
// se pudo comprobar, no se crea la empresa.
//
// Antes la empresa se creaba primero a nombre del buscador y HubSpot sólo frenaba la creación
// de la ficha allá (caso «tomada», «ambigua», «falló la búsqueda»).

import type { SupabaseClient } from '@supabase/supabase-js';
import { loadHubSpotCompanyOwnership } from '@/modules/accounts/hubspot-company-profile-sync.server';
import {
  decideAllowedAccountOwnerAcross,
  describeHubSpotOwnerBlock,
  type HubSpotCompanyOwnership,
} from '@/modules/accounts/hubspot-owner-guard';
import { searchHubSpotCompanyIdsByExactDomain } from '@/server/integrations/hubspot-company-search';
import type { FreePoolApprovalLink } from './hubspot-free-pool-approval';

export type ApprovalOwnerDecision =
  | { ok: true; ownerId: string; fromHubSpot: boolean; checkedHubSpotCompanyIds: string[] }
  | { ok: false; message: string };

/** Fichas de HubSpot que hay que mirar: la enlazada, la de la bolsa y las del dominio en vivo. */
export function collectApprovalHubSpotCompanyIds(input: {
  linkedHubSpotCompanyId: string | null;
  freePoolLink: FreePoolApprovalLink | null;
  liveDomainCompanyIds: readonly string[] | null;
}): string[] {
  const ids = new Set<string>();
  if (input.linkedHubSpotCompanyId) ids.add(input.linkedHubSpotCompanyId);
  const link = input.freePoolLink;
  if (link?.kind === 'link' || link?.kind === 'taken') ids.add(link.hubspotCompanyId);
  if (link?.kind === 'ambiguous') link.hubspotCompanyIds.forEach((id) => ids.add(id));
  (input.liveDomainCompanyIds ?? []).forEach((id) => ids.add(id));
  return [...ids];
}

export async function resolveApprovalAccountOwner(
  admin: SupabaseClient,
  input: {
    companyName: string | null;
    domain: string | null;
    proposedOwnerId: string;
    linkedHubSpotCompanyId: string | null;
    freePoolLink: FreePoolApprovalLink | null;
  },
): Promise<ApprovalOwnerDecision> {
  const unknown: HubSpotCompanyOwnership = { kind: 'unknown', reason: 'lookup_failed' };
  if (input.freePoolLink?.kind === 'lookup_failed') {
    return { ok: false, message: describeHubSpotOwnerBlock(input.companyName, unknown) };
  }
  // Lo guardado puede estar viejo (o HubSpot no estaba conectado al revisar): el dominio se
  // busca EN VIVO. `null` = HubSpot no respondió ⇒ no se sabe ⇒ se frena.
  const domain = input.domain?.trim() || null;
  const liveDomainCompanyIds = domain ? await searchHubSpotCompanyIdsByExactDomain(domain) : [];
  if (liveDomainCompanyIds === null) {
    return { ok: false, message: describeHubSpotOwnerBlock(input.companyName, unknown) };
  }
  const ids = collectApprovalHubSpotCompanyIds({
    linkedHubSpotCompanyId: input.linkedHubSpotCompanyId,
    freePoolLink: input.freePoolLink,
    liveDomainCompanyIds,
  });
  const ownerships = await Promise.all(ids.map((id) => loadHubSpotCompanyOwnership(admin, id)));
  const decision = decideAllowedAccountOwnerAcross(ownerships, input.proposedOwnerId);
  if (!decision.ok) return { ok: false, message: describeHubSpotOwnerBlock(input.companyName, decision.blocking) };
  return { ok: true, ownerId: decision.ownerId, fromHubSpot: decision.fromHubSpot, checkedHubSpotCompanyIds: ids };
}
