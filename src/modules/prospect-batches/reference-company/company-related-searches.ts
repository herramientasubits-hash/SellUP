/**
 * Propuesta 15-12 (secciones 7 y 9) — lo que se buscó de una empresa, como lo pintan
 * los apartados «Competidores» y «Proveedores» de la ficha y de la página, y el
 * desplegable de cada empresa en «[Proceso] por lotes». Puro: tipos y etiquetas.
 */

import type { FoundCompanyAccess } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-core';

export type CompanySearchMode = 'competitors' | 'suppliers';

export function isCompanySearchMode(value: unknown): value is CompanySearchMode {
  return value === 'competitors' || value === 'suppliers';
}

/** Una empresa encontrada por una búsqueda. */
export interface FoundCompanyRow {
  candidateId: string;
  name: string;
  countryCode: string | null;
  domain: string | null;
  statusLabel: string;
  /** Responsable: dueño de la cuenta si ya es cuenta; si no, el de la ficha de «Por revisar». */
  responsibleName: string | null;
  hubspotCompanyId: string | null;
  /** Cuenta de SellUp (su nombre abre la ficha de cuenta). */
  accountId: string | null;
  /** Sección 6 — editar y aprobar, o solo lectura. */
  access: FoundCompanyAccess;
}

/** Una búsqueda (un lote) hecha de la empresa. */
export interface CompanyRelatedSearch {
  batchId: string;
  mode: CompanySearchMode;
  createdAt: string;
  countryLabels: string[];
  createdByName: string | null;
  found: number;
  /** Proveedores viejos: sólo coincide el nombre exacto. */
  matchedByName: boolean;
  companies: FoundCompanyRow[];
}

export type CompanyRelatedSearchesResult =
  | { ok: true; searches: CompanyRelatedSearch[]; suppliersEnabled: boolean }
  | { ok: false; message: string };

/** Lo que dice la columna «Estado» de una empresa encontrada. */
export function foundCompanyStatusLabel(row: {
  status: string | null;
  converted_account_id?: string | null;
  matched_account_id?: string | null;
  matched_hubspot_company_id?: string | null;
}): string {
  if (row.status === 'converted_to_account' || row.converted_account_id) return 'Ya en SellUp';
  if (row.status === 'duplicate') return row.matched_account_id ? 'Ya en SellUp' : row.matched_hubspot_company_id ? 'Ya en HubSpot' : 'Duplicada';
  switch (row.status) {
    case 'needs_review':
      return row.matched_hubspot_company_id ? 'Por revisar · en HubSpot' : 'Por revisar';
    case 'approved':
      return 'Aprobada';
    case 'discarded':
      return 'Descartada';
    default:
      return 'En revisión';
  }
}

/** «Rumbo todavía no ha buscado competidores de esta empresa.» */
export function companySearchesEmptyMessage(mode: CompanySearchMode): string {
  return mode === 'competitors'
    ? 'Rumbo todavía no ha buscado competidores de esta empresa.'
    : 'Rumbo todavía no ha buscado proveedores de esta empresa.';
}

export function companySearchesButtonLabel(mode: CompanySearchMode): string {
  return mode === 'competitors' ? 'Buscar competidores' : 'Buscar proveedores';
}

export const COMPANY_SEARCH_TAB_LABELS: Readonly<Record<CompanySearchMode, string>> = {
  competitors: 'Competidores',
  suppliers: 'Proveedores',
};

/** Tope de búsquedas por empresa que se leen (las más nuevas). */
export const COMPANY_RELATED_SEARCHES_MAX = 30;
