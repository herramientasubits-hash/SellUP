// ACCOUNT-WEB-PRESENCE-1 — Sitio web y LinkedIn de la empresa (núcleo puro)
//
// Decisión de la dueña (10-12, llamatón): el enriquecimiento de empresas completa también el
// sitio web y el LinkedIn, y no sólo en el llamatón sino en todo lo que usa el motor
// compartido (`completeAccountProfile`). Aquí se decide, sin red ni Supabase:
//   - el sitio web sale del dominio (gratis);
//   - el LinkedIn, en orden: HubSpot → enlace del sitio oficial → lo que Claude verificó.
//     Nunca se acepta una URL sin fuente ni un perfil personal: si hay dudas, queda vacío.
// Regla de oro de siempre: sólo se llena lo VACÍO, en SellUp y en HubSpot.

import { evaluateExternalPlatformGate } from '@/server/agents/prospecting-toolkit/external-platform-blocklist';
import { verifyLinkedInCompany } from '@/server/agents/prospecting-toolkit/claude-classifier/linkedin-verifier';
import type { VerifiedLinkedInCompany } from '@/server/agents/prospecting-toolkit/claude-classifier/types';
import { normalizeLinkedInCompanyUrl } from '@/server/agents/prospecting-toolkit/linkedin-company-enrichment';

export type MissingWebPresenceField = 'website' | 'linkedin';

export interface AccountWebPresence {
  website: string | null;
  linkedin_url: string | null;
}

function isBlank(value: string | null | undefined): boolean {
  return value === null || value === undefined || value.trim().length === 0;
}

export function missingWebPresenceFields(account: AccountWebPresence): MissingWebPresenceField[] {
  const missing: MissingWebPresenceField[] = [];
  if (isBlank(account.website)) missing.push('website');
  if (isBlank(account.linkedin_url)) missing.push('linkedin');
  return missing;
}

const DOMAIN_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** `https://<dominio>` a partir del dominio de la empresa; `null` si no es un dominio propio. */
export function websiteFromDomain(domain: string | null | undefined): string | null {
  if (isBlank(domain)) return null;
  const host = (domain as string)
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split(/[/?#]/)[0];
  if (!DOMAIN_PATTERN.test(host)) return null;
  const website = `https://${host}`;
  // Una red social, un directorio o un marketplace no es el sitio de la empresa.
  return evaluateExternalPlatformGate(website).allowed ? website : null;
}

export type LinkedInSource = 'hubspot' | 'official_site' | 'claude_search';

export interface PickedLinkedIn {
  url: string;
  source: LinkedInSource;
}

export interface PickLinkedInInput {
  name: string;
  domain: string | null;
  countryCode: string | null;
  /** `linkedin_company_page` de la ficha de HubSpot (lo escribió una persona). */
  hubspotValue: string | null;
  /** Enlaces a linkedin.com/company encontrados en el sitio oficial (descargado por nosotros). */
  siteLinks: readonly string[];
  /** LinkedIn que devolvió el clasificador de Claude, ya verificado por `verifyLinkedInCompany`. */
  claude: VerifiedLinkedInCompany | null;
}

/** El LinkedIn de la empresa con su fuente, o `null` si ninguno está verificado. */
export function pickVerifiedLinkedIn(input: PickLinkedInInput): PickedLinkedIn | null {
  if (!isBlank(input.hubspotValue)) {
    const fromHubSpot = normalizeLinkedInCompanyUrl(input.hubspotValue as string);
    if (!fromHubSpot.rejected && fromHubSpot.normalized) return { url: fromHubSpot.normalized, source: 'hubspot' };
  }

  // Sin propuesta de nadie: el sitio oficial vale sólo si enlaza a UNA sola página de empresa.
  const fromSite = verifyLinkedInCompany({
    claimedUrl: null,
    officialSiteLinks: input.siteLinks,
    searchResultUrls: [],
    companyName: input.name,
    companyDomain: input.domain,
    countryCode: input.countryCode,
  }).linkedin;
  if (fromSite) return { url: fromSite.url, source: 'official_site' };

  if (input.claude) {
    return {
      url: input.claude.url,
      source: input.claude.source === 'website_social_link' ? 'official_site' : 'claude_search',
    };
  }
  return null;
}

function hostOf(url: string): string | null {
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/**
 * ¿La página descargada sigue siendo del mismo sitio? Si el dominio redirige a otro (grupo,
 * revendedor, dominio estacionado), sus enlaces a LinkedIn no son de esta empresa.
 */
export function isSameSite(requestedUrl: string, finalUrl: string | null): boolean {
  if (!finalUrl) return true;
  const requested = hostOf(requestedUrl);
  const final = hostOf(finalUrl);
  if (!requested || !final) return false;
  return final === requested || final.endsWith(`.${requested}`) || requested.endsWith(`.${final}`);
}

export interface HubSpotWebPresenceFillInput {
  current: Partial<Record<'website' | 'linkedin_company_page', string | null>>;
  website: string | null;
  linkedin: string | null;
}

/** Propiedades a escribir en HubSpot: sólo las que allá están vacías. */
export function buildHubSpotWebPresenceFill(input: HubSpotWebPresenceFillInput): Record<string, string> {
  const properties: Record<string, string> = {};
  if (input.website && isBlank(input.current.website)) properties.website = input.website;
  if (input.linkedin && isBlank(input.current.linkedin_company_page)) {
    properties.linkedin_company_page = input.linkedin;
  }
  return properties;
}
