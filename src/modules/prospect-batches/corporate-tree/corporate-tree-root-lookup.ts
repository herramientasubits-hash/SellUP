/**
 * Búsqueda en árbol · «¿Es esta empresa?» (dueña 04-12, casos Grupo Mariposa y Cap Cana).
 *
 * Antes el árbol tomaba lo escrito tal cual como nombre de la empresa: un ID de HubSpot
 * («50517964104») o un enlace de LinkedIn se buscaban como si fueran un nombre y la web y
 * el país se adivinaban. Ahora lo escrito se busca primero en HubSpot (sólo lectura, el
 * buscador de `/api/hubspot-lookup`) y la persona elige la ficha: el árbol parte de su
 * nombre, su web, su país y, si ya está en SellUp, de su empresa.
 *
 * Sin código de servidor: lo usa el panel del árbol en el navegador.
 */

import type { HubSpotCompanyHit } from '@/modules/hubspot-lookup/types';
import { countryCodeFromName } from '@/modules/prospect-batches/import-free-format';
import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import type { CorporateTreeRootRef } from './corporate-tree-types';

/** Lo mínimo que busca HubSpot (igual que `HUBSPOT_LOOKUP_MIN_QUERY`). */
const MIN_QUERY_CHARS = 3;
const MAX_QUERY_CHARS = 120;

const LINKEDIN_COMPANY = /linkedin\.com\/(?:company|school|showcase)\/([^/?#\s]+)/i;
const HUBSPOT_ID = /^\d{6,20}$/;
const HUBSPOT_RECORD_URL = /app\.hubspot\.com\/contacts\/\d+\/(?:record\/0-2|company)\/(\d{6,20})/i;

export type CorporateTreeLookupQuery = {
  /** Lo que se manda al buscador de HubSpot. */
  query: string;
  /**
   * `true` = lo escrito no es un nombre (ID de HubSpot, enlace): si HubSpot no lo encuentra
   * no se puede buscar el árbol «por el nombre», hay que pedir el nombre.
   */
  identifierOnly: boolean;
};

/**
 * Lo escrito en la caja → la consulta a HubSpot. Un enlace de LinkedIn se busca por su
 * nombre corto («somoscbc»); un enlace a la ficha de HubSpot, por su ID. `null` = muy corto.
 */
export function corporateTreeLookupQuery(raw: string): CorporateTreeLookupQuery | null {
  const text = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY_CHARS);
  if (text.length < MIN_QUERY_CHARS) return null;
  const hubspotUrl = HUBSPOT_RECORD_URL.exec(text);
  if (hubspotUrl) return { query: hubspotUrl[1], identifierOnly: true };
  const linkedin = LINKEDIN_COMPANY.exec(text);
  if (linkedin) {
    const slug = safeDecode(linkedin[1]).replace(/[-_]+/g, ' ').trim();
    return slug.length >= MIN_QUERY_CHARS ? { query: slug, identifierOnly: true } : null;
  }
  return { query: text, identifierOnly: HUBSPOT_ID.test(text) };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** El país de la ficha de HubSpot (nombre o código) → código de los países del árbol. */
export function corporateTreeCountryCode(value: string | null | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  const code = /^[a-z]{2}$/i.test(text) ? text.toUpperCase() : countryCodeFromName(text);
  return code && LATAM_COUNTRIES.some((c) => c.code === code) ? code : null;
}

/** La ficha de HubSpot elegida → la empresa de partida del árbol. */
export function corporateTreeRootFromHubSpot(hit: HubSpotCompanyHit): CorporateTreeRootRef {
  return {
    name: hit.name,
    website: hit.website ?? (hit.domain ? `https://${hit.domain}` : null),
    countryCode: corporateTreeCountryCode(hit.country),
    accountId: hit.sellup.status === 'visible' ? hit.sellup.id : null,
  };
}

/** Una línea para reconocer la ficha: web, país, responsable, si ya está en SellUp e ID. */
export function corporateTreeHubSpotHitDetail(hit: HubSpotCompanyHit): string {
  const parts = [
    hit.domain,
    [hit.city, hit.country].filter(Boolean).join(', ') || null,
    hit.ownerName ? `Responsable: ${hit.ownerName}` : 'Sin responsable',
    hit.sellup.status === 'visible' ? 'Ya en SellUp' : hit.sellup.status === 'other_owner' ? 'En SellUp de otra persona' : null,
    `ID ${hit.id}`,
  ];
  return parts.filter((p): p is string => !!p).join(' · ');
}
