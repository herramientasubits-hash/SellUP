/**
 * HubSpot Company Search — Búsqueda y deduplicación de empresas en HubSpot.
 *
 * Incluye:
 *  - checkHubSpotCompanyDuplicate: validación de duplicidad (para creación de prospectos)
 *  - searchHubSpotCompaniesForResolver: búsqueda enriquecida (para el wizard de enriquecimiento)
 *
 * Ambas funciones son de solo lectura. No escriben en HubSpot.
 */

import { createClient as createAdminClient } from '@supabase/supabase-js';
// AGENT2A-PROD-INCIDENT: las dos búsquedas salen por este helper, que es el que
// pone el techo de espera. Antes cada una llamaba a `fetch` sin `signal`.
import {
  postHubSpotCompanySearch,
  getHubSpotCompanyById,
  HUBSPOT_COMPANY_SEARCH_TIMEOUT_MS,
} from './hubspot-company-search-request';
import {
  buildHubSpotDomainFilterGroups,
  HUBSPOT_ADDITIONAL_DOMAINS_PROPERTY,
  HUBSPOT_DOMAIN_SEARCH_LIMIT,
  matchHubSpotDomain,
  normalizeHubSpotSearchDomain,
  type HubSpotDomainMatch,
} from './hubspot-company-domains';

const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  'https://lrdruowtadwbdulndlph.supabase.co';
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

const VAULT_SECRET_NAME = 'sellup_integration_hubspot';
const INTEGRATION_KEY = 'hubspot';

function getAdminSupabase() {
  if (!supabaseServiceKey) {
    throw new Error('enrichment_configuration_unavailable');
  }
  return createAdminClient(supabaseUrl, supabaseServiceKey);
}

async function getHubSpotToken(): Promise<string | null> {
  const admin = getAdminSupabase();
  const { data, error } = await admin.rpc('get_vault_secret_decrypted', {
    p_name: VAULT_SECRET_NAME,
  });
  if (error) return null;
  return data as string | null;
}

/**
 * Verifica si HubSpot está conectado usando el mismo patrón de dos pasos que
 * hubspot-contacts-reader.ts: primero busca el integration_id por integration_key,
 * luego verifica connection_status y credentials_status.
 *
 * Evita el error de .single() cuando no hay filas o hay múltiples.
 */
async function isHubSpotConnected(): Promise<boolean> {
  const admin = getAdminSupabase();

  const { data: integration, error: intError } = await admin
    .from('external_integrations')
    .select('id')
    .eq('integration_key', INTEGRATION_KEY)
    .single();

  if (intError || !integration) return false;

  const { data: connection } = await admin
    .from('external_integration_connections')
    .select('connection_status, credentials_status, vault_secret_id')
    .eq('integration_id', integration.id)
    .maybeSingle();

  return (
    connection?.connection_status === 'connected' &&
    connection?.credentials_status === 'stored' &&
    !!connection?.vault_secret_id
  );
}

// ============================================================
// Types
// ============================================================

export interface HubSpotCompany {
  id: string;
  name: string | null;
  domain: string | null;
  website: string | null;
  country: string | null;
  city: string | null;
  /** Dominio buscado, cuando coincidió con un SECUNDARIO de la ficha (fusiones). */
  matchedAdditionalDomain?: string | null;
}

export interface DuplicateCheckInput {
  companyName?: string;
  domain?: string;
}

export interface DuplicateCheckResult {
  checked: boolean;
  hasDuplicate: boolean;
  matches: HubSpotCompany[];
  error?: string;
  /** True si HubSpot no está conectado — la validación es opcional */
  skipped?: boolean;
}

// ============================================================
// Búsqueda de empresas por dominio (identificador recomendado por HubSpot)
// ============================================================

/**
 * `pais` es la propiedad propia de UBITS («País»), la que llena el equipo comercial. La
 * estándar `country` a veces la completa HubSpot solo y se equivoca (feedback 11-11: Banco
 * Unión, País = República Dominicana y country = United States ⇒ Apollo buscó personas en
 * EE. UU.). Si `pais` viene, manda; si no, `country`. Una propiedad inexistente en el portal
 * simplemente no vuelve: no rompe la búsqueda.
 */
const COMPANY_PROPERTIES = ['name', 'domain', 'website', 'country', 'pais', 'city'];

type HubSpotCompanySearchHit = { id: string; properties: Record<string, string | null> };

function toHubSpotCompany(r: HubSpotCompanySearchHit): HubSpotCompany {
  return {
    id: r.id,
    name: r.properties.name ?? null,
    domain: r.properties.domain ?? null,
    website: r.properties.website ?? null,
    country: preferredHubSpotCompanyCountry(r.properties),
    city: r.properties.city ?? null,
  };
}

/** Fichas que devuelve una búsqueda por dominio (como antes), ya comprobadas. */
const DOMAIN_RESULTS_RETURNED = 5;

export function preferredHubSpotCompanyCountry(
  properties: Record<string, string | null | undefined> | null | undefined,
): string | null {
  const pais = properties?.pais?.trim();
  if (pais) return pais;
  const country = properties?.country?.trim();
  return country || null;
}

/** HubSpot contestó con error (429, 5xx, 401…): no se sabe si la empresa existe. */
export class HubSpotCompanySearchError extends Error {
  constructor(readonly status: number) {
    super(`hubspot_company_search_${status}`);
    this.name = 'HubSpotCompanySearchError';
  }
}

async function searchCompaniesByDomain(
  token: string,
  domain: string
): Promise<HubSpotCompany[]> {
  const searchDomain = normalizeHubSpotSearchDomain(domain) ?? domain.toLowerCase().trim();
  // Propuesta 25-11 — principal O secundario (fusiones) en la misma llamada. `domain EQ`
  // trae parecidos (`otec.cl` → `otec-lista.cl`): se piden más y sólo quedan los que
  // coinciden de verdad (o los que no traen los secundarios: «unknown», como antes).
  const body = {
    filterGroups: buildHubSpotDomainFilterGroups(searchDomain),
    properties: [...COMPANY_PROPERTIES, HUBSPOT_ADDITIONAL_DOMAINS_PROPERTY],
    limit: HUBSPOT_DOMAIN_SEARCH_LIMIT,
  };

  const response = await postHubSpotCompanySearch(token, body);

  // Prod 24-11 — un error de HubSpot NO es «no hay empresa»: los llamadores lo tratan como
  // «HubSpot no disponible» (antes, un 429 dejaba a una empresa de HubSpot como nueva).
  if (!response.ok) throw new HubSpotCompanySearchError(response.status);

  const data = (await response.json()) as { results?: HubSpotCompanySearchHit[] };
  const rank = { primary: 0, additional: 1, unknown: 2 } as const;
  const verified: Array<{ hit: HubSpotCompanySearchHit; match: Exclude<HubSpotDomainMatch, null> }> = [];
  for (const hit of data.results ?? []) {
    const match = matchHubSpotDomain(hit.properties, searchDomain);
    if (match !== null) verified.push({ hit, match });
  }
  return [...verified]
    .sort((a, b) => rank[a.match] - rank[b.match])
    .slice(0, DOMAIN_RESULTS_RETURNED)
    .map(({ hit, match }) => ({
      ...toHubSpotCompany(hit),
      ...(match === 'additional' ? { matchedAdditionalDomain: searchDomain } : {}),
    }));
}

// ============================================================
// Búsqueda por nombre (fallback cuando no hay dominio)
// ============================================================

async function searchCompaniesByName(
  token: string,
  name: string
): Promise<HubSpotCompany[]> {
  const body = {
    query: name.trim(),
    properties: COMPANY_PROPERTIES,
    limit: 5,
  };

  const response = await postHubSpotCompanySearch(token, body);

  // Prod 24-11 — un error de HubSpot NO es «no hay empresa»: los llamadores lo tratan como
  // «HubSpot no disponible» (antes, un 429 dejaba a una empresa de HubSpot como nueva).
  if (!response.ok) throw new HubSpotCompanySearchError(response.status);

  const data = (await response.json()) as { results?: HubSpotCompanySearchHit[] };
  return (data.results ?? []).map(toHubSpotCompany);
}

// ============================================================
// Función principal — validación de duplicidad para Prospectos
// ============================================================

/**
 * Verifica si una empresa ya existe en HubSpot por dominio (prioritario) o nombre.
 *
 * - Si HubSpot no está conectado, retorna `skipped: true` sin error.
 * - El dominio es el identificador recomendado por HubSpot para deduplicación.
 * - Si no hay dominio, busca por nombre como fallback.
 */
export async function checkHubSpotCompanyDuplicate(
  input: DuplicateCheckInput
): Promise<DuplicateCheckResult> {
  const connected = await isHubSpotConnected();

  if (!connected) {
    return {
      checked: false,
      hasDuplicate: false,
      matches: [],
      skipped: true,
    };
  }

  const token = await getHubSpotToken();

  if (!token) {
    return {
      checked: false,
      hasDuplicate: false,
      matches: [],
      skipped: true,
    };
  }

  try {
    let matches: HubSpotCompany[] = [];

    if (input.domain && input.domain.trim().length > 0) {
      matches = await searchCompaniesByDomain(token, input.domain);
    }

    if (matches.length === 0 && input.companyName && input.companyName.trim().length > 0) {
      matches = await searchCompaniesByName(token, input.companyName);
    }

    return {
      checked: true,
      hasDuplicate: matches.length > 0,
      matches,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Error desconocido';
    return {
      checked: false,
      hasDuplicate: false,
      matches: [],
      error: msg,
    };
  }
}

// ============================================================
// Búsqueda enriquecida para el wizard de enriquecimiento (17A.9F)
// ============================================================

export type HubSpotCompanySearchSkipReason =
  | 'not_connected'
  | 'no_token'
  | 'no_search_terms';

export interface HubSpotCompanySearchResult {
  /** true si se encontraron resultados. */
  found: boolean;
  companies: HubSpotCompany[];
  /** true si HubSpot no está disponible — no es error fatal. */
  skipped: boolean;
  skipReason?: HubSpotCompanySearchSkipReason;
  error?: string;
}

/**
 * Busca empresas en HubSpot por dominio (exacto) o nombre (fulltext).
 * Diseñada para el wizard de enriquecimiento — devuelve datos enriquecidos
 * incluyendo country y city para mapear countryCode.
 *
 * - Si HubSpot no está conectado: skipped: true, sin error fatal.
 * - Si no hay dominio ni nombre: skipped: true.
 * - Busca por dominio primero; si 0 resultados, busca por nombre.
 * - Devuelve hasta 5 empresas por búsqueda.
 */
export async function searchHubSpotCompaniesForResolver(opts: {
  domain?: string;
  name?: string;
}): Promise<HubSpotCompanySearchResult> {
  if (!opts.domain && !opts.name) {
    return { found: false, companies: [], skipped: true, skipReason: 'no_search_terms' };
  }

  const connected = await isHubSpotConnected();
  if (!connected) {
    return { found: false, companies: [], skipped: true, skipReason: 'not_connected' };
  }

  const token = await getHubSpotToken();
  if (!token) {
    return { found: false, companies: [], skipped: true, skipReason: 'no_token' };
  }

  try {
    let companies: HubSpotCompany[] = [];

    if (opts.domain && opts.domain.trim().length > 0) {
      companies = await searchCompaniesByDomain(token, opts.domain);
    }

    if (companies.length === 0 && opts.name && opts.name.trim().length > 0) {
      companies = await searchCompaniesByName(token, opts.name);
    }

    return { found: companies.length > 0, companies, skipped: false };
  } catch (err: unknown) {
    const error = err instanceof Error ? err.message : 'Error desconocido';
    return { found: false, companies: [], skipped: false, error };
  }
}

// ============================================================
// Lectura por Company ID para el wizard de enriquecimiento
// (AGENT2A-HUBSPOT-ID-RESOLUTION)
// ============================================================

export interface HubSpotCompanyByIdResult {
  /** La empresa, o `null` si HubSpot contestó que ese ID no existe (404). */
  company: HubSpotCompany | null;
  /** true si HubSpot no está disponible — no es error fatal. */
  skipped: boolean;
  skipReason?: HubSpotCompanySearchSkipReason;
  error?: string;
}

/**
 * Lee UNA empresa de HubSpot por su Company ID. Solo lectura.
 *
 * - 404 ⇒ `company: null` sin error (el ID no existe: respuesta real).
 * - Cualquier otro estado no-OK, red caída o techo vencido ⇒ `error` (no consultable).
 *   Nunca se confunde «no se pudo consultar» con «no existe».
 */
export async function getHubSpotCompanyByIdForResolver(
  companyId: string,
): Promise<HubSpotCompanyByIdResult> {
  const id = companyId.trim();
  if (!/^\d+$/.test(id)) {
    return { company: null, skipped: true, skipReason: 'no_search_terms' };
  }

  const connected = await isHubSpotConnected();
  if (!connected) {
    return { company: null, skipped: true, skipReason: 'not_connected' };
  }

  const token = await getHubSpotToken();
  if (!token) {
    return { company: null, skipped: true, skipReason: 'no_token' };
  }

  try {
    const response = await getHubSpotCompanyById(token, id, COMPANY_PROPERTIES);
    if (response.status === 404) {
      return { company: null, skipped: false };
    }
    if (!response.ok) {
      return { company: null, skipped: false, error: `HubSpot respondió ${response.status}` };
    }
    const r = (await response.json()) as { id: string; properties: Record<string, string | null> };
    return {
      company: {
        id: String(r.id),
        name: r.properties?.name ?? null,
        domain: r.properties?.domain ?? null,
        website: r.properties?.website ?? null,
        country: preferredHubSpotCompanyCountry(r.properties),
        city: r.properties?.city ?? null,
      },
      skipped: false,
    };
  } catch (err: unknown) {
    const error = err instanceof Error ? err.message : 'Error desconocido';
    return { company: null, skipped: false, error };
  }
}

// ============================================================
// Ficha completa de UNA empresa (HUBSPOT-ACCOUNT-SYNC-1)
// ============================================================

export type HubSpotCompanyProfileResult =
  | { status: 'found'; hubspotCompanyId: string; properties: Record<string, string | null> }
  /** HubSpot contestó 404: el ID no existe en este portal (p. ej. vino del sandbox). */
  | { status: 'not_found' }
  /** No se pudo consultar: nunca se confunde con «no existe». */
  | { status: 'unavailable'; reason: string };

/** Correo del dueño por su ID cuando la ficha no trae `owneremail`. Solo lectura. */
async function readHubSpotOwnerEmail(token: string, ownerId: string): Promise<string | null> {
  try {
    const response = await fetch(
      `https://api.hubapi.com/crm/v3/owners/${encodeURIComponent(ownerId)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(HUBSPOT_COMPANY_SEARCH_TIMEOUT_MS),
      },
    );
    if (!response.ok) return null;
    const owner = (await response.json()) as { email?: string | null };
    return owner.email?.trim().toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * Correo de un dueño de HubSpot por su ID (regla de actividad 04-12). Solo lectura; `null`
 * si HubSpot no está conectado, no responde o el dueño no existe.
 */
export async function getHubSpotOwnerEmailById(ownerId: string): Promise<string | null> {
  const id = ownerId.trim();
  if (!/^\d+$/.test(id)) return null;
  if (!(await isHubSpotConnected())) return null;
  const token = await getHubSpotToken();
  if (!token) return null;
  return readHubSpotOwnerEmail(token, id);
}

/**
 * Lee la ficha de una empresa de HubSpot con las propiedades que SellUp copia
 * (`HUBSPOT_COMPANY_PROFILE_PROPERTIES`). Solo lectura: nunca escribe en HubSpot.
 */
export async function getHubSpotCompanyProfileById(
  companyId: string,
  properties: readonly string[],
): Promise<HubSpotCompanyProfileResult> {
  const id = companyId.trim();
  if (!/^\d+$/.test(id)) return { status: 'unavailable', reason: 'invalid_company_id' };

  const connected = await isHubSpotConnected();
  if (!connected) return { status: 'unavailable', reason: 'not_connected' };
  const token = await getHubSpotToken();
  if (!token) return { status: 'unavailable', reason: 'no_token' };

  try {
    const response = await getHubSpotCompanyById(token, id, [...properties]);
    if (response.status === 404) return { status: 'not_found' };
    if (!response.ok) return { status: 'unavailable', reason: `hubspot_${response.status}` };
    const r = (await response.json()) as { id: string; properties?: Record<string, string | null> };
    const props = { ...(r.properties ?? {}) };
    if (props.hubspot_owner_id && !props.owneremail) {
      props.owneremail = await readHubSpotOwnerEmail(token, props.hubspot_owner_id);
    }
    return { status: 'found', hubspotCompanyId: String(r.id), properties: props };
  } catch (err: unknown) {
    return { status: 'unavailable', reason: err instanceof Error ? err.name : 'unknown_error' };
  }
}

/**
 * IDs de empresas del HubSpot conectado con dominio EXACTO (sin caer a búsqueda por
 * nombre). Solo lectura. `null` si HubSpot no está disponible.
 */
export async function searchHubSpotCompanyIdsByExactDomain(domain: string): Promise<string[] | null> {
  const clean = domain.trim().toLowerCase();
  if (!clean) return [];
  if (!(await isHubSpotConnected())) return null;
  const token = await getHubSpotToken();
  if (!token) return null;
  try {
    return (await searchCompaniesByDomain(token, clean)).map((c) => c.id);
  } catch {
    return null;
  }
}

export type HubSpotDomainOwnership =
  | { status: 'free' }
  | { status: 'taken'; hubspotCompanyId: string; name: string | null }
  | { status: 'unavailable' };

/**
 * Ficha de empresa (propuesta 02-12) — ¿el dominio ya es de OTRA ficha de HubSpot (como
 * principal o secundario)? Antes de sumarlo a `hs_additional_domains` de la empresa: un dominio
 * en dos fichas confunde la deduplicación. Solo lectura. Si HubSpot no responde, `unavailable`
 * (quien llama no lo escribe: nunca se lee un fallo como «libre»).
 */
export async function findOtherHubSpotCompanyWithDomain(
  domain: string,
  ownHubSpotCompanyId: string | null,
): Promise<HubSpotDomainOwnership> {
  const clean = domain.trim().toLowerCase();
  if (!clean) return { status: 'free' };
  if (!(await isHubSpotConnected())) return { status: 'unavailable' };
  const token = await getHubSpotToken();
  if (!token) return { status: 'unavailable' };
  try {
    const other = (await searchCompaniesByDomain(token, clean)).find((c) => c.id !== ownHubSpotCompanyId);
    return other ? { status: 'taken', hubspotCompanyId: other.id, name: other.name } : { status: 'free' };
  } catch {
    return { status: 'unavailable' };
  }
}
