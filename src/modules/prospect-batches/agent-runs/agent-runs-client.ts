'use client';

/**
 * agent-runs-client.ts — el almacén ÚNICO de corridas del navegador y las
 * llamadas por ruta (AGENT1-PARALLEL-RUNS-TRAY-1).
 *
 * Todo va por rutas (`/api/prospect-batches/...`) y no por server actions: el
 * cliente despacha las server actions de una en una y una corrida de hasta 300 s
 * dejaba el resto del chat en cola.
 */

import * as React from 'react';
import type { WizardExecutionActionResult } from '@/modules/prospect-batches/chat-wizard-execution/wizard-execution-types';
import type {
  ContinueApolloRoundResult,
  PendingApolloContinuationResult,
} from '@/modules/prospect-batches/apollo-continuation-actions';
import { createAgentRunsStore, type AgentRun, type AgentRunPayload, type AgentRunsStore } from './agent-runs-store';
import type { AgentRunStatusSnapshot } from './agent-runs-status.server';
import type { AgentRunsHistory } from './agent-runs-history.server';

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`http_${response.status}`);
  return (await response.json()) as T;
}

export function executeWizardRunViaRoute(payload: AgentRunPayload): Promise<WizardExecutionActionResult> {
  return postJson<WizardExecutionActionResult>('/api/prospect-batches/wizard-runs', payload);
}

/**
 * AGENT1-CORPORATE-TREE-1 — la bandeja corre dos formas de búsqueda: por criterios
 * (asistente) y en árbol de una empresa. Cada una va a su ruta; la respuesta tiene
 * la misma forma, así que el Centro de procesos las pinta igual.
 */
export function executeAgentRunViaRoute(payload: AgentRunPayload): Promise<WizardExecutionActionResult> {
  if (payload.searchMode === 'corporate_tree') {
    return postJson<WizardExecutionActionResult>('/api/prospect-batches/corporate-tree-runs', payload);
  }
  // A1-NAME-SEARCH-2 — «Empresas por nombre».
  if (payload.searchMode === 'name_search') {
    return postJson<WizardExecutionActionResult>('/api/prospect-batches/name-search-runs', payload);
  }
  return executeWizardRunViaRoute(payload);
}

let corporateTreeEnabled: Promise<boolean> | null = null;

/** ¿Está encendida la búsqueda en árbol? Se pregunta una vez por carga de página. */
export function fetchCorporateTreeEnabled(): Promise<boolean> {
  if (typeof fetch !== 'function') return Promise.resolve(false);
  corporateTreeEnabled ??= fetch('/api/prospect-batches/corporate-tree-runs', { cache: 'no-store' })
    .then((response) => (response.ok ? (response.json() as Promise<{ enabled?: unknown }>) : { enabled: false }))
    .then((body) => body.enabled === true)
    .catch(() => {
      corporateTreeEnabled = null;
      return false;
    });
  return corporateTreeEnabled;
}

export function useCorporateTreeEnabled(): boolean {
  const [enabled, setEnabled] = React.useState(false);
  React.useEffect(() => {
    let alive = true;
    void fetchCorporateTreeEnabled().then((value) => {
      if (alive) setEnabled(value);
    });
    return () => {
      alive = false;
    };
  }, []);
  return enabled;
}

export async function fetchAgentRunsStatus(ids: readonly string[]): Promise<AgentRunStatusSnapshot[]> {
  if (ids.length === 0) return [];
  const response = await fetch(`/api/prospect-batches/wizard-runs/status?ids=${ids.map(encodeURIComponent).join(',')}`, {
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`http_${response.status}`);
  return ((await response.json()) as { runs: AgentRunStatusSnapshot[] }).runs;
}

/** Historial de 7 días de la persona (pestaña «Búsquedas» del chat). */
export async function fetchAgentRunsHistory(): Promise<AgentRunsHistory> {
  const response = await fetch('/api/prospect-batches/wizard-runs/history', { cache: 'no-store' });
  if (!response.ok) throw new Error(`http_${response.status}`);
  return (await response.json()) as AgentRunsHistory;
}

/** Mismo contrato que la server action, por ruta. */
export async function findPendingApolloContinuationViaRoute(): Promise<PendingApolloContinuationResult> {
  const response = await fetch('/api/prospect-batches/apollo-continuation', { cache: 'no-store' });
  if (!response.ok) throw new Error(`http_${response.status}`);
  return ((await response.json()) as { pending: PendingApolloContinuationResult }).pending;
}

/** Mismo contrato que la server action, por ruta. */
export async function continueApolloRoundViaRoute(batchId: string): Promise<ContinueApolloRoundResult> {
  return (await postJson<{ outcome: ContinueApolloRoundResult }>('/api/prospect-batches/apollo-continuation', { batchId })).outcome;
}

/**
 * AGENT1-STUCK-RUNS-CLOSE-1 — botón «Terminar»: cierra la continuación del lote y
 * deja lo encontrado para revisar. No gasta créditos.
 */
export async function finishAgentRunViaRoute(batchId: string): Promise<{ closedJobs: number; batchStatus: string | null }> {
  return (await postJson<{ result: { closedJobs: number; batchStatus: string | null } }>('/api/prospect-batches/finish-run', { batchId })).result;
}

/** Evento para que el Centro de procesos vuelva a conducir una continuación detenida. */
export const APOLLO_CONTINUATION_RETRY_EVENT = 'sellup:apollo-continuation:retry';

let singleton: AgentRunsStore | null = null;

/** El almacén del navegador. En el servidor no existe (devuelve `null`). */
export function getAgentRunsStore(): AgentRunsStore | null {
  if (typeof window === 'undefined') return null;
  if (singleton === null) {
    let storage: Storage | null = null;
    try {
      storage = window.localStorage;
    } catch {
      storage = null;
    }
    singleton = createAgentRunsStore({ execute: executeAgentRunViaRoute, storage });
  }
  return singleton;
}

const EMPTY: readonly AgentRun[] = [];
const noopSubscribe = () => () => {};

export function useAgentRuns(): readonly AgentRun[] {
  const store = getAgentRunsStore();
  return React.useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    store ? store.getSnapshot : () => EMPTY,
    () => EMPTY,
  );
}
