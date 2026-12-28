/**
 * Los países del equipo, desde el navegador, para saber si hay que preguntar dónde buscar. Si no
 * llegan a tiempo o falla, se sigue con el país de la ficha, como siempre. Nunca lanza.
 */
import { NO_TEAM_SEARCH_COUNTRY, type TeamSearchCountry } from './search-country-core';

export const TEAM_SEARCH_COUNTRY_PATH = '/api/contact-enrichment/team-search-country';
export const TEAM_SEARCH_COUNTRY_TIMEOUT_MS = 4_000;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function parseTeam(body: unknown): TeamSearchCountry {
  const data = (body as { data?: Partial<TeamSearchCountry> } | null)?.data;
  if (!data || !Array.isArray(data.countryCodes)) return NO_TEAM_SEARCH_COUNTRY;
  return { countryCodes: data.countryCodes.filter((code): code is string => typeof code === 'string') };
}

export async function loadTeamSearchCountry(
  options: { timeoutMs?: number; fetchImpl?: FetchLike } = {},
): Promise<TeamSearchCountry> {
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? TEAM_SEARCH_COUNTRY_TIMEOUT_MS);
  try {
    const response = await fetchImpl(TEAM_SEARCH_COUNTRY_PATH, { cache: 'no-store', signal: controller.signal });
    return response.ok ? parseTeam(await response.json()) : NO_TEAM_SEARCH_COUNTRY;
  } catch {
    // Rationale: sin los países del equipo se busca con el país de la ficha; el servidor ya registró su error.
    return NO_TEAM_SEARCH_COUNTRY;
  } finally {
    clearTimeout(timer);
  }
}
