'use client';

/**
 * Dueña 10-12 — el rescate con IA en curso, del lado del navegador: se recuerda al
 * lanzarlo (sobrevive a recargar y a cambiar de pantalla), se abre en su panel desde
 * cualquier lugar y su avance se pregunta UNA vez para todos los que lo muestran
 * (panel y Centro de procesos), sólo mientras sigue trabajando.
 */

import * as React from 'react';
import type { RescueProgressView } from './rescue-progress';

const STORAGE_KEY = 'sellup:claude-rescue-run';
const CHANGED_EVENT = 'sellup:claude-rescue-run-changed';
export const RESCUE_PANEL_OPEN_EVENT = 'sellup:claude-rescue-panel-open';
/** Un rescate que nadie cerró se olvida solo al día siguiente. */
const RUN_TTL_MS = 24 * 3_600_000;
const POLL_MS = 4_000;

export interface RescueRun {
  startedAtMs: number;
  companies: number;
  batches: number;
}

function parseRun(raw: string | null): RescueRun | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<RescueRun>;
    if (typeof value.startedAtMs !== 'number' || !Number.isFinite(value.startedAtMs)) return null;
    if (Date.now() - value.startedAtMs > RUN_TTL_MS) return null;
    return { startedAtMs: value.startedAtMs, companies: Number(value.companies) || 0, batches: Number(value.batches) || 0 };
  } catch {
    return null;
  }
}

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeRaw(value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Sin almacenamiento (modo privado): el panel igual funciona mientras no se recargue.
  }
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

export function startRescueRun(run: RescueRun): void {
  progressCache = null;
  writeRaw(JSON.stringify(run));
}

/** «Limpiar» en el Centro de procesos o «Cerrar» con el rescate terminado. */
export function clearRescueRun(): void {
  progressCache = null;
  writeRaw(null);
}

export function requestOpenRescuePanel(): void {
  window.dispatchEvent(new Event(RESCUE_PANEL_OPEN_EVENT));
}

function subscribeRun(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) onChange();
  };
  window.addEventListener(CHANGED_EVENT, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CHANGED_EVENT, onChange);
    window.removeEventListener('storage', onStorage);
  };
}

/** El rescate en curso (o terminado y sin cerrar); `null` si no hay. */
export function useRescueRun(): RescueRun | null {
  const raw = React.useSyncExternalStore(subscribeRun, readRaw, () => null);
  return React.useMemo(() => parseRun(raw), [raw]);
}

// ── El avance: un solo sondeo para todos ─────────────────────────────────────────

let progressCache: { startedAtMs: number; view: RescueProgressView } | null = null;
const progressListeners = new Set<() => void>();

function emitProgress(): void {
  for (const listener of progressListeners) listener();
}

async function fetchProgress(startedAtMs: number): Promise<RescueProgressView | null> {
  const response = await fetch(`/api/claude-rescue/progress?since=${startedAtMs}`, { cache: 'no-store' });
  if (!response.ok) return null;
  return (await response.json()) as RescueProgressView;
}

/**
 * Conduce el sondeo del avance. Lo monta SÓLO el Centro de procesos (siempre montado):
 * un único sondeo aunque el panel y la fila muestren el mismo avance, y se detiene al
 * terminar el rescate.
 */
export function useRescueProgressDriver(run: RescueRun | null): void {
  const startedAtMs = run?.startedAtMs ?? null;
  React.useEffect(() => {
    if (startedAtMs === null) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const view = await fetchProgress(startedAtMs);
        if (cancelled) return;
        if (view) {
          progressCache = { startedAtMs, view };
          emitProgress();
          if (view.finished) return;
        }
      } catch {
        // Sin red un momento: se reintenta en el siguiente ciclo.
      }
      if (!cancelled) timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [startedAtMs]);
}

/** El último avance leído del rescate (lo que trajo el sondeo del Centro de procesos). */
export function useRescueProgress(run: RescueRun | null): RescueProgressView | null {
  const [, force] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    progressListeners.add(force);
    return () => {
      progressListeners.delete(force);
    };
  }, []);
  const startedAtMs = run?.startedAtMs ?? null;
  return progressCache && progressCache.startedAtMs === startedAtMs ? progressCache.view : null;
}
