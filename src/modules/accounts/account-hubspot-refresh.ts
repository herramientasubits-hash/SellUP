// Bryan 02-12 — Al consultar una empresa, SellUp completa sus vacíos con la ficha de HubSpot
// (núcleo puro). Antes sólo se copiaba al crear o vincular la empresa: si alguien llenaba la
// Macro industria en HubSpot después, la ficha de SellUp seguía diciendo «Agregar».

/** Cada cuánto se vuelve a leer HubSpot al abrir la misma empresa. */
export const HUBSPOT_PROFILE_REFRESH_TTL_MS = 10 * 60 * 1000;

/**
 * ¿Toca volver a leer HubSpot? Sí si nunca se sincronizó o la última vez fue hace más de
 * `ttlMs`. Una fecha ilegible cuenta como «nunca».
 */
export function isHubSpotProfileSyncStale(
  metadata: Record<string, unknown> | null | undefined,
  nowMs: number,
  ttlMs: number = HUBSPOT_PROFILE_REFRESH_TTL_MS,
): boolean {
  const block = metadata && typeof metadata === 'object' ? metadata.hubspot_profile_sync : null;
  const syncedAt =
    block && typeof block === 'object' && !Array.isArray(block)
      ? (block as Record<string, unknown>).synced_at
      : null;
  if (typeof syncedAt !== 'string') return true;
  const at = Date.parse(syncedAt);
  if (!Number.isFinite(at)) return true;
  return nowMs - at >= ttlMs;
}
