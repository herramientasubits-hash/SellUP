/**
 * Agente 1 · Rescate con Claude — candidatas EN REVISIÓN sin web (puro).
 *
 * Dueña 14-12 — «Claude no puede completar el enriquecimiento de esas empresas como lo
 * haría en la búsqueda». El completado de Claude lee la web de la empresa; sin web no
 * arrancaba. Las importaciones llegan casi siempre sin web (Prod 14-12: EC 510 de 516,
 * CO 84 de 86, PE 15 de 15), así que nunca se completaban. Ahora, si una candidata en
 * revisión no tiene web, Claude primero la busca (el mismo buscador que ya usan las
 * descartadas sin dominio) y, si la encuentra y se comprueba, sigue el completado de
 * siempre. Lo que se guarda en `metadata.claude_domain_search` evita volver a pagar.
 */

import type { ClassifiableCandidateRow } from '../classification-metadata';
import { domainCarriesName, domainIsDistinctiveNameWord, type DomainFinderOutcome } from '../domain-finder';
import { evaluateExternalPlatformGate } from '../../external-platform-blocklist';
import { normalizeDomain } from '../../normalization';
import {
  CLAUDE_DOMAIN_SEARCH_EVIDENCE_KEY,
  DOMAIN_SEARCH_MAX_ATTEMPTS,
  UNVERIFIED_HINT_VERIFICATION,
  buildDomainFinderInput,
  buildDomainSearchStaysEvidence,
  type DomainSearchRow,
  type FoundWebsite,
} from './domain-search';
import { institutionWebMatchesName } from './institution-web-name-match';
import { CLAUDE_RESCUE_METADATA_KEY } from './rescue-patch';

type Metadata = Record<string, unknown>;

/** Origen de las filas que entran por «Importar prospectos» (archivo o pegado). */
export const EXTERNAL_IMPORT_SOURCE = 'external_import';

/** Marca de la búsqueda que el rescate dejó en una candidata sin web que sigue reintentable. */
const RETRYABLE_FLAG = 'retryable';

function asObject(value: unknown): Metadata | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Metadata) : null;
}

/** ¿La candidata no tiene web ni dominio? */
export function candidateLacksWebsite(row: Pick<ClassifiableCandidateRow, 'website' | 'domain'>): boolean {
  return !row.website?.trim() && !row.domain?.trim();
}

/**
 * ¿Todavía vale la pena buscarle la web? Sí si nunca se buscó, o si la última búsqueda
 * falló por algo pasajero y quedan intentos. Un «no encontrado» final no se repite.
 */
export function candidateWebsiteSearchPending(metadata: Metadata | null): boolean {
  const search = asObject(metadata?.[CLAUDE_DOMAIN_SEARCH_EVIDENCE_KEY]);
  if (!search) return true;
  if (search.found === true) return false;
  const attempts = typeof search.attempts === 'number' ? search.attempts : DOMAIN_SEARCH_MAX_ATTEMPTS;
  return search[RETRYABLE_FLAG] === true && attempts < DOMAIN_SEARCH_MAX_ATTEMPTS;
}

/**
 * Importada que Claude nunca completó (sin `claude_classification`). Las importaciones
 * no escriben `target_completeness`, así que ninguna otra regla las miraba aunque el
 * registro oficial ya hubiera medido el tamaño (EC: 382 «estimated_above_threshold»).
 */
export function isUncompletedImport(row: Pick<ClassifiableCandidateRow, 'source_primary' | 'metadata'>): boolean {
  return row.source_primary === EXTERNAL_IMPORT_SOURCE && !row.metadata?.claude_classification;
}

function readLinkedInUrl(metadata: Metadata | null): string | null {
  const direct = metadata?.linkedin_url;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const fromImport = asObject(metadata?.import)?.linkedin_url;
  return typeof fromImport === 'string' && fromImport.trim() ? fromImport.trim() : null;
}

/** La candidata con la forma que espera el buscador de web de las descartadas. */
export function candidateAsDomainSearchRow(row: ClassifiableCandidateRow): DomainSearchRow {
  const linkedinUrl = readLinkedInUrl(row.metadata);
  return {
    id: row.id,
    name: row.name ?? '',
    domain: null,
    country_code: row.country_code,
    reason_code: null,
    evidence: linkedinUrl ? { linkedin_url: linkedinUrl } : null,
    provider_identifier: row.tax_identifier ? `tax:${row.tax_identifier}` : null,
  };
}

/** Quita la marca «en proceso» del rescate y deja la que había antes de tomarla. */
export function restoreRescueMarker(metadata: Metadata | null, previous: Metadata | null): Metadata {
  const rest = Object.fromEntries(Object.entries(metadata ?? {}).filter(([key]) => key !== CLAUDE_RESCUE_METADATA_KEY));
  const before = previous?.[CLAUDE_RESCUE_METADATA_KEY];
  return before === undefined ? rest : { ...rest, [CLAUDE_RESCUE_METADATA_KEY]: before };
}

/**
 * Metadata de una candidata a la que no se le encontró web: la búsqueda queda anotada
 * (con `retryable` si fue un error pasajero) y la candidata sigue en revisión como estaba.
 */
export function buildCandidateWebsiteNotFoundMetadata(params: {
  metadata: Metadata | null;
  previous: Metadata | null;
  outcome: Extract<DomainFinderOutcome, { found: false }>;
  decidedAt: string;
}): Metadata {
  const evidence = buildDomainSearchStaysEvidence(params.metadata, { kind: 'not_found', outcome: params.outcome }, params.decidedAt);
  const retryable = asObject(evidence[CLAUDE_RESCUE_METADATA_KEY])?.decision === 'retryable';
  return {
    ...restoreRescueMarker(params.metadata, params.previous),
    [CLAUDE_DOMAIN_SEARCH_EVIDENCE_KEY]: {
      ...(asObject(evidence[CLAUDE_DOMAIN_SEARCH_EVIDENCE_KEY]) ?? {}),
      for_review_candidate: true,
      ...(retryable ? { [RETRYABLE_FLAG]: true } : {}),
    },
  };
}

const GOVERNMENT_HOST = /\.(gob|gov|mil)(\.[a-z]{2})?$/;

/**
 * Dueña 14-12 — «¿es posible mejorar lo de encontrarlas?». Prod 14-12: de 229 candidatas
 * importadas a las que Claude les propuso una web que no se pudo comprobar, 69 eran de la
 * empresa (el nombre está en el dominio); la mayoría porque la página no abrió a nuestro
 * robot (bloqueo, certificado). Igual que en el banco (`unverifiedWebsiteHint`), la web
 * propuesta se toma como PISTA sin confirmar cuando:
 *  - la página no abrió, o abrió sin confirmar la identidad; y
 *  - el dominio lleva el nombre completo («azucareravaldez.com») o ES su palabra
 *    distintiva, sola o con el país («langosmar.com» ← EXPORTADORA LANGOSMAR SA).
 *    La web de un grupo con otro nombre («tonicorp.com» ← DIPOR) no vale.
 * Nunca si redirige a otro sitio, si es de gobierno, una plataforma (redes, directorios)
 * o la web institucional de otra entidad. Después pasa igual por duplicados y por el
 * completado de Claude, que vuelve a leer la página.
 */
export function candidateClaimedWebsiteHint(
  row: DomainSearchRow,
  outcome: DomainFinderOutcome,
): FoundWebsite | null {
  if (outcome.found || !outcome.claimedUrl) return null;
  const pageDidNotOpen = outcome.reason === 'page_unreachable';
  const identityOnly = outcome.reason === 'identity_not_confirmed' || outcome.reason === 'not_in_search_results';
  if (!pageDidNotOpen && !identityOnly) return null;
  const domain = normalizeDomain(outcome.claimedUrl);
  if (!domain || GOVERNMENT_HOST.test(domain)) return null;
  if (!evaluateExternalPlatformGate(outcome.claimedUrl, row.name).allowed) return null;
  const input = buildDomainFinderInput(row, null);
  const names = [input.name, ...(input.alternateNames ?? [])].filter((name): name is string => !!name);
  if (!institutionWebMatchesName(domain, names)) return null;
  if (!domainCarriesName(domain, names) && !domainIsDistinctiveNameWord(domain, names)) return null;
  return { website: `https://${domain}`, domain, verification: UNVERIFIED_HINT_VERIFICATION };
}
