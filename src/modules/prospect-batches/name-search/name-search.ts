// A1-NAME-SEARCH — «Empresas por nombre» en Rumbo.
//
// La persona escribe una o varias empresas por su nombre (o su web). ANTES de buscar
// nada se mira si ya están en SellUp («Por revisar» o Empresas) o en HubSpot, y en qué
// país (A1-NAME-SEARCH-2, dueña 04-12): lo que ya existe no se vuelve a buscar; sólo se
// puede buscar la misma empresa en OTROS países. Lo que queda corre como una búsqueda
// más (Centro de procesos): Rumbo arma la ficha de cada una (la misma de «Competidores»)
// y entra a «Por revisar» por el MISMO camino que «Importar prospectos» (número fiscal,
// HubSpot, duplicados, «una empresa, un vendedor», enriquecimiento y rescate con Claude).
// Este módulo es puro: sin red.

import { z } from 'zod';
import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import { COMPETITOR_REFERENCE_LIMITS } from '@/modules/prospect-batches/competitor-search/competitor-reference';
import type { CompetitorReferenceCard } from '@/modules/prospect-batches/competitor-search/competitor-reference';
import type { ImportBatchInput, ImportCandidateInput } from '@/modules/prospect-batches/import-batch-schema';

/** Cuántas empresas por búsqueda: cada ficha es una llamada a Rumbo (≈ US$0,03). */
export const NAME_SEARCH_MAX_COMPANIES = 10;
/** Cuántas fichas en total (empresa × país) por búsqueda. */
export const NAME_SEARCH_MAX_LOOKUPS = 10;
/** Cuántas fichas se arman a la vez. */
export const NAME_SEARCH_CONCURRENCY = 4;
/** Costo estimado de una ficha nueva (las de los últimos 30 días no se vuelven a pagar). */
export const NAME_SEARCH_COST_PER_LOOKUP_USD = 0.03;
export const NAME_SEARCH_ORIGIN = 'rumbo_name_search';
export const NAME_SEARCH_SOURCE_LABEL = 'Búsqueda por nombre';
const BATCH_NAME_MAX_LISTED = 3;

// ── Lo escrito ────────────────────────────────────────────────────────────────

export type NameSearchParse = {
  /** Nombres limpios, sin repetidos, en el orden escrito (como mucho el tope). */
  names: string[];
  /** Cuántos se dejaron fuera por pasar el tope. */
  overflow: number;
  /** Cuántos se descartaron por demasiado cortos o largos. */
  invalid: number;
};

export function foldText(value: string): string {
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
    const key = foldText(piece);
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

// ── ¿Ya está en SellUp o en HubSpot? ─────────────────────────────────────────

/** Formas jurídicas y palabras que no distinguen a una empresa de otra. */
const NOISE_TOKENS = new Set([
  'sa', 'sas', 'saa', 'sac', 'srl', 'ltda', 'ltd', 'limitada', 'inc', 'corp', 'corporation', 'co', 'cia',
  'compania', 'company', 'de', 'cv', 'del', 'la', 'el', 'los', 'las', 'y', 'e', 'and', 'the', 'grupo', 'group',
  'holding', 'holdings', 'sociedad', 'anonima', 'spa', 'eirl', 'llc', 'gmbh', 'ag', 'bv', 'plc',
]);

const DOMAIN_LIKE = /^(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:\/.*)?$/i;

/** La web escrita («postobon.com», «https://www.alpina.com/co») como dominio, o null. */
export function typedDomain(query: string): string | null {
  const match = DOMAIN_LIKE.exec(query.trim());
  return match ? match[1].toLowerCase() : null;
}

function domainRoot(domain: string): string {
  return domain.toLowerCase().replace(/^www\./, '');
}

/** Las palabras que identifican a la empresa («Grupo Alpina S.A.S.» → «alpina»). */
export function companyNameTokens(name: string): string[] {
  return foldText(name)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0 && !NOISE_TOKENS.has(token));
}

/**
 * ¿Es la misma empresa? Mismo dominio, o el mismo nombre sin formas jurídicas, o uno
 * empieza por el otro palabra por palabra («Alpina» y «Alpina Productos Alimenticios»).
 * Un nombre de una sola palabra corta (≤ 3 letras) sólo vale si es idéntico.
 */
export function isSameCompany(
  query: string,
  record: { name: string; domain?: string | null },
): boolean {
  const domain = typedDomain(query);
  if (domain && record.domain && domainRoot(record.domain) === domainRoot(domain)) return true;
  const typed = companyNameTokens(domain ? domain.split('.')[0] : query);
  const found = companyNameTokens(record.name);
  if (typed.length === 0 || found.length === 0) return false;
  const [shorter, longer] = typed.length <= found.length ? [typed, found] : [found, typed];
  if (shorter.length === 1 && shorter[0].length <= 3) return shorter.join(' ') === longer.join(' ');
  return shorter.every((token, i) => longer[i] === token);
}

export type NameSearchKnownSource = 'sellup' | 'review' | 'hubspot';

/** Una empresa que ya existe con ese nombre. */
export type NameSearchKnownRecord = {
  source: NameSearchKnownSource;
  name: string;
  domain: string | null;
  countryCode: string | null;
  /** Quién la lleva (Empresas o HubSpot), si se sabe. */
  ownerName: string | null;
};

/** El resultado de mirar UN nombre en SellUp y HubSpot. */
export type NameSearchCheck = {
  query: string;
  known: NameSearchKnownRecord[];
  /** Países donde ya está: ahí no se vuelve a buscar. */
  takenCountryCodes: string[];
  /** Ya está y no se sabe en qué país: no se puede buscar en ninguno. */
  takenEverywhere: boolean;
  /** HubSpot no respondió: no se pudo mirar allí. */
  hubspotUnavailable: boolean;
};

const LATAM_CODES = new Set(LATAM_COUNTRIES.map((c) => c.code));

/** El país por la terminación del dominio («alpina.com.co» → CO), o null. */
export function countryCodeFromDomain(domain: string | null): string | null {
  if (!domain) return null;
  const tld = domain.toLowerCase().split('.').pop() ?? '';
  const code = tld.toUpperCase();
  return tld.length === 2 && LATAM_CODES.has(code) ? code : null;
}

/** Junta lo encontrado de un nombre: dónde está y en qué países ya no se puede buscar. */
export function summarizeNameSearchCheck(
  query: string,
  candidates: readonly NameSearchKnownRecord[],
  hubspotUnavailable: boolean,
): NameSearchCheck {
  const known = candidates.filter((record) => isSameCompany(query, record));
  const taken = new Set<string>();
  let takenEverywhere = false;
  for (const record of known) {
    const code = record.countryCode && LATAM_CODES.has(record.countryCode) ? record.countryCode : countryCodeFromDomain(record.domain);
    if (code) taken.add(code);
    else takenEverywhere = true;
  }
  return {
    query,
    known,
    takenCountryCodes: LATAM_COUNTRIES.map((c) => c.code).filter((code) => taken.has(code)),
    takenEverywhere,
    hubspotUnavailable,
  };
}

const SOURCE_LABEL: Record<NameSearchKnownSource, string> = {
  sellup: 'en Empresas de SellUp',
  review: 'en «Por revisar»',
  hubspot: 'en HubSpot',
};

function countryLabel(code: string | null): string | null {
  return code ? (LATAM_COUNTRIES.find((c) => c.code === code)?.name ?? null) : null;
}

/** «Ya está en HubSpot (Colombia, la lleva Ana) y en «Por revisar» (Colombia).» */
export function describeKnownRecords(check: NameSearchCheck): string {
  if (check.known.length === 0) {
    return check.hubspotUnavailable
      ? 'No está en SellUp; HubSpot no respondió, así que no pude mirar allí.'
      : 'No está en SellUp ni en HubSpot.';
  }
  const parts = check.known.slice(0, 4).map((record) => {
    const details = [countryLabel(record.countryCode) ?? 'sin país', record.ownerName ? `la lleva ${record.ownerName}` : null]
      .filter(Boolean)
      .join(', ');
    return `${SOURCE_LABEL[record.source]} como «${record.name}» (${details})`;
  });
  return `Ya está ${parts.join('; ')}.`;
}

// ── La corrida ────────────────────────────────────────────────────────────────

const countryCodeSchema = z.string().regex(/^[A-Z]{2}$/).refine((code) => LATAM_CODES.has(code));

/**
 * Una empresa de la corrida. `countryCodes` vacío = Rumbo decide su país (no estaba en
 * ningún lado); con países = la misma empresa en esos países (ya estaba en otro).
 */
export const nameSearchCompanySchema = z.object({
  query: z.string().trim().min(2).max(COMPETITOR_REFERENCE_LIMITS.nameMaxChars),
  countryCodes: z.array(countryCodeSchema).max(LATAM_COUNTRIES.length).default([]),
});

export const nameSearchRunRequestSchema = z
  .object({
    searchMode: z.literal('name_search'),
    clientRequestId: z.string().uuid(),
    companies: z.array(nameSearchCompanySchema).min(1).max(NAME_SEARCH_MAX_COMPANIES),
  })
  .refine((request) => planNameSearchLookups(request.companies).length <= NAME_SEARCH_MAX_LOOKUPS, {
    message: `Máximo ${NAME_SEARCH_MAX_LOOKUPS} búsquedas (empresa × país) a la vez.`,
  });

export type NameSearchCompany = z.infer<typeof nameSearchCompanySchema>;
export type NameSearchRunRequest = z.infer<typeof nameSearchRunRequestSchema>;

/** Lo que se pide a Rumbo: una ficha por empresa, o una por empresa y país. */
export type NameSearchLookup = { query: string; countryCode: string | null };

export function planNameSearchLookups(companies: ReadonlyArray<{ query: string; countryCodes?: readonly string[] }>): NameSearchLookup[] {
  return companies.flatMap((company): NameSearchLookup[] =>
    company.countryCodes && company.countryCodes.length > 0
      ? company.countryCodes.map((countryCode) => ({ query: company.query, countryCode }))
      : [{ query: company.query, countryCode: null }],
  );
}

/** El texto que se le da a Rumbo: en otro país, «Alpina en Ecuador». */
export function lookupQueryText(lookup: NameSearchLookup): string {
  const country = countryLabel(lookup.countryCode);
  return country ? `${lookup.query} en ${country}` : lookup.query;
}

/** Una ficha encontrada, con el país en el que se pidió. */
export type NameSearchFound = { lookup: NameSearchLookup; card: CompetitorReferenceCard };

function toCandidate(found: NameSearchFound, industries: ReadonlyArray<{ id: string; name: string }>): ImportCandidateInput {
  const { card, lookup } = found;
  // En otro país manda el país pedido: es su operación allí.
  const rawCountry = lookup.countryCode ?? card.countryCode;
  const countryCode = rawCountry && LATAM_CODES.has(rawCountry) ? rawCountry : undefined;
  const industryName = card.industryId ? industries.find((i) => i.id === card.industryId)?.name : undefined;
  return {
    company_name: card.name,
    ...(countryCode ? { country_code: countryCode, country: countryLabel(countryCode) ?? undefined } : {}),
    ...(card.domain ? { website: card.domain } : {}),
    ...(card.industryId && industryName ? { industry_id: card.industryId, industry: industryName } : {}),
    ...(card.description ? { description: card.description } : {}),
    source_evidence: `Rumbo la identificó a partir de «${lookupQueryText(lookup)}».`,
  } as ImportCandidateInput;
}

/** El cuerpo de `create-import-batch` con las fichas encontradas. Sin columnas: no hubo archivo. */
export function buildNameSearchImportBody(
  found: readonly NameSearchFound[],
  industries: ReadonlyArray<{ id: string; name: string }>,
  clientRequestId: string,
): ImportBatchInput {
  const candidates = found.map((item) => toCandidate(item, industries));
  return {
    import_type: 'name_search',
    client_request_id: clientRequestId,
    candidates,
    recognized_columns: [],
    unrecognized_columns: [],
    total_rows: candidates.length,
    valid_rows: candidates.length,
    invalid_rows: 0,
    warning_rows: 0,
  };
}
