// Agente 2A — Apollo Organization Resolver
// Hito 17A.8A — Resuelve el organization_id de Apollo para una empresa ANTES de
// buscar personas. Evita depender de q_organization_domains (poco fiable para
// empresas grandes como Siesa o Bancolombia) usando organization_ids en su lugar.
//
// Flujo:
//  A. Busca la organización por dominio: mixed_companies/search con q_organization_domains_list
//     (el filtro documentado; hasta el 20-10 se mandaba `q_organization_domains`, que Apollo no
//     reconoce, y casi todo terminaba resuelto por nombre — a veces en una ficha equivocada).
//  B. Si no encuentra → busca por nombre: q_organization_name.
//  C. Elige el mejor candidato por puntuación (dominio ≅ empresa + nombre ≅ nombre + país).
//  D. Devuelve organization_id cuando existe.
//
// Propuesta 01-12 (todos los dominios y LinkedIn):
//  A. Manda TODOS los dominios de la empresa en una sola llamada (q_organization_domains_list
//     acepta hasta 1.000). Si se resuelven varias organizaciones (filiales por país), se queda
//     con TODAS las que coincidan exactamente por alguno de los dominios (`organizationIds`).
//  A2. Si no hay ninguna y la empresa tiene LinkedIn, prueba Organization Enrichment con
//     `domain` + `linkedin_url` (un crédito) antes de buscar por nombre.
//  B. Por nombre: sin dominio ni LinkedIn, la industria de la cuenta sirve para preferir la
//     organización de la misma industria (descarta homónimos).
//
// Sin efectos secundarios: no escribe en DB, no llama a people_search.
// Inyectable para tests.

import {
  type ApolloOrganization,
  type SearchOrganizationsParams,
  type ApolloSearchResult,
} from '@/server/integrations/apollo-client';
import { searchApolloOrganizationsForPeople } from './apollo-org-search-for-people.server';
import { buildCompanySearchNameVariants } from './company-search-name-variants';
import { normalizeDomain } from './company-consistency-checker';

// ── Tipos ──────────────────────────────────────────────────────

export type ApolloOrgResolutionStatus =
  | 'found_by_domain'
  | 'found_by_linkedin'
  | 'found_by_name'
  | 'not_found'
  | 'error';

export interface ApolloOrgResolutionDiagnostics {
  domain_query_results: number;
  name_query_results: number;
  selected_organization_id: string | null;
  selected_organization_name: string | null;
  selected_organization_domain: string | null;
  /** Propuesta 01-12 — cuántos dominios se mandaron en la búsqueda por dominio. */
  domains_sent?: number;
  /** Llamadas a Organization Enrichment (cada una cuesta un crédito). */
  enrichment_calls?: number;
}

export interface ApolloOrgResolutionResult {
  organizationId: string | null;
  organizationName: string | null;
  organizationDomain: string | null;
  resolutionStatus: ApolloOrgResolutionStatus;
  resolutionMethod: 'domain' | 'linkedin' | 'name' | null;
  /** Todas las organizaciones que coinciden EXACTAMENTE por alguno de los dominios (filiales). */
  organizationIds?: string[];
  candidatesCount: number;
  diagnostics: ApolloOrgResolutionDiagnostics;
  error?: string;
}

export interface ApolloOrgResolverDeps {
  searchOrganizations?: (
    params: SearchOrganizationsParams,
  ) => Promise<ApolloSearchResult<ApolloOrganization>>;
  /** Organization Enrichment (domain + linkedin_url). Sin él, el paso A2 no corre. */
  enrichOrganization?: (params: {
    domain: string;
    linkedinUrl: string;
    name?: string;
  }) => Promise<{ success: boolean; data?: ApolloOrganization | null }>;
}

export interface ApolloOrgResolverOptions {
  /** Página de empresa en LinkedIn (para el paso A2). */
  linkedinUrl?: string | null;
  /** Industria de la cuenta: sólo se usa al buscar por nombre sin dominio ni LinkedIn. */
  industry?: string | null;
}

/** Dominios de una organización de Apollo (primary, all_domains y website). */
export function apolloOrganizationDomains(org: ApolloOrganization): string[] {
  const out = new Set<string>();
  for (const value of [org.primary_domain, ...(org.all_domains ?? []), org.website_url]) {
    const domain = normalizeDomain(value ?? null);
    if (domain) out.add(domain);
  }
  return [...out];
}

/** ¿La organización coincide EXACTAMENTE por alguno de los dominios de la empresa? */
export function organizationMatchesAnyDomain(org: ApolloOrganization, domains: readonly string[]): boolean {
  if (domains.length === 0) return false;
  return apolloOrganizationDomains(org).some((d) => domains.includes(d));
}

function industryKey(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Misma industria (contiene o está contenida, sin tildes ni mayúsculas). */
export function sameIndustry(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = industryKey(a);
  const y = industryKey(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
}

function toDomainList(value: string | readonly (string | null | undefined)[] | null | undefined): string[] {
  const list = Array.isArray(value) ? value : [value as string | null | undefined];
  const out: string[] = [];
  for (const raw of list) {
    const domain = normalizeDomain(raw ?? null);
    if (domain && !out.includes(domain)) out.push(domain);
  }
  return out;
}

// ── Scoring ────────────────────────────────────────────────────

/**
 * Puntúa un candidato de organización Apollo contra los criterios de búsqueda.
 * Criterios (mayor puntaje = mejor match):
 *  +3 dominio de website_url coincide con el dominio buscado
 *  +3 nombre exacto (case-insensitive)
 *  +1 nombre contiene/está contenido en el nombre buscado (parcial)
 *  +0.5 la organización tiene algún país registrado
 */
function scoreOrganizationCandidate(
  org: ApolloOrganization,
  queryDomain: string | null,
  queryName: string,
): number {
  let score = 0;

  if (queryDomain && org.website_url) {
    const orgDomain = org.website_url
      .toLowerCase()
      .replace(/^https?:\/\/(www\.)?/, '')
      .split('/')[0]
      .trim();
    const normalizedQuery = queryDomain.toLowerCase().replace(/^www\./, '').trim();
    if (orgDomain === normalizedQuery || orgDomain.endsWith(`.${normalizedQuery}`) || normalizedQuery.endsWith(`.${orgDomain}`)) {
      score += 3;
    } else if (orgDomain.includes(normalizedQuery) || normalizedQuery.includes(orgDomain)) {
      score += 1;
    }
  }

  if (org.name) {
    const orgNameNorm = org.name.toLowerCase().trim();
    const queryNameNorm = queryName.toLowerCase().trim();
    if (orgNameNorm === queryNameNorm) {
      score += 3;
    } else if (orgNameNorm.includes(queryNameNorm) || queryNameNorm.includes(orgNameNorm)) {
      score += 1;
    }
  }

  if (org.country) {
    score += 0.5;
  }

  return score;
}

function pickBestCandidate(
  candidates: ApolloOrganization[],
  queryDomain: string | null,
  queryName: string,
): ApolloOrganization {
  return [...candidates].sort(
    (a, b) =>
      scoreOrganizationCandidate(b, queryDomain, queryName) -
      scoreOrganizationCandidate(a, queryDomain, queryName),
  )[0];
}

function pickBestCandidateForDomains(
  candidates: ApolloOrganization[],
  domains: readonly string[],
  queryName: string,
): ApolloOrganization {
  const score = (org: ApolloOrganization) => {
    const orgDomains = apolloOrganizationDomains(org);
    // El principal de la empresa pesa más que un secundario.
    const index = domains.findIndex((d) => orgDomains.includes(d));
    const domainScore = index === 0 ? 4 : index > 0 ? 3 : 0;
    return domainScore + scoreOrganizationCandidate(org, null, queryName);
  };
  return [...candidates].sort((a, b) => score(b) - score(a))[0];
}

// ── Resolver principal ─────────────────────────────────────────

const ORG_SEARCH_PER_PAGE = 5;

/**
 * Resuelve el organization_id de Apollo para una empresa dada.
 *
 * Paso A: busca por dominio (q_organization_domains_list).
 * Paso B: si no encuentra → busca por nombre (q_organization_name).
 * Devuelve el mejor candidato o status='not_found'.
 */
export async function resolveApolloOrganization(
  domain: string | readonly (string | null | undefined)[] | null | undefined,
  name: string,
  deps: ApolloOrgResolverDeps = {},
  options: ApolloOrgResolverOptions = {},
): Promise<ApolloOrgResolutionResult> {
  // AGENT2-APOLLO-ACCOUNTS-VS-ORGANIZATIONS-1 — empresas reales primero; una cuenta del espacio
  // sólo cuenta a través de su organization_id (nunca su propio id).
  const { searchOrganizations = searchApolloOrganizationsForPeople } = deps;
  let domainRawEntries = 0;

  const emptyDiagnostics: ApolloOrgResolutionDiagnostics = {
    domain_query_results: 0,
    name_query_results: 0,
    selected_organization_id: null,
    selected_organization_name: null,
    selected_organization_domain: null,
  };

  const domains = toDomainList(domain);
  const normalizedDomain = domains[0] ?? null;
  const normalizedName = name?.trim() || '';
  const linkedinUrl = options.linkedinUrl?.trim() || null;
  let enrichmentCalls = 0;

  if (!normalizedDomain && !normalizedName) {
    return {
      organizationId: null,
      organizationName: null,
      organizationDomain: null,
      resolutionStatus: 'not_found',
      resolutionMethod: null,
      candidatesCount: 0,
      diagnostics: emptyDiagnostics,
    };
  }

  // Paso A: búsqueda por dominio
  if (normalizedDomain) {
    let domainResult: ApolloSearchResult<ApolloOrganization>;
    try {
      domainResult = await searchOrganizations({
        q_organization_domains_list: domains,
        // Con varios dominios puede haber una organización por filial: se piden más por página.
        per_page: Math.min(25, Math.max(ORG_SEARCH_PER_PAGE, domains.length * 2)),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        organizationId: null,
        organizationName: null,
        organizationDomain: null,
        resolutionStatus: 'error',
        resolutionMethod: null,
        candidatesCount: 0,
        diagnostics: emptyDiagnostics,
        error: `Error en resolución por dominio: ${msg}`,
      };
    }

    domainRawEntries = rawEntriesOf(domainResult);
    if (domainResult.success && domainResult.data && domainResult.data.length > 0) {
      const candidates = domainResult.data;
      // Con varios dominios: la mejor puntuación entre todos ellos.
      const exact = candidates.filter((org) => organizationMatchesAnyDomain(org, domains));
      const best = exact.length > 0
        ? pickBestCandidateForDomains(exact, domains, normalizedName)
        : pickBestCandidate(candidates, normalizedDomain, normalizedName);
      const organizationIds = exact.length > 0
        ? [best.id, ...exact.map((org) => org.id).filter((id) => id && id !== best.id)]
        : [best.id];
      return {
        organizationId: best.id,
        organizationName: best.name,
        organizationDomain: best.website_url,
        resolutionStatus: 'found_by_domain',
        resolutionMethod: 'domain',
        organizationIds: [...new Set(organizationIds)],
        candidatesCount: candidates.length,
        diagnostics: {
          domain_query_results: Math.max(candidates.length, domainRawEntries),
          name_query_results: 0,
          selected_organization_id: best.id,
          selected_organization_name: best.name,
          selected_organization_domain: best.website_url,
          domains_sent: domains.length,
          enrichment_calls: 0,
        },
      };
    }

    // Paso A2: Organization Enrichment con domain + linkedin_url (mismo crédito) antes del nombre.
    if (linkedinUrl && deps.enrichOrganization) {
      enrichmentCalls += 1;
      try {
        const enriched = await deps.enrichOrganization({
          domain: normalizedDomain,
          linkedinUrl,
          ...(normalizedName ? { name: normalizedName } : {}),
        });
        const org = enriched.success ? enriched.data ?? null : null;
        if (org?.id) {
          return {
            organizationId: org.id,
            organizationName: org.name,
            organizationDomain: org.website_url,
            resolutionStatus: 'found_by_linkedin',
            resolutionMethod: 'linkedin',
            organizationIds: [org.id],
            candidatesCount: 1,
            diagnostics: {
              domain_query_results: domainRawEntries,
              name_query_results: 0,
              selected_organization_id: org.id,
              selected_organization_name: org.name,
              selected_organization_domain: org.website_url,
              domains_sent: domains.length,
              enrichment_calls: enrichmentCalls,
            },
          };
        }
      } catch {
        // Best-effort: si falla, se sigue por nombre como siempre.
      }
    }
  }

  // Paso B: búsqueda por nombre (si no encontró por dominio o no había dominio)
  if (!normalizedName) {
    return {
      organizationId: null,
      organizationName: null,
      organizationDomain: null,
      resolutionStatus: 'not_found',
      resolutionMethod: null,
      candidatesCount: 0,
      diagnostics: { ...emptyDiagnostics, domain_query_results: domainRawEntries, domains_sent: domains.length, enrichment_calls: enrichmentCalls },
    };
  }

  // Sin dominio el nombre crudo suele fallar («Merck Sharp  Dohme Colombia SAS» → 0): se prueban
  // variantes (espacios normalizados → sin forma legal → sin país) y se para en la primera que
  // encuentra la ficha. Cada variante es una búsqueda de Apollo, por eso son como mucho tres.
  const nameVariants = buildCompanySearchNameVariants(normalizedName);
  let nameRawEntries = 0;
  for (const variant of nameVariants) {
    let nameResult: ApolloSearchResult<ApolloOrganization>;
    try {
      nameResult = await searchOrganizations({
        q_organization_name: variant,
        per_page: ORG_SEARCH_PER_PAGE,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        organizationId: null,
        organizationName: null,
        organizationDomain: null,
        resolutionStatus: 'error',
        resolutionMethod: null,
        candidatesCount: 0,
        diagnostics: emptyDiagnostics,
        error: `Error en resolución por nombre: ${msg}`,
      };
    }

    nameRawEntries += rawEntriesOf(nameResult);
    if (nameResult.success && nameResult.data && nameResult.data.length > 0) {
      // Sin dominio ni LinkedIn, la industria de la cuenta descarta homónimos de otra industria.
      // Si ninguna organización trae la misma industria, se sigue como siempre (no se vacía).
      const industry = !normalizedDomain && !linkedinUrl ? options.industry?.trim() || null : null;
      const sameIndustryCandidates = industry
        ? nameResult.data.filter((org) => sameIndustry(org.industry, industry))
        : [];
      const candidates = sameIndustryCandidates.length > 0 ? sameIndustryCandidates : nameResult.data;
      const best = pickBestCandidate(candidates, normalizedDomain, variant);
      return {
        organizationId: best.id,
        organizationName: best.name,
        organizationDomain: best.website_url,
        resolutionStatus: 'found_by_name',
        resolutionMethod: 'name',
        candidatesCount: candidates.length,
        diagnostics: {
          domain_query_results: domainRawEntries,
          name_query_results: Math.max(candidates.length, nameRawEntries),
          selected_organization_id: best.id,
          selected_organization_name: best.name,
          selected_organization_domain: best.website_url,
          domains_sent: domains.length,
          enrichment_calls: enrichmentCalls,
        },
      };
    }
  }

  return {
    organizationId: null,
    organizationName: null,
    organizationDomain: null,
    resolutionStatus: 'not_found',
    resolutionMethod: null,
    candidatesCount: 0,
    // Una página con sólo cuentas sin empresa cobra igual: el conteo crudo lo refleja.
    diagnostics: {
      ...emptyDiagnostics,
      domain_query_results: domainRawEntries,
      name_query_results: nameRawEntries,
      domains_sent: domains.length,
      enrichment_calls: enrichmentCalls,
    },
  };
}

/** Entradas crudas de la página si la búsqueda las informa; si no, lo que devolvió. */
function rawEntriesOf(result: ApolloSearchResult<ApolloOrganization>): number {
  const raw = (result as { rawEntries?: unknown }).rawEntries;
  return typeof raw === 'number' ? raw : (result.data?.length ?? 0);
}
