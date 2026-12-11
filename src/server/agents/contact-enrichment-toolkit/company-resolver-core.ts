// Agente 2A — Company Resolver Core
// Hito 17A.1 — Solo lectura. No llama Apollo ni Lusha. No escribe en HubSpot.

import { createClient as createAdminClient } from '@supabase/supabase-js';
import type { Agent2AInput, CompanyCandidate, CompanyResolutionResult } from '@/modules/contact-enrichment/types';
import type { CompanyResolverDeps, SellUpAccountMatch, HubSpotCompanyMatch } from './types';
import {
  searchHubSpotCompaniesForResolver,
  getHubSpotCompanyByIdForResolver,
} from '@/server/integrations/hubspot-company-search';
import { accountDomainContainsOrFilter } from '@/modules/accounts/account-domain-filter';

// ── Admin Supabase (service_role) ─────────────────────────────

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase service credentials not configured');
  return createAdminClient(url, key);
}

// ── Country code mapping ─────────────────────────────────────

const COUNTRY_CODE_MAP: Record<string, string> = {
  colombia: 'CO',
  'colombia ': 'CO',
  mexico: 'MX',
  méxico: 'MX',
  'méxico ': 'MX',
  chile: 'CL',
  peru: 'PE',
  perú: 'PE',
  ecuador: 'EC',
  brasil: 'BR',
  brazil: 'BR',
  panama: 'PA',
  panamá: 'PA',
  'costa rica': 'CR',
  argentina: 'AR',
  venezuela: 'VE',
  bolivia: 'BO',
  uruguay: 'UY',
  paraguay: 'PY',
  guatemala: 'GT',
  honduras: 'HN',
  'el salvador': 'SV',
  nicaragua: 'NI',
  'república dominicana': 'DO',
  'republica dominicana': 'DO',
  'dominican republic': 'DO',
  cuba: 'CU',
  'united states': 'US',
  'estados unidos': 'US',
  spain: 'ES',
  españa: 'ES',
};

/**
 * AGENT1-COUNTRY-IDENTITY-1 — nombres que el mapa no conocía: la etiqueta del
 * asistente («Rep. Dominicana», `LATAM_COUNTRIES`), el valor de `pais` en HubSpot
 * («Bolivia (Estado Plurinacional de)») y abreviaturas de Estados Unidos.
 */
const EXTRA_COUNTRY_NAMES: Record<string, string> = {
  'rep dominicana': 'DO',
  'bolivia estado plurinacional de': 'BO',
  usa: 'US',
  eeuu: 'US',
  'ee uu': 'US',
  'united states of america': 'US',
};

/** Minúsculas, sin tildes y sin puntuación: «EE. UU.» y «ee uu» comparan igual. */
function normalizeCountryKey(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const NORMALIZED_COUNTRY_CODE_MAP: ReadonlyMap<string, string> = new Map(
  [...Object.entries(COUNTRY_CODE_MAP), ...Object.entries(EXTRA_COUNTRY_NAMES)].map(
    ([name, code]) => [normalizeCountryKey(name), code],
  ),
);

export function mapCountryToCode(country: string | null | undefined): string | null {
  if (!country) return null;
  const exact = COUNTRY_CODE_MAP[country.trim().toLowerCase()];
  if (exact) return exact;
  return NORMALIZED_COUNTRY_CODE_MAP.get(normalizeCountryKey(country)) ?? null;
}

// ── Default SellUp search implementations ────────────────────

async function defaultSearchByAccountId(id: string): Promise<SellUpAccountMatch | null> {
  const admin = getAdminClient();
  const { data } = await admin
    .from('accounts')
    .select('id, name, domain, country, country_code, hubspot_company_id, owner_id, created_by')
    .eq('id', id)
    .is('archived_at', null)
    .neq('pipeline_status', 'archived')
    .single();
  return data ?? null;
}

async function defaultSearchByHubSpotId(hsId: string): Promise<SellUpAccountMatch[]> {
  const admin = getAdminClient();
  const { data } = await admin
    .from('accounts')
    .select('id, name, domain, country, country_code, hubspot_company_id, owner_id, created_by')
    .eq('hubspot_company_id', hsId)
    .is('archived_at', null)
    .neq('pipeline_status', 'archived')
    .limit(5);
  return data ?? [];
}

/** Exportada para la búsqueda puntual (LinkedIn/correo): HubSpot primero y luego SellUp. */
export async function defaultSearchByDomain(domain: string): Promise<SellUpAccountMatch[]> {
  const admin = getAdminClient();
  // Fase 2 (migración 171): el principal por contenido, como antes, o un secundario exacto.
  const filter = accountDomainContainsOrFilter(domain);
  if (!filter) return [];
  const { data } = await admin
    .from('accounts')
    .select('id, name, domain, country, country_code, hubspot_company_id, owner_id, created_by')
    .or(filter)
    .is('archived_at', null)
    .neq('pipeline_status', 'archived')
    .limit(5);
  return data ?? [];
}

export async function defaultSearchByName(name: string): Promise<SellUpAccountMatch[]> {
  const admin = getAdminClient();
  const { data } = await admin
    .from('accounts')
    .select('id, name, domain, country, country_code, hubspot_company_id, owner_id, created_by')
    .ilike('name', `%${name.trim()}%`)
    .is('archived_at', null)
    .neq('pipeline_status', 'archived')
    .limit(5);
  return data ?? [];
}

/**
 * AGENT2A-PROD-INCIDENT — «no se pudo consultar» deja de confundirse con «no hay
 * coincidencias».
 *
 * Antes devolvía `[]` en los dos casos, así que la rama `hsMatches === null` que
 * enciende `skippedHubSpot` era inalcanzable y una caída de HubSpot se le
 * presentaba a la operadora como que la empresa no existe en HubSpot. Ahora
 * `null` marca el no-resultado y el aviso que la UI ya tenía escrito vuelve a
 * salir. `[]` sigue reservado para una respuesta real sin coincidencias.
 */
/**
 * AGENT2A-PROD-INCIDENT — «no se pudo consultar» deja de confundirse con «no hay
 * coincidencias».
 *
 * `null` ⇒ HubSpot no se pudo consultar (no conectado, sin token, error o techo
 * de espera vencido). `[]` ⇒ HubSpot contestó y no hay coincidencias.
 *
 * Antes esto devolvía `[]` en los dos casos, así que la rama que enciende
 * `skippedHubSpot` era inalcanzable y una caída de HubSpot se le presentaba a la
 * operadora como que la empresa no existe en HubSpot. Con `null`, el aviso que la
 * UI ya tenía escrito vuelve a salir.
 */
export function mapHubSpotSearchResultToMatches(result: {
  companies: HubSpotCompanyMatch[];
  skipped: boolean;
  error?: string;
}): HubSpotCompanyMatch[] | null {
  if (result.skipped || result.error) return null;
  return result.companies;
}

export async function defaultSearchHubSpot(opts: {
  domain?: string;
  name?: string;
}): Promise<HubSpotCompanyMatch[] | null> {
  return mapHubSpotSearchResultToMatches(
    await searchHubSpotCompaniesForResolver({
      domain: opts.domain,
      name: opts.name,
    }),
  );
}

/**
 * AGENT2A-HUBSPOT-ID-RESOLUTION — adaptador por defecto de la lectura por ID.
 * `null` ⇒ no consultable (desconectado, sin token, error o techo vencido).
 */
export function mapHubSpotCompanyByIdResultToMatches(result: {
  company: HubSpotCompanyMatch | null;
  skipped: boolean;
  error?: string;
}): HubSpotCompanyMatch[] | null {
  if (result.skipped || result.error) return null;
  return result.company ? [result.company] : [];
}

export async function defaultGetHubSpotCompanyById(companyId: string): Promise<HubSpotCompanyMatch[] | null> {
  return mapHubSpotCompanyByIdResultToMatches(await getHubSpotCompanyByIdForResolver(companyId));
}

// ── Alcance ──────────────────────────────────────────────────

/** ¿Esta cuenta de SellUp es de alguien del alcance? `null` ⇒ sin restricción. */
export function isSellUpMatchInScope(
  match: Pick<SellUpAccountMatch, 'owner_id' | 'created_by'>,
  scopeUserIds: readonly string[] | null,
): boolean {
  if (scopeUserIds === null) return true;
  // HUBSPOT-OWNER-GUARD-1 (dueña 11-12) — haber creado la empresa ya no da acceso: sólo su
  // responsable (o alguien de tu alcance que lo sea).
  return [match.owner_id].some(
    (id) => typeof id === 'string' && id.length > 0 && scopeUserIds.includes(id),
  );
}

// ── Helpers de conversión ────────────────────────────────────

export function sellupMatchToCandidate(match: SellUpAccountMatch, confidence: number): CompanyCandidate {
  return {
    source: 'sellup',
    sellupAccountId: match.id,
    hubspotCompanyId: match.hubspot_company_id ?? undefined,
    name: match.name,
    domain: match.domain,
    country: match.country,
    countryCode: match.country_code,
    linkedinUrl: null,
    matchConfidence: confidence,
  };
}

export function hubspotMatchToCandidate(match: HubSpotCompanyMatch, confidence = 0.8): CompanyCandidate {
  const country = match.country ?? null;
  const countryCode = mapCountryToCode(country);
  return {
    source: 'hubspot',
    hubspotCompanyId: match.id,
    name: match.name ?? 'Empresa sin nombre',
    // Encontrada por un dominio secundario: los contactos se buscan con ése (el de este país).
    domain: match.matchedAdditionalDomain ?? match.domain,
    country,
    countryCode,
    linkedinUrl: null,
    matchConfidence: confidence,
  };
}

// ── Resolver principal ───────────────────────────────────────

/**
 * Resuelve qué empresa será objetivo del enriquecimiento de contactos.
 *
 * Búsqueda en orden de precisión:
 * 1. SellUp por account UUID (exacto → confianza 1.0)
 * 2. SellUp por hubspot_company_id (exacto → confianza 1.0)
 * 3. SellUp por dominio (parcial → confianza 0.9)
 * 4. SellUp por nombre (ilike → confianza 0.7)
 * 2b. HubSpot por Company ID (exacto → confianza 1.0) cuando no hay cuenta SellUp
 *     con ese hubspot_company_id — solo lectura (AGENT2A-HUBSPOT-ID-RESOLUTION)
 * 5. HubSpot (dominio o nombre) — solo lectura, no obligatorio
 *
 * Si HubSpot no está disponible, devuelve skippedHubSpot: true sin error fatal.
 */
export async function resolveCompanyForContactEnrichment(
  input: Agent2AInput,
  deps: CompanyResolverDeps = {}
): Promise<CompanyResolutionResult> {
  const {
    searchSellUpByAccountId = defaultSearchByAccountId,
    searchSellUpByHubSpotId = defaultSearchByHubSpotId,
    searchSellUpByDomain = defaultSearchByDomain,
    searchSellUpByName = defaultSearchByName,
    searchHubSpot = defaultSearchHubSpot,
    getHubSpotCompanyById = defaultGetHubSpotCompanyById,
    sellupScopeUserIds = null,
  } = deps;

  // Sólo cuentas de SellUp del alcance de quien busca (en cascada); una de otro equipo
  // no se ofrece. Con el filtro, la búsqueda sigue a HubSpot como si no estuviera.
  const inScope = (match: SellUpAccountMatch | null): match is SellUpAccountMatch =>
    match !== null && isSellUpMatchInScope(match, sellupScopeUserIds);

  const sellupCandidates: CompanyCandidate[] = [];
  let skippedHubSpot = false;
  let resolverError: string | undefined;

  // 1. Por sellupAccountId exacto
  if (input.sellupAccountId) {
    try {
      const match = await searchSellUpByAccountId(input.sellupAccountId);
      if (inScope(match)) {
        sellupCandidates.push(sellupMatchToCandidate(match, 1.0));
      }
    } catch (err) {
      resolverError = err instanceof Error ? err.message : 'Error buscando en SellUp';
    }
  }

  // 2. Por hubspotCompanyId exacto en SellUp
  if (input.hubspotCompanyId && sellupCandidates.length === 0) {
    try {
      const matches = (await searchSellUpByHubSpotId(input.hubspotCompanyId)).filter(inScope);
      for (const m of matches) {
        sellupCandidates.push(sellupMatchToCandidate(m, 1.0));
      }
    } catch (err) {
      resolverError = err instanceof Error ? err.message : 'Error buscando en SellUp';
    }
  }

  // 2b. Por Company ID exacto en HubSpot (AGENT2A-HUBSPOT-ID-RESOLUTION).
  // Antes, una búsqueda solo con el ID y sin cuenta SellUp vinculada no consultaba
  // HubSpot (no había dominio ni nombre que buscar): el wizard acababa en «manual» con
  // el número como nombre de empresa, sin dominio ni país, y los proveedores buscaban
  // contactos de una empresa llamada «52817179673». Ahora se lee la empresa por su ID y
  // el candidato llega con nombre, dominio y país reales.
  const hubspotByIdCandidates: CompanyCandidate[] = [];
  let hubspotIdLookupDone = false;
  if (input.hubspotCompanyId && sellupCandidates.length > 0) {
    // La cuenta SellUp ya está vinculada a ese ID: no hace falta preguntar a HubSpot.
    hubspotIdLookupDone = true;
  } else if (input.hubspotCompanyId) {
    try {
      const byId = await getHubSpotCompanyById(input.hubspotCompanyId);
      if (byId === null) {
        skippedHubSpot = true;
      } else {
        hubspotIdLookupDone = true;
        for (const m of byId) hubspotByIdCandidates.push(hubspotMatchToCandidate(m, 1.0));
      }
    } catch (err) {
      skippedHubSpot = true;
      if (!resolverError) {
        resolverError = err instanceof Error ? err.message : 'HubSpot no disponible';
      }
    }
  }

  // 3. Por dominio en SellUp
  if (input.companyDomain && sellupCandidates.length === 0) {
    try {
      const matches = (await searchSellUpByDomain(input.companyDomain)).filter(inScope);
      for (const m of matches) {
        sellupCandidates.push(sellupMatchToCandidate(m, 0.9));
      }
    } catch (err) {
      resolverError = err instanceof Error ? err.message : 'Error buscando en SellUp';
    }
  }

  // 4. Por nombre en SellUp
  if (input.companyName && sellupCandidates.length === 0) {
    try {
      const matches = (await searchSellUpByName(input.companyName)).filter(inScope);
      for (const m of matches) {
        sellupCandidates.push(sellupMatchToCandidate(m, 0.7));
      }
    } catch (err) {
      resolverError = err instanceof Error ? err.message : 'Error buscando en SellUp';
    }
  }

  // 5. HubSpot — opcional, solo lectura
  const hubspotCandidates: CompanyCandidate[] = [...hubspotByIdCandidates];
  if (hubspotByIdCandidates.length > 0) {
    // El ID ya identificó la empresa en HubSpot: una búsqueda adicional por
    // nombre/dominio solo añadiría ruido (y una llamada más).
  } else if (input.companyDomain || input.companyName) {
    try {
      const hsMatches = await searchHubSpot({
        domain: input.companyDomain,
        name: input.companyName,
      });

      if (hsMatches === null) {
        skippedHubSpot = true;
      } else {
        for (const m of hsMatches) {
          // Evitar duplicar si ya aparece en SellUp (mismo hubspot_company_id)
          const alreadyPresent = sellupCandidates.some(
            (c) => c.hubspotCompanyId === m.id
          );
          if (!alreadyPresent) {
            hubspotCandidates.push(hubspotMatchToCandidate(m));
          }
        }
      }
    } catch (err) {
      // HubSpot no está disponible → continúa sin romper el flujo
      skippedHubSpot = true;
      if (!resolverError) {
        resolverError = err instanceof Error ? err.message : 'HubSpot no disponible';
      }
    }
  } else if (!hubspotIdLookupDone) {
    skippedHubSpot = true;
  }

  // Deduplicar por dominio normalizado: cuando hay múltiples SellUp con mismo dominio,
  // mantener el que tenga hubspot_company_id (más completo), si hay empate el primero.
  const seenDomains = new Set<string>();
  const deduped: CompanyCandidate[] = [];
  for (const c of sellupCandidates) {
    const key = c.domain ? c.domain.toLowerCase().replace(/^www\./, '') : c.sellupAccountId ?? c.name;
    if (!seenDomains.has(key)) {
      seenDomains.add(key);
      deduped.push(c);
    } else {
      // Si este candidato tiene hubspot_company_id y el ya registrado no, reemplazar
      const existing = deduped.findIndex(
        (x) => (x.domain ? x.domain.toLowerCase().replace(/^www\./, '') : x.sellupAccountId ?? x.name) === key
      );
      if (existing >= 0 && !deduped[existing].hubspotCompanyId && c.hubspotCompanyId) {
        deduped[existing] = c;
      }
    }
  }

  const allCandidates = [...deduped, ...hubspotCandidates];

  if (allCandidates.length === 0) {
    return {
      resolved: false,
      singleMatch: false,
      candidates: [],
      skippedHubSpot,
      error: resolverError,
    };
  }

  const singleMatch = allCandidates.length === 1;
  const selected = singleMatch ? allCandidates[0] : undefined;

  return {
    resolved: true,
    singleMatch,
    candidates: allCandidates,
    selected,
    skippedHubSpot,
    error: resolverError,
  };
}
