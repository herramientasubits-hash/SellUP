/**
 * FEEDBACK 11-12 (decisión de la dueña) — una ficha libre de HubSpot a nombre de quien
 * busca no se le ofrece como prospecto: ya es suya. Puro, para probarlo sin HubSpot.
 */
import type { HubSpotFreeSearchResult } from '@/server/integrations/hubspot-free-company-pool.server';

export function dropOwnHubSpotFreeCompanies(
  found: HubSpotFreeSearchResult,
  ownOwnerId: string,
): HubSpotFreeSearchResult {
  const companies = found.companies.filter((company) => company.ownerId !== ownOwnerId);
  const dropped = found.companies.length - companies.length;
  if (dropped === 0) return found;
  return {
    ...found,
    companies,
    droppedBy: {
      not_free: found.droppedBy?.not_free ?? 0,
      no_domain_or_name: found.droppedBy?.no_domain_or_name ?? 0,
      excluded: (found.droppedBy?.excluded ?? 0) + dropped,
    },
  };
}
