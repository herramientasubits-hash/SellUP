// HUBSPOT-OWNER-GUARD-1 (dueña 11-12, caso Coppel) — una empresa de HubSpot que NO está
// libre nunca queda a nombre de otra persona que su dueño en HubSpot. En ningún lado de
// SellUp: empresas, contactos, búsquedas, aprobación, regla por actividad, asignar a mano.
//
// Esta es la regla ÚNICA. Lógica pura (sin red, sin env, sin reloj): el servidor lee HubSpot
// y le pasa lo leído (`hubspot-owner-guard.server.ts`).
//
//  · `open`    — libre según `hubspot-free-company-policy` (Recycled, bolsa, sin dueño, dueño
//                desactivado) o sin una PERSONA activa como dueña: cualquiera puede tenerla.
//  · `person`  — su dueño en HubSpot es una persona activa y la empresa no está libre: sólo
//                puede quedar a nombre de ese dueño (si es usuario activo de SellUp).
//  · `unknown` — no se pudo comprobar (HubSpot caído, sin conexión, dueño que no aparece en
//                ningún listado): se frena, nunca se le da a quien busca.

import {
  classifyHubSpotCompanyAvailability,
  type HubSpotFreeReason,
  type HubSpotOwnerDirectory,
} from '@/server/integrations/hubspot-free-company-policy';

export type HubSpotCompanyOwnership =
  | { kind: 'open'; reason: HubSpotFreeReason | 'no_person_owner' | 'not_in_hubspot' }
  | {
      kind: 'person';
      hubspotOwnerId: string;
      ownerEmail: string | null;
      /** Usuario ACTIVO de SellUp con ese correo, o `null` si no lo es. */
      ownerUserId: string | null;
    }
  | { kind: 'unknown'; reason: string };

function clean(value: unknown): string | null {
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** Clasifica una ficha de HubSpot ya leída (propiedades de la política + directorio de dueños). */
export function classifyHubSpotCompanyOwnership(input: {
  properties: Readonly<Record<string, unknown>>;
  owners: HubSpotOwnerDirectory | null;
  ownerEmail: string | null;
  ownerUserId: string | null;
  now: Date;
}): HubSpotCompanyOwnership {
  if (!input.owners) return { kind: 'unknown', reason: 'owner_directory_unavailable' };
  const availability = classifyHubSpotCompanyAvailability(input.properties, input.owners, input.now);
  if (availability.free) return { kind: 'open', reason: availability.reason };

  const ownerId = clean(input.properties.hubspot_owner_id);
  if (ownerId === null || input.owners.poolIds.has(ownerId) || input.owners.deactivatedIds.has(ownerId)) {
    // Ocupada (cliente, negocio, actividad reciente) pero sin una persona que la tenga.
    return { kind: 'open', reason: 'no_person_owner' };
  }
  if (input.owners.activeIds.has(ownerId)) {
    return {
      kind: 'person',
      hubspotOwnerId: ownerId,
      ownerEmail: input.ownerEmail?.trim().toLowerCase() || null,
      ownerUserId: input.ownerUserId,
    };
  }
  // Un dueño que no aparece en ningún listado no se presume libre (misma regla que la bolsa).
  return { kind: 'unknown', reason: 'unknown_owner' };
}

export type AccountOwnerBlockReason = 'owner_not_in_sellup' | 'hubspot_unavailable';

export type AllowedAccountOwner =
  | { ok: true; ownerId: string; fromHubSpot: boolean }
  | { ok: false; reason: AccountOwnerBlockReason; ownerEmail: string | null };

/**
 * A nombre de quién puede quedar la empresa en SellUp cuando alguien la trae, la crea o
 * la aprueba (`proposedOwnerId` = quien busca / quien aprueba / el asignado).
 */
export function decideAllowedAccountOwner(
  ownership: HubSpotCompanyOwnership,
  proposedOwnerId: string,
): AllowedAccountOwner {
  if (ownership.kind === 'open') return { ok: true, ownerId: proposedOwnerId, fromHubSpot: false };
  if (ownership.kind === 'unknown') return { ok: false, reason: 'hubspot_unavailable', ownerEmail: null };
  if (ownership.ownerUserId) {
    return { ok: true, ownerId: ownership.ownerUserId, fromHubSpot: ownership.ownerUserId !== proposedOwnerId };
  }
  return { ok: false, reason: 'owner_not_in_sellup', ownerEmail: ownership.ownerEmail };
}

/** ¿Puede la empresa pasar a `targetUserId`? (regla por actividad, «Asignar a…», editar). */
export function canAssignHubSpotCompanyTo(ownership: HubSpotCompanyOwnership, targetUserId: string): boolean {
  if (ownership.kind === 'open') return true;
  if (ownership.kind === 'unknown') return false;
  return ownership.ownerUserId !== null && ownership.ownerUserId === targetUserId;
}

/** Mensaje para la persona: por qué no se le puede dar la empresa. */
export function describeHubSpotOwnerBlock(
  companyName: string | null,
  ownership: HubSpotCompanyOwnership,
): string {
  const name = companyName?.trim() ? `«${companyName.trim()}»` : 'Esta empresa';
  if (ownership.kind === 'unknown') {
    return `${name}: no se pudo comprobar su dueño en HubSpot. Inténtalo de nuevo en unos minutos.`;
  }
  if (ownership.kind === 'person') {
    const who = ownership.ownerEmail ?? 'otra persona';
    return `${name} es de ${who} en HubSpot y no está libre: no se puede asignar a otra persona.`;
  }
  return `${name} no se puede asignar.`;
}

/**
 * Varias fichas de HubSpot para la misma empresa (dominio con dos fichas, ficha enlazada +
 * ficha hallada en vivo): todas deben permitir el mismo responsable. Una que no se pudo
 * comprobar, o dos personas distintas, bloquean.
 */
export function decideAllowedAccountOwnerAcross(
  ownerships: readonly HubSpotCompanyOwnership[],
  proposedOwnerId: string,
): { ok: true; ownerId: string; fromHubSpot: boolean } | { ok: false; blocking: HubSpotCompanyOwnership } {
  let ownerId = proposedOwnerId;
  let fromHubSpot = false;
  for (const ownership of ownerships) {
    const allowed = decideAllowedAccountOwner(ownership, proposedOwnerId);
    if (!allowed.ok) return { ok: false, blocking: ownership };
    if (allowed.fromHubSpot) {
      if (fromHubSpot && allowed.ownerId !== ownerId) return { ok: false, blocking: ownership };
      ownerId = allowed.ownerId;
      fromHubSpot = true;
    }
  }
  return { ok: true, ownerId, fromHubSpot };
}
