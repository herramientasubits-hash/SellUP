'use client';

/**
 * Rumbo por lotes — llamadas del navegador y el conductor del Centro de procesos.
 *
 * Por ruta y no server action: un paso dura hasta 300 s y el navegador no puede quedar
 * en cola detrás de él. El Centro de procesos conduce los lotes EN CURSO de quien los
 * lanzó: 2 pasos a la vez por lote (D4). Si la cadena del servidor está encendida,
 * también avanza con la pestaña cerrada; el reclamo en la base evita correr de más.
 */

import * as React from 'react';
import type { RumboBulkAnswers, RumboBulkRow } from './rumbo-bulk-core';
import { RUMBO_BULK_CONCURRENCY } from './rumbo-bulk-core';
import type { RumboBulkRunView } from './rumbo-bulk-view';

/** Se dispara al crear un lote: el Centro de procesos empieza a conducirlo sin esperar. */
export const RUMBO_BULK_STARTED_EVENT = 'sellup:rumbo-bulk-started';

const BASE = '/api/prospect-batches/rumbo-bulk-runs';
const POLL_MS = 15_000;
/** Sin lotes en curso se pregunta menos (cada minuto). */
const IDLE_POLL_MS = 60_000;
/** Un lote terminado sigue en el Centro de procesos este rato. */
const KEEP_FINISHED_MS = 30 * 60 * 1000;

async function requestJson<T>(url: string, init?: RequestInit): Promise<T | { ok: false; message: string }> {
  try {
    const response = await fetch(url, { cache: 'no-store', ...init });
    const body = (await response.json().catch(() => null)) as T | null;
    if (!body) return { ok: false, message: 'No se pudo hablar con SellUp. Revisa tu conexión.' };
    return body;
  } catch {
    return { ok: false, message: 'No se pudo hablar con SellUp. Revisa tu conexión.' };
  }
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export function createRumboBulkRunViaRoute(body: {
  answers: RumboBulkAnswers;
  rows: RumboBulkRow[];
}): Promise<{ ok: true; runId: string } | { ok: false; message: string }> {
  return requestJson(BASE, post(body));
}

export function fetchRumboBulkRuns(running = false): Promise<{ ok: true; runs: RumboBulkRunView[] } | { ok: false; message: string }> {
  return requestJson(`${BASE}${running ? '?running=1' : ''}`);
}

export function fetchRumboBulkRun(id: string): Promise<{ ok: true; run: RumboBulkRunView } | { ok: false; message: string }> {
  return requestJson(`${BASE}/${encodeURIComponent(id)}`);
}

export function stepRumboBulkRunViaRoute(
  id: string,
): Promise<{ ok: true; next: 'continue' | 'wait' | 'done'; itemId: string | null } | { ok: false; message: string }> {
  return requestJson(`${BASE}/${encodeURIComponent(id)}/step`, post({}));
}

export function retryRumboBulkItemViaRoute(runId: string, itemId: string): Promise<{ ok: boolean; message?: string }> {
  return requestJson(`${BASE}/${encodeURIComponent(runId)}/items/${encodeURIComponent(itemId)}/retry`, post({}));
}

export function announceRumboBulkStarted(runId: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(RUMBO_BULK_STARTED_EVENT, { detail: { runId } }));
}

/**
 * El conductor (vive en el Centro de procesos, siempre montado): lee los lotes en curso
 * de quien mira y mantiene 2 pasos en vuelo por lote. Devuelve lo que se pinta.
 */
export function useRumboBulkDriver(): { runs: RumboBulkRunView[]; active: boolean } {
  const [runs, setRuns] = React.useState<RumboBulkRunView[]>([]);
  const inFlight = React.useRef(new Map<string, number>());
  const finished = React.useRef(new Map<string, { view: RumboBulkRunView; atMs: number }>());
  const alive = React.useRef(true);

  const refresh = React.useCallback(async () => {
    const result = await fetchRumboBulkRuns(true);
    if (!alive.current || !result.ok) return;
    const running = result.runs.filter((run) => run.isOwn && run.status === 'running');
    const runningIds = new Set(running.map((run) => run.id));
    // Lo que dejó de estar en curso: se lee una vez para mostrarlo terminado.
    setRuns((previous) => {
      for (const old of previous) {
        if (!runningIds.has(old.id) && old.status === 'running' && !finished.current.has(old.id)) {
          void fetchRumboBulkRun(old.id).then((detail) => {
            if (detail.ok) finished.current.set(old.id, { view: detail.run, atMs: Date.now() });
          });
        }
      }
      const now = Date.now();
      for (const [id, entry] of finished.current) if (now - entry.atMs > KEEP_FINISHED_MS) finished.current.delete(id);
      return [...running, ...[...finished.current.values()].map((entry) => entry.view).filter((view) => !runningIds.has(view.id))];
    });
    return running;
  }, []);

  const drive = React.useCallback(
    (runId: string) => {
      const current = inFlight.current.get(runId) ?? 0;
      for (let slot = current; slot < RUMBO_BULK_CONCURRENCY; slot += 1) {
        inFlight.current.set(runId, (inFlight.current.get(runId) ?? 0) + 1);
        void (async () => {
          try {
            for (;;) {
              const step = await stepRumboBulkRunViaRoute(runId);
              if (!alive.current || !step.ok || step.next !== 'continue') break;
              void refresh();
            }
          } finally {
            inFlight.current.set(runId, Math.max(0, (inFlight.current.get(runId) ?? 1) - 1));
            if (alive.current) void refresh();
          }
        })();
      }
    },
    [refresh],
  );

  React.useEffect(() => {
    alive.current = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      const running = await refresh();
      for (const run of running ?? []) drive(run.id);
      if (alive.current) timer = setTimeout(tick, (running ?? []).length > 0 ? POLL_MS : IDLE_POLL_MS);
    };
    void tick();
    const onStarted = () => {
      if (timer) clearTimeout(timer);
      void tick();
    };
    window.addEventListener(RUMBO_BULK_STARTED_EVENT, onStarted);
    return () => {
      alive.current = false;
      if (timer) clearTimeout(timer);
      window.removeEventListener(RUMBO_BULK_STARTED_EVENT, onStarted);
    };
  }, [refresh, drive]);

  return { runs, active: runs.some((run) => run.status === 'running') };
}
