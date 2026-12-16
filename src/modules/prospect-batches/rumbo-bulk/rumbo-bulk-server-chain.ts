/**
 * Rumbo por lotes — la cadena del servidor (sección 5: «se puede cerrar la pestaña»).
 *
 * Puro. Después de cada paso decide si el servidor pide el siguiente y cuándo. Igual
 * que la búsqueda masiva: el plan de Vercel sólo permite crons diarios, así que cada
 * paso, al terminar, pide el siguiente. Arrancan 2 cadenas (2 a la vez, D4).
 */

export const RUMBO_BULK_CHAIN_MAX_WAITS = 20;
export const RUMBO_BULK_CHAIN_WAIT_MS = 15_000;

export interface RumboBulkChainRequest {
  runId: string;
  consecutiveWaits: number;
  delayMs: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseRumboBulkChainRequest(raw: unknown): RumboBulkChainRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const body = raw as Record<string, unknown>;
  if (typeof body.runId !== 'string' || !UUID.test(body.runId)) return null;
  const waits = typeof body.consecutiveWaits === 'number' && Number.isFinite(body.consecutiveWaits) ? Math.max(0, Math.floor(body.consecutiveWaits)) : 0;
  const delay = typeof body.delayMs === 'number' && Number.isFinite(body.delayMs) ? Math.min(30_000, Math.max(0, Math.round(body.delayMs))) : 0;
  return { runId: body.runId, consecutiveWaits: waits, delayMs: delay };
}

export type RumboBulkChainDecision =
  | { kind: 'chain'; delayMs: number; consecutiveWaits: number }
  | { kind: 'stop'; reason: 'done' | 'failed' | 'too_many_waits' };

export function decideRumboBulkChain(
  step: { ok: true; next: 'continue' | 'wait' | 'done' } | { ok: false },
  consecutiveWaits: number,
): RumboBulkChainDecision {
  if (!step.ok) return { kind: 'stop', reason: 'failed' };
  if (step.next === 'done') return { kind: 'stop', reason: 'done' };
  if (step.next === 'continue') return { kind: 'chain', delayMs: 0, consecutiveWaits: 0 };
  const waits = consecutiveWaits + 1;
  if (waits > RUMBO_BULK_CHAIN_MAX_WAITS) return { kind: 'stop', reason: 'too_many_waits' };
  return { kind: 'chain', delayMs: RUMBO_BULK_CHAIN_WAIT_MS, consecutiveWaits: waits };
}
