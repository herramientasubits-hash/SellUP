// Ficha de empresa — completar los datos que mejoran la búsqueda (propuesta 02-12, núcleo puro).
//
// «Editar empresa» ahora también edita el LinkedIn y los otros dominios, y lo que el usuario
// cambia a mano viaja a HubSpot al guardar. Aquí se decide, sin red ni Supabase:
//   · quién puede editar (alcance comercial, sólo por responsable);
//   · cómo se normalizan los dominios y el LinkedIn que escribe el usuario;
//   · qué propiedades se escriben en HubSpot y cuáles se quedan sólo en SellUp.
//
// Reglas de HubSpot (decisiones de Bryan, 02-12):
//   · Empleados: sólo si `numberofemployees` está vacío; viaja el tope del rango elegido.
//   · Industria y país: sólo si están vacíos allá.
//   · LinkedIn: se escribe siempre (si ya había otro, el formulario avisa antes de guardar).
//   · Otros dominios: se suman al final de `hs_additional_domains`, sin repetir. Nunca se borran.

import { isGenericEmailDomain } from '@/server/agents/contact-enrichment-toolkit/company-consistency-checker';
import { normalizeHubSpotSearchDomain } from '@/server/integrations/hubspot-company-domains';
import { parseCompanyPageUrl } from '@/modules/contact-enrichment/company-page-url';

// ── Quién puede editar ──────────────────────────────────────

/**
 * ¿Puede editar la ficha? `scopeIds` es el alcance comercial de quien pide
 * (`null` = admin o alcance apagado: todo). Admin: todas. Líder/manager: las que tienen como
 * responsable él o su gente. BD, Growth y cualquier otro rol: sólo las propias.
 * Sólo cuenta el RESPONSABLE (no quien la creó): editar escribe en HubSpot.
 */
export function canEditAccountProfile(scopeIds: readonly string[] | null, ownerId: string | null | undefined): boolean {
  if (scopeIds === null) return true;
  return typeof ownerId === 'string' && ownerId.length > 0 && scopeIds.includes(ownerId);
}

export const ACCOUNT_EDIT_FORBIDDEN_MESSAGE =
  'Solo puede editar esta empresa su responsable, su líder o un administrador.';

// ── Campos que se pueden enfocar desde la ficha ─────────────

export const ACCOUNT_EDIT_FOCUS_FIELDS = [
  'website',
  'linkedin',
  'additional_domains',
  'industry',
  'company_size',
  'country',
  'tax_identifier',
] as const;
export type AccountEditFocusField = (typeof ACCOUNT_EDIT_FOCUS_FIELDS)[number];

export function isAccountEditFocusField(value: unknown): value is AccountEditFocusField {
  return typeof value === 'string' && (ACCOUNT_EDIT_FOCUS_FIELDS as readonly string[]).includes(value);
}

// ── LinkedIn ────────────────────────────────────────────────

export type LinkedInInputResult =
  | { ok: true; url: string | null }
  | { ok: false; error: string };

export const LINKEDIN_INVALID_MESSAGE =
  'El LinkedIn debe ser la página de la empresa (linkedin.com/company/…).';

/** Vacío → `null`. Si no, debe ser `linkedin.com/company/…` (se guarda el enlace canónico). */
export function normalizeLinkedInCompanyInput(value: string | null | undefined): LinkedInInputResult {
  const raw = (value ?? '').trim();
  if (!raw) return { ok: true, url: null };
  const parsed = parseCompanyPageUrl(raw);
  if (!parsed?.linkedinCompanyUrl || !/\/company\//.test(parsed.linkedinCompanyUrl)) {
    return { ok: false, error: LINKEDIN_INVALID_MESSAGE };
  }
  return { ok: true, url: parsed.linkedinCompanyUrl };
}

/** «https://www.linkedin.com/company/acme/» y «linkedin.com/company/acme» son la misma página. */
export function sameLinkedInCompany(a: string | null | undefined, b: string | null | undefined): boolean {
  const key = (value: string | null | undefined) => {
    const parsed = normalizeLinkedInCompanyInput(value);
    return parsed.ok && parsed.url ? parsed.url.toLowerCase() : null;
  };
  const left = key(a);
  return left !== null && left === key(b);
}

// ── Otros dominios ──────────────────────────────────────────

export type DomainRejectReason = 'invalid' | 'generic' | 'primary' | 'duplicate';

export interface AdditionalDomainsInput {
  /** Dominios válidos, normalizados, en el orden en que se escribieron. */
  domains: string[];
  rejected: Array<{ value: string; reason: DomainRejectReason }>;
}

/**
 * Normaliza lo que escribió el usuario: sin protocolo ni `www`, en minúscula. Rechaza lo que
 * no es un dominio, los correos genéricos (gmail, hotmail…), el dominio principal y los repetidos.
 */
export function normalizeAdditionalDomainsInput(
  values: readonly string[],
  primaryDomain: string | null | undefined,
): AdditionalDomainsInput {
  const primary = normalizeHubSpotSearchDomain(primaryDomain);
  const domains: string[] = [];
  const rejected: AdditionalDomainsInput['rejected'] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const domain = normalizeHubSpotSearchDomain(trimmed);
    if (!domain || !/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(domain)) {
      rejected.push({ value: trimmed, reason: 'invalid' });
    } else if (isGenericEmailDomain(domain)) {
      rejected.push({ value: trimmed, reason: 'generic' });
    } else if (domain === primary) {
      rejected.push({ value: trimmed, reason: 'primary' });
    } else if (domains.includes(domain)) {
      rejected.push({ value: trimmed, reason: 'duplicate' });
    } else {
      domains.push(domain);
    }
  }
  return { domains, rejected };
}

export function describeDomainReject(value: string, reason: DomainRejectReason): string {
  switch (reason) {
    case 'generic':
      return `${value} es un correo genérico, no el dominio de la empresa.`;
    case 'primary':
      return `${value} ya es el sitio web principal.`;
    case 'duplicate':
      return `${value} está repetido.`;
    default:
      return `${value} no es un dominio válido.`;
  }
}

/**
 * Lista final de SellUp: los que ya tenía (nunca se quitan desde aquí: borrar queda como
 * decisión a futuro) y los nuevos al final, sin repetir.
 */
export function mergeAccountAdditionalDomains(existing: readonly string[] | null | undefined, added: readonly string[]): string[] {
  const out = [...(existing ?? [])];
  for (const d of added) if (!out.includes(d)) out.push(d);
  return out;
}

/** Los que de verdad son nuevos para la empresa (no estaban en SellUp). */
export function newAdditionalDomains(existing: readonly string[] | null | undefined, wanted: readonly string[]): string[] {
  const known = new Set((existing ?? []).map((d) => normalizeHubSpotSearchDomain(d)).filter(Boolean));
  return wanted.filter((d) => !known.has(d));
}

/** `hs_additional_domains` con los nuevos al final, separados por `;`, sin repetir. */
export function appendHubSpotAdditionalDomains(current: string | null | undefined, added: readonly string[]): string {
  const parts = (current ?? '')
    .split(/[;,]/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const known = new Set(parts.map((p) => normalizeHubSpotSearchDomain(p)).filter(Boolean));
  for (const d of added) {
    if (!known.has(d)) {
      parts.push(d);
      known.add(d);
    }
  }
  return parts.join(';');
}

// ── Empleados ───────────────────────────────────────────────

/**
 * Número que viaja a `numberofemployees`: el TOPE del rango elegido en SellUp
 * («51-200 empleados» → 200). «5,001+» no tiene tope: viaja 5001. Un número suelto (lo que
 * trae HubSpot, «120») viaja tal cual. Otra cosa → `null` (no se escribe).
 */
export function employeesForHubSpot(companySize: string | null | undefined): string | null {
  const raw = (companySize ?? '').trim();
  if (!raw) return null;
  const numbers = (raw.match(/\d[\d.,]*/g) ?? [])
    .map((n) => Number(n.replace(/[.,]/g, '')))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (numbers.length === 0) return null;
  return String(Math.max(...numbers));
}

// ── Qué se escribe en HubSpot ───────────────────────────────

/** Datos de la ficha que el usuario puede cambiar y que viajan a HubSpot. */
export type HubSpotSyncedField = 'company_size' | 'industry' | 'country' | 'linkedin' | 'additional_domains';

export const HUBSPOT_PROFILE_EDIT_PROPERTIES = [
  'numberofemployees',
  'industriaespecifica',
  'pais',
  'country',
  'linkedin_company_page',
  'hs_additional_domains',
] as const;

export type HubSpotProfileEditProperties = Partial<
  Record<(typeof HUBSPOT_PROFILE_EDIT_PROPERTIES)[number], string | null>
>;

export interface HubSpotProfileEditInput {
  /** Lo que tiene HubSpot AHORA (se lee justo antes de escribir). */
  current: HubSpotProfileEditProperties;
  /** Sólo lo que el usuario cambió en este guardado. */
  changed: {
    company_size?: string | null;
    /** Ya resuelta a la Macro industria de HubSpot; `null` si no corresponde a ninguna. */
    industryMacro?: string | null;
    industryChanged?: boolean;
    country?: string | null;
    /** Valor interno de `pais` en HubSpot para ese país, si se conoce. */
    pais?: string | null;
    linkedin?: string | null;
    linkedinChanged?: boolean;
    /** Dominios nuevos YA comprobados (no son de otra ficha de HubSpot). */
    additionalDomains?: readonly string[];
  };
}

export type LocalOnlyReason = 'hubspot_has_value' | 'not_in_hubspot_taxonomy';

export interface HubSpotProfileEditPlan {
  properties: Record<string, string>;
  /** Datos cambiados que se quedan sólo en SellUp, y por qué. */
  localOnly: Array<{ field: HubSpotSyncedField; reason: LocalOnlyReason }>;
}

function blank(value: string | null | undefined): boolean {
  return value === null || value === undefined || value.trim().length === 0;
}

export function planHubSpotProfileEdit(input: HubSpotProfileEditInput): HubSpotProfileEditPlan {
  const { current, changed } = input;
  const properties: Record<string, string> = {};
  const localOnly: HubSpotProfileEditPlan['localOnly'] = [];

  if (changed.company_size !== undefined && changed.company_size !== null) {
    const employees = employeesForHubSpot(changed.company_size);
    if (employees) {
      if (blank(current.numberofemployees)) properties.numberofemployees = employees;
      else localOnly.push({ field: 'company_size', reason: 'hubspot_has_value' });
    }
  }

  if (changed.industryChanged) {
    if (changed.industryMacro) {
      if (blank(current.industriaespecifica)) properties.industriaespecifica = changed.industryMacro;
      else localOnly.push({ field: 'industry', reason: 'hubspot_has_value' });
    } else {
      localOnly.push({ field: 'industry', reason: 'not_in_hubspot_taxonomy' });
    }
  }

  if (changed.country) {
    // `pais` es el «País» de UBITS: manda. Si ya tiene valor, no se toca nada del país.
    if (blank(current.pais)) {
      properties.pais = changed.pais || changed.country;
      if (blank(current.country)) properties.country = changed.country;
    } else {
      localOnly.push({ field: 'country', reason: 'hubspot_has_value' });
    }
  }

  if (changed.linkedinChanged && changed.linkedin) {
    properties.linkedin_company_page = changed.linkedin;
  }

  const added = changed.additionalDomains ?? [];
  if (added.length > 0) {
    const next = appendHubSpotAdditionalDomains(current.hs_additional_domains, added);
    if (next !== (current.hs_additional_domains ?? '').trim()) properties.hs_additional_domains = next;
  }

  return { properties, localOnly };
}

const FIELD_LABELS: Record<HubSpotSyncedField, string> = {
  company_size: 'Tamaño',
  industry: 'Industria',
  country: 'País',
  linkedin: 'LinkedIn',
  additional_domains: 'Otros dominios',
};

export function hubSpotSyncedFieldLabel(field: HubSpotSyncedField): string {
  return FIELD_LABELS[field];
}

/** Nota que acompaña a un dato cambiado que no viaja a HubSpot. */
export const HUBSPOT_HAS_VALUE_NOTE = 'En HubSpot ya hay un valor; este cambio queda solo en SellUp.';
export const NOT_IN_TAXONOMY_NOTE =
  'Esta industria no está en la Macro industria de HubSpot; el cambio queda solo en SellUp.';

// ── Aviso al terminar una búsqueda desde la empresa ─────────

export type AccountSearchGap = 'additional_domains' | 'linkedin';

export interface AccountProfileGaps {
  accountId: string;
  /** Lo que le falta a la empresa y puede mejorar la búsqueda. */
  missing: AccountSearchGap[];
  /** ¿Quien buscó puede editarla? Sin permiso, el aviso va sin «Agregar». */
  canEdit: boolean;
}

export function accountProfileGaps(input: {
  accountId: string;
  additionalDomains: readonly string[] | null | undefined;
  linkedinUrl: string | null | undefined;
  canEdit: boolean;
}): AccountProfileGaps {
  const missing: AccountSearchGap[] = [];
  if ((input.additionalDomains ?? []).length === 0) missing.push('additional_domains');
  if (blank(input.linkedinUrl ?? null)) missing.push('linkedin');
  return { accountId: input.accountId, missing, canEdit: input.canEdit };
}

/** La línea del aviso, nombrando sólo lo que falta. */
export function accountProfileHintText(missing: readonly AccountSearchGap[]): string | null {
  const domains = missing.includes('additional_domains');
  const linkedin = missing.includes('linkedin');
  if (domains && linkedin) {
    return 'Si la empresa usa otros dominios o tiene página de LinkedIn, agrégalos y la búsqueda puede mejorar.';
  }
  if (domains) return 'Si la empresa usa otros dominios, agrégalos y la búsqueda puede mejorar.';
  if (linkedin) return 'Si la empresa tiene página de LinkedIn, agrégala y la búsqueda puede mejorar.';
  return null;
}
