'use client';

/**
 * «Ver en HubSpot» junto al título de los datos de contacto (panel lateral y página del contacto,
 * Bryan 01-12). Abre el registro del contacto en HubSpot en otra pestaña. Sólo se muestra si el
 * contacto está vinculado y se conoce el portal (sin portal no hay ruta que abra el registro).
 */

import { ExternalLink } from '@/icons';
import { Button } from '@/components/ui/button';
import { hubspotCompanyUrl, hubspotContactUrl } from '@/components/contact-enrichment/hubspot-company-url';
import { useHubSpotPortalId } from './use-hubspot-portal-id';

export const VIEW_IN_HUBSPOT_LABEL = 'Ver en HubSpot';

/** Un Company ID de HubSpot válido: sólo dígitos (hasta 20). */
const HUBSPOT_COMPANY_ID_RE = /^\d{1,20}$/;

/**
 * Enlace de «Ver en HubSpot» de una empresa: `null` sin un Company ID válido o sin portal
 * conocido (entonces no se pinta nada).
 */
export function viewCompanyInHubSpotHref(
  hubspotCompanyId: string | null | undefined,
  portalId: string | null | undefined,
): string | null {
  const id = typeof hubspotCompanyId === 'string' ? hubspotCompanyId.trim() : '';
  if (!HUBSPOT_COMPANY_ID_RE.test(id)) return null;
  return hubspotCompanyUrl(id, portalId);
}

/**
 * «Ver en HubSpot» de la empresa (Bryan 01-12), gemelo del de contactos: junto al nombre y el
 * estado, en la ficha y en la página. También en archivadas.
 */
export function ViewCompanyInHubSpotButton({ hubspotCompanyId }: { hubspotCompanyId: string | null | undefined }) {
  const portalId = useHubSpotPortalId();
  const href = viewCompanyInHubSpotHref(hubspotCompanyId, portalId);
  if (!href) return null;
  return (
    <Button type="button" variant="outline" size="sm" asChild>
      <a href={href} target="_blank" rel="noopener noreferrer" data-testid="view-company-in-hubspot">
        <ExternalLink className="h-3.5 w-3.5" />
        {VIEW_IN_HUBSPOT_LABEL}
        <span className="sr-only">(se abre en una pestaña nueva)</span>
      </a>
    </Button>
  );
}

/**
 * «Ver en HubSpot» al lado del nombre de una empresa en una lista (Bryan 09-12): pestaña Árbol,
 * árbol del lote en «Búsquedas» y tabla del lote. Más pequeño que el de la cabecera; misma regla:
 * sin Company ID válido o sin portal no se pinta.
 */
export function ViewCompanyInHubSpotRowButton({
  hubspotCompanyId,
  companyName,
}: {
  hubspotCompanyId: string | null | undefined;
  companyName: string;
}) {
  const portalId = useHubSpotPortalId();
  const href = viewCompanyInHubSpotHref(hubspotCompanyId, portalId);
  if (!href) return null;
  return (
    <Button type="button" variant="outline" size="xs" className="shrink-0 font-normal" asChild>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="view-company-in-hubspot-row"
        aria-label={`${VIEW_IN_HUBSPOT_LABEL}: ${companyName} (se abre en una pestaña nueva)`}
      >
        <ExternalLink aria-hidden="true" />
        {VIEW_IN_HUBSPOT_LABEL}
      </a>
    </Button>
  );
}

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
