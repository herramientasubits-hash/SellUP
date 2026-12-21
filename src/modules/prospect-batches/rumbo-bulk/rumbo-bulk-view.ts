/**
 * Rumbo por lotes — el grupo y lo que ven el Centro de procesos, «Búsquedas» y la página
 * del grupo (sección 7). Puro.
 *
 * Opción A (16-12, sin tablas nuevas): el grupo vive en el navegador de quien lo lanzó
 * (`RumboBulkLocalGroup`, en localStorage) y en los lotes de siempre que va dejando cada
 * empresa (`metadata.bulk_parent_id` + `metadata.bulk_item`). La página del grupo junta
 * las dos cosas: lo que hay en el servidor lo ve cualquiera con alcance; lo que todavía
 * no dejó búsqueda (en espera, buscando, fallida, no encontrada) sólo en ese navegador.
 *
 * TODO(rumbo-por-lotes-tablas): con tablas propias, todo esto se lee del servidor.
 */

import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import { APP_LOCALE, formatInAppZone } from '@/lib/format-date';
import {
  RUMBO_BULK_CONCURRENCY,
  countRumboBulkItems,
  describeRumboBulkCounts,
  isRumboBulkMode,
  isRumboBulkRunSettled,
  rumboBulkRunTitle,
  type ResolvedBulkCompany,
  type RumboBulkAnswers,
  type RumboBulkItemStatus,
  type RumboBulkMode,
  type RumboBulkRow,
  type RumboBulkRunCounts,
} from './rumbo-bulk-core';
import { resetFailedLegs, type RumboBulkItemResult, type RumboBulkStepOutcome } from './rumbo-bulk-item-state';

// ── El grupo en el navegador ────────────────────────────────────────────────

export interface RumboBulkLocalItem {
  position: number;
  input: RumboBulkRow;
  status: RumboBulkItemStatus;
  resolved: ResolvedBulkCompany | null;
  result: RumboBulkItemResult | null;
  batchIds: string[];
  error: string | null;
  note: string | null;
}

export interface RumboBulkLocalGroup {
  id: string;
  answers: RumboBulkAnswers;
  createdAt: string;
  items: RumboBulkLocalItem[];
}

export function createRumboBulkLocalGroup(input: {
  id: string;
  answers: RumboBulkAnswers;
  rows: readonly RumboBulkRow[];
  createdAt: string;
}): RumboBulkLocalGroup {
  return {
    id: input.id,
    answers: input.answers,
    createdAt: input.createdAt,
    items: input.rows.map((row, position) => ({
      position,
      input: {
        hubspotId: row.hubspotId,
        name: row.name,
        ...(row.accountId ? { accountId: row.accountId, domain: row.domain ?? null, countryCode: row.countryCode ?? null } : {}),
      },
      status: 'pending',
      resolved: null,
      result: null,
      batchIds: [],
      error: null,
      note: null,
    })),
  };
}

/**
 * Al recargar: lo que estaba «buscando» vuelve a la espera. Repetir el paso es seguro: cada
 * corrida conserva su identidad (`clientRequestId`) y el servidor devuelve la misma.
 */
export function restoreRumboBulkGroup(group: RumboBulkLocalGroup): RumboBulkLocalGroup {
  return group.items.some((item) => item.status === 'running')
    ? { ...group, items: group.items.map((item) => (item.status === 'running' ? { ...item, status: 'pending' } : item)) }
    : group;
}

/** Las siguientes empresas a lanzar: en espera, hasta completar 2 corriendo (D4). */
export function nextRumboBulkPositions(group: RumboBulkLocalGroup, concurrency = RUMBO_BULK_CONCURRENCY): number[] {
  const running = group.items.filter((item) => item.status === 'running').length;
  const free = Math.max(0, concurrency - running);
  return group.items
    .filter((item) => item.status === 'pending')
    .slice(0, free)
    .map((item) => item.position);
}

export function markRumboBulkItem(group: RumboBulkLocalGroup, position: number, patch: Partial<RumboBulkLocalItem>): RumboBulkLocalGroup {
  return { ...group, items: group.items.map((item) => (item.position === position ? { ...item, ...patch } : item)) };
}

export function applyRumboBulkOutcome(group: RumboBulkLocalGroup, position: number, outcome: RumboBulkStepOutcome): RumboBulkLocalGroup {
  return markRumboBulkItem(group, position, {
    status: outcome.status,
    resolved: outcome.resolved,
    result: outcome.result,
    batchIds: outcome.batchIds,
    error: outcome.error,
    note: outcome.note,
  });
}

/** «Reintentar» relanza SÓLO esa empresa, desde la fase que falló. */
export function retryRumboBulkItem(group: RumboBulkLocalGroup, position: number, newId: () => string): RumboBulkLocalGroup {
  const item = group.items.find((candidate) => candidate.position === position);
  if (!item || item.status !== 'failed') return group;
  return markRumboBulkItem(group, position, { status: 'pending', error: null, result: resetFailedLegs(item.result, newId) });
}

export function isRumboBulkLocalGroup(value: unknown): value is RumboBulkLocalGroup {
  if (!value || typeof value !== 'object') return false;
  const group = value as Partial<RumboBulkLocalGroup>;
  return (
    typeof group.id === 'string' &&
    typeof group.createdAt === 'string' &&
    !!group.answers &&
    isRumboBulkMode((group.answers as { mode?: unknown }).mode) &&
    Array.isArray(group.items)
  );
}

// ── Lo que quedó en el servidor (los lotes de cada empresa) ──────────────────

/** Una empresa del grupo según sus lotes (`metadata.bulk_item`). */
export interface RumboBulkServerItem {
  position: number;
  name: string;
  hubspotId: string | null;
  countryCode: string | null;
  note: string | null;
  inputHubSpotId: string | null;
  inputName: string | null;
  batchIds: string[];
}

export interface RumboBulkServerGroup {
  id: string;
  mode: RumboBulkMode;
  createdAt: string;
  total: number;
  createdById: string | null;
  items: RumboBulkServerItem[];
}

type BatchLike = { id: string; created_at?: string | null; created_by?: string | null; metadata?: unknown };

function readBulk(metadata: unknown): { parent: string; item: Record<string, unknown> } | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const meta = metadata as Record<string, unknown>;
  const parent = meta.bulk_parent_id;
  const item = meta.bulk_item;
  if (typeof parent !== 'string' || !item || typeof item !== 'object') return null;
  return { parent, item: item as Record<string, unknown> };
}

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** Agrupa los lotes que salieron de grupos por lotes. */
export function collectRumboBulkServerGroups(batches: readonly BatchLike[]): RumboBulkServerGroup[] {
  const groups = new Map<string, RumboBulkServerGroup>();
  for (const batch of batches) {
    const bulk = readBulk(batch.metadata);
    if (!bulk || !isRumboBulkMode(bulk.item.mode)) continue;
    const position = typeof bulk.item.position === 'number' ? bulk.item.position : 0;
    const group =
      groups.get(bulk.parent) ??
      ({
        id: bulk.parent,
        mode: bulk.item.mode,
        createdAt: text(bulk.item.group_created_at) ?? batch.created_at ?? '',
        total: typeof bulk.item.total === 'number' ? bulk.item.total : 0,
        createdById: batch.created_by ?? null,
        items: [],
      } satisfies RumboBulkServerGroup);
    let item = group.items.find((candidate) => candidate.position === position);
    if (!item) {
      item = {
        position,
        name: text(bulk.item.name) ?? text(bulk.item.input_name) ?? text(bulk.item.input_hubspot_id) ?? 'Empresa',
        hubspotId: text(bulk.item.hubspot_id) ?? text(bulk.item.input_hubspot_id),
        countryCode: text(bulk.item.country_code),
        note: text(bulk.item.note),
        inputHubSpotId: text(bulk.item.input_hubspot_id),
        inputName: text(bulk.item.input_name),
        batchIds: [],
      };
      group.items.push(item);
    }
    if (!item.batchIds.includes(batch.id)) item.batchIds.push(batch.id);
    group.total = Math.max(group.total, group.items.length);
    groups.set(bulk.parent, group);
  }
  return [...groups.values()]
    .map((group) => ({ ...group, items: [...group.items].sort((a, b) => a.position - b.position) }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// ── Lo que se pinta ──────────────────────────────────────────────────────────

export interface RumboBulkItemView {
  position: number;
  name: string;
  hubspotId: string | null;
  countryCode: string | null;
  countryName: string | null;
  responsibleName: string | null;
  status: RumboBulkItemStatus;
  batchIds: string[];
  foundCount: number | null;
  error: string | null;
  note: string | null;
  accountId: string | null;
  summary: string | null;
  /** Sólo en el navegador que lo lanzó: ahí se puede reintentar. */
  local: boolean;
}

export interface RumboBulkGroupView {
  id: string;
  mode: RumboBulkMode;
  title: string;
  createdAt: string;
  status: 'running' | 'completed';
  counts: RumboBulkRunCounts;
  countsLabel: string;
  /** Lo lanzó este navegador: lo conduce y puede reintentar. */
  isLocal: boolean;
  items: RumboBulkItemView[];
}

function countryNameOf(code: string | null): string | null {
  return code ? (LATAM_COUNTRIES.find((country) => country.code === code)?.name ?? code) : null;
}

function localItemView(item: RumboBulkLocalItem): RumboBulkItemView {
  const resolved = item.resolved;
  const legs = item.result?.legs ?? [];
  const counted = legs.filter((leg) => typeof leg.candidateCount === 'number');
  const countryCode = resolved?.countryCode ?? null;
  return {
    position: item.position,
    name: resolved?.name ?? item.input.name ?? item.input.hubspotId ?? 'Empresa',
    hubspotId: resolved?.hubspotId ?? item.input.hubspotId,
    countryCode,
    countryName: countryNameOf(countryCode),
    responsibleName: resolved?.ownerName ?? null,
    status: item.status,
    batchIds: item.batchIds,
    foundCount: counted.length > 0 ? counted.reduce((acc, leg) => acc + (leg.candidateCount ?? 0), 0) : null,
    error: item.error,
    note: item.note ?? resolved?.note ?? null,
    accountId: item.result?.accountId ?? null,
    summary: item.result?.summary ?? null,
    local: true,
  };
}

function serverItemView(item: RumboBulkServerItem): RumboBulkItemView {
  return {
    position: item.position,
    name: item.name,
    hubspotId: item.hubspotId,
    countryCode: item.countryCode,
    countryName: countryNameOf(item.countryCode),
    responsibleName: null,
    status: 'done',
    batchIds: item.batchIds,
    foundCount: null,
    error: null,
    note: item.note,
    accountId: null,
    summary: null,
    local: false,
  };
}

/** Junta lo del navegador (si lo lanzó aquí) con lo que quedó en el servidor. */
export function buildRumboBulkGroupView(server: RumboBulkServerGroup | null, local: RumboBulkLocalGroup | null): RumboBulkGroupView | null {
  if (!server && !local) return null;
  const byPosition = new Map<number, RumboBulkItemView>();
  for (const item of server?.items ?? []) byPosition.set(item.position, serverItemView(item));
  for (const item of local?.items ?? []) {
    const fromServer = byPosition.get(item.position);
    const view = localItemView(item);
    byPosition.set(item.position, fromServer ? { ...view, batchIds: [...new Set([...view.batchIds, ...fromServer.batchIds])] } : view);
  }
  const items = [...byPosition.values()].sort((a, b) => a.position - b.position);
  const counts = countRumboBulkItems(items);
  const mode = local?.answers.mode ?? server!.mode;
  return {
    id: local?.id ?? server!.id,
    mode,
    title: rumboBulkRunTitle(mode),
    createdAt: local?.createdAt ?? server!.createdAt,
    status: isRumboBulkRunSettled(counts) ? 'completed' : 'running',
    counts,
    countsLabel: describeRumboBulkCounts(counts),
    isLocal: !!local,
    items,
  };
}

/** Adónde lleva un grupo por lotes: su página con una fila plegable por empresa. */
export function rumboBulkRunHref(groupId: string): string {
  return `/prospect-batches/lotes/${encodeURIComponent(groupId)}`;
}

/** «18 competidores», «9 empresas en el árbol»… */
export function rumboBulkFoundLabel(mode: RumboBulkMode, count: number): string {
  switch (mode) {
    case 'competitors':
      return `${count} ${count === 1 ? 'competidor' : 'competidores'}`;
    case 'suppliers':
      return `${count} ${count === 1 ? 'proveedor' : 'proveedores'}`;
    case 'corporate_tree':
      return `${count} ${count === 1 ? 'empresa' : 'empresas'} en el árbol`;
    case 'hubspot_enrichment':
      return 'Completada';
  }
}

/** «15/12/2026», en la zona de la app. */
export function formatRumboBulkDate(iso: string | null | undefined): string {
  return formatInAppZone(iso, { day: '2-digit', month: '2-digit', year: 'numeric' }, APP_LOCALE, '');
}
