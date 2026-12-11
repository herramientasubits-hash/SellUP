// ENRICH-ACCURACY-1 — Buscar a la empresa en el registro oficial con más acierto (puro).
//
// Auditoría 10-12: a 306 de 444 empresas les faltaba el número fiscal. Los catálogos están
// cargados (SII Chile 1,7 M), pero SellUp buscaba con el nombre COMERCIAL de HubSpot
// («TOYOTA CH», «ARCOR Chile») y el registro guarda la RAZÓN SOCIAL. Dos ayudas gratuitas:
//   1. limpiar el nombre antes de buscar (país pegado, paréntesis, descripciones, dominio);
//   2. leer el número fiscal que el propio sitio publica (pie, términos, privacidad) y
//      confirmarlo contra el registro: mismo número y una razón social que nombre la marca.

import { normalizeCompanyName } from '@/server/agents/prospecting-toolkit/normalization';

// ── 1. Nombre limpio ────────────────────────────────────────────────────────────

/** Países y siglas que HubSpot pega al nombre comercial. Sólo al final del nombre. */
const TRAILING_COUNTRY_WORDS = [
  'republica dominicana', 'rep dominicana', 'costa rica', 'el salvador', 'estados unidos',
  'chile', 'mexico', 'guatemala', 'peru', 'colombia', 'ecuador', 'honduras', 'argentina',
  'uruguay', 'paraguay', 'panama', 'bolivia', 'nicaragua', 'venezuela', 'espana', 'brasil',
  'latam', 'latinoamerica', 'ch', 'cl', 'mx', 'gt', 'pe', 'co', 'ec', 'hn', 'ar', 'uy', 'py', 'rd',
];

const DOMAIN_LIKE_NAME = /^[a-z0-9-]+(\.[a-z]{2,})+$/i;

function stripAccents(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function stripTrailingCountry(name: string): string {
  let current = name.trim();
  for (let changed = true; changed; ) {
    changed = false;
    const plain = stripAccents(current).toLowerCase().replace(/[.,]/g, '');
    for (const word of TRAILING_COUNTRY_WORDS) {
      if (plain.endsWith(` ${word}`)) {
        const words = word.split(' ').length;
        current = current.trim().split(/\s+/).slice(0, -words).join(' ');
        changed = true;
        break;
      }
    }
  }
  return current;
}

/**
 * El nombre con el que conviene buscar en el registro, o null si no cambia nada (o si
 * quedaría vacío). El nombre original se busca siempre primero.
 */
export function cleanCompanyNameForRegistry(name: string): string | null {
  const original = name.trim();
  let cleaned = original;
  if (DOMAIN_LIKE_NAME.test(cleaned)) {
    cleaned = cleaned.toLowerCase().split('.')[0].replace(/-/g, ' ');
  } else {
    cleaned = cleaned.replace(/\s*\(.*$/, '');
    cleaned = cleaned.split(/\s+[-–|]\s+/)[0];
    cleaned = stripTrailingCountry(cleaned);
    cleaned = cleaned.replace(/[\s,;]+$/, '');
  }
  if (!cleaned || cleaned === original) return null;
  return cleaned;
}

// ── 2. Número fiscal publicado en el sitio ──────────────────────────────────────

const MAX_TAX_ID_CANDIDATES = 3;

function chileDvIsValid(body: string, dv: string): boolean {
  let sum = 0;
  let weight = 2;
  for (let i = body.length - 1; i >= 0; i -= 1) {
    sum += Number(body[i]) * weight;
    weight = weight === 7 ? 2 : weight + 1;
  }
  const rest = 11 - (sum % 11);
  const expected = rest === 11 ? '0' : rest === 10 ? 'K' : String(rest);
  return expected === dv.toUpperCase();
}

function peruRucIsValid(ruc: string): boolean {
  const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const sum = weights.reduce((acc, w, i) => acc + w * Number(ruc[i]), 0);
  const rest = 11 - (sum % 11);
  const expected = rest === 10 ? 0 : rest === 11 ? 1 : rest;
  return expected === Number(ruc[10]);
}

function mexicoRfcDateIsValid(date: string): boolean {
  const month = Number(date.slice(2, 4));
  const day = Number(date.slice(4, 6));
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

type Extractor = (text: string) => string[];

/**
 * Por país: el formato del número fiscal y su forma normalizada, la misma que guarda
 * `source_company_snapshots.normalized_tax_id`. Donde el número se confunde con un
 * teléfono (Colombia, Rep. Dominicana, Guatemala) se exige la sigla al lado.
 */
const EXTRACTORS: Readonly<Record<string, Extractor>> = {
  CL: (text) =>
    [...text.matchAll(/\b(\d{1,2}\.?\d{3}\.?\d{3})-([\dkK])\b/g)]
      .map((m) => ({ body: m[1].replace(/\./g, ''), dv: m[2].toUpperCase() }))
      .filter(({ body, dv }) => body.length >= 7 && chileDvIsValid(body, dv))
      .map(({ body, dv }) => `${body}-${dv}`),
  MX: (text) =>
    [...text.matchAll(/\b([A-ZÑ&]{3})-?(\d{6})-?([A-Z0-9]{3})\b/g)]
      .filter((m) => mexicoRfcDateIsValid(m[2]))
      .map((m) => `${m[1]}${m[2]}${m[3]}`),
  PE: (text) => [...text.matchAll(/\b(20\d{9})\b/g)].map((m) => m[1]).filter(peruRucIsValid),
  EC: (text) => [...text.matchAll(/\b(\d{10}001)\b/g)].map((m) => m[1]),
  CO: (text) =>
    [...text.matchAll(/\bNIT\.?\s*(?:No\.?|N°|#|:)?\s*:?\s*(\d{3}\.?\d{3}\.?\d{3})(?:\s*-\s*\d)?/gi)].map((m) =>
      m[1].replace(/\./g, ''),
    ),
  DO: (text) =>
    [...text.matchAll(/\bRNC\.?\s*(?:No\.?|N°|#|:)?\s*:?\s*(\d[\d-]{8,12}\d)/gi)]
      .map((m) => m[1].replace(/-/g, ''))
      .filter((digits) => digits.length === 9 || digits.length === 11),
  GT: (text) =>
    [...text.matchAll(/\bNIT\.?\s*(?:No\.?|N°|#|:)?\s*:?\s*(\d{4,9})-?([\dkK])\b/gi)].map(
      (m) => `${m[1]}${m[2].toUpperCase()}`,
    ),
  AR: (text) =>
    [...text.matchAll(/\b(30|33|34)-?(\d{8})-?(\d)\b/g)].map((m) => `${m[1]}${m[2]}${m[3]}`),
  CR: (text) => [...text.matchAll(/\b(3)-?(\d{3})-?(\d{6})\b/g)].map((m) => `${m[1]}${m[2]}${m[3]}`),
};

/** Números fiscales del país que aparecen en el texto, el más repetido primero (máx. 3). */
export function extractTaxIdCandidates(text: string, countryCode: string | null): string[] {
  const extractor = countryCode ? EXTRACTORS[countryCode.toUpperCase()] : undefined;
  if (!extractor || !text) return [];
  const counts = new Map<string, number>();
  for (const id of extractor(text)) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_TAX_ID_CANDIDATES)
    .map(([id]) => id);
}

// ── 3. ¿La razón social del registro es de esta empresa? ──────────────────────

const GENERIC_WORDS: ReadonlySet<string> = new Set([
  'grupo', 'group', 'sociedad', 'compania', 'cia', 'corporacion', 'empresa', 'empresas', 'inversiones',
  'industrias', 'comercial', 'comercializadora', 'holding', 'servicios', 'de', 'del', 'la', 'las',
  'los', 'el', 'y', 'e', 'and', 'the',
]);
const COUNTRY_WORDS: ReadonlySet<string> = new Set(TRAILING_COUNTRY_WORDS.filter((w) => !w.includes(' ')));
const MIN_BRAND_WORD_CHARS = 3;
const MIN_DOMAIN_BRAND_CHARS = 4;

const compact = (value: string): string => stripAccents(value).toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * El número del sitio puede ser de otra empresa (la plataforma que hace el sitio, un
 * proveedor). Se acepta sólo si la razón social del registro nombra la marca: TODAS sus
 * palabras propias, o el nombre del dominio dentro de la razón social.
 */
export function legalNameConfirmsBrand(legalName: string, company: { name: string; domain: string | null }): boolean {
  const legalWords = new Set(normalizeCompanyName(legalName).split(' '));
  const brandWords = normalizeCompanyName(company.name)
    .split(' ')
    .filter((word) => word.length >= MIN_BRAND_WORD_CHARS && !GENERIC_WORDS.has(word) && !COUNTRY_WORDS.has(word));
  if (brandWords.length > 0 && brandWords.every((word) => legalWords.has(word))) return true;
  const domainBrand = compact(company.domain?.toLowerCase().replace(/^www\./, '').split('.')[0] ?? '');
  return domainBrand.length >= MIN_DOMAIN_BRAND_CHARS && compact(legalName).includes(domainBrand);
}

// ── 4. Páginas legales del sitio ────────────────────────────────────────────────

const LEGAL_PATH_RE = /(termin|condicion|privacidad|privacy|legal|aviso|terms|politica)/i;
const MAX_LEGAL_PAGES = 3;

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** Enlaces del mismo sitio a términos, privacidad o aviso legal (máx. 3, sin repetir). */
export function legalPageUrlsFromHtml(html: string, baseUrl: string): string[] {
  const baseHost = hostOf(baseUrl);
  if (!baseHost) return [];
  const urls: string[] = [];
  for (const match of html.matchAll(/href\s*=\s*["']([^"'#]+)["']/gi)) {
    let absolute: string;
    try {
      absolute = new URL(match[1], baseUrl).toString();
    } catch {
      continue;
    }
    if (hostOf(absolute) !== baseHost || !LEGAL_PATH_RE.test(new URL(absolute).pathname)) continue;
    if (!urls.includes(absolute)) urls.push(absolute);
    if (urls.length >= MAX_LEGAL_PAGES) break;
  }
  return urls;
}

// ── 5. Registros con número fiscal por país ─────────────────────────────────────

const REGISTRY_SOURCE_KEYS: Readonly<Record<string, readonly string[]>> = {
  CL: ['cl_sii_registry', 'cl_res_registry'],
  MX: ['mx_compranet_rfc_registry', 'mx_rfc_public_lists_registry'],
  PE: ['pe_sunat_registry'],
  EC: ['ec_sri_registry', 'ec_scvs_registry'],
  CO: ['co_siis'],
  DO: ['rd_dgii_bulk'],
  GT: ['gt_nit_registry'],
  AR: ['ar_rns_registry'],
  CR: ['cr_company_registry'],
};

export function registrySourceKeysFor(countryCode: string | null): readonly string[] {
  return countryCode ? REGISTRY_SOURCE_KEYS[countryCode.toUpperCase()] ?? [] : [];
}
