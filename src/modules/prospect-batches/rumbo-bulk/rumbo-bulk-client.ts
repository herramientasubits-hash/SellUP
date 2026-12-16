'use client';

/**
 * Rumbo por lotes — el grupo en el navegador y su conductor (opción A, 16-12: sin tablas
 * nuevas).
 *
 * El grupo se guarda en localStorage de quien lo lanzó. El Centro de procesos (siempre
 * montado) lo conduce: 2 empresas a la vez (D4), cada paso por la ruta
 * `/api/prospect-batches/rumbo-bulk-step` con la sesión de la persona. Con varias pestañas
 * abiertas, sólo una conduce (la que tiene el turno; si deja de latir, otra lo toma).
 *
 * Al cerrar la pestaña: lo que estaba corriendo termina en el servidor y lo que falta
 * sigue al volver a SellUp en este navegador (repetir un paso no duplica: cada corrida
 * conserva su `clientRequestId`).
 *
 * TODO(rumbo-por-lotes-tablas): con tablas propias, el servidor conduce el lote solo y se
 * ve completo desde cualquier dispositivo.
 */

import * as React from 'react';
import type { RumboBulkAnswers, RumboBulkRow } from './rumbo-bulk-core';
import type { RumboBulkStepOutcome } from './rumbo-bulk-item-state';
import {
  applyRumboBulkOutcome,
  createRumboBulkLocalGroup,
  isRumboBulkLocalGroup,
  markRumboBulkItem,
  nextRumboBulkPositions,
  restoreRumboBulkGroup,
  retryRumboBulkItem,
  type RumboBulkLocalGroup,
} from './rumbo-bulk-view';

const STORAGE_KEY = 'sellup:rumbo-bulk:v1';
const DRIVER_KEY = 'sellup:rumbo-bulk:driver';
const STEP_URL = '/api/prospect-batches/rumbo-bulk-step';
/** Se guardan los últimos grupos (los terminados se van solos tras unos días). */
const MAX_GROUPS = 20;
const KEEP_FINISHED_MS = 7 * 24 * 60 * 60 * 1000;
const HEARTBEAT_MS = 5_000;
const DRIVER_STALE_MS = 15_000;

/** Se dispara al crear o reintentar: el conductor arranca sin esperar. */
export const RUMBO_BULK_STARTED_EVENT = 'sellup:rumbo-bulk-started';

// ── Almacén ─────────────────────────────────────────────────────────────────

type Listener = () => void;
const listeners = new Set<Listener>();
let cache: RumboBulkLocalGroup[] | null = null;
const EMPTY: RumboBulkLocalGroup[] = [];

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function settled(group: RumboBulkLocalGroup): boolean {
  return group.items.every((item) => item.status !== 'pending' && item.status !== 'running');
}

function readGroups(): RumboBulkLocalGroup[] {
  if (cache) return cache;
  let groups: RumboBulkLocalGroup[] = [];
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    groups = Array.isArray(parsed) ? parsed.filter(isRumboBulkLocalGroup) : [];
  } catch {
    groups = [];
  }
  const now = Date.now();
  cache = groups.filter((group) => !settled(group) || now - Date.parse(group.createdAt) < KEEP_FINISHED_MS).slice(0, MAX_GROUPS);
  return cache;
}

function writeGroups(groups: RumboBulkLocalGroup[]): void {
  cache = groups.slice(0, MAX_GROUPS);
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Sin almacenamiento (modo privado lleno): el grupo vive mientras la pestaña esté abierta.
  }
  for (const listener of listeners) listener();
}

function updateGroup(id: string, change: (group: RumboBulkLocalGroup) => RumboBulkLocalGroup): void {
  // Releer: otra pestaña pudo escribir.
  cache = null;
  const groups = readGroups();
  writeGroups(groups.map((group) => (group.id === id ? change(group) : group)));
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    cache = null;
    for (const listener of listeners) listener();
  });
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const RECENT_MS = 6 * 60 * 60 * 1000;
let recentSource: RumboBulkLocalGroup[] | null = null;
let recentCache: RumboBulkLocalGroup[] = EMPTY;

/** Para el Centro de procesos: en curso, o terminados hace menos de 6 h. */
function readRecentGroups(): RumboBulkLocalGroup[] {
  const groups = readGroups();
  if (groups !== recentSource) {
    recentSource = groups;
    const now = Date.now();
    recentCache = groups.filter((group) => !settled(group) || now - Date.parse(group.createdAt) < RECENT_MS).slice(0, 5);
  }
  return recentCache;
}

/** Los grupos de este navegador (más nuevos arriba). */
export function useRumboBulkGroups(): RumboBulkLocalGroup[] {
  return React.useSyncExternalStore(subscribe, readGroups, () => EMPTY);
}

export function useRumboBulkGroup(id: string): RumboBulkLocalGroup | null {
  const groups = useRumboBulkGroups();
  return groups.find((group) => group.id === id) ?? null;
}

/** Crea el grupo con la tabla pegada y las respuestas comunes. Devuelve su id. */
export function createRumboBulkGroup(answers: RumboBulkAnswers, rows: readonly RumboBulkRow[]): string {
  const group = createRumboBulkLocalGroup({ id: crypto.randomUUID(), answers, rows, createdAt: new Date().toISOString() });
  cache = null;
  writeGroups([group, ...readGroups()]);
  announceRumboBulkStarted(group.id);
  return group.id;
}

export function retryRumboBulkItemLocally(groupId: string, position: number): void {
  updateGroup(groupId, (group) => retryRumboBulkItem(group, position, () => crypto.randomUUID()));
  announceRumboBulkStarted(groupId);
}

export function announceRumboBulkStarted(groupId: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(RUMBO_BULK_STARTED_EVENT, { detail: { groupId } }));
}

// ── Conductor ───────────────────────────────────────────────────────────────

async function postStep(group: RumboBulkLocalGroup, position: number): Promise<RumboBulkStepOutcome> {
  const item = group.items.find((candidate) => candidate.position === position)!;
  const failure = (message: string): RumboBulkStepOutcome => ({
    status: 'failed',
    resolved: item.resolved,
    result: item.result,
    batchIds: item.batchIds,
    error: message,
    note: item.note,
  });
  try {
    const response = await fetch(STEP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({
        groupId: group.id,
        groupCreatedAt: group.createdAt,
        total: group.items.length,
        answers: group.answers,
        item: { position: item.position, input: item.input, resolved: item.resolved, result: item.result },
      }),
    });
    const body = (await response.json().catch(() => null)) as { ok: true; outcome: RumboBulkStepOutcome } | { ok: false; message: string } | null;
    if (!body) return failure('No se pudo hablar con SellUp. Revisa tu conexión.');
    return body.ok ? body.outcome : failure(body.message);
  } catch {
    return failure('No se pudo hablar con SellUp. Revisa tu conexión.');
  }
}

/**
 * ¿Esta pestaña tiene el turno de conducir? (una sola conduce por navegador).
 * `took`: lo acaba de tomar (recarga, o la otra pestaña se cerró): lo que figuraba
 * «buscando» vuelve a la espera y se repite con la misma identidad (no duplica).
 */
function claimDriver(tabId: string): 'kept' | 'took' | false {
  const store = storage();
  if (!store) return 'kept';
  try {
    const raw = store.getItem(DRIVER_KEY);
    const current = raw ? (JSON.parse(raw) as { tabId?: string; atMs?: number }) : null;
    const now = Date.now();
    if (current?.tabId === tabId) {
      store.setItem(DRIVER_KEY, JSON.stringify({ tabId, atMs: now }));
      return 'kept';
    }
    if (!current || !current.atMs || now - current.atMs > DRIVER_STALE_MS) {
      store.setItem(DRIVER_KEY, JSON.stringify({ tabId, atMs: now }));
      return 'took';
    }
    return false;
  } catch {
    return 'kept';
  }
}

/**
 * El conductor (vive en el Centro de procesos). Devuelve los grupos recientes de este
 * navegador para pintarlos (la historia completa está en Búsquedas).
 */
export function useRumboBulkDriver(): RumboBulkLocalGroup[] {
  const groups = React.useSyncExternalStore(subscribe, readRecentGroups, () => EMPTY);
  const tabId = React.useRef<string>('');
  const inFlight = React.useRef(new Set<string>());
  const pumpRef = React.useRef<() => void>(() => undefined);

  const pump = React.useCallback(() => {
    if (!tabId.current) return;
    // (Lo que escriben otras pestañas llega por el evento `storage`.)
    // Sin nada en espera ni corriendo, no se pide el turno (no se escribe cada 5 s).
    if (readGroups().every(settled)) return;
    const turn = claimDriver(tabId.current);
    if (!turn) return;
    if (turn === 'took') {
      const groups = readGroups();
      if (groups.some((group) => group.items.some((item) => item.status === 'running'))) writeGroups(groups.map(restoreRumboBulkGroup));
    }
    for (const group of readGroups()) {
      for (const position of nextRumboBulkPositions(group)) {
        const key = `${group.id}:${position}`;
        if (inFlight.current.has(key)) continue;
        inFlight.current.add(key);
        updateGroup(group.id, (current) => markRumboBulkItem(current, position, { status: 'running' }));
        const snapshot = readGroups().find((candidate) => candidate.id === group.id)!;
        void postStep(snapshot, position).then((outcome) => {
          inFlight.current.delete(key);
          updateGroup(group.id, (current) => applyRumboBulkOutcome(current, position, outcome));
          pumpRef.current();
        });
      }
    }
  }, []);

  React.useEffect(() => {
    pumpRef.current = pump;
    tabId.current = crypto.randomUUID();
    pump();
    const heartbeat = setInterval(pump, HEARTBEAT_MS);
    const onStarted = () => pump();
    window.addEventListener(RUMBO_BULK_STARTED_EVENT, onStarted);
    return () => {
      clearInterval(heartbeat);
      window.removeEventListener(RUMBO_BULK_STARTED_EVENT, onStarted);
      // Suelta el turno: otra pestaña lo toma enseguida.
      try {
        const raw = storage()?.getItem(DRIVER_KEY);
        if (raw && (JSON.parse(raw) as { tabId?: string }).tabId === tabId.current) storage()?.removeItem(DRIVER_KEY);
      } catch {
        // nada
      }
    };
  }, [pump]);

  return groups;
}
