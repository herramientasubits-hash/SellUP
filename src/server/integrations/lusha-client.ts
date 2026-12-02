/**
 * Lusha API Client
 *
 * Capa de integración con la API de Lusha.
 * Todos los métodos requieren que la API Key esté configurada en Vault.
 *
 * Autenticación oficial: header "api_key: {value}"
 * Base URL: https://api.lusha.com
 *
 * IMPORTANTE: Los métodos de enriquecimiento y prospección consumen
 * créditos del plan de Lusha. Verificar límites antes de invocar en producción.
 *
 * Estado de implementación:
 *   ✅ testLushaHealth         — Activo. No consume créditos de enriquecimiento.
 *   🔜 enrichLushaPerson       — Preparado. Consume créditos.
 *   🔜 enrichLushaCompany      — Preparado. Consume créditos.
 *   🔜 searchLushaPeople       — Preparado. Consume créditos (plan Prospecting).
 *   🔜 searchLushaCompanies    — Preparado. Consume créditos (plan Prospecting).
 */

import { getLushaApiKey } from '@/server/services/lusha-connection';
import {
  classifyLushaProspectingOutcome,
  lushaBillingSettledFromParsedCredits,
  type LushaProspectingOutcome,
} from '@/server/integrations/lusha-prospecting-failure-taxonomy';
import {
  emptyLushaRateLimitSnapshot,
  parseLushaRateLimitHeaders,
  readLushaProviderRequestId,
  type LushaRateLimitSnapshot,
} from '@/server/integrations/lusha-rate-limit-headers';
// AGENT1-LUSHA-CUT-L5 §§ 20, 21 — los límites que el PROVEEDOR publica, en su
// único dueño. Módulo puro: sin env, sin red, sin DB.
import {
  exceedsLushaProspectingResultWindow,
  isDispatchableLushaProspectingPage,
  isDispatchableLushaProspectingPageSize,
  LUSHA_PROSPECTING_MAX_PAGE_SIZE,
  LUSHA_PROSPECTING_MAX_PROVIDER_PAGE_INDEX,
  LUSHA_PROSPECTING_MAX_PROVIDER_RESULTS,
  LUSHA_PROSPECTING_MIN_PAGE_SIZE,
} from '@/server/integrations/lusha-prospecting-contract';

const LUSHA_BASE_URL = 'https://api.lusha.com';

// ============================================================
// Error codes — mapeados desde HTTP status de Lusha
// ============================================================

export type LushaApiErrorCode =
  | 'provider_auth_error'
  | 'insufficient_credits'
  | 'feature_unavailable'
  | 'rate_limited'
  | 'compliance_blocked'
  | 'provider_error'
  | 'provider_timeout';

export function mapLushaHttpError(status: number): LushaApiErrorCode {
  if (status === 401) return 'provider_auth_error';
  if (status === 402) return 'insufficient_credits';
  if (status === 403) return 'feature_unavailable';
  if (status === 429) return 'rate_limited';
  if (status === 451) return 'compliance_blocked';
  return 'provider_error';
}

// ============================================================
// Tipos base
// ============================================================

export interface LushaApiError {
  error: string;
  message: string;
  statusCode?: number;
}

export interface LushaPerson {
  id?: string;
  firstName?: string | null;
  lastName?: string | null;
  jobTitle?: string | null;
  emails?: { email: string; emailType?: string }[];
  phoneNumbers?: { localizedNumber?: string; countryCode?: string; type?: string }[];
  linkedinUrl?: string | null;
  company?: LushaCompany | null;
}

export interface LushaCompany {
  id?: string;
  name?: string | null;
  domain?: string | null;
  linkedinUrl?: string | null;
  industry?: string | null;
  employeeCount?: number | null;
  country?: string | null;
  city?: string | null;
  phone?: string | null;
}

export interface LushaEnrichResult<T> {
  success: boolean;
  data?: T;
  error?: LushaApiError;
}

export interface LushaSearchResult<T> {
  success: boolean;
  data?: T[];
  total?: number;
  error?: LushaApiError;
}

// ============================================================
// Parámetros de enriquecimiento y búsqueda
// ============================================================

export interface EnrichLushaPersonParams {
  firstName?: string;
  lastName?: string;
  company?: string;
  linkedinUrl?: string;
  emailAddress?: string;
}

export interface EnrichLushaCompanyParams {
  domain?: string;
  name?: string;
}

export interface SearchLushaPeopleParams {
  jobTitle?: string[];
  company?: string;
  country?: string;
  department?: string;
  limit?: number;
}

export interface SearchLushaCompaniesParams {
  name?: string;
  domain?: string;
  industry?: string;
  country?: string;
  minEmployees?: number;
  maxEmployees?: number;
  limit?: number;
}

// ============================================================
// Helper interno de fetch autenticado
// ============================================================

async function lushaFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<{ ok: boolean; data?: T; status: number; errorBody?: string }> {
  const apiKey = await getLushaApiKey();

  if (!apiKey) {
    return { ok: false, status: 401, errorBody: 'No API key configured' };
  }

  const isPost = options.method === 'POST';
  const response = await fetch(`${LUSHA_BASE_URL}${path}`, {
    ...options,
    headers: {
      'api_key': apiKey.trim(),
      ...(isPost ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });

  const status = response.status;

  if (!response.ok) {
    const errorBody = await response.text().catch(() => '');
    return { ok: false, status, errorBody: errorBody.slice(0, 500) };
  }

  const data = await response.json().catch(() => undefined) as T;
  return { ok: true, data, status };
}

// ============================================================
// Enriquecimiento de persona
// GET https://api.lusha.com/person
//
// NOTA: Consume créditos del plan Lusha según configuración.
// No activar en UI ni flujos automáticos sin verificar límites.
// ============================================================

export async function enrichLushaPerson(
  params: EnrichLushaPersonParams
): Promise<LushaEnrichResult<LushaPerson>> {
  const qs = new URLSearchParams();
  if (params.firstName) qs.set('firstName', params.firstName);
  if (params.lastName) qs.set('lastName', params.lastName);
  if (params.company) qs.set('company', params.company);
  if (params.linkedinUrl) qs.set('linkedinUrl', params.linkedinUrl);
  if (params.emailAddress) qs.set('emailAddress', params.emailAddress);

  const result = await lushaFetch<LushaPerson>(`/person?${qs.toString()}`, {
    method: 'GET',
  });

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

  return { success: true, data: result.data };
}

// ============================================================
// Enriquecimiento de empresa
// GET https://api.lusha.com/company
//
// NOTA: Consume créditos del plan Lusha.
// ============================================================

export async function enrichLushaCompany(
  params: EnrichLushaCompanyParams
): Promise<LushaEnrichResult<LushaCompany>> {
  const qs = new URLSearchParams();
  if (params.domain) qs.set('domain', params.domain);
  if (params.name) qs.set('name', params.name);

  const result = await lushaFetch<LushaCompany>(`/v2/company?${qs.toString()}`, {
    method: 'GET',
  });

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

  return { success: true, data: result.data };
}

// ============================================================
// Búsqueda de personas (Prospecting API)
// POST https://api.lusha.com/prospecting/search/contacts
//
// NOTA: Requiere plan de Prospecting en Lusha. Consume créditos.
// Verificar plan y permisos antes de activar.
// ============================================================

export async function searchLushaPeople(
  params: SearchLushaPeopleParams
): Promise<LushaSearchResult<LushaPerson>> {
  const result = await lushaFetch<{ contacts?: LushaPerson[]; total?: number }>(
    '/prospecting/search/contacts',
    {
      method: 'POST',
      body: JSON.stringify(params),
    }
  );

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
    data: result.data?.contacts ?? [],
    total: result.data?.total,
  };
}

// ============================================================
// Contact Search V3 — Agente 2A · 17B.4C
// POST https://api.lusha.com/v3/contacts/search
//
// BÚSQUEDA PREVIEW SIN REVEAL. No devuelve emails ni teléfonos.
// No crea candidatos. No inserta provider_usage_logs.
// No usar enrich ni search-and-enrich en este endpoint.
// ============================================================

export type LushaContactSearchRequest = {
  contacts: Array<{
    firstName?: string;
    lastName?: string;
    fullName?: string;
    linkedinUrl?: string;
    email?: string;
    companyName?: string;
    companyDomain?: string;
  }>;
  signals?: string[];
};

export type LushaContactSearchResult = {
  ok: boolean;
  status:
    | 'success'
    | 'no_results'
    | 'provider_auth_error'
    | 'insufficient_credits'
    | 'feature_unavailable'
    | 'rate_limited'
    | 'compliance_blocked'
    | 'provider_error'
    | 'provider_timeout';
  httpStatus?: number;
  requestId?: string | null;
  rateLimit?: Record<string, string | null>;
  resultsReturned: number;
  /**
   * Créditos que Lusha cobró por la petición. Lusha v3 los manda en
   * `billing.creditsCharged` (no a nivel superior). null ⇒ no lo informó; nunca 0 inventado.
   */
  creditsCharged?: number | null;
  /** Nombres y tipos de los campos de `billing` (sin valores), para auditar el formato. */
  billingShape?: Record<string, string> | null;
  /** `billing.lowBalance`: a la cuenta de Lusha le quedan pocos créditos. */
  lowBalance?: boolean;
  /** Filas que Lusha devolvió con `error` (p. ej. NOT_FOUND): no son resultados. */
  notFoundCount?: number;
  rawShape?: Record<string, unknown>;
  sanitizedResults?: Array<{
    id: string | null;
    fullName: string | null;
    title: string | null;
    companyName: string | null;
    companyDomain: string | null;
    linkedinUrl: string | null;
    has: unknown;
    canReveal: unknown;
  }>;
  errorMessage?: string;
};

export async function searchLushaContactsV3(input: {
  apiKey: string;
  timeoutMs: number;
  contacts: Array<{
    firstName?: string;
    lastName?: string;
    fullName?: string;
    linkedinUrl?: string;
    email?: string;
    companyName?: string;
    companyDomain?: string;
  }>;
}): Promise<LushaContactSearchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);

  try {
    const body: LushaContactSearchRequest = {
      contacts: input.contacts,
    };

    const response = await fetch(`${LUSHA_BASE_URL}/v3/contacts/search`, {
      method: 'POST',
      headers: {
        'api_key': input.apiKey.trim(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    clearTimeout(timer);

    const rateLimit: Record<string, string | null> = {
      limit: response.headers.get('x-ratelimit-limit'),
      remaining: response.headers.get('x-ratelimit-remaining'),
      reset: response.headers.get('x-ratelimit-reset'),
    };
    const headerRequestId = response.headers.get('x-request-id');

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      return {
        ok: false,
        status: mapLushaHttpError(response.status),
        httpStatus: response.status,
        resultsReturned: 0,
        rateLimit,
        requestId: headerRequestId,
        errorMessage: errorBody.slice(0, 300) || undefined,
      };
    }

    const raw = await response.json().catch(() => ({})) as Record<string, unknown>;

    // Lusha V3 real response uses "results" key (confirmed 17B.4C live test)
    const contacts = Array.isArray(raw['results'])
      ? (raw['results'] as Record<string, unknown>[])
      : Array.isArray(raw['contacts'])
        ? (raw['contacts'] as Record<string, unknown>[])
        : Array.isArray(raw['data'])
          ? (raw['data'] as Record<string, unknown>[])
          : [];

    // requestId may come in body (Lusha V3) or header
    const requestId =
      typeof raw['requestId'] === 'string' ? raw['requestId'] : headerRequestId;

    // LUSHA-BILLING-1 — Lusha v3 manda el cobro en `billing.creditsCharged`. Leerlo solo a
    // nivel superior dejaba `credits_used = NULL` en TODA búsqueda, y el presupuesto por
    // persona cuenta NULL como 0: las búsquedas de Lusha no restaban del cupo de nadie.
    // Mismo helper que ya usa el enrich.
    const creditsCharged = extractTopLevelCreditsCharged(raw);
    const { billingShape } = extractLushaBilling(raw['billing']);
    const billingObj =
      raw['billing'] && typeof raw['billing'] === 'object' && !Array.isArray(raw['billing'])
        ? (raw['billing'] as Record<string, unknown>)
        : null;
    const lowBalance = billingObj?.['lowBalance'] === true;

    // Lusha devuelve una fila por persona pedida; las que no encuentra vienen con `error`
    // (NOT_FOUND…). No son resultados: contarlas inflaba `results_returned` y marcaba
    // «success» una búsqueda que no encontró a nadie.
    const found = contacts.filter((c) => !c['error']);
    const notFoundCount = contacts.length - found.length;

    if (found.length === 0) {
      return {
        ok: true,
        status: 'no_results',
        httpStatus: response.status,
        resultsReturned: 0,
        creditsCharged,
        billingShape,
        lowBalance,
        notFoundCount,
        rawShape: buildRawShape(raw),
        rateLimit,
        requestId,
      };
    }

    const sanitizedResults = found.map((c) => ({
      id: typeof c['id'] === 'string' ? c['id'] : null,
      fullName: pickString(c, ['fullName', 'name', 'full_name']) ?? null,
      title: pickString(c, ['title', 'jobTitle', 'job_title']) ?? null,
      companyName: pickString(c, ['companyName', 'company_name', 'company']) ?? null,
      companyDomain: pickString(c, ['companyDomain', 'company_domain', 'domain']) ?? null,
      linkedinUrl: pickString(c, ['linkedinUrl', 'linkedin_url', 'linkedin']) ?? null,
      has: c['has'] ?? null,
      canReveal: c['canReveal'] ?? null,
      // emails and phones deliberately omitted
    }));

    return {
      ok: true,
      status: 'success',
      httpStatus: response.status,
      resultsReturned: sanitizedResults.length,
      creditsCharged,
      billingShape,
      lowBalance,
      notFoundCount,
      rawShape: buildRawShape(raw),
      sanitizedResults,
      rateLimit,
      requestId,
    };
  } catch (err: unknown) {
    clearTimeout(timer);
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: isTimeout ? 'provider_timeout' : 'provider_error',
      resultsReturned: 0,
      errorMessage: isTimeout
        ? 'Request timed out'
        : err instanceof Error ? err.message : 'Unknown error',
    };
  }
}

function pickString(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    if (typeof obj[k] === 'string' && obj[k]) return obj[k] as string;
  }
  return undefined;
}

/** Devuelve el valor como objeto plano, o null si no es un objeto usable. */
function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function buildRawShape(raw: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(raw).map((k) => [k, typeof raw[k]])
  );
}

// ============================================================
// Account Usage — health check seguro (Agente 2A · 17B.4A)
// GET https://api.lusha.com/v3/account/usage
//
// No consume créditos. No busca personas. No revela emails/teléfonos.
// Usado exclusivamente para diagnóstico y health check de cuenta.
// ============================================================

export type LushaAccountUsageResult = {
  ok: boolean;
  status: 'success' | 'provider_auth_error' | 'insufficient_credits' | 'feature_unavailable' | 'rate_limited' | 'compliance_blocked' | 'provider_error' | 'provider_timeout';
  httpStatus?: number;
  usage?: unknown;
  billing?: unknown;
  rateLimit?: Record<string, string | null>;
  requestId?: string | null;
  errorMessage?: string;
};

export async function getLushaAccountUsage(input: {
  apiKey: string;
  timeoutMs: number;
}): Promise<LushaAccountUsageResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);

  try {
    const response = await fetch(`${LUSHA_BASE_URL}/v3/account/usage`, {
      method: 'GET',
      headers: { 'api_key': input.apiKey.trim() },
      signal: controller.signal,
    });

    clearTimeout(timer);

    const rateLimit: Record<string, string | null> = {
      limit: response.headers.get('x-ratelimit-limit'),
      remaining: response.headers.get('x-ratelimit-remaining'),
      reset: response.headers.get('x-ratelimit-reset'),
    };
    const requestId = response.headers.get('x-request-id');

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      return {
        ok: false,
        status: mapLushaHttpError(response.status),
        httpStatus: response.status,
        rateLimit,
        requestId,
        errorMessage: errorBody.slice(0, 300) || undefined,
      };
    }

    const body = await response.json().catch(() => ({})) as Record<string, unknown>;

    return {
      ok: true,
      status: 'success',
      httpStatus: response.status,
      usage: body['usage'] ?? body,
      billing: body['billing'] ?? undefined,
      rateLimit,
      requestId,
    };
  } catch (err: unknown) {
    clearTimeout(timer);
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: isTimeout ? 'provider_timeout' : 'provider_error',
      errorMessage: isTimeout ? 'Request timed out' : (err instanceof Error ? err.message : 'Unknown error'),
    };
  }
}

// ============================================================
// Contact Enrich V3 — Agente 2A · 17B.4E
// POST https://api.lusha.com/v3/contacts/enrich
//
// REVEAL EMAIL CONTROLADO. Solo emails. Nunca phones.
// reveal: ["emails"] es obligatorio y nunca puede estar vacío.
// No crea candidatos. No inserta provider_usage_logs.
// No usa search-and-enrich. El ID viene del search previo (17B.4D).
// ============================================================

// Note: /v3/contacts/enrich uses "ids" (not "contacts") — confirmed live 17B.4E
export type LushaContactEnrichRequest = {
  ids: Array<string>;
  reveal: Array<'emails'>;
};

export type LushaContactEnrichResult = {
  ok: boolean;
  status:
    | 'success'
    | 'no_results'
    | 'provider_auth_error'
    | 'insufficient_credits'
    | 'feature_unavailable'
    | 'rate_limited'
    | 'compliance_blocked'
    | 'provider_error'
    | 'provider_timeout';
  httpStatus?: number;
  requestId?: string | null;
  rateLimit?: Record<string, string | null>;
  resultsReturned: number;
  creditsCharged?: number | null;
  billingShape?: Record<string, string> | null;
  rawShape?: Record<string, unknown>;
  sanitizedResults?: Array<{
    id: string | null;
    hasEmail: boolean;
    emailType?: string | null;
    emailDomain?: string | null;
    hasPhone: false;
    firstName?: string | null;
    lastName?: string | null;
    fullName?: string | null;
    title?: string | null;
    companyName?: string | null;
    companyDomain?: string | null;
    linkedinUrl?: string | null;
    availableFields?: unknown;
    /** For DB storage only. NEVER log or expose in reports. */
    internalEmail?: string | null;
  }>;
  errorMessage?: string;
};

function extractEmailDomain(email: string | null | undefined): string | null {
  if (!email || typeof email !== 'string') return null;
  const at = email.indexOf('@');
  if (at < 0) return null;
  return email.slice(at + 1).toLowerCase() || null;
}

// ============================================================
// Helpers puros para estructuras anidadas de Lusha V3 — 17B.4F
// ============================================================

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readNestedString(obj: unknown, keys: string[]): string | null {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;
  for (const k of keys) {
    const v = readString(o[k]);
    if (v) return v;
  }
  return null;
}

export function extractLushaJobTitle(value: unknown): string | null {
  const flat = readString(value);
  if (flat) return flat;
  return readNestedString(value, ['title', 'name', 'value']);
}

export function extractLushaCompanyName(value: unknown): string | null {
  const flat = readString(value);
  if (flat) return flat;
  return readNestedString(value, ['name', 'companyName']);
}

export function extractLushaCompanyDomain(value: unknown): string | null {
  const flat = readString(value);
  if (flat) return flat;
  return readNestedString(value, ['domain', 'companyDomain', 'website']);
}

export function extractLushaLinkedinUrl(c: Record<string, unknown>): string | null {
  const direct = pickString(c, ['linkedinUrl', 'linkedin_url', 'linkedin']);
  if (direct) return direct;

  const sl = c['socialLinks'];
  if (sl && typeof sl === 'object' && !Array.isArray(sl)) {
    const slObj = sl as Record<string, unknown>;
    const fromObj = pickString(slObj, ['linkedin', 'linkedinUrl', 'linkedin_url']);
    if (fromObj) return fromObj;
  }

  if (Array.isArray(sl)) {
    for (const item of sl as unknown[]) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      const type = readString(entry['type'])?.toLowerCase();
      if (type === 'linkedin') {
        const url = readString(entry['url']) ?? readString(entry['value']);
        if (url) return url;
      }
    }
  }

  return null;
}

export function extractEmailInfoFromLushaEmails(value: unknown): {
  hasEmail: boolean;
  emailType: string | null;
  emailDomain: string | null;
} {
  const emails = Array.isArray(value) ? (value as unknown[]) : [];
  if (emails.length === 0) return { hasEmail: false, emailType: null, emailDomain: null };

  const first = emails[0];
  if (!first || typeof first !== 'object') return { hasEmail: false, emailType: null, emailDomain: null };

  const entry = first as Record<string, unknown>;
  const emailStr = readString(entry['email']) ?? readString(entry['emailAddress']);
  if (!emailStr) return { hasEmail: false, emailType: null, emailDomain: null };

  const emailType = readString(entry['type']) ?? readString(entry['emailType']);
  return { hasEmail: true, emailType, emailDomain: extractEmailDomain(emailStr) };
}

export function extractLushaBilling(value: unknown): {
  creditsCharged: number | null;
  billingShape: Record<string, string> | null;
} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { creditsCharged: null, billingShape: null };
  }

  const b = value as Record<string, unknown>;

  let charged: number | null = null;
  if (typeof b['creditsCharged'] === 'number') {
    charged = b['creditsCharged'];
  } else if (typeof b['credits'] === 'number') {
    charged = b['credits'];
  } else if (b['cost'] && typeof b['cost'] === 'object') {
    const cost = b['cost'] as Record<string, unknown>;
    if (typeof cost['credits'] === 'number') charged = cost['credits'];
  } else if (b['reveals'] && typeof b['reveals'] === 'object') {
    const rev = b['reveals'] as Record<string, unknown>;
    if (rev['email'] && typeof rev['email'] === 'object') {
      const emailRev = rev['email'] as Record<string, unknown>;
      if (typeof emailRev['credits'] === 'number') charged = emailRev['credits'];
    }
  }

  const billingShape = Object.fromEntries(
    Object.keys(b).map(k => [k, typeof b[k]])
  ) as Record<string, string>;

  return { creditsCharged: charged, billingShape };
}

function extractLushaEnrichContacts(raw: Record<string, unknown>): Record<string, unknown>[] {
  // results as array (live confirmed 17B.4E)
  if (Array.isArray(raw['results'])) {
    return raw['results'] as Record<string, unknown>[];
  }
  // results as object with contacts key (per spec mock 17B.4F)
  if (raw['results'] && typeof raw['results'] === 'object') {
    const resultsObj = raw['results'] as Record<string, unknown>;
    if (Array.isArray(resultsObj['contacts'])) {
      return resultsObj['contacts'] as Record<string, unknown>[];
    }
  }
  if (Array.isArray(raw['contacts'])) return raw['contacts'] as Record<string, unknown>[];
  if (Array.isArray(raw['data'])) return raw['data'] as Record<string, unknown>[];
  return [];
}

function extractTopLevelCreditsCharged(raw: Record<string, unknown>): number | null {
  if (typeof raw['creditsCharged'] === 'number') return raw['creditsCharged'];
  const { creditsCharged } = extractLushaBilling(raw['billing']);
  return creditsCharged;
}

export async function enrichLushaContactsV3(input: {
  apiKey: string;
  timeoutMs: number;
  contacts: Array<{ id: string }>;
  reveal: Array<'emails'>;
}): Promise<LushaContactEnrichResult> {
  // Guardrails — rechazar antes de llamar API
  if (input.reveal.length === 0) {
    return { ok: false, status: 'provider_error', resultsReturned: 0, errorMessage: 'reveal must not be empty' };
  }
  if ((input.reveal as string[]).includes('phones')) {
    return { ok: false, status: 'provider_error', resultsReturned: 0, errorMessage: 'reveal must not include phones' };
  }
  if (input.contacts.length !== 1) {
    return { ok: false, status: 'provider_error', resultsReturned: 0, errorMessage: 'exactly 1 contact required for this operation' };
  }
  const ids = input.contacts.map(c => c.id);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);

  try {
    const body: LushaContactEnrichRequest = {
      ids,
      reveal: input.reveal,
    };

    const response = await fetch(`${LUSHA_BASE_URL}/v3/contacts/enrich`, {
      method: 'POST',
      headers: {
        'api_key': input.apiKey.trim(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    clearTimeout(timer);

    const rateLimit: Record<string, string | null> = {
      limit: response.headers.get('x-ratelimit-limit'),
      remaining: response.headers.get('x-ratelimit-remaining'),
      reset: response.headers.get('x-ratelimit-reset'),
    };
    const headerRequestId = response.headers.get('x-request-id');

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      return {
        ok: false,
        status: mapLushaHttpError(response.status),
        httpStatus: response.status,
        resultsReturned: 0,
        rateLimit,
        requestId: headerRequestId,
        errorMessage: errorBody.slice(0, 300) || undefined,
      };
    }

    const raw = await response.json().catch(() => ({})) as Record<string, unknown>;

    const contacts = extractLushaEnrichContacts(raw);

    const requestId =
      typeof raw['requestId'] === 'string' ? raw['requestId'] : headerRequestId;

    const creditsCharged = extractTopLevelCreditsCharged(raw);
    const { billingShape } = extractLushaBilling(raw['billing']);

    if (contacts.length === 0) {
      return {
        ok: true,
        status: 'no_results',
        httpStatus: response.status,
        resultsReturned: 0,
        creditsCharged,
        billingShape,
        rawShape: buildRawShape(raw),
        rateLimit,
        requestId,
      };
    }

    const sanitizedResults = contacts.map((c) => {
      const emails = Array.isArray(c['emails']) ? (c['emails'] as unknown[]) : [];
      const { hasEmail, emailType, emailDomain } = extractEmailInfoFromLushaEmails(emails);

      // Extract actual email for DB storage only — NEVER log or print
      let internalEmail: string | null = null;
      if (emails.length > 0) {
        const first = emails[0];
        if (first && typeof first === 'object') {
          const entry = first as Record<string, unknown>;
          const emailStr =
            (typeof entry['email'] === 'string' && entry['email'].trim()) ? entry['email'].trim()
            : (typeof entry['emailAddress'] === 'string' && entry['emailAddress'].trim()) ? entry['emailAddress'].trim()
            : null;
          internalEmail = emailStr;
        }
      }

      // Company may be nested object or string
      const companyVal = c['company'];
      const companyName =
        pickString(c, ['companyName', 'company_name']) ??
        extractLushaCompanyName(companyVal);
      const companyDomain =
        pickString(c, ['companyDomain', 'company_domain']) ??
        extractLushaCompanyDomain(companyVal);

      return {
        id: typeof c['id'] === 'string' ? c['id'] : null,
        hasEmail,
        emailType: emailType ?? null,
        emailDomain,
        hasPhone: false as const, // Phone reveal disabled; never expose phones
        firstName: pickString(c, ['firstName', 'first_name']) ?? null,
        lastName: pickString(c, ['lastName', 'last_name']) ?? null,
        fullName: pickString(c, ['fullName', 'name', 'full_name']) ?? null,
        title: extractLushaJobTitle(c['jobTitle']) ?? pickString(c, ['title', 'job_title']) ?? null,
        companyName: companyName ?? null,
        companyDomain: companyDomain ?? null,
        linkedinUrl: extractLushaLinkedinUrl(c),
        availableFields: c['has'] ?? undefined,
        internalEmail,
      };
    });

    return {
      ok: true,
      status: 'success',
      httpStatus: response.status,
      resultsReturned: sanitizedResults.length,
      creditsCharged,
      billingShape,
      rawShape: buildRawShape(raw),
      sanitizedResults,
      rateLimit,
      requestId,
    };
  } catch (err: unknown) {
    clearTimeout(timer);
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: isTimeout ? 'provider_timeout' : 'provider_error',
      resultsReturned: 0,
      errorMessage: isTimeout
        ? 'Request timed out'
        : err instanceof Error ? err.message : 'Unknown error',
    };
  }
}

// ============================================================
// Contact Prospecting V3 — 17B.4W
// POST https://api.lusha.com/v3/contacts/prospecting
//
// Confirmed from Lusha V3 Migration Guide: V2 /prospecting/contact/search
// → V3 /v3/contacts/prospecting ("small request body update").
//
// Response shape confirmed from official Lusha Prospecting Reference (17B.4W):
//   requestId, currentPage, pageLength, totalResults, contacts[].
//   Per-contact: contactId, name, jobTitle, companyId, companyName, fqdn,
//   isShown, hasDepartment, hasSeniority, hasSocialLink, hasEmails,
//   hasWorkEmail, hasPhones.
//
// Request filter field names (contacts.include.departments, seniority,
// jobTitles, locations, existingDataPoints) confirmed from official reference.
// Company filter field names (companies.include.names, domains) derived from
// analogous /v3/companies/prospecting pattern (confirmed Q3F) — not live-tested
// for contacts prospecting as of 17B.4W.
//
// NOT CONNECTED TO PRODUCTION. No live calls from SellUp until QA confirmed.
// ============================================================

import type {
  LushaContactProspectingRequest,
  LushaContactProspectingResult,
  LushaContactProspectingPerson,
  LushaContactProspectingCanRevealItem,
  LushaProspectingNormalizedContact,
} from '@/server/agents/contact-enrichment-toolkit/lusha-types';

/**
 * Normalize a single contact from POST /v3/contacts/prospecting response.
 *
 * V3 live shape (17B.4W.2):
 *   id (person ID), firstName, lastName,
 *   jobTitle: { title, departments, seniority },
 *   company: { id, name, domain },
 *   socialLinks: { linkedin },
 *   has: string[],
 *   canReveal: [{ field, credits }]
 *
 * Documented/assumed fields kept as fallbacks for safety.
 * Returns null only when no usable person identifier is found.
 */
/** `location.country` (o `location.countryCode`) de una persona de Prospecting, si viene. */
function readProspectingCountry(raw: Record<string, unknown>): string | null {
  const location = raw['location'];
  if (!location || typeof location !== 'object' || Array.isArray(location)) return null;
  const loc = location as Record<string, unknown>;
  for (const key of ['countryCode', 'country_code', 'country']) {
    const value = loc[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function normalizeLushaProspectingContact(
  raw: Record<string, unknown>,
): LushaProspectingNormalizedContact | null {
  // Person identifier: V3 live uses "id"; documented shape used "contactId".
  const contactId =
    (typeof raw['id'] === 'string' ? raw['id'] : null) ??
    (typeof raw['contactId'] === 'string' ? raw['contactId'] : null);
  if (!contactId) return null;

  // Full name: V3 live splits into firstName + lastName.
  const firstName = typeof raw['firstName'] === 'string' ? raw['firstName'].trim() : null;
  const lastName = typeof raw['lastName'] === 'string' ? raw['lastName'].trim() : null;
  const name =
    [firstName, lastName].filter(Boolean).join(' ').trim() ||
    (typeof raw['name'] === 'string' ? raw['name'].trim() : null) ||
    null;

  // jobTitle: V3 live is an object; documented shape was a string.
  const rawJobTitle = raw['jobTitle'];
  let jobTitle: string | null = null;
  let department: string | null = null;
  let seniority: string | null = null;
  if (rawJobTitle && typeof rawJobTitle === 'object' && !Array.isArray(rawJobTitle)) {
    const jt = rawJobTitle as Record<string, unknown>;
    jobTitle = typeof jt['title'] === 'string' ? jt['title'] : null;
    const depts = Array.isArray(jt['departments']) ? (jt['departments'] as unknown[]) : [];
    department = depts.length > 0 && typeof depts[0] === 'string' ? depts[0] : null;
    seniority = typeof jt['seniority'] === 'string' ? jt['seniority'] : null;
  } else if (typeof rawJobTitle === 'string') {
    jobTitle = rawJobTitle;
  }

  // company: V3 live is an object; documented shape had flat companyName + fqdn.
  const rawCompany = raw['company'];
  let companyName: string | null = null;
  let fqdn: string | null = null;
  if (rawCompany && typeof rawCompany === 'object' && !Array.isArray(rawCompany)) {
    const co = rawCompany as Record<string, unknown>;
    companyName = typeof co['name'] === 'string' ? co['name'] : null;
    fqdn = typeof co['domain'] === 'string' ? co['domain'] : null;
  }
  // Fallbacks to documented flat fields
  if (!companyName && typeof raw['companyName'] === 'string') companyName = raw['companyName'];
  if (!fqdn && typeof raw['fqdn'] === 'string') fqdn = raw['fqdn'];

  // socialLinks: { linkedin } — confirmed live and in documented shape.
  const socialLinks = raw['socialLinks'];
  let linkedinUrl: string | null = null;
  if (typeof raw['linkedinUrl'] === 'string') {
    linkedinUrl = raw['linkedinUrl'];
  } else if (socialLinks && typeof socialLinks === 'object' && !Array.isArray(socialLinks)) {
    const sl = socialLinks as Record<string, unknown>;
    linkedinUrl = typeof sl['linkedin'] === 'string' ? sl['linkedin'] : null;
  }

  // has: string[] — e.g. ["firstName", "emails", "phones"]
  const hasArr = Array.isArray(raw['has']) ? (raw['has'] as unknown[]) : [];
  const hasEmailsInHas = hasArr.some((v) => v === 'emails');

  // canReveal: [{ field, credits }] — credits=0 still eligible (confirmed live).
  const canRevealArr = Array.isArray(raw['canReveal']) ? (raw['canReveal'] as unknown[]) : [];
  const canRevealEmail = canRevealArr.some(
    (item) =>
      item !== null &&
      typeof item === 'object' &&
      !Array.isArray(item) &&
      (item as Record<string, unknown>)['field'] === 'emails',
  );

  // hasWorkEmail: from documented boolean flags or derived from has/canReveal.
  const hasWorkEmailFlag = typeof raw['hasWorkEmail'] === 'boolean' ? raw['hasWorkEmail'] : null;
  const hasWorkEmail = hasWorkEmailFlag === true || hasEmailsInHas || canRevealEmail;

  const person: LushaContactProspectingPerson = {
    id: contactId,
    contactId,
    firstName,
    lastName,
    name,
    jobTitle: rawJobTitle && typeof rawJobTitle === 'object' && !Array.isArray(rawJobTitle)
      ? (rawJobTitle as LushaContactProspectingPerson['jobTitle'])
      : (typeof rawJobTitle === 'string' ? rawJobTitle : null),
    company: rawCompany && typeof rawCompany === 'object' && !Array.isArray(rawCompany)
      ? (rawCompany as LushaContactProspectingPerson['company'])
      : null,
    companyName,
    fqdn,
    socialLinks: socialLinks && typeof socialLinks === 'object' && !Array.isArray(socialLinks)
      ? (socialLinks as LushaContactProspectingPerson['socialLinks'])
      : null,
    has: hasArr.filter((v): v is string => typeof v === 'string'),
    canReveal: canRevealArr.filter(
      (v): v is LushaContactProspectingCanRevealItem =>
        v !== null && typeof v === 'object' && !Array.isArray(v),
    ),
    isShown: typeof raw['isShown'] === 'boolean' ? raw['isShown'] : null,
    hasDepartment: typeof raw['hasDepartment'] === 'boolean' ? raw['hasDepartment'] : null,
    hasSeniority: typeof raw['hasSeniority'] === 'boolean' ? raw['hasSeniority'] : null,
    hasSocialLink: typeof raw['hasSocialLink'] === 'boolean' ? raw['hasSocialLink'] : null,
    hasEmails: typeof raw['hasEmails'] === 'boolean' ? raw['hasEmails'] : null,
    hasWorkEmail: hasWorkEmailFlag,
    hasPhones: typeof raw['hasPhones'] === 'boolean' ? raw['hasPhones'] : null,
  };

  return {
    contactId,
    name,
    jobTitle,
    companyName,
    fqdn,
    linkedinUrl,
    hasWorkEmail,
    canRevealEmail,
    department,
    seniority,
    country: readProspectingCountry(raw),
    raw: person,
  };
}

export async function prospectLushaContactsV3(input: {
  apiKey: string;
  timeoutMs: number;
  request: LushaContactProspectingRequest;
}): Promise<LushaContactProspectingResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);

  try {
    const response = await fetch(`${LUSHA_BASE_URL}/v3/contacts/prospecting`, {
      method: 'POST',
      headers: {
        'api_key': input.apiKey.trim(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input.request),
      signal: controller.signal,
    });

    clearTimeout(timer);

    const headerRequestId = response.headers.get('x-request-id');

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      return {
        ok: false,
        status: mapLushaHttpError(response.status),
        httpStatus: response.status,
        requestId: headerRequestId,
        resultsReturned: 0,
        contacts: [],
        errorMessage: errorBody.slice(0, 300) || undefined,
        errorCode: mapLushaHttpError(response.status),
      };
    }

    const raw = await response.json().catch(() => ({})) as Record<string, unknown>;

    const requestId =
      typeof raw['requestId'] === 'string' ? raw['requestId'] : headerRequestId;

    // pagination.total confirmed live (17B.4W.2); also try legacy totalResults.
    const paginationObj = raw['pagination'] && typeof raw['pagination'] === 'object' && !Array.isArray(raw['pagination'])
      ? (raw['pagination'] as Record<string, unknown>)
      : null;
    const totalResults =
      (paginationObj && typeof paginationObj['total'] === 'number' ? paginationObj['total'] : null) ??
      (typeof raw['totalResults'] === 'number' ? raw['totalResults'] : null);

    // billing.creditsCharged confirmed live (17B.4W.2): 0 for 0 results, 1 for 25 results.
    const billingObj = raw['billing'] && typeof raw['billing'] === 'object' && !Array.isArray(raw['billing'])
      ? (raw['billing'] as Record<string, unknown>)
      : null;
    const prospectingCreditsCharged =
      billingObj && typeof billingObj['creditsCharged'] === 'number'
        ? billingObj['creditsCharged']
        : null;

    const rawContacts = Array.isArray(raw['results'])
      ? (raw['results'] as Record<string, unknown>[])
      : Array.isArray(raw['contacts'])
        ? (raw['contacts'] as Record<string, unknown>[])
        : [];

    const contacts = rawContacts
      .map(normalizeLushaProspectingContact)
      .filter((c): c is LushaProspectingNormalizedContact => c !== null);

    if (contacts.length === 0) {
      return {
        ok: true,
        status: 'no_results',
        httpStatus: response.status,
        requestId,
        resultsReturned: 0,
        totalAvailable: totalResults,
        prospectingCreditsCharged,
        contacts: [],
      };
    }

    return {
      ok: true,
      status: 'success',
      httpStatus: response.status,
      requestId,
      resultsReturned: contacts.length,
      totalAvailable: totalResults,
      prospectingCreditsCharged,
      contacts,
    };
  } catch (err: unknown) {
    clearTimeout(timer);
    const isTimeout =
      err instanceof Error && (err.name === 'AbortError' || err.message.includes('abort'));
    return {
      ok: false,
      status: isTimeout ? 'provider_timeout' : 'provider_error',
      resultsReturned: 0,
      contacts: [],
      errorMessage: isTimeout
        ? 'Request timed out'
        : err instanceof Error ? err.message : 'Unknown error',
    };
  }
}

// ============================================================
// Búsqueda de empresas — LEGACY (Prospecting API sin versión)
// POST https://api.lusha.com/prospecting/search/companies
//
// NOTA: Endpoint legacy. Docs V3 oficiales (2026-07) indican que
// el endpoint correcto es POST /v3/companies/prospecting.
// Esta función se conserva por compatibilidad hacia atrás.
// Para nuevos usos, utilizar searchLushaCompaniesV3.
//
// IMPORTANTE: No conectado a ningún flujo productivo.
// Requiere plan de Prospecting en Lusha. Consume créditos.
// ============================================================

export async function searchLushaCompanies(
  params: SearchLushaCompaniesParams
): Promise<LushaSearchResult<LushaCompany>> {
  const result = await lushaFetch<{ companies?: LushaCompany[]; total?: number }>(
    '/prospecting/search/companies',
    {
      method: 'POST',
      body: JSON.stringify(params),
    }
  );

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
    data: result.data?.companies ?? [],
    total: result.data?.total,
  };
}

// ============================================================
// Company Prospecting V3 — Q3F-5D / Q3F-5G
// POST https://api.lusha.com/v3/companies/prospecting
//
// ENDPOINT OFICIAL DOCUMENTADO EN LUSHA API V3 (2026-07).
// Requiere plan de Prospecting. Cobra por resultado (api_search).
// Si se piden signals, puede haber cargos adicionales.
//
// ESTADO: EXPERIMENTAL — NO CONECTADO A PRODUCCIÓN.
// No llamar desde wizard, source-catalog ni Agente 1.
// No activa ningún provider. No escribe en DB.
//
// Errors:
//   400 = body malformado (p.ej. filters como array en lugar de objeto)
//   402 = créditos insuficientes / pago requerido
//   403 = cuenta inactiva o feature no disponible en el plan
// ============================================================

/**
 * Shape real observado en GET /v3/companies/prospecting/filters — Q3F-5F.
 * El filterType es la clave a usar en el objeto filters del POST.
 * Ejemplos confirmados: names, sizes, revenues, locations (y 9 más).
 * Q3F-5Y/5AA: sics y naics rechazados por POST /v3/companies/prospecting ("property X should not exist").
 * requiresQuery indica si el valor del filtro requiere un query string.
 * Se preservan campos adicionales defensivamente.
 */
export type LushaCompanyProspectingFilterEntry = {
  filterType: string;
  requiresQuery: boolean;
  [key: string]: unknown;
};

/**
 * Schema anidado oficial de filters para POST /v3/companies/prospecting.
 * Confirmado en Q3F-5N via OpenAPI oficial de Lusha V3 (2026-07).
 *
 * Nesting observado: filters.companies.include.*
 * El error anterior era enviar locations/sizes en el nivel raíz de filters.
 *
 * locations: usa objeto reducido { country, state?, city? } — no country_grouping ni continent.
 * sizes: usa rangos numéricos { min, max } — no strings como "51-200".
 * mainIndustriesIds: requiere IDs numéricos, no labels (pendiente mapping).
 */
export type LushaCompanyProspectingV3Filters = {
  companies?: {
    include?: {
      /** Objeto reducido: { country: "Colombia" }. No enviar country_grouping ni continent en POST. */
      locations?: Array<{ country?: string; state?: string; city?: string }>;
      /** Rangos numéricos: { min: 51, max: 200 }. No strings. */
      sizes?: Array<{ min?: number; max?: number }>;
      revenues?: Array<{ min?: number; max?: number }>;
      technologies?: string[];
      technologiesCondition?: 'or' | 'and';
      /** IDs numéricos requeridos. Mapping desde labels pendiente. */
      mainIndustriesIds?: number[];
      /**
       * Sub-industrias numéricas — Q3F-5BB.2B confirmó que funcionan y aplican
       * en AND con mainIndustriesIds. IDs desde el catálogo (Q3F-5BB.1B).
       */
      subIndustriesIds?: number[];
      /**
       * Búsqueda libre — Q3F-5BB.2B confirmó que funciona pero es frágil
       * (colapsa resultados). Uso avanzado/opcional únicamente.
       */
      searchText?: string;
      intentTopics?: string[];
      names?: string[];
      // Q3F-5Y: sics rechazado ("property sics should not exist") — omitido.
      // Q3F-5AA: naics rechazado ("property naics should not exist") — omitido.
    };
    /**
     * AGENT1-LUSHA-DOMAIN-EXCLUSION-1 — exclusión del lado de Lusha, SÓLO por
     * dominio. CUT-L1 la había quitado por una respuesta del soporte (29-09); el
     * soporte la probó contra la API el 15-10 (Kamal) y confirmó que existe. Ningún
     * otro campo de exclusión está confirmado, así que el tipo no los declara.
     *
     * La supresión CLIENTE tras la respuesta sigue igual.
     */
    exclude?: {
      domains?: string[];
    };
  };
};

export type LushaCompanyProspectingV3Request = {
  /**
   * Q3F-5N confirmó schema anidado oficial via OpenAPI:
   *   filters.companies.include.locations, sizes, etc.
   * Enviar locations/sizes en el nivel raíz de filters era incorrecto.
   * Q3F-5F confirmó que filters DEBE ser un objeto (no array) — HTTP 400 si array.
   * Q3F-5H confirmó que filters sin companies.include válido → HTTP 400.
   * AGENT1-LUSHA-DOMAIN-EXCLUSION-1: `companies.exclude.domains` existe (soporte 15-10).
   */
  filters?: LushaCompanyProspectingV3Filters;
  pagination?: {
    /**
     * OpenAPI V3 oficial confirma page base 0 (Q3F-5N).
     * Default: 0. No usar 1 como default.
     */
    page: number;
    /**
     * Mínimo observado en smoke test real Q3F-5E: 10.
     * La API rechaza con HTTP 400 ("pagination.size must not be less than 10")
     * cualquier valor menor. El client bloquea size < 10 localmente.
     */
    size: number;
  };
  options?: {
    /** Default: false. Siempre enviar explícitamente. */
    includePartialProfiles?: boolean;
  };
  // signals puede generar cargos adicionales — omitir por defecto
  signals?: string[];
};

/**
 * Shape real observado en POST /v3/companies/prospecting — Q3F-5Q.
 * employeeCount viene como objeto { exact, min, max }, no como número escalar.
 * Se soporta también el número escalar por compatibilidad defensiva.
 */
export type LushaEmployeeCountObject = {
  exact?: number;
  min?: number;
  max?: number;
};

export type LushaCompanyProspectingV3Company = {
  id?: string | null;
  name?: string | null;
  domain?: string | null;
  country?: string | null;
  /** ISO2 país si el response lo trae anidado (location.countryIso2). */
  countryIso2?: string | null;
  industry?: string | null;
  /**
   * Escalar preferido: exact si viene en objeto, o número legacy.
   * null si employeeCount está ausente o no es parseable.
   */
  employeeCount?: number | null;
  /** exact del objeto employeeCount — null si no viene. */
  employeeCountExact?: number | null;
  /** min del objeto employeeCount — null si no viene. */
  employeeCountMin?: number | null;
  /** max del objeto employeeCount — null si no viene. */
  employeeCountMax?: number | null;
  linkedinUrl?: string | null;
};

export type LushaCompanyProspectingV3Result = {
  ok: boolean;
  status:
    | 'success'
    | 'no_results'
    | 'provider_auth_error'
    | 'insufficient_credits'
    | 'feature_unavailable'
    | 'rate_limited'
    | 'compliance_blocked'
    | 'provider_error'
    | 'provider_timeout';
  httpStatus?: number;
  /**
   * Trace tal y como el resultado lo publicaba antes de CUT-L2: `raw.requestId`
   * del cuerpo si viene, y si no el header. Se conserva por compatibilidad.
   *
   * 🔴 Para el trace del SERVIDOR de Lusha usa `providerRequestId`: éste puede
   * salir del cuerpo, y el cuerpo no es el header que el soporte humano nombró.
   */
  requestId?: string | null;
  /**
   * AGENT1-LUSHA-CUT-L2 § K — `x-request-id`, y SÓLO ese header.
   *
   * null cuando Lusha no lo envía. Nunca se sintetiza: el `client_request_id` de
   * SellUp es NUESTRO y no identifica la petición dentro de Lusha, así que usarlo
   * aquí insinuaría una idempotencia de proveedor que el soporte humano confirmó
   * que no existe.
   */
  providerRequestId?: string | null;
  /**
   * AGENT1-LUSHA-CUT-L2 §§ I/J — cuota leída de los CUATRO headers confirmados
   * por el soporte humano. Reemplaza el `Record<string,string|null>` anterior,
   * que leía `x-ratelimit-*` — nombres que Lusha no envía, así que la cuota se
   * registraba siempre vacía sin que nadie pudiera notarlo.
   */
  rateLimit?: LushaRateLimitSnapshot | null;
  /**
   * AGENT1-LUSHA-CUT-L2 §§ A–H — desenlace CANÓNICO del intento.
   *
   * Único sitio donde se lee, sin adivinar, si la petición llegó a despacharse,
   * qué se sabe del cobro y qué permite el contrato sobre repetirla. `status`
   * sigue existiendo para los consumidores previos al corte, pero colapsa 5xx,
   * 499, timeout post-envío y rechazo local en `provider_error`.
   */
  outcome?: LushaProspectingOutcome;
  resultsReturned: number;
  totalAvailable?: number | null;
  creditsCharged?: number | null;
  /**
   * true si el response real contiene un campo billing top-level — Q3F-5Q.
   * No se exponen valores sensibles; solo se señala su presencia.
   */
  billingPresent?: boolean;
  /** Tipos de los campos dentro de billing — útil para diagnóstico sin exponer valores. */
  billingShape?: Record<string, string> | null;
  rawShape?: Record<string, unknown>;
  results?: LushaCompanyProspectingV3Company[];
  errorMessage?: string;
};

/**
 * Comprueba si filters contiene al menos un filtro real dentro de companies.include.
 * Q3F-5N: el schema anidado exige filters.companies.include.*.
 * filters:{} o filters.companies:{} o companies sin include útil → rechazado localmente.
 *
 * 🔴 CUT-L1 § 2 — ya NO se acepta un bloque de exclusión como «filtro real»: no
 * existe. Una petición cuyo único contenido fuera una exclusión no tendría filtro
 * ninguno, y eso es exactamente lo que Lusha rechaza con HTTP 400.
 */
function hasCompanyFilters(filters: LushaCompanyProspectingV3Filters | undefined): boolean {
  if (!filters?.companies) return false;
  const { include } = filters.companies;
  if (include) {
    if (include.locations?.length) return true;
    if (include.sizes?.length) return true;
    if (include.revenues?.length) return true;
    if (include.technologies?.length) return true;
    if (include.mainIndustriesIds?.length) return true;
    if (include.subIndustriesIds?.length) return true;
    if (typeof include.searchText === 'string' && include.searchText.trim().length > 0) return true;
    if (include.intentTopics?.length) return true;
    if (include.names?.length) return true;
    // naics omitted — Q3F-5AA: rejected by API
  }
  return false;
}

/**
 * Normaliza employeeCount desde el shape real observado en Q3F-5Q:
 *   { exact: number, min: number, max: number }
 * También soporta el número escalar legacy (defensivo).
 * Preferred scalar: exact si viene, luego min, luego null.
 */
function extractLushaEmployeeCountRaw(value: unknown): {
  employeeCount: number | null;
  employeeCountExact: number | null;
  employeeCountMin: number | null;
  employeeCountMax: number | null;
} {
  if (typeof value === 'number') {
    return { employeeCount: value, employeeCountExact: value, employeeCountMin: null, employeeCountMax: null };
  }
  if (value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const exact = typeof obj['exact'] === 'number' ? obj['exact'] : null;
    const min = typeof obj['min'] === 'number' ? obj['min'] : null;
    const max = typeof obj['max'] === 'number' ? obj['max'] : null;
    return { employeeCount: exact ?? min ?? null, employeeCountExact: exact, employeeCountMin: min, employeeCountMax: max };
  }
  return { employeeCount: null, employeeCountExact: null, employeeCountMin: null, employeeCountMax: null };
}

/**
 * Resultado canónico de un 2xx cuyo cuerpo NO se pudo interpretar (CUT-L2 § D).
 *
 * 🔴 `ok:false`. Un 2xx malformado no es un 5xx confirmado: el servidor pudo
 * haber completado una operación facturable y ser SellUp quien no supo leer la
 * respuesta. De ahí `potentially_charged` — nunca un `creditsCharged: 0`
 * fabricado para que el código quede más limpio.
 */
function buildMalformedLushaProspectingResult(
  httpStatus: number,
  rateLimit: LushaRateLimitSnapshot,
  providerRequestId: string | null,
): LushaCompanyProspectingV3Result {
  return {
    ok: false,
    status: 'provider_error',
    httpStatus,
    resultsReturned: 0,
    rateLimit,
    requestId: providerRequestId,
    providerRequestId,
    outcome: classifyLushaProspectingOutcome({
      httpStatus,
      requestDispatched: true,
      malformedBody: true,
    }),
    errorMessage: 'Lusha respondió 2xx con un cuerpo que no es un objeto JSON interpretable.',
  };
}

export async function searchLushaCompaniesV3(input: {
  apiKey: string;
  timeoutMs: number;
  request: LushaCompanyProspectingV3Request;
  /**
   * AGENT1-LUSHA-CUT-L3 § 7 — LA VALLA DURABLE DE PRE-ENVÍO.
   *
   * Se espera (`await`) inmediatamente ANTES de `fetch()`, sin ninguna otra
   * instrucción en medio. Su implementación de producción compromete una
   * transacción que deja escrito que esta petición PUEDE haber salido, de modo
   * que una caída dura entre el envío y la clasificación deje testigo.
   *
   * 🔴 Que esté AQUÍ y no en el llamador es la propiedad estructural del corte:
   * ésta es la única función del repo que llama al endpoint de Prospecting, así
   * que no existe un camino al proveedor que la esquive.
   *
   * 🔴 Si LANZA, no se despacha: la excepción cae en el `catch` con
   * `providerRequestDispatched` todavía en false, y el desenlace se clasifica
   * como fallo local PROBADAMENTE anterior al envío. Ésa es la afirmación fuerte
   * que sostiene el resto: sin valla, no hubo bytes.
   *
   * Opcional para no romper a los llamadores que no pagan (diagnósticos,
   * fixtures). La ruta pagada de Agente 1 la inyecta siempre.
   */
  beforeDispatch?: () => Promise<void>;
}): Promise<LushaCompanyProspectingV3Result> {
  // ── Límites de paginación del PROVEEDOR (AGENT1-LUSHA-CUT-L5 §§ 20, 21) ────
  //
  // Ésta es la única función del repo que llama a `/v3/companies/prospecting`, así
  // que es el único sitio donde una validación de límites no se puede esquivar.
  //
  // 🔴 Los tres rechazos son PROBADAMENTE anteriores al `fetch()`: `requestDispatched:
  // false`, cero bytes, cero créditos. Un `size` inválido NO se recorta y se envía
  // igualmente — recortarlo convertiría un error de programación en una petición
  // pagada con un tamaño que nadie pidió.
  const pagination = input.request.pagination;
  if (pagination !== undefined) {
    // smoke_test_minimum_page_size_observed=10 (Q3F-5E)
    // Lusha V3 API rechaza HTTP 400 con "pagination.size must not be less than 10"
    if (pagination.size < LUSHA_PROSPECTING_MIN_PAGE_SIZE) {
      return {
        ok: false,
        status: 'provider_error',
        resultsReturned: 0,
        // CUT-L2 § B — rechazo PROBADO antes del fetch: aquí sí se puede afirmar
        // que no hubo cargo, porque no hubo proveedor.
        outcome: classifyLushaProspectingOutcome({ httpStatus: null, requestDispatched: false }),
        rateLimit: emptyLushaRateLimitSnapshot(),
        providerRequestId: null,
        errorMessage: `pagination.size must not be less than ${LUSHA_PROSPECTING_MIN_PAGE_SIZE} (got ${pagination.size}). Lusha V3 API rejects values below ${LUSHA_PROSPECTING_MIN_PAGE_SIZE}.`,
      };
    }

    // CUT-L5 § 20 — máximo del proveedor (contrato HUMANO). Un `size` de 51 no
    // llega al proveedor, y un `size` de 50 costaría 2 créditos: la ruta de
    // producción pide 25 y esta guarda impide que un cambio futuro lo rebase sin
    // que una prueba lo diga.
    if (!isDispatchableLushaProspectingPageSize(pagination.size)) {
      return {
        ok: false,
        status: 'provider_error',
        resultsReturned: 0,
        outcome: classifyLushaProspectingOutcome({ httpStatus: null, requestDispatched: false }),
        rateLimit: emptyLushaRateLimitSnapshot(),
        providerRequestId: null,
        errorMessage: `pagination.size must be an integer in [${LUSHA_PROSPECTING_MIN_PAGE_SIZE}, ${LUSHA_PROSPECTING_MAX_PAGE_SIZE}] (got ${pagination.size}).`,
      };
    }

    // CUT-L5 § 20 — página base 0, tope 1000 páginas ⇒ índices 0…999.
    if (!isDispatchableLushaProspectingPage(pagination.page)) {
      return {
        ok: false,
        status: 'provider_error',
        resultsReturned: 0,
        outcome: classifyLushaProspectingOutcome({ httpStatus: null, requestDispatched: false }),
        rateLimit: emptyLushaRateLimitSnapshot(),
        providerRequestId: null,
        errorMessage: `pagination.page must be an integer in [0, ${LUSHA_PROSPECTING_MAX_PROVIDER_PAGE_INDEX}] (got ${pagination.page}).`,
      };
    }

    // CUT-L5 § 21 — invariante dura del proveedor: 50.000 resultados paginables.
    // SellUp pide como mucho la página 1, así que esto no se alcanza hoy; existe
    // para que no se alcance mañana en silencio.
    if (exceedsLushaProspectingResultWindow(pagination.page, pagination.size)) {
      return {
        ok: false,
        status: 'provider_error',
        resultsReturned: 0,
        outcome: classifyLushaProspectingOutcome({ httpStatus: null, requestDispatched: false }),
        rateLimit: emptyLushaRateLimitSnapshot(),
        providerRequestId: null,
        errorMessage: `pagination window exceeds the Lusha maximum of ${LUSHA_PROSPECTING_MAX_PROVIDER_RESULTS} results (page ${pagination.page}, size ${pagination.size}).`,
      };
    }
  }

  // Q3F-5N: schema anidado oficial — filters debe tener companies.include.*
  // Una exclusión sola no es filtro: hace falta al menos un `include` útil.
  // Q3F-5H: filters:{} rechazado — HTTP 400 "filters.Company filters cannot be empty"
  if (!hasCompanyFilters(input.request.filters)) {
    return {
      ok: false,
      status: 'provider_error',
      resultsReturned: 0,
      // CUT-L2 § B — rechazo PROBADO antes del fetch.
      outcome: classifyLushaProspectingOutcome({ httpStatus: null, requestDispatched: false }),
      rateLimit: emptyLushaRateLimitSnapshot(),
      providerRequestId: null,
      errorMessage: 'Lusha company prospecting requires at least one filter inside filters.companies.include. filters: {} is rejected by Lusha V3 API (HTTP 400: "filters.Company filters cannot be empty").',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);

  // ── AGENT1-LUSHA-CUT-L2 § G — LA FRONTERA DE DESPACHO ─────────────────────
  //
  // Este booleano es el corte entero. Pasa a true en el instante ANTERIOR a
  // invocar `fetch()`, y desde ahí este proceso ya NO puede probar que la
  // petición no saliera. Todo lo que falle a partir de ahí se clasifica como
  // posiblemente cobrado, por mucho que el error parezca «de red».
  //
  // 🔴 Es de MEMORIA, no durable. Una caída dura del proceso entre el despacho y
  // esta clasificación deja la petición sin testigo, y ninguna afirmación de
  // CUT-L2 cubre esa ventana: cerrarla con estado persistido es CUT-L3.
  let providerRequestDispatched = false;

  try {
    // Q3F-5N: schema anidado oficial — filters.companies.include (no nivel raíz)
    // pagination.page base 0 (OpenAPI V3 oficial confirmado Q3F-5N)
    // options.includePartialProfiles=false por defecto
    const pag = input.request.pagination;
    const requestBody: Record<string, unknown> = {
      filters: input.request.filters,
      pagination: {
        page: pag?.page ?? 0,
        size: pag?.size ?? 10,
      },
      options: {
        includePartialProfiles: input.request.options?.includePartialProfiles ?? false,
      },
    };
    if (input.request.signals !== undefined) {
      requestBody['signals'] = input.request.signals;
    }

    // ── AGENT1-LUSHA-CUT-L3 § 7 — EL ORDEN, que es el corte entero ──────────
    //
    //     escribir DURABLEMENTE que la petición puede salir
    //       → COMMIT
    //         → sólo entonces `fetch()`
    //
    // 🔴 Al revés —`fetch()` y después persistir— una caída entre las dos líneas
    // pierde la evidencia, y al reanudar SellUp repite a ciegas una petición que
    // Lusha pudo haber procesado y cobrado. No hay Idempotency-Key con la que
    // arreglarlo después.
    //
    // 🔴 Si esto lanza, se sale por el `catch` con `providerRequestDispatched`
    // aún en false: fallo local PROBADO antes del envío, cero bytes, cero cargo.
    if (input.beforeDispatch) {
      await input.beforeDispatch();
    }

    // 🔴 Se marca ANTES del await, no después: marcarlo al volver dejaría el
    // flag en false cuando el fallo ocurre durante la propia llamada, y el
    // desenlace se leería como «nunca salió» — justo la sobreafirmación de
    // seguridad pre-envío que el § B prohíbe.
    providerRequestDispatched = true;

    const response = await fetch(`${LUSHA_BASE_URL}/v3/companies/prospecting`, {
      method: 'POST',
      headers: {
        'api_key': input.apiKey.trim(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });

    clearTimeout(timer);

    // CUT-L2 §§ I/J — los CUATRO headers confirmados por el soporte HUMANO.
    // Antes se leían `x-ratelimit-limit/remaining/reset`, que Lusha no envía: la
    // cuota se registraba siempre vacía y nadie podía notarlo, porque un null de
    // «header ausente» es idéntico a un null de «header mal nombrado».
    const rateLimit = parseLushaRateLimitHeaders(response.headers);
    // CUT-L2 § K — trace del SERVIDOR de Lusha, sólo desde el header.
    const providerRequestId = readLushaProviderRequestId(response.headers);

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      return {
        ok: false,
        // `status` conserva el vocabulario anterior al corte para no romper a los
        // consumidores existentes; la distinción 429 / 5xx / 499 / 4xx genérico
        // vive en `outcome`, que es la autoridad de este corte.
        status: mapLushaHttpError(response.status),
        httpStatus: response.status,
        resultsReturned: 0,
        rateLimit,
        requestId: providerRequestId,
        providerRequestId,
        outcome: classifyLushaProspectingOutcome({
          httpStatus: response.status,
          requestDispatched: true,
        }),
        errorMessage: errorBody.slice(0, 300) || undefined,
      };
    }

    // ── CUT-L2 § D / L2-J — un 2xx ilegible NO es una página vacía ──────────
    //
    // Antes: `.catch(() => ({}))` convertía un cuerpo imposible de interpretar en
    // un objeto vacío, que unas líneas más abajo se leía como `no_results` con
    // `ok:true`. Es decir: un desenlace del que NO se sabe si costó créditos se
    // publicaba como búsqueda exitosa sin resultados.
    //
    // 🔴 Malformado es SÓLO lo estructuralmente inválido: JSON que no parsea, o
    // un top-level que no es un objeto. Un `{}` que parsea SIGUE siendo
    // `no_results` — reinterpretar esa ambigüedad excede este corte y se reporta
    // como hueco conocido en vez de resolverse a ojo.
    let raw: Record<string, unknown>;
    try {
      const parsed: unknown = await response.json();
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        raw = parsed as Record<string, unknown>;
      } else {
        return buildMalformedLushaProspectingResult(response.status, rateLimit, providerRequestId);
      }
    } catch {
      return buildMalformedLushaProspectingResult(response.status, rateLimit, providerRequestId);
    }

    // Response shape not confirmed in live test — try common keys conservatively
    const items = Array.isArray(raw['results'])
      ? (raw['results'] as Record<string, unknown>[])
      : Array.isArray(raw['companies'])
        ? (raw['companies'] as Record<string, unknown>[])
        : Array.isArray(raw['data'])
          ? (raw['data'] as Record<string, unknown>[])
          : [];

    const requestId =
      typeof raw['requestId'] === 'string' ? raw['requestId'] : providerRequestId;

    const totalAvailable =
      typeof raw['total'] === 'number' ? raw['total']
      : typeof raw['totalResults'] === 'number' ? raw['totalResults']
      : null;

    if (items.length === 0) {
      const billingRawNoResults = raw['billing'];
      const billingPresentNoResults = billingRawNoResults !== undefined && billingRawNoResults !== null;
      const { creditsCharged: billingCreditsNoResults, billingShape: billingShapeNoResults } = extractLushaBilling(billingRawNoResults);
      const creditsChargedNoResults =
        typeof raw['creditsCharged'] === 'number' ? raw['creditsCharged'] : billingCreditsNoResults;
      return {
        ok: true,
        status: 'no_results',
        httpStatus: response.status,
        resultsReturned: 0,
        totalAvailable,
        creditsCharged: creditsChargedNoResults,
        billingPresent: billingPresentNoResults,
        billingShape: billingShapeNoResults,
        rawShape: buildRawShape(raw),
        rateLimit,
        requestId,
        providerRequestId,
        // CUT-L2 § D — la búsqueda salió bien; la certeza del importe la da el
        // IMPORTE que el response liquidó, no la presencia del sobre `billing`.
        // Sin importe leíble no se afirma que costara cero: se dice `unknown`,
        // que es lo que de verdad se sabe.
        outcome: classifyLushaProspectingOutcome({
          httpStatus: response.status,
          requestDispatched: true,
          billingSettledByProvider: lushaBillingSettledFromParsedCredits(creditsChargedNoResults),
        }),
      };
    }

    const results: LushaCompanyProspectingV3Company[] = items.map((c) => {
      const empCount = extractLushaEmployeeCountRaw(c['employeeCount']);
      // Q3F-5BB.2 observó que país y linkedin llegan anidados en el response real
      // (location.* y socialLinks.linkedin). La extracción anidada es un fallback
      // aditivo: si el nivel raíz trae el valor se respeta, si no se busca dentro.
      const location = asRecord(c['location']);
      const social = asRecord(c['socialLinks']);
      return {
        id: typeof c['id'] === 'string' ? c['id'] : null,
        name: pickString(c, ['name', 'companyName']) ?? null,
        domain: pickString(c, ['domain', 'website']) ?? null,
        country:
          pickString(c, ['country', 'countryCode']) ??
          (location ? pickString(location, ['country', 'countryName', 'name']) : undefined) ??
          null,
        countryIso2:
          (location ? pickString(location, ['countryIso2', 'countryCode', 'iso2']) : undefined) ??
          pickString(c, ['countryIso2']) ??
          null,
        industry: pickString(c, ['industry', 'industryName']) ?? null,
        employeeCount: empCount.employeeCount,
        employeeCountExact: empCount.employeeCountExact,
        employeeCountMin: empCount.employeeCountMin,
        employeeCountMax: empCount.employeeCountMax,
        linkedinUrl:
          pickString(c, ['linkedinUrl', 'linkedin_url', 'linkedin']) ??
          (social ? pickString(social, ['linkedin', 'linkedinUrl', 'linkedin_url']) : undefined) ??
          null,
      };
    });

    // Q3F-5Q: billing top-level presente en response real — extraer de forma segura
    const billingRaw = raw['billing'];
    const billingPresent = billingRaw !== undefined && billingRaw !== null;
    const { creditsCharged: billingCredits, billingShape } = extractLushaBilling(billingRaw);
    const creditsCharged =
      typeof raw['creditsCharged'] === 'number' ? raw['creditsCharged'] : billingCredits;

    return {
      ok: true,
      status: 'success',
      httpStatus: response.status,
      resultsReturned: results.length,
      totalAvailable,
      creditsCharged,
      billingPresent,
      billingShape,
      rawShape: buildRawShape(raw),
      results,
      rateLimit,
      requestId,
      providerRequestId,
      // CUT-L2 § D — misma autoridad que la rama sin resultados: liquida el
      // IMPORTE parseado, no el bloque `billing` presente.
      outcome: classifyLushaProspectingOutcome({
        httpStatus: response.status,
        requestDispatched: true,
        billingSettledByProvider: lushaBillingSettledFromParsedCredits(creditsCharged),
      }),
    };
  } catch (err: unknown) {
    clearTimeout(timer);
    const isTimeout = err instanceof Error && err.name === 'AbortError';

    // ── AGENT1-LUSHA-CUT-L2 §§ A3 / B — aquí se decide fail-closed ───────────
    //
    // La clasificación NO mira el tipo del error, mira `providerRequestDispatched`.
    // Ésa es la corrección: `TypeError: fetch failed`, `ECONNRESET`, `ETIMEDOUT`,
    // `socket hang up` y `AbortError` pueden ocurrir DESPUÉS de que los bytes
    // salieran, y el soporte humano confirmó que en ese caso Lusha pudo procesar
    // la consulta y deducir créditos. Sin Idempotency-Key, sin requestId de
    // cliente y sin API de recuperación, no hay forma de averiguarlo después.
    //
    // 🔴 Por eso el desenlace es `potentially_charged` + `do_not_automatically_retry`
    // y no «error de red, reintenta». Degradar hacia «seguro» aquí es exactamente
    // como se paga dos veces la misma búsqueda.
    const outcome = classifyLushaProspectingOutcome({
      httpStatus: null,
      requestDispatched: providerRequestDispatched,
      timedOut: isTimeout,
    });

    return {
      ok: false,
      status: isTimeout ? 'provider_timeout' : 'provider_error',
      resultsReturned: 0,
      outcome,
      rateLimit: emptyLushaRateLimitSnapshot(),
      // Sin respuesta no hay header, y no se inventa ninguno.
      providerRequestId: null,
      requestId: null,
      errorMessage: isTimeout
        ? 'Request timed out'
        : err instanceof Error ? err.message : 'Unknown error',
    };
  }
}

// ============================================================
// Company Prospecting Filters V3 — Q3F-5D
// GET https://api.lusha.com/v3/companies/prospecting/filters
// GET https://api.lusha.com/v3/companies/prospecting/filters/{filterType}
//
// Permite descubrir filtros válidos antes de llamar al endpoint
// de prospecting. No consume créditos de api_search.
//
// ESTADO: EXPERIMENTAL — NO CONECTADO A PRODUCCIÓN.
// ============================================================

export type LushaCompanyProspectingFiltersResult = {
  ok: boolean;
  status:
    | 'success'
    | 'provider_auth_error'
    | 'insufficient_credits'
    | 'feature_unavailable'
    | 'rate_limited'
    | 'compliance_blocked'
    | 'provider_error'
    | 'provider_timeout';
  httpStatus?: number;
  requestId?: string | null;
  // Raw full response body
  rawFilters?: unknown;
  /**
   * Parsed from real response shape confirmed in Q3F-5E smoke test:
   * { availableFilters: [...] }
   * Undefined if the key is absent or not an array (defensive).
   */
  availableFilters?: unknown[];
  errorMessage?: string;
};

export async function getLushaCompanyProspectingFilters(input: {
  apiKey: string;
  timeoutMs: number;
}): Promise<LushaCompanyProspectingFiltersResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);

  try {
    const response = await fetch(
      `${LUSHA_BASE_URL}/v3/companies/prospecting/filters`,
      {
        method: 'GET',
        headers: { 'api_key': input.apiKey.trim() },
        signal: controller.signal,
      }
    );

    clearTimeout(timer);

    const headerRequestId = response.headers.get('x-request-id');

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      return {
        ok: false,
        status: mapLushaHttpError(response.status),
        httpStatus: response.status,
        requestId: headerRequestId,
        errorMessage: errorBody.slice(0, 300) || undefined,
      };
    }

    const rawFilters = await response.json().catch(() => undefined) as unknown;
    // Q3F-5F confirmó shape real: array directo de { filterType, requiresQuery }
    // También se soporta defensivamente { availableFilters: [...] } por compatibilidad.
    let availableFilters: unknown[] | undefined;
    if (Array.isArray(rawFilters)) {
      availableFilters = rawFilters as LushaCompanyProspectingFilterEntry[];
    } else if (
      rawFilters !== null &&
      rawFilters !== undefined &&
      typeof rawFilters === 'object' &&
      Array.isArray((rawFilters as Record<string, unknown>)['availableFilters'])
    ) {
      availableFilters = (rawFilters as Record<string, unknown>)['availableFilters'] as unknown[];
    }

    return {
      ok: true,
      status: 'success',
      httpStatus: response.status,
      requestId: headerRequestId,
      rawFilters,
      availableFilters,
    };
  } catch (err: unknown) {
    clearTimeout(timer);
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: isTimeout ? 'provider_timeout' : 'provider_error',
      errorMessage: isTimeout ? 'Request timed out' : (err instanceof Error ? err.message : 'Unknown error'),
    };
  }
}

/**
 * filterTypes que requieren query string — observado en Q3F-5I.
 * GET /v3/companies/prospecting/filters/locations sin query → HTTP 400
 *   { "name": "BadRequest", "message": "\"query\" parameter is required for filterType \"locations\"." }
 * Los valores reales para estos filterTypes no están confirmados hasta una llamada real posterior (Q3F-5K).
 */
const FILTER_TYPES_REQUIRING_QUERY = new Set(['locations', 'names']);

export async function getLushaCompanyProspectingFilterValues(input: {
  apiKey: string;
  timeoutMs: number;
  filterType: string;
  /** Required for filterTypes: locations, names (observed Q3F-5I). Optional for sizes, revenues, sics, etc. */
  query?: string;
}): Promise<LushaCompanyProspectingFiltersResult> {
  // Guardrail local: bloquear antes de fetch si filterType requiere query y no se proveyó
  if (FILTER_TYPES_REQUIRING_QUERY.has(input.filterType) && !input.query?.trim()) {
    return {
      ok: false,
      status: 'provider_error',
      errorMessage: `Lusha filter values for ${input.filterType} require query. Observed in Q3F-5I: HTTP 400 "query parameter is required for filterType \\"${input.filterType}\\""`,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs);

  try {
    const encodedType = encodeURIComponent(input.filterType);
    const qs = new URLSearchParams();
    if (input.query?.trim()) {
      qs.set('query', input.query.trim());
    }
    const qsStr = qs.toString();
    const url = `${LUSHA_BASE_URL}/v3/companies/prospecting/filters/${encodedType}${qsStr ? `?${qsStr}` : ''}`;

    const response = await fetch(
      url,
      {
        method: 'GET',
        headers: { 'api_key': input.apiKey.trim() },
        signal: controller.signal,
      }
    );

    clearTimeout(timer);

    const headerRequestId = response.headers.get('x-request-id');

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      return {
        ok: false,
        status: mapLushaHttpError(response.status),
        httpStatus: response.status,
        requestId: headerRequestId,
        errorMessage: errorBody.slice(0, 300) || undefined,
      };
    }

    const rawFilters = await response.json().catch(() => undefined) as unknown;
    return {
      ok: true,
      status: 'success',
      httpStatus: response.status,
      requestId: headerRequestId,
      rawFilters,
    };
  } catch (err: unknown) {
    clearTimeout(timer);
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: isTimeout ? 'provider_timeout' : 'provider_error',
      errorMessage: isTimeout ? 'Request timed out' : (err instanceof Error ? err.message : 'Unknown error'),
    };
  }
}
