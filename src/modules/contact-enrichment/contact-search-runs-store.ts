/**
 * Las búsquedas de contactos con Rumbo en curso (puro, sin React ni red).
 *
 * Dueña 20-10: «que se puedan hacer varias al tiempo, como con empresas: minimizar o
 * cerrar el panel y que la búsqueda quede en el Centro de procesos». Viven fuera del
 * panel, como las preparaciones del Agente 3: el panel se puede cerrar y la búsqueda
 * sigue. Se guardan en el navegador; al recargar, lo que estaba en curso sigue en el
 * servidor pero su respuesta ya no llega aquí («desligada») y, pasado el tope de una
 * invocación, se da por cerrada con un aviso para mirar «Por revisar».
 */

import type { RunAutomaticContactEnrichmentForRequestResult } from './automatic-routing-action-core';
import { contactCountLines, contactCountsFromSummary, summarizeContactSearch } from './contact-search-summary';
import { accountProfileHintText, type AccountSearchGap } from '@/modules/accounts/account-profile-edit';

export type ContactSearchRunStatus = 'running' | 'succeeded' | 'failed';

export interface ContactSearchRun {
  id: string;
  requestId: string;
  accountId: string | null;
  companyName: string;
  status: ContactSearchRunStatus;
  startedAtMs: number;
  finishedAtMs: number | null;
  /** Contactos que quedaron en «Por revisar» de la empresa, nuevos y de antes (o `null` si no se sabe). */
  found: number | null;
  message: string | null;
  /** Lanzada en otra carga de la página: su respuesta ya no llega aquí. */
  detached: boolean;
  /** La respuesta del servidor, para que el asistente muestre el resumen al terminar. */
  result?: RunAutomaticContactEnrichmentForRequestResult;
  /** Parte de un lote por IDs: sale en el Centro de procesos, pero el aviso lo da el lote. */
  quiet?: boolean;
  /** Ficha de empresa (02-12): se lanzó desde una empresa (ficha o página), no desde Rumbo a mano. */
  fromAccount?: boolean;
}

export type ContactSearchRunResponse =
  | { ok: true; result: RunAutomaticContactEnrichmentForRequestResult }
  | { ok: false; code: string; message: string };

export interface ContactSearchRunsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ContactSearchRunsDeps {
  execute: (requestId: string, searchCountryCodes?: readonly string[]) => Promise<ContactSearchRunResponse>;
  storage?: ContactSearchRunsStorage | null;
  nowMs?: () => number;
  /** Al terminar (el aviso con «Ver en Por revisar» vive aquí, esté o no el panel abierto). */
  onSettled?: (run: ContactSearchRun) => void;
}

export const CONTACT_SEARCH_RUNS_STORAGE_KEY = 'sellup:contact-search-runs:v1';
const MAX_KEPT = 12;
/** Una invocación vive como mucho 300 s: desligada y sin cerrar después de esto, ya no corre. */
export const CONTACT_SEARCH_DETACHED_STALE_MS = 6 * 60 * 1000;
export const CONTACT_SEARCH_STALE_MESSAGE =
  'Recargaste la página mientras buscaba: lo que encontró está en «Por revisar».';
const LOST_MESSAGE = 'Perdimos la conexión con la búsqueda, pero sigue en el servidor: lo que encuentre quedará en «Por revisar».';
/** Respuestas que no dicen cómo terminó (no son un «no» del servidor). */
const LOST_RESPONSE_CODES: ReadonlySet<string> = new Set(['bad_response', 'network']);

/**
 * Lo que queda esperando en «Por revisar» de esta empresa: lo nuevo de esta búsqueda (HubSpot
 * sin lo que pasó directo a Contactos, más las otras fuentes) y lo que ya estaba de antes.
 * Ver contact-search-summary.ts (AGENT2A-COMPANY-SEARCH-COUNTS).
 */
export function contactsFound(result: RunAutomaticContactEnrichmentForRequestResult): number {
  return summarizeContactSearch(result).totalForReview;
}

/** Lo que dice el aviso (y la fila del Centro de procesos) de una búsqueda terminada. */
export interface ContactSearchNotice {
  kind: 'success' | 'info' | 'error';
  /** La empresa: el aviso dice de quién es antes que nada. */
  title: string;
  /** Dos líneas separadas por salto de línea (o el motivo, si falló). */
  description: string;
  /** Hay contactos por aprobar: el aviso lleva «Ver en Por revisar». */
  review: boolean;
  /**
   * Bryan 01-12 — búsqueda de UNA empresa de SellUp con algo por revisar: el aviso lleva además
   * «Revisar en empresa» (la pestaña Contactos de esa empresa). `null` en lotes y sin empresa.
   */
  reviewAccountId?: string | null;
  /**
   * Ficha de empresa (02-12) — búsqueda desde una empresa que trajo 0 contactos y a la que le
   * faltan otros dominios o LinkedIn: una línea al final con «Agregar» (si puede editarla).
   */
  profileHint?: ContactSearchProfileHint | null;
}

export interface ContactSearchProfileHint {
  accountId: string;
  text: string;
  /** Campo que abre «Agregar»; `null` si quien buscó no puede editar la empresa. */
  editField: AccountSearchGap | null;
}

/**
 * La línea de completar datos: sólo si la búsqueda se lanzó desde una empresa, no trajo NINGÚN
 * contacto (umbral fijo: 0) y a la empresa le faltan otros dominios o LinkedIn.
 */
export function contactSearchProfileHint(run: ContactSearchRun): ContactSearchProfileHint | null {
  if (!run.fromAccount || run.quiet || !run.result?.success) return null;
  const gaps = run.result.accountProfileGaps;
  if (!gaps || gaps.missing.length === 0 || (run.accountId && gaps.accountId !== run.accountId)) return null;
  const summary = summarizeContactSearch(run.result);
  if (summary.hubspotBrought + summary.otherSources > 0) return null;
  const text = accountProfileHintText(gaps.missing);
  if (!text) return null;
  return { accountId: gaps.accountId, text, editField: gaps.canEdit ? gaps.missing[0] : null };
}

/** La empresa de una búsqueda suelta (no de lote) — la de «Revisar en empresa». */
function singleAccountId(run: ContactSearchRun): string | null {
  return run.quiet ? null : run.accountId ?? null;
}

/**
 * Bryan 04-11 — el aviso sin rodeos:
 *   {Empresa}
 *   7 contactos aprobados | 2 contactos nuevos
 *   9 contactos por aprobar | 3 encontrados, 6 de ejecuciones anteriores
 */
export function buildContactSearchNotice(run: ContactSearchRun): ContactSearchNotice {
  const title = run.companyName;
  if (run.status === 'failed') {
    return { kind: 'error', title, description: `No pudimos buscar contactos: ${run.message ?? 'vuelve a intentarlo.'}`, review: false, reviewAccountId: null };
  }
  if (run.result?.success) {
    const summary = summarizeContactSearch(run.result);
    const review = summary.totalForReview > 0;
    return {
      kind: 'success',
      title,
      description: contactCountLines(contactCountsFromSummary(summary)).join('\n'),
      review,
      reviewAccountId: review ? singleAccountId(run) : null,
      profileHint: contactSearchProfileHint(run),
    };
  }
  // Sin respuesta (recargó la página o se perdió la conexión): lo que haya está en «Por revisar».
  return {
    kind: 'info',
    title,
    description: run.message ?? 'Terminó la búsqueda: lo encontrado está en «Por revisar».',
    review: true,
    reviewAccountId: singleAccountId(run),
  };
}

export interface ContactSearchRunsStore {
  getSnapshot(): readonly ContactSearchRun[];
  subscribe(listener: () => void): () => void;
  /** Una búsqueda por pedido: si ya hay una en curso para ese pedido, devuelve esa misma. */
  startRun(input: {
    id: string;
    requestId: string;
    accountId: string | null;
    companyName: string;
    quiet?: boolean;
    fromAccount?: boolean;
    /** Países elegidos para esta búsqueda (28-12). */
    searchCountryCodes?: readonly string[];
  }): Promise<ContactSearchRunResponse>;
  /**
   * Bryan 01-12 — la búsqueda EN CURSO de esta empresa, si la hay (la más reciente). Rumbo la
   * muestra en vez de lanzar otra. Las de un lote (`quiet`) no cuentan.
   */
  activeRunForAccount(accountId: string): ContactSearchRun | null;
  /** La respuesta de una búsqueda que sigue en esta carga de la página (`null` si no). */
  followRun(id: string): Promise<ContactSearchRunResponse> | null;
  expireStaleDetached(): void;
  dismiss(id: string): void;
  dismissFinished(): void;
}

function readStored(storage: ContactSearchRunsStorage | null | undefined): ContactSearchRun[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(CONTACT_SEARCH_RUNS_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ContactSearchRun =>
        typeof item === 'object' && item !== null && typeof (item as ContactSearchRun).id === 'string' && typeof (item as ContactSearchRun).requestId === 'string',
    );
  } catch {
    return [];
  }
}

/** Al recargar: lo que estaba en curso queda desligado (o cerrado, si ya no puede seguir). */
export function restoreContactSearchRuns(stored: readonly ContactSearchRun[], nowMs: number): ContactSearchRun[] {
  return stored.map((run) => {
    if (run.status !== 'running') return run;
    if (nowMs - run.startedAtMs > CONTACT_SEARCH_DETACHED_STALE_MS) {
      return { ...run, status: 'succeeded', finishedAtMs: nowMs, detached: false, message: CONTACT_SEARCH_STALE_MESSAGE };
    }
    return { ...run, detached: true };
  });
}

export function createContactSearchRunsStore(deps: ContactSearchRunsDeps): ContactSearchRunsStore {
  const now = deps.nowMs ?? (() => Date.now());
  let runs: ContactSearchRun[] = restoreContactSearchRuns(readStored(deps.storage), now());
  const listeners = new Set<() => void>();
  const inFlight = new Map<string, Promise<ContactSearchRunResponse>>();

  const emit = () => {
    try {
      deps.storage?.setItem(CONTACT_SEARCH_RUNS_STORAGE_KEY, JSON.stringify(runs.slice(0, MAX_KEPT)));
    } catch {
      // Sin almacenamiento (modo privado): la bandeja vive sólo en esta carga de la página.
    }
    for (const listener of listeners) listener();
  };

  const update = (id: string, patch: Partial<ContactSearchRun>) => {
    runs = runs.map((run) => (run.id === id ? { ...run, ...patch } : run));
    const settled = runs.find((run) => run.id === id);
    emit();
    if (settled && settled.status !== 'running') {
      try {
        deps.onSettled?.(settled);
      } catch {
        // El aviso es cosmético: un fallo al avisar no cambia cómo terminó la búsqueda.
      }
    }
  };

  return {
    getSnapshot: () => runs,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    startRun({ id, requestId, accountId, companyName, quiet, fromAccount, searchCountryCodes }) {
      const existing = runs.find((run) => run.requestId === requestId && run.status === 'running' && !run.detached);
      if (existing && inFlight.has(existing.id)) return inFlight.get(existing.id)!;
      const run: ContactSearchRun = {
        id,
        requestId,
        accountId,
        companyName,
        status: 'running',
        startedAtMs: now(),
        finishedAtMs: null,
        found: null,
        message: null,
        detached: false,
        ...(quiet ? { quiet: true } : {}),
        ...(fromAccount && accountId ? { fromAccount: true } : {}),
      };
      runs = [run, ...runs.filter((r) => r.id !== id)].slice(0, MAX_KEPT);
      emit();
      const lost = (): ContactSearchRunResponse => {
        update(id, { detached: true, message: LOST_MESSAGE });
        return { ok: false, code: 'detached', message: LOST_MESSAGE };
      };
      const promise = deps
        .execute(requestId, searchCountryCodes)
        .then((response) => {
          if (!response.ok && LOST_RESPONSE_CODES.has(response.code)) return lost();
          if (response.ok && response.result.success) {
            update(id, { status: 'succeeded', finishedAtMs: now(), found: contactsFound(response.result), message: null, result: response.result });
          } else {
            const message = response.ok
              ? response.result.blockedReason ?? 'No se pudo hacer la búsqueda de contactos.'
              : response.message;
            update(id, { status: 'failed', finishedAtMs: now(), message, ...(response.ok ? { result: response.result } : {}) });
          }
          return response;
        })
        .catch(lost)
        .finally(() => inFlight.delete(id));
      inFlight.set(id, promise);
      return promise;
    },
    activeRunForAccount(accountId) {
      if (!accountId) return null;
      return runs.find((run) => run.accountId === accountId && run.status === 'running' && !run.quiet) ?? null;
    },
    followRun(id) {
      return inFlight.get(id) ?? null;
    },
    expireStaleDetached() {
      const at = now();
      const stale = runs.filter((r) => r.status === 'running' && r.detached && at - r.startedAtMs > CONTACT_SEARCH_DETACHED_STALE_MS);
      for (const run of stale) update(run.id, { status: 'succeeded', finishedAtMs: at, detached: false, message: CONTACT_SEARCH_STALE_MESSAGE });
    },
    dismiss(id) {
      const run = runs.find((r) => r.id === id);
      if (!run || (run.status === 'running' && !run.detached)) return;
      runs = runs.filter((r) => r.id !== id);
      emit();
    },
    dismissFinished() {
      runs = runs.filter((r) => r.status === 'running');
      emit();
    },
  };
}
