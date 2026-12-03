/**
 * Apollo.io API Client
 *
 * Capa de integración con la API de Apollo.io.
 * Todos los métodos requieren que la API Key esté configurada en Vault.
 *
 * IMPORTANTE: Los métodos de búsqueda y enriquecimiento pueden consumir
 * créditos del plan de Apollo. Verificar límites antes de invocar en producción.
 *
 * People Search (mixed_people/api_search) puede requerir una Master Key
 * según el plan configurado en Apollo.
 *
 * Estado de implementación:
 *   ✅ testApolloHealth        — Activo. No consume créditos.
 *   🔜 searchOrganizations     — Preparado. Consume créditos.
 *   🔜 enrichOrganization      — Preparado. Consume créditos.
 *   🔜 searchPeople            — Preparado. Puede requerir Master Key.
 *   🔜 matchPerson             — Preparado. Consume créditos.
 */

import { randomUUID } from 'node:crypto';
import { getApolloApiKey } from '@/server/services/apollo-connection';
import {
  interpretApolloPhoneRevealStartResponse,
  OUTBOUND_TRANSACTION_HEADER,
  type ApolloPhoneRevealStartBody,
  type ApolloPhoneRevealTraceMetadata,
} from './apollo-phone-reveal-response';
import { appendOpaqueWebhookRef } from './apollo-webhook-ref';

const APOLLO_BASE_URL = 'https://api.apollo.io';

// ============================================================
// Tipos base
// ============================================================

export interface ApolloApiError {
  error: string;
  message: string;
  statusCode?: number;
}

export interface ApolloOrganization {
  id: string;
  name: string | null;
  website_url: string | null;
  /** Apollo canonical domain — more reliable than extracting from website_url. May be absent on older plan responses. */
  primary_domain?: string | null;
  /**
   * AGENT1-STRUCTURAL-OWNERSHIP-TRANSPORT-X6.10-B — alias de dominio que Apollo
   * declara para ESTA organización (`primary_domain` + `all_domains`, ya
   * normalizados y deduplicados por el normalizador de respuesta).
   *
   * El campo existía de hecho —`toApolloOrganizationShape` lo rellenaba desde
   * `NormalizedApolloOrganization.normalizedDomains`— pero no en el tipo, así
   * que `normalizeApolloOrg` no podía leerlo y el dato moría ahí. Declararlo es
   * lo que convierte una afirmación implícita del proveedor en evidencia
   * utilizable. Ausente ⇒ el proveedor no los aportó; nunca se fabrican.
   */
  all_domains?: string[] | null;
  linkedin_url: string | null;
  industry: string | null;
  industry_tag_ids: string[];
  employee_count: number | null;
  estimated_num_employees: number | null;
  city: string | null;
  country: string | null;
  phone: string | null;
  annual_revenue: number | null;
  technologies: string[];
  short_description: string | null;
  /** SEO-optimized description — supplements short_description for sector signal. May be absent on older plan responses. */
  seo_description?: string | null;
  keywords: string[];
  /**
   * L2.14: Alternative multi-value industry array — Apollo may return this instead of
   * or alongside the scalar `industry` field depending on plan/endpoint version.
   */
  industries?: string[] | null;
  /**
   * L2.14: Alternative keyword array name observed in some Apollo plan responses.
   * Redundant with `keywords` on most plans; capture both to avoid evidence loss.
   */
  organization_keywords?: string[] | null;
  /**
   * L2.14: Full-length description — longer than short_description, may be absent on
   * basic plan responses. Provides richer sector signal than the 200-char short form.
   */
  description?: string | null;
  /**
   * AGENT1-APOLLO-ENRICH-SIC-NAICS-1 — códigos SIC / NAICS de la organización.
   * Apollo Support (2026-09-24): vienen en Organization Enrichment
   * (`organizations/enrich`, `bulk_enrich`) cuando el registro los tiene; NO en
   * `mixed_companies/search`. Pueden llegar como cadenas o números.
   */
  sic_codes?: Array<string | number> | null;
  naics_codes?: Array<string | number> | null;
}

export interface ApolloPerson {
  id: string;
  first_name: string | null;
  last_name: string | null;
  title: string | null;
  email: string | null;
  linkedin_url: string | null;
  phone_numbers: { sanitized_number: string; type: string }[];
  organization: Pick<ApolloOrganization, 'id' | 'name' | 'website_url'> | null;
  // Campos opcionales adicionales que devuelve mixed_people/api_search.
  // Aditivos: no afectan a los consumidores existentes.
  seniority?: string | null;
  departments?: string[];
  subdepartments?: string[];
  headline?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  email_status?: string | null;
  /** People API Search (gratis) devuelve el apellido oculto: «Go***z». */
  last_name_obfuscated?: string | null;
  /**
   * People API Search (gratis): "Yes" o "Maybe: please request direct dial via
   * people/bulk_match". Pista de presencia; leerlo NO consume créditos (soporte
   * Apollo 2026-10-21). Ver modules/contact-enrichment/apollo-direct-phone-hint.ts.
   */
  has_direct_phone?: string | boolean | null;
  /**
   * people/match (pagado) trae el historial laboral; la búsqueda gratuita no. Se lee sólo para
   * saber el trabajo ACTUAL (CONTACT-CURRENT-EMPLOYMENT-1).
   */
  employment_history?: ApolloEmploymentHistoryEntry[] | null;
}

export interface ApolloEmploymentHistoryEntry {
  organization_id?: string | null;
  organization_name?: string | null;
  title?: string | null;
  current?: boolean | null;
  start_date?: string | null;
  end_date?: string | null;
}

// ============================================================
// Parámetros de búsqueda y enriquecimiento
// ============================================================

export interface SearchOrganizationsParams {
  q_organization_name?: string;
  /**
   * @deprecated Organization Search no lo documenta y devuelve 0 (186 de 193 resoluciones del
   * Agente 2 en 60 días). Usar `q_organization_domains_list`.
   */
  q_organization_domains?: string[];
  /** Filtro documentado por dominio, el mismo que usa el contrato del Agente 1. */
  q_organization_domains_list?: string[];
  /**
   * @deprecated Para Organization Search usar q_organization_keyword_tags (L2.11).
   * Apollo ignora silenciosamente q_keywords en /mixed_companies/search.
   * Mantener en la interfaz para compatibilidad con otros endpoints si aplica.
   */
  q_keywords?: string;
  /**
   * L2.11: Parámetro documentado de Apollo para filtrar empresas por etiquetas de keywords.
   * Reemplaza q_keywords en Organization Search (/mixed_companies/search).
   * Apollo indexa las keywords de empresa bajo este campo, no bajo q_keywords.
   */
  q_organization_keyword_tags?: string[];
  organization_industry_tag_ids?: string[];
  organization_num_employees_ranges?: string[];
  organization_locations?: string[];
  /**
   * AGENT1-APOLLO-SEEN-DOMAIN-EXCLUSION-1 — dominios que Apollo no debe devolver.
   * Documentado en la especificación oficial de Organization Search. Lo fija el
   * servidor (memoria de lo ya visto y lo ya nuestro), nunca el usuario.
   */
  not_organization_websites_list?: string[];
  per_page?: number;
  page?: number;
}

export interface EnrichOrganizationParams {
  domain: string;
  name?: string;
  /**
   * AGENT1-APOLLO-NET-NEW-PAGINATION § 18 — Apollo Support confirmó que
   * Organization Enrichment acepta domain, website_url, linkedin_url y name
   * JUNTOS para el mismo crédito. Enviar el website y el LinkedIn cuando se
   * conocen mejora la confianza del match sin costar más — sigue siendo 1
   * llamada, 1 crédito.
   */
  websiteUrl?: string;
  linkedinUrl?: string;
}

export interface SearchPeopleParams {
  q_person_name?: string;
  q_organization_name?: string;
  q_organization_domains?: string[];
  /**
   * IDs de organización de Apollo (resueltos vía Organization Search).
   * Es el filtro de organización más fiable: cuando se conoce el id real,
   * Apollo lo prioriza sobre el dominio (que puede no matchear empresas grandes).
   */
  organization_ids?: string[];
  person_titles?: string[];
  person_seniorities?: string[];
  person_department_or_subdepartments?: string[];
  person_locations?: string[];
  organization_locations?: string[];
  page?: number;
  per_page?: number;
}

export interface MatchPersonParams {
  /** Apollo person ID — identificador más fuerte; garantiza match al perfil exacto del people_search. */
  id?: string;
  first_name?: string;
  last_name?: string;
  organization_name?: string;
  email?: string;
  linkedin_url?: string;
  domain?: string;
  /** Revelar email personal. Sin este flag Apollo devuelve email: null aunque la persona exista. */
  reveal_personal_emails?: boolean;
  /** Revelar teléfono. No activar: phone reveal está desactivado por política del plan. */
  reveal_phone_number?: boolean;
  /**
   * URL pública de webhook para el reveal de teléfono ASÍNCRONO de Apollo.
   * Contrato confirmado: cuando `reveal_phone_number` es true, Apollo EXIGE
   * `webhook_url` (sin él responde HTTP 422) y entrega los teléfonos más tarde
   * por callback a esta URL; la respuesta inmediata solo trae un `request_id`.
   * Se fija únicamente en el helper de reveal (apollo-phone-reveal.ts).
   */
  webhook_url?: string;
}

export interface ApolloPhoneRevealStartResult {
  success: boolean;
  /**
   * Handle async del reveal: `phone_enrichment.request_id` (contrato confirmado
   * por Apollo Support). El request_id top-level NO se usa como handle: es traza
   * HTTP. null cuando Apollo respondió 200 pero no creó job async.
   */
  requestId?: string | null;
  /**
   * Código de error seguro cuando `success` es true pero no hubo handle async
   * ('no_async_job_created' | 'skipped_without_request_id'). null en el camino
   * feliz. Permite clasificar sin el genérico 'missing_request_id'.
   */
  noAsyncJobCode?: string | null;
  /** Metadata técnica de traza (sin PII) para provider_usage_logs. */
  trace?: ApolloPhoneRevealTraceMetadata | null;
  error?: ApolloApiError;
}

export interface ApolloSearchResult<T> {
  success: boolean;
  data?: T[];
  total?: number;
  page?: number;
  per_page?: number;
  error?: ApolloApiError;
}

export interface ApolloEnrichResult<T> {
  success: boolean;
  data?: T;
  error?: ApolloApiError;
}

// ============================================================
// Helper interno de fetch autenticado
// ============================================================

/**
 * Tiempo límite de las llamadas del Agente 2 (AGENT2-AUDIT-FIXES-1). Sin él, una respuesta
 * colgada de Apollo se comía los 300 s de la búsqueda. Sólo lo usan las funciones que lo pasan
 * explícitamente: el resto de consumidores de este cliente no cambia.
 */
export const APOLLO_AGENT2_TIMEOUT_MS = 25_000;

async function apolloFetch<T>(
  path: string,
  options: RequestInit & { timeoutMs?: number } = {}
): Promise<{
  ok: boolean;
  data?: T;
  status: number;
  errorBody?: string;
  /** Headers de la respuesta (traza técnica; los callers que no la usan la ignoran). */
  headers?: Headers;
}> {
  const apiKey = await getApolloApiKey();

  if (!apiKey) {
    return { ok: false, status: 401, errorBody: 'No API key configured' };
  }

  const { timeoutMs, ...init } = options;
  let response: Response;
  try {
    response = await fetch(`${APOLLO_BASE_URL}${path}`, {
      ...init,
      ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
      headers: {
        'X-Api-Key': apiKey,
        'Content-Type': 'application/json',
        ...init.headers,
      },
    });
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    // Sólo se traduce el tiempo límite pedido por el llamador; cualquier otro fallo de red se
    // propaga igual que antes.
    if (timeoutMs && isTimeout) {
      return { ok: false, status: 408, errorBody: `Apollo no respondió en ${Math.round(timeoutMs / 1000)} s` };
    }
    throw err;
  }

  const status = response.status;

  if (!response.ok) {
    const errorBody = await response.text().catch(() => '');
    return { ok: false, status, errorBody: errorBody.slice(0, 500), headers: response.headers };
  }

  const data = await response.json().catch(() => undefined) as T;
  return { ok: true, data, status, headers: response.headers };
}

// ============================================================
// Búsqueda de empresas
// POST https://api.apollo.io/api/v1/mixed_companies/search
//
// NOTA: Consume créditos del plan Apollo según configuración.
// No activar en UI ni flujos automáticos sin verificar límites.
// ============================================================

export async function searchApolloOrganizations(
  params: SearchOrganizationsParams
): Promise<ApolloSearchResult<ApolloOrganization>> {
  const result = await apolloFetch<{
    // Apollo returns results in `accounts` for basic plans; `organizations` is empty
    accounts?: ApolloOrganization[];
    organizations?: ApolloOrganization[];
    pagination?: { total_entries: number; page: number; per_page: number };
  }>('/api/v1/mixed_companies/search', {
    method: 'POST',
    body: JSON.stringify(params),
  });

  if (!result.ok) {
    return {
      success: false,
      error: {
        error: `HTTP_${result.status}`,
        message: result.errorBody ?? 'Error en búsqueda de empresas',
        statusCode: result.status,
      },
    };
  }

  return {
    success: true,
    data: result.data?.accounts ?? result.data?.organizations ?? [],
    total: result.data?.pagination?.total_entries,
    page: result.data?.pagination?.page,
    per_page: result.data?.pagination?.per_page,
  };
}

// ============================================================
// A1-APOLLO-WIZARD-1 — Búsqueda de empresas, una página
// POST https://api.apollo.io/api/v1/mixed_companies/search
//
// Transporte fino para el pipeline moderno del Agente 1. Devuelve el payload
// crudo, el status y los headers de cuota, y deja la interpretación a los
// módulos puros (normalizador de respuesta, taxonomía de errores, headers de
// rate limit) donde sí es testeable.
//
// Existe aparte de searchApolloOrganizations a propósito: esa función tiene
// otros consumidores (contact enrichment, diagnósticos, ruta legacy) cuyo
// comportamiento este hito no debe alterar.
//
// NOTA: consume créditos del plan Apollo. El presupuesto y la paginación los
// gobierna el llamador; aquí no se reintenta nada.
// ============================================================

/** Resultado de transporte de una página. Sin interpretación de negocio. */
export interface ApolloOrganizationsPageResponse {
  /** True si la respuesta HTTP fue 2xx. */
  ok: boolean;
  /** Status HTTP. null si el request nunca llegó a enviarse. */
  status: number | null;
  /** True si el request salió del proceso — decide si el cobro es desconocido. */
  requestSent: boolean;
  /** True si hubo 2xx pero el cuerpo no era JSON interpretable. */
  malformedBody: boolean;
  /** True si el fallo fue timeout / abort. */
  timedOut: boolean;
  /** Payload crudo sin normalizar. El normalizador decide precedencia. */
  payload: unknown;
  /** Headers de la respuesta — fuente de verdad de la cuota. */
  headers: Headers | null;
  /** Cuerpo de error truncado, para diagnóstico. */
  errorBody?: string;
}

export async function searchApolloOrganizationsPage(
  body: Record<string, unknown>,
): Promise<ApolloOrganizationsPageResponse> {
  let result: Awaited<ReturnType<typeof apolloFetch<unknown>>>;
  try {
    result = await apolloFetch<unknown>('/api/v1/mixed_companies/search', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  } catch (err: unknown) {
    // El request salió y no volvió: Apollo pudo haberlo procesado y cobrado.
    // requestSent=true hace que la taxonomía lo marque como cobro desconocido
    // en lugar de reintentarlo a ciegas.
    const isAbort =
      err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
    return {
      ok: false,
      status: null,
      requestSent: true,
      malformedBody: false,
      timedOut: isAbort,
      payload: undefined,
      headers: null,
      errorBody: err instanceof Error ? err.message.slice(0, 500) : 'unknown error',
    };
  }

  if (!result.ok) {
    // apolloFetch devuelve 401 sintético sin headers cuando no hay API key:
    // en ese caso nada salió a la red y no hay cobro posible.
    const requestSent = result.headers !== undefined;
    return {
      ok: false,
      status: result.status,
      requestSent,
      malformedBody: false,
      timedOut: false,
      payload: undefined,
      headers: result.headers ?? null,
      errorBody: result.errorBody,
    };
  }

  return {
    ok: true,
    status: result.status,
    requestSent: true,
    // apolloFetch deja data undefined cuando el JSON no parsea. Un 2xx con
    // cuerpo ilegible es una respuesta malformada, no una búsqueda vacía.
    malformedBody: result.data === undefined,
    timedOut: false,
    payload: result.data,
    headers: result.headers ?? null,
  };
}

// ============================================================
// Enriquecimiento de empresa
// GET https://api.apollo.io/api/v1/organizations/enrich
//
// NOTA: Consume créditos del plan Apollo.
// ============================================================

export async function enrichApolloOrganization(
  params: EnrichOrganizationParams
): Promise<ApolloEnrichResult<ApolloOrganization>> {
  const qs = new URLSearchParams();
  qs.set('domain', params.domain);
  if (params.name) qs.set('name', params.name);
  if (params.websiteUrl) qs.set('website_url', params.websiteUrl);
  if (params.linkedinUrl) qs.set('linkedin_url', params.linkedinUrl);

  const result = await apolloFetch<{ organization?: ApolloOrganization }>(
    `/api/v1/organizations/enrich?${qs.toString()}`,
    { method: 'GET' }
  );

  if (!result.ok) {
    return {
      success: false,
      error: {
        error: `HTTP_${result.status}`,
        message: result.errorBody ?? 'Error en enriquecimiento de empresa',
        statusCode: result.status,
      },
    };
  }

  return {
    success: true,
    data: result.data?.organization,
  };
}

// ============================================================
// Búsqueda de personas
// POST https://api.apollo.io/api/v1/mixed_people/api_search
//
// NOTA: Puede requerir Master Key según plan de Apollo.
// Consume créditos del plan. Verificar permisos antes de activar.
// ============================================================

export async function searchApolloPeople(
  params: SearchPeopleParams,
  options: { timeoutMs?: number } = {},
): Promise<ApolloSearchResult<ApolloPerson>> {
  const result = await apolloFetch<{
    people?: ApolloPerson[];
    pagination?: { total_entries: number; page: number; per_page: number };
  }>('/api/v1/mixed_people/api_search', {
    method: 'POST',
    body: JSON.stringify(params),
    timeoutMs: options.timeoutMs,
  });

  if (!result.ok) {
    return {
      success: false,
      error: {
        error: `HTTP_${result.status}`,
        message: result.errorBody ?? 'Error en búsqueda de personas',
        statusCode: result.status,
      },
    };
  }

  return {
    success: true,
    data: result.data?.people ?? [],
    total: result.data?.pagination?.total_entries,
    page: result.data?.pagination?.page,
    per_page: result.data?.pagination?.per_page,
  };
}

// ============================================================
// Búsqueda de personas — formato documentado (AGENT2-APOLLO-PEOPLE-SEARCH-V2-1)
// POST https://api.apollo.io/api/v1/mixed_people/api_search?person_titles[]=…
//
// La referencia oficial (docs.apollo.io/reference/people-api-search, leída 20-10)
// define TODOS los filtros como parámetros de URL con sufijo `[]` y ningún cuerpo.
// Tampoco existen ahí `person_department_or_subdepartments`, `q_organization_domains`
// ni `q_organization_name`, que la versión anterior manda en un cuerpo JSON. Gratis
// (0 créditos), igual que la anterior. No devuelve correo ni teléfono, y el apellido
// llega oculto (`last_name_obfuscated`): eso lo completa people/match, que sí cobra.
// ============================================================

export interface PeopleApiSearchQuery {
  organization_ids?: string[];
  q_organization_domains_list?: string[];
  person_titles?: string[];
  include_similar_titles?: boolean;
  person_seniorities?: string[];
  person_locations?: string[];
  page?: number;
  per_page?: number;
}

/** Arma la query string con la forma documentada: `clave[]=valor` repetido para listas. */
export function buildPeopleApiSearchQueryString(query: PeopleApiSearchQuery): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query) as Array<[string, unknown]>) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        const text = String(item).trim();
        if (text) params.append(`${key}[]`, text);
      }
      continue;
    }
    params.append(key, String(value));
  }
  return params.toString();
}

export async function searchApolloPeopleByQuery(
  query: PeopleApiSearchQuery,
): Promise<ApolloSearchResult<ApolloPerson>> {
  const result = await apolloFetch<{
    people?: ApolloPerson[];
    pagination?: { total_entries: number; page: number; per_page: number };
    total_entries?: number;
  }>(`/api/v1/mixed_people/api_search?${buildPeopleApiSearchQueryString(query)}`, {
    method: 'POST',
    timeoutMs: APOLLO_AGENT2_TIMEOUT_MS,
  });

  if (!result.ok) {
    return {
      success: false,
      error: {
        error: `HTTP_${result.status}`,
        message: result.errorBody ?? 'Error en búsqueda de personas',
        statusCode: result.status,
      },
    };
  }

  return {
    success: true,
    data: result.data?.people ?? [],
    total: result.data?.pagination?.total_entries ?? result.data?.total_entries,
    page: result.data?.pagination?.page,
    per_page: result.data?.pagination?.per_page,
  };
}

// ============================================================
// Enriquecimiento de persona
// POST https://api.apollo.io/api/v1/people/match
//
// NOTA: Consume créditos del plan Apollo.
// ============================================================

export async function matchApolloPerson(
  params: MatchPersonParams
): Promise<ApolloEnrichResult<ApolloPerson>> {
  const result = await apolloFetch<{ person?: ApolloPerson }>(
    '/api/v1/people/match',
    {
      method: 'POST',
      body: JSON.stringify(params),
      timeoutMs: APOLLO_AGENT2_TIMEOUT_MS,
    }
  );

  if (!result.ok) {
    return {
      success: false,
      error: {
        error: `HTTP_${result.status}`,
        message: result.errorBody ?? 'Error en enriquecimiento de persona',
        statusCode: result.status,
      },
    };
  }

  return {
    success: true,
    data: result.data?.person,
  };
}

// ============================================================
// Inicio de reveal de teléfono ASÍNCRONO
// POST https://api.apollo.io/api/v1/people/match  (con webhook_url)
//
// NOTA: El teléfono NO llega aquí. Contrato confirmado por Apollo Support:
//   * El handle async correcto es `response.body.phone_enrichment.request_id`.
//     Apollo entrega los teléfonos más tarde por callback al webhook_url usando
//     ese handle.
//   * El `request_id` de nivel superior del body NO es el handle async: es traza
//     HTTP (equivale al header x-http-request-id). NUNCA se usa para poll/webhook.
//   * HTTP 200 sin `phone_enrichment` ⇒ no se creó job async: no webhook, no
//     pending, no créditos (se clasifica como 'no_async_job_created').
//
// Esta función NO lee teléfonos de la respuesta: devuelve solo el handle async y
// metadata técnica de traza (sin PII). Envía un `X-Transaction-Id` propio (UUID)
// que Apollo refleja en `x-transaction-id` y loguea server-side. El reveal real
// sigue gated por ENABLE_APOLLO_PHONE_REVEAL.
// ============================================================

export async function startApolloPhoneReveal(
  params: MatchPersonParams
): Promise<ApolloPhoneRevealStartResult> {
  // UUID de correlación propio por intento (server-side). Apollo lo refleja en
  // x-transaction-id y lo loguea; nos permite cruzar trazas con Apollo Support.
  // El MISMO UUID se usa como `ref` opaco del webhook_url para correlación
  // robusta del callback (Apollo no garantiza request_id en el payload). Así
  // sellup_transaction_id === webhook_ref por intento (ambos sin PII).
  const outboundTransactionId = randomUUID();
  const webhookRef = outboundTransactionId;

  // Añade `?ref=<uuid>` preservando el `token` existente, vía URL API (no se
  // pre-encodea la URL completa). Inmutable: no muta `params`.
  const outboundParams: MatchPersonParams =
    typeof params.webhook_url === 'string' && params.webhook_url
      ? { ...params, webhook_url: appendOpaqueWebhookRef(params.webhook_url, webhookRef) }
      : params;

  const result = await apolloFetch<ApolloPhoneRevealStartBody>(
    '/api/v1/people/match',
    {
      method: 'POST',
      body: JSON.stringify(outboundParams),
      headers: { [OUTBOUND_TRANSACTION_HEADER]: outboundTransactionId },
    }
  );

  if (!result.ok) {
    return {
      success: false,
      error: {
        error: `HTTP_${result.status}`,
        message: result.errorBody ?? 'Error al iniciar el reveal de teléfono',
        statusCode: result.status,
      },
    };
  }

  const headers = result.headers;
  const interpretation = interpretApolloPhoneRevealStartResponse({
    body: result.data ?? null,
    getHeader: (name) => (headers ? headers.get(name) : null),
    outboundTransactionId,
    webhookRef,
  });

  return {
    success: true,
    requestId: interpretation.asyncRequestId,
    noAsyncJobCode: interpretation.noAsyncJobCode,
    trace: interpretation.trace,
  };
}

// ============================================================
// Búsqueda extendida — waterfall de Apollo (correo o teléfono)
// POST /api/v1/people/match con `run_waterfall_email` o `run_waterfall_phone`.
//
// Apollo exige `webhook_url` y responde al instante sólo `waterfall.status`
// ('accepted' | 'failed') y el `request_id_str`; el dato y los créditos
// (`credits_consumed`) llegan después por webhook. Las fuentes las define el
// admin en Apollo (Ajustes › Waterfall enrichment). Devuelve HTTP + body sin
// interpretar: lo lee `interpretWaterfallStart` (núcleo puro).
// ============================================================

export interface ApolloWaterfallMatchParams {
  id?: string;
  linkedin_url?: string;
  email?: string;
  first_name?: string;
  last_name?: string;
  organization_name?: string;
  domain?: string;
  run_waterfall_email?: boolean;
  run_waterfall_phone?: boolean;
  webhook_url: string;
}

export async function startApolloWaterfallMatch(
  params: ApolloWaterfallMatchParams,
): Promise<{ status: number; body: unknown; errorBody: string | null }> {
  const result = await apolloFetch<unknown>('/api/v1/people/match', {
    method: 'POST',
    body: JSON.stringify(params),
    timeoutMs: APOLLO_AGENT2_TIMEOUT_MS,
  });
  return { status: result.status, body: result.ok ? (result.data ?? null) : null, errorBody: result.errorBody ?? null };
}

// ============================================================
// Phone reveal — RECOVERY del resultado (GET webhook_result)
// GET https://api.apollo.io/api/v1/webhook_result/{apollo_http_request_id}
//
// Recupera el payload que un webhook perdido habría entregado. NO crea un reveal,
// NO llama a /people/match y NO consume créditos nuevos: solo lee un resultado ya
// producido. `recoveryRequestId` es el request_id top-level / x-http-request-id
// (signed 64-bit int como string, p.ej. `-4594297923800105423`), NUNCA el
// phone_enrichment.request_id (ese devuelve 404 aquí).
//
// Auth: X-Api-Key (requiere scope `webhook_result_read` o Master key) → 401/403.
// Este helper es de bajo nivel: devuelve solo el status HTTP y el body parseado
// (o null). NO clasifica, NO imprime el body y NO extrae PII: el caller
// (runtime admin-gated) mapea el status con `classifyWebhookResultHttpStatus` y
// pasa el payload al recovery core. NADIE lo cablea automáticamente (no hay job).
// ============================================================

export async function fetchApolloPhoneRevealWebhookResult(
  recoveryRequestId: string,
): Promise<{ status: number; body: unknown }> {
  const path = `/api/v1/webhook_result/${encodeURIComponent(recoveryRequestId)}`;
  const result = await apolloFetch<unknown>(path, { method: 'GET' });
  return { status: result.status, body: result.ok ? (result.data ?? null) : null };
}
