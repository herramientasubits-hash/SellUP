// ============================================================
// Propuesta 09-12 — más columnas en «Descartadas». Los datos de empresa de una
// fila descartada salen de dos lados:
//   · si la fila tiene candidato (`prospect_candidates`), de su ficha;
//   · si es una disposición del pipeline que nunca llegó a candidato, de su
//     `evidence`, cuando la trae (si no, «—»).
// Puro, sin lecturas: lo usa `queries.ts` y se prueba solo. Nada de HubSpot:
// el Company ID es el que SellUp ya guardó.
// ============================================================

import type { DiscardedProspectCompany } from './types';

export const EMPTY_DISCARDED_COMPANY: DiscardedProspectCompany = {
  website: null,
  city: null,
  region: null,
  companySize: null,
  employeeCount: null,
  linkedinUrl: null,
  taxIdentifier: null,
  taxIdentifierType: null,
  hubspotCompanyId: null,
};

const HUBSPOT_COMPANY_ID_RE = /^\d{1,20}$/;

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim();
  return clean.length > 0 ? clean : null;
}

function count(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.replace(/[^\d]/g, '')) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

function hubspotId(...values: unknown[]): string | null {
  for (const value of values) {
    const id = value === null || value === undefined ? '' : String(value).trim();
    if (HUBSPOT_COMPANY_ID_RE.test(id)) return id;
  }
  return null;
}

/** El LinkedIn de la empresa en la metadata de la ficha (los caminos que ya usa la ficha). */
function linkedinFromMetadata(metadata: Record<string, unknown> | null | undefined): string | null {
  if (!metadata) return null;
  const enrichment = (metadata.enrichment ?? null) as Record<string, unknown> | null;
  const web = (enrichment?.web ?? null) as Record<string, unknown> | null;
  const company = (web?.linkedin_company ?? null) as Record<string, unknown> | null;
  return (
    text(metadata.linkedin_url) ??
    text(company?.url) ??
    text(enrichment?.linkedin_url) ??
    text(((metadata.linkedin_enrichment ?? null) as Record<string, unknown> | null)?.company_url) ??
    null
  );
}

/** Una ficha de `prospect_candidates` (la fila completa o lo que se haya leído de ella). */
export interface DiscardedCandidateCompanyRow {
  website?: string | null;
  city?: string | null;
  region?: string | null;
  company_size?: string | null;
  employee_count?: number | null;
  linkedin_url?: string | null;
  tax_identifier?: string | null;
  tax_identifier_type?: string | null;
  matched_hubspot_company_id?: string | null;
  account_hubspot_company_id?: string | null;
  metadata?: Record<string, unknown> | null;
}

export function companyFromCandidateRow(row: DiscardedCandidateCompanyRow): DiscardedProspectCompany {
  return {
    website: text(row.website),
    city: text(row.city),
    region: text(row.region),
    companySize: text(row.company_size),
    employeeCount: count(row.employee_count),
    linkedinUrl: text(row.linkedin_url) ?? linkedinFromMetadata(row.metadata),
    taxIdentifier: text(row.tax_identifier),
    taxIdentifierType: text(row.tax_identifier_type),
    hubspotCompanyId: hubspotId(row.matched_hubspot_company_id, row.account_hubspot_company_id),
  };
}

/**
 * Lo que una disposición sin candidato trae en su `evidence`. Sólo lo que está; lo demás,
 * `null` (la celda pinta «—»). Nunca se deduce nada.
 */
export function companyFromEvidence(evidence: Record<string, unknown> | null | undefined): DiscardedProspectCompany {
  if (!evidence || typeof evidence !== 'object') return EMPTY_DISCARDED_COMPANY;
  return {
    website: text(evidence.website) ?? text(evidence.website_url) ?? text(evidence.official_website),
    city: text(evidence.city),
    region: text(evidence.region) ?? text(evidence.state),
    companySize: text(evidence.company_size) ?? text(evidence.size_range),
    employeeCount: count(evidence.employee_count) ?? count(evidence.estimated_num_employees),
    linkedinUrl: text(evidence.linkedin_url) ?? text(evidence.company_linkedin_url),
    taxIdentifier: text(evidence.tax_identifier) ?? text(evidence.tax_id),
    taxIdentifierType: text(evidence.tax_identifier_type),
    hubspotCompanyId: hubspotId(evidence.matched_hubspot_company_id, evidence.hubspot_company_id),
  };
}

/** Primero la ficha; lo que la ficha no tenga, de la evidencia. */
export function mergeDiscardedCompany(
  primary: DiscardedProspectCompany,
  fallback: DiscardedProspectCompany,
): DiscardedProspectCompany {
  const out = { ...primary };
  for (const key of Object.keys(out) as Array<keyof DiscardedProspectCompany>) {
    if (out[key] === null || out[key] === undefined) (out as Record<string, unknown>)[key] = fallback[key];
  }
  return out;
}
