// Agente 2A — identidad completa de la empresa para buscar personas
// (propuesta «Buscar contactos con todos los dominios, el LinkedIn, el país y la industria», 01-12).
//
// Hasta ahora cada corrida buscaba con UN solo `company_domain`. La empresa ya tiene a mano
// más datos que no se usaban para buscar:
//   - `accounts.additional_domains` (migración 171): el principal de HubSpot y sus secundarios;
//   - `accounts.linkedin_url` («LinkedIn company page» de HubSpot);
//   - país e industria.
//
// Decisiones de Bryan (01-12 y 02-12):
//   - SIN tope de dominios: van todos. El único límite es técnico (1.000 en Apollo).
//   - El país sirve para ORDENAR (los del país de la cuenta primero), no para filtrar.
//   - La industria sólo se usa cuando no hay dominio ni LinkedIn y se busca por nombre.
//
// Puro: sin red. Lo arma el runner al empezar y lo deja en el summary de la corrida.

import { normalizeDomain } from './company-consistency-checker';

/** Apollo acepta hasta 1.000 dominios en `q_organization_domains_list[]`. */
export const MAX_SEARCH_DOMAINS = 1000;

const SAFE_DOMAIN = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;

export interface CompanySearchIdentityAccount {
  domain?: string | null;
  additional_domains?: readonly string[] | null;
  linkedin_url?: string | null;
  country_code?: string | null;
  industry?: string | null;
}

export interface CompanySearchIdentityRun {
  company_domain?: string | null;
  company_country_code?: string | null;
  summary?: unknown;
}

export interface CompanySearchIdentity {
  /**
   * Principal primero; luego todos los secundarios y, al final, los dominios de correo de los
   * contactos ya conocidos de la empresa (ver `deriveContactEmailDomains`). Normalizados, sin
   * `www` ni repetidos.
   */
  domains: string[];
  /** Los que salieron de los correos de contactos conocidos (sólo traza; ya están en `domains`). */
  contactEmailDomains?: string[];
  /** `https://www.linkedin.com/company/<slug>` o `null` si no hay o no es una página de empresa. */
  linkedinCompanyUrl: string | null;
  countryCode: string | null;
  /**
   * 28-12 (caso Gensler) — los países que la persona eligió para esta búsqueda. Sólo viene
   * cuando eligió más de uno; si no, manda `countryCode`.
   */
  countryCodes?: string[];
  industry: string | null;
}

function cleanDomain(value: string | null | undefined): string | null {
  const domain = normalizeDomain(value);
  return domain && SAFE_DOMAIN.test(domain) ? domain : null;
}

/**
 * Página de empresa de LinkedIn normalizada (`/company/<slug>`), o `null`. Rechaza perfiles
 * personales (`/in/`), escuelas y cualquier otra ruta.
 */
export function normalizeLinkedinCompanyUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const input = value.trim();
  if (!input) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) return null;
  const match = url.pathname.match(/^\/company\/([^/?#]+)\/?/i);
  if (!match) return null;
  let slug: string;
  try {
    slug = decodeURIComponent(match[1]).trim().toLowerCase();
  } catch {
    return null;
  }
  if (!slug) return null;
  return `https://www.linkedin.com/company/${encodeURIComponent(slug)}`;
}

function cleanCountry(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

function cleanText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length > 0 ? text : null;
}

/**
 * Los dominios de la empresa: el de la corrida (o el de la cuenta) primero, luego los
 * secundarios. Sin tope de negocio; sólo el límite técnico de Apollo.
 */
export function buildCompanySearchDomains(
  primary: string | null | undefined,
  ...others: Array<string | null | undefined | readonly (string | null | undefined)[]>
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (value: string | null | undefined) => {
    const domain = cleanDomain(value);
    if (!domain || seen.has(domain) || out.length >= MAX_SEARCH_DOMAINS) return;
    seen.add(domain);
    out.push(domain);
  };
  push(primary);
  for (const other of others) {
    if (Array.isArray(other)) for (const value of other) push(value as string | null | undefined);
    else push(other as string | null | undefined);
  }
  return out;
}

export function buildCompanySearchIdentity(
  account: CompanySearchIdentityAccount | null | undefined,
  run: CompanySearchIdentityRun | null | undefined,
  contactEmailDomains: readonly string[] = [],
): CompanySearchIdentity {
  const base = buildCompanySearchDomains(run?.company_domain, account?.domain, account?.additional_domains ?? []);
  const domains = buildCompanySearchDomains(base[0] ?? null, base, contactEmailDomains);
  const added = domains.filter((d) => !base.includes(d));
  const countryCodes = searchCountryCodesFromRunSummary(run?.summary);
  return {
    domains,
    ...(added.length > 0 ? { contactEmailDomains: added } : {}),
    linkedinCompanyUrl: normalizeLinkedinCompanyUrl(account?.linkedin_url),
    countryCode: cleanCountry(run?.company_country_code) ?? cleanCountry(account?.country_code),
    ...(countryCodes.length > 1 ? { countryCodes } : {}),
    industry: cleanText(account?.industry),
  };
}

// ── Dominios de correo de los contactos ya conocidos (dueña 02-12) ─────────────
//
// QA en Prod 02-12: la ficha de Hunter Douglas sólo tiene `hunterdouglas.com.co`, pero sus
// contactos en HubSpot usan `hdlao.com` y `hunterdouglas.com`; Reckitt tiene `rb.com` y sus
// contactos usan `reckitt.com`. No se escriben en HubSpot porque esos dominios globales ya son
// el principal de OTRAS fichas (casa matriz, otros países) y darían falsos «ya existe»: se usan
// SÓLO para buscar contactos de esta empresa.
//
// Reglas (para no meter agencias, consultoras ni correos personales):
//   - fuera los proveedores de correo personal;
//   - entra si contiene una palabra (4+ letras) del nombre o del dominio principal de la empresa,
//     o si lo usan al menos `MIN_CONTACTS_FOR_UNBRANDED_DOMAIN` contactos;
//   - fuera los que ya están en la ficha (no se repiten) y los que quien llama marca como de
//     OTRA ficha de SellUp;
//   - como mucho `MAX_CONTACT_EMAIL_DOMAINS`, los más usados primero.

export const MAX_CONTACT_EMAIL_DOMAINS = 10;
export const MIN_CONTACTS_FOR_UNBRANDED_DOMAIN = 2;

const PERSONAL_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.es', 'outlook.com', 'outlook.es', 'live.com',
  'live.com.mx', 'msn.com', 'yahoo.com', 'yahoo.es', 'yahoo.com.mx', 'yahoo.com.ar', 'ymail.com',
  'icloud.com', 'me.com', 'aol.com', 'protonmail.com', 'proton.me', 'gmx.com', 'zoho.com', 'mail.com',
  'uol.com.br', 'bol.com.br', 'terra.com.br', 'prodigy.net.mx',
]);

/** Palabras con marca (4+ letras/dígitos, sin espacios) del nombre y del dominio principal. */
function brandTokens(companyName: string | null | undefined, primaryDomain: string | null | undefined): string[] {
  const tokens = new Set<string>();
  const ascii = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const STOP = new Set(['group', 'grupo', 'company', 'compania', 'corporation', 'corp', 'international', 'internacional', 'holding', 'servicios', 'comercial', 'industrias', 'latam', 'latin', 'america']);
  if (companyName) {
    const name = ascii(companyName);
    const words = name.split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w));
    for (const w of words) tokens.add(w);
    const joined = name.replace(/[^a-z0-9]+/g, '');
    if (joined.length >= 4) tokens.add(joined.replace(/(sa|sas|spa|ltda|inc|llc|plc|sadecv)$/u, ''));
  }
  const label = primaryDomain ? normalizeDomain(primaryDomain)?.split('.')[0] ?? null : null;
  if (label && label.length >= 4) tokens.add(label);
  return [...tokens].filter((t) => t.length >= 4);
}

export function deriveContactEmailDomains(input: {
  emails: readonly (string | null | undefined)[];
  companyName: string | null | undefined;
  /** Dominios que ya tiene la ficha (principal primero). */
  knownDomains: readonly string[];
  /** Dominios que son de OTRA ficha de SellUp (agencias, socios, otra empresa). */
  excludeDomains?: ReadonlySet<string>;
}): string[] {
  const counts = new Map<string, number>();
  for (const raw of input.emails) {
    if (typeof raw !== 'string' || !raw.includes('@')) continue;
    const domain = cleanDomain(raw.trim().toLowerCase().split('@').pop() ?? null);
    if (!domain || PERSONAL_EMAIL_DOMAINS.has(domain)) continue;
    counts.set(domain, (counts.get(domain) ?? 0) + 1);
  }
  const tokens = brandTokens(input.companyName, input.knownDomains[0] ?? null);
  const branded = (domain: string) => {
    const flat = domain.replace(/[^a-z0-9]+/g, '');
    return tokens.some((t) => flat.includes(t));
  };
  return [...counts.entries()]
    .filter(([domain]) => !input.knownDomains.includes(domain))
    .filter(([domain]) => !input.excludeDomains?.has(domain))
    .filter(([domain, n]) => branded(domain) || n >= MIN_CONTACTS_FOR_UNBRANDED_DOMAIN)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_CONTACT_EMAIL_DOMAINS)
    .map(([domain]) => domain);
}

/** Correos de los contactos conocidos que la corrida guardó al crearse (HubSpot + SellUp). */
export function snapshotEmailsFromRunSummary(summary: unknown): string[] {
  const s = summary && typeof summary === 'object' ? (summary as Record<string, unknown>) : null;
  const snapshot = s?.existing_contacts_snapshot as Record<string, unknown> | undefined;
  const combined = snapshot?.combined as Record<string, unknown> | undefined;
  const emails = combined?.existing_emails;
  return Array.isArray(emails) ? emails.filter((e): e is string => typeof e === 'string') : [];
}

/** Los países elegidos para la búsqueda, guardados al crear el intento (ver attempt-creator). */
export function searchCountryCodesFromRunSummary(summary: unknown): string[] {
  const s = summary && typeof summary === 'object' ? (summary as Record<string, unknown>) : null;
  const codes = (s?.existing_contacts_snapshot as Record<string, unknown> | undefined)?.search_country_codes;
  if (!Array.isArray(codes)) return [];
  return [...new Set(codes.map((code) => cleanCountry(code)).filter((code): code is string => code !== null))];
}

/**
 * El país con que se guarda un candidato. Con un solo país, el de la corrida, como siempre. Con
 * varios, el que dice el proveedor; si no lo dice, ninguno (no se adivina).
 */
export function candidateCountry(
  reported: string | null | undefined,
  identity: Pick<CompanySearchIdentity, 'countryCodes'>,
  runCountryCode: string | null | undefined,
): string | null {
  if (!identity.countryCodes) return runCountryCode ?? null;
  const code = cleanCountry(reported);
  if (code) return code;
  const name = typeof reported === 'string' ? reported.trim().toUpperCase() : '';
  return Object.keys(COUNTRY_NAMES).find((key) => countryNameMatches(name, key)) ?? null;
}

/** ¿El dominio (de una persona o de un correo) es EXACTAMENTE uno de los de la empresa? */
export function isCompanyDomain(value: string | null | undefined, domains: readonly string[]): boolean {
  const domain = normalizeDomain(value);
  return !!domain && domains.includes(domain);
}

/**
 * Ordena con los del país de la cuenta primero (orden estable: dentro de cada grupo se
 * conserva el orden recibido). Sin país conocido, no cambia nada.
 */
export function rankByAccountCountry<T>(
  items: readonly T[],
  countryCode: string | readonly string[] | null | undefined,
  getCountry: (item: T) => string | null | undefined,
): T[] {
  const targets = (typeof countryCode === 'string' ? [countryCode] : countryCode ?? [])
    .map((code) => cleanCountry(code))
    .filter((code): code is string => code !== null);
  if (targets.length === 0) return [...items];
  const inCountry: T[] = [];
  const rest: T[] = [];
  for (const item of items) {
    const raw = getCountry(item);
    const country = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
    (targets.some((target) => country === target || countryNameMatches(country, target)) ? inCountry : rest).push(item);
  }
  return [...inCountry, ...rest];
}

/** Nombres frecuentes de los países donde opera SellUp, para proveedores que dan el nombre. */
const COUNTRY_NAMES: Record<string, readonly string[]> = {
  CO: ['COLOMBIA'],
  MX: ['MEXICO', 'MÉXICO'],
  CL: ['CHILE'],
  PE: ['PERU', 'PERÚ'],
  AR: ['ARGENTINA'],
  EC: ['ECUADOR'],
  BR: ['BRAZIL', 'BRASIL'],
  UY: ['URUGUAY'],
  PY: ['PARAGUAY'],
  BO: ['BOLIVIA'],
  VE: ['VENEZUELA'],
  CR: ['COSTA RICA'],
  PA: ['PANAMA', 'PANAMÁ'],
  GT: ['GUATEMALA'],
  SV: ['EL SALVADOR'],
  HN: ['HONDURAS'],
  NI: ['NICARAGUA'],
  DO: ['DOMINICAN REPUBLIC', 'REPÚBLICA DOMINICANA', 'REPUBLICA DOMINICANA'],
  US: ['UNITED STATES', 'ESTADOS UNIDOS', 'USA'],
  ES: ['SPAIN', 'ESPAÑA'],
};

function countryNameMatches(value: string, code: string): boolean {
  if (!value) return false;
  return (COUNTRY_NAMES[code] ?? []).includes(value);
}

/** Lo que queda en el summary de la corrida para trazar qué se usó (sin columnas nuevas). */
export function companySearchIdentityTrace(identity: CompanySearchIdentity, extra: Record<string, unknown> = {}) {
  return {
    domains_sent: identity.domains,
    domains_count: identity.domains.length,
    ...(identity.contactEmailDomains?.length ? { contact_email_domains: identity.contactEmailDomains } : {}),
    linkedin_company_url: identity.linkedinCompanyUrl,
    country_code: identity.countryCode,
    ...(identity.countryCodes ? { country_codes: identity.countryCodes } : {}),
    industry: identity.industry,
    ...extra,
  };
}
