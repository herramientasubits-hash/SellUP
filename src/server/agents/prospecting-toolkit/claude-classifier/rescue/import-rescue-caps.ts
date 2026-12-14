/**
 * Agente 1 · Rescate con Claude — topes de una IMPORTACIÓN (puro).
 *
 * Dueña 14-12 — «súbelo». El tope de US$5 por lote (dueña 14-11) está pensado para una
 * búsqueda de 10 empresas; una importación trae cientos y se quedaba a medias (Prod: la
 * de México del 17-11 llegó a US$5,91 con 102 sin completar). En una importación el tope
 * crece con el tamaño: ~US$0,08 por empresa en revisión (buscar la web ≈ 0,027 + completar
 * ≈ 0,035, con margen), nunca menos que el tope de siempre ni más de US$60 por lote.
 */

/** Gasto previsto por empresa sin web (búsqueda + completado, con margen). */
export const IMPORT_RESCUE_USD_PER_COMPANY = 0.08;
/** Techo DURO de gasto en Claude del rescate de una importación (todas las vueltas). */
export const IMPORT_RESCUE_MAX_COST_USD = 60;
/** Vueltas extra para una importación (60 empresas por vuelta ⇒ ~960 en total). */
export const IMPORT_RESCUE_MAX_CONTINUATIONS = 15;

export type ImportRescueCaps = { costUsd: number; domainSearches: number };

/** ¿Es un lote de «Importar prospectos» (pegado, archivo, o búsqueda por nombre)? */
export function isImportBatchMetadata(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== 'object') return false;
  const type = (metadata as Record<string, unknown>).import_type;
  return typeof type === 'string' && type.trim().length > 0;
}

/** Topes del rescate para una importación con `companies` empresas en revisión. */
export function importRescueCaps(
  companies: number,
  base: { costUsd: number; domainSearches: number },
): ImportRescueCaps {
  const n = Number.isFinite(companies) && companies > 0 ? Math.floor(companies) : 0;
  const scaled = Math.round(n * IMPORT_RESCUE_USD_PER_COMPANY * 100) / 100;
  return {
    costUsd: Math.min(IMPORT_RESCUE_MAX_COST_USD, Math.max(base.costUsd, scaled)),
    domainSearches: Math.max(base.domainSearches, n),
  };
}
