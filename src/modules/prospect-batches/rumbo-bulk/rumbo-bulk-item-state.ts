/**
 * Rumbo por lotes (opción A, 16-12: sin tablas nuevas) — el estado de cada empresa del
 * lote. Vive en el navegador (Centro de procesos) y viaja al servidor en cada paso; el
 * servidor no guarda nada propio del lote: sólo los lotes de siempre (`prospect_batches`)
 * con `metadata.bulk_parent_id` y `metadata.bulk_item`.
 *
 * TODO(rumbo-por-lotes-tablas): pasar la cola y el estado a tablas propias
 * (`rumbo_bulk_runs` / `rumbo_bulk_items`, propuesta de la migración 177) para que el lote
 * siga con la pestaña cerrada y se vea completo desde cualquier dispositivo.
 *
 * Puro. Lo que llega del navegador es dato no confiable: `parseRumboBulkItemState` lo
 * vuelve a validar campo por campo.
 */

import type { CompetitorReferenceCard } from '@/modules/prospect-batches/competitor-search/competitor-reference';
import { RUMBO_BULK_MAX_SELECTED_COMPANIES, type ResolvedBulkCompany, type RumboBulkItemStatus, type RumboBulkRow } from './rumbo-bulk-core';

export interface RumboBulkLeg {
  countryCode: string | null;
  status: 'pending' | 'done' | 'failed';
  /** La identidad de esta corrida: repetirla devuelve la misma (idempotencia de siempre). */
  clientRequestId: string;
  batchId: string | null;
  candidateCount: number | null;
  message: string | null;
}

export interface RumboBulkItemResult {
  /** Ficha de referencia (Competidores / Proveedores), armada una sola vez. */
  card?: CompetitorReferenceCard | null;
  legs?: RumboBulkLeg[];
  /** Enriquecer: la cuenta y lo que pasó. */
  accountId?: string | null;
  summary?: string | null;
}

/** Lo que el navegador manda en cada paso de una empresa. */
export interface RumboBulkItemState {
  position: number;
  input: RumboBulkRow;
  resolved: ResolvedBulkCompany | null;
  result: RumboBulkItemResult | null;
}

/** Lo que el servidor devuelve tras un paso. */
export type RumboBulkStepOutcome =
  | { status: 'pending' | 'done'; resolved: ResolvedBulkCompany | null; result: RumboBulkItemResult; batchIds: string[]; error: null; note: string | null }
  | {
      status: Extract<RumboBulkItemStatus, 'failed' | 'not_found'>;
      resolved: ResolvedBulkCompany | null;
      result: RumboBulkItemResult | null;
      batchIds: string[];
      error: string;
      note: string | null;
    };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COUNTRY = /^[A-Z]{2}$/;
const HUBSPOT_ID = /^\d{1,20}$/;

export function isRumboBulkUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function str(value: unknown, max = 300): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

function strList(value: unknown, max: number, each = 200): string[] {
  return Array.isArray(value) ? value.map((v) => str(v, each)).filter((v): v is string => !!v).slice(0, max) : [];
}

function parseResolved(raw: unknown): ResolvedBulkCompany | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const name = str(r.name, 200);
  if (!name) return null;
  const hubspotId = str(r.hubspotId, 20);
  const countryCode = str(r.countryCode, 2);
  return {
    hubspotId: hubspotId && HUBSPOT_ID.test(hubspotId) ? hubspotId : null,
    name,
    aliases: strList(r.aliases, 5),
    domains: strList(r.domains, 10, 253).map((d) => d.toLowerCase()),
    countryCode: countryCode && COUNTRY.test(countryCode) ? countryCode : null,
    accountId: isRumboBulkUuid(r.accountId) ? r.accountId : null,
    ownerName: str(r.ownerName, 120),
    note: str(r.note, 400),
  };
}

function parseCard(raw: unknown): CompetitorReferenceCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const name = str(c.name, 200);
  if (!name) return null;
  const countryCode = str(c.countryCode, 2);
  const homeCountryCode = str(c.homeCountryCode, 2);
  return {
    ...(c as unknown as CompetitorReferenceCard),
    name,
    domain: str(c.domain, 253),
    description: str(c.description, 2000),
    accountId: isRumboBulkUuid(c.accountId) ? c.accountId : null,
    industryId: isRumboBulkUuid(c.industryId) ? c.industryId : null,
    countryCode: countryCode && COUNTRY.test(countryCode) ? countryCode : null,
    keywords: strList(c.keywords, 12, 80),
    ...(homeCountryCode && COUNTRY.test(homeCountryCode) ? { homeCountryCode } : {}),
  } as CompetitorReferenceCard;
}

function parseLegs(raw: unknown): RumboBulkLeg[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.slice(0, 3).map((value) => {
    const leg = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    const countryCode = str(leg.countryCode, 2);
    return {
      countryCode: countryCode && COUNTRY.test(countryCode) ? countryCode : null,
      status: leg.status === 'done' || leg.status === 'failed' ? leg.status : 'pending',
      clientRequestId: isRumboBulkUuid(leg.clientRequestId) ? leg.clientRequestId : crypto.randomUUID(),
      batchId: isRumboBulkUuid(leg.batchId) ? leg.batchId : null,
      candidateCount: typeof leg.candidateCount === 'number' && Number.isFinite(leg.candidateCount) ? leg.candidateCount : null,
      message: str(leg.message, 400),
    };
  });
}

/** Valida lo que mandó el navegador. `null` si no sirve. */
export function parseRumboBulkItemState(raw: unknown): RumboBulkItemState | null {
  if (!raw || typeof raw !== 'object') return null;
  const body = raw as Record<string, unknown>;
  const position = typeof body.position === 'number' && Number.isInteger(body.position) ? body.position : -1;
  // Propuesta 17-12 (D2): las marcadas en la Lista de empresas pasan todas (guarda técnica).
  if (position < 0 || position >= RUMBO_BULK_MAX_SELECTED_COMPANIES) return null;
  const input = (body.input && typeof body.input === 'object' ? body.input : {}) as Record<string, unknown>;
  const hubspotId = str(input.hubspotId, 20);
  const name = str(input.name, 120);
  if (!hubspotId && !name) return null;
  const inputCountry = str(input.countryCode, 2);
  const resultRaw = body.result && typeof body.result === 'object' ? (body.result as Record<string, unknown>) : null;
  const legs = resultRaw ? parseLegs(resultRaw.legs) : undefined;
  return {
    position,
    input: {
      hubspotId: hubspotId && HUBSPOT_ID.test(hubspotId) ? hubspotId : null,
      name,
      // 2.3 — la fila ya es cuenta: el servidor la revalida antes de usarla.
      ...(isRumboBulkUuid(input.accountId) ? { accountId: input.accountId } : {}),
      ...(str(input.domain, 253) ? { domain: str(input.domain, 253)!.toLowerCase() } : {}),
      ...(inputCountry && COUNTRY.test(inputCountry) ? { countryCode: inputCountry } : {}),
    },
    resolved: parseResolved(body.resolved),
    result: resultRaw
      ? {
          ...(resultRaw.card ? { card: parseCard(resultRaw.card) } : {}),
          ...(legs ? { legs } : {}),
          accountId: isRumboBulkUuid(resultRaw.accountId) ? resultRaw.accountId : null,
          summary: str(resultRaw.summary, 400),
        }
      : null,
  };
}

/** «Reintentar»: las corridas que fallaron se relanzan con una identidad nueva. */
export function resetFailedLegs(result: RumboBulkItemResult | null, newId: () => string): RumboBulkItemResult | null {
  if (!result?.legs) return result;
  return {
    ...result,
    legs: result.legs.map((leg) => (leg.status === 'failed' ? { ...leg, status: 'pending', message: null, clientRequestId: newId() } : leg)),
  };
}
