// A1-NAME-SEARCH-1 — «Empresas por nombre» en Rumbo.
//
// La persona escribe una o varias empresas por su nombre (o su web). Rumbo arma la
// ficha de cada una (la MISMA de «Competidores»: web, país, industria y qué hace), la
// persona confirma cuáles son, y entran a «Por revisar» por el MISMO camino que
// «Importar prospectos»: número fiscal, HubSpot, duplicados, «una empresa, un
// vendedor», enriquecimiento y rescate con Claude. Este módulo es puro: sin red.

import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import { COMPETITOR_REFERENCE_LIMITS } from '@/modules/prospect-batches/competitor-search/competitor-reference';
import type { CompetitorReferenceCard } from '@/modules/prospect-batches/competitor-search/competitor-reference';
import type { ImportBatchInput, ImportCandidateInput } from '@/modules/prospect-batches/import-batch-schema';

/** Cuántas empresas por búsqueda: cada ficha es una llamada a Rumbo (≈ US$0,03). */
export const NAME_SEARCH_MAX_COMPANIES = 10;
/** Cuántas fichas se arman a la vez. */
export const NAME_SEARCH_CONCURRENCY = 3;
export const NAME_SEARCH_ORIGIN = 'rumbo_name_search';
export const NAME_SEARCH_SOURCE_LABEL = 'Búsqueda por nombre';
const BATCH_NAME_MAX_LISTED = 3;

export type NameSearchParse = {
  /** Nombres limpios, sin repetidos, en el orden escrito (como mucho el tope). */
  names: string[];
  /** Cuántos se dejaron fuera por pasar el tope. */
  overflow: number;
  /** Cuántos se descartaron por demasiado cortos o largos. */
  invalid: number;
};

function fold(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Lee lo escrito: una empresa por línea, o varias en una línea separadas por coma o
 * punto y coma. Viñetas y numeración al inicio («1.», «-», «•») se quitan.
 */
export function parseNameSearchInput(text: string): NameSearchParse {
  const pieces = text
    .split(/[\r\n;,]+/)
    .map((piece) => piece.replace(/^\s*(?:[-*•·]|\d{1,2}[.)])\s*/, '').replace(/\s+/g, ' ').trim())
    .filter((piece) => piece.length > 0);

  const seen = new Set<string>();
  const unique: string[] = [];
  let invalid = 0;
  for (const piece of pieces) {
    if (piece.length < 2 || piece.length > COMPETITOR_REFERENCE_LIMITS.nameMaxChars) {
      invalid += 1;
      continue;
    }
    const key = fold(piece);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(piece);
  }
  return {
    names: unique.slice(0, NAME_SEARCH_MAX_COMPANIES),
    overflow: Math.max(0, unique.length - NAME_SEARCH_MAX_COMPANIES),
    invalid,
  };
}

/** «Búsqueda por nombre · Alpina, Postobón y 3 más · 04 dic 2026». */
export function buildNameSearchBatchName(names: readonly string[], dateLabel: string): string {
  const listed = names.slice(0, BATCH_NAME_MAX_LISTED);
  const rest = names.length - listed.length;
  const list = rest > 0 ? `${listed.join(', ')} y ${rest} más` : listed.join(', ');
  return list ? `${NAME_SEARCH_SOURCE_LABEL} · ${list} · ${dateLabel}` : `${NAME_SEARCH_SOURCE_LABEL} · ${dateLabel}`;
}

/** Una empresa encontrada, lista para confirmar. */
export type NameSearchMatch = {
  /** Lo que escribió la persona. */
  query: string;
  card: CompetitorReferenceCard;
  /** Industria elegida a mano cuando la ficha no trajo una del catálogo. */
  industryId: string | null;
};

/** Le falta algo para poder entrar: hoy sólo la industria del catálogo. */
export function nameSearchMatchMissingIndustry(match: NameSearchMatch): boolean {
  return (match.industryId ?? match.card.industryId) === null;
}

function countryName(code: string | null): string | undefined {
  if (!code) return undefined;
  return LATAM_COUNTRIES.find((c) => c.code === code)?.name;
}

function toCandidate(match: NameSearchMatch, industries: ReadonlyArray<{ id: string; name: string }>): ImportCandidateInput {
  const { card } = match;
  const industryId = match.industryId ?? card.industryId;
  const countryCode = card.countryCode && LATAM_COUNTRIES.some((c) => c.code === card.countryCode) ? card.countryCode : undefined;
  return {
    company_name: card.name,
    ...(countryCode ? { country_code: countryCode, country: countryName(countryCode) } : {}),
    ...(card.domain ? { website: card.domain } : {}),
    ...(industryId
      ? { industry_id: industryId, industry: industries.find((i) => i.id === industryId)?.name }
      : {}),
    ...(card.description ? { description: card.description } : {}),
    source_evidence: `Rumbo la identificó a partir de «${match.query}».`,
  } as ImportCandidateInput;
}

/**
 * El cuerpo de `create-import-batch` con las empresas confirmadas. Sin columnas: no
 * hubo archivo. Todas son válidas porque cada una ya tiene nombre e industria.
 */
export function buildNameSearchImportBody(
  matches: readonly NameSearchMatch[],
  industries: ReadonlyArray<{ id: string; name: string }>,
): ImportBatchInput {
  const candidates = matches.map((match) => toCandidate(match, industries));
  return {
    import_type: 'name_search',
    candidates,
    recognized_columns: [],
    unrecognized_columns: [],
    total_rows: candidates.length,
    valid_rows: candidates.length,
    invalid_rows: 0,
    warning_rows: 0,
  };
}
