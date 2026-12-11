/**
 * Prospecting Toolkit — hubspot_duplicate_checker
 *
 * Verifica si una empresa candidata ya existe en HubSpot CRM de UBITS.
 * Solo lectura. Usa el token almacenado en Supabase Vault.
 * No crea ni modifica empresas en HubSpot.
 *
 * Endpoint: POST /crm/v3/objects/companies/search
 * Propiedades validadas en portal UBITS: hs_object_id, name, domain, website,
 *   country, city, industry, lifecyclestage, hs_lead_status, nit
 */

import { createClient as createAdminClient } from '@supabase/supabase-js';
import type { DuplicateCheckInput, DuplicateMatch } from './types';
import { buildCompanySearchTerms, normalizeCompanyName } from './normalization';
import { buildFiscalLookupNeedles } from './fiscal-identity';
import { isHubSpotFreePoolEnabled } from '@/lib/feature-flags.server';
import { assessHubSpotCompanyAvailability } from '@/server/integrations/hubspot-free-company-pool.server';
import { HUBSPOT_FREE_POLICY_PROPERTIES } from '@/server/integrations/hubspot-free-company-policy';
import { isStrongHubSpotIdentityMatch, markFreeHubSpotMatchesPure } from './hubspot-free-match';
import {
  buildHubSpotSiblingBlockMatch,
  findBlockingHubSpotSibling,
  hubSpotBrandCore,
  hubSpotBrandSearchWords,
  isHubSpotBrandWordMatch,
  isSameCompanyHubSpotRecord,
  isSameHubSpotBrand,
  type HubSpotSiblingBlock,
  type HubSpotSiblingVerdict,
} from './hubspot-free-sibling-guard';
import {
  HUBSPOT_ACCOUNT_STATE_PROPERTY,
  HUBSPOT_CLIENT_LIFECYCLE_VALUE,
  hubSpotPaisForCountryCode,
  isHubSpotChurnedAccount,
  type HubSpotAvailability,
} from '@/server/integrations/hubspot-free-company-policy';
import { fetchHubSpotWithRetry } from '@/server/integrations/hubspot-rate-limit';
import { hubspotCompanyUrl } from '@/components/contact-enrichment/hubspot-company-url';
import {
  buildHubSpotDomainFilterGroups,
  describeHubSpotDomainMatch,
  HUBSPOT_ADDITIONAL_DOMAINS_PROPERTY,
  HUBSPOT_DOMAIN_SEARCH_LIMIT,
  matchHubSpotDomain,
  normalizeHubSpotSearchDomain,
} from '@/server/integrations/hubspot-company-domains';
import {
  buildHubSpotLinkedinFilterGroup,
  describeHubSpotLinkedinMatch,
  HUBSPOT_LINKEDIN_MATCH_CONFIDENCE,
  HUBSPOT_LINKEDIN_PROPERTY,
  linkedinCompanySlug,
  matchHubSpotLinkedin,
} from '@/server/integrations/hubspot-company-linkedin';

/**
 * AGENT1-APOLLO-ROUND-EXECUTION-TIME-BUDGET § 3 — tope de reloj de CADA llamada
 * a HubSpot.
 *
 * 🔴 El defecto que cierra: estas peticiones no tenían ningún tope. La
 * verificación del sitio de la empresa sí aborta a los 8 s, pero la comprobación
 * de duplicados —que corre para la MISMA organización, en el mismo paso— podía
 * quedarse esperando indefinidamente. Con una evaluación por empresa en serie,
 * una sola petición colgada bastaba para agotar el límite de ejecución.
 *
 * `AbortSignal.timeout` aborta de verdad y libera el socket; un `Promise.race`
 * por fuera habría devuelto antes dejando la petición viva.
 */
export const HUBSPOT_DUPLICATE_CHECK_TIMEOUT_MS = 8_000;

import {
  classifyHubSpotFiscalResult,
  HUBSPOT_FISCAL_PROPERTIES,
} from './fiscal-duplicate-classification';
import { findHubSpotOwnerByEmail } from '@/server/integrations/hubspot-company-create';
import { resolveSellerHubSpotOwner } from '@/modules/prospect-batches/hubspot-free-pool-approval';
import {
  ALREADY_YOURS_IN_HUBSPOT_LABEL,
  ALREADY_YOURS_IN_HUBSPOT_RAW_FLAG,
  currentDuplicateCheckActor,
  isAlreadyYoursInHubSpotMatch,
} from './duplicate-check-actor';

// ============================================================
// Admin client + Vault
// ============================================================

const VAULT_SECRET_NAME = 'sellup_integration_hubspot';
const INTEGRATION_KEY = 'hubspot';

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase service credentials not configured');
  return createAdminClient(url, key);
}

// ============================================================
// FEEDBACK 11-12 — dueño de HubSpot de quien busca («Ya es tuya en HubSpot»)
// ============================================================

const ACTOR_OWNER_CACHE_TTL_MS = 10 * 60 * 1000;
const actorOwnerCache = new Map<string, { ownerId: string | null; at: number }>();

/**
 * El dueño de HubSpot de quien lanzó la búsqueda: mapeo y, si no está, su correo en
 * HubSpot (la misma regla que la toma de empresas libres). `null` si no hay actor o
 * no se pudo resolver: entonces la regla no aplica (nunca descarta por error).
 */
async function resolveActorHubSpotOwnerId(token: string): Promise<string | null> {
  return resolveActorHubSpotOwnerIdWith(token);
}

/** El dueño de HubSpot de quien busca en esta corrida (para el sorteo de la bolsa libre). */
export async function resolveCurrentActorHubSpotOwnerId(): Promise<string | null> {
  if (!currentDuplicateCheckActor()) return null;
  const token = await getHubSpotToken().catch(() => null);
  return token ? resolveActorHubSpotOwnerIdWith(token) : null;
}

async function resolveActorHubSpotOwnerIdWith(token: string): Promise<string | null> {
  const actor = currentDuplicateCheckActor();
  if (!actor) return null;
  const cached = actorOwnerCache.get(actor.internalUserId);
  if (cached && Date.now() - cached.at < ACTOR_OWNER_CACHE_TTL_MS) return cached.ownerId;
  try {
    const admin = getAdminClient();
    const { data } = await admin.from('internal_users').select('email').eq('id', actor.internalUserId).maybeSingle();
    const email = typeof data?.email === 'string' ? data.email : null;
    const resolved = await resolveSellerHubSpotOwner(email, {
      findMappedOwnerId: async (clean) => {
        const { data: row } = await admin
          .from('hubspot_owner_mappings')
          .select('hubspot_owner_id')
          .eq('internal_user_email', clean)
          .eq('is_active', true)
          .maybeSingle();
        return typeof row?.hubspot_owner_id === 'string' ? row.hubspot_owner_id : null;
      },
      findHubSpotOwnerIdByEmail: async (clean) => (await findHubSpotOwnerByEmail(clean, token))?.id ?? null,
    });
    actorOwnerCache.set(actor.internalUserId, { ownerId: resolved.ownerId, at: Date.now() });
    return resolved.ownerId;
  } catch (err) {
    console.error('[hubspot-duplicate] dueño de HubSpot de quien busca no resuelto:', err);
    return null;
  }
}

/**
 * Marca las coincidencias con fichas de HubSpot a nombre de quien busca. Una de
 * identidad FUERTE (dominio, fiscal) pasa a «ya existe en HubSpot» aunque la ficha
 * esté libre: nunca se le ofrece como nueva su propia empresa. Una débil sigue débil
 * (posible duplicado) con el motivo a la vista.
 */
export function markAlreadyYoursHubSpotMatches(
  matches: readonly DuplicateMatch[],
  actorOwnerId: string | null,
): DuplicateMatch[] {
  if (!actorOwnerId) return [...matches];
  return matches.map((match) => {
    if (match.source !== 'hubspot') return match;
    const raw = match.raw && typeof match.raw === 'object' ? (match.raw as Record<string, unknown>) : null;
    const ownerId = raw ? textProp(raw.hubspot_owner_id) : null;
    if (!ownerId || ownerId !== actorOwnerId) return match;
    const strong = match.confidence === 92 || match.confidence === 95;
    return {
      ...match,
      ...(strong ? { status: 'existing_in_hubspot' as const } : {}),
      reason: `${ALREADY_YOURS_IN_HUBSPOT_LABEL} — ${match.reason}`,
      raw: { ...raw, [ALREADY_YOURS_IN_HUBSPOT_RAW_FLAG]: true },
    };
  });
}

async function getHubSpotToken(): Promise<string | null> {
  try {
    const admin = getAdminClient();
    const { data, error } = await admin.rpc('get_vault_secret_decrypted', {
      p_name: VAULT_SECRET_NAME,
    });
    if (error) return null;
    return (data as string | null) ?? null;
  } catch {
    return null;
  }
}

async function isHubSpotConnected(): Promise<boolean> {
  try {
    const admin = getAdminClient();

    const { data: integration } = await admin
      .from('external_integrations')
      .select('id')
      .eq('integration_key', INTEGRATION_KEY)
      .single();

    if (!integration?.id) return false;

    // Check credentials are stored and not explicitly disconnected.
    // We do NOT require connection_status='connected' because a stored credential
    // that hasn't been tested (not_tested) or had a transient error is still usable.
    const { data: connection } = await admin
      .from('external_integration_connections')
      .select('connection_status, credentials_status')
      .eq('integration_id', integration.id)
      .eq('credentials_status', 'stored')
      .neq('connection_status', 'disconnected')
      .single();

    return !!connection;
  } catch {
    return false;
  }
}

// ============================================================
// Tipos HubSpot
// ============================================================

interface HubSpotCompanyProperties extends Record<string, unknown> {
  name: string | null;
  domain: string | null;
  website: string | null;
  createdate: string | null;
  hs_lastmodifieddate: string | null;
  lifecyclestage: string | null;
  country: string | null;
  city: string | null;
  state: string | null;
  address: string | null;
  address2: string | null;
  zip: string | null;
  industry: string | null;
  numberofemployees: string | null;
  annualrevenue: string | null;
  phone: string | null;
  description: string | null;
  linkedin_company_page: string | null;
  linkedinbio: string | null;
  founded_year: string | null;
  hubspot_owner_id: string | null;
  hs_lead_status: string | null;
  type: string | null;
  macro_industria: string | null;
  pais: string | null;
  ciudad: string | null;
  identificacion_fiscal: string | null;
  nit: string | null;
  rfc: string | null;
  ruc: string | null;
  tax_id: string | null;
  account_executive: string | null;
  licencias_potenciales: string | null;
}

interface HubSpotSearchResult {
  id: string;
  properties: HubSpotCompanyProperties;
}

interface HubSpotSearchResponse {
  results: HubSpotSearchResult[];
  total: number;
}

// Propiedades confirmadas en portal UBITS (ver HUBSPOT_ACCOUNT_FIELD_MAPPING.md)
const HS_PROPERTIES = [
  'name',
  'domain',
  'website',
  'country',
  'city',
  'industry',
  'lifecyclestage',
  'hs_lead_status',
  'nit',
];

const DESIRED_PROPERTIES = [
  'name',
  'domain',
  'website',
  'createdate',
  'hs_lastmodifieddate',
  'lifecyclestage',
  'country',
  'city',
  'state',
  'address',
  'address2',
  'zip',
  'industry',
  'numberofemployees',
  'annualrevenue',
  'phone',
  'description',
  'linkedin_company_page',
  'linkedinbio',
  'founded_year',
  // HUBSPOT-FREE-POOL-SOURCE-1 — lo que la regla de «empresa libre» necesita (dueño,
  // estado, negocios, última actividad y actividad agendada). Si falta una, la regla
  // no se evalúa y la coincidencia queda como duplicado.
  ...HUBSPOT_FREE_POLICY_PROPERTIES,
  // FEEDBACK 17-11 — la empresa madre: si es cliente, la filial no se ofrece libre.
  'hs_parent_company_id',
  'type',
  'macro_industria',
  'pais',
  'ciudad',
  'identificacion_fiscal',
  'nit',
  'rfc',
  'ruc',
  'tax_id',
  'account_executive',
  'licencias_potenciales'
];

const MEDIUM_PROPERTIES = [
  'name',
  'domain',
  'website',
  'country',
  'city',
  'industry',
  'lifecyclestage',
  'hs_lead_status',
  'nit'
];

const MINIMAL_PROPERTIES = [
  'name',
  'domain',
  'website',
  'country',
  'city',
  'industry',
  'lifecyclestage',
  'hs_lead_status'
];

// ============================================================
// Helpers de soporte HubSpot
// ============================================================

/**
 * Hub ID (portal) de la cuenta HubSpot conectada; `null` si no hay conexión o no se conoce.
 * Sirve para construir enlaces a fichas de HubSpot.
 */
export async function getHubSpotPortalId(): Promise<string | null> {
  try {
    const admin = getAdminClient();
    const { data: integration } = await admin
      .from('external_integrations')
      .select('id')
      .eq('integration_key', INTEGRATION_KEY)
      .single();

    if (!integration?.id) return null;

    const { data: connection } = await admin
      .from('external_integration_connections')
      .select('metadata')
      .eq('integration_id', integration.id)
      .single();

    if (connection?.metadata && typeof connection.metadata === 'object') {
      const meta = connection.metadata as Record<string, unknown>;
      const hubId = meta.hub_id || meta.portalId || meta.portal_id;
      if (hubId) return String(hubId);
    }
    return null;
  } catch {
    return null;
  }
}

async function getHubSpotCompanyProperties(
  token: string,
  companyId: string
): Promise<Record<string, unknown> | null> {
  const levels = [DESIRED_PROPERTIES, MEDIUM_PROPERTIES, MINIMAL_PROPERTIES];
  for (const props of levels) {
    try {
      const url = `https://api.hubapi.com/crm/v3/objects/companies/${encodeURIComponent(companyId)}?properties=${props.map(encodeURIComponent).join(',')}`;
      const res = await fetchHubSpotWithRetry(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      }, HUBSPOT_DUPLICATE_CHECK_TIMEOUT_MS);
      if (res.ok) {
        const data = await res.json();
        if (data && data.properties) {
          return data.properties;
        }
      }
    } catch (err) {
      console.warn(`[getHubSpotCompanyProperties] Failed to fetch company properties:`, err);
    }
  }
  return null;
}

// ============================================================
// Búsquedas HubSpot — Solo lectura
// ============================================================

/**
 * AGENT1-HUBSPOT-NON-OK-IS-UNCHECKED-1 — una respuesta no-OK de HubSpot NO es
 * «no hay coincidencias».
 *
 * 🔴 El defecto que cierra: las tres búsquedas hacían `if (!res.ok) return [];`.
 * Un 429 (cuota), un 5xx o un 401 (token vencido) se leían como «miré y no hay
 * nada» ⇒ `new_candidate` con confianza 85, y una empresa que HubSpot SÍ tiene
 * podía entregarse como nueva. El contrato del orquestador
 * (`duplicate-checker.ts`) ya decía lo contrario: si HubSpot falla, nunca
 * `new_candidate`.
 *
 * Ahora se lanza con el código HTTP; `checkHubSpotDuplicates` lo captura y
 * devuelve `error`, que `resolveHubSpotStatus` traduce a `error` (no nuevo) y el
 * corredor de Apollo lee como comprobación degradada.
 */
export class HubSpotDuplicateSearchError extends Error {
  readonly httpStatus: number;
  constructor(search: 'domain' | 'name' | 'tax_identifier', httpStatus: number) {
    super(`HubSpot respondió HTTP ${httpStatus} en la búsqueda por ${search}`);
    this.name = 'HubSpotDuplicateSearchError';
    this.httpStatus = httpStatus;
  }
}

async function searchByDomain(
  token: string,
  domain: string | null,
  linkedinSlug: string | null = null,
): Promise<HubSpotSearchResult[]> {
  // Propuesta 25-11 — también los dominios SECUNDARIOS de la ficha (fusiones) y, si hay,
  // la página de LinkedIn (fase 1b), en la misma llamada. Lo que no coincide de verdad lo
  // decide `classifyHubSpotResult`.
  const searchDomain = domain ? (normalizeHubSpotSearchDomain(domain) ?? domain.toLowerCase().trim()) : null;
  const body = {
    filterGroups: [
      ...(searchDomain ? buildHubSpotDomainFilterGroups(searchDomain) : []),
      ...(linkedinSlug ? [buildHubSpotLinkedinFilterGroup(linkedinSlug)] : []),
    ],
    properties: [...HS_PROPERTIES, HUBSPOT_ADDITIONAL_DOMAINS_PROPERTY, HUBSPOT_LINKEDIN_PROPERTY],
    limit: HUBSPOT_DOMAIN_SEARCH_LIMIT,
  };

  const res = await fetchHubSpotWithRetry('https://api.hubapi.com/crm/v3/objects/companies/search', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  }, HUBSPOT_DUPLICATE_CHECK_TIMEOUT_MS);

  if (!res.ok) throw new HubSpotDuplicateSearchError('domain', res.status);
  const data = (await res.json()) as HubSpotSearchResponse;
  return data.results ?? [];
}

async function searchByName(
  token: string,
  name: string,
  limit = 5,
): Promise<HubSpotSearchResult[]> {
  const body = {
    query: name.trim(),
    properties: [...HS_PROPERTIES, HUBSPOT_LINKEDIN_PROPERTY],
    limit,
  };

  const res = await fetchHubSpotWithRetry('https://api.hubapi.com/crm/v3/objects/companies/search', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  }, HUBSPOT_DUPLICATE_CHECK_TIMEOUT_MS);

  if (!res.ok) throw new HubSpotDuplicateSearchError('name', res.status);
  const data = (await res.json()) as HubSpotSearchResponse;
  return data.results ?? [];
}

/**
 * Tope determinístico de agujas por propiedad fiscal.
 *
 * AGENT1-SHARED-FISCAL-IDENTITY-COUNTRY-SCOPE-CORRECTION § 20. `filterGroups`
 * se mantiene en UNA por propiedad fiscal —el mismo número que ya emitía este
 * checker— porque HubSpot acota los grupos de filtro; las variantes canónicas
 * viajan DENTRO de un único filtro `IN` en vez de multiplicar grupos. El tope
 * sólo existe para que un helper que algún día enumere más variantes no haga
 * crecer el cuerpo sin límite; hoy `buildFiscalLookupNeedles` produce como
 * máximo 12 valores para Colombia (crudo + canónico + 10 DV) y ninguno se
 * descarta.
 */
const MAX_FISCAL_LOOKUP_NEEDLES = 16;

/**
 * Ordena las agujas de forma determinística y acotada, con el CANÓNICO y el
 * valor crudo primero, para que el tope nunca pueda recortar la intención
 * canónica y para que primario y fallback envíen exactamente lo mismo (§ 21).
 */
function buildBoundedFiscalNeedles(
  taxIdentifier: string,
  countryCode: string | null,
): string[] {
  const needles = buildFiscalLookupNeedles([taxIdentifier], countryCode);
  const ordered = [
    ...needles.canonical,
    taxIdentifier.trim(),
    ...needles.lookupValues,
  ];
  return [...new Set(ordered.filter((value) => value.length > 0))].slice(
    0,
    MAX_FISCAL_LOOKUP_NEEDLES,
  );
}

/** Cuerpo de búsqueda fiscal: un `filterGroup` por propiedad, un `IN` por grupo. */
function buildFiscalSearchBody(properties: string[], needles: string[]) {
  return {
    filterGroups: properties.map((prop) => ({
      filters: [{ propertyName: prop, operator: 'IN', values: needles }],
    })),
    // Las propiedades FISCALES deben volver en la respuesta: sin ellas no se
    // puede revalidar la igualdad canónica y el `95` no podría ganarse.
    properties: [...new Set([...HS_PROPERTIES, ...HUBSPOT_FISCAL_PROPERTIES])],
    limit: 5,
  };
}

async function searchByTaxIdentifier(
  token: string,
  taxIdentifier: string,
  countryCode: string | null
): Promise<HubSpotSearchResult[]> {
  const cleanedTaxId = taxIdentifier.trim();
  if (!cleanedTaxId) return [];

  // Agujas canónicas: HubSpot almacena la representación que le cargaron, así
  // que un `EQ` sobre el valor crudo perdía `900123456-7` cuando el candidato
  // llegaba como `900.123.456`. Sigue siendo sólo RECUPERACIÓN: la identidad la
  // decide la validación canónica con ámbito de país sobre lo devuelto.
  const needles = buildBoundedFiscalNeedles(cleanedTaxId, countryCode);
  if (needles.length === 0) return [];

  const possibleProperties = [...HUBSPOT_FISCAL_PROPERTIES];

  const res = await fetchHubSpotWithRetry('https://api.hubapi.com/crm/v3/objects/companies/search', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(buildFiscalSearchBody(possibleProperties, needles)),
  }, HUBSPOT_DUPLICATE_CHECK_TIMEOUT_MS);

  if (res.status === 400) {
    // Fallback con la propiedad fiscal principal del portal. Usa las MISMAS agujas
    // canónicas (§ 21): la identidad no puede depender de un HTTP 400.
    const fallbackProps = ['identificaci_n_fiscal'];

    const fallbackRes = await fetchHubSpotWithRetry('https://api.hubapi.com/crm/v3/objects/companies/search', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(buildFiscalSearchBody(fallbackProps, needles)),
    }, HUBSPOT_DUPLICATE_CHECK_TIMEOUT_MS);

    if (!fallbackRes.ok) throw new HubSpotDuplicateSearchError('tax_identifier', fallbackRes.status);
    const data = (await fallbackRes.json()) as HubSpotSearchResponse;
    return data.results ?? [];
  }

  if (!res.ok) throw new HubSpotDuplicateSearchError('tax_identifier', res.status);
  const data = (await res.json()) as HubSpotSearchResponse;
  return data.results ?? [];
}

// ============================================================
// Clasificación de resultados HubSpot
// ============================================================

/**
 * Fase 1b — misma página de LinkedIn de empresa: POSIBLE duplicado (70), nunca «ya existe».
 * Una página puede ser de todo un grupo (Santa Elena: dos países, una página).
 */
/** Confianza del «HubSpot lo devolvió pero no se parece»: en la búsqueda por dominio no cuenta. */
const HUBSPOT_UNRELATED_RESULT_CONFIDENCE = 50;

function classifyHubSpotLinkedinResult(
  result: HubSpotSearchResult,
  linkedinSlug: string | null,
): DuplicateMatch | null {
  if (!linkedinSlug || !matchHubSpotLinkedin(result.properties, linkedinSlug)) return null;
  const p = result.properties;
  return {
    source: 'hubspot',
    status: 'possible_duplicate',
    confidence: HUBSPOT_LINKEDIN_MATCH_CONFIDENCE,
    matchedId: result.id,
    matchedName: p.name ?? null,
    matchedDomain: p.domain?.toLowerCase().trim() ?? null,
    matchedWebsite: p.website,
    matchedTaxIdentifier: p.nit,
    reason: describeHubSpotLinkedinMatch(linkedinSlug),
    raw: {
      id: result.id,
      domain: p.domain,
      name: p.name,
      lifecyclestage: p.lifecyclestage,
      country: p.country,
      city: p.city,
      industry: p.industry,
      linkedin_company_page: p.linkedin_company_page,
      matched_by: 'linkedin',
      requires_human_review: true,
    },
  };
}

function classifyHubSpotResult(
  result: HubSpotSearchResult,
  input: DuplicateCheckInput,
  searchedDomain: string | null,
  linkedinSlug: string | null = null,
): DuplicateMatch {
  const p = result.properties;
  const rDomain = p.domain?.toLowerCase().trim() ?? null;
  const rName = p.name ?? null;

  // Dominio exacto (principal o secundario) → existing_in_hubspot. Se compara normalizado:
  // HubSpot guarda a veces `www.brenntag.com` y antes esa coincidencia caía al nombre.
  // Un secundario vale lo mismo: alguien de UBITS lo agrupó en esa ficha (fusión).
  const domainMatch = searchedDomain ? matchHubSpotDomain(p, searchedDomain) : null;
  if (searchedDomain && (domainMatch === 'primary' || domainMatch === 'additional')) {
    const primary = normalizeHubSpotSearchDomain(rDomain);
    return {
      source: 'hubspot',
      status: 'existing_in_hubspot',
      confidence: 92,
      matchedId: result.id,
      matchedName: rName,
      matchedDomain: rDomain,
      matchedWebsite: p.website,
      matchedTaxIdentifier: p.nit,
      reason: describeHubSpotDomainMatch(domainMatch, normalizeHubSpotSearchDomain(searchedDomain) ?? searchedDomain, primary),
      raw: {
        id: result.id,
        domain: rDomain,
        name: rName,
        lifecyclestage: p.lifecyclestage,
        country: p.country,
        city: p.city,
        industry: p.industry,
        matched_by: domainMatch === 'additional' ? 'additional_domain' : 'domain',
      },
    };
  }

  // Nombre normalizado muy similar → possible_duplicate o existing_in_hubspot
  if (rName && input.name) {
    const rNorm = normalizeCompanyName(rName);
    const iNorm = normalizeCompanyName(input.name);

    if (rNorm === iNorm) {
      return {
        source: 'hubspot',
        status: 'existing_in_hubspot',
        confidence: 82,
        matchedId: result.id,
        matchedName: rName,
        matchedDomain: rDomain,
        matchedWebsite: p.website,
        matchedTaxIdentifier: p.nit,
        reason: `Nombre normalizado exacto coincide en HubSpot: "${rName}"`,
        raw: { id: result.id, domain: rDomain, name: rName, lifecyclestage: p.lifecyclestage, country: p.country, city: p.city, industry: p.industry },
      };
    }

    const linkedinMatch = classifyHubSpotLinkedinResult(result, linkedinSlug);
    if (linkedinMatch) return linkedinMatch;

    const contained = rNorm.includes(iNorm) || iNorm.includes(rNorm);
    if (contained && rNorm.length >= 3 && iNorm.length >= 3) {
      return {
        source: 'hubspot',
        status: 'possible_duplicate',
        confidence: 65,
        matchedId: result.id,
        matchedName: rName,
        matchedDomain: rDomain,
        matchedWebsite: p.website,
        matchedTaxIdentifier: p.nit,
        reason: `Nombre similar por contenido en HubSpot: "${rName}"`,
        raw: { id: result.id, domain: rDomain, name: rName, lifecyclestage: p.lifecyclestage, country: p.country, city: p.city, industry: p.industry },
      };
    }
  }

  const linkedinOnly = classifyHubSpotLinkedinResult(result, linkedinSlug);
  if (linkedinOnly) return linkedinOnly;

  // Resultado devuelto por HubSpot pero sin match claro → posible duplicado débil
  return {
    source: 'hubspot',
    status: 'possible_duplicate',
    confidence: 50,
    matchedId: result.id,
    matchedName: rName,
    matchedDomain: rDomain,
    matchedWebsite: p.website,
    matchedTaxIdentifier: p.nit,
    reason: `HubSpot devolvió coincidencia por búsqueda de nombre pero similitud baja`,
    raw: { id: result.id, domain: rDomain, name: rName, lifecyclestage: p.lifecyclestage, country: p.country, city: p.city, industry: p.industry },
  };
}

// ============================================================
// checkHubSpotDuplicates — función principal
// ============================================================

export type HubSpotCheckOutcome =
  | { connected: false; skipped: true; matches: []; error?: string }
  | { connected: true; matches: DuplicateMatch[]; error?: string };

/**
 * Verifica duplicados en HubSpot CRM de UBITS.
 *
 * Flujo:
 *   1. Verificar que HubSpot esté conectado
 *   2. Obtener token desde Vault
 *   3. Buscar por dominio (prioritario)
 *   4. Buscar por nombre como fallback
 *
 * Si HubSpot no está conectado: retorna { connected: false, skipped: true }
 * Si falla la API: retorna error en el result
 */
export async function checkHubSpotDuplicates(
  input: DuplicateCheckInput
): Promise<HubSpotCheckOutcome> {
  const isInsufficient =
    !input.name?.trim() &&
    !input.domain &&
    !input.website &&
    !input.taxIdentifier &&
    !input.taxIdentifierCandidate;

  if (isInsufficient) {
    return { connected: true, matches: [] };
  }

  // Verificar conexión
  const connected = await isHubSpotConnected();
  if (!connected) {
    return { connected: false, skipped: true, matches: [] };
  }

  const token = await getHubSpotToken();
  if (!token) {
    return { connected: false, skipped: true, matches: [], error: 'Token de HubSpot no disponible en Vault' };
  }

  const { domain, countryCode } = buildCompanySearchTerms(input);

  try {
    const matches: DuplicateMatch[] = [];

    // ── Búsqueda por identificador fiscal (oficial o candidato) ──────
    //
    // AGENT1-SHARED-FISCAL-IDENTITY-COUNTRY-SCOPE-CORRECTION.
    //
    // Antes: bastaba con que HubSpot DEVOLVIERA una fila para emitir `95` —la
    // confianza que el lector compartido de CUT-L7 lee como identidad fiscal
    // FUERTE—. No se comprobaba el país de la fila ni la igualdad canónica del
    // identificador, así que un `123456789` mexicano en HubSpot suprimía a un
    // `123456789` colombiano.
    //
    // Ahora el `95` se GANA: exige ámbito de país probado e igual, e igualdad
    // fiscal canónica (CUT-3B1). Cuando no se puede probar, la coincidencia NO
    // se descarta: baja a la banda DÉBIL real que ya existe en producción
    // (`hubspot 85`, `candidate_fiscal_identity`, `requires_human_review`), que
    // el lector de CUT-L7 clasifica como débil. Sin números inventados.
    const taxId = input.taxIdentifier || input.taxIdentifierCandidate;
    if (taxId && taxId.trim().length >= 4) {
      const results = await searchByTaxIdentifier(token, taxId, countryCode);
      for (const r of results) {
        const alreadyFound = matches.some((m) => m.matchedId === r.id);
        if (alreadyFound) continue;

        const rDomain = r.properties.domain?.toLowerCase().trim() ?? null;
        const rName = r.properties.name ?? null;
        const matchedTaxIdentifier =
          r.properties.nit ||
          r.properties.identificacion_fiscal ||
          r.properties.tax_id ||
          r.properties.rfc ||
          r.properties.ruc;

        const verdict = classifyHubSpotFiscalResult({
          candidateCountryCode: countryCode,
          candidateTaxId: taxId,
          properties: r.properties,
        });

        // Un identificador CANDIDATO (inferido, no declarado) nunca fue identidad
        // fuerte y sigue sin serlo: esa política es previa a este corte.
        const isOfficialTaxId = Boolean(input.taxIdentifier);
        const isStrongFiscalIdentity = isOfficialTaxId && verdict.proven;

        if (isStrongFiscalIdentity) {
          matches.push({
            source: 'hubspot',
            status: 'existing_in_hubspot',
            confidence: 95,
            matchedId: r.id,
            matchedName: rName,
            matchedDomain: rDomain,
            matchedWebsite: r.properties.website,
            matchedTaxIdentifier,
            reason: `Identificador fiscal exacto coincide en HubSpot (${verdict.proven ? verdict.namespace : ''}): ${taxId}`,
            raw: r.properties,
          });
          continue;
        }

        matches.push({
          source: 'hubspot',
          status: 'possible_duplicate',
          confidence: 85,
          matchedId: r.id,
          matchedName: rName,
          matchedDomain: rDomain,
          matchedWebsite: r.properties.website,
          matchedTaxIdentifier,
          reason: isOfficialTaxId
            ? `Coincidencia fiscal en HubSpot SIN identidad probada (${verdict.proven ? 'proven' : verdict.rejection}) — requiere revisión humana: ${taxId}`
            : `Coincidencia por NIT candidato en HubSpot: ${taxId}`,
          raw: {
            ...r.properties,
            tax_identifier_candidate_used: taxId,
            source: isOfficialTaxId
              ? 'hubspot_tax_identifier_unproven_scope'
              : 'hubspot_tax_identifier_candidate',
            requires_human_review: true,
            matched_by: isOfficialTaxId
              ? 'tax_identifier_unproven_country_scope'
              : 'tax_identifier_candidate',
            fiscal_identity_rejection: verdict.proven ? null : verdict.rejection,
          },
        });
      }
    }

    const hasExactTaxMatch = matches.some(
      (m) => m.status === 'existing_in_hubspot' && m.confidence >= 90
    );

    // ── Búsqueda por dominio (principal o secundario) y página de LinkedIn ──
    const linkedinSlug = linkedinCompanySlug(input.linkedinUrl);
    if (!hasExactTaxMatch && (domain || linkedinSlug)) {
      const results = await searchByDomain(token, domain, linkedinSlug);
      for (const r of results) {
        const alreadyFound = matches.some((m) => m.matchedId === r.id);
        if (alreadyFound) continue;
        const classified = classifyHubSpotResult(r, input, domain, linkedinSlug);
        // Un parecido de `domain EQ` (`otec.cl` → `otec-lista.cl`) o de `CONTAINS_TOKEN`
        // (`santa-elena` → `pasteleria-santa-elena`) que tampoco se parece por nombre no es
        // coincidencia: antes entraba como «posible duplicado» débil (50).
        if (classified.confidence <= HUBSPOT_UNRELATED_RESULT_CONFIDENCE) continue;
        matches.push(classified);
      }
    }

    // Si encontramos match exacto por dominio o taxId, ya no buscamos por nombre
    const hasExactMatch = matches.some(
      (m) => m.status === 'existing_in_hubspot' && m.confidence >= 90
    );

    // ── Búsqueda por nombre (fallback o complemento) ──────────
    if (!hasExactMatch && input.name && input.name.trim().length >= 3) {
      const results = await searchByName(token, input.name.trim());
      for (const r of results) {
        // Evitar duplicar si ya apareció en búsqueda por dominio
        const alreadyFound = matches.some((m) => m.matchedId === r.id);
        if (!alreadyFound) {
          matches.push(classifyHubSpotResult(r, input, domain, linkedinSlug));
        }
      }
    }

    // ── FEEDBACK 11-12 — misma marca, mismo país, otro dominio (Liverpool) ──
    // «El Puerto de Liverpool» (elpuertodeliverpool.mx) no encontraba «Liverpool |
    // enterprise» (liverpool.com.mx, de un vendedor activo): ni el dominio ni la frase
    // completa coinciden. No prueba identidad: entra como POSIBLE duplicado (revisión
    // humana), nunca como descarte.
    if (!hasExactTaxMatch && input.name && countryCode) {
      const brandHits = await searchSameBrandSameCountry(token, input.name, domain, countryCode).catch((err) => {
        console.error('[hubspot-duplicate] búsqueda por marca no disponible:', err);
        return [] as HubSpotSearchResult[];
      });
      for (const r of brandHits) {
        if (matches.some((m) => m.matchedId === r.id)) continue;
        matches.push(buildSameBrandMatch(r));
      }
    }

    // ── Enriquecer matches con consulta secundaria por companyId ──
    const portalId = await getHubSpotPortalId();
    for (const match of matches) {
      if (match.matchedId && (match.status === 'existing_in_hubspot' || match.status === 'possible_duplicate')) {
        const fullProps = await getHubSpotCompanyProperties(token, match.matchedId);
        const hubspotUrl = match.matchedId ? hubspotCompanyUrl(match.matchedId, portalId) : null;
        
        // `matched_by` (dominio secundario, NIT sin ámbito…) sobrevive al reemplazo por la
        // ficha completa: es lo que permite medir cuántas llegan por un secundario.
        const previousRaw = match.raw as Record<string, unknown> | null | undefined;
        const matchedBy = typeof previousRaw?.matched_by === 'string' ? previousRaw.matched_by : null;
        match.raw = {
          id: match.matchedId,
          hubspot_url: hubspotUrl,
          ...(fullProps || {}),
          ...(matchedBy ? { matched_by: matchedBy } : {}),
        };

        if (fullProps) {
          if (typeof fullProps.domain === 'string') match.matchedDomain = fullProps.domain;
          if (typeof fullProps.website === 'string' && !match.matchedWebsite) {
            match.matchedWebsite = fullProps.website;
          }
          const taxId = fullProps.nit || fullProps.identificacion_fiscal || fullProps.tax_id || fullProps.rfc || fullProps.ruc;
          if (typeof taxId === 'string') match.matchedTaxIdentifier = taxId;
        }
      }
    }

    // FEEDBACK 11-12 — una ficha a nombre de quien busca nunca es «libre» ni «nueva».
    const ownedMarked = markAlreadyYoursHubSpotMatches(matches, await resolveActorHubSpotOwnerId(token));

    // HUBSPOT-FREE-POOL-SOURCE-1 — las coincidencias con empresas LIBRES de HubSpot
    // dejan de ser «ya existe en HubSpot». Apagada la bandera, nada cambia.
    if (isHubSpotFreePoolEnabled()) {
      return { connected: true, matches: await markFreeHubSpotMatches(token, ownedMarked, input, domain) };
    }
    return { connected: true, matches: ownedMarked };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Error al consultar HubSpot';
    return { connected: true, matches: [], error: msg };
  }
}

/**
 * Marca libres las coincidencias de fichas libres (sólo identidad fuerte decide).
 * Nunca lanza: sin veredicto, la coincidencia queda como estaba (duplicado).
 *
 * FEEDBACK 17-11 — antes de marcarla libre se miran sus fichas hermanas (la misma
 * empresa en otra ficha y la empresa madre): si alguna es cliente o está tomada, la
 * ficha NO se marca libre y se deja constancia con una coincidencia más.
 */
async function markFreeHubSpotMatches(
  token: string,
  matches: DuplicateMatch[],
  input: DuplicateCheckInput,
  searchedDomain: string | null,
): Promise<DuplicateMatch[]> {
  const verdicts = new Map<DuplicateMatch, { availability: HubSpotAvailability | null; ownerId: string | null }>();
  const blocks: DuplicateMatch[] = [];
  for (const match of matches) {
    if (!isStrongHubSpotIdentityMatch(match)) continue;
    // FEEDBACK 11-12 — la ficha es de quien busca: se queda como «ya existe».
    if (isAlreadyYoursInHubSpotMatch(match)) continue;
    const props = match.raw && typeof match.raw === 'object' ? (match.raw as Record<string, unknown>) : null;
    if (!props) continue;
    const availability = await assessHubSpotCompanyAvailability(token, props).catch((err) => {
      console.error('[hubspot-free-pool] regla de empresa libre no evaluada:', err);
      return null;
    });
    const ownerId = typeof props.hubspot_owner_id === 'string' && props.hubspot_owner_id ? props.hubspot_owner_id : null;
    if (availability?.free) {
      const block = await findHubSpotSiblingBlock(token, match, props, matches, input, searchedDomain);
      if (block) {
        blocks.push(buildHubSpotSiblingBlockMatch(block, match.matchedId as string));
        continue; // sin veredicto ⇒ sigue siendo «ya existe en HubSpot»
      }
    }
    verdicts.set(match, { availability, ownerId });
  }
  const marked = markFreeHubSpotMatchesPure(matches, (match) => verdicts.get(match) ?? { availability: null, ownerId: null });
  return blocks.length > 0 ? [...marked, ...blocks] : marked;
}

/**
 * Clientes de HubSpot cuyo nombre contiene la palabra de la marca: etapa «Cliente»
 * (`1443029400`) o «Current Customer». Para el freno del mismo grupo en otro país.
 * FEEDBACK 24-11 — un ex cliente (churn) sigue en «Cliente»: no cuenta como cliente.
 */
async function searchClientsByBrandWord(token: string, word: string): Promise<HubSpotSearchResult[]> {
  const nameFilter = { propertyName: 'name', operator: 'CONTAINS_TOKEN', value: word };
  const res = await fetchHubSpotWithRetry('https://api.hubapi.com/crm/v3/objects/companies/search', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filterGroups: [
        { filters: [nameFilter, { propertyName: 'lifecyclestage', operator: 'EQ', value: HUBSPOT_CLIENT_LIFECYCLE_VALUE }] },
        { filters: [nameFilter, { propertyName: 'hs_current_customer', operator: 'EQ', value: 'yes' }] },
      ],
      properties: [...HS_PROPERTIES, HUBSPOT_ACCOUNT_STATE_PROPERTY],
      limit: SIBLING_NAME_SEARCH_LIMIT,
    }),
  }, HUBSPOT_DUPLICATE_CHECK_TIMEOUT_MS);
  if (!res.ok) throw new HubSpotDuplicateSearchError('name', res.status);
  const data = (await res.json()) as HubSpotSearchResponse;
  return (data.results ?? []).filter((r) => !isHubSpotChurnedAccount(r.properties));
}

/** Fichas de la misma marca a añadir como posible duplicado, como mucho. */
const SAME_BRAND_MAX_MATCHES = 3;
/** Confianza de «misma marca, mismo país»: eje `name_similarity` (débil). */
const SAME_BRAND_MATCH_CONFIDENCE = 65;

function foldText(value: string | null | undefined): string {
  return (value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
}

/**
 * Fichas del MISMO país cuyo nombre lleva alguna palabra de la marca y cuya marca
 * encaja (todas las palabras de una en la otra). Una sola llamada a HubSpot.
 */
async function searchSameBrandSameCountry(
  token: string,
  name: string,
  candidateDomain: string | null,
  countryCode: string,
): Promise<HubSpotSearchResult[]> {
  const pais = hubSpotPaisForCountryCode(countryCode);
  const words = hubSpotBrandSearchWords(name);
  if (!pais || words.length === 0) return [];
  const res = await fetchHubSpotWithRetry('https://api.hubapi.com/crm/v3/objects/companies/search', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filterGroups: words.map((word) => ({
        filters: [
          { propertyName: 'name', operator: 'CONTAINS_TOKEN', value: word },
          { propertyName: 'pais', operator: 'EQ', value: pais },
        ],
      })),
      properties: [...HS_PROPERTIES, 'pais', 'hubspot_owner_id'],
      limit: SIBLING_NAME_SEARCH_LIMIT,
    }),
  }, HUBSPOT_DUPLICATE_CHECK_TIMEOUT_MS);
  if (!res.ok) throw new HubSpotDuplicateSearchError('name', res.status);
  const data = (await res.json()) as HubSpotSearchResponse;
  return (data.results ?? [])
    .filter((r) => foldText(r.properties.pais as string | null | undefined) === foldText(pais))
    .filter((r) =>
      isHubSpotBrandWordMatch(
        { name, domain: candidateDomain },
        { name: r.properties.name, domain: r.properties.domain ?? r.properties.website },
      ),
    )
    .slice(0, SAME_BRAND_MAX_MATCHES);
}

function buildSameBrandMatch(r: HubSpotSearchResult): DuplicateMatch {
  const p = r.properties;
  const rDomain = p.domain?.toLowerCase().trim() ?? null;
  return {
    source: 'hubspot',
    status: 'possible_duplicate',
    confidence: SAME_BRAND_MATCH_CONFIDENCE,
    matchedId: r.id,
    matchedName: p.name ?? null,
    matchedDomain: rDomain,
    matchedWebsite: p.website,
    matchedTaxIdentifier: p.nit,
    reason: `Misma marca en HubSpot y mismo país, con otro dominio: "${p.name ?? r.id}"${rDomain ? ` (${rDomain})` : ''}`,
    raw: { id: r.id, domain: rDomain, name: p.name ?? null, matched_by: 'same_brand_same_country' },
  };
}

/** Hermanas por nombre: se piden más que en la búsqueda normal para no perder la ficha cliente. */
const SIBLING_NAME_SEARCH_LIMIT = 20;

function textProp(value: unknown): string | null {
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * Busca las fichas hermanas de una ficha libre y devuelve la que la bloquea, si hay.
 * Si HubSpot falla al buscarlas, la ficha queda bloqueada como «no verificada».
 */
async function findHubSpotSiblingBlock(
  token: string,
  freeMatch: DuplicateMatch,
  freeProps: Record<string, unknown>,
  matches: readonly DuplicateMatch[],
  input: DuplicateCheckInput,
  searchedDomain: string | null,
): Promise<HubSpotSiblingBlock | null> {
  const freeId = freeMatch.matchedId as string;
  const freeName = textProp(freeProps.name) ?? freeMatch.matchedName ?? null;
  const target = {
    names: [input.name, freeName],
    domain: searchedDomain ?? textProp(freeProps.domain),
  };
  // Las fichas que la búsqueda principal ya trajo se juzgan aparte (`resolveHubSpotFreeToTake`).
  const seen = new Set<string>([freeId, ...matches.map((m) => m.matchedId).filter((id): id is string => Boolean(id))]);
  const pending: Array<{ id: string; name: string | null; relation: HubSpotSiblingVerdict['relation'] }> = [];

  try {
    const names = [...new Set([input.name, freeName].filter((n): n is string => typeof n === 'string' && n.trim().length >= 3).map((n) => n.trim()))];
    for (const name of names) {
      const results = await searchByName(token, name, SIBLING_NAME_SEARCH_LIMIT);
      for (const r of results) {
        if (seen.has(r.id)) continue;
        const record = { name: r.properties.name ?? null, domain: r.properties.domain ?? null, website: r.properties.website ?? null };
        if (!isSameCompanyHubSpotRecord(record, target)) continue;
        seen.add(r.id);
        pending.push({ id: r.id, name: record.name, relation: 'same_company' });
      }
    }
    // El mismo grupo en otro país: un cliente con la misma marca bloquea a la filial.
    const groupHits: HubSpotSiblingVerdict[] = [];
    for (const name of names) {
      const brandWord = hubSpotBrandCore(name)?.split(' ')[0];
      if (!brandWord || brandWord.length < 3) continue;
      // HubSpot puede no plegar acentos («Itaú» ≠ «itau»): se busca también la palabra original.
      const original = name
        .split(/[^\p{L}\p{N}]+/u)
        .find((w) => w.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase() === brandWord);
      const words = [...new Set([brandWord, original?.toLowerCase()].filter((w): w is string => Boolean(w)))];
      const results = (await Promise.all(words.map((w) => searchClientsByBrandWord(token, w)))).flat();
      for (const r of results) {
        const sameBrand = isSameHubSpotBrand(
          { name: r.properties.name, domain: r.properties.domain ?? r.properties.website },
          { name, domain: target.domain },
        );
        if (seen.has(r.id) || !sameBrand) continue;
        seen.add(r.id);
        groupHits.push({ id: r.id, name: r.properties.name ?? null, relation: 'group_client', availability: { free: false, reason: 'customer' } });
      }
      if (groupHits.length > 0) return findBlockingHubSpotSibling(groupHits);
    }
    const parentId = textProp(freeProps.hs_parent_company_id);
    if (parentId && parentId !== freeId) pending.push({ id: parentId, name: null, relation: 'parent' });
  } catch (err) {
    console.error('[hubspot-free-pool] fichas hermanas no verificadas:', err);
    return { kind: 'unverified', id: null, name: null, relation: null };
  }

  const verdicts: HubSpotSiblingVerdict[] = [];
  for (const sibling of pending) {
    const props = await getHubSpotCompanyProperties(token, sibling.id);
    const availability = props
      ? await assessHubSpotCompanyAvailability(token, props).catch(() => null)
      : null;
    verdicts.push({ ...sibling, name: sibling.name ?? textProp(props?.name), availability });
  }
  return findBlockingHubSpotSibling(verdicts);
}


// ============================================================
// resolveHubSpotStatus
// ============================================================

export function resolveHubSpotStatus(outcome: HubSpotCheckOutcome): {
  status: import('./types').DuplicateStatus;
  confidence: number;
} {
  if (!outcome.connected) {
    return { status: 'unchecked', confidence: 0 };
  }

  if (outcome.error) {
    return { status: 'error', confidence: 0 };
  }

  const matches = outcome.matches;
  if (matches.length === 0) {
    return { status: 'new_candidate', confidence: 85 };
  }

  const exact = matches.find((m) => m.status === 'existing_in_hubspot');
  if (exact) return { status: 'existing_in_hubspot', confidence: exact.confidence };

  const possible = matches.find((m) => m.status === 'possible_duplicate');
  if (possible) return { status: 'possible_duplicate', confidence: possible.confidence };

  return { status: 'new_candidate', confidence: 80 };
}
