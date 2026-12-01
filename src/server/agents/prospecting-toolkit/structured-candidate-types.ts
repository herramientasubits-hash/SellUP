/**
 * Structured Candidate Types — Hito 16AB.4 / 16AD.2
 *
 * Tipos para candidatos provenientes de fuentes masivas estructuradas
 * (Socrata Colombia, registros oficiales, etc.).
 *
 * No modifica ni reexporta tipos del pipeline web_ai.
 * No contiene lógica. Su única importación es de TIPOS, hacia la frontera de
 * procedencia de discovery (`structured-discovery-provenance`), que es donde
 * viven a la vez el tipo estrecho y el validador que lo hace cumplir.
 */

import type { StructuredDiscoveryProvenance } from './structured-discovery-provenance';

// ── Enums de clasificación ────────────────────────────────────

export type EmployeeCountStatus =
  | 'confirmed_100_plus'
  | 'confirmed_under_100'
  | 'unknown_requires_manual_validation'
  | 'estimated_100_plus'
  | 'estimated_under_100'
  | 'not_applicable';

export type CommercialFitStatus =
  | 'likely_fit'
  | 'needs_manual_review'
  | 'likely_not_fit'
  | 'risky_fit'
  | 'blocked'
  | 'duplicate'
  | 'customer_blocked'
  | 'recyclable_prospect';

export type HubspotMatchStatus =
  | 'no_match'
  | 'exact_match_customer'
  | 'exact_match_prospect_active'
  | 'exact_match_prospect_recyclable'
  | 'exact_match_ex_customer'
  | 'possible_match_requires_review'
  | 'hubspot_lookup_failed'
  | 'not_attempted';

export type RecyclableStatus =
  | 'not_recyclable'
  | 'recyclable'
  | 'pending_review';

export type ReviewStatus =
  | 'generated'
  | 'normalized'
  | 'needs_enrichment'
  | 'enrichment_in_progress'
  | 'enriched'
  | 'needs_manual_review'
  | 'ready_for_approval'
  | 'approved'
  | 'rejected'
  | 'blocked_customer'
  | 'blocked_duplicate'
  | 'synced_to_hubspot'
  | 'sync_failed';

export type ReviewFlag =
  | 'size_unknown'
  | 'size_confirmed'
  | 'size_estimated'
  | 'size_below_threshold'
  | 'size_estimated_below_threshold'
  | 'missing_website'
  | 'missing_linkedin'
  | 'missing_decision_maker'
  | 'no_tax_id'
  | 'inactive_company'
  | 'liquidation_signal'
  | 'possible_inactive'
  | 'missing_sector'
  | 'possible_duplicate'
  | 'hubspot_existing_customer'
  | 'hubspot_existing_prospect'
  | 'hubspot_recyclable_prospect'
  | 'source_low_confidence'
  | 'sector_match'
  | 'sector_unknown'
  | 'natural_person_risk'
  | 'pii_email_risk'
  | 'pii_phone_risk'
  | 'sector_confidence_too_low'
  | 'sector_unknown';

// ── Clasificación de fuentes estructuradas ────────────────────

export type StructuredSourceType =
  | 'structured_registry'
  | 'structured_procurement'
  | 'structured_directory'
  | 'commercial_provider'
  | 'imported'
  | 'other';

export type StructuredSourceMode =
  | 'pilot'
  | 'validation'
  | 'discovery'
  | 'enrichment'
  | 'deduplication';

// ── Traces tipados ────────────────────────────────────────────

/**
 * Trace genérico para cualquier fuente estructurada.
 * Reemplaza a SocrataSourceTrace como tipo canónico en StructuredSourceCandidateDraft.
 * Socrata Colombia es la primera implementación: sourceProvider='socrata_colombia'.
 */
export type StructuredSourceTrace = {
  sourceProvider: string;
  sourceKey: string;
  sourceType: StructuredSourceType;
  sourceMode: StructuredSourceMode;
  datasetId: string | null;
  sourceRecordId: string | null;
  queryParams: Record<string, unknown>;
  fetchedAt: string;
  connectorVersion: string;
  normalizedAt: string;
  countryCode: string;
};

/**
 * @deprecated Usar StructuredSourceTrace. Conservado para referencia de la implementación Socrata Colombia.
 */
export type SocrataSourceTrace = {
  sourceProvider: 'socrata_colombia';
  sourceKey: string;
  datasetId: string;
  sourceRecordId: string | null;
  queryParams: {
    soqlFilter?: string;
    limit?: number;
    offset?: number;
  };
  fetchedAt: string;
  connectorVersion: string;
  normalizedAt: string;
};

export type HubspotTrace = {
  lookupAttempted: boolean;
  lookupAt: string | null;
  matchStatus: HubspotMatchStatus;
  matchedCompanyId: string | null;
  matchedBy: 'nit' | 'domain' | 'name' | 'id' | null;
  /**
   * Con `matchedBy: 'domain'`: si coincidió el dominio principal de la ficha o uno
   * SECUNDARIO (`hs_additional_domains`, fichas fusionadas). Sirve para medir cuántas
   * llegan por un secundario. Ausente en trazas anteriores.
   */
  matchedDomainKind?: 'primary' | 'additional' | 'unknown';
  possibleMatches: Array<{
    hubspotId: string;
    name: string | null;
    confidence: number;
  }>;
  syncAttempted: boolean;
  syncAt: string | null;
  syncStatus: 'success' | 'failed' | 'skipped' | null;
  syncError: string | null;
  syncedByUserId: string | null;
};

export type CommercialTrace = {
  employeeCountStatus: EmployeeCountStatus;
  employeeCountSource: string | null;
  employeeCountConfidence: number | null;
  fitReasons: string[];
  reviewFlags: ReviewFlag[];
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNotes: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
};

// ── Draft conceptual (no es insert de DB) ────────────────────

/**
 * Representación conceptual de un candidato proveniente de fuente
 * estructurada. No es un insert directo a prospect_candidates.
 * Genérico: acepta cualquier fuente, país e identificador fiscal.
 * Socrata Colombia es la primera implementación concreta.
 */
export type StructuredSourceCandidateDraft = {
  // Identidad
  name: string;
  taxId: string | null;
  taxIdentifierType: string | null;
  city: string | null;
  department: string | null;
  sectorCode: string | null;
  sectorDescription: string | null;
  legalStatus: string | null;
  website: string | null;
  countryCode: string;

  // Fuente
  sourcePrimary: string;

  // Tamaño: unknown en primera pasada, salvo que la fuente oficial publique el
  // número exacto (SOURCES-FREE-LAYER-OFFICIAL-SIZE-1, capa gratuita por país).
  employeeCount: number | null;
  employeeCountStatus: EmployeeCountStatus;

  // Clasificación inicial
  commercialFitStatus: 'needs_manual_review';
  hubspotMatchStatus: 'not_attempted';
  reviewStatus: 'needs_manual_review';
  reviewFlags: ReviewFlag[];

  // Trazabilidad
  sourceTrace: StructuredSourceTrace;
  hubspotTrace: HubspotTrace;
  commercialTrace: CommercialTrace;

  /**
   * Procedencia de discovery (AGENT1-COUNTRY-SOURCE-PERSISTENCE-CONTRACT-1 § 6).
   *
   * 🔴 Tipo ESTRECHO, no `Record<string, unknown>`: sin clave índice, el
   * compilador rechaza `{ raw_payload: … }` en cualquier caller tipado. Y como
   * un caller puede no estar tipado —o mentir con un `as`—, el writer vuelve a
   * VALIDAR este valor en tiempo de ejecución justo antes del INSERT
   * (`sanitizeStructuredDiscoveryProvenance`). El tipo documenta la intención;
   * el validador es lo que la hace cumplir.
   *
   * Ausente para callers que no la usan (Socrata, DENUE, etc.).
   */
  discoveryProvenance?: StructuredDiscoveryProvenance;
};
