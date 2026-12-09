/**
 * Centro de procesos · una sola lista ordenada por fecha (spec 08-12).
 *
 * Antes la lista salía por tipo de proceso (Agente 3 → Buscar contactos → Masiva →
 * Agente IA) y una búsqueda que terminó hace 5 minutos podía quedar debajo de otra de
 * hace dos días. Ahora:
 *  1. Lo que aún no termina (en curso, en cola, en espera o en pausa) va arriba, por
 *     fecha de inicio, de la más reciente a la más antigua.
 *  2. Luego lo terminado (bien o con error), por fecha en que terminó, de la más
 *     reciente a la más antigua, sin importar el tipo. Si no trae fecha de cierre
 *     (dato viejo o incompleto), se usa la de inicio.
 *  3. En empate, el orden de tipo de antes; dentro del mismo tipo, el orden recibido.
 *
 * La corrida de Apollo a medias no guarda fechas: no entra aquí, va siempre de primera.
 * Puro: sin React ni reloj.
 */

import type { AgentRun } from '@/modules/prospect-batches/agent-runs/agent-runs-store';
import type { FirstContactRun } from '@/modules/speech/first-contact-runs-store';
import type { ContactSearchRun } from '@/modules/contact-enrichment/contact-search-runs-store';
import type { BulkSearchView } from '@/modules/prospect-batches/bulk-search/bulk-search-view';

export type ProcessCenterKind = 'firstContact' | 'contactSearch' | 'bulkSearch' | 'agentRun';

export type ProcessCenterItem = {
  kind: ProcessCenterKind;
  id: string;
  /** `false` = en curso, en cola, en espera o en pausa (aunque traiga una fecha vieja). */
  finished: boolean;
  /** Fecha en que terminó; `null` si no terminó o si no se guardó. */
  finishedAtMs: number | null;
  startedAtMs: number;
};

/** El orden de tipo de antes: sólo desempata. */
export const PROCESS_CENTER_KIND_ORDER: Record<ProcessCenterKind, number> = {
  firstContact: 0,
  contactSearch: 1,
  bulkSearch: 2,
  agentRun: 3,
};

function finite(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function sortKey(item: ProcessCenterItem): { group: 0 | 1; at: number } {
  if (!item.finished) return { group: 0, at: finite(item.startedAtMs) ?? 0 };
  return { group: 1, at: finite(item.finishedAtMs) ?? finite(item.startedAtMs) ?? 0 };
}

export function sortProcessCenterItems<T extends ProcessCenterItem>(items: readonly T[]): T[] {
  return items
    .map((item, index) => ({ item, index, key: sortKey(item) }))
    .sort((a, b) => {
      if (a.key.group !== b.key.group) return a.key.group - b.key.group;
      if (a.key.at !== b.key.at) return b.key.at - a.key.at;
      const byKind = PROCESS_CENTER_KIND_ORDER[a.item.kind] - PROCESS_CENTER_KIND_ORDER[b.item.kind];
      return byKind !== 0 ? byKind : a.index - b.index;
    })
    .map(({ item }) => item);
}

function parseIso(value: string | null | undefined): number | null {
  if (!value) return null;
  return finite(Date.parse(value));
}

export function firstContactProcessItem(run: FirstContactRun): ProcessCenterItem {
  const finished = run.status !== 'running';
  return { kind: 'firstContact', id: run.id, finished, finishedAtMs: finished ? finite(run.finishedAtMs) : null, startedAtMs: run.startedAtMs };
}

export function contactSearchProcessItem(run: ContactSearchRun): ProcessCenterItem {
  const finished = run.status !== 'running';
  return { kind: 'contactSearch', id: run.id, finished, finishedAtMs: finished ? finite(run.finishedAtMs) : null, startedAtMs: run.startedAtMs };
}

export function bulkSearchProcessItem(search: BulkSearchView): ProcessCenterItem {
  const finished = search.status !== 'running' && search.status !== 'paused';
  return {
    kind: 'bulkSearch',
    id: search.id,
    finished,
    finishedAtMs: finished ? parseIso(search.completedAt) : null,
    startedAtMs: parseIso(search.createdAt) ?? 0,
  };
}

/** En cola o en curso (también desligada) = no terminada, aunque tenga algún valor viejo. */
export function agentRunProcessItem(run: AgentRun): ProcessCenterItem {
  const finished = run.status === 'succeeded' || run.status === 'failed';
  return {
    kind: 'agentRun',
    id: run.clientRequestId,
    finished,
    finishedAtMs: finished ? finite(run.finishedAtMs) : null,
    startedAtMs: finite(run.startedAtMs) ?? run.createdAtMs,
  };
}
