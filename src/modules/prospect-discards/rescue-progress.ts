/**
 * Dueña 10-12 — «no hay forma de ver cómo va el rescate con IA»: el avance del rescate
 * en un panel como el de Rumbo. Este módulo es puro (sin red ni React): recibe lo que
 * leyó el servidor y lo resume en lo que muestra el panel.
 */

/** Qué pasó con cada empresa revisada. */
export type RescueOutcome = 'to_review' | 'duplicate' | 'discarded' | 'banked' | 'unchanged';

export const RESCUE_OUTCOMES: readonly RescueOutcome[] = ['to_review', 'banked', 'duplicate', 'discarded', 'unchanged'];

export const RESCUE_OUTCOME_LABELS: Readonly<Record<RescueOutcome, string>> = {
  to_review: 'A Por revisar',
  banked: 'Al banco',
  duplicate: 'Ya existían',
  discarded: 'Siguen descartadas',
  unchanged: 'Sin cambios',
};

export const RESCUE_OUTCOME_HINTS: Readonly<Record<RescueOutcome, string>> = {
  to_review: 'Volvieron al «Por revisar» de quien hizo la búsqueda.',
  banked: 'Pasaron, pero la búsqueda ya tenía sus lugares llenos: quedan en el banco para búsquedas futuras.',
  duplicate: 'Ya están en HubSpot o en SellUp: no se repiten.',
  discarded: 'La IA confirmó que no cumplen lo que se buscaba.',
  unchanged: 'La IA no encontró nada nuevo que cambie la decisión.',
};

/** Sin una revisión nueva en este tiempo (y nada en curso), el rescate terminó. */
export const RESCUE_IDLE_FINISHED_MS = 3 * 60_000;

/** Cuántas revisiones recientes se listan. */
export const RESCUE_RECENT_LIMIT = 8;

export interface RescueDecidedRow {
  batchId: string;
  name: string;
  status: string;
  decision: string | null;
  decidedAt: string | null;
}

export interface RescuePendingRow {
  batchId: string;
  /** ¿La IA la está revisando ahora mismo? */
  reviewing: boolean;
}

export interface RescueProgressInput {
  decided: readonly RescueDecidedRow[];
  pending: readonly RescuePendingRow[];
  /** batchId → nombre de quien hizo la búsqueda. */
  personByBatch: Readonly<Record<string, string>>;
  startedAtMs: number;
  nowMs: number;
}

export interface RescuePersonProgress {
  name: string;
  outcomes: Record<RescueOutcome, number>;
  pending: number;
}

export interface RescueRecentItem {
  name: string;
  person: string;
  outcome: RescueOutcome;
  decidedAt: string;
}

export interface RescueProgressView {
  /** Esperan revisión (incluye las que se revisan ahora). */
  pending: number;
  reviewing: number;
  processed: number;
  outcomes: Record<RescueOutcome, number>;
  percent: number;
  people: RescuePersonProgress[];
  recent: RescueRecentItem[];
  lastActivityAt: string | null;
  finished: boolean;
}

const UNKNOWN_PERSON = 'Sin responsable';

export function emptyOutcomes(): Record<RescueOutcome, number> {
  return { to_review: 0, banked: 0, duplicate: 0, discarded: 0, unchanged: 0 };
}

/** `null` = todavía sin veredicto (en curso o para reintentar): no cuenta como revisada. */
export function rescueOutcomeOf(status: string, decision: string | null): RescueOutcome | null {
  if (status === 'sent_to_review') return 'to_review';
  switch (decision) {
    case 'duplicate':
    case 'possible_duplicate':
      return 'duplicate';
    case 'discard':
      return 'discarded';
    case 'admit':
    case 'data_completed':
    case 'reassign':
      return 'banked';
    case 'unchanged':
      return 'unchanged';
    default:
      return null;
  }
}

function parseMs(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function summarizeRescueProgress(input: RescueProgressInput): RescueProgressView {
  const outcomes = emptyOutcomes();
  const people = new Map<string, RescuePersonProgress>();
  const personOf = (batchId: string): RescuePersonProgress => {
    const name = input.personByBatch[batchId] ?? UNKNOWN_PERSON;
    const existing = people.get(name);
    if (existing) return existing;
    const created: RescuePersonProgress = { name, outcomes: emptyOutcomes(), pending: 0 };
    people.set(name, created);
    return created;
  };

  const recent: RescueRecentItem[] = [];
  let lastActivityMs: number | null = null;
  for (const row of input.decided) {
    const decidedMs = parseMs(row.decidedAt);
    if (decidedMs === null || decidedMs < input.startedAtMs) continue;
    const outcome = rescueOutcomeOf(row.status, row.decision);
    if (!outcome) continue;
    outcomes[outcome] += 1;
    personOf(row.batchId).outcomes[outcome] += 1;
    recent.push({ name: row.name, person: input.personByBatch[row.batchId] ?? UNKNOWN_PERSON, outcome, decidedAt: row.decidedAt as string });
    if (lastActivityMs === null || decidedMs > lastActivityMs) lastActivityMs = decidedMs;
  }

  let reviewing = 0;
  for (const row of input.pending) {
    if (row.reviewing) reviewing += 1;
    personOf(row.batchId).pending += 1;
  }

  const processed = RESCUE_OUTCOMES.reduce((sum, key) => sum + outcomes[key], 0);
  const pending = input.pending.length;
  const idleSinceMs = Math.max(lastActivityMs ?? 0, input.startedAtMs);
  const finished = reviewing === 0 && input.nowMs - idleSinceMs >= RESCUE_IDLE_FINISHED_MS;
  const total = processed + pending;
  const percent = total === 0 ? (finished ? 100 : 0) : Math.round((processed / total) * 100);

  return {
    pending,
    reviewing,
    processed,
    outcomes,
    percent,
    people: [...people.values()].sort(
      (a, b) => b.outcomes.to_review - a.outcomes.to_review || b.pending - a.pending || a.name.localeCompare(b.name, 'es'),
    ),
    recent: recent.sort((a, b) => b.decidedAt.localeCompare(a.decidedAt)).slice(0, RESCUE_RECENT_LIMIT),
    lastActivityAt: lastActivityMs === null ? null : new Date(lastActivityMs).toISOString(),
    finished,
  };
}
