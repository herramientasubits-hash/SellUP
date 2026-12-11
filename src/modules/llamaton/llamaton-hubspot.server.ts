// LLAMATON-1 — Lecturas de HubSpot del llamatón. SÓLO LECTURA: definición de la propiedad
// (GET), dueños (GET) y la búsqueda de empresas (POST de búsqueda: no escribe nada).
// Nunca lanza: devuelve el fallo con su causa para mostrarlo en el ensayo.

import { getHubSpotToken } from '@/server/integrations/hubspot-company-create';
import { fetchHubSpotWithRetry } from '@/server/integrations/hubspot-rate-limit';
import {
  LLAMATON_DEFAULT_STATUS_PROPERTY,
  LLAMATON_DEFAULT_STATUS_VALUE_LABEL,
  LLAMATON_STATUS_PROPERTY_ENV,
  LLAMATON_STATUS_VALUE_LABEL_ENV,
  pickLlamatonStatusProperty,
  resolveLlamatonStatusFilter,
  type HubSpotPropertyDefinition,
  type LlamatonStatusFilter,
} from './llamaton-hubspot-status';
import type { LlamatonHubSpotCompany } from './llamaton-plan';

const HUBSPOT_API = 'https://api.hubapi.com';
const REQUEST_TIMEOUT_MS = 15_000;
const SEARCH_PAGE_SIZE = 100;
/** Tope por corrida (una tanda de diciembre fue ~419). La búsqueda de HubSpot no pasa de 10.000. */
export const LLAMATON_MAX_COMPANIES_PER_RUN = 1_000;

export type HubSpotFetch = typeof fetch;
export type LlamatonHubSpotFailure = {
  stage: 'token' | 'property' | 'option' | 'owners' | 'search' | 'exception';
  httpStatus: number | null;
  message: string | null;
};

export type LlamatonHubSpotOwner = { id: string; name: string | null; email: string | null; archived: boolean };

type Options = {
  fetchFn?: HubSpotFetch;
  resolveToken?: () => Promise<string | null>;
  /** Otra opción de la misma propiedad (los estados finales del modo real). */
  valueLabel?: string;
};

async function get(token: string, path: string, fetchFn: HubSpotFetch): Promise<Response> {
  return fetchHubSpotWithRetry(
    `${HUBSPOT_API}${path}`,
    { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
    REQUEST_TIMEOUT_MS,
    { fetchFn },
  );
}

export async function resolveLlamatonToken(options: Options = {}): Promise<string | null> {
  return (options.resolveToken ?? getHubSpotToken)();
}

/** La propiedad «Enrichment status» y el valor «Envío SellUp». */
export async function readLlamatonStatusFilter(
  token: string,
  options: Options = {},
): Promise<{ ok: true; filter: LlamatonStatusFilter } | { ok: false; failure: LlamatonHubSpotFailure }> {
  const fetchFn = options.fetchFn ?? fetch;
  const wantedName = process.env[LLAMATON_STATUS_PROPERTY_ENV]?.trim() || LLAMATON_DEFAULT_STATUS_PROPERTY;
  const wantedValue =
    options.valueLabel?.trim() || process.env[LLAMATON_STATUS_VALUE_LABEL_ENV]?.trim() || LLAMATON_DEFAULT_STATUS_VALUE_LABEL;
  try {
    let property: HubSpotPropertyDefinition | null = null;
    const direct = await get(token, `/crm/v3/properties/companies/${encodeURIComponent(wantedName)}`, fetchFn);
    if (direct.ok) {
      property = (await direct.json()) as HubSpotPropertyDefinition;
    } else if (direct.status === 404) {
      // Nombre interno distinto: se busca por la etiqueta entre todas.
      const all = await get(token, '/crm/v3/properties/companies', fetchFn);
      if (!all.ok) return { ok: false, failure: { stage: 'property', httpStatus: all.status, message: null } };
      const body = (await all.json()) as { results?: HubSpotPropertyDefinition[] };
      property = pickLlamatonStatusProperty(body.results ?? [], wantedName);
    } else {
      return { ok: false, failure: { stage: 'property', httpStatus: direct.status, message: null } };
    }
    if (!property) return { ok: false, failure: { stage: 'property', httpStatus: 404, message: `No existe la propiedad «${wantedName}»` } };
    const filter = resolveLlamatonStatusFilter(property, wantedValue);
    if (!filter) {
      return { ok: false, failure: { stage: 'option', httpStatus: null, message: `La propiedad «${property.label ?? property.name}» no tiene la opción «${wantedValue}»` } };
    }
    return { ok: true, filter };
  } catch (err) {
    return { ok: false, failure: { stage: 'exception', httpStatus: null, message: err instanceof Error ? err.message : String(err) } };
  }
}

type OwnersPage = {
  results?: Array<{ id: string | number; firstName?: string | null; lastName?: string | null; email?: string | null }>;
  paging?: { next?: { after?: string } };
};

/** Dueños de HubSpot (activos y desactivados) con su correo, para traducirlos a SellUp. */
export async function readLlamatonHubSpotOwners(
  token: string,
  options: Options = {},
): Promise<{ ok: true; owners: Map<string, LlamatonHubSpotOwner> } | { ok: false; failure: LlamatonHubSpotFailure }> {
  const fetchFn = options.fetchFn ?? fetch;
  const owners = new Map<string, LlamatonHubSpotOwner>();
  try {
    for (const archived of [false, true]) {
      let after: string | undefined;
      for (let page = 0; page < 20; page += 1) {
        const query = `limit=100&archived=${archived}${after ? `&after=${encodeURIComponent(after)}` : ''}`;
        const res = await get(token, `/crm/v3/owners?${query}`, fetchFn);
        if (!res.ok) return { ok: false, failure: { stage: 'owners', httpStatus: res.status, message: null } };
        const body = (await res.json()) as OwnersPage;
        for (const row of body.results ?? []) {
          const id = String(row.id);
          if (owners.has(id) && archived) continue;
          const name = `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim() || null;
          owners.set(id, { id, name, email: row.email?.trim() || null, archived });
        }
        after = body.paging?.next?.after;
        if (!after) break;
      }
    }
    return { ok: true, owners };
  } catch (err) {
    return { ok: false, failure: { stage: 'exception', httpStatus: null, message: err instanceof Error ? err.message : String(err) } };
  }
}

type SearchResponse = {
  results?: Array<{ id: string; properties: Record<string, string | null | undefined> }>;
  paging?: { next?: { after?: string } };
};

const SEARCH_PROPERTIES = ['name', 'domain', 'website', 'hubspot_owner_id', 'num_associated_contacts'];

function cleanDomain(value: string | null | undefined): string | null {
  const raw = (value ?? '').trim().toLowerCase();
  if (!raw) return null;
  const host = raw.replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0] ?? '';
  return host.includes('.') ? host : null;
}

/** Las empresas con «Envío SellUp», más antiguas primero. */
export async function searchLlamatonCompanies(
  token: string,
  filter: LlamatonStatusFilter,
  options: Options & { maxCompanies?: number } = {},
): Promise<{ ok: true; companies: LlamatonHubSpotCompany[]; truncated: boolean } | { ok: false; failure: LlamatonHubSpotFailure }> {
  const fetchFn = options.fetchFn ?? fetch;
  const max = options.maxCompanies ?? LLAMATON_MAX_COMPANIES_PER_RUN;
  const companies: LlamatonHubSpotCompany[] = [];
  let after: string | undefined;
  try {
    while (companies.length < max) {
      const res = await fetchHubSpotWithRetry(
        `${HUBSPOT_API}/crm/v3/objects/companies/search`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filterGroups: [{ filters: [{ propertyName: filter.propertyName, operator: 'EQ', value: filter.value }] }],
            properties: SEARCH_PROPERTIES,
            sorts: [{ propertyName: 'createdate', direction: 'ASCENDING' }],
            limit: SEARCH_PAGE_SIZE,
            ...(after ? { after } : {}),
          }),
        },
        REQUEST_TIMEOUT_MS,
        { fetchFn },
      );
      if (!res.ok) return { ok: false, failure: { stage: 'search', httpStatus: res.status, message: null } };
      const body = (await res.json()) as SearchResponse;
      for (const row of body.results ?? []) {
        const props = row.properties ?? {};
        const contacts = Number.parseInt(String(props.num_associated_contacts ?? '0'), 10);
        companies.push({
          hubspotCompanyId: String(row.id),
          name: props.name?.trim() || `Empresa ${row.id}`,
          domain: cleanDomain(props.domain) ?? cleanDomain(props.website),
          hubspotOwnerId: props.hubspot_owner_id?.trim() || null,
          associatedContacts: Number.isFinite(contacts) && contacts > 0 ? contacts : 0,
        });
        if (companies.length >= max) break;
      }
      after = body.paging?.next?.after;
      if (!after) return { ok: true, companies, truncated: false };
    }
    return { ok: true, companies, truncated: true };
  } catch (err) {
    return { ok: false, failure: { stage: 'exception', httpStatus: null, message: err instanceof Error ? err.message : String(err) } };
  }
}
