'use client';

/**
 * Feedback 04-12 — en «Por revisar», si la empresa ya está en HubSpot, su actividad
 * (con el resumen y la grabación de las llamadas) para decidir sin salir de SellUp.
 * Sólo lectura.
 */

import { HubSpotActivitySection, useHubSpotActivity } from '@/components/hubspot/hubspot-activity';
import { useHubSpotPortalId } from '@/components/hubspot/use-hubspot-portal-id';
import { hubspotCompanyUrl } from '@/components/contact-enrichment/hubspot-company-url';

export function CandidateHubSpotActivitySection({ hubspotCompanyId }: { hubspotCompanyId: string | null }) {
  const id = hubspotCompanyId && /^\d+$/.test(hubspotCompanyId) ? hubspotCompanyId : null;
  const portalId = useHubSpotPortalId();
  const activity = useHubSpotActivity('company', id);
  if (!id) return null;
  return (
    <HubSpotActivitySection
      state={activity.state}
      onRetry={activity.retry}
      hubspotUrl={hubspotCompanyUrl(id, portalId)}
    />
  );
}
