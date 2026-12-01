'use client';

/**
 * «Ver en HubSpot» junto al título de los datos de contacto (panel lateral y página del contacto,
 * Bryan 01-12). Abre el registro del contacto en HubSpot en otra pestaña. Sólo se muestra si el
 * contacto está vinculado y se conoce el portal (sin portal no hay ruta que abra el registro).
 */

import { ExternalLink } from '@/icons';
import { Button } from '@/components/ui/button';
import { hubspotContactUrl } from '@/components/contact-enrichment/hubspot-company-url';
import { useHubSpotPortalId } from './use-hubspot-portal-id';

export const VIEW_IN_HUBSPOT_LABEL = 'Ver en HubSpot';

export function ViewContactInHubSpotButton({ hubspotContactId }: { hubspotContactId: string | null | undefined }) {
  const portalId = useHubSpotPortalId();
  const href = hubspotContactId ? hubspotContactUrl(hubspotContactId, portalId) : null;
  if (!href) return null;
  return (
    <Button type="button" variant="outline" size="sm" asChild>
      <a href={href} target="_blank" rel="noopener noreferrer">
        <ExternalLink className="h-3.5 w-3.5" />
        {VIEW_IN_HUBSPOT_LABEL}
        <span className="sr-only">(se abre en una pestaña nueva)</span>
      </a>
    </Button>
  );
}
