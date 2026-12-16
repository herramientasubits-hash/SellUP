// ACCOUNT-OWNER-HUBSPOT-NOTICE-1 — de dónde salió el responsable de una empresa y si coincide
// con el dueño que tiene en HubSpot. Puro: sin red ni base.
//
// Por qué (22-10): en 90 de 103 empresas enlazadas a HubSpot el responsable de SellUp no era el
// dueño de HubSpot. Los vendedores entraron a SellUp el 20-10; las empresas traídas antes
// quedaron a nombre de quien buscó y ese responsable ya no se corrige solo. Aquí no se cambia a
// nadie: se guarda lo que dice HubSpot y la ficha lo avisa.

/** Lo que dice HubSpot del dueño de la empresa, guardado en `accounts.metadata.hubspot_owner`. */
export interface HubSpotOwnerSnapshot {
  hubspot_owner_id: string | null;
  email: string | null;
  /** Usuario activo de SellUp con ese correo; null si no tiene usuario o no está activo. */
  sellup_user_id: string | null;
  read_at: string;
}

/** De dónde salió el responsable, guardado en `accounts.metadata.owner_origin`. */
export interface AccountOwnerOrigin {
  /** `hubspot_owner_changed` — en HubSpot la pasaron a otra persona y SellUp lo siguió. */
  source: 'hubspot_owner' | 'searcher' | 'recent_activity' | 'hubspot_owner_changed';
  decided_at: string;
}

export function buildHubSpotOwnerSnapshot(input: {
  hubspotOwnerId: string | null;
  hubspotOwnerEmail: string | null;
  hubspotOwnerUserId: string | null;
  nowIso: string;
}): HubSpotOwnerSnapshot {
  return {
    hubspot_owner_id: input.hubspotOwnerId,
    email: input.hubspotOwnerEmail,
    sellup_user_id: input.hubspotOwnerUserId,
    read_at: input.nowIso,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readHubSpotOwnerSnapshot(metadata: unknown): HubSpotOwnerSnapshot | null {
  if (!isRecord(metadata) || !isRecord(metadata.hubspot_owner)) return null;
  const raw = metadata.hubspot_owner;
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  const readAt = text(raw.read_at);
  if (!readAt) return null;
  return {
    hubspot_owner_id: text(raw.hubspot_owner_id),
    email: text(raw.email)?.toLowerCase() ?? null,
    sellup_user_id: text(raw.sellup_user_id),
    read_at: readAt,
  };
}

/**
 * Regla comercial 04-12 — quién trabajó la empresa en HubSpot en los últimos 3 meses,
 * guardado en `accounts.metadata.hubspot_activity_owner`.
 */
export interface HubSpotActivityOwnerSnapshot {
  hubspot_owner_id: string;
  email: string | null;
  sellup_user_id: string | null;
  count: number;
  total: number;
  last_activity_at: string;
  read_at: string;
}

export function readActivityOwnerSnapshot(metadata: unknown): HubSpotActivityOwnerSnapshot | null {
  if (!isRecord(metadata) || !isRecord(metadata.hubspot_activity_owner)) return null;
  const raw = metadata.hubspot_activity_owner;
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  const ownerId = text(raw.hubspot_owner_id);
  const readAt = text(raw.read_at);
  const lastAt = text(raw.last_activity_at);
  if (!ownerId || !readAt || !lastAt) return null;
  const count = typeof raw.count === 'number' && raw.count > 0 ? raw.count : 0;
  return {
    hubspot_owner_id: ownerId,
    email: text(raw.email)?.toLowerCase() ?? null,
    sellup_user_id: text(raw.sellup_user_id),
    count,
    total: typeof raw.total === 'number' && raw.total >= count ? raw.total : count,
    last_activity_at: lastAt,
    read_at: readAt,
  };
}

export type OwnerVsHubSpotNotice =
  /** El responsable es quien trabajó la empresa en los últimos 3 meses (regla 04-12). */
  | { kind: 'activity_owner'; activityOwnerEmail: string; count: number; total: number; readAt: string }
  /** Quien trabajó la empresa en los últimos 3 meses es otro usuario de SellUp. */
  | { kind: 'activity_other'; activityOwnerEmail: string; count: number; total: number; readAt: string }
  /** El dueño de HubSpot es otro usuario de SellUp. */
  | { kind: 'other_sellup_user'; hubspotOwnerEmail: string; readAt: string }
  /** El dueño de HubSpot no tiene usuario activo en SellUp (buzón genérico, ya no está…). */
  | { kind: 'not_in_sellup'; hubspotOwnerEmail: string; readAt: string };

/** ¿SellUp siguió un cambio de dueño de HubSpot posterior a esa actividad? */
function wasOwnerChangedInHubSpotAfter(metadata: unknown, lastActivityAt: string): boolean {
  if (!isRecord(metadata) || !isRecord(metadata.owner_origin)) return false;
  const { source, decided_at: decidedAt } = metadata.owner_origin;
  if (source !== 'hubspot_owner_changed' || typeof decidedAt !== 'string') return false;
  return Date.parse(decidedAt) > Date.parse(lastActivityAt);
}

/**
 * ¿Hay que avisar en la ficha? Sólo cuando HubSpot tiene un dueño con correo y no es el
 * responsable actual. Sin lectura de HubSpot guardada, no se avisa (no se adivina).
 */
export function describeOwnerVsHubSpot(input: {
  ownerId: string | null;
  metadata: unknown;
}): OwnerVsHubSpotNotice | null {
  const snapshot = readHubSpotOwnerSnapshot(input.metadata);
  // La actividad de los últimos 3 meses manda sobre el dueño que figura en HubSpot (04-12),
  // salvo que en HubSpot la hayan pasado al responsable DESPUÉS de esa actividad (16-12).
  const activity = readActivityOwnerSnapshot(input.metadata);
  const handedOverAfterActivity =
    activity !== null &&
    input.ownerId !== null &&
    snapshot?.sellup_user_id === input.ownerId &&
    wasOwnerChangedInHubSpotAfter(input.metadata, activity.last_activity_at);
  if (!handedOverAfterActivity && activity?.email && activity.sellup_user_id) {
    const base = { activityOwnerEmail: activity.email, count: activity.count, total: activity.total, readAt: activity.read_at };
    return activity.sellup_user_id === input.ownerId ? { kind: 'activity_owner', ...base } : { kind: 'activity_other', ...base };
  }
  if (!snapshot?.email) return null;
  if (snapshot.sellup_user_id && snapshot.sellup_user_id === input.ownerId) return null;
  return snapshot.sellup_user_id
    ? { kind: 'other_sellup_user', hubspotOwnerEmail: snapshot.email, readAt: snapshot.read_at }
    : { kind: 'not_in_sellup', hubspotOwnerEmail: snapshot.email, readAt: snapshot.read_at };
}

/** Texto del aviso, corto y con el siguiente paso. */
export function ownerVsHubSpotCopy(notice: OwnerVsHubSpotNotice): { title: string; description: string } {
  if (notice.kind === 'activity_owner') {
    return {
      title: 'El responsable es quien trabajó la empresa en los últimos 3 meses',
      description: `${notice.activityOwnerEmail} tiene ${notice.count} de ${notice.total} actividades en HubSpot (llamadas, reuniones, correos, notas), aunque en HubSpot figure otro dueño.`,
    };
  }
  if (notice.kind === 'activity_other') {
    return {
      title: `En los últimos 3 meses esta empresa la trabaja ${notice.activityOwnerEmail}`,
      description: `Tiene ${notice.count} de ${notice.total} actividades en HubSpot. Si la empresa fue asignada a su responsable, o es suya en HubSpot, sigue a su nombre.`,
    };
  }
  if (notice.kind === 'other_sellup_user') {
    return {
      title: `En HubSpot esta empresa es de ${notice.hubspotOwnerEmail}`,
      description: 'El responsable en SellUp es otra persona. Si corresponde, cámbialo desde «Acciones».',
    };
  }
  return {
    title: `En HubSpot esta empresa es de ${notice.hubspotOwnerEmail}`,
    description: 'Ese dueño no tiene usuario activo en SellUp. Revisa quién debe llevarla.',
  };
}

/**
 * Para la columna de la lista: ¿el responsable es el dueño en HubSpot? Con la misma
 * lectura guardada que usa el aviso de la ficha (`metadata.hubspot_owner`). Sin
 * lectura con correo: «Sin dato».
 */
export function describeAccountOwnerCheck(
  ownerId: string | null,
  hubspotOwner: unknown,
): { check: 'match' | 'other_sellup_user' | 'not_in_sellup' | 'unknown'; email: string | null } {
  const metadata = { hubspot_owner: hubspotOwner };
  const snapshot = readHubSpotOwnerSnapshot(metadata);
  if (!snapshot?.email) return { check: 'unknown', email: null };
  const notice = describeOwnerVsHubSpot({ ownerId, metadata });
  const check = notice?.kind === 'other_sellup_user' || notice?.kind === 'not_in_sellup' ? notice.kind : 'match';
  return { check, email: snapshot.email };
}
