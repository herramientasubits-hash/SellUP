/**
 * duplicate-check-actor.ts — QUIÉN busca, para el chequeo de duplicados.
 *
 * FEEDBACK 11-12 (decisión de la dueña): una empresa cuya ficha de HubSpot está a
 * nombre de la MISMA persona que busca no es un prospecto nuevo: se descarta con el
 * motivo «Ya es tuya en HubSpot». En México, Sergio recibió como nuevas a Cemex y La
 * Europea, que en HubSpot eran suyas.
 *
 * Todos los caminos del Agente 1 llaman a `checkCompanyDuplicate` con su propia firma;
 * en vez de cablear el usuario por cada uno, la corrida lo fija aquí UNA vez
 * (`withDuplicateCheckActor`) y el chequeo de HubSpot lo lee. Sin actor (pruebas,
 * benchmark, comprobador manual) la regla simplemente no aplica.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

export type DuplicateCheckActor = {
  /** `internal_users.id` de quien lanzó la búsqueda. */
  internalUserId: string;
};

const actorContext = new AsyncLocalStorage<DuplicateCheckActor>();

/** Corre `fn` sabiendo quién busca. Un id vacío no fija actor. */
export function withDuplicateCheckActor<T>(
  internalUserId: string | null | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const id = typeof internalUserId === 'string' ? internalUserId.trim() : '';
  if (!id) return fn();
  return actorContext.run({ internalUserId: id }, fn);
}

/** Quién busca en esta corrida, o `null` si nadie lo fijó. */
export function currentDuplicateCheckActor(): DuplicateCheckActor | null {
  return actorContext.getStore() ?? null;
}

/** Motivo de descarte cuando la ficha de HubSpot es de quien busca. */
export const ALREADY_YOURS_IN_HUBSPOT_REASON_CODE = 'already_yours_in_hubspot';

/** Prefijo del motivo de la coincidencia (lo leen el revisor y los descartes). */
export const ALREADY_YOURS_IN_HUBSPOT_LABEL = 'Ya es tuya en HubSpot';

/** Marca en `match.raw` de una coincidencia con una ficha de quien busca. */
export const ALREADY_YOURS_IN_HUBSPOT_RAW_FLAG = 'already_yours_in_hubspot';

/** ¿La coincidencia es con una ficha de HubSpot de quien busca? */
export function isAlreadyYoursInHubSpotMatch(match: { source: string; raw?: unknown }): boolean {
  if (match.source !== 'hubspot') return false;
  const raw = match.raw;
  return Boolean(raw && typeof raw === 'object' && (raw as Record<string, unknown>)[ALREADY_YOURS_IN_HUBSPOT_RAW_FLAG] === true);
}
