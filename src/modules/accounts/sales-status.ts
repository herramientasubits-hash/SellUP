// ============================================================
// Estados comerciales de la empresa y «Tus vistas» (migración 175).
//
// Propuesta 03-12 (v2): dos tipos de vista en «Empresas».
//   · Vistas de ESTADO (predeterminadas, iguales para todos): el estado
//     comercial — compartido, lo ve todo el equipo. Una empresa tiene uno solo.
//   · TUS VISTAS (personales): carpetas privadas de cada persona; no cambian el
//     estado ni viajan a HubSpot. Una empresa está en una sola vista tuya (V-3).
// En ambos casos la empresa sale de la Lista de empresas SIN archivarse.
//
// Este archivo es puro (sin base ni red): reglas, rótulos y filtros. Lo usan las
// acciones de servidor, el menú lateral y la tabla, y lo fijan sus pruebas.
// ============================================================

export const ACCOUNT_SALES_STATUSES = [
  'in_conversation',
  'meeting_scheduled',
  'open_deal',
  'customer',
  'bad_timing',
  'no_answer',
  'not_interested',
] as const;

export type AccountSalesStatus = (typeof ACCOUNT_SALES_STATUSES)[number];

/** Quién puso el estado: una persona, o la sincronización con HubSpot. */
export type AccountSalesStatusSource = 'manual' | 'hubspot';

/** Los que pone una persona (Negocio abierto y Cliente sólo los pone HubSpot). */
export const MANUAL_SALES_STATUSES = [
  'in_conversation',
  'meeting_scheduled',
  'bad_timing',
  'no_answer',
  'not_interested',
] as const satisfies readonly AccountSalesStatus[];

export type ManualAccountSalesStatus = (typeof MANUAL_SALES_STATUSES)[number];

export const HUBSPOT_SALES_STATUSES = ['open_deal', 'customer'] as const satisfies readonly AccountSalesStatus[];

export const ACCOUNT_SALES_STATUS_LABELS: Record<AccountSalesStatus, string> = {
  in_conversation: 'En conversación',
  meeting_scheduled: 'Reunión agendada',
  open_deal: 'Negocio abierto',
  customer: 'Clientes',
  bad_timing: 'No es buen momento',
  no_answer: 'No contesta',
  not_interested: 'No le interesa',
};

/** En singular, para el chip de la ficha y la columna («Cliente», no «Clientes»). */
export const ACCOUNT_SALES_STATUS_CHIP_LABELS: Record<AccountSalesStatus, string> = {
  ...ACCOUNT_SALES_STATUS_LABELS,
  customer: 'Cliente',
};

export type AccountSalesStatusTone = 'brand' | 'info' | 'success' | 'warning' | 'neutral' | 'negative';

export const ACCOUNT_SALES_STATUS_TONE: Record<AccountSalesStatus, AccountSalesStatusTone> = {
  in_conversation: 'brand',
  meeting_scheduled: 'info',
  open_deal: 'success',
  customer: 'success',
  bad_timing: 'warning',
  no_answer: 'neutral',
  not_interested: 'negative',
};

/** Lo que verá HubSpot en `hs_lead_status` de la empresa (fase 3; aquí sólo se documenta). */
export const ACCOUNT_SALES_STATUS_HUBSPOT: Partial<Record<AccountSalesStatus, string>> = {
  in_conversation: 'CONNECTED',
  meeting_scheduled: 'CONNECTED',
  bad_timing: 'BAD_TIMING',
  no_answer: 'ATTEMPTED_TO_CONTACT',
  not_interested: 'UNQUALIFIED',
};

/**
 * V-2: los que sacan la empresa de la Lista de empresas. Los otros (En
 * conversación, Reunión agendada, Negocio abierto) se están trabajando: siguen.
 */
export const SALES_STATUSES_HIDDEN_FROM_MAIN = [
  'bad_timing',
  'no_answer',
  'not_interested',
  'customer',
] as const satisfies readonly AccountSalesStatus[];

export const SALES_STATUSES_KEPT_IN_MAIN = ['in_conversation', 'meeting_scheduled', 'open_deal'] as const;

/** «No le interesa» vuelve sola a la lista a los 120 días (cuando HubSpot la pasa a Recycled). */
export const NOT_INTERESTED_RETURN_DAYS = 120;

export const NOT_INTERESTED_REASONS = [
  { value: 'has_provider', label: 'Ya tiene proveedor' },
  { value: 'no_budget', label: 'Sin presupuesto' },
  { value: 'not_priority', label: 'No es prioridad' },
  { value: 'not_decision_maker', label: 'No es el decisor' },
  { value: 'other', label: 'Otro' },
] as const;

export type NotInterestedReason = (typeof NOT_INTERESTED_REASONS)[number]['value'];

export const SALES_STATUS_REASON_MAX = 500;

/** Topes de «Tus vistas». */
export const ACCOUNT_VIEWS_MAX_PER_USER = 30;
export const ACCOUNT_VIEW_NAME_MAX = 60;
/** Tope de una selección (la tabla nunca muestra más de 200 empresas). */
export const ACCOUNT_VIEWS_BULK_MAX = 200;

/** Los grupos del menú lateral (V-5: «Tus vistas»). */
export const ACCOUNT_VIEWS_GROUP_LABELS = { states: 'Estados', personal: 'Tus vistas' } as const;

export const SALES_STATUS_HUBSPOT_WINS_MESSAGE =
  'Esta empresa tiene un negocio abierto en HubSpot (o ya es cliente): ese estado lo pone HubSpot y no se cambia a mano.';
export const SALES_STATUS_UNAVAILABLE_MESSAGE =
  'Los estados y «Tus vistas» todavía no están activos en este entorno.';

export function isAccountSalesStatus(value: unknown): value is AccountSalesStatus {
  return typeof value === 'string' && (ACCOUNT_SALES_STATUSES as readonly string[]).includes(value);
}

export function isManualSalesStatus(value: unknown): value is ManualAccountSalesStatus {
  return typeof value === 'string' && (MANUAL_SALES_STATUSES as readonly string[]).includes(value);
}

export function isHubSpotSalesStatus(value: unknown): boolean {
  return typeof value === 'string' && (HUBSPOT_SALES_STATUSES as readonly string[]).includes(value);
}

// ── Fechas ──────────────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;

/** `AAAA-MM-DD` válido. */
export function isIsoDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** El instante desde el que un «No le interesa» ya volvió (hoy menos 120 días). */
export function notInterestedCutoff(now: Date): string {
  return new Date(now.getTime() - NOT_INTERESTED_RETURN_DAYS * DAY_MS).toISOString();
}

// ── Vuelven solas a la lista ────────────────────────────────────────────────

export interface SalesStatusSnapshot {
  sales_status: AccountSalesStatus | null;
  sales_status_at: string | null;
  sales_status_retry_at: string | null;
}

/**
 * ¿La empresa ya volvió sola a la Lista de empresas? «No es buen momento» cuando
 * llega su fecha; «No le interesa» a los 120 días. Llega con «Volvió: retomar».
 * Se calcula al leer (no hay tarea que la mueva): su estado queda en el historial.
 */
export function hasReturnedToList(snapshot: SalesStatusSnapshot, today: string, now: Date): boolean {
  if (snapshot.sales_status === 'bad_timing') {
    return Boolean(snapshot.sales_status_retry_at && snapshot.sales_status_retry_at <= today);
  }
  if (snapshot.sales_status === 'not_interested') {
    if (!snapshot.sales_status_at) return false;
    return new Date(snapshot.sales_status_at).getTime() <= new Date(notInterestedCutoff(now)).getTime();
  }
  return false;
}

/** ¿Se ve en la Lista de empresas (sin contar «Tus vistas»)? */
export function isInMainList(snapshot: SalesStatusSnapshot, today: string, now: Date): boolean {
  if (snapshot.sales_status === null) return true;
  if ((SALES_STATUSES_KEPT_IN_MAIN as readonly string[]).includes(snapshot.sales_status)) return true;
  return hasReturnedToList(snapshot, today, now);
}

/** ¿Se ve en la vista de este estado? Las que ya volvieron a la lista, no. */
export function isInStatusView(
  snapshot: SalesStatusSnapshot,
  status: AccountSalesStatus,
  today: string,
  now: Date,
): boolean {
  return snapshot.sales_status === status && !hasReturnedToList(snapshot, today, now);
}

// ── Filtros de PostgREST (los mismos que las reglas de arriba) ──────────────

/**
 * Las filas de la Lista de empresas, como lista de `or` de PostgREST: sin estado,
 * las que se están trabajando y las que ya volvieron.
 */
export function mainListStatusOrClause(today: string, now: Date): string {
  return [
    'sales_status.is.null',
    `sales_status.in.(${SALES_STATUSES_KEPT_IN_MAIN.join(',')})`,
    `and(sales_status.eq.bad_timing,sales_status_retry_at.lte.${today})`,
    `and(sales_status.eq.not_interested,sales_status_at.lte.${notInterestedCutoff(now)})`,
  ].join(',');
}

/**
 * Junta varias listas de `or` en un solo filtro (`a AND b`). PostgREST no garantiza
 * cómo combina dos parámetros `or`, así que se manda uno solo:
 * `and(or(<a>),or(<b>))`. Devuelve `null` si no hay nada que filtrar.
 */
export function combineOrClauses(clauses: ReadonlyArray<string | null | undefined>): string | null {
  const present = clauses.filter((clause): clause is string => typeof clause === 'string' && clause.length > 0);
  if (present.length === 0) return null;
  if (present.length === 1) return present[0];
  return `and(${present.map((clause) => `or(${clause})`).join(',')})`;
}

// ── Qué lista se pidió (parámetros de la URL) ───────────────────────────────

export type AccountsListSelection =
  | { kind: 'main' }
  | { kind: 'all' }
  | { kind: 'status'; status: AccountSalesStatus }
  | { kind: 'view'; viewId: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** `?estado=no_answer`, `?estado=todas` o `?vista=<id>`; cualquier otra cosa es la lista normal. */
export function parseAccountsListSelection(params: { estado?: string | null; vista?: string | null }): AccountsListSelection {
  if (isUuid(params.vista)) return { kind: 'view', viewId: params.vista.toLowerCase() };
  if (params.estado === 'todas') return { kind: 'all' };
  if (isAccountSalesStatus(params.estado)) return { kind: 'status', status: params.estado };
  return { kind: 'main' };
}

export const ACCOUNTS_EMPRESAS_BASE_HREF = '/accounts?tab=empresas';

export function accountsStatusHref(status: AccountSalesStatus): string {
  return `${ACCOUNTS_EMPRESAS_BASE_HREF}&estado=${status}`;
}

export function accountsViewHref(viewId: string): string {
  return `${ACCOUNTS_EMPRESAS_BASE_HREF}&vista=${viewId}`;
}

export const ACCOUNTS_ALL_HREF = `${ACCOUNTS_EMPRESAS_BASE_HREF}&estado=todas`;

// ── Entrada de «Cambiar estado» ─────────────────────────────────────────────

export interface SetSalesStatusInput {
  status: ManualAccountSalesStatus;
  /** «No le interesa»: uno de `NOT_INTERESTED_REASONS`; con «Otro», `note` dice cuál. */
  reason?: string | null;
  note?: string | null;
  /** «No es buen momento»: fecha para retomar (obligatoria). «Reunión agendada»: fecha (opcional). */
  date?: string | null;
  /** «No contesta»: número de intentos (opcional). */
  attempts?: number | null;
}

export interface SalesStatusUpdate {
  sales_status: ManualAccountSalesStatus;
  sales_status_source: 'manual';
  sales_status_reason: string | null;
  sales_status_retry_at: string | null;
}

export type NormalizeSalesStatusResult = { ok: true; update: SalesStatusUpdate } | { ok: false; error: string };

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > 0 ? text : null;
}

/**
 * Valida lo que pide cada estado y arma la actualización. El motivo se guarda en
 * texto legible (lo lee el historial y la ficha): «No le interesa · Sin presupuesto».
 */
export function normalizeSalesStatusInput(input: Partial<SetSalesStatusInput> | null | undefined, today: string): NormalizeSalesStatusResult {
  const status = input?.status;
  if (!isManualSalesStatus(status)) {
    return isHubSpotSalesStatus(status)
      ? { ok: false, error: 'Negocio abierto y Cliente los pone HubSpot: no se marcan a mano.' }
      : { ok: false, error: 'Elige un estado.' };
  }
  const note = cleanText(input?.note);
  let reason: string | null = null;
  let retryAt: string | null = null;

  switch (status) {
    case 'bad_timing': {
      if (!isIsoDay(input?.date)) return { ok: false, error: 'Elige la fecha para retomar.' };
      if (input.date <= today) return { ok: false, error: 'La fecha para retomar tiene que ser después de hoy.' };
      retryAt = input.date;
      reason = note;
      break;
    }
    case 'meeting_scheduled': {
      if (input?.date != null && input.date !== '' && !isIsoDay(input.date)) {
        return { ok: false, error: 'La fecha de la reunión no es válida.' };
      }
      const day = isIsoDay(input?.date) ? input.date : null;
      reason = [day ? `Reunión: ${day}` : null, note].filter(Boolean).join(' · ') || null;
      break;
    }
    case 'no_answer': {
      const attempts = input?.attempts;
      if (attempts != null && (!Number.isInteger(attempts) || attempts < 1 || attempts > 99)) {
        return { ok: false, error: 'El número de intentos va de 1 a 99.' };
      }
      reason = [attempts ? `${attempts} ${attempts === 1 ? 'intento' : 'intentos'}` : null, note].filter(Boolean).join(' · ') || null;
      break;
    }
    case 'not_interested': {
      const option = NOT_INTERESTED_REASONS.find((item) => item.value === input?.reason);
      if (!option) return { ok: false, error: 'Elige el motivo.' };
      if (option.value === 'other' && !note) return { ok: false, error: 'Cuenta cuál es el motivo.' };
      reason = option.value === 'other' ? note : [option.label, note].filter(Boolean).join(' · ');
      break;
    }
    case 'in_conversation': {
      reason = note;
      break;
    }
  }

  if (reason && reason.length > SALES_STATUS_REASON_MAX) reason = reason.slice(0, SALES_STATUS_REASON_MAX);
  return {
    ok: true,
    update: { sales_status: status, sales_status_source: 'manual', sales_status_reason: reason, sales_status_retry_at: retryAt },
  };
}

/**
 * ¿Se puede cambiar a mano? Los estados de HubSpot ganan: con negocio abierto o
 * siendo cliente, la persona no puede marcar otro (ni quitarlo).
 */
export function canChangeSalesStatusManually(current: { sales_status: string | null; sales_status_source: string | null }): boolean {
  return !(current.sales_status_source === 'hubspot' || isHubSpotSalesStatus(current.sales_status));
}

// ── Tus vistas ──────────────────────────────────────────────────────────────

export type NormalizeViewNameResult = { ok: true; name: string } | { ok: false; error: string };

export function normalizeAccountViewName(name: unknown, existing: readonly { id: string; name: string }[], selfId?: string): NormalizeViewNameResult {
  const clean = cleanText(name);
  if (!clean) return { ok: false, error: 'Ponle un nombre a la vista.' };
  if (clean.length > ACCOUNT_VIEW_NAME_MAX) return { ok: false, error: `El nombre va hasta ${ACCOUNT_VIEW_NAME_MAX} caracteres.` };
  const key = viewNameKey(clean);
  if (existing.some((view) => view.id !== selfId && viewNameKey(view.name) === key)) {
    return { ok: false, error: `Ya tienes una vista que se llama «${clean}».` };
  }
  return { ok: true, name: clean };
}

export function viewNameKey(name: string): string {
  return name.replace(/\s+/g, ' ').trim().toLocaleLowerCase('es');
}

/** Ids únicos y válidos de una selección; `null` si está vacía o pasa el tope. */
export function cleanAccountIds(ids: unknown): string[] | null {
  if (!Array.isArray(ids)) return null;
  const unique = [...new Set(ids.filter(isUuid).map((id) => id.toLowerCase()))];
  if (unique.length === 0 || unique.length > ACCOUNT_VIEWS_BULK_MAX) return null;
  return unique;
}

// ── Menú lateral ────────────────────────────────────────────────────────────

export interface AccountStatusMenuEntry {
  status: AccountSalesStatus;
  label: string;
  count: number;
  /** Lo pone HubSpot (se muestra con «HubSpot»). */
  fromHubSpot: boolean;
}

export interface AccountViewMenuEntry {
  id: string;
  name: string;
  count: number;
  hideFromMainList: boolean;
}

export interface AccountViewsMenu {
  available: boolean;
  states: AccountStatusMenuEntry[];
  views: AccountViewMenuEntry[];
  /** Empresas de tu alcance que hoy no están en la Lista de empresas (por estado o por tus vistas). */
  outsideMainCount: number;
}

export const EMPTY_ACCOUNT_VIEWS_MENU: AccountViewsMenu = { available: false, states: [], views: [], outsideMainCount: 0 };

/**
 * Los estados del menú, en el orden de la propuesta. Negocio abierto y Cliente
 * los pone HubSpot (fase 3): mientras no haya ninguna, no se muestran vacíos.
 */
export function buildStatusMenu(counts: Partial<Record<AccountSalesStatus, number>>): AccountStatusMenuEntry[] {
  return ACCOUNT_SALES_STATUSES.map((status) => ({
    status,
    label: ACCOUNT_SALES_STATUS_LABELS[status],
    count: counts[status] ?? 0,
    fromHubSpot: isHubSpotSalesStatus(status),
  })).filter((entry) => !entry.fromHubSpot || entry.count > 0);
}

/** Evento del navegador: algo cambió estados o vistas (el menú vuelve a contar). */
export const ACCOUNT_VIEWS_CHANGED_EVENT = 'sellup:account-views-changed';

/** Detalle del historial: de → a, motivo, quién y origen. */
export function salesStatusAuditDetails(args: {
  from: string | null;
  to: string | null;
  reason: string | null;
  retryAt: string | null;
  source: AccountSalesStatusSource;
  bulk?: { selection_size: number };
}): Record<string, unknown> {
  return {
    from: args.from,
    to: args.to,
    reason: args.reason,
    retry_at: args.retryAt,
    source: args.source,
    ...(args.bulk ? { bulk: true, selection_size: args.bulk.selection_size } : {}),
  };
}

/** «De “No contesta” a “En conversación” · Sin presupuesto», para el historial. */
export function describeSalesStatusAudit(details: Record<string, unknown> | null | undefined): string | null {
  const label = (value: unknown) => (isAccountSalesStatus(value) ? ACCOUNT_SALES_STATUS_CHIP_LABELS[value] : null);
  const from = label(details?.from);
  const to = label(details?.to);
  const parts: string[] = [];
  if (from && to) parts.push(`De «${from}» a «${to}»`);
  else if (to) parts.push(`A «${to}»`);
  else if (from) parts.push(`Se quitó «${from}»`);
  if (typeof details?.reason === 'string' && details.reason) parts.push(details.reason);
  if (isIsoDay(details?.retry_at)) parts.push(`Retomar: ${details.retry_at}`);
  if (details?.source === 'hubspot') parts.push('Desde HubSpot');
  return parts.length > 0 ? parts.join(' · ') : null;
}
