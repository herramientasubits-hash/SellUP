/**
 * Dominios de una empresa de HubSpot: el principal y los secundarios.
 * (Propuesta 25-11 · dominios secundarios, fase 1)
 *
 * HubSpot guarda el dominio en dos propiedades:
 *  - `domain`: el principal (el único que SellUp miraba).
 *  - `hs_additional_domains`: los secundarios, separados por `;`. Llegan sobre todo al
 *    FUSIONAR fichas (el dominio de la absorbida queda como secundario) y por integraciones.
 *    Ej.: KEKO Latam = `kekoapp.co` + `kekoar.com;kekomx.com`.
 *
 * Sin esto, «KEKO Argentina» con `kekoar.com` no se reconocía y al aprobarla podía crearse
 * una ficha duplicada en HubSpot.
 *
 * Pruebas contra el portal (25-11, sólo lectura):
 *  - `domain EQ` quita el `www` y NO es exacto: `otec.cl` devuelve `otec-lista.cl`. Por eso
 *    cada resultado se comprueba con {@link matchHubSpotDomain}.
 *  - `hs_additional_domains` NO quita el `www`: se busca con las dos formas (`IN`).
 *
 * Puro y sin red: arma los filtros y compara.
 */

import { normalizeDomain } from '@/server/agents/prospecting-toolkit/normalization';
import { stripServiceSubdomain } from '@/server/agents/prospecting-toolkit/service-subdomain';

export const HUBSPOT_ADDITIONAL_DOMAINS_PROPERTY = 'hs_additional_domains';

/** Propiedades a pedir siempre en una búsqueda por dominio, para poder comprobarla. */
export const HUBSPOT_DOMAIN_PROPERTIES = ['domain', HUBSPOT_ADDITIONAL_DOMAINS_PROPERTY] as const;

/**
 * Resultados a pedir en una búsqueda por dominio. `domain EQ` trae parecidos
 * (`otec-lista.cl`, `pro-otec.cl`…): con pocos, la ficha correcta podía quedar fuera.
 */
export const HUBSPOT_DOMAIN_SEARCH_LIMIT = 10;

type HubSpotFilter =
  | { propertyName: string; operator: 'EQ'; value: string }
  | { propertyName: string; operator: 'IN'; values: string[] };

export interface HubSpotFilterGroup {
  filters: HubSpotFilter[];
}

/**
 * Dónde coincidió el dominio buscado en la ficha:
 *  - `primary`: en `domain`.
 *  - `additional`: en `hs_additional_domains`.
 *  - `unknown`: no coincide el principal y la respuesta NO trajo `hs_additional_domains`
 *    (no se puede saber si la encontró por un secundario). Nunca se descarta por eso.
 *  - `null`: comprobado que no coincide (parecido de `domain EQ`).
 */
export type HubSpotDomainMatch = 'primary' | 'additional' | 'unknown' | null;

type DomainProps = Record<string, unknown> | null | undefined;

/** Dominio listo para buscar en HubSpot (minúsculas, sin protocolo, ruta ni `www`). */
export function normalizeHubSpotSearchDomain(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const domain = normalizeDomain(value)?.replace(/\.+$/, '') ?? null;
  // FEEDBACK 11-12 — `carreras.homedepot.com.mx` se busca y se compara como `homedepot.com.mx`.
  return domain && domain.includes('.') && domain.length > 3 ? stripServiceSubdomain(domain) : null;
}

/**
 * Los dos grupos de filtros (un O) para la MISMA llamada: el principal y los secundarios.
 * Cero llamadas extra a HubSpot. `domain` debe venir ya normalizado.
 */
export function buildHubSpotDomainFilterGroups(domain: string): HubSpotFilterGroup[] {
  return [
    { filters: [{ propertyName: 'domain', operator: 'EQ', value: domain }] },
    {
      filters: [
        {
          propertyName: HUBSPOT_ADDITIONAL_DOMAINS_PROPERTY,
          operator: 'IN',
          values: [domain, `www.${domain}`],
        },
      ],
    },
  ];
}

/** Los secundarios de la ficha, normalizados y sin repetir. */
export function hubSpotAdditionalDomains(props: DomainProps): string[] {
  const raw = props?.[HUBSPOT_ADDITIONAL_DOMAINS_PROPERTY];
  if (typeof raw !== 'string' || raw.trim().length === 0) return [];
  const domains = raw
    .split(/[;,]/)
    .map((part) => normalizeHubSpotSearchDomain(part))
    .filter((d): d is string => d !== null);
  return [...new Set(domains)];
}

/** Todos los dominios de la ficha (el principal primero), normalizados y sin repetir. */
export function hubSpotCompanyDomains(props: DomainProps): string[] {
  const primary = normalizeHubSpotSearchDomain(typeof props?.domain === 'string' ? props.domain : null);
  const all = primary ? [primary, ...hubSpotAdditionalDomains(props)] : hubSpotAdditionalDomains(props);
  return [...new Set(all)];
}

/** Comprueba si la ficha tiene de verdad el dominio buscado, y dónde. */
export function matchHubSpotDomain(props: DomainProps, searchedDomain: string | null): HubSpotDomainMatch {
  const wanted = normalizeHubSpotSearchDomain(searchedDomain);
  if (!wanted) return null;
  const primary = normalizeHubSpotSearchDomain(typeof props?.domain === 'string' ? props.domain : null);
  if (primary === wanted) return 'primary';
  if (hubSpotAdditionalDomains(props).includes(wanted)) return 'additional';
  const hasAdditionalProperty =
    props != null && Object.prototype.hasOwnProperty.call(props, HUBSPOT_ADDITIONAL_DOMAINS_PROPERTY);
  return hasAdditionalProperty ? null : 'unknown';
}

/** Motivo legible de una coincidencia por dominio. */
export function describeHubSpotDomainMatch(
  match: Exclude<HubSpotDomainMatch, null>,
  searchedDomain: string,
  primaryDomain: string | null,
): string {
  if (match === 'additional') {
    const primary = primaryDomain ? ` (principal: ${primaryDomain})` : '';
    return `Dominio secundario coincide en HubSpot: ${searchedDomain}${primary}`;
  }
  return `Dominio exacto coincide en HubSpot: ${primaryDomain ?? searchedDomain}`;
}
