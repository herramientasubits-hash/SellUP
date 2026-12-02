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
}

export interface CompanySearchIdentity {
  /** Principal primero; luego todos los secundarios. Normalizados, sin `www` ni repetidos. */
  domains: string[];
  /** `https://www.linkedin.com/company/<slug>` o `null` si no hay o no es una página de empresa. */
  linkedinCompanyUrl: string | null;
  countryCode: string | null;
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
): CompanySearchIdentity {
  return {
    domains: buildCompanySearchDomains(run?.company_domain, account?.domain, account?.additional_domains ?? []),
    linkedinCompanyUrl: normalizeLinkedinCompanyUrl(account?.linkedin_url),
    countryCode: cleanCountry(run?.company_country_code) ?? cleanCountry(account?.country_code),
    industry: cleanText(account?.industry),
  };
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
  countryCode: string | null | undefined,
  getCountry: (item: T) => string | null | undefined,
): T[] {
  const target = cleanCountry(countryCode);
  if (!target) return [...items];
  const inCountry: T[] = [];
  const rest: T[] = [];
  for (const item of items) {
    const raw = getCountry(item);
    const country = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
    (country === target || countryNameMatches(country, target) ? inCountry : rest).push(item);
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
    linkedin_company_url: identity.linkedinCompanyUrl,
    country_code: identity.countryCode,
    industry: identity.industry,
    ...extra,
  };
}
