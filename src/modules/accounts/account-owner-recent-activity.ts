/**
 * Regla comercial (feedback 04-12): el responsable de una empresa NO se decide sólo por el
 * dueño que figura en HubSpot. Si en los últimos 3 meses la actividad comercial de la
 * empresa en HubSpot (llamadas, reuniones, correos, notas) es de OTRA persona, la empresa
 * es de quien está trabajándola.
 *
 * HUBSPOT-OWNER-GUARD-1 (dueña 11-12, caso Coppel): sólo vale para empresas LIBRES (o sin una
 * persona como dueña). Si en HubSpot es de una persona activa y no está libre, manda ese dueño:
 * la actividad de otro nunca se la quita.
 *
 * Rosario 16-12 (Corporación Fernández): si alguien ASIGNÓ la empresa a su responsable (a mano,
 * por el Llamatón o pasándola en HubSpot), la actividad de otro sólo se avisa: no se la quita.
 *
 * Núcleo puro: recibe la actividad ya leída y decide. No lee ni escribe nada.
 */

import { canAssignHubSpotCompanyTo, type HubSpotCompanyOwnership } from './hubspot-owner-guard';

export const RECENT_ACTIVITY_OWNER_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Lo que cuenta como trabajar la empresa. Tareas (agenda) y negocios no cuentan. */
export const OWNER_ACTIVITY_KINDS = ['call', 'meeting', 'email', 'note'] as const;
export type OwnerActivityKind = (typeof OWNER_ACTIVITY_KINDS)[number];

export interface OwnerActivityInput {
  kind: string;
  occurredAt: string | null;
  /** `hubspot_owner_id` del registro de actividad. */
  ownerId: string | null;
}

export interface RecentActivityOwner {
  hubspotOwnerId: string;
  /** Actividades suyas en la ventana. */
  count: number;
  /** Actividades con dueño en la ventana (de todos). */
  total: number;
  lastActivityAt: string;
}

/**
 * Quién trabajó la empresa en los últimos `days` días: la persona con MÁS actividades;
 * a igualdad, la de la actividad más reciente. `null` si no hubo actividad con dueño.
 */
export function decideRecentActivityOwner(
  items: readonly OwnerActivityInput[],
  nowMs: number,
  days: number = RECENT_ACTIVITY_OWNER_DAYS,
): RecentActivityOwner | null {
  const since = nowMs - days * DAY_MS;
  const byOwner = new Map<string, { count: number; lastMs: number }>();
  let total = 0;
  for (const item of items) {
    if (!(OWNER_ACTIVITY_KINDS as readonly string[]).includes(item.kind)) continue;
    const ownerId = item.ownerId?.trim();
    const atMs = item.occurredAt ? Date.parse(item.occurredAt) : Number.NaN;
    if (!ownerId || !Number.isFinite(atMs) || atMs < since || atMs > nowMs + DAY_MS) continue;
    total += 1;
    const current = byOwner.get(ownerId) ?? { count: 0, lastMs: 0 };
    byOwner.set(ownerId, { count: current.count + 1, lastMs: Math.max(current.lastMs, atMs) });
  }
  let best: { ownerId: string; count: number; lastMs: number } | null = null;
  for (const [ownerId, stats] of byOwner) {
    if (!best || stats.count > best.count || (stats.count === best.count && stats.lastMs > best.lastMs)) {
      best = { ownerId, ...stats };
    }
  }
  if (!best) return null;
  return {
    hubspotOwnerId: best.ownerId,
    count: best.count,
    total,
    lastActivityAt: new Date(best.lastMs).toISOString(),
  };
}

export type ActivityOwnerChange =
  | { change: false; reason: 'no_activity' | 'same_owner' | 'not_sellup_user' | 'not_free' | 'handed_over' }
  | { change: true; ownerId: string };

/**
 * ¿Hay que cambiar el responsable de SellUp? Sólo si quien trabajó la empresa es un usuario
 * ACTIVO de SellUp (`activityOwnerUserId`), no es ya el responsable y la empresa puede pasar a
 * esa persona (`ownership`: libre, o es su dueño en HubSpot). Sin `ownership` (no se pudo
 * comprobar HubSpot) no cambia nada. Si en HubSpot la pasaron al responsable actual DESPUÉS
 * de esa actividad (`handedOverAtMs`), tampoco: el traspaso es más nuevo.
 */
export function decideActivityOwnerChange(input: {
  currentOwnerId: string | null;
  activity: RecentActivityOwner | null;
  activityOwnerUserId: string | null;
  ownership: HubSpotCompanyOwnership | null;
  handedOverAtMs?: number | null;
}): ActivityOwnerChange {
  if (!input.activity) return { change: false, reason: 'no_activity' };
  if (!input.activityOwnerUserId) return { change: false, reason: 'not_sellup_user' };
  if (input.activityOwnerUserId === input.currentOwnerId) return { change: false, reason: 'same_owner' };
  if (!input.ownership || !canAssignHubSpotCompanyTo(input.ownership, input.activityOwnerUserId)) {
    return { change: false, reason: 'not_free' };
  }
  if (input.handedOverAtMs != null && input.handedOverAtMs > Date.parse(input.activity.lastActivityAt)) {
    return { change: false, reason: 'handed_over' };
  }
  return { change: true, ownerId: input.activityOwnerUserId };
}

/** Último `account_owner_changed` del historial de la empresa. */
export interface OwnerChangeRecord {
  at: string;
  details: unknown;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/**
 * ¿El responsable actual lo puso alguien a propósito? Sí: a mano, por el Llamatón, al pedirla
 * con «Enriquecer empresa de HubSpot» o porque en HubSpot se la pasaron. No: lo que SellUp
 * dedujo solo (quien buscó, la actividad) o el dueño que traía HubSpot al crearla.
 */
export function isOwnerAssignedOnPurpose(input: {
  ownerId: string | null;
  lastChange: OwnerChangeRecord | null;
  metadata: unknown;
}): boolean {
  if (!input.ownerId) return false;
  const { lastChange } = input;
  const details = asRecord(lastChange?.details);
  if (lastChange && details.to === input.ownerId && (details.automatic !== true || details.source === 'hubspot_owner_changed')) {
    return true;
  }
  // El Llamatón no deja un cambio en el historial si la empresa YA era de esa persona.
  const llamaton = asRecord(asRecord(input.metadata).llamaton);
  if (llamaton.outcome !== 'ready' || typeof llamaton.processed_at !== 'string') return false;
  return !lastChange || Date.parse(llamaton.processed_at) >= Date.parse(lastChange.at);
}
