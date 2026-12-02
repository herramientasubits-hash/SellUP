// «Posibles contactos con otros dominios» (propuesta 01-12, sección 6).
//
// Lusha ya trajo (y la búsqueda ya cobró) a personas con un dominio que no está en la ficha de la
// empresa y que cumplen el perfil (cargo, área y rango). Se guardan SIN revelar con el estado
// `other_domain_pending` y se muestran en la pestaña Contactos de la empresa, como última sección,
// debajo de «Contactos en HubSpot», agrupadas por dominio. NO aparecen en «Por revisar».
//
// Desde su ficha: «Abrir LinkedIn» (0 créditos), «Buscar correo» (revela con el ID de Lusha; si
// encuentra, pasa a «Por revisar»), «Aprobar» (directo, con el revelado posterior de siempre) y
// «Descartar» (sólo para esta empresa).
//
// Puro: sin red ni base de datos.

import type { ContactCandidateStatus } from './types';

export const OTHER_DOMAIN_PENDING_STATUS = 'other_domain_pending' as const satisfies ContactCandidateStatus;

export const ACCOUNT_OTHER_DOMAIN_LIMIT = 200;

export const OTHER_DOMAIN_COPY = {
  title: 'Posibles contactos con otros dominios',
  hint: 'Lusha los encontró con un dominio que no está en la ficha de la empresa. Los que no tienen correo no han gastado nada: revísalos y decide.',
  loading: 'Leyendo los posibles contactos con otros dominios…',
  errorTitle: 'No pudimos leer los posibles contactos con otros dominios',
  emptyTitle: 'No hay posibles contactos con otros dominios',
  groupLabel: (domain: string, company: string | null, count: number) =>
    `${domain}${company ? ` (${company}, según Lusha)` : ''} — ${count} ${count === 1 ? 'persona' : 'personas'}`,
  notice: (domain: string | null, company: string | null) =>
    `Encontrado por Lusha en ${domain ?? 'otro dominio'}${company ? ` (${company})` : ''}. Este dominio no está en la ficha de la empresa.`,
  /** Pedido B (LinkedIn) con correo de otra empresa (QA 02-12). */
  noticeEmailOtherCompany: (domain: string | null, linkedinCompany: string | null) =>
    `Encontrado por la página de LinkedIn${linkedinCompany ? ` de ${linkedinCompany}` : ' de la empresa'}, pero su correo es de ${domain ?? 'otro dominio'}: puede que ya no trabaje aquí. Revisa su LinkedIn antes de aprobarlo.`,
  emailNotSearched: 'Correo: no buscado todavía',
  lushaHasEmail: 'Lusha tiene correo disponible',
  emailNotFound: (day: string | null) => `Correo no encontrado${day ? ` (${day})` : ''}`,
  openLinkedin: 'Abrir LinkedIn',
  searchEmail: 'Buscar correo',
  approve: 'Aprobar',
  discard: 'Descartar',
  searchedFound: 'Encontramos el correo: el contacto pasó a «Por revisar».',
  searchedNotFound: 'Lusha no encontró el correo. Puedes aprobarlo igual o descartarlo.',
  approved: (name: string) => `${name} quedó como contacto aprobado`,
  discarded: 'Descartado para esta empresa: no volverá a salir en sus búsquedas.',
  recoveredNotice: (company: string | null, day: string | null) =>
    `Esta persona fue descartada antes en ${company ?? 'otra empresa'}${day ? ` (${day})` : ''}. Se recuperaron sus datos y se actualizaron con la búsqueda de hoy.`,
  previousEmail: (company: string | null, email: string) => `Correo anterior en ${company ?? 'otra empresa'}: ${email}`,
} as const;

export interface OtherDomainInfo {
  domain: string | null;
  lushaCompanyName: string | null;
  foundAt: string | null;
  /** «Buscar correo» ya corrió y no encontró nada. */
  emailNotFoundAt: string | null;
  /** Lusha dice que tiene correo para revelar. */
  lushaHasEmail: boolean;
  /** Pedido B (LinkedIn): el correo ya revelado es de otra empresa. */
  emailFromOtherCompany: boolean;
  /** Empresa de la página de LinkedIn por la que llegó (pedido B). */
  linkedinCompanyName: string | null;
}

export interface RecoveredFromInfo {
  candidateId: string | null;
  accountName: string | null;
  discardedAt: string | null;
  recoveredFields: string[];
  previousEmailSecondary: string | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** ¿El candidato vino de «Posibles contactos con otros dominios»? */
export function isOtherDomainCandidateMetadata(metadata: unknown): boolean {
  return record(record(metadata)?.other_domain) !== null;
}

/**
 * «Revelar correo» / «Buscar correo» también para candidatos que no son de HubSpot cuando vienen
 * de «Posibles contactos con otros dominios» o fueron recuperados de otra empresa (6.6).
 */
export function allowsAnySourceIdentityCompletion(metadata: unknown): boolean {
  const meta = record(metadata);
  return record(meta?.other_domain) !== null || record(meta?.recovered_from) !== null;
}

export function readOtherDomainInfo(metadata: unknown): OtherDomainInfo | null {
  const meta = record(metadata);
  const block = record(meta?.other_domain);
  if (!block) return null;
  const search = record(block.email_search);
  return {
    domain: str(block.domain),
    lushaCompanyName: str(block.lusha_company_name),
    foundAt: str(block.found_at),
    emailNotFoundAt: search && search.status === 'not_found' ? str(search.at) : null,
    lushaHasEmail: meta?.has_work_email === true || meta?.can_reveal_email === true,
    emailFromOtherCompany: block.reason === 'linkedin_fallback_email_other_company',
    linkedinCompanyName: str(block.linkedin_company_name),
  };
}

export function readRecoveredFrom(metadata: unknown): RecoveredFromInfo | null {
  const block = record(record(metadata)?.recovered_from);
  if (!block) return null;
  return {
    candidateId: str(block.candidate_id),
    accountName: str(block.account_name),
    discardedAt: str(block.discarded_at),
    recoveredFields: Array.isArray(block.recovered_fields)
      ? (block.recovered_fields as unknown[]).filter((f): f is string => typeof f === 'string')
      : [],
    previousEmailSecondary: str(block.previous_email_secondary),
  };
}

/** Metadata tras un «Buscar correo» sin resultado: queda en el apartado con la marca y la fecha. */
export function markOtherDomainEmailNotFound(metadata: unknown, nowIso: string): Record<string, unknown> {
  const meta = { ...(record(metadata) ?? {}) };
  const block = { ...(record(meta.other_domain) ?? {}) };
  block.email_search = { status: 'not_found', at: nowIso };
  meta.other_domain = block;
  return meta;
}

export interface OtherDomainCandidateLike {
  id: string;
  status: ContactCandidateStatus;
  account_id?: string | null;
  created_at?: string | null;
  enrichment_metadata?: Record<string, unknown> | null;
}

/** Sólo `other_domain_pending` de esta empresa, sin repetidos, el más reciente primero. */
export function selectAccountOtherDomainCandidates<T extends OtherDomainCandidateLike>(
  candidates: readonly T[],
  accountId: string,
  limit: number = ACCOUNT_OTHER_DOMAIN_LIMIT,
): T[] {
  const target = accountId.trim();
  const seen = new Set<string>();
  const kept: T[] = [];
  for (const candidate of candidates) {
    if (!candidate?.id || seen.has(candidate.id)) continue;
    if (candidate.status !== OTHER_DOMAIN_PENDING_STATUS) continue;
    if ((candidate.account_id ?? '').trim() !== target) continue;
    seen.add(candidate.id);
    kept.push(candidate);
  }
  kept.sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  return kept.slice(0, Math.max(0, limit));
}

export interface OtherDomainGroup<T> {
  domain: string;
  lushaCompanyName: string | null;
  candidates: T[];
}

/** Agrupados por dominio (según Lusha): el de más personas primero; empate, alfabético. */
export function groupOtherDomainCandidatesByDomain<T extends OtherDomainCandidateLike>(candidates: readonly T[]): OtherDomainGroup<T>[] {
  const groups = new Map<string, OtherDomainGroup<T>>();
  for (const candidate of candidates) {
    const info = readOtherDomainInfo(candidate.enrichment_metadata);
    const domain = info?.domain ?? 'dominio desconocido';
    const group = groups.get(domain) ?? { domain, lushaCompanyName: info?.lushaCompanyName ?? null, candidates: [] };
    if (!group.lushaCompanyName && info?.lushaCompanyName) group.lushaCompanyName = info.lushaCompanyName;
    group.candidates.push(candidate);
    groups.set(domain, group);
  }
  return [...groups.values()].sort((a, b) => b.candidates.length - a.candidates.length || a.domain.localeCompare(b.domain));
}

/**
 * Resultado de «Buscar correo»:
 *  - `found`: hay correo → el candidato pasa a «Por revisar»;
 *  - `not_found`: sin correo → vuelve al apartado con la marca «Correo no encontrado»;
 *  - `failed`: error (no se cambia la marca).
 */
export type OtherDomainEmailSearchOutcome = 'found' | 'not_found' | 'failed';

export function classifyOtherDomainEmailSearch(input: {
  ok: boolean;
  status?: string | null;
  emailAvailable?: boolean;
}): OtherDomainEmailSearchOutcome {
  if (input.emailAvailable) return 'found';
  if (input.ok || input.status === 'not_found' || input.status === 'no_match' || input.status === 'nothing_found') return 'not_found';
  return 'failed';
}

// ── Contratos de las acciones del servidor (`actions.ts`) ─────────────────────

export type AccountOtherDomainCandidatesResult<T = unknown> =
  | { status: 'ok'; candidates: T[] }
  | { status: 'error' };

export interface OtherDomainEmailSearchResult {
  ok: boolean;
  outcome: OtherDomainEmailSearchOutcome;
  message: string;
}
