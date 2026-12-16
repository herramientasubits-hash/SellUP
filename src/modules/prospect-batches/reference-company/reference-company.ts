/**
 * Propuesta 15-12 (sección 8) — lo encontrado se añade a la empresa en SellUp.
 *
 * Toda búsqueda que parte de una empresa (Árbol, Competidores, Proveedores; para una
 * o por lotes) guarda en su lote a qué empresa pertenece:
 * `prospect_batches.metadata.reference_company`. La empresa muestra lo que se buscó de
 * ella si coincide CUALQUIERA de esos datos (cuenta, ficha de «Por revisar», Company ID
 * o dominio), así también salen las búsquedas hechas por otra persona, por nombre o por
 * web, o antes de que la empresa entrara a SellUp.
 *
 * Puro: sin red ni base.
 */

export const REFERENCE_COMPANY_METADATA_KEY = 'reference_company';
/** El grupo «[Proceso] por lotes» del que salió el lote. */
export const BULK_PARENT_METADATA_KEY = 'bulk_parent_id';
/** La fila del grupo que dejó este lote (posición, lo escrito, proceso…). */
export const BULK_ITEM_METADATA_KEY = 'bulk_item';

export interface BatchReferenceCompany {
  name: string;
  account_id: string | null;
  candidate_id: string | null;
  hubspot_company_id: string | null;
  domains: string[];
  aliases: string[];
}

/** Lo que sabe quien lanza la búsqueda de la empresa de referencia. */
export interface ReferenceCompanyInput {
  name: string;
  domain?: string | null;
  domains?: readonly string[];
  accountId?: string | null;
  candidateId?: string | null;
  hubspotCompanyId?: string | null;
  aliases?: readonly string[];
}

const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `https://www.Bimbo.com/mx` → `bimbo.com`; lo que no parece un dominio → null. */
export function normalizeReferenceCompanyDomain(value: string | null | undefined): string | null {
  if (!value) return null;
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .split(/[/?#]/)[0]
    .replace(/:\d+$/, '')
    .replace(/^www\./, '');
  return host && host.length <= 253 && DOMAIN_PATTERN.test(host) ? host : null;
}

/** Nombre normalizado para comparar (Proveedores viejos sólo guardan el nombre). */
export function normalizeReferenceCompanyName(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

export function hubspotIdOrNull(value: unknown): string | null {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length > 0 && digits.length <= 20 ? digits : null;
}

/** Lee la referencia guardada en un lote; `null` si no hay o está mal formada. */
export function readBatchReferenceCompany(metadata: unknown): BatchReferenceCompany | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const raw = (metadata as Record<string, unknown>)[REFERENCE_COMPANY_METADATA_KEY];
  if (!raw || typeof raw !== 'object') return null;
  const block = raw as Record<string, unknown>;
  const name = typeof block.name === 'string' ? block.name : '';
  const list = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
  return {
    name,
    account_id: isUuid(block.account_id) ? block.account_id : null,
    candidate_id: isUuid(block.candidate_id) ? block.candidate_id : null,
    hubspot_company_id: hubspotIdOrNull(block.hubspot_company_id),
    domains: list(block.domains).map((d) => normalizeReferenceCompanyDomain(d)).filter((d): d is string => !!d),
    aliases: list(block.aliases),
  };
}

/** La empresa de la que se buscó, de lo que dejó cada forma de búsqueda (lotes viejos incluidos). */
export interface BatchReferenceSignals {
  accountIds: string[];
  candidateIds: string[];
  hubspotIds: string[];
  domains: string[];
  /** Sólo nombre (Proveedores viejos): se enlaza con la marca «buscada por nombre». */
  nameOnly: string | null;
}

export function readBatchReferenceSignals(metadata: unknown): BatchReferenceSignals {
  const out: BatchReferenceSignals = { accountIds: [], candidateIds: [], hubspotIds: [], domains: [], nameOnly: null };
  if (!metadata || typeof metadata !== 'object') return out;
  const meta = metadata as Record<string, unknown>;
  const reference = readBatchReferenceCompany(meta);
  if (reference) {
    if (reference.account_id) out.accountIds.push(reference.account_id);
    if (reference.candidate_id) out.candidateIds.push(reference.candidate_id);
    if (reference.hubspot_company_id) out.hubspotIds.push(reference.hubspot_company_id);
    out.domains.push(...reference.domains);
  }
  const competitor = meta.competitor_search;
  if (competitor && typeof competitor === 'object') {
    const ref = (competitor as Record<string, unknown>).reference;
    if (ref && typeof ref === 'object') {
      const r = ref as Record<string, unknown>;
      const accountId = r.accountId ?? r.account_id;
      if (isUuid(accountId)) out.accountIds.push(accountId);
      const domain = normalizeReferenceCompanyDomain(typeof r.domain === 'string' ? r.domain : null);
      if (domain) out.domains.push(domain);
    }
  }
  const supplier = meta.supplier_search;
  if (!reference && supplier && typeof supplier === 'object') {
    const name = (supplier as Record<string, unknown>).reference_company_name;
    if (typeof name === 'string' && name.trim()) out.nameOnly = name.trim();
  }
  out.accountIds = [...new Set(out.accountIds)];
  out.domains = [...new Set(out.domains)];
  return out;
}

/** La empresa que mira (cuenta o ficha de «Por revisar»), con lo que la identifica. */
export interface ViewedCompanyIdentity {
  accountId: string | null;
  candidateIds: string[];
  hubspotCompanyId: string | null;
  domains: string[];
  name: string | null;
}

export type ReferenceMatch = 'linked' | 'by_name' | null;

/** ¿Este lote se buscó de esta empresa? `by_name` = sólo coincide el nombre exacto (Proveedores viejos). */
export function matchBatchToCompany(signals: BatchReferenceSignals, company: ViewedCompanyIdentity): ReferenceMatch {
  if (company.accountId && signals.accountIds.includes(company.accountId)) return 'linked';
  if (company.candidateIds.some((id) => signals.candidateIds.includes(id))) return 'linked';
  if (company.hubspotCompanyId && signals.hubspotIds.includes(company.hubspotCompanyId)) return 'linked';
  if (company.domains.some((domain) => signals.domains.includes(domain))) return 'linked';
  if (signals.nameOnly && company.name) {
    const left = normalizeReferenceCompanyName(signals.nameOnly);
    if (left && left === normalizeReferenceCompanyName(company.name)) return 'by_name';
  }
  return null;
}

/** Arma el bloque a guardar con lo que se resolvió. */
export function buildBatchReferenceCompany(input: ReferenceCompanyInput & { resolvedAccountId?: string | null; resolvedCandidateId?: string | null; resolvedHubSpotId?: string | null; extraDomains?: readonly string[] }): BatchReferenceCompany {
  const domains = [input.domain, ...(input.domains ?? []), ...(input.extraDomains ?? [])]
    .map((domain) => normalizeReferenceCompanyDomain(domain))
    .filter((domain): domain is string => !!domain);
  const aliases = [...new Set((input.aliases ?? []).map((alias) => alias.trim()).filter((alias) => alias && alias !== input.name))].slice(0, 5);
  return {
    name: input.name.trim(),
    account_id: input.resolvedAccountId ?? (isUuid(input.accountId) ? input.accountId : null),
    candidate_id: input.resolvedCandidateId ?? (isUuid(input.candidateId) ? input.candidateId : null),
    hubspot_company_id: input.resolvedHubSpotId ?? hubspotIdOrNull(input.hubspotCompanyId),
    domains: [...new Set(domains)].slice(0, 10),
    aliases,
  };
}
