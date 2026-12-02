// Agente 2A — filtro de empresa de Lusha Contact Prospecting (LUSHA-PROSPECTING-DOMAIN-ONLY-1)
//
// Medición Prod 21-10 (60 días): 76 búsquedas de Lusha cobraron 1 crédito y no dejaron
// candidatos. En 39 de ellas TODAS las personas devueltas eran de OTRO dominio, aunque la
// corrida tenía dominio. El runner mandaba `companies.include.names` + `.domains` juntos; Lusha
// no documenta si los combina con Y u O, y su soporte (15-10) dice que `names` espera el nombre
// CANÓNICO de Lusha, no el texto libre de SellUp («Laboratorio Instituto Sanitas®»).
//
// Con dominio, el nombre no puede aportar nada útil. Así que con dominio(s) sólo van los
// dominios; sin dominio, el nombre sigue siendo el único filtro posible.
//
// Propuesta 01-12 (todos los dominios y LinkedIn):
//   - Pedido A: TODOS los dominios de la empresa (principal + secundarios), sin tope.
//   - Pedido B: sólo si A devolvió 0 resultados (no cobró) y la empresa tiene LinkedIn:
//     `linkedinUrls` SOLO, nunca mezclado con `domains` (mismo problema que names + domains).
//   - Industria: sólo cuando no hay dominio ni LinkedIn y se busca por nombre
//     (`industriesLabels`), para descartar empresas homónimas.

import { normalizeDomain } from './company-consistency-checker';
import { cleanCompanySearchName } from './company-search-name-variants';

export interface LushaProspectingCompanyInclude {
  domains?: string[];
  names?: string[];
  linkedinUrls?: string[];
  industriesLabels?: string[];
}

function cleanDomains(value: string | readonly (string | null | undefined)[] | null | undefined): string[] {
  const list = Array.isArray(value) ? value : [value as string | null | undefined];
  const out: string[] = [];
  for (const raw of list) {
    const domain = normalizeDomain(raw ?? null);
    if (domain && !out.includes(domain)) out.push(domain);
  }
  return out;
}

/** Pedido A: con dominio(s), sólo los dominios; sin dominio, el nombre (y la industria si se sabe). */
export function buildLushaProspectingCompanyInclude(
  companyName: string | null | undefined,
  companyDomains: string | readonly (string | null | undefined)[] | null | undefined,
  options: { industry?: string | null; hasLinkedin?: boolean } = {},
): LushaProspectingCompanyInclude {
  const domains = cleanDomains(companyDomains);
  if (domains.length > 0) return { domains };
  // Lusha espera el nombre canónico: sin forma legal ni espacios dobles se parece más a él.
  const name = cleanCompanySearchName(companyName);
  if (!name) return {};
  const industry = typeof options.industry === 'string' ? options.industry.trim() : '';
  // La industria sólo descarta homónimos cuando NO hay dominio ni LinkedIn.
  if (industry && !options.hasLinkedin) return { names: [name], industriesLabels: [industry] };
  return { names: [name] };
}

/** Pedido B: sólo la página de LinkedIn de la empresa. */
export function buildLushaProspectingLinkedinInclude(linkedinCompanyUrl: string | null | undefined): LushaProspectingCompanyInclude | null {
  const url = typeof linkedinCompanyUrl === 'string' ? linkedinCompanyUrl.trim() : '';
  return url ? { linkedinUrls: [url] } : null;
}

/** ¿Corre el pedido B? Sólo con 0 resultados en A (no cobró) y LinkedIn de empresa. */
export function shouldRunLushaLinkedinFallback(input: {
  firstRequestOk: boolean;
  firstRequestResults: number;
  linkedinCompanyUrl: string | null | undefined;
}): boolean {
  return input.firstRequestOk && input.firstRequestResults === 0 && !!buildLushaProspectingLinkedinInclude(input.linkedinCompanyUrl);
}
