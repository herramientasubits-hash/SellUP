// Enlaces a fichas de HubSpot (empresa y contacto). Presentación pura: sin red ni estado.
//
// HUBSPOT-RECORD-LINKS (Bryan 01-12): HubSpot abre un registro en
// `https://app.hubspot.com/contacts/{portal}/record/{tipo}/{id}` (0-1 = contacto, 0-2 = empresa).
// Antes, sin portal se armaba `/contacts/contacts/{id}` (o `/contacts/companies/{id}`), que no abre
// nada, y con portal el formato viejo `/contacts/{portal}/contact/{id}`. Sin portal no hay ruta
// válida: se devuelve `null` y quien pinta el enlace no lo muestra.

/** Tipo de objeto de HubSpot en la ruta del registro. */
export const HUBSPOT_CONTACT_OBJECT_TYPE = '0-1' as const;
export const HUBSPOT_COMPANY_OBJECT_TYPE = '0-2' as const;

function hubspotRecordUrl(objectType: string, recordId: string, portalId: string | null | undefined): string | null {
  const id = typeof recordId === 'string' ? recordId.trim() : '';
  const portal = typeof portalId === 'string' ? portalId.trim() : '';
  if (!id || !portal) return null;
  return `https://app.hubspot.com/contacts/${encodeURIComponent(portal)}/record/${objectType}/${encodeURIComponent(id)}`;
}

/** Ficha de la empresa en HubSpot. `null` sin portal conocido (no se muestra el enlace). */
export function hubspotCompanyUrl(companyId: string, portalId: string | null | undefined): string | null {
  return hubspotRecordUrl(HUBSPOT_COMPANY_OBJECT_TYPE, companyId, portalId);
}

/** Ficha del contacto en HubSpot. `null` sin portal conocido (no se muestra el enlace). */
export function hubspotContactUrl(contactId: string, portalId: string | null | undefined): string | null {
  return hubspotRecordUrl(HUBSPOT_CONTACT_OBJECT_TYPE, contactId, portalId);
}
