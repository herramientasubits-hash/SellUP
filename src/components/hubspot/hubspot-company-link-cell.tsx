'use client';

/**
 * «Empresa en HubSpot» en las tablas de «Por revisar» y «Descartadas» (propuesta 09-12): el
 * Company ID que SellUp ya tiene guardado, con enlace a la ficha en HubSpot. No llama a HubSpot:
 * sólo arma el enlace con el portal (si todavía no se sabe, el ID va como texto).
 */

import { EmptyCell, HubSpotRecordCell } from '@/components/shared/table-cells';
import { hubspotCompanyUrl } from '@/components/contact-enrichment/hubspot-company-url';
import { useHubSpotPortalId } from './use-hubspot-portal-id';

/** Un Company ID de HubSpot válido: sólo dígitos (hasta 20). */
const HUBSPOT_COMPANY_ID_RE = /^\d{1,20}$/;

/** El primer Company ID válido de los que se pasan, en orden; `null` si ninguno sirve. */
export function pickHubSpotCompanyId(...ids: ReadonlyArray<string | number | null | undefined>): string | null {
  for (const raw of ids) {
    const id = raw === null || raw === undefined ? '' : String(raw).trim();
    if (HUBSPOT_COMPANY_ID_RE.test(id)) return id;
  }
  return null;
}

export function HubSpotCompanyLinkCell({
  companyId,
  companyName,
}: {
  companyId: string | null | undefined;
  companyName: string;
}) {
  const portalId = useHubSpotPortalId();
  const id = pickHubSpotCompanyId(companyId);
  if (!id) return <EmptyCell label="No está en HubSpot" />;
  return (
    <HubSpotRecordCell recordId={id} href={hubspotCompanyUrl(id, portalId)} label={`Abrir ${companyName} en HubSpot`} />
  );
}
