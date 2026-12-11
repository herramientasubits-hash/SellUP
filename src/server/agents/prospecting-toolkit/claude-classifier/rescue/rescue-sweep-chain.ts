/**
 * Dueña 11-12 — «no debería rescatar todo de una vez? Puede que haga rondas internas,
 * pero para el usuario sea solo una». El botón lanzaba las búsquedas de a una y se le
 * acababa el tiempo: con 51 búsquedas arrancó 17 y luego 12. Ahora el barrido corre por
 * RONDAS: cada ronda lanza las que alcance en su tiempo y, si quedan, pide la siguiente
 * en una función nueva (la misma ruta de las vueltas del rescate). Puro: sin red.
 */

/** Rondas del barrido como mucho (cada una lanza decenas de búsquedas). */
export const RESCUE_SWEEP_MAX_ROUNDS = 8;

/** Tiempo de la ronda que corre dentro del botón: el resto lo siguen las rondas internas. */
export const RESCUE_SWEEP_ACTION_WINDOW_MS = 20_000;

/** Tiempo de cada ronda en segundo plano (la función dura 300 s; queda margen). */
export const RESCUE_SWEEP_BACKGROUND_WINDOW_MS = 200_000;

export type RescueSweepRequest = {
  kind: 'sweep';
  round: number;
  triggeredBy: string | null;
};

/** Lee y valida el pedido de una ronda del barrido; `null` si no es uno. */
export function parseRescueSweepRequest(body: unknown): RescueSweepRequest | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (b.kind !== 'sweep') return null;
  const { round, triggeredBy } = b;
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1 || round > RESCUE_SWEEP_MAX_ROUNDS) return null;
  const who = typeof triggeredBy === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(triggeredBy) ? triggeredBy : null;
  return { kind: 'sweep', round, triggeredBy: who };
}

/** ¿Pedir otra ronda? Sólo si esta no alcanzó a lanzar todas y queda cupo de rondas. */
export function shouldContinueSweep(result: { complete: boolean } | null, round: number): boolean {
  return result !== null && !result.complete && round < RESCUE_SWEEP_MAX_ROUNDS;
}
