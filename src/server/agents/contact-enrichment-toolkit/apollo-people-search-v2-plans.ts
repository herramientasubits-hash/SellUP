// AGENT2-APOLLO-PEOPLE-SEARCH-V2-1 — intentos de búsqueda de personas con el formato documentado
//
// Por qué existe: en los 60 días previos al 20-10, 111 de 193 búsquedas automáticas de
// Apollo terminaron sin UNA sola persona, aunque en casi todas Apollo había reconocido la
// empresa (organization_id). La versión anterior manda filtros que la búsqueda de personas
// no documenta —departamento de RR. HH., `q_organization_domains`, `q_organization_name`— y
// los manda en un cuerpo JSON en vez de en la URL.
//
// Estos intentos usan sólo filtros documentados y van de lo más preciso a lo más amplio:
//   1. la empresa + cargos de RR. HH. y decisores (con variantes) + el país;
//   2. lo mismo sin el país (el equipo de RR. HH. puede figurar en la sede regional);
//   3. la empresa + niveles de dirección, sin cargos (el clasificador decide quién sirve).
// Sin organization_id ni dominio no hay forma documentada de acotar la empresa: devuelve [] y
// el adaptador sigue con los intentos de siempre.
//
// Puro: sin red. Lo ejecuta `searchApolloPeopleForCompany` cuando la bandera está encendida.

import type { PeopleApiSearchQuery } from '@/server/integrations/apollo-client';

export interface PeopleSearchV2Plan {
  name: string;
  /** Filtros resumidos para el summary (sin volcar la consulta completa). */
  filters: string;
  query: PeopleApiSearchQuery;
}

/** Niveles de dirección para el intento amplio: quien decide o puede derivar a RR. HH. */
export const LEADERSHIP_SENIORITIES: readonly string[] = ['owner', 'founder', 'c_suite', 'partner', 'vp', 'head', 'director'];

export function buildPeopleSearchV2Plans(input: {
  organizationId: string | null;
  /** Propuesta 01-12 — todas las organizaciones resueltas (filiales). */
  organizationIds?: readonly string[] | null;
  companyDomain: string | null | undefined;
  /** Propuesta 01-12 — todos los dominios de la empresa (hasta 1.000 en Apollo). */
  companyDomains?: readonly string[] | null;
  /** Un país o varios (28-12): van todos en la misma consulta. */
  personLocation: string | readonly string[] | null;
  titles: readonly string[];
  perPage: number;
  maxAttempts: number;
}): PeopleSearchV2Plan[] {
  const orgIds = uniqueClean([input.organizationId, ...(input.organizationIds ?? [])], false);
  const domains = uniqueClean([input.companyDomain, ...(input.companyDomains ?? [])], true).slice(0, 1000);
  if (orgIds.length === 0 && domains.length === 0) return [];

  // Misma cantidad de llamadas que con un solo dominio: todos van en la misma consulta.
  const org: PeopleApiSearchQuery = orgIds.length > 0 ? { organization_ids: orgIds } : { q_organization_domains_list: domains };
  const orgDesc = orgIds.length > 0 ? `org_id=${orgIds.join(',')}` : `dominio=${domains.join(',')}`;
  const base: PeopleApiSearchQuery = { ...org, page: 1, per_page: input.perPage };
  const titles = { person_titles: [...input.titles], include_similar_titles: true };

  const locations = uniqueClean(typeof input.personLocation === 'string' ? [input.personLocation] : input.personLocation ?? [], false);
  const plans: PeopleSearchV2Plan[] = [];
  if (locations.length > 0) {
    plans.push({
      name: 'v2_hr_titles_country',
      filters: `v2; org(${orgDesc}); titles=HR+decisores (similares); location=${locations.join(',')}`,
      query: { ...base, ...titles, person_locations: locations },
    });
  }
  plans.push(
    {
      name: 'v2_hr_titles_any_country',
      filters: `v2; org(${orgDesc}); titles=HR+decisores (similares); sin location`,
      query: { ...base, ...titles },
    },
    {
      name: 'v2_leadership',
      filters: `v2; org(${orgDesc}); seniorities=dirección; sin titles; sin location`,
      query: { ...base, person_seniorities: [...LEADERSHIP_SENIORITIES] },
    },
  );
  return plans.slice(0, input.maxAttempts);
}

function uniqueClean(values: ReadonlyArray<string | null | undefined>, lower: boolean): string[] {
  const out: string[] = [];
  for (const raw of values) {
    let v = raw?.trim() ?? '';
    if (lower) v = v.toLowerCase().replace(/^www\./, '');
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}
