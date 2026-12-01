// Empresa › Contactos › «Contactos en HubSpot» con la MISMA interacción que «Contactos de otras
// fuentes» (Bryan 01-12): el nombre abre la ficha del 2A (con revelar), «Aprobar» trae el
// contacto y «Rechazar» pide motivo (AGENT1-HUBSPOT-CONTACTS-REVIEW).
//
// Núcleo PURO (sin red, sin Supabase, sin sesión). Detrás de un contacto de HubSpot no hay
// candidato hasta que alguien lo abre o lo rechaza. Para revisarlo (y revelar) hace falta uno: se
// crea en la misma corrida interna oculta de «Traer» (`hubspot_lookup_import`).
//
// Nunca dos candidatos abiertos de la misma persona en la misma empresa:
//   1. Antes de crear, se busca un candidato de HubSpot de ESA empresa con ESE ID «Por revisar» o
//      «Posible duplicado»; si lo hay, se usa ése (conserva lo que ya se le reveló).
//   2. Tras crear, se vuelve a leer: si dos clics (o dos personas) crearon a la vez, gana el más
//      antiguo y el recién creado se borra. Sin migración ni índice nuevo.
//
// Rechazar usa el rechazo de siempre (`discardContactCandidate`, queda en «Rechazados» y se puede
// devolver con «Enviar a revisar»). No toca HubSpot.

import { readCandidateCompanyReassignment } from './candidate-company-reassignment-core';
import {
  buildHubSpotLookupImportCandidateRow,
  buildHubSpotLookupImportRunRow,
  type HubSpotContactToImport,
  type HubSpotImportAccount,
} from './hubspot-contact-import-core';

export const HUBSPOT_CONTACT_REVIEW_HITO = 'AGENT1-HUBSPOT-CONTACTS-REVIEW' as const;

/** Estados «abiertos»: el candidato espera una decisión. */
export const HUBSPOT_REVIEW_OPEN_STATUSES = ['pending_review', 'duplicate'] as const;
/** Estados que cuentan para el bloque (abiertos + rechazado). */
export const HUBSPOT_REVIEW_TRACKED_STATUSES = ['pending_review', 'duplicate', 'discarded'] as const;

export type HubSpotReviewBlockStatus = 'pending_review' | 'duplicate' | 'rejected';

export interface HubSpotReviewCandidateRow {
  id: string;
  status: string;
  hubspotContactId: string | null;
  /** `run.account_id` de su búsqueda. */
  runAccountId: string | null;
  enrichmentMetadata: unknown;
  createdAt: string | null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** La empresa efectiva del candidato: la reasignada a mano, si la hay; si no, la de su búsqueda. */
export function effectiveCandidateAccountId(row: Pick<HubSpotReviewCandidateRow, 'runAccountId' | 'enrichmentMetadata'>): string | null {
  const reassigned = readCandidateCompanyReassignment(row.enrichmentMetadata);
  return str(reassigned?.account_id) ?? str(row.runAccountId);
}

function isOpen(status: string): boolean {
  return (HUBSPOT_REVIEW_OPEN_STATUSES as readonly string[]).includes(status);
}

function byOldest(a: HubSpotReviewCandidateRow, b: HubSpotReviewCandidateRow): number {
  const ta = a.createdAt ? Date.parse(a.createdAt) : 0;
  const tb = b.createdAt ? Date.parse(b.createdAt) : 0;
  if (ta !== tb) return ta - tb;
  return a.id.localeCompare(b.id);
}

/** Candidatos abiertos de ESTA empresa con ESE ID de HubSpot, el más antiguo primero. */
export function openCandidatesFor(
  rows: readonly HubSpotReviewCandidateRow[],
  accountId: string,
  hubspotContactId: string,
): HubSpotReviewCandidateRow[] {
  return rows
    .filter(
      (row) =>
        isOpen(row.status) &&
        str(row.hubspotContactId) === hubspotContactId &&
        effectiveCandidateAccountId(row) === accountId,
    )
    .sort(byOldest);
}

/**
 * Estado de cada ID de HubSpot en el bloque de la empresa. Abierto gana sobre rechazado (si lo
 * devolvieron a revisión, se vuelve a ver). «Posible duplicado» gana sobre «Por revisar».
 */
export function summarizeHubSpotReviewStatuses(
  rows: readonly HubSpotReviewCandidateRow[],
  accountId: string,
): Record<string, HubSpotReviewBlockStatus> {
  const rank: Record<HubSpotReviewBlockStatus, number> = { rejected: 0, pending_review: 1, duplicate: 2 };
  const out: Record<string, HubSpotReviewBlockStatus> = {};
  for (const row of rows) {
    const id = str(row.hubspotContactId);
    if (!id || effectiveCandidateAccountId(row) !== accountId) continue;
    const status: HubSpotReviewBlockStatus | null =
      row.status === 'pending_review'
        ? 'pending_review'
        : row.status === 'duplicate'
          ? 'duplicate'
          : row.status === 'discarded'
            ? 'rejected'
            : null;
    if (!status) continue;
    const current = out[id];
    if (!current || rank[status] > rank[current]) out[id] = status;
  }
  return out;
}

/** Candidato de revisión: el de «Traer», en «Por revisar», marcado como abierto desde la empresa. */
export function buildHubSpotReviewCandidateRow(contact: HubSpotContactToImport, runId: string) {
  const row = buildHubSpotLookupImportCandidateRow(contact, runId);
  return {
    ...row,
    enrichment_metadata: {
      ...row.enrichment_metadata,
      hubspot_account_review: true,
      review_hito: HUBSPOT_CONTACT_REVIEW_HITO,
    },
  };
}

export interface HubSpotContactReviewDeps {
  /** El contacto de SellUp de ESTA empresa con ese ID de HubSpot (si ya está). */
  findAccountContactId: (accountId: string, hubspotContactId: string) => Promise<string | null>;
  /** Candidatos de HubSpot con ese ID (cualquier empresa; el núcleo filtra por la efectiva). */
  loadCandidates: (hubspotContactId: string) => Promise<HubSpotReviewCandidateRow[]>;
  loadAccount: (accountId: string) => Promise<HubSpotImportAccount | null>;
  /** Lee el contacto en HubSpot (sólo si hay que crear el candidato). */
  readHubSpotContact: (hubspotContactId: string) => Promise<HubSpotContactToImport | null>;
  createRun: (row: ReturnType<typeof buildHubSpotLookupImportRunRow>) => Promise<string | null>;
  insertCandidate: (row: ReturnType<typeof buildHubSpotReviewCandidateRow>) => Promise<string | null>;
  /** Borra un candidato recién creado que no se usa (y su corrida si queda vacía). */
  discardCreated: (input: { runId: string | null; candidateId: string | null }) => Promise<void>;
  /** El rechazo de siempre (`discardContactCandidate`). */
  rejectCandidate: (candidateId: string, reason: string) => Promise<{ ok: boolean; error?: string }>;
  log?: (event: string, detail: Record<string, unknown>) => void;
}

export type OpenHubSpotContactForReviewResult =
  | { status: 'candidate'; candidateId: string; created: boolean }
  | { status: 'contact'; contactId: string }
  | { status: 'error'; error: string };

export const HUBSPOT_REVIEW_MESSAGES = {
  notFound: 'Ese contacto ya no existe en HubSpot.',
  accountMissing: 'No encontramos la empresa en SellUp.',
  createFailed: 'No pudimos preparar la ficha de revisión. Vuelve a intentarlo.',
  rejectFailed: 'No fue posible rechazar el contacto.',
  rejected: 'Contacto rechazado.',
  alreadyRejected: 'Este contacto ya estaba rechazado.',
} as const;

/** Crea la corrida interna + el candidato «Por revisar». Devuelve lo creado (o nulls). */
async function createReviewCandidate(
  input: { accountId: string; triggeredBy: string; hubspotContactId: string },
  deps: HubSpotContactReviewDeps,
): Promise<{ runId: string | null; candidateId: string | null; error?: string }> {
  const account = await deps.loadAccount(input.accountId);
  if (!account) return { runId: null, candidateId: null, error: HUBSPOT_REVIEW_MESSAGES.accountMissing };
  const contact = await deps.readHubSpotContact(input.hubspotContactId);
  if (!contact) return { runId: null, candidateId: null, error: HUBSPOT_REVIEW_MESSAGES.notFound };
  let runId: string | null = null;
  let candidateId: string | null = null;
  try {
    runId = await deps.createRun(
      buildHubSpotLookupImportRunRow({ account, triggeredBy: input.triggeredBy, hubspotContactId: input.hubspotContactId }),
    );
    if (runId) candidateId = await deps.insertCandidate(buildHubSpotReviewCandidateRow(contact, runId));
  } catch (err) {
    deps.log?.('create_threw', { error: err instanceof Error ? err.message : String(err) });
  }
  if (!runId || !candidateId) {
    await deps.discardCreated({ runId, candidateId }).catch(() => {});
    return { runId: null, candidateId: null, error: HUBSPOT_REVIEW_MESSAGES.createFailed };
  }
  return { runId, candidateId };
}

/**
 * Tras crear: si hay otro abierto más antiguo de la misma persona en la empresa (dos clics o dos
 * personas a la vez), gana ése y el recién creado se borra.
 */
async function reconcileCreated(
  input: { accountId: string; hubspotContactId: string },
  created: { runId: string; candidateId: string },
  deps: HubSpotContactReviewDeps,
): Promise<string> {
  const again = await deps.loadCandidates(input.hubspotContactId).catch(() => null);
  if (!again) return created.candidateId;
  const winner = openCandidatesFor(again, input.accountId, input.hubspotContactId)[0];
  if (winner && winner.id !== created.candidateId) {
    await deps.discardCreated(created).catch(() => {});
    deps.log?.('concurrent_create_resolved', { kept: winner.id, dropped: created.candidateId });
    return winner.id;
  }
  return created.candidateId;
}

/** Clic en el nombre: el candidato a revisar (el que ya estaba o uno nuevo) o el contacto, si ya está. */
export async function runOpenHubSpotContactForReview(
  input: { accountId: string; triggeredBy: string; hubspotContactId: string },
  deps: HubSpotContactReviewDeps,
): Promise<OpenHubSpotContactForReviewResult> {
  const { accountId, hubspotContactId } = input;

  const contactId = await deps.findAccountContactId(accountId, hubspotContactId);
  if (contactId) return { status: 'contact', contactId };

  const existing = openCandidatesFor(await deps.loadCandidates(hubspotContactId), accountId, hubspotContactId)[0];
  if (existing) return { status: 'candidate', candidateId: existing.id, created: false };

  const created = await createReviewCandidate(input, deps);
  if (!created.runId || !created.candidateId) {
    return { status: 'error', error: created.error ?? HUBSPOT_REVIEW_MESSAGES.createFailed };
  }
  const candidateId = await reconcileCreated(input, { runId: created.runId, candidateId: created.candidateId }, deps);
  return { status: 'candidate', candidateId, created: candidateId === created.candidateId };
}

export type RejectHubSpotContactResult =
  | { ok: true; message: string; rejected: number }
  | { ok: false; error: string };

/**
 * «Rechazar» desde el bloque: se rechazan los candidatos abiertos de esa persona en la empresa.
 * Si no había ninguno, se crea el candidato y se rechaza (queda en «Rechazados» del 2A y el
 * bloque deja de mostrarlo). Si ya estaba rechazado, no se crea otro.
 */
export async function runRejectHubSpotContact(
  input: { accountId: string; triggeredBy: string; hubspotContactId: string; reason: string },
  deps: HubSpotContactReviewDeps,
): Promise<RejectHubSpotContactResult> {
  const { accountId, hubspotContactId } = input;
  const rows = await deps.loadCandidates(hubspotContactId);
  const open = openCandidatesFor(rows, accountId, hubspotContactId);

  if (open.length > 0) {
    let rejected = 0;
    let lastError: string | undefined;
    for (const candidate of open) {
      const result = await deps.rejectCandidate(candidate.id, input.reason);
      if (result.ok) rejected += 1;
      else lastError = result.error;
    }
    return rejected > 0
      ? { ok: true, message: HUBSPOT_REVIEW_MESSAGES.rejected, rejected }
      : { ok: false, error: lastError ?? HUBSPOT_REVIEW_MESSAGES.rejectFailed };
  }

  const alreadyRejected = summarizeHubSpotReviewStatuses(rows, accountId)[hubspotContactId] === 'rejected';
  if (alreadyRejected) return { ok: true, message: HUBSPOT_REVIEW_MESSAGES.alreadyRejected, rejected: 0 };

  const created = await createReviewCandidate(input, deps);
  if (!created.runId || !created.candidateId) {
    return { ok: false, error: created.error ?? HUBSPOT_REVIEW_MESSAGES.rejectFailed };
  }
  const candidateId = await reconcileCreated(input, { runId: created.runId, candidateId: created.candidateId }, deps);
  const result = await deps.rejectCandidate(candidateId, input.reason);
  if (!result.ok) {
    // No queda un candidato «Por revisar» a medias: se borra lo que se creó para rechazar.
    if (candidateId === created.candidateId) await deps.discardCreated(created).catch(() => {});
    return { ok: false, error: result.error ?? HUBSPOT_REVIEW_MESSAGES.rejectFailed };
  }
  return { ok: true, message: HUBSPOT_REVIEW_MESSAGES.rejected, rejected: 1 };
}
