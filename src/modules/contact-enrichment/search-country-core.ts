/**
 * En qué país se buscan los contactos (feedback Sarach Velasco 28-12, caso Gensler).
 *
 * La búsqueda filtraba siempre por el país de la ficha: una multinacional con sede en Estados
 * Unidos sólo traía gente de allá aunque el equipo atienda México. Ahora se eligen al buscar,
 * uno o varios, con el de la ficha ya marcado. Viven SÓLO en la búsqueda: nunca se escriben en
 * la ficha de la empresa. Puro, sin red ni base de datos.
 */
import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';

/** Misma cantidad que «Buscar empresas» con varios países. */
export const MAX_SEARCH_COUNTRIES = 3;

/** Con varias empresas a la vez: «El país de cada empresa» (cuenta como una de las elegidas). */
export const EACH_COMPANY_COUNTRY = 'COMPANY';

export interface SearchCountryOption {
  code: string;
  name: string;
}

export const SEARCH_COUNTRY_INVALID_COPY = 'Ese país no está en la lista. Elige otro e intenta de nuevo.';
export const SEARCH_COUNTRY_NEEDS_ACCOUNT_COPY =
  'No pudimos preparar la empresa en SellUp para buscar en otro país. Intenta de nuevo en un momento.';

function cleanCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

/** Lo que viene marcado: el país que la empresa tiene en SellUp o HubSpot. */
export function companySearchCountryCodes(companyCountryCode: string | null | undefined): string[] {
  const company = cleanCode(companyCountryCode);
  return company ? [company] : [];
}

/** La lista de países, con el de la empresa primero para que se vea marcado. */
export function searchCountryOptions(
  companyCountryCode: string | null | undefined,
  companyCountryName: string | null | undefined,
): SearchCountryOption[] {
  const company = cleanCode(companyCountryCode);
  if (!company) return [...LATAM_COUNTRIES];
  const known = LATAM_COUNTRIES.find((country) => country.code === company);
  return [
    known ?? { code: company, name: companyCountryName?.trim() || company },
    ...LATAM_COUNTRIES.filter((country) => country.code !== company),
  ];
}

/** «México», «México y Colombia», «México, Colombia y Perú»; `null` sin países. */
export function searchCountryNames(codes: readonly string[]): string | null {
  const names = codes
    .map((value) => cleanCode(value))
    .filter((code): code is string => code !== null)
    .map((code) => LATAM_COUNTRIES.find((country) => country.code === code)?.name ?? code);
  if (names.length < 2) return names[0] ?? null;
  return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
}

/** La lista que llega del navegador: sin lista, `[]`; con algo que no es un país o de más, `null`. */
export function parseSearchCountryCodes(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const codes = value.map((item) => cleanCode(item));
  if (codes.some((code) => code === null)) return null;
  const unique = [...new Set(codes as string[])];
  return unique.length <= MAX_SEARCH_COUNTRIES ? unique : null;
}

/**
 * Lo elegido para VARIAS empresas: países de la lista y/o «El país de cada empresa». Sin nada, el
 * de cada empresa. `null` si trae algo que no es un país de la lista o más de los permitidos.
 */
export function parseGroupSearchCountries(value: unknown): string[] | null {
  if (value === undefined || value === null) return [EACH_COMPANY_COUNTRY];
  if (!Array.isArray(value)) return null;
  const includesOwn = value.includes(EACH_COMPANY_COUNTRY);
  const codes = parseSearchCountryCodes(value.filter((item) => item !== EACH_COMPANY_COUNTRY));
  if (!codes || !codes.every((code) => LATAM_COUNTRIES.some((country) => country.code === code))) return null;
  const all = includesOwn ? [EACH_COMPANY_COUNTRY, ...codes] : codes;
  if (all.length === 0) return [EACH_COMPANY_COUNTRY];
  return all.length <= MAX_SEARCH_COUNTRIES ? all : null;
}

/** Los países en que se busca UNA de esas empresas: «El país de cada empresa» pasa a ser el suyo. */
export function searchCountryCodesForCompany(
  groupSelection: readonly string[],
  companyCountryCode: string | null | undefined,
): string[] {
  const codes = groupSelection.flatMap((value) =>
    value === EACH_COMPANY_COUNTRY ? companySearchCountryCodes(companyCountryCode) : [value],
  );
  return [...new Set(codes)];
}

/** «el país de cada empresa», «México», «el país de cada empresa, México y Perú». */
export function groupSearchCountryNames(groupSelection: readonly string[]): string {
  const names = groupSelection.map((value) =>
    value === EACH_COMPANY_COUNTRY ? 'el país de cada empresa' : searchCountryNames([value]) ?? value,
  );
  if (names.length < 2) return names[0] ?? 'el país de cada empresa';
  return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
}

export type RequestSearchCountry = { ok: true; countryCode: string | null } | { ok: false; error: string };

/**
 * El país principal, que se guarda en el pedido (la columna admite uno): el de la empresa si está
 * entre los elegidos; si no, el primero. Se valida en el servidor: llega del navegador.
 *
 * Una empresa de HubSpot que no se pudo resolver a una cuenta de SellUp la crea la aprobación con
 * el país del pedido; por eso ahí no se admite uno distinto del de la empresa.
 */
export function resolveRequestSearchCountry(input: {
  chosen: unknown;
  companyCountryCode: string | null;
  accountId: string | null;
  hubspotCompanyId: string | null;
}): RequestSearchCountry {
  const chosen = parseSearchCountryCodes(input.chosen);
  if (!chosen) return { ok: false, error: SEARCH_COUNTRY_INVALID_COPY };
  if (chosen.length === 0) return { ok: true, countryCode: input.companyCountryCode };
  const company = cleanCode(input.companyCountryCode);
  const known = (code: string) => code === company || LATAM_COUNTRIES.some((country) => country.code === code);
  if (!chosen.every(known)) return { ok: false, error: SEARCH_COUNTRY_INVALID_COPY };
  if (company && chosen.includes(company)) return { ok: true, countryCode: company };
  if (!input.accountId && input.hubspotCompanyId?.trim()) {
    return { ok: false, error: SEARCH_COUNTRY_NEEDS_ACCOUNT_COPY };
  }
  return { ok: true, countryCode: chosen[0] };
}
