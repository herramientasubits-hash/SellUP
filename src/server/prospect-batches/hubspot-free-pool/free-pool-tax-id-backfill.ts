/**
 * Corrección 14-12 — número fiscal oficial de las empresas de la bolsa libre de
 * HubSpot que ya estaban guardadas «Por revisar» sin él (antes del #995 la bolsa
 * libre nunca lo buscaba). Lógica pura: qué se escribe en una fila a partir de lo
 * que devolvió la búsqueda oficial. El script `scripts/agent1/backfill-free-pool-
 * official-tax-id.ts` la usa; aquí no hay base de datos.
 *
 * Reglas:
 * - Sólo una identidad FUERTE con número fiscal se escribe; lo demás queda igual.
 * - Nunca pisa un número fiscal, razón social o estado legal que ya existan.
 * - Conserva todo el `metadata` y deja la marca de la corrección.
 */

export const FREE_POOL_TAX_ID_BACKFILL_KEY = 'official_tax_id_backfill_2026_12_14';

export interface FreePoolTaxIdRow {
  id: string;
  tax_identifier: string | null;
  legal_name: string | null;
  legal_status: string | null;
  metadata: Record<string, unknown> | null;
}

export interface OfficialIdentityResult {
  strongIdentityAvailable: boolean;
  typedColumns: {
    tax_identifier: string | null;
    tax_identifier_type: string | null;
    legal_name: string | null;
    legal_status: string | null;
  };
  officialSourceMetadata: unknown;
}

export interface FreePoolTaxIdPatch {
  tax_identifier: string;
  tax_identifier_type: string | null;
  legal_name?: string;
  legal_status?: string;
  metadata: Record<string, unknown>;
}

export type FreePoolTaxIdDecision =
  | { kind: 'write'; patch: FreePoolTaxIdPatch }
  | { kind: 'skip'; reason: 'already_has_tax_id' | 'no_identity' | 'not_strong' };

export function decideFreePoolTaxIdPatch(
  row: FreePoolTaxIdRow,
  identity: OfficialIdentityResult | null | undefined,
  nowIso: string,
): FreePoolTaxIdDecision {
  if (row.tax_identifier) return { kind: 'skip', reason: 'already_has_tax_id' };
  if (!identity) return { kind: 'skip', reason: 'no_identity' };
  const taxId = identity.typedColumns.tax_identifier;
  if (!identity.strongIdentityAvailable || !taxId) return { kind: 'skip', reason: 'not_strong' };

  const legalName = identity.typedColumns.legal_name;
  const legalStatus = identity.typedColumns.legal_status;
  return {
    kind: 'write',
    patch: {
      tax_identifier: taxId,
      tax_identifier_type: identity.typedColumns.tax_identifier_type,
      ...(!row.legal_name && legalName ? { legal_name: legalName } : {}),
      ...(!row.legal_status && legalStatus ? { legal_status: legalStatus } : {}),
      metadata: {
        ...(row.metadata ?? {}),
        official_source_enrichment: identity.officialSourceMetadata,
        [FREE_POOL_TAX_ID_BACKFILL_KEY]: { at: nowIso, tax_identifier: taxId },
      },
    },
  };
}
