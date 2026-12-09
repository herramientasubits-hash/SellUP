// ============================================================
// Propuesta 09-12 — «Clic en una empresa del árbol abre su ficha» (Parte A).
// Reglas puras (sin lecturas) de qué abre cada fila del árbol, compartidas por
// la tarjeta «Árbol de X» de «Búsquedas» y la pestaña «Árbol» de las fichas y
// de la página de la cuenta. Ver y actuar se deciden en el servidor
// (`tree-company-view-actions.ts`); esto sólo dice qué se intenta abrir.
// ============================================================

import type { ProspectCandidateWithReviewer } from '@/modules/prospect-batches/types';

/** Una fila del árbol, con lo que hace falta para saber qué abre. */
export interface TreeRowRef {
  name: string;
  candidateId: string | null;
  /** La cuenta de SellUp de esa empresa (en la que se convirtió, o con la que es duplicada). */
  accountId?: string | null;
  /** Estado de su ficha de «Por revisar»; `null` si no tiene. */
  status: string | null;
  /** Es la empresa cuya ficha ya está abierta («· esta empresa»). */
  isSelf?: boolean;
}

/** Qué abre el clic en el nombre de una fila. */
export type TreeRowOpenTarget =
  | { kind: 'candidate'; candidateId: string }
  | { kind: 'account'; accountId: string };

/**
 * Regla común de la propuesta:
 *  - «· esta empresa» → nada (ya está abierta);
 *  - ya es cuenta («Ya en SellUp», aprobada y convertida) → su ficha de cuenta;
 *  - con ficha de «Por revisar», en cualquier estado → esa ficha;
 *  - sin ficha en SellUp → nada por ahora (Parte B, pendiente de visto bueno).
 */
export function resolveTreeRowOpenTarget(row: TreeRowRef): TreeRowOpenTarget | null {
  if (row.isSelf) return null;
  if (row.accountId) return { kind: 'account', accountId: row.accountId };
  if (row.candidateId) return { kind: 'candidate', candidateId: row.candidateId };
  return null;
}

/**
 * La etiqueta sólo hace algo si la empresa está «Por revisar» (con ficha y sin cuenta): abre la
 * ficha en Validación con «Aprobar» a la mano, si la persona puede decidir. No aprueba sola.
 */
export function canOfferApproveFromTreeLabel(row: TreeRowRef): boolean {
  return !row.isSelf && !row.accountId && !!row.candidateId && row.status === 'needs_review';
}

/**
 * La cuenta de una empresa del lote del árbol: en la que se convirtió o, si quedó como
 * duplicada de una cuenta, ésa. Las demás no son cuenta todavía.
 */
export function treeRowAccountId(row: {
  status: string | null;
  converted_account_id?: string | null;
  matched_account_id?: string | null;
}): string | null {
  if (row.converted_account_id) return row.converted_account_id;
  if (row.status === 'duplicate' && row.matched_account_id) return row.matched_account_id;
  return null;
}

/** Lo que el panel del árbol pide abrir. */
export interface TreeCompanyOpenRequest {
  name: string;
  target: TreeRowOpenTarget;
  /** El lote del árbol desde el que se abre: el servidor comprueba que la persona lo puede ver. */
  treeBatchId: string;
  /** Clic en la etiqueta «Por revisar»: abrir en Validación con «Aprobar» a la mano. */
  intent?: 'approve';
}

/** Lo mínimo de una cuenta que se muestra en solo lectura cuando la persona no puede abrirla. */
export interface TreeAccountPreview {
  id: string;
  name: string;
  legalName: string | null;
  domain: string | null;
  website: string | null;
  countryCode: string | null;
  city: string | null;
  industry: string | null;
  hubspotCompanyId: string | null;
}

export type TreeCompanyViewResult =
  | {
      ok: true;
      kind: 'candidate';
      candidate: ProspectCandidateWithReviewer;
      /** Puede aprobar, descartar, marcar duplicada o asignar (`canReviewCandidate`). */
      canDecide: boolean;
      /** Puede tocarla (`canActOnCandidate`). */
      canAct: boolean;
      responsibleName: string | null;
    }
  | {
      ok: true;
      kind: 'account';
      accountId: string;
      name: string;
      /** Puede abrir su ficha de siempre (`canActOnAccount`); si no, solo lectura. */
      canAct: boolean;
      ownerName: string | null;
      preview: TreeAccountPreview | null;
    }
  | { ok: false; reason: 'invalid' | 'forbidden' | 'not_found' };

/** Aviso de la ficha en solo lectura. */
export function treeReadOnlyNotice(ownerName: string | null | undefined): string {
  const who = ownerName?.trim() || 'su responsable';
  return `La trabaja ${who}. Puedes verla, pero las decisiones son de su responsable.`;
}

/** «← Volver a [empresa anterior]». */
export function treeBackLabel(previousName: string): string {
  return `Volver a ${previousName}`;
}
