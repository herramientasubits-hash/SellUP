/**
 * Feedback 04-12 — la ficha de una descartada «más robusta, tipo Por revisar»: además del
 * motivo, los datos completos de la empresa y su vínculo con HubSpot (para ver actividad,
 * duplicado, enlace…). Núcleo puro: arma lo que la ficha muestra desde la fila ya leída.
 */

export interface DiscardedProspectExtras {
  legalName: string | null;
  website: string | null;
  city: string | null;
  companySize: string | null;
  employeeCount: number | null;
  taxIdentifier: string | null;
  linkedinUrl: string | null;
  description: string | null;
  /** «Ya existe en HubSpot»: la empresa de HubSpot con la que choca (o la que se le asoció). */
  hubspotCompanyId: string | null;
  /** «Ya existe en SellUp»: la empresa de SellUp con la que choca. */
  matchedAccountId: string | null;
  /** Enlaces de evidencia (fuente del descarte, registros públicos…). */
  evidenceUrls: string[];
}

export type DiscardedProspectDetailResponse =
  | { status: 'ok'; extras: DiscardedProspectExtras }
  | { status: 'not_found' };

type Row = Record<string, unknown>;

const HUBSPOT_ID_KEYS = new Set(['matched_hubspot_company_id', 'hubspot_company_id', 'hubspotCompanyId', 'matchedHubspotCompanyId']);
const MAX_DEPTH = 5;
const MAX_URLS = 6;

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function isRecord(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hubspotIdOf(value: unknown): string | null {
  const raw = typeof value === 'number' ? String(value) : text(value);
  return raw && /^\d{1,20}$/.test(raw) ? raw : null;
}

/** El primer ID de empresa de HubSpot que aparezca en la evidencia (búsqueda acotada). */
export function findHubSpotCompanyId(value: unknown, depth = 0): string | null {
  if (depth > MAX_DEPTH) return null;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findHubSpotCompanyId(entry, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (!isRecord(value)) return null;
  for (const [key, entry] of Object.entries(value)) {
    if (HUBSPOT_ID_KEYS.has(key)) {
      const id = hubspotIdOf(entry);
      if (id) return id;
    }
  }
  for (const entry of Object.values(value)) {
    if (typeof entry === 'object' && entry !== null) {
      const found = findHubSpotCompanyId(entry, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

/** Enlaces https de la evidencia (sin repetir, pocos). */
export function collectEvidenceUrls(value: unknown, into: Set<string> = new Set(), depth = 0): string[] {
  if (depth > MAX_DEPTH || into.size >= MAX_URLS) return [...into];
  if (typeof value === 'string') {
    if (/^https:\/\/[^\s]+$/i.test(value.trim())) into.add(value.trim());
    return [...into];
  }
  const entries = Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : [];
  for (const entry of entries) {
    if (into.size >= MAX_URLS) break;
    collectEvidenceUrls(entry, into, depth + 1);
  }
  return [...into];
}

function candidateDescription(metadata: unknown): string | null {
  if (!isRecord(metadata) || !isRecord(metadata.enrichment)) return null;
  const enrichment = metadata.enrichment;
  const web = isRecord(enrichment.web) ? enrichment.web : null;
  const publicDesc = web && isRecord(web.public_description) ? web.public_description : null;
  const aiEval = isRecord(enrichment.ai_evaluation) ? enrichment.ai_evaluation : null;
  return (
    text(publicDesc?.text) ??
    text(enrichment.description) ??
    text(enrichment.public_description) ??
    text(aiEval?.description) ??
    null
  );
}

/** Lo extra de una descartada: de su fila de candidata (si existe) y de la evidencia. */
export function buildDiscardedProspectExtras(input: { candidate: Row | null; evidence: unknown }): DiscardedProspectExtras {
  const c = input.candidate ?? {};
  const employees = typeof c.employee_count === 'number' && c.employee_count > 0 ? c.employee_count : null;
  return {
    legalName: text(c.legal_name),
    website: text(c.website),
    city: text(c.city),
    companySize: text(c.company_size),
    employeeCount: employees,
    taxIdentifier: text(c.tax_identifier),
    linkedinUrl: text(c.linkedin_url),
    description: candidateDescription(c.metadata),
    hubspotCompanyId: hubspotIdOf(c.matched_hubspot_company_id) ?? findHubSpotCompanyId(input.evidence) ?? findHubSpotCompanyId(c.metadata),
    matchedAccountId: text(c.matched_account_id),
    evidenceUrls: collectEvidenceUrls(input.evidence),
  };
}
