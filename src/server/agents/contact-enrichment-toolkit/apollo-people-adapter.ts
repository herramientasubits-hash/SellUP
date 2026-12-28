// Agente 2A — Apollo People Adapter
// Hito 17A.3A — Busca personas reales en Apollo asociadas a una empresa,
// priorizando perfiles de RR. HH. / People / Talento / Learning / Cultura.
//
// Reglas:
//  - Usa el cliente Apollo existente (no duplica lógica de red).
//  - Prioriza el dominio como filtro de organización (señal autoritativa).
//    Cuando hay dominio NO se envía q_organization_name: combinar un nombre
//    libre (a veces de prueba o con sufijos) con el dominio vía AND puede
//    excluir empresas grandes y devolver 0 (caso Bancolombia). Sin dominio,
//    se usa el nombre como filtro.
//  - Búsqueda por capas / fallback controlado: empieza estricto y relaja
//    progresivamente solo si el intento previo no trae resultados normalizables.
//  - Si Apollo no está conectado → status 'error' (controlado, no rompe la app).
//  - Si faltan datos mínimos (sin dominio y sin nombre) → status 'skipped'.
//  - Limita resultados y número de intentos para controlar costo.
//  - NO usa people/match ni reveal de teléfonos async en este hito.

import {
  searchApolloPeople,
  searchApolloPeopleByQuery,
  APOLLO_AGENT2_TIMEOUT_MS,
  type ApolloPerson,
  type PeopleApiSearchQuery,
  type SearchPeopleParams,
  type ApolloSearchResult,
} from '@/server/integrations/apollo-client';
import { hasApolloApiKey } from '@/server/services/apollo-connection';
import { isApolloPeopleSearchV2Enabled } from '@/lib/feature-flags.server';
import { buildPeopleSearchV2Plans } from './apollo-people-search-v2-plans';
import { APOLLO_CONTACT_ENRICHMENT_GUARDRAILS } from '@/lib/apollo-guardrails';
import { normalizeApolloPerson } from './contact-normalizer';
import { classifyNormalizedContact } from './contact-relevance-classifier';
import {
  resolveApolloOrganization,
  type ApolloOrgResolutionResult,
  type ApolloOrgResolverOptions,
} from './apollo-organization-resolver';
import { enrichApolloOrganization } from '@/server/integrations/apollo-client';
import { cleanCompanySearchName } from './company-search-name-variants';
import { prioritizeApolloPeople, type ApolloPersonEntry } from './apollo-people-priority';

/**
 * Sentinel reason for the "no real Apollo call was made" branch (missing
 * credentials/connection). Shared with the runner so it can distinguish this
 * pre-flight failure from an error that occurred after a real provider
 * attempt (17B.4X.7C.3F — providers_used trace consistency).
 */
export const APOLLO_NOT_CONNECTED_REASON =
  'Apollo no está conectado o no tiene credenciales disponibles';

// ── Country code → Apollo location mapping (Hito 17A.9B.2) ───────

/**
 * Mapeo de ISO-3166-1 alpha-2 → nombre de país tal como lo entiende Apollo
 * en el parámetro `person_locations`.
 *
 * Solo se incluyen países del mercado primario de SellUp. Si el código no está
 * aquí devolvemos null (sin filtro), nunca bloqueamos la búsqueda.
 */
const COUNTRY_CODE_TO_APOLLO_LOCATION: Record<string, string> = {
  AR: 'Argentina',
  BO: 'Bolivia',
  BR: 'Brazil',
  CL: 'Chile',
  CO: 'Colombia',
  CR: 'Costa Rica',
  DO: 'Dominican Republic',
  EC: 'Ecuador',
  ES: 'Spain',
  GT: 'Guatemala',
  HN: 'Honduras',
  MX: 'Mexico',
  NI: 'Nicaragua',
  PA: 'Panama',
  PE: 'Peru',
  PR: 'Puerto Rico',
  PY: 'Paraguay',
  SV: 'El Salvador',
  UY: 'Uruguay',
  US: 'United States',
  VE: 'Venezuela',
};

/**
 * Convierte un código ISO alpha-2 al nombre de país que Apollo acepta en
 * `person_locations`. Devuelve `null` si el código es falsy o no está mapeado.
 * No arroja excepción — los códigos no soportados simplemente no filtran.
 */
export function mapCountryCodeToApolloLocation(code: string | null | undefined): string | null {
  if (!code) return null;
  return COUNTRY_CODE_TO_APOLLO_LOCATION[code.toUpperCase()] ?? null;
}

/** Los países de la búsqueda como los nombra Apollo: los elegidos o, si no, el de la corrida. */
export function apolloSearchLocations(
  countryCode: string | null | undefined,
  countryCodes?: readonly string[] | null,
): string[] {
  const codes = countryCodes && countryCodes.length > 0 ? countryCodes : [countryCode];
  const locations = codes
    .map((code) => mapCountryCodeToApolloLocation(code))
    .filter((location): location is string => location !== null);
  return [...new Set(locations)];
}

// ── Filtros HR / seniority ─────────────────────────────────────

/** Títulos objetivo (ES + EN) para perfiles de RR. HH. / People / Talento. */
export const HR_PERSON_TITLES: string[] = [
  'Recursos Humanos',
  'Human Resources',
  'People',
  'People Operations',
  'Talent',
  'Talento',
  'Talent Acquisition',
  'Capital Humano',
  'Learning',
  'Learning and Development',
  'Learning & Development',
  'L&D',
  'Cultura',
  'Culture',
  'Organizational Development',
  'Desarrollo Organizacional',
  'Gestión Humana',
];

/**
 * Títulos de decisores fuera de RR. HH. (ES + EN).
 * AGENT2A-COVERAGE-DECISION-MAKERS-1 — decisión del 2026-10-05: el Agente 2A
 * también busca CEO y gerente general. El clasificador ya los acepta como
 * relevancia media (`executive_sponsor`); antes la búsqueda casi nunca los traía.
 */
export const DECISION_MAKER_TITLES: string[] = [
  'CEO',
  'Chief Executive Officer',
  'Gerente General',
  'General Manager',
  'Director General',
  'Managing Director',
  'Country Manager',
];

/**
 * Títulos que se envían en los intentos por títulos: RR. HH. + decisores.
 * Apollo combina `person_titles` con OR. El intento por departamento de RR. HH.
 * va primero y no cambia, así que RR. HH. conserva la prioridad.
 */
export const TARGET_PERSON_TITLES: string[] = [...HR_PERSON_TITLES, ...DECISION_MAKER_TITLES];

/** Seniorities objetivo según vocabulario de Apollo. */
export const TARGET_SENIORITIES: string[] = [
  'owner',
  'founder',
  'c_suite',
  'partner',
  'vp',
  'head',
  'director',
  'manager',
  'senior',
];

/** Departamentos de Apollo relevantes para RR. HH. */
export const HR_DEPARTMENTS: string[] = ['master_human_resources'];

/** Límite de resultados por intento (per_page). Deriva del guardrail compartido. */
export const DEFAULT_MAX_CANDIDATES = APOLLO_CONTACT_ENRICHMENT_GUARDRAILS.maxResultsPerSearchAttempt;

/** Tope duro de intentos por run. Deriva del guardrail compartido. */
const MAX_SEARCH_ATTEMPTS = APOLLO_CONTACT_ENRICHMENT_GUARDRAILS.maxSearchAttempts;

/** Tope duro de resultados crudos acumulados por run (todos los intentos). */
const MAX_SEARCH_RESULTS_PER_RUN = APOLLO_CONTACT_ENRICHMENT_GUARDRAILS.maxSearchResultsPerRun;

/** Contactos revisables que bastan para detener la búsqueda anticipadamente. */
const TARGET_REVIEWABLE_CONTACTS = APOLLO_CONTACT_ENRICHMENT_GUARDRAILS.targetReviewableContacts;

/**
 * Créditos que cuesta Apollo People Search: CERO — hecho del proveedor, no una
 * estimación de SellUp (AGENT2A-APOLLO-PEOPLE-SEARCH-BILLING-TRUTH-1).
 *
 * El soporte de Apollo confirmó explícitamente que `POST /api/v1/mixed_people/api_search`
 * no cobra: ni la llamada, ni los resultados devueltos, ni los resultados repetidos.
 * Hasta este hito el adaptador reportaba `creditsUsed = totalRaw` ("1 crédito por
 * resultado"), así que SellUp contabilizaba como pagado un volumen que Apollo regala.
 *
 * ── POR QUÉ ES UNA CONSTANTE Y NO UN CÁLCULO ─────────────────────────────────
 *
 * No hay ninguna entrada de la que dependa: ni el número de resultados, ni el de
 * intentos, ni los duplicados, ni una respuesta vacía cambian el cobro. Cualquier
 * fórmula aquí volvería a abrir la puerta a que un conteo de volumen se cuele como
 * costo, que es exactamente el defecto que este hito cierra.
 *
 * ── LO QUE ESTE CERO **NO** ALCANZA ──────────────────────────────────────────
 *
 * Solo People Search. `people/match`, `people/bulk_match`, el reveal de teléfono,
 * el de email personal y los waterfall siguen siendo operaciones facturables con su
 * propia contabilidad; el cero NO se generaliza a ellas.
 */
export const APOLLO_PEOPLE_SEARCH_CREDITS = 0;

/**
 * Costo en dólares de Apollo People Search: CERO.
 *
 * Es un cero CONOCIDO, no un costo desconocido: se persiste como 0 numérico y nunca
 * como NULL, porque NULL significa "el proveedor no reportó cuánto cobró" y aquí sí
 * sabemos —por confirmación del proveedor— que no cobró nada. Se declara aparte del
 * conteo de créditos para no derivar el dólar de una multiplicación por un precio
 * unitario: `0 * unitCost` es 0 solo mientras `unitCost` sea un número.
 */
export const APOLLO_PEOPLE_SEARCH_COST_USD = 0;

// ── Tipos ──────────────────────────────────────────────────────

export interface ApolloPeopleAdapterInput {
  runId: string;
  companyName: string;
  companyDomain?: string | null;
  /**
   * Propuesta 01-12 — TODOS los dominios de la empresa (principal primero). Si viene, la
   * resolución de la organización y la búsqueda de personas los usan todos en una llamada.
   */
  companyDomains?: string[] | null;
  /** Página de empresa en LinkedIn (Organization Enrichment antes de buscar por nombre). */
  linkedinCompanyUrl?: string | null;
  /** Industria de la cuenta (sólo para buscar por nombre sin dominio ni LinkedIn). */
  industry?: string | null;
  companyCountryCode?: string | null;
  /** Los países elegidos cuando son varios (28-12, caso Gensler): una sola consulta con todos. */
  companyCountryCodes?: readonly string[] | null;
  maxCandidates?: number;
  /**
   * AGENT2A-APOLLO-COUNTRY-PAGES-1 — dice qué `person_id` de Apollo ya vio SellUp para esta
   * empresa. Con él, si la página 1 del intento por país ya está vista, se piden las páginas
   * siguientes (la búsqueda es gratis). Sin él, sólo la página 1, como siempre.
   */
  findKnownPersonIds?: (personIds: string[]) => Promise<ReadonlySet<string>>;
}

export interface ApolloProviderUsage {
  provider: 'apollo';
  operation: 'people_search';
  /**
   * Créditos cobrados por la búsqueda. SIEMPRE `APOLLO_PEOPLE_SEARCH_CREDITS` (0):
   * People Search es gratis por confirmación del proveedor. No es una estimación ni
   * depende del volumen — ver la constante.
   */
  creditsUsed: number;
  /**
   * Perfiles crudos devueltos por Apollo (suma de los intentos ejecutados). Es la
   * métrica OPERATIVA de volumen y sobrevive intacta al costo cero: distingue
   * "el proveedor respondió con N resultados" de "no se llamó al proveedor".
   */
  rawResultsCount: number;
}

/** Metadata resumida de un intento de búsqueda (para summary, sin payload crudo). */
export interface ApolloSearchAttemptMeta {
  attempt: string;
  /** Filtros usados de forma resumida (sin volcar el payload completo). */
  filters: string;
  rawResultsCount: number;
}

export interface SearchGuardrailMeta {
  max_search_attempts: number;
  max_results_per_attempt: number;
  max_results_per_run: number;
  /**
   * Créditos estimados de la búsqueda: siempre 0 (People Search no cobra). NO es un
   * contador de resultados — el volumen vive en `ApolloProviderUsage.rawResultsCount`
   * y en el `rawResultsCount` de cada intento. Antes de
   * AGENT2A-APOLLO-PEOPLE-SEARCH-BILLING-TRUTH-1 este campo llevaba `totalRaw`, y esa
   * conflación entre volumen y costo es la que producía créditos fantasma.
   */
  estimated_search_credits: number;
  /** Corte por el tope de VOLUMEN (`max_results_per_run`), no por costo. */
  blocked_by_search_budget: boolean;
  stopped_early_reason: 'target_reviewable_reached' | 'search_budget_reached' | 'all_attempts_exhausted' | null;
}

export interface ApolloOrgResolutionMeta {
  status: ApolloOrgResolutionResult['resolutionStatus'];
  organization_id: string | null;
  organization_name: string | null;
  organization_domain: string | null;
  resolution_method: 'domain' | 'linkedin' | 'name' | null;
  domain_query_results: number;
  name_query_results: number;
  /** Propuesta 01-12 — todas las organizaciones que coinciden por algún dominio. */
  organization_ids?: string[];
  domains_sent?: number;
  /** Llamadas a Organization Enrichment (un crédito cada una). */
  enrichment_calls?: number;
  error?: string;
}

/**
 * Créditos que costó resolver la organización. La búsqueda de empresas de Apollo
 * (`mixed_companies/search`) cobra 1 crédito por página CON resultados y 0 por
 * página vacía (soporte Apollo 29-09). El resolver hace como mucho dos páginas:
 * por dominio y, si no encontró, por nombre.
 */
export function apolloOrgResolutionCredits(meta: ApolloOrgResolutionMeta | undefined): number {
  if (!meta) return 0;
  return (
    (meta.domain_query_results > 0 ? 1 : 0) +
    (meta.name_query_results > 0 ? 1 : 0) +
    // Organization Enrichment por LinkedIn (propuesta 01-12): un crédito por llamada.
    (meta.enrichment_calls ?? 0)
  );
}

/** Diagnóstico del filtro de país aplicado a people_search (Hito 17A.9B.2). */
export interface CountryFilterMeta {
  country_code_received: string | null;
  apollo_person_location_sent: string | null;
  country_filter_applied: boolean;
  country_filter_reason: string;
}

export interface ApolloPeopleAdapterResult {
  status: 'success' | 'skipped' | 'error';
  people: ApolloPerson[];
  providerUsage?: ApolloProviderUsage;
  /** Metadata de los intentos ejecutados (capas de fallback). */
  attempts: ApolloSearchAttemptMeta[];
  /** Nombre del intento del que provienen `people` (para trazabilidad). */
  chosenAttempt?: string | null;
  /**
   * AGENT2A-APOLLO-KNOWN-FIRST-1 — todas las personas de los intentos (sin repetir), ya
   * ordenadas como `people` pero SIN el recorte a 10. El runner quita aquí a los ya vistos y
   * recién entonces recorta, para que los conocidos no ocupen cupo. Ausente ⇒ usar `people`.
   */
  candidatePool?: ApolloPerson[];
  /**
   * AGENT2A-APOLLO-LOCAL-NO-COUNTRY-1 — `person_id` de quienes llegaron por un intento filtrado
   * por país. La búsqueda gratuita no trae el país de la persona; ésta es la única prueba de que
   * es del país antes de pagar por completarla. Ausente ⇒ no hubo filtro de país.
   */
  locationAttemptPersonIds?: string[];
  /** Guardrail de presupuesto de búsqueda (Hito 17A.6D). Siempre presente en runtime. */
  searchGuardrail?: SearchGuardrailMeta;
  /** Resolución de organización Apollo (Hito 17A.8A). Presente cuando se ejecutó el resolver. */
  organizationResolution?: ApolloOrgResolutionMeta;
  /** Diagnóstico del filtro de país (Hito 17A.9B.2). Siempre presente en runtime. */
  countryFilter?: CountryFilterMeta;
  reason?: string;
}

// ── Dependency injection (para tests) ──────────────────────────

export interface ApolloPeopleAdapterDeps {
  isConnected?: () => Promise<boolean>;
  searchPeople?: (params: SearchPeopleParams) => Promise<ApolloSearchResult<ApolloPerson>>;
  /** AGENT2-APOLLO-PEOPLE-SEARCH-V2-1 — búsqueda con el formato documentado (filtros en la URL). */
  searchPeopleByQuery?: (query: PeopleApiSearchQuery) => Promise<ApolloSearchResult<ApolloPerson>>;
  /** ¿Usar los intentos documentados? Default: bandera ENABLE_APOLLO_PEOPLE_SEARCH_V2 (apagada). */
  isDocumentedPeopleSearchEnabled?: () => boolean;
  /**
   * Resuelve el organization_id de Apollo para la empresa antes de buscar personas.
   * Hito 17A.8A. Inyectable para tests. Default: implementación real.
   * Pasar `async () => null` en tests que NO quieren probar la resolución de org.
   */
  resolveOrganization?: (
    domain: string | readonly string[] | null | undefined,
    name: string,
    options?: ApolloOrgResolverOptions,
  ) => Promise<ApolloOrgResolutionResult | null>;
}

/** Los dominios de la empresa: todos si vienen, si no el de la corrida. */
function companyDomainsOf(input: ApolloPeopleAdapterInput): string[] {
  const out: string[] = [];
  for (const raw of [input.companyDomain, ...(input.companyDomains ?? [])]) {
    const d = raw?.trim().toLowerCase().replace(/^www\./, '');
    if (d && !out.includes(d)) out.push(d);
  }
  // Principal primero: el primero de `companyDomains` si vino, si no el de la corrida.
  const first = input.companyDomains?.[0]?.trim().toLowerCase().replace(/^www\./, '');
  if (first && out[0] !== first) return [first, ...out.filter((d) => d !== first)];
  return out;
}

function hasMinimumData(input: ApolloPeopleAdapterInput): boolean {
  const hasDomain = companyDomainsOf(input).length > 0;
  const hasName = !!input.companyName && input.companyName.trim().length > 0;
  return hasDomain || hasName;
}

/** Una persona es normalizable si tiene un nombre utilizable (regla del normalizer). */
function isNormalizablePerson(person: ApolloPerson): boolean {
  return !!(
    person.first_name?.trim() ||
    person.last_name?.trim() ||
    person.headline?.trim()
  );
}

/**
 * Cuenta cuántas personas del intento serían revisables: normalizables Y
 * clasificadas como insertables por el clasificador de relevancia/calidad.
 * Es la señal que gobierna el stop-early: no nos detenemos en ruido (p. ej.
 * un Software Engineer de un fallback amplio), solo en candidatos útiles.
 */
function countReviewablePeople(people: ApolloPerson[]): number {
  let count = 0;
  for (const person of people) {
    const normalized = normalizeApolloPerson(person);
    if (!normalized) continue;
    if (classifyNormalizedContact(normalized).shouldInsertForReview) count += 1;
  }
  return count;
}

// ── Definición de capas de búsqueda ────────────────────────────

type OrgFilter = Pick<SearchPeopleParams, 'q_organization_domains' | 'q_organization_name'>;

/**
 * Construye el filtro de organización priorizando el dominio.
 * Con dominio: solo dominio (no se mezcla nombre libre vía AND).
 * Sin dominio: nombre de empresa como fallback.
 */
function buildOrgFilter(input: ApolloPeopleAdapterInput): { filter: OrgFilter; desc: string } {
  const domains = companyDomainsOf(input);
  if (domains.length > 0) {
    return { filter: { q_organization_domains: domains }, desc: `dominio=${domains.join(',')}` };
  }
  // Sin dominio: nombre comercial limpio (sin «SAS», sin espacios dobles), no la razón social cruda.
  const name = cleanCompanySearchName(input.companyName);
  return {
    filter: { q_organization_name: name },
    desc: `nombre=${name}`,
  };
}

interface AttemptPlan {
  name: string;
  filters: string;
  params: SearchPeopleParams;
}

interface ExtraCountryPagesInput {
  plan: ExecutablePlan | undefined;
  attempts: ApolloSearchAttemptMeta[];
  merged: readonly ApolloPersonEntry[];
  perPage: number;
  findKnownPersonIds?: (personIds: string[]) => Promise<ReadonlySet<string>>;
  addToMerged: (people: ApolloPerson[], attemptName: string, fromLocationAttempt: boolean) => void;
}

/** Pide páginas 2… del intento por país mientras falte gente nueva del país. Devuelve los crudos. */
async function fetchExtraCountryPages(input: ExtraCountryPagesInput): Promise<number> {
  const { plan, attempts, merged, perPage, findKnownPersonIds, addToMerged } = input;
  if (!plan || !findKnownPersonIds) return 0;
  const firstPage = attempts.find((attempt) => attempt.attempt === plan.name);
  if (!firstPage || firstPage.rawResultsCount < perPage) return 0; // el país no tiene más

  let raw = 0;
  for (let page = 2; page <= MAX_EXTRA_COUNTRY_PAGES + 1; page += 1) {
    const localIds = merged.filter((entry) => entry.fromLocationAttempt).map((entry) => entry.person.id);
    let known: ReadonlySet<string>;
    try {
      known = await findKnownPersonIds(localIds);
    } catch {
      return raw; // sin saber quién está visto no se pagina: mejor la página 1 que adivinar
    }
    if (localIds.filter((id) => !known.has(id)).length >= perPage) return raw;

    let result: ApolloSearchResult<ApolloPerson>;
    try {
      result = await plan.execute(page);
    } catch {
      return raw;
    }
    if (!result.success) return raw;
    const data = result.data ?? [];
    raw += data.length;
    attempts.push({ attempt: `${plan.name}_page${page}`, filters: `${plan.filters}; page=${page}`, rawResultsCount: data.length });
    addToMerged(data, `${plan.name}_page${page}`, true);
    if (data.length < perPage) return raw; // última página del país
  }
  return raw;
}

/** Un intento listo para ejecutar, venga de los planes de siempre o de los documentados (v2). */
interface ExecutablePlan {
  name: string;
  filters: string;
  execute: (page?: number) => Promise<ApolloSearchResult<ApolloPerson>>;
}

/**
 * AGENT2A-APOLLO-COUNTRY-PAGES-1 — páginas extra (2…6) del intento por país cuando las de antes
 * ya están vistas. Gratis (People Search = 0 créditos); acotado para no martillar a Apollo.
 */
export const MAX_EXTRA_COUNTRY_PAGES = 5;

/**
 * Construye planes de intento cuando se resolvió un organization_id de Apollo.
 * Hito 17A.8A: organization_ids es el filtro más fiable en mixed_people/api_search.
 * Hito 17A.9B.2: inyecta person_locations cuando hay countryCode mapeado.
 *
 * Estrategia:
 *  Intento 1: org_id + department HR + seniorities (el más preciso)
 *  Intento 2: org_id + títulos HR + seniorities
 *  Intento 3: q_organization_name (fallback por nombre, señal diferente)
 */
function buildAttemptPlansWithOrgId(
  input: ApolloPeopleAdapterInput,
  perPage: number,
  organizationIdOrIds: string | readonly string[],
  personLocations?: string[],
): AttemptPlan[] {
  const organizationIds = (Array.isArray(organizationIdOrIds) ? [...organizationIdOrIds] : [organizationIdOrIds as string]).filter(Boolean);
  const name = cleanCompanySearchName(input.companyName);
  const orgDesc = `org_id=${organizationIds.join(',')}`;
  const locationSuffix = personLocations ? `; location=${personLocations.join(',')}` : '';
  const locationParams = personLocations ? { person_locations: personLocations } : {};
  const byOrgId: SearchPeopleParams = {
    organization_ids: organizationIds,
    page: 1,
    per_page: perPage,
    ...locationParams,
  };
  const byName: SearchPeopleParams = {
    q_organization_name: name,
    page: 1,
    per_page: perPage,
    ...locationParams,
  };

  const plans: AttemptPlan[] = [
    {
      name: 'org_id_hr_department',
      filters: `org(${orgDesc}); department=HR; seniorities; sin titles${locationSuffix}`,
      params: {
        ...byOrgId,
        person_seniorities: TARGET_SENIORITIES,
        person_department_or_subdepartments: HR_DEPARTMENTS,
      },
    },
    {
      name: 'org_id_hr_titles',
      filters: `org(${orgDesc}); titles=HR+decisores; seniorities; sin department${locationSuffix}`,
      params: {
        ...byOrgId,
        person_titles: TARGET_PERSON_TITLES,
        person_seniorities: TARGET_SENIORITIES,
      },
    },
  ];

  // Tercer intento: nombre como señal complementaria (captura perfiles que
  // Apollo no devuelve por organization_id pero sí por nombre).
  if (name) {
    plans.push({
      name: 'org_name_hr_titles_fallback',
      filters: `org(nombre=${name}); titles=HR+decisores; seniorities; sin department${locationSuffix}`,
      params: {
        ...byName,
        person_titles: TARGET_PERSON_TITLES,
        person_seniorities: TARGET_SENIORITIES,
      },
    });
  }

  return plans.slice(0, MAX_SEARCH_ATTEMPTS);
}

/**
 * Construye los planes de intento cuando NO se resolvió organization_id.
 * Comportamiento original (Hito 17A.3A/17A.3B): prioriza dominio, fallback a nombre.
 * Hito 17A.9B.2: inyecta person_locations cuando hay countryCode mapeado.
 *
 * Las capas 1-3 usan el filtro de organización preferente (dominio si existe).
 * La capa 4+ usa q_organization_name (caso Bancolombia: mixed_people/api_search
 * puede ignorar q_organization_domains para empresas grandes).
 */
function buildAttemptPlansLegacy(input: ApolloPeopleAdapterInput, perPage: number, personLocations?: string[]): AttemptPlan[] {
  const { filter, desc } = buildOrgFilter(input);
  const locationSuffix = personLocations ? `; location=${personLocations.join(',')}` : '';
  const locationParams = personLocations ? { person_locations: personLocations } : {};
  const base: SearchPeopleParams = { ...filter, page: 1, per_page: perPage, ...locationParams };

  const plans: AttemptPlan[] = [
    {
      name: 'strict_hr_department',
      filters: `org(${desc}); department=HR; seniorities; sin titles${locationSuffix}`,
      params: {
        ...base,
        person_seniorities: TARGET_SENIORITIES,
        person_department_or_subdepartments: HR_DEPARTMENTS,
      },
    },
    {
      name: 'hr_titles_without_department',
      filters: `org(${desc}); titles=HR+decisores; seniorities; sin department${locationSuffix}`,
      params: {
        ...base,
        person_titles: TARGET_PERSON_TITLES,
        person_seniorities: TARGET_SENIORITIES,
      },
    },
    {
      name: 'broad_seniorities_only',
      filters: `org(${desc}); seniorities; sin department; sin titles${locationSuffix}`,
      params: {
        ...base,
        person_seniorities: TARGET_SENIORITIES,
      },
    },
  ];

  // Capas por nombre (solo cuando las previas usaron dominio).
  const name = cleanCompanySearchName(input.companyName);
  const usedDomain = companyDomainsOf(input).length > 0;
  if (name && usedDomain) {
    const byName: SearchPeopleParams = { q_organization_name: name, page: 1, per_page: perPage, ...locationParams };
    plans.push(
      {
        name: 'org_name_hr_department',
        filters: `org(nombre=${name}); department=HR; seniorities; sin titles${locationSuffix}`,
        params: {
          ...byName,
          person_seniorities: TARGET_SENIORITIES,
          person_department_or_subdepartments: HR_DEPARTMENTS,
        },
      },
      {
        name: 'org_name_hr_titles',
        filters: `org(nombre=${name}); titles=HR+decisores; seniorities; sin department${locationSuffix}`,
        params: {
          ...byName,
          person_titles: TARGET_PERSON_TITLES,
          person_seniorities: TARGET_SENIORITIES,
        },
      },
      {
        name: 'org_name_hr_titles_no_seniority',
        filters: `org(nombre=${name}); titles=HR+decisores; sin seniorities; sin department${locationSuffix}`,
        params: {
          ...byName,
          person_titles: TARGET_PERSON_TITLES,
        },
      },
      {
        name: 'broad_org_name_only',
        filters: `org(nombre=${name}); sin seniorities; sin titles; sin department${locationSuffix}`,
        params: { ...byName },
      },
    );
  }

  return plans.slice(0, MAX_SEARCH_ATTEMPTS);
}

function buildAttemptPlans(
  input: ApolloPeopleAdapterInput,
  perPage: number,
  organizationId?: string | null,
  personLocations?: string[],
  organizationIds?: readonly string[],
): AttemptPlan[] {
  if (organizationId) {
    const ids = organizationIds && organizationIds.length > 0 ? organizationIds : [organizationId];
    return buildAttemptPlansWithOrgId(input, perPage, ids, personLocations);
  }
  return buildAttemptPlansLegacy(input, perPage, personLocations);
}

/**
 * Consulta Apollo por capas para encontrar personas asociadas a la empresa.
 * Ejecuta hasta 3 intentos, de más estricto a más amplio, deteniéndose en
 * cuanto un intento trae resultados normalizables (stop early → menos costo).
 * La normalización y la deduplicación ocurren después, en el runner.
 */
export async function searchApolloPeopleForCompany(
  input: ApolloPeopleAdapterInput,
  deps: ApolloPeopleAdapterDeps = {},
): Promise<ApolloPeopleAdapterResult> {
  const {
    isConnected = hasApolloApiKey,
    searchPeople = (params: Parameters<typeof searchApolloPeople>[0]) =>
      searchApolloPeople(params, { timeoutMs: APOLLO_AGENT2_TIMEOUT_MS }),
    searchPeopleByQuery = searchApolloPeopleByQuery,
    isDocumentedPeopleSearchEnabled = isApolloPeopleSearchV2Enabled,
    resolveOrganization = (domain, name, options) =>
      resolveApolloOrganization(
        domain,
        name,
        {
          enrichOrganization: (params) =>
            enrichApolloOrganization({ domain: params.domain, linkedinUrl: params.linkedinUrl, name: params.name }),
        },
        options,
      ),
  } = deps;
  const companyDomains = companyDomainsOf(input);

  const baseSearchGuardrail: SearchGuardrailMeta = {
    max_search_attempts: MAX_SEARCH_ATTEMPTS,
    max_results_per_attempt: DEFAULT_MAX_CANDIDATES,
    max_results_per_run: MAX_SEARCH_RESULTS_PER_RUN,
    estimated_search_credits: 0,
    blocked_by_search_budget: false,
    stopped_early_reason: null,
  };

  // 1. Datos mínimos suficientes.
  if (!hasMinimumData(input)) {
    return {
      status: 'skipped',
      people: [],
      attempts: [],
      searchGuardrail: { ...baseSearchGuardrail, stopped_early_reason: null },
      reason: 'Datos insuficientes para Apollo: falta dominio y nombre de empresa',
    };
  }

  // 2. Conexión disponible.
  const connected = await isConnected();
  if (!connected) {
    return {
      status: 'error',
      people: [],
      attempts: [],
      searchGuardrail: { ...baseSearchGuardrail, stopped_early_reason: null },
      reason: APOLLO_NOT_CONNECTED_REASON,
    };
  }

  // 3. Resolución de organización Apollo (Hito 17A.8A).
  //    Non-blocking: si falla o no encuentra, continúa con el flujo legacy por dominio/nombre.
  //    El organization_id (cuando existe) es más fiable que q_organization_domains en
  //    mixed_people/api_search para empresas grandes (Siesa, Bancolombia, etc.).
  let orgResolution: ApolloOrgResolutionResult | null = null;
  try {
    // Propuesta 01-12 — todos los dominios en una sola llamada; LinkedIn antes del nombre.
    orgResolution = await resolveOrganization(
      companyDomains.length > 1 ? companyDomains : companyDomains[0] ?? input.companyDomain,
      input.companyName,
      { linkedinUrl: input.linkedinCompanyUrl ?? null, industry: input.industry ?? null },
    );
  } catch {
    // La resolución de org es best-effort. No bloquea el flujo.
  }

  const orgResolutionMeta: ApolloOrgResolutionMeta | undefined = orgResolution
    ? {
        status: orgResolution.resolutionStatus,
        organization_id: orgResolution.organizationId,
        organization_name: orgResolution.organizationName,
        organization_domain: orgResolution.organizationDomain,
        resolution_method: orgResolution.resolutionMethod,
        domain_query_results: orgResolution.diagnostics.domain_query_results,
        name_query_results: orgResolution.diagnostics.name_query_results,
        organization_ids: orgResolution.organizationIds ?? (orgResolution.organizationId ? [orgResolution.organizationId] : []),
        domains_sent: orgResolution.diagnostics.domains_sent ?? companyDomains.length,
        enrichment_calls: orgResolution.diagnostics.enrichment_calls ?? 0,
        error: orgResolution.error,
      }
    : undefined;

  const resolvedOrgId = orgResolution?.organizationId ?? null;
  const resolvedOrgIds = orgResolution?.organizationIds?.length
    ? orgResolution.organizationIds
    : resolvedOrgId
      ? [resolvedOrgId]
      : [];
  // Confirmada por dominio o por LinkedIn (no sólo por nombre).
  const orgConfirmed = orgResolution?.resolutionMethod === 'domain' || orgResolution?.resolutionMethod === 'linkedin';

  // 4. Filtro de país (Hito 17A.9B.2).
  //    Non-blocking: si el código no está mapeado, la búsqueda continúa sin filtro.
  const searchLocations = apolloSearchLocations(input.companyCountryCode, input.companyCountryCodes);
  const personLocations = searchLocations.length > 0 ? searchLocations : undefined;
  const requestedCodes = input.companyCountryCodes?.length ? input.companyCountryCodes.join(',') : input.companyCountryCode ?? null;
  const countryFilterMeta: CountryFilterMeta = personLocations
    ? {
        country_code_received: requestedCodes,
        apollo_person_location_sent: personLocations.join(','),
        country_filter_applied: true,
        country_filter_reason: `countryCode '${requestedCodes}' mapeado a '${personLocations.join(',')}'`,
      }
    : requestedCodes
      ? {
          country_code_received: requestedCodes,
          apollo_person_location_sent: null,
          country_filter_applied: false,
          country_filter_reason: `countryCode '${requestedCodes}' no está en el mapping soportado`,
        }
      : {
          country_code_received: null,
          apollo_person_location_sent: null,
          country_filter_applied: false,
          country_filter_reason: 'No se recibió countryCode',
        };

  const perPage = DEFAULT_MAX_CANDIDATES;
  // AGENT2-APOLLO-PEOPLE-SEARCH-V2-1 — con la bandera encendida y la empresa acotable (org_id o
  // dominio), sólo filtros documentados en la URL. Si no, los intentos de siempre.
  const documentedPlans = isDocumentedPeopleSearchEnabled()
    ? buildPeopleSearchV2Plans({
        // Una ficha encontrada SÓLO por nombre puede ser otra empresa o una ficha vacía (caso
        // Davivienda 20-10): con dominio, se busca por el dominio; el org_id sólo si lo confirmó.
        organizationId: orgConfirmed || companyDomains.length === 0 ? resolvedOrgId : null,
        organizationIds: orgConfirmed || companyDomains.length === 0 ? resolvedOrgIds : [],
        companyDomain: companyDomains[0] ?? input.companyDomain,
        companyDomains,
        personLocation: searchLocations,
        titles: TARGET_PERSON_TITLES,
        perPage,
        maxAttempts: MAX_SEARCH_ATTEMPTS,
      })
    : [];
  const plans: ExecutablePlan[] =
    documentedPlans.length > 0
      ? documentedPlans.map((plan) => ({
          name: plan.name,
          filters: plan.filters,
          execute: (page = 1) => searchPeopleByQuery({ ...plan.query, page }),
        }))
      : buildAttemptPlans(input, perPage, resolvedOrgId, personLocations, resolvedOrgIds).map((plan) => ({
          name: plan.name,
          filters: plan.filters,
          execute: (page = 1) => searchPeople({ ...plan.params, page }),
        }));

  const attempts: ApolloSearchAttemptMeta[] = [];
  let totalRaw = 0;
  let chosen: ApolloPerson[] = [];
  let chosenAttempt: string | null = null;
  let stoppedEarlyReason: SearchGuardrailMeta['stopped_early_reason'] = null;
  let blockedBySearchBudget = false;

  // Mejor intento por cantidad de normalizables: usado solo si ningún intento
  // trae candidatos revisables, para que el runner pueda evaluarlos y
  // reportarlos como filtrados (honestidad en los conteos del summary).
  let bestData: ApolloPerson[] = [];
  let bestUsable = 0;
  let bestAttempt: string | null = null;

  let totalReviewable = 0;

  // AGENT2-AUDIT-FIXES-1 — antes se quedaba con las personas de UN solo intento y descartaba
  // las de los demás (Macrotech 21-10: 10 de RR. HH. y 10 de dirección, sólo se usaron las
  // primeras). Ahora se juntan todas, sin repetir, en el orden de los intentos (RR. HH. primero).
  const merged: ApolloPersonEntry[] = [];
  const mergedKeys = new Set<string>();
  const contributingAttempts: string[] = [];
  const addToMerged = (people: ApolloPerson[], attemptName: string, fromLocationAttempt: boolean) => {
    let added = 0;
    for (const person of people) {
      if (!isNormalizablePerson(person)) continue;
      const key =
        person.id?.trim() ||
        [person.first_name, person.last_name, person.title].map((v) => v?.trim().toLowerCase() ?? '').join('|');
      if (mergedKeys.has(key)) continue;
      mergedKeys.add(key);
      merged.push({ person, fromLocationAttempt });
      added += 1;
    }
    if (added > 0) contributingAttempts.push(attemptName);
  };

  for (const plan of plans) {
    // Guardrail de presupuesto: si ya alcanzamos el máximo de resultados crudos,
    // no hacemos más llamadas a Apollo aunque queden planes por ejecutar.
    if (totalRaw >= MAX_SEARCH_RESULTS_PER_RUN) {
      blockedBySearchBudget = true;
      stoppedEarlyReason = 'search_budget_reached';
      break;
    }

    let result: ApolloSearchResult<ApolloPerson>;
    try {
      result = await plan.execute();
    } catch (fetchErr) {
      const msg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
      return {
        status: 'error',
        people: [],
        attempts,
        searchGuardrail: {
          ...baseSearchGuardrail,
          estimated_search_credits: APOLLO_PEOPLE_SEARCH_CREDITS,
          blocked_by_search_budget: false,
          stopped_early_reason: null,
        },
        organizationResolution: orgResolutionMeta,
        countryFilter: countryFilterMeta,
        reason: `Error de red consultando Apollo: ${msg}`,
      };
    }

    // Error de proveedor → corta y reporta con los intentos hechos hasta ahora.
    if (!result.success) {
      return {
        status: 'error',
        people: [],
        attempts,
        searchGuardrail: {
          ...baseSearchGuardrail,
          estimated_search_credits: APOLLO_PEOPLE_SEARCH_CREDITS,
          blocked_by_search_budget: false,
          stopped_early_reason: null,
        },
        organizationResolution: orgResolutionMeta,
        countryFilter: countryFilterMeta,
        reason: result.error?.message ?? 'Error consultando Apollo people search',
      };
    }

    const data = result.data ?? [];
    // Respeta el cap de resultados por run: nunca acumulamos más de lo permitido.
    const remaining = MAX_SEARCH_RESULTS_PER_RUN - totalRaw;
    const capped = data.slice(0, remaining);
    totalRaw += capped.length;

    attempts.push({
      attempt: plan.name,
      filters: plan.filters,
      rawResultsCount: capped.length,
    });
    addToMerged(capped, plan.name, /\blocation=/.test(plan.filters));

    // Stop early por revisables: detenemos si ya tenemos suficientes candidatos
    // de calidad. Usa TARGET_REVIEWABLE_CONTACTS (no >0) para evitar parar
    // en un único perfil marginal cuando podría haber mejores en el siguiente intento.
    const reviewable = countReviewablePeople(capped);
    totalReviewable += reviewable;
    if (totalReviewable >= TARGET_REVIEWABLE_CONTACTS) {
      chosen = capped.slice(0, perPage);
      chosenAttempt = plan.name;
      stoppedEarlyReason = 'target_reviewable_reached';
      break;
    }

    // Sin suficientes revisables aún: recuerda el intento con más normalizables.
    const usable = capped.filter(isNormalizablePerson).length;
    if (usable > bestUsable) {
      bestUsable = usable;
      bestData = capped;
      bestAttempt = plan.name;
    }

    // Si este intento aportó algún revisable, registra los datos como candidato
    // aunque no llegamos al target (puede ser el único intento exitoso).
    if (reviewable > 0 && chosenAttempt === null) {
      chosen = capped.slice(0, perPage);
      chosenAttempt = plan.name;
    }
  }

  if (stoppedEarlyReason === null) {
    stoppedEarlyReason = 'all_attempts_exhausted';
  }

  // AGENT2A-APOLLO-COUNTRY-PAGES-1 (Levi's México 01-12) — Apollo devuelve siempre la misma
  // página 1 del país; tras dos búsquedas ya estaba vista y sólo quedaba gente de otros países.
  // Si quedan menos de `perPage` personas del país sin ver, se piden las páginas siguientes.
  totalRaw += await fetchExtraCountryPages({
    plan: plans.find((plan) => /\blocation=/.test(plan.filters)),
    attempts,
    merged,
    perPage,
    findKnownPersonIds: input.findKnownPersonIds,
    addToMerged,
  });

  // Ningún intento trajo revisables: devuelve el mejor por normalizables para
  // que el runner los clasifique y cuente como filtrados (o [] si todos vacíos).
  if (chosenAttempt === null && bestData.length > 0) {
    chosen = bestData.slice(0, perPage);
    chosenAttempt = bestAttempt;
  }

  // Con más de un intento aportando gente, el runner recibe a los mejores de todos.
  // AGENT2A-APOLLO-PEOPLE-PRIORITY-1 — antes: revisables primero y luego el orden de llegada,
  // así que el intento por país llenaba los 10 y los directores regionales de los demás
  // intentos se perdían (Levi's México 30-11). Ahora: revisables → del país/región → más senior.
  let candidatePool: ApolloPerson[] | undefined;
  if (contributingAttempts.length > 1) {
    const prioritized = prioritizeApolloPeople(
      merged,
      searchLocations,
      (person) => countReviewablePeople([person]) > 0,
    );
    // Mismo tope de siempre (10): cambia QUIÉNES entran, no cuántos.
    chosen = prioritized.slice(0, perPage);
    candidatePool = prioritized;
    chosenAttempt = contributingAttempts.join('+');
  }

  return {
    status: 'success',
    people: chosen,
    ...(candidatePool ? { candidatePool } : {}),
    ...(personLocations
      ? {
          locationAttemptPersonIds: merged
            .filter((entry) => entry.fromLocationAttempt && entry.person.id?.trim())
            .map((entry) => entry.person.id.trim()),
        }
      : {}),
    attempts,
    chosenAttempt,
    searchGuardrail: {
      max_search_attempts: MAX_SEARCH_ATTEMPTS,
      max_results_per_attempt: perPage,
      max_results_per_run: MAX_SEARCH_RESULTS_PER_RUN,
      estimated_search_credits: APOLLO_PEOPLE_SEARCH_CREDITS,
      blocked_by_search_budget: blockedBySearchBudget,
      stopped_early_reason: stoppedEarlyReason,
    },
    organizationResolution: orgResolutionMeta,
    countryFilter: countryFilterMeta,
    providerUsage: {
      provider: 'apollo',
      operation: 'people_search',
      // People Search no cuesta créditos (confirmado por el proveedor). El VOLUMEN
      // sigue siendo un dato de primera clase en `rawResultsCount`: que el costo sea
      // cero no borra cuántos perfiles devolvió Apollo.
      creditsUsed: APOLLO_PEOPLE_SEARCH_CREDITS,
      rawResultsCount: totalRaw,
    },
  };
}
