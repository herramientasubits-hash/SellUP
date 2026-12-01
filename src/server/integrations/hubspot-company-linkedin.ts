/**
 * LinkedIn de empresa como cuarta llave contra HubSpot (propuesta 25-11, fase 1b).
 *
 * `linkedin_company_page` lo tiene ~51 % de las fichas. Pruebas contra el portal (25-11):
 *  - `EQ` es texto exacto: `https://linkedin.com/company/keko-latam` no encuentra
 *    `http://www.linkedin.com/company/keko-latam`. No sirve.
 *  - `CONTAINS_TOKEN keko-latam` sí la encuentra, pero es difuso (`santa-elena` trae
 *    también `pasteleria-santa-elena`). Por eso cada resultado se confirma con el
 *    identificador exacto ({@link matchHubSpotLinkedin}).
 *
 * Una página puede ser de todo un grupo (Santa Elena: dos fichas, dos países, una página),
 * así que coincidir por LinkedIn es «posible duplicado» para revisión, nunca «ya existe».
 *
 * Puro y sin red.
 */

import { normalizeLinkedinUrl } from '@/server/agents/prospecting-toolkit/normalization';

export const HUBSPOT_LINKEDIN_PROPERTY = 'linkedin_company_page';

/** Confianza de una coincidencia sólo por LinkedIn: posible duplicado, no identidad. */
export const HUBSPOT_LINKEDIN_MATCH_CONFIDENCE = 70;

/** Identificador de la página de empresa (`keko-latam`), o `null` si no es una página de empresa. */
export function linkedinCompanySlug(url: string | null | undefined): string | null {
  const normalized = normalizeLinkedinUrl(url);
  if (!normalized) return null;
  const raw = normalized.slice('linkedin.com/company/'.length);
  let slug = raw;
  try {
    slug = decodeURIComponent(raw);
  } catch {
    // Un `%` suelto: se compara tal cual.
  }
  slug = slug.trim().toLowerCase();
  return slug.length >= 2 ? slug : null;
}

/** Grupo de filtros de LinkedIn para sumar a una búsqueda (un O más en la misma llamada). */
export function buildHubSpotLinkedinFilterGroup(slug: string): {
  filters: Array<{ propertyName: string; operator: 'CONTAINS_TOKEN'; value: string }>;
} {
  return { filters: [{ propertyName: HUBSPOT_LINKEDIN_PROPERTY, operator: 'CONTAINS_TOKEN', value: slug }] };
}

/** ¿La ficha tiene exactamente esa página de LinkedIn? */
export function matchHubSpotLinkedin(props: Record<string, unknown> | null | undefined, slug: string | null): boolean {
  if (!slug) return false;
  const page = props?.[HUBSPOT_LINKEDIN_PROPERTY];
  return typeof page === 'string' && linkedinCompanySlug(page) === slug;
}

/** Motivo legible de una coincidencia por LinkedIn. */
export function describeHubSpotLinkedinMatch(slug: string): string {
  return `Misma página de LinkedIn en HubSpot (linkedin.com/company/${slug}) — posible duplicado, revisar`;
}
