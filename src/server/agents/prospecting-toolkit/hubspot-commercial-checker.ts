/**
 * HubSpot Commercial Checker — Hito 16AB.5
 *
 * Verificación comercial extendida contra HubSpot CRM de UBITS.
 * Solo lectura. Soporta búsqueda por NIT, dominio y nombre normalizado.
 * Clasifica el estado comercial con granularidad completa.
 *
 * Orden de búsqueda: NIT exacto → dominio exacto → nombre normalizado.
 *
 * No crea ni modifica empresas en HubSpot.
 * No escribe en Supabase.
 * Mantiene compatibilidad hacia atrás con hubspot-duplicate-checker.ts.
 */

import { createClient as createAdminClient } from '@supabase/supabase-js';
import type {
  HubspotMatchStatus,
  HubspotTrace,
  ReviewFlag,
  RecyclableStatus,
} from './structured-candidate-types';
import { normalizeCompanyName, normalizeDomain } from './normalization';
import { buildFiscalLookupNeedles } from './fiscal-identity';
import { fetchHubSpotWithRetry } from '@/server/integrations/hubspot-rate-limit';
import {
  buildHubSpotDomainFilterGroups,
  HUBSPOT_ADDITIONAL_DOMAINS_PROPERTY,
  HUBSPOT_DOMAIN_SEARCH_LIMIT,
  matchHubSpotDomain,
} from '@/server/integrations/hubspot-company-domains';
import {
  HUBSPOT_CHURN_PROPERTIES,
  HUBSPOT_CLIENT_LIFECYCLE_VALUE,
  HUBSPOT_FORECAST_LIFECYCLE_VALUE,
  readHubSpotChurn,
  type HubSpotChurnInfo,
} from '@/server/integrations/hubspot-free-company-policy';

// ─── Constants ───────────────────────────────────────────────────────────────

const VAULT_SECRET_NAME = 'sellup_integration_hubspot';
const INTEGRATION_KEY = 'hubspot';

// FEEDBACK 29-10 — nombre INTERNO real en el portal de UBITS («Identificación Fiscal
// (NIT - RFC - RUC)», ~2.800 empresas; leído de /crm/v3/properties/companies). `nit` no
// existe allí: buscar por ella daba HTTP 400 y la empresa quedaba «sin verificar».
const HUBSPOT_NIT_PROPERTY = 'identificaci_n_fiscal';

const RECYCLABLE_INACTIVITY_DAYS = 90;

const HS_COMMERCIAL_PROPERTIES = [
  'name',
  'domain',
  'website',
  HUBSPOT_NIT_PROPERTY,
  'lifecyclestage',
  'hs_lead_status',
  'hubspot_owner_id',
  'numberofemployees',
  'hs_lastmodifieddate',
  'hs_last_sales_activity_date',
  'notes_last_contacted',
  'num_associated_deals',
  'createdate',
  ...HUBSPOT_CHURN_PROPERTIES,
];

const PROSPECT_LIFECYCLE_STAGES = new Set([
  'lead',
  'subscriber',
  'marketingqualifiedlead',
  'salesqualifiedlead',
  'opportunity',
]);

// ─── Public types ─────────────────────────────────────────────────────────────

export type HubSpotCompanyCommercialStatus =
  | 'customer'
  | 'active_prospect'
  | 'recyclable_prospect'
  | 'ex_customer'
  | 'unknown'
  | 'no_match';

export type HubSpotCompanyMatchMethod =
  | 'nit'
  | 'domain'
  | 'name'
  | 'id'
  | 'none';

export type HubSpotExtendedCompanyMatch = {
  hubspotCompanyId: string;
  name: string | null;
  domain: string | null;
  nit: string | null;
  lifecycleStage: string | null;
  leadStatus: string | null;
  ownerId: string | null;
  lastMeetingDate: string | null;
  lastActivityDate: string | null;
  numberOfEmployees: number | null;
  numberOfDeals: number | null;
  /** FEEDBACK 24-11 — «Estado de la cuenta» = Churn: cuándo y por qué se fue. */
  churn?: HubSpotChurnInfo | null;
  matchMethod: HubSpotCompanyMatchMethod;
  matchConfidence: number;
  commercialStatus: HubSpotCompanyCommercialStatus;
  recyclableReason: string | null;
};

export type HubSpotCommercialCheckResult = {
  looked: boolean;
  connected: boolean;
  match: HubSpotExtendedCompanyMatch | null;
  possibleMatches: Array<{ hubspotId: string; name: string | null; confidence: number }>;
  hubspotMatchStatus: HubspotMatchStatus;
  commercialStatus: HubSpotCompanyCommercialStatus;
  recyclableStatus: RecyclableStatus | null;
  reviewFlags: ReviewFlag[];
  hubspotTrace: HubspotTrace;
  error: string | null;
};

// ─── Internal HubSpot API types ──────────────────────────────────────────────

interface HubSpotCommercialProperties {
  name: string | null;
  domain: string | null;
  website: string | null;
  identificaci_n_fiscal: string | null;
  lifecyclestage: string | null;
  hs_lead_status: string | null;
  hubspot_owner_id: string | null;
  numberofemployees: string | null;
  hs_last_sales_activity_date: string | null;
  notes_last_contacted: string | null;
  num_associated_deals: string | null;
  createdate: string | null;
  estado_de_la_cuenta?: string | null;
  fecha_ultimo_churn?: string | null;
  razon_de_churn?: string | null;
}

interface HubSpotSearchHit {
  id: string;
  properties: HubSpotCommercialProperties;
}

interface HubSpotSearchResponse {
  results: HubSpotSearchHit[];
  total: number;
}

// ─── Vault helpers (read-only) ───────────────────────────────────────────────

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase service credentials not configured');
  return createAdminClient(url, key);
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
    const { data: connection } = await admin
      .from('external_integration_connections')
      .select('connection_status')
      .eq('integration_id', integration.id)
      .eq('connection_status', 'connected')
      .single();
    return !!connection;
  } catch {
    return false;
  }
}

// ─── HubSpot search functions (read-only) ───────────────────────────────────

const HUBSPOT_SEARCH_TIMEOUT_MS = 10_000;

/**
 * AUDIT-HARDENING-1 — búsqueda con plazo y reintento ante 429. Un no-OK LANZA: antes
 * devolvía `[]` y «HubSpot falló» se leía como «la empresa no está en HubSpot» (la
 * capa estructurada la escribía como nueva). Lanzar la lleva al `catch` de
 * `checkHubSpotCompanyCommercialStatus`, que la marca `hubspot_lookup_failed`.
 */
async function postCompanySearch(token: string, body: unknown): Promise<HubSpotSearchHit[]> {
  const res = await fetchHubSpotWithRetry(
    'https://api.hubapi.com/crm/v3/objects/companies/search',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    HUBSPOT_SEARCH_TIMEOUT_MS,
  );
  if (!res.ok) throw new Error(`HubSpot respondió ${res.status} a la búsqueda de empresas`);
  const data = (await res.json()) as HubSpotSearchResponse;
  return data.results ?? [];
}

async function searchByNit(token: string, nit: string, countryCode: string | null): Promise<HubSpotSearchHit[]> {
  // Las mismas variantes que la revisión de duplicados (crudo, canónico y, en Colombia,
  // con y sin dígito de verificación): HubSpot guarda el NIT como se lo cargaron.
  const needles = buildFiscalLookupNeedles([nit], countryCode);
  const values = [...new Set([nit.trim(), ...needles.canonical, ...needles.lookupValues].filter(Boolean))].slice(0, 16);
  const body = {
    filterGroups: [{ filters: [{ propertyName: HUBSPOT_NIT_PROPERTY, operator: 'IN', values }] }],
    properties: HS_COMMERCIAL_PROPERTIES,
    limit: 3,
  };
  return postCompanySearch(token, body);
}

async function searchByDomainCommercial(
  token: string,
  domain: string
): Promise<HubSpotSearchHit[]> {
  const body = {
    // Propuesta 25-11 — principal O secundario (fusiones) en la misma llamada; con más
    // resultados porque `domain EQ` trae parecidos que se descartan después.
    filterGroups: buildHubSpotDomainFilterGroups(domain),
    properties: [...HS_COMMERCIAL_PROPERTIES, HUBSPOT_ADDITIONAL_DOMAINS_PROPERTY],
    limit: HUBSPOT_DOMAIN_SEARCH_LIMIT,
  };
  return postCompanySearch(token, body);
}

/**
 * La ficha cuyo dominio es de verdad el buscado: primero principal o secundario
 * comprobado; si ninguna lo está, la primera sin secundarios en la respuesta («unknown»).
 */
function pickHubSpotDomainHit(
  hits: HubSpotSearchHit[],
  domain: string,
): { hit: HubSpotSearchHit; kind: 'primary' | 'additional' | 'unknown' } | null {
  let fallback: { hit: HubSpotSearchHit; kind: 'unknown' } | null = null;
  for (const hit of hits) {
    const kind = matchHubSpotDomain(hit.properties as unknown as Record<string, unknown>, domain);
    if (kind === 'primary' || kind === 'additional') return { hit, kind };
    if (kind === 'unknown' && !fallback) fallback = { hit, kind };
  }
  return fallback;
}

async function searchByNameCommercial(
  token: string,
  name: string
): Promise<HubSpotSearchHit[]> {
  const body = {
    query: name.trim(),
    properties: HS_COMMERCIAL_PROPERTIES,
    limit: 5,
  };
  return postCompanySearch(token, body);
}

// ─── Mapping helpers ──────────────────────────────────────────────────────────

function parseNullableInt(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = parseInt(value, 10);
  return isNaN(parsed) ? null : parsed;
}

function mapHitToMatch(
  hit: HubSpotSearchHit,
  method: HubSpotCompanyMatchMethod,
  confidence: number
): HubSpotExtendedCompanyMatch {
  const p = hit.properties;
  return {
    hubspotCompanyId: hit.id,
    name: p.name ?? null,
    domain: p.domain ?? null,
    nit: p[HUBSPOT_NIT_PROPERTY] ?? null,
    lifecycleStage: p.lifecyclestage ?? null,
    leadStatus: p.hs_lead_status ?? null,
    ownerId: p.hubspot_owner_id ?? null,
    lastMeetingDate: null,
    lastActivityDate: p.hs_last_sales_activity_date ?? p.notes_last_contacted ?? null,
    numberOfEmployees: parseNullableInt(p.numberofemployees),
    numberOfDeals: parseNullableInt(p.num_associated_deals),
    churn: readHubSpotChurn(p as unknown as Record<string, unknown>),
    matchMethod: method,
    matchConfidence: confidence,
    commercialStatus: 'unknown',
    recyclableReason: null,
  };
}

// ─── Date helpers ─────────────────────────────────────────────────────────────

function daysSince(dateStr: string | null, now: Date): number | null {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return null;
  return Math.floor((now.getTime() - d.getTime()) / (1000 * 60 * 60 * 24));
}

// ─── classifyHubSpotCommercialMatch ──────────────────────────────────────────

/**
 * Pure classification function. No I/O, no side effects.
 * Determines commercial match status from HubSpot lifecycle and activity data.
 */
export function classifyHubSpotCommercialMatch(params: {
  company: HubSpotExtendedCompanyMatch | null;
  matchMethod: HubSpotCompanyMatchMethod;
  now?: Date;
}): {
  hubspotMatchStatus: HubspotMatchStatus;
  commercialStatus: HubSpotCompanyCommercialStatus;
  recyclableStatus: RecyclableStatus | null;
  reviewFlags: ReviewFlag[];
  reason: string;
} {
  const { company, matchMethod, now = new Date() } = params;

  if (!company) {
    return {
      hubspotMatchStatus: 'no_match',
      commercialStatus: 'no_match',
      recyclableStatus: null,
      reviewFlags: [],
      reason: 'No se encontró la empresa en HubSpot',
    };
  }

  const lifecycle = company.lifecycleStage?.toLowerCase().trim() ?? null;
  const leadStatus = company.leadStatus?.toLowerCase().trim() ?? null;

  // FEEDBACK 24-11 — el churn se marca en «Estado de la cuenta» y la etapa sigue en
  // «Cliente» (934 de 935): se mira ANTES que la etapa. «Forecast» (negocio en
  // pronóstico) sigue mandando más abajo.
  if (company.churn && lifecycle !== HUBSPOT_FORECAST_LIFECYCLE_VALUE) {
    const when = company.churn.churnedAt ? ` el ${company.churn.churnedAt}` : '';
    const why = company.churn.reason ? ` (${company.churn.reason})` : '';
    return {
      hubspotMatchStatus: 'exact_match_ex_customer',
      commercialStatus: 'ex_customer',
      recyclableStatus: 'pending_review',
      reviewFlags: ['hubspot_existing_prospect'],
      reason: `Ex cliente de UBITS: churn${when}${why}`,
    };
  }

  // FEEDBACK 17-11 — en el portal de UBITS la etapa «Cliente» es el valor interno
  // `1443029400`; `customer` es «Forecast». Antes sólo se miraba `customer`, así que un
  // cliente real caía en «posible coincidencia» y llegaba a Por revisar.
  if (lifecycle === HUBSPOT_CLIENT_LIFECYCLE_VALUE || leadStatus === 'customer') {
    return {
      hubspotMatchStatus: 'exact_match_customer',
      commercialStatus: 'customer',
      recyclableStatus: 'not_recyclable',
      reviewFlags: ['hubspot_existing_customer'],
      reason: 'Cliente en HubSpot (etapa «Cliente»)',
    };
  }

  // «Forecast»: hay un negocio en pronóstico. Nunca se recicla ni se ofrece.
  if (lifecycle === HUBSPOT_FORECAST_LIFECYCLE_VALUE) {
    return {
      hubspotMatchStatus: 'exact_match_prospect_active',
      commercialStatus: 'active_prospect',
      recyclableStatus: 'not_recyclable',
      reviewFlags: ['hubspot_existing_prospect'],
      reason: 'Negocio en pronóstico en HubSpot (etapa «Forecast»)',
    };
  }

  if (lifecycle && PROSPECT_LIFECYCLE_STAGES.has(lifecycle)) {
    const activityDays = daysSince(company.lastActivityDate, now);
    const hasDeals = (company.numberOfDeals ?? 0) > 0;

    if (hasDeals || (activityDays !== null && activityDays <= RECYCLABLE_INACTIVITY_DAYS)) {
      return {
        hubspotMatchStatus: 'exact_match_prospect_active',
        commercialStatus: 'active_prospect',
        recyclableStatus: 'not_recyclable',
        reviewFlags: ['hubspot_existing_prospect'],
        reason: `Prospecto activo (actividad: ${activityDays ?? 'N/A'} días, deals: ${company.numberOfDeals ?? 0})`,
      };
    }

    if (activityDays !== null && activityDays > RECYCLABLE_INACTIVITY_DAYS && !hasDeals) {
      return {
        hubspotMatchStatus: 'exact_match_prospect_recyclable',
        commercialStatus: 'recyclable_prospect',
        recyclableStatus: 'recyclable',
        reviewFlags: ['hubspot_existing_prospect', 'hubspot_recyclable_prospect'],
        reason: `Prospecto reciclable: última actividad hace ${activityDays} días sin deals activos`,
      };
    }

    return {
      hubspotMatchStatus: 'possible_match_requires_review',
      commercialStatus: 'recyclable_prospect',
      recyclableStatus: 'pending_review',
      reviewFlags: ['hubspot_existing_prospect', 'hubspot_recyclable_prospect'],
      reason: 'Prospecto sin datos de actividad suficientes para determinar reciclabilidad',
    };
  }

  if (matchMethod === 'name' && company.matchConfidence < 75) {
    return {
      hubspotMatchStatus: 'possible_match_requires_review',
      commercialStatus: 'unknown',
      recyclableStatus: 'pending_review',
      reviewFlags: ['possible_duplicate'],
      reason: `Match por nombre con confianza baja (${company.matchConfidence}%)`,
    };
  }

  return {
    hubspotMatchStatus: 'possible_match_requires_review',
    commercialStatus: 'unknown',
    recyclableStatus: 'pending_review',
    reviewFlags: ['possible_duplicate'],
    reason: `Match en HubSpot sin lifecycle stage reconocible (${lifecycle ?? 'null'})`,
  };
}

// ─── buildHubspotTraceFromLookup ──────────────────────────────────────────────

/**
 * Pure helper. Builds a HubspotTrace from a completed lookup.
 * Never includes raw HubSpot API payloads, tokens, or full response bodies.
 * syncAttempted is always false (sync is out of scope for this hito).
 */
export function buildHubspotTraceFromLookup(params: {
  lookupAttempted: boolean;
  matchStatus: HubspotMatchStatus;
  matchedCompanyId: string | null;
  matchedBy: 'nit' | 'domain' | 'name' | 'id' | null;
  matchedDomainKind?: 'primary' | 'additional' | 'unknown';
  possibleMatches?: Array<{ hubspotId: string; name: string | null; confidence: number }>;
  error?: string | null;
}): HubspotTrace {
  return {
    lookupAttempted: params.lookupAttempted,
    lookupAt: params.lookupAttempted ? new Date().toISOString() : null,
    matchStatus: params.matchStatus,
    matchedCompanyId: params.matchedCompanyId,
    matchedBy: params.matchedBy,
    ...(params.matchedDomainKind ? { matchedDomainKind: params.matchedDomainKind } : {}),
    possibleMatches: params.possibleMatches ?? [],
    syncAttempted: false,
    syncAt: null,
    syncStatus: null,
    syncError: params.error ? params.error.substring(0, 500) : null,
    syncedByUserId: null,
  };
}

// ─── checkHubSpotCompanyCommercialStatus ─────────────────────────────────────

/**
 * Verifica el estado comercial de una empresa en HubSpot.
 * Read-only. Orden de búsqueda: NIT → dominio → nombre.
 *
 * No crea ni modifica empresas en HubSpot.
 * No escribe en Supabase.
 * No conecta al pipeline web_ai existente.
 */
export async function checkHubSpotCompanyCommercialStatus(input: {
  name: string;
  domain?: string | null;
  taxId?: string | null;
  countryCode?: string | null;
}): Promise<HubSpotCommercialCheckResult> {
  const buildNotConnected = (error?: string): HubSpotCommercialCheckResult => ({
    looked: false,
    connected: false,
    match: null,
    possibleMatches: [],
    hubspotMatchStatus: 'not_attempted',
    commercialStatus: 'no_match',
    recyclableStatus: null,
    reviewFlags: [],
    hubspotTrace: buildHubspotTraceFromLookup({
      lookupAttempted: false,
      matchStatus: 'not_attempted',
      matchedCompanyId: null,
      matchedBy: null,
      error,
    }),
    error: error ?? null,
  });

  const connected = await isHubSpotConnected();
  if (!connected) return buildNotConnected();

  const token = await getHubSpotToken();
  if (!token) return buildNotConnected('Token HubSpot no disponible');

  try {
    let bestMatch: HubSpotExtendedCompanyMatch | null = null;
    const possibleMatches: Array<{ hubspotId: string; name: string | null; confidence: number }> = [];
    let matchedBy: HubSpotCompanyMatchMethod = 'none';
    let matchedDomainKind: 'primary' | 'additional' | 'unknown' | undefined;

    // 1. NIT exacto — máxima confianza
    const normalizedNit = input.taxId?.replace(/[\s.\-]/g, '').trim() ?? null;
    if (normalizedNit && normalizedNit.length >= 5) {
      const hits = await searchByNit(token, normalizedNit, input.countryCode ?? null);
      if (hits.length > 0) {
        bestMatch = mapHitToMatch(hits[0], 'nit', 98);
        matchedBy = 'nit';
        for (const h of hits.slice(1)) {
          possibleMatches.push({ hubspotId: h.id, name: h.properties.name ?? null, confidence: 90 });
        }
      }
    }

    // 2. Dominio exacto
    // FEEDBACK 24-11 (FIGARANTIAS) — el buscador gratuito pasa la WEB («https://figarantias.com»)
    // como dominio y HubSpot buscaba ese texto exacto: nunca coincidía. Se reduce al dominio.
    if (!bestMatch && input.domain) {
      const domain = normalizeDomain(input.domain) ?? '';
      if (domain.length > 3) {
        const hits = await searchByDomainCommercial(token, domain);
        // Sólo cuenta la ficha cuyo dominio (principal o secundario) es el buscado: antes
        // el primer resultado valía 92 aunque fuera un parecido (`otec.cl` → `otec-lista.cl`).
        // Sin los secundarios en la respuesta («unknown») vale como antes.
        const picked = pickHubSpotDomainHit(hits, domain);
        if (picked) {
          bestMatch = mapHitToMatch(picked.hit, 'domain', 92);
          matchedBy = 'domain';
          matchedDomainKind = picked.kind;
        }
      }
    }

    // 3. Nombre normalizado — fallback
    if (!bestMatch && input.name.trim().length >= 3) {
      // FEEDBACK 24-11 — «FIGARANTIAS SAS» no encontraba «FIGARANTIAS»: se busca sin el
      // sufijo legal (la puntuación de abajo compara igual, sin sufijo).
      const nameQuery = normalizeCompanyName(input.name);
      const hits = await searchByNameCommercial(token, nameQuery.length >= 3 ? nameQuery : input.name.trim());
      if (hits.length > 0) {
        const inputNorm = normalizeCompanyName(input.name);
        const scored = hits.map((h) => {
          const rNorm = normalizeCompanyName(h.properties.name ?? '');
          let conf = 50;
          if (rNorm === inputNorm) conf = 82;
          else if (rNorm.includes(inputNorm) || inputNorm.includes(rNorm)) conf = 65;
          return { hit: h, conf };
        });
        scored.sort((a, b) => b.conf - a.conf);
        bestMatch = mapHitToMatch(scored[0].hit, 'name', scored[0].conf);
        matchedBy = 'name';
        for (const { hit, conf } of scored.slice(1)) {
          possibleMatches.push({ hubspotId: hit.id, name: hit.properties.name ?? null, confidence: conf });
        }
      }
    }

    const classification = classifyHubSpotCommercialMatch({
      company: bestMatch,
      matchMethod: matchedBy,
    });

    if (bestMatch) {
      bestMatch = {
        ...bestMatch,
        commercialStatus: classification.commercialStatus,
        recyclableReason: classification.reason,
      };
    }

    const trace = buildHubspotTraceFromLookup({
      lookupAttempted: true,
      matchStatus: classification.hubspotMatchStatus,
      matchedCompanyId: bestMatch?.hubspotCompanyId ?? null,
      matchedBy: matchedBy === 'none' ? null : matchedBy,
      matchedDomainKind,
      possibleMatches,
    });

    return {
      looked: true,
      connected: true,
      match: bestMatch,
      possibleMatches,
      hubspotMatchStatus: classification.hubspotMatchStatus,
      commercialStatus: classification.commercialStatus,
      recyclableStatus: classification.recyclableStatus,
      reviewFlags: classification.reviewFlags,
      hubspotTrace: trace,
      error: null,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Error consultando HubSpot';
    return {
      looked: true,
      connected: true,
      match: null,
      possibleMatches: [],
      hubspotMatchStatus: 'hubspot_lookup_failed',
      commercialStatus: 'no_match',
      recyclableStatus: null,
      reviewFlags: [],
      hubspotTrace: buildHubspotTraceFromLookup({
        lookupAttempted: true,
        matchStatus: 'hubspot_lookup_failed',
        matchedCompanyId: null,
        matchedBy: null,
        error: msg,
      }),
      error: msg,
    };
  }
}
