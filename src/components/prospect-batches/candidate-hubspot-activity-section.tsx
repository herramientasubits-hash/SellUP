'use client';

/**
 * Feedback 04-12 — en «Por revisar», si la empresa ya está en HubSpot, su actividad
 * (con el resumen y la grabación de las llamadas) para decidir sin salir de SellUp.
 * Sólo lectura.
 *
 * Propuesta 09-12: va en la pestaña «Empresa», como «Actividad reciente en HubSpot», con la
 * misma regla que el botón «Ver en HubSpot» (Company ID válido). Sin ID no aparece ni lee
 * nada; con ID lee una vez, al abrir la ficha de esa empresa.
 */

import { HubSpotActivitySection, useHubSpotActivity } from '@/components/hubspot/hubspot-activity';
import { useHubSpotPortalId } from '@/components/hubspot/use-hubspot-portal-id';
import { hubspotCompanyUrl } from '@/components/contact-enrichment/hubspot-company-url';
import { pickHubSpotCompanyId } from '@/components/hubspot/hubspot-company-link-cell';

export const CANDIDATE_HUBSPOT_ACTIVITY_TITLE = 'Actividad reciente en HubSpot';

export function CandidateHubSpotActivitySection({ hubspotCompanyId }: { hubspotCompanyId: string | null }) {
  const id = pickHubSpotCompanyId(hubspotCompanyId);
  const portalId = useHubSpotPortalId();
  const activity = useHubSpotActivity('company', id);
  if (!id) return null;
  return (
    <HubSpotActivitySection
      title={CANDIDATE_HUBSPOT_ACTIVITY_TITLE}
      state={activity.state}
      onRetry={activity.retry}
      hubspotUrl={hubspotCompanyUrl(id, portalId)}
    />
  );
}
