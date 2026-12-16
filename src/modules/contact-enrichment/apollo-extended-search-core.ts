// ============================================================
// Búsqueda extendida (waterfall de Apollo como último recurso) — núcleo PURO.
//
// Sin red, sin env, sin Supabase. Decide:
//   · con qué identidad se le pide a Apollo el waterfall de un contacto;
//   · cómo se lee la respuesta inmediata (aceptada o rechazada);
//   · cómo se lee el resultado que llega por webhook (o por recuperación):
//     el correo o teléfono encontrado, los créditos que Apollo cobró y las
//     fuentes que probó (sin datos personales);
//   · los textos de avisos y del modal, para que cuenten lo mismo en todas partes.
// ============================================================

export type ExtendedSearchChannel = 'email' | 'phone';

export type ExtendedSearchStatus = 'pending' | 'found' | 'not_found' | 'error' | 'saved' | 'discarded';

/**
 * Créditos que se piden al presupuesto antes de lanzar (lo que Apollo estima en
 * su panel de waterfall, 03-12: correo 1–2 por registro, teléfono 8–14). Es una referencia para
 * frenar a quien no tiene saldo, no el cobro: lo que se registra es lo que
 * Apollo informa en `credits_consumed`.
 */
export const EXTENDED_SEARCH_EXPECTED_CREDITS: Readonly<Record<ExtendedSearchChannel, number>> = {
  email: 2,
  phone: 14,
};

/** Pasado este tiempo sin webhook, SellUp le pregunta a Apollo por el resultado. */
export const EXTENDED_SEARCH_RECOVERY_AFTER_MS = 2 * 60 * 1000;
/**
 * Una búsqueda que sigue en curso pasado este tiempo se cierra como error
 * (Apollo no respondió ni por webhook ni por recuperación). Libera el botón y
 * deja de preguntar.
 */
export const EXTENDED_SEARCH_EXPIRE_AFTER_MS = 45 * 60 * 1000;

/** Operaciones en provider_usage_logs. */
export const EXTENDED_SEARCH_OPERATION_KEY: Readonly<Record<ExtendedSearchChannel, string>> = {
  email: 'waterfall_email',
  phone: 'waterfall_phone',
};

export const EXTENDED_SEARCH_NOTIFICATION_TYPE = 'apollo_extended_search_finished';

// ── Textos ───────────────────────────────────────────────────

export const EXTENDED_SEARCH_LABEL = 'Búsqueda extendida';

export const EXTENDED_SEARCH_CHANNEL_NOUN: Readonly<Record<ExtendedSearchChannel, string>> = {
  email: 'correo',
  phone: 'teléfono',
};

export const EXTENDED_SEARCH_COST_COPY: Readonly<Record<ExtendedSearchChannel, string>> = {
  email: '1 a 5 créditos (normalmente 1)',
  phone: '8 a 14 créditos',
};

export const EXTENDED_SEARCH_INTRO = {
  title: 'Búsqueda extendida de correos y teléfonos',
  lead:
    'Cuando Apollo y Lusha no encuentran el correo o el teléfono de un contacto, puedes pedir que SellUp busque en fuentes adicionales de Apollo.',
  points: [
    'Aparece un botón por dato: «Búsqueda extendida de correo» y «Búsqueda extendida de teléfono». Sólo se busca cuando tú lo pides.',
    'Tarda unos minutos. Puedes cerrar la ficha y seguir trabajando: te avisamos en SellUp y por Slack cuando termine, encuentre o no el dato.',
    'Consume créditos de Apollo de tu presupuesto individual: el correo cuesta de 1 a 5 créditos (normalmente 1) y el teléfono de 8 a 14, según la fuente que lo encuentre. Algunas fuentes cobran aunque no encuentren nada.',
    'Lo que encontremos queda por revisar: tú lo guardas o lo descartas, y lo guardado sigue el flujo de siempre hacia HubSpot.',
  ],
  where: 'Puedes activarla o desactivarla cuando quieras desde el menú de SellUp › Búsqueda extendida.',
} as const;

export function extendedSearchButtonLabel(channel: ExtendedSearchChannel): string {
  return `${EXTENDED_SEARCH_LABEL} de ${EXTENDED_SEARCH_CHANNEL_NOUN[channel]}`;
}

export function extendedSearchButtonHelper(channel: ExtendedSearchChannel): string {
  return `Busca en más fuentes de Apollo · ${EXTENDED_SEARCH_COST_COPY[channel]} · tarda unos minutos.`;
}

export const EXTENDED_SEARCH_PENDING_COPY =
  'Buscando en fuentes adicionales… Puedes cerrar la ficha: te avisamos cuando termine.';

export function extendedSearchNotFoundCopy(channel: ExtendedSearchChannel): string {
  return `La búsqueda extendida no encontró ${channel === 'email' ? 'un correo' : 'un teléfono'}.`;
}

export const EXTENDED_SEARCH_ERROR_COPY: Readonly<Record<string, string>> = {
  disabled: 'La búsqueda extendida no está disponible.',
  not_enabled_for_user: 'Activa la búsqueda extendida en el menú de SellUp para usarla.',
  not_found: 'No encontramos este contacto.',
  forbidden: 'No tienes acceso a este contacto.',
  already_has_value: 'Este contacto ya tiene ese dato.',
  missing_identity: 'Faltan datos del contacto (LinkedIn, o nombre y dominio) para buscarlo en Apollo.',
  already_pending: 'Ya hay una búsqueda extendida en curso para este dato.',
  budget_blocked: 'No hay créditos de Apollo suficientes para la búsqueda extendida.',
  budget_check_failed: 'No pudimos revisar los créditos de Apollo. Intenta de nuevo en unos minutos.',
  webhook_not_configured: 'Falta configurar la respuesta de Apollo en SellUp. Avísale a un admin.',
  waterfall_not_configured:
    'Apollo rechazó la búsqueda extendida: el waterfall no está configurado para este dato en la cuenta de Apollo.',
  provider_error: 'Apollo no respondió. Intenta de nuevo en unos minutos.',
  timeout: 'Apollo no terminó la búsqueda a tiempo. Puedes intentarlo de nuevo.',
  unavailable: 'La búsqueda extendida no está disponible en este momento.',
};

export function extendedSearchErrorCopy(code: string | null | undefined): string {
  return (code && EXTENDED_SEARCH_ERROR_COPY[code]) || EXTENDED_SEARCH_ERROR_COPY.unavailable;
}

// ── Identidad para Apollo ────────────────────────────────────

export interface ExtendedSearchCandidateIdentity {
  apolloPersonId: string | null;
  linkedinUrl: string | null;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  fullName: string | null;
  organizationName: string | null;
  domain: string | null;
}

export interface WaterfallMatchParams {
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

function clean(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

const APOLLO_PERSON_ID = /^[0-9a-f]{24}$/i;

function splitFullName(fullName: string | null): { first: string | null; last: string | null } {
  const parts = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return { first: parts[0] ?? null, last: null };
  return { first: parts[0], last: parts.slice(1).join(' ') };
}

/**
 * Parámetros de `people/match` para el waterfall de UN dato. La identidad más
 * fuerte manda: el id de Apollo, después el LinkedIn, después el correo (sólo
 * para buscar teléfono) y, si no hay nada de eso, nombre + empresa/dominio.
 * null ⇒ no hay identidad suficiente (no se llama a Apollo).
 */
export function buildWaterfallMatchParams(
  channel: ExtendedSearchChannel,
  identity: ExtendedSearchCandidateIdentity,
  webhookUrl: string,
): WaterfallMatchParams | null {
  const waterfall = channel === 'email' ? { run_waterfall_email: true } : { run_waterfall_phone: true };
  const apolloId = clean(identity.apolloPersonId);
  const linkedin = clean(identity.linkedinUrl);
  const email = channel === 'phone' ? clean(identity.email) : null;
  const split = splitFullName(clean(identity.fullName));
  const first = clean(identity.firstName) ?? split.first;
  const last = clean(identity.lastName) ?? split.last;
  const organization = clean(identity.organizationName);
  const domain = clean(identity.domain);

  const names = {
    ...(first ? { first_name: first } : {}),
    ...(last ? { last_name: last } : {}),
    ...(organization ? { organization_name: organization } : {}),
    ...(domain ? { domain } : {}),
  };

  if (apolloId && APOLLO_PERSON_ID.test(apolloId)) return { id: apolloId, ...waterfall, webhook_url: webhookUrl };
  if (linkedin) return { linkedin_url: linkedin, ...names, ...waterfall, webhook_url: webhookUrl };
  if (email) return { email, ...names, ...waterfall, webhook_url: webhookUrl };
  if (first && last && (organization || domain)) return { ...names, ...waterfall, webhook_url: webhookUrl };
  return null;
}

// ── Respuesta inmediata ──────────────────────────────────────

export type WaterfallStartInterpretation =
  | { accepted: true; requestId: string | null; uncertain?: true }
  | { accepted: false; errorCode: 'waterfall_not_configured' | 'provider_error' };

/** HTTP + body de `people/match` con waterfall ⇒ aceptada o no. */
export function interpretWaterfallStart(status: number, body: unknown, errorBody?: string | null): WaterfallStartInterpretation {
  // Sin respuesta, tiempo agotado o fallo de Apollo: no se sabe si el trabajo
  // arrancó (y cobró). Queda en curso para que el webhook (por el ref) o
  // la recuperación lo cierren; si nunca llega, vence.
  if (status === 0 || status === 408 || status >= 500) {
    return { accepted: true, requestId: null, uncertain: true };
  }
  if (status < 200 || status >= 300) {
    // 403/422 con mención al waterfall ⇒ la cuenta no lo tiene configurado o no tiene permiso.
    const text = (errorBody ?? '').toLowerCase();
    if ((status === 403 || status === 422 || status === 400) && text.includes('waterfall')) {
      return { accepted: false, errorCode: 'waterfall_not_configured' };
    }
    return { accepted: false, errorCode: 'provider_error' };
  }
  const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const waterfall = (record.waterfall && typeof record.waterfall === 'object' ? record.waterfall : {}) as Record<string, unknown>;
  const waterfallStatus = clean(waterfall.status)?.toLowerCase() ?? null;
  if (waterfallStatus === 'failed') return { accepted: false, errorCode: 'waterfall_not_configured' };
  const requestId = clean(record.request_id_str) ?? clean(record.request_id) ?? (typeof record.request_id === 'number' ? String(record.request_id) : null);
  if (waterfallStatus !== 'accepted') {
    // Sin objeto waterfall no se creó trabajo: Apollo no va a responder.
    return { accepted: false, errorCode: 'waterfall_not_configured' };
  }
  return { accepted: true, requestId };
}

// ── Resultado (webhook o recuperación) ───────────────────────

export interface WaterfallVendorTrace {
  name: string;
  status: string | null;
}

export interface WaterfallResult {
  foundValue: string | null;
  creditsConsumed: number | null;
  /** Fuentes probadas, sin los datos que devolvieron. */
  vendors: WaterfallVendorTrace[];
  requestId: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function firstEmail(person: Record<string, unknown>): string | null {
  for (const entry of asArray(person.emails)) {
    const email = clean(asRecord(entry)?.email ?? entry);
    if (email && EMAIL_SHAPE.test(email) && !email.toLowerCase().startsWith('email_not_unlocked')) return email;
  }
  return null;
}

function firstPhone(person: Record<string, unknown>): string | null {
  for (const entry of asArray(person.phone_numbers)) {
    const record = asRecord(entry);
    const phone = clean(record?.sanitized_number) ?? clean(record?.raw_number) ?? clean(entry);
    if (phone && phone.replace(/\D/g, '').length >= 7) return phone;
  }
  return null;
}

function vendorTrace(person: Record<string, unknown>, channel: ExtendedSearchChannel): WaterfallVendorTrace[] {
  const waterfall = asRecord(person.waterfall);
  const groups = asArray(waterfall?.[channel === 'email' ? 'emails' : 'phone_numbers']);
  const out: WaterfallVendorTrace[] = [];
  for (const group of groups) {
    for (const vendor of asArray(asRecord(group)?.vendors)) {
      const v = asRecord(vendor);
      const name = clean(v?.name) ?? clean(v?.id);
      if (name) out.push({ name, status: clean(v?.status) });
    }
  }
  return out.slice(0, 20);
}

/**
 * Lee el payload del webhook (el mismo que devuelve `webhook_result` dentro de
 * `webhook_result`). Acepta las dos formas. Nunca lanza.
 */
export function parseWaterfallResult(raw: unknown, channel: ExtendedSearchChannel): WaterfallResult {
  const outer = asRecord(raw) ?? {};
  const payload = asRecord(outer.webhook_result) ?? outer;
  const people = asArray(payload.people).map(asRecord).filter((p): p is Record<string, unknown> => p !== null);
  const person = people[0] ?? asRecord(payload.person) ?? null;
  return {
    foundValue: person ? (channel === 'email' ? firstEmail(person) : firstPhone(person)) : null,
    creditsConsumed: toNumber(payload.credits_consumed),
    vendors: person ? vendorTrace(person, channel) : [],
    requestId: clean(payload.request_id) ?? (typeof payload.request_id === 'number' ? String(payload.request_id) : null),
  };
}

/**
 * Respuesta de `GET webhook_result/{id}`: listo, todavía en curso o fallido.
 * 404 con RESULT_PENDING ⇒ en curso.
 */
export type WaterfallRecoveryReading =
  | { state: 'ready'; payload: unknown }
  | { state: 'pending' }
  | { state: 'failed' };

export function interpretWaterfallRecovery(status: number, body: unknown): WaterfallRecoveryReading {
  if (status === 404 || status === 429) return { state: 'pending' };
  if (status < 200 || status >= 300) return { state: 'failed' };
  const record = asRecord(body) ?? {};
  const webhookStatus = clean(record.webhook_status)?.toLowerCase() ?? null;
  if (webhookStatus === 'in_progress') return { state: 'pending' };
  if (webhookStatus === 'failed') return { state: 'failed' };
  if (!asRecord(record.webhook_result)) return { state: 'pending' };
  return { state: 'ready', payload: record.webhook_result };
}

// ── Avisos ───────────────────────────────────────────────────

export interface ExtendedSearchNotification {
  title: string;
  message: string;
  actionLabel: string;
  actionUrl: string;
}

export function buildExtendedSearchNotification(input: {
  channel: ExtendedSearchChannel;
  found: boolean;
  contactName: string | null;
  candidateId: string;
}): ExtendedSearchNotification {
  const noun = EXTENDED_SEARCH_CHANNEL_NOUN[input.channel];
  const who = clean(input.contactName) ?? 'tu contacto';
  return input.found
    ? {
        title: `Encontramos el ${noun} de ${who}`,
        message: `La búsqueda extendida encontró un ${noun}. Revísalo y guárdalo o descártalo.`,
        actionLabel: 'Revisar',
        actionUrl: `/contacts?candidate=${input.candidateId}`,
      }
    : {
        title: `Sin ${noun} para ${who}`,
        message: `La búsqueda extendida terminó sin encontrar un ${noun}.`,
        actionLabel: 'Ver contacto',
        actionUrl: `/contacts?candidate=${input.candidateId}`,
      };
}

// ── URL del webhook ──────────────────────────────────────────

export const EXTENDED_SEARCH_WEBHOOK_PATH = '/api/integrations/apollo/extended-search/webhook';

/**
 * URL pública a la que Apollo responde. Si hay una propia
 * (`APOLLO_EXTENDED_SEARCH_WEBHOOK_URL`) se usa; si no, se deriva de la del
 * reveal de teléfono (mismo dominio y mismo token, otra ruta), así no hace falta
 * configurar nada nuevo. Siempre lleva `ref=<uuid>` para correlacionar.
 * null ⇒ no hay de dónde sacarla (la búsqueda no se lanza).
 */
export function resolveExtendedSearchWebhookUrl(input: {
  explicitUrl: string | null | undefined;
  phoneRevealUrl: string | null | undefined;
  ref: string;
}): string | null {
  const base = clean(input.explicitUrl) ?? clean(input.phoneRevealUrl);
  if (!base) return null;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return null;
  }
  if (!clean(input.explicitUrl)) url.pathname = EXTENDED_SEARCH_WEBHOOK_PATH;
  if (!url.searchParams.get('token')) return null;
  url.searchParams.set('ref', input.ref);
  return url.toString();
}
