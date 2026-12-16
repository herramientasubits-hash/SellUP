/**
 * Rumbo por lotes — lo que ven el Centro de procesos, «Búsquedas» y la página del grupo
 * (sección 7). Puro: tipos y armado de filas a partir de lo que leyó el servidor.
 */

import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import { APP_LOCALE, formatInAppZone } from '@/lib/format-date';
import {
  countRumboBulkItems,
  describeRumboBulkCounts,
  isRumboBulkRunSettled,
  rumboBulkRunTitle,
  type ResolvedBulkCompany,
  type RumboBulkItemStatus,
  type RumboBulkMode,
  type RumboBulkRunCounts,
} from './rumbo-bulk-core';

export interface RumboBulkItemView {
  id: string;
  position: number;
  inputHubSpotId: string | null;
  inputName: string | null;
  /** Nombre a mostrar: el resuelto, si no el escrito, si no el ID. */
  name: string;
  hubspotId: string | null;
  countryCode: string | null;
  countryName: string | null;
  responsibleName: string | null;
  status: RumboBulkItemStatus;
  batchIds: string[];
  /** Empresas encontradas, sumadas de sus lotes (Enriquecer: null). */
  foundCount: number | null;
  error: string | null;
  note: string | null;
  /** Enriquecer: la cuenta completada y lo que pasó. */
  accountId: string | null;
  summary: string | null;
}

export interface RumboBulkRunView {
  id: string;
  mode: RumboBulkMode;
  title: string;
  createdAt: string;
  createdById: string;
  createdByName: string | null;
  status: 'running' | 'completed' | 'cancelled';
  counts: RumboBulkRunCounts;
  countsLabel: string;
  /** Quien mira lo lanzó: sólo él lo conduce y reintenta (su sesión, su presupuesto). */
  isOwn: boolean;
  items: RumboBulkItemView[];
}

export interface RumboBulkItemRow {
  id: string;
  position: number;
  input_hubspot_id: string | null;
  input_name: string | null;
  resolved: ResolvedBulkCompany | null;
  status: RumboBulkItemStatus;
  batch_ids: string[] | null;
  result: { legs?: Array<{ candidateCount?: number | null }>; accountId?: string | null; summary?: string | null } | null;
  error: string | null;
  note: string | null;
}

export interface RumboBulkRunRow {
  id: string;
  mode: RumboBulkMode;
  created_at: string;
  created_by: string;
  status: 'running' | 'completed' | 'cancelled';
}

export function toRumboBulkItemView(row: RumboBulkItemRow): RumboBulkItemView {
  const resolved = row.resolved;
  const countryCode = resolved?.countryCode ?? null;
  const legs = row.result?.legs ?? [];
  const counted = legs.filter((leg) => typeof leg.candidateCount === 'number');
  return {
    id: row.id,
    position: row.position,
    inputHubSpotId: row.input_hubspot_id,
    inputName: row.input_name,
    name: resolved?.name ?? row.input_name ?? row.input_hubspot_id ?? 'Empresa',
    hubspotId: resolved?.hubspotId ?? row.input_hubspot_id,
    countryCode,
    countryName: countryCode ? (LATAM_COUNTRIES.find((country) => country.code === countryCode)?.name ?? countryCode) : null,
    responsibleName: resolved?.ownerName ?? null,
    status: row.status,
    batchIds: row.batch_ids ?? [],
    foundCount: counted.length > 0 ? counted.reduce((acc, leg) => acc + (leg.candidateCount ?? 0), 0) : null,
    error: row.error,
    note: row.note ?? resolved?.note ?? null,
    accountId: row.result?.accountId ?? null,
    summary: row.result?.summary ?? null,
  };
}

export function toRumboBulkRunView(
  run: RumboBulkRunRow,
  items: readonly RumboBulkItemRow[],
  viewer: { userId: string | null; createdByName: string | null },
): RumboBulkRunView {
  const views = [...items].sort((a, b) => a.position - b.position).map(toRumboBulkItemView);
  const counts = countRumboBulkItems(views);
  return {
    id: run.id,
    mode: run.mode,
    title: rumboBulkRunTitle(run.mode),
    createdAt: run.created_at,
    createdById: run.created_by,
    createdByName: viewer.createdByName,
    status: run.status === 'running' && isRumboBulkRunSettled(counts) ? 'completed' : run.status,
    counts,
    countsLabel: describeRumboBulkCounts(counts),
    isOwn: viewer.userId === run.created_by,
    items: views,
  };
}

/** Adónde lleva un grupo por lotes: su página con una fila plegable por empresa. */
export function rumboBulkRunHref(runId: string): string {
  return `/prospect-batches/lotes/${encodeURIComponent(runId)}`;
}

/** «Item resultados» por modo: «18 competidores», «9 empresas en el árbol»… */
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
