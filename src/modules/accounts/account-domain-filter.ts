// Dominios secundarios en SellUp (propuesta 25-11, fase 2 · migración 171).
//
// `accounts.additional_domains` guarda los dominios secundarios de la ficha de HubSpot
// (fusiones). Las búsquedas internas por dominio miran `domain` O esa columna, para que una
// empresa que SellUp ya tiene se reconozca cuando llega por otro de sus dominios.
//
// Puro: arma el filtro `or` de PostgREST. El dominio se valida antes de interpolarlo
// (sólo letras, dígitos, puntos y guiones), así nunca rompe ni amplía el filtro.

import { hubSpotCompanyDomains, normalizeHubSpotSearchDomain } from '@/server/integrations/hubspot-company-domains';

const SAFE_DOMAIN = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;

/** Dominio seguro para un filtro de PostgREST, o `null`. */
export function safeAccountDomain(value: string | null | undefined): string | null {
  const domain = normalizeHubSpotSearchDomain(value);
  return domain && SAFE_DOMAIN.test(domain) ? domain : null;
}

/**
 * `domain` es `d` (o `www.d`: 9 cuentas en Prod lo guardan así, visto 01-12) O `d` está entre
 * los secundarios. `null` si el dominio no es válido.
 */
export function accountDomainOrFilter(value: string | null | undefined): string | null {
  const domain = safeAccountDomain(value);
  return domain ? `domain.in.(${domain},www.${domain}),additional_domains.cs.{${domain}}` : null;
}

/** Igual, pero el principal por contenido (`ilike`), como la búsqueda puntual del Agente 2A. */
export function accountDomainContainsOrFilter(value: string | null | undefined): string | null {
  const domain = safeAccountDomain(value);
  return domain ? `domain.ilike.*${domain}*,additional_domains.cs.{${domain}}` : null;
}

/**
 * Los otros dominios de la empresa según su ficha de HubSpot, a guardar en
 * `accounts.additional_domains`: el principal de HubSpot y sus secundarios, normalizados, sin
 * repetir y sin el dominio que la empresa ya tiene en SellUp.
 *
 * El principal de HubSpot cuenta porque puede no ser el de SellUp (Comercial Castro, 01-12:
 * SellUp `comercialcastro.cl`, HubSpot `castro.red` con `comercialcastro.cl` de secundario).
 */
export function accountAdditionalDomainsFromHubSpot(
  hubspotProperties: Record<string, unknown> | null | undefined,
  accountPrimaryDomain: string | null | undefined,
): string[] {
  const accountPrimary = safeAccountDomain(accountPrimaryDomain);
  return hubSpotCompanyDomains(hubspotProperties)
    .filter((d) => SAFE_DOMAIN.test(d) && d !== accountPrimary)
    .sort();
}

/** ¿Hay que reescribir la columna? (orden no importa). */
export function sameDomainList(a: readonly string[] | null | undefined, b: readonly string[]): boolean {
  const left = [...(a ?? [])].sort();
  return left.length === b.length && left.every((d, i) => d === b[i]);
}
