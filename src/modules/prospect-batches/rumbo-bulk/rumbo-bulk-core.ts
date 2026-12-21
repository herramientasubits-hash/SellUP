/**
 * Rumbo «para una empresa» o «para empresas por lotes» (propuesta 15-12, Bryan).
 *
 * Árbol, Competidores, Proveedores y «Enriquecer empresa de HubSpot» preguntan primero
 * «¿Para cuántas empresas?». En lotes se pega una tabla Company ID | Nombre (hasta 20
 * filas, D3) y se da «Siguiente» de una vez: la búsqueda por ID y por nombre es interna.
 * Cada empresa corre la MISMA corrida que «para una empresa», 2 a la vez (D4).
 *
 * Puro: sin red, sin base, sin reloj. Lo usan el asistente, el servidor y las pruebas.
 */

import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import { CORPORATE_TREE_BRANCHES, type CorporateTreeBranch } from '@/modules/prospect-batches/corporate-tree/corporate-tree-types';

// ── Modos ────────────────────────────────────────────────────────────────────

export const RUMBO_BULK_MODES = ['corporate_tree', 'competitors', 'suppliers', 'hubspot_enrichment'] as const;
export type RumboBulkMode = (typeof RUMBO_BULK_MODES)[number];

export function isRumboBulkMode(value: unknown): value is RumboBulkMode {
  return typeof value === 'string' && (RUMBO_BULK_MODES as readonly string[]).includes(value);
}

/** El nombre del proceso tal como lo dice Rumbo: «[Proceso] para una empresa / por lotes». */
export const RUMBO_BULK_PROCESS_LABELS: Readonly<Record<RumboBulkMode, string>> = {
  corporate_tree: 'Árbol',
  competitors: 'Competidores',
  suppliers: 'Proveedores',
  hubspot_enrichment: 'Enriquecer',
};

/** «Competidores por lotes». */
export function rumboBulkRunTitle(mode: RumboBulkMode): string {
  return `${RUMBO_BULK_PROCESS_LABELS[mode]} por lotes`;
}

/** «Competidores de Grupo Bimbo». */
export function rumboBulkItemTitle(mode: RumboBulkMode, companyName: string): string {
  switch (mode) {
    case 'corporate_tree':
      return `Árbol de ${companyName}`;
    case 'competitors':
      return `Competidores de ${companyName}`;
    case 'suppliers':
      return `Proveedores de ${companyName}`;
    case 'hubspot_enrichment':
      return `Enriquecer ${companyName}`;
  }
}

/** Las dos opciones de la pregunta nueva (sección 1). */
export function rumboCompanyCountOptions(mode: RumboBulkMode): Array<{ value: 'one' | 'bulk'; label: string; description: string }> {
  const process = RUMBO_BULK_PROCESS_LABELS[mode];
  return [
    { value: 'one', label: `${process} para una empresa`, description: 'Como siempre: eliges la empresa y respondes las preguntas.' },
    {
      value: 'bulk',
      label: `${process} para empresas por lotes`,
      description: `Pega una lista con Company ID y/o nombre (hasta ${RUMBO_BULK_MAX_COMPANIES}). Cada empresa queda en Búsquedas.`,
    },
  ];
}

/** D3 — tope de empresas por lote (tabla pegada a mano). */
export const RUMBO_BULK_MAX_COMPANIES = 20;
/**
 * Propuesta 17-12 (D2) — con las empresas marcadas en la Lista de empresas no hay tope de
 * producto: pasan todas. Este número es sólo una guarda técnica contra pedidos absurdos.
 */
export const RUMBO_BULK_MAX_SELECTED_COMPANIES = 1000;
/** D4 — cuántas corren a la vez (interno: no saturar a Claude, Apollo y HubSpot). */
export const RUMBO_BULK_CONCURRENCY = 2;
/** Competidores: hasta 3 países fijos, como «para una empresa». */
export const RUMBO_BULK_MAX_COMPETITOR_COUNTRIES = 3;

// ── Tabla de entrada (sección 2) ─────────────────────────────────────────────

export interface RumboBulkRow {
  hubspotId: string | null;
  name: string | null;
  /**
   * Propuesta 17-12 (2.3) — desde la Lista de empresas la fila YA es una cuenta: viaja con
   * su id, web y país y no se busca por ID ni por nombre (el servidor sólo revalida que
   * la cuenta exista y no esté archivada). En la tabla pegada no vienen.
   */
  accountId?: string | null;
  domain?: string | null;
  countryCode?: string | null;
}

/** Una empresa marcada en la Lista de empresas, tal como sale de la tabla. */
export interface RumboBulkSelectedAccount {
  id: string;
  name: string;
  domain: string | null;
  countryCode: string | null;
  hubspotCompanyId: string | null;
  archived: boolean;
}

/** Lo que va al flujo por lotes desde las marcadas, y lo que se salta antes de lanzar. */
export interface RumboBulkSelection {
  rows: RumboBulkRow[];
  /** 2.7 — archivadas: se saltan. */
  archivedNames: string[];
  /** 2.3 — Enriquecer: las que no están vinculadas a HubSpot se saltan. */
  notInHubSpotNames: string[];
}

function cleanHubSpotId(value: string | null | undefined): string | null {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length > 0 && digits.length <= 20 ? digits : null;
}

/** Las marcadas → filas del lote (sin tope, D2), sin archivadas y, en Enriquecer, sin las que no están en HubSpot. */
export function rumboBulkSelectionRows(mode: RumboBulkMode, accounts: readonly RumboBulkSelectedAccount[]): RumboBulkSelection {
  const rows: RumboBulkRow[] = [];
  const archivedNames: string[] = [];
  const notInHubSpotNames: string[] = [];
  const seen = new Set<string>();
  for (const account of accounts) {
    if (seen.has(account.id)) continue;
    seen.add(account.id);
    if (account.archived) {
      archivedNames.push(account.name);
      continue;
    }
    const hubspotId = cleanHubSpotId(account.hubspotCompanyId);
    if (mode === 'hubspot_enrichment' && !hubspotId) {
      notInHubSpotNames.push(account.name);
      continue;
    }
    rows.push({
      hubspotId,
      name: account.name.trim().slice(0, NAME_MAX_CHARS) || null,
      accountId: account.id,
      domain: account.domain?.trim().toLowerCase() || null,
      countryCode: account.countryCode && /^[A-Z]{2}$/i.test(account.countryCode) ? account.countryCode.toUpperCase() : null,
    });
  }
  return { rows, archivedNames, notInHubSpotNames };
}

function listNames(names: readonly string[], max = 5): string {
  const shown = names.slice(0, max).join(', ');
  return names.length > max ? `${shown} y ${names.length - max} más` : shown;
}

/**
 * Lo que dice el resumen antes de lanzar sobre las que se saltan:
 * «5 se enriquecen · 2 no están vinculadas a HubSpot y se saltan (A, B) · 1 archivada se salta (C)».
 */
export function describeRumboBulkSelectionSkips(mode: RumboBulkMode, selection: RumboBulkSelection): string | null {
  const parts: string[] = [];
  const skipped = selection.notInHubSpotNames.length + selection.archivedNames.length;
  if (skipped === 0) return null;
  const n = selection.rows.length;
  if (mode === 'hubspot_enrichment') parts.push(`${n} ${n === 1 ? 'se enriquece' : 'se enriquecen'}`);
  else parts.push(`${n} ${n === 1 ? 'se busca' : 'se buscan'}`);
  const notLinked = selection.notInHubSpotNames.length;
  if (notLinked > 0) {
    parts.push(
      `${notLinked} ${notLinked === 1 ? 'no está vinculada a HubSpot y se salta' : 'no están vinculadas a HubSpot y se saltan'} (${listNames(selection.notInHubSpotNames)})`,
    );
  }
  const archived = selection.archivedNames.length;
  if (archived > 0) {
    parts.push(`${archived} ${archived === 1 ? 'archivada se salta' : 'archivadas se saltan'} (${listNames(selection.archivedNames)})`);
  }
  return parts.join(' · ');
}

export interface ParsedRumboBulkTable {
  rows: RumboBulkRow[];
  /** Más filas que el tope: no deja seguir. */
  overLimit: boolean;
}

const HUBSPOT_ID = /^\d{5,20}$/;
/** `…/record/0-2/123`, `…/company/123` (enlace de la ficha de empresa en HubSpot). */
const HUBSPOT_COMPANY_URL = /\/(?:record\/0-2|company|companies)\/(\d{1,20})(?:[/?#]|$)/i;
const HEADER_WORDS = /^(company\s*id|id|id\s+de\s+hubspot|hubspot\s*id|nombre|name|empresa|company)$/i;
const NAME_MAX_CHARS = 120;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

/** Un valor de la tabla es un Company ID si son sólo dígitos o el enlace de la empresa en HubSpot. */
export function readHubSpotCompanyIdCell(value: string): string | null {
  const text = value.trim();
  if (HUBSPOT_ID.test(text)) return text;
  const match = HUBSPOT_COMPANY_URL.exec(text);
  return match ? match[1] : null;
}

function cleanName(value: string): string | null {
  const text = value.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
  if (text.length < 2) return null;
  return text.slice(0, NAME_MAX_CHARS);
}

/** Para juntar repetidas: minúsculas, sin tildes ni signos. */
export function normalizeCompanyNameKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Lo pegado desde Sheets/Excel (columnas separadas por tabulador; también «;» o «|») o
 * escrito a mano. Cada fila da un Company ID, un nombre o ambos; si viene una sola
 * columna se detecta qué es. Filas vacías y la de encabezados se ignoran; repetidas
 * (mismo ID, o mismo nombre sin ID) se juntan.
 */
export function parseRumboBulkTable(text: string, max = RUMBO_BULK_MAX_COMPANIES): ParsedRumboBulkTable {
  const rows: RumboBulkRow[] = [];
  const byId = new Map<string, number>();
  const byName = new Map<string, number>();
  for (const rawLine of (text ?? '').split(/\r?\n/)) {
    const cells = rawLine
      .split(/\t|;|\|/)
      .map((cell) => cell.trim())
      .filter((cell) => cell.length > 0);
    if (cells.length === 0) continue;
    if (cells.every((cell) => HEADER_WORDS.test(cell))) continue;

    let hubspotId: string | null = null;
    const names: string[] = [];
    for (const cell of cells) {
      const id: string | null = hubspotId === null ? readHubSpotCompanyIdCell(cell) : null;
      if (id) hubspotId = id;
      else names.push(cell);
    }
    const name = cleanName(names.join(' '));
    if (!hubspotId && !name) continue;

    const nameKey = name ? normalizeCompanyNameKey(name) : null;
    const existing = hubspotId ? byId.get(hubspotId) : nameKey ? byName.get(nameKey) : undefined;
    if (existing !== undefined) {
      const row = rows[existing];
      if (!row.name && name) row.name = name;
      if (!row.hubspotId && hubspotId) {
        row.hubspotId = hubspotId;
        byId.set(hubspotId, existing);
      }
      continue;
    }
    // Sin ID: una fila con el mismo nombre y un ID ya escrita también es la misma.
    if (!hubspotId && nameKey && byName.has(nameKey)) continue;
    rows.push({ hubspotId, name });
    const index = rows.length - 1;
    if (hubspotId) byId.set(hubspotId, index);
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, index);
  }
  return { rows, overLimit: rows.length > max };
}

// ── Respuestas comunes (sección 4) ───────────────────────────────────────────

/** «El país de cada empresa» (por defecto) o países fijos. */
export type RumboBulkCountryMode = 'each' | 'fixed';

export type RumboBulkAnswers =
  | { mode: 'corporate_tree'; branches: CorporateTreeBranch[]; countryCodes: string[] }
  | {
      mode: 'competitors';
      countryMode: RumboBulkCountryMode;
      countryCodes: string[];
      additionalCriteriaRaw: string | null;
      catalogVersion: string;
    }
  | { mode: 'suppliers'; countryMode: RumboBulkCountryMode; countryCode: string | null; catalogVersion: string }
  | { mode: 'hubspot_enrichment' };

const VALID_COUNTRY_CODES = new Set(LATAM_COUNTRIES.map((country) => country.code));
const CRITERIA_MAX_CHARS = 500;

function countryList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((code): code is string => typeof code === 'string' && VALID_COUNTRY_CODES.has(code)))];
}

/** Lo que llega del navegador es dato no confiable: se valida campo por campo. */
export function parseRumboBulkAnswers(raw: unknown): { ok: true; answers: RumboBulkAnswers } | { ok: false; message: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, message: 'Faltan las respuestas de la búsqueda.' };
  const body = raw as Record<string, unknown>;
  switch (body.mode) {
    case 'corporate_tree': {
      const branches = Array.isArray(body.branches)
        ? CORPORATE_TREE_BRANCHES.filter((branch) => (body.branches as unknown[]).includes(branch))
        : [];
      if (branches.length === 0) return { ok: false, message: 'Elige al menos una rama del árbol.' };
      const countryCodes = countryList(body.countryCodes);
      if (countryCodes.length === 0) return { ok: false, message: 'Elige al menos un país.' };
      return { ok: true, answers: { mode: 'corporate_tree', branches, countryCodes } };
    }
    case 'competitors': {
      const countryMode: RumboBulkCountryMode = body.countryMode === 'fixed' ? 'fixed' : 'each';
      const countryCodes = countryMode === 'fixed' ? countryList(body.countryCodes) : [];
      if (countryMode === 'fixed' && (countryCodes.length === 0 || countryCodes.length > RUMBO_BULK_MAX_COMPETITOR_COUNTRIES)) {
        return { ok: false, message: `Elige entre 1 y ${RUMBO_BULK_MAX_COMPETITOR_COUNTRIES} países.` };
      }
      const criteria = typeof body.additionalCriteriaRaw === 'string' ? body.additionalCriteriaRaw.replace(/\s+/g, ' ').trim() : '';
      if (criteria.length > CRITERIA_MAX_CHARS) return { ok: false, message: `Los criterios pueden tener máximo ${CRITERIA_MAX_CHARS} caracteres.` };
      const catalogVersion = typeof body.catalogVersion === 'string' ? body.catalogVersion.trim() : '';
      if (!catalogVersion) return { ok: false, message: 'Falta la versión del catálogo.' };
      return {
        ok: true,
        answers: { mode: 'competitors', countryMode, countryCodes, additionalCriteriaRaw: criteria || null, catalogVersion },
      };
    }
    case 'suppliers': {
      const countryMode: RumboBulkCountryMode = body.countryMode === 'fixed' ? 'fixed' : 'each';
      const countryCode =
        countryMode === 'fixed' && typeof body.countryCode === 'string' && VALID_COUNTRY_CODES.has(body.countryCode)
          ? body.countryCode
          : null;
      if (countryMode === 'fixed' && !countryCode) return { ok: false, message: 'Elige un país.' };
      const catalogVersion = typeof body.catalogVersion === 'string' ? body.catalogVersion.trim() : '';
      if (!catalogVersion) return { ok: false, message: 'Falta la versión del catálogo.' };
      return { ok: true, answers: { mode: 'suppliers', countryMode, countryCode, catalogVersion } };
    }
    case 'hubspot_enrichment':
      return { ok: true, answers: { mode: 'hubspot_enrichment' } };
    default:
      return { ok: false, message: 'Esa forma de búsqueda no se puede lanzar por lotes.' };
  }
}

/** La cuenta de SellUp de una fila marcada, leída en el servidor para revalidarla. */
export interface RumboBulkAccountRecord {
  id: string;
  name: string;
  domain: string | null;
  countryCode: string | null;
  hubspotCompanyId: string | null;
  ownerName: string | null;
  archived: boolean;
}

/**
 * 2.3 — una fila que ya es cuenta no se re-resuelve por ID ni por nombre: se usa la cuenta
 * tal cual (revalidada: que exista y no esté archivada). Lo que llegó del navegador sólo
 * completa lo que la cuenta no tenga.
 */
export function resolveBulkRowFromAccount(row: RumboBulkRow, account: RumboBulkAccountRecord | null): BulkResolution {
  if (!account) return { ok: false, reason: 'not_found', message: 'Esta empresa ya no está en SellUp.' };
  if (account.archived) return { ok: false, reason: 'not_found', message: 'Esta empresa está archivada: se saltó.' };
  const domain = account.domain?.trim().toLowerCase() || row.domain?.trim().toLowerCase() || null;
  return {
    ok: true,
    company: {
      hubspotId: cleanHubSpotId(account.hubspotCompanyId) ?? cleanHubSpotId(row.hubspotId),
      name: account.name,
      aliases: [],
      domains: domain ? [domain] : [],
      countryCode: account.countryCode && VALID_COUNTRY_CODES.has(account.countryCode) ? account.countryCode : null,
      accountId: account.id,
      ownerName: account.ownerName,
      note: null,
    },
  };
}

/** Filas de la tabla que llegan del navegador (ya parseadas allá, se vuelven a validar). */
export function parseRumboBulkRows(raw: unknown): { ok: true; rows: RumboBulkRow[] } | { ok: false; message: string } {
  if (!Array.isArray(raw)) return { ok: false, message: 'Pega al menos una empresa.' };
  const text = raw
    .map((row) => {
      if (!row || typeof row !== 'object') return '';
      const { hubspotId, name } = row as Record<string, unknown>;
      return [typeof hubspotId === 'string' ? hubspotId : '', typeof name === 'string' ? name : ''].join('\t');
    })
    .join('\n');
  const parsed = parseRumboBulkTable(text);
  if (parsed.rows.length === 0) return { ok: false, message: 'Pega al menos una empresa.' };
  if (parsed.overLimit) return { ok: false, message: `Máximo ${RUMBO_BULK_MAX_COMPANIES} empresas por lote.` };
  return { ok: true, rows: parsed.rows };
}

/** País por defecto de cada empresa; si no se sabe, el primero de los fijos o Colombia. */
export function itemCountryCodes(answers: RumboBulkAnswers, companyCountryCode: string | null): string[] {
  const own = companyCountryCode && VALID_COUNTRY_CODES.has(companyCountryCode) ? companyCountryCode : null;
  if (answers.mode === 'competitors') {
    if (answers.countryMode === 'fixed') return answers.countryCodes;
    return own ? [own] : [];
  }
  if (answers.mode === 'suppliers') {
    if (answers.countryMode === 'fixed') return answers.countryCode ? [answers.countryCode] : [];
    return own ? [own] : [];
  }
  return [];
}

// ── Empresa resuelta (sección 3) ─────────────────────────────────────────────

export interface RumboBulkHubSpotHit {
  id: string;
  name: string;
  domain: string | null;
  countryCode: string | null;
  ownerName: string | null;
}

export interface RumboBulkSellUpHit {
  accountId: string;
  name: string;
  domain: string | null;
  countryCode: string | null;
  hubspotCompanyId: string | null;
  ownerName: string | null;
}

export interface ResolvedBulkCompany {
  hubspotId: string | null;
  name: string;
  aliases: string[];
  domains: string[];
  countryCode: string | null;
  accountId: string | null;
  ownerName: string | null;
  /** «El ID y el nombre parecen empresas distintas: se buscó con el ID». */
  note: string | null;
}

export type BulkResolution =
  | { ok: true; company: ResolvedBulkCompany }
  | { ok: false; reason: 'not_found'; message: string };

function sameCompanyName(a: string, b: string): boolean {
  const left = normalizeCompanyNameKey(a);
  const right = normalizeCompanyNameKey(b);
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

function uniqueText(values: ReadonlyArray<string | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const text = value?.trim();
    if (!text) continue;
    const key = normalizeCompanyNameKey(text) || text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

/**
 * Suma lo encontrado por ID y por nombre (búsquedas complementarias):
 *  - la identidad la da el ID; sin ID, la mejor coincidencia por nombre; si no hay
 *    ninguna clara, se busca sólo con el nombre escrito;
 *  - se busca con todos los nombres y webs encontrados (alias);
 *  - ID inexistente y sin nombre → «No encontrada»; ID y nombre de empresas distintas
 *    → se usa el ID y queda una nota (no se frena el lote).
 */
export function mergeBulkResolution(input: {
  row: RumboBulkRow;
  /** La ficha del ID en HubSpot (`null` si no existe o no se escribió). */
  byId: RumboBulkHubSpotHit | null;
  /** Lo que devolvió buscar el nombre en HubSpot. */
  hubspotByName: readonly RumboBulkHubSpotHit[];
  /** Lo que devolvió buscar el nombre (o el ID) en SellUp, de quien sea. */
  sellUp: readonly RumboBulkSellUpHit[];
}): BulkResolution {
  const { row, byId } = input;
  const typedName = row.name?.trim() || null;

  if (row.hubspotId && !byId && !typedName) {
    return { ok: false, reason: 'not_found', message: `No encontré el Company ID ${row.hubspotId} en HubSpot.` };
  }

  const nameHubSpot = typedName ? input.hubspotByName.filter((hit) => sameCompanyName(hit.name, typedName)) : [];
  const identity: RumboBulkHubSpotHit | null = byId ?? nameHubSpot[0] ?? null;
  let note: string | null = null;
  if (byId && typedName && !sameCompanyName(byId.name, typedName)) {
    note = `El ID es de «${byId.name}» y el nombre escrito es «${typedName}»: se buscó con el ID.`;
  } else if (row.hubspotId && !byId && typedName) {
    note = `No encontré el Company ID ${row.hubspotId} en HubSpot: se buscó por el nombre.`;
  }

  const hubspotIdentity = identity?.id ?? null;
  const account =
    input.sellUp.find((hit) => hubspotIdentity !== null && hit.hubspotCompanyId === hubspotIdentity) ??
    (typedName && !note ? input.sellUp.find((hit) => sameCompanyName(hit.name, typedName)) : undefined) ??
    null;

  const name = identity?.name ?? account?.name ?? typedName;
  if (!name) return { ok: false, reason: 'not_found', message: 'No encontré esa empresa.' };

  // Con nota (ID ≠ nombre) los alias sólo salen del ID: el nombre escrito es otra empresa.
  const aliasSources = note && byId ? [byId.name, account?.name] : [identity?.name, account?.name, typedName, ...nameHubSpot.map((hit) => hit.name)];
  const aliases = uniqueText(aliasSources).filter((alias) => alias !== name);
  const domains = uniqueText([identity?.domain, account?.domain, ...(note ? [] : nameHubSpot.map((hit) => hit.domain))]).map((d) => d.toLowerCase());

  return {
    ok: true,
    company: {
      hubspotId: hubspotIdentity ?? account?.hubspotCompanyId ?? null,
      name,
      aliases,
      domains,
      countryCode: identity?.countryCode ?? account?.countryCode ?? null,
      accountId: account?.accountId ?? null,
      ownerName: account?.ownerName ?? identity?.ownerName ?? null,
      note,
    },
  };
}

// ── Estado del grupo (sección 7) ─────────────────────────────────────────────

export type RumboBulkItemStatus = 'pending' | 'running' | 'done' | 'failed' | 'not_found';

export interface RumboBulkRunCounts {
  total: number;
  done: number;
  running: number;
  pending: number;
  failed: number;
  notFound: number;
}

export function countRumboBulkItems(items: ReadonlyArray<{ status: RumboBulkItemStatus }>): RumboBulkRunCounts {
  const counts: RumboBulkRunCounts = { total: items.length, done: 0, running: 0, pending: 0, failed: 0, notFound: 0 };
  for (const item of items) {
    if (item.status === 'done') counts.done += 1;
    else if (item.status === 'running') counts.running += 1;
    else if (item.status === 'pending') counts.pending += 1;
    else if (item.status === 'failed') counts.failed += 1;
    else counts.notFound += 1;
  }
  return counts;
}

/** «10 listas · 1 buscando · 1 falló». */
export function describeRumboBulkCounts(counts: RumboBulkRunCounts): string {
  const parts: string[] = [];
  if (counts.done > 0) parts.push(`${counts.done} ${counts.done === 1 ? 'lista' : 'listas'}`);
  if (counts.running > 0) parts.push(`${counts.running} buscando`);
  if (counts.pending > 0) parts.push(`${counts.pending} en espera`);
  if (counts.failed > 0) parts.push(`${counts.failed} ${counts.failed === 1 ? 'falló' : 'fallaron'}`);
  if (counts.notFound > 0) parts.push(`${counts.notFound} no ${counts.notFound === 1 ? 'encontrada' : 'encontradas'}`);
  return parts.join(' · ') || 'Sin empresas';
}

/** ¿El grupo ya no tiene nada en espera ni corriendo? */
export function isRumboBulkRunSettled(counts: RumboBulkRunCounts): boolean {
  return counts.running === 0 && counts.pending === 0;
}

// ── Qué puede hacer cada persona con lo encontrado (sección 6, D2) ───────────

/**
 * Sección 6, con el ajuste de Bryan (15-12): se ve TODO; se edita y aprueba lo que es
 * suyo, lo que no está en HubSpot ni es de nadie en SellUp, y lo que está LIBRE por las
 * reglas comerciales —aunque tenga dueño, p. ej. Recycled sin actividad—, que al aprobar
 * queda a nombre de quien buscó. Si no está libre por las reglas: solo lectura.
 */
export type FoundCompanyAccess =
  | { kind: 'edit'; assignsToViewer: boolean }
  | { kind: 'read_only'; responsibleName: string | null };

export interface FoundCompanyAccessInput {
  /** Puede decidir sobre la ficha de «Por revisar» (`canReviewCandidate`). */
  viewerCanReview: boolean;
  /** La empresa ya es cuenta de SellUp (aprobada o duplicada de una cuenta). */
  account: { ownerIsViewer: boolean; ownerActive: boolean; hasOwner: boolean; ownerName: string | null } | null;
  /** Lo que dijo la regla de HubSpot (`hubspot-free-company-policy`). `null` = no está en HubSpot. */
  hubspot: { free: boolean; ownerName: string | null } | null;
  /** Responsable de la ficha de «Por revisar» (para el aviso de solo lectura). */
  candidateResponsibleName: string | null;
}

export function resolveFoundCompanyAccess(input: FoundCompanyAccessInput): FoundCompanyAccess {
  // Es suya.
  if (input.account?.ownerIsViewer) return { kind: 'edit', assignsToViewer: false };
  // ¿Libre por las reglas comerciales? Cuenta sin dueño o con dueño desactivado, o libre
  // según la regla de HubSpot (Recycled, bolsa, sin negocio abierto ni actividad reciente…)
  // aunque tenga dueño. Ni en HubSpot ni en SellUp: libre.
  const free = input.account
    ? !input.account.hasOwner || !input.account.ownerActive || input.hubspot?.free === true
    : input.hubspot
      ? input.hubspot.free
      : true;
  if (!free) {
    return {
      kind: 'read_only',
      // La tiene otra persona (en SellUp o en HubSpot): nunca se nombra a quien buscó.
      responsibleName: input.account ? input.account.ownerName : (input.hubspot?.ownerName ?? null),
    };
  }
  // Libre, pero en la búsqueda de otra persona: la decide quien la buscó (Parte A).
  if (!input.viewerCanReview) return { kind: 'read_only', responsibleName: input.candidateResponsibleName };
  return { kind: 'edit', assignsToViewer: true };
}

/** El aviso de solo lectura: «La trabaja Juan R.». */
export function foundCompanyReadOnlyLabel(responsibleName: string | null): string {
  return `La trabaja ${responsibleName?.trim() || 'otra persona'}`;
}

// ── Resumen con costo, una sola vez (sección 4) ──────────────────────────────

/**
 * Costos de referencia por empresa (estimados; los topes reales los siguen aplicando
 * cada corrida y el presupuesto de siempre):
 *  - Árbol: ≈US$0,20 por rama (Claude con búsqueda web) + 1 crédito de la base comercial.
 *  - Competidores: ficha de referencia (≈US$0,03) + ≈US$0,35 por país buscado.
 *  - Proveedores: ficha (≈US$0,03) + hasta 2 llamadas a Claude (≈US$0,25).
 *  - Enriquecer: fuentes oficiales y HubSpot (≈US$0,05).
 */
export const RUMBO_BULK_UNIT_COSTS = {
  treePerBranchUsd: 0.2,
  treeCreditsPerCompany: 1,
  referenceCardUsd: 0.03,
  competitorsPerCountryUsd: 0.35,
  suppliersPerCompanyUsd: 0.25,
  enrichmentPerCompanyUsd: 0.05,
} as const;

export interface RumboBulkCostEstimate {
  usd: number;
  credits: number;
}

export function estimateRumboBulkCost(answers: RumboBulkAnswers, companies: number): RumboBulkCostEstimate {
  const n = Math.max(0, companies);
  const c = RUMBO_BULK_UNIT_COSTS;
  switch (answers.mode) {
    case 'corporate_tree':
      return { usd: n * answers.branches.length * c.treePerBranchUsd, credits: n * c.treeCreditsPerCompany };
    case 'competitors': {
      const countries = answers.countryMode === 'fixed' ? answers.countryCodes.length : 1;
      return { usd: n * (c.referenceCardUsd + countries * c.competitorsPerCountryUsd), credits: 0 };
    }
    case 'suppliers':
      return { usd: n * (c.referenceCardUsd + c.suppliersPerCompanyUsd), credits: 0 };
    case 'hubspot_enrichment':
      return { usd: n * c.enrichmentPerCompanyUsd, credits: 0 };
  }
}

function formatUsd(value: number): string {
  return `≈US$${value.toFixed(2).replace('.', ',')}`;
}

/** «Competidores de 12 empresas, en el país de cada una. Costo estimado: ≈US$4,56.» */
export function describeRumboBulkSummary(answers: RumboBulkAnswers, companies: number, countryName: (code: string) => string): string {
  const who = `${companies} ${companies === 1 ? 'empresa' : 'empresas'}`;
  const cost = estimateRumboBulkCost(answers, companies);
  const costText = `Costo estimado: ${formatUsd(cost.usd)}${cost.credits > 0 ? ` + ${cost.credits} ${cost.credits === 1 ? 'crédito' : 'créditos'}` : ''}.`;
  const countries = (codes: readonly string[]) => codes.map(countryName).join(', ');
  switch (answers.mode) {
    case 'corporate_tree':
      return `Árbol de ${who}, ${answers.branches.length} ${answers.branches.length === 1 ? 'rama' : 'ramas'}, ${
        answers.countryCodes.length >= LATAM_COUNTRIES.length ? 'todos los países' : countries(answers.countryCodes)
      }. ${costText}`;
    case 'competitors':
      return `Competidores de ${who}, ${answers.countryMode === 'fixed' ? `en ${countries(answers.countryCodes)}` : 'en el país de cada una'}. ${costText}`;
    case 'suppliers':
      return `Proveedores de ${who}, ${answers.countryMode === 'fixed' && answers.countryCode ? `en ${countries([answers.countryCode])}` : 'en el país de cada una'}. ${costText}`;
    case 'hubspot_enrichment':
      return `Enriquecer ${who} de HubSpot (las que no estén en HubSpot quedan como «No está en HubSpot»). ${costText}`;
  }
}
