import 'server-only';

/**
 * Pestaña «Árbol» · las asociaciones que la empresa ya tiene en HubSpot (sólo lectura).
 * Si HubSpot no responde, la pestaña muestra igual los árboles de SellUp.
 */

import { sellUpPresenceForCompanies } from '@/modules/hubspot-lookup/presence.server';
import type { SellUpPresence } from '@/modules/hubspot-lookup/types';
import {
  HubSpotLookupError,
  readHubSpotCompanyFamily,
  resolveHubSpotOwnerNames,
} from '@/server/integrations/hubspot-lookup/hubspot-lookup.server';
import { buildCorporateTreeHubSpotItems, type CorporateTreeHubSpotFamily } from './corporate-tree-hubspot-family';

const HUBSPOT_ID = /^\d{1,20}$/;

export async function loadCorporateTreeHubSpotFamily(hubspotCompanyId: string | null | undefined): Promise<CorporateTreeHubSpotFamily> {
  const selfId = String(hubspotCompanyId ?? '').replace(/\D/g, '');
  if (!HUBSPOT_ID.test(selfId)) return { status: 'none' };
  try {
    const raw = await readHubSpotCompanyFamily(selfId);
    if (!raw) return { status: 'none' };
    const ids = raw.companies.map((c) => c.id);
    const [ownerNames, presence] = await Promise.all([
      resolveHubSpotOwnerNames(raw.companies.map((c) => c.ownerId)),
      sellUpPresenceForCompanies(ids).catch((error: unknown) => {
        console.warn('[corporate-tree] presencia en SellUp de las asociadas:', error instanceof Error ? error.message : error);
        return new Map<string, SellUpPresence>();
      }),
    ]);
    const sellupAccountIds = new Map<string, string>();
    for (const [id, p] of presence) if (p.status === 'visible') sellupAccountIds.set(id, p.id);
    return {
      status: 'ok',
      hubspotCompanyId: selfId,
      items: buildCorporateTreeHubSpotItems({
        selfId,
        selfParentId: raw.selfParentId,
        associations: raw.associations,
        companies: raw.companies,
        ownerNames,
        sellupAccountIds,
      }),
    };
  } catch (error) {
    if (error instanceof HubSpotLookupError && error.reason === 'not_connected') return { status: 'none' };
    console.warn('[corporate-tree] asociadas en HubSpot:', error instanceof Error ? error.message : error);
    return { status: 'unavailable' };
  }
}
