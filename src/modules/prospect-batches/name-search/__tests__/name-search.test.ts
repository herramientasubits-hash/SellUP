/**
 * A1-NAME-SEARCH — «Empresas por nombre». Puras: sin red ni base de datos.
 *
 *   A — Leer lo escrito y nombrar el lote.
 *   B — ¿Es la misma empresa? (nombre sin formas jurídicas, prefijo, dominio).
 *   C — En qué países ya está (por país o por el dominio) y cuándo en ninguno.
 *   D — La corrida vuelve a mirar en el servidor: lo que ya está no se busca.
 *   E — El cuerpo de la importación: mismo esquema, país pedido y corrida.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  NAME_SEARCH_MAX_COMPANIES,
  NAME_SEARCH_MAX_LOOKUPS,
  buildNameSearchBatchName,
  buildNameSearchImportBody,
  countryCodeFromDomain,
  describeKnownRecords,
  isSameCompany,
  lookupQueryText,
  nameSearchRunRequestSchema,
  parseNameSearchInput,
  summarizeNameSearchCheck,
  type NameSearchKnownRecord,
} from '../name-search';
import { validateImportBatchInput } from '../../import-batch-schema';
import { allowedNameSearchLookups, runNameSearch, type NameSearchRunDeps } from '@/server/prospect-batches/name-search/name-search-run';

const RUN_ID = '3f0c6b7e-1d2a-4c5b-9e8f-0a1b2c3d4e5f';

function record(partial: Partial<NameSearchKnownRecord> & { name: string }): NameSearchKnownRecord {
  return { source: 'hubspot', domain: null, countryCode: null, ownerName: null, ...partial };
}

// ── A ─────────────────────────────────────────────────────────────────────────

test('A · una por línea, con viñetas; o varias separadas por comas, sin repetidas', () => {
  assert.deepEqual(parseNameSearchInput('1. Alpina\n- Postobón\n• Grupo Panaca\n').names, ['Alpina', 'Postobón', 'Grupo Panaca']);
  assert.deepEqual(parseNameSearchInput('Alpina, postobon; ALPINA ; Postobón').names, ['Alpina', 'postobon']);
});

test('A · se queda con el tope y cuenta las que sobran y las muy cortas', () => {
  const text = Array.from({ length: NAME_SEARCH_MAX_COMPANIES + 2 }, (_, i) => `Empresa ${i + 1}`).join('\n');
  assert.equal(parseNameSearchInput(text).overflow, 2);
  assert.equal(parseNameSearchInput('A\nAlpina').invalid, 1);
});

test('A · nombre del lote: hasta tres empresas y «y N más»', () => {
  assert.equal(
    buildNameSearchBatchName(['A1', 'B2', 'C3', 'D4', 'E5'], '04 dic 2026'),
    'Búsqueda por nombre · A1, B2, C3 y 2 más · 04 dic 2026',
  );
});

// ── B ─────────────────────────────────────────────────────────────────────────

test('B · mismo nombre sin «Grupo» ni formas jurídicas', () => {
  assert.equal(isSameCompany('grupo panaca', { name: 'Panaca S.A.S.' }), true);
  assert.equal(isSameCompany('Alpina', { name: 'Alpina Productos Alimenticios S.A. BIC' }), true);
  assert.equal(isSameCompany('Alpina', { name: 'Productos Alpina' }), false);
  assert.equal(isSameCompany('Postobón', { name: 'Postobon' }), true);
});

test('B · por la web escrita: dominio igual o su nombre corto', () => {
  assert.equal(isSameCompany('https://www.postobon.com/', { name: 'Gaseosas Posada Tobón', domain: 'postobon.com' }), true);
  assert.equal(isSameCompany('postobon.com', { name: 'Postobon', domain: null }), true);
});

test('B · una sigla corta sólo vale si es idéntica', () => {
  assert.equal(isSameCompany('BBC', { name: 'BBC Seguros Colombia' }), false);
  assert.equal(isSameCompany('BBC', { name: 'BBC' }), true);
});

// ── C ─────────────────────────────────────────────────────────────────────────

test('C · los países donde ya está; lo que no coincide no cuenta', () => {
  const check = summarizeNameSearchCheck(
    'Alpina',
    [
      record({ name: 'Alpina', countryCode: 'CO', ownerName: 'Ana' }),
      record({ name: 'Alpina Ecuador', source: 'sellup', countryCode: 'EC' }),
      record({ name: 'Productos Alpina', countryCode: 'PE' }),
    ],
    false,
  );
  assert.deepEqual(check.takenCountryCodes, ['CO', 'EC']);
  assert.equal(check.takenEverywhere, false);
  assert.equal(check.known.length, 2);
  assert.match(describeKnownRecords(check), /en HubSpot como «Alpina» \(Colombia, la lleva Ana\)/);
});

test('C · sin país: por el dominio; si tampoco, ya no se busca en ninguno', () => {
  assert.equal(countryCodeFromDomain('alpina.com.co'), 'CO');
  assert.equal(countryCodeFromDomain('alpina.com'), null);
  const byDomain = summarizeNameSearchCheck('Alpina', [record({ name: 'Alpina', domain: 'alpina.com.ec' })], false);
  assert.deepEqual(byDomain.takenCountryCodes, ['EC']);
  const unknown = summarizeNameSearchCheck('Alpina', [record({ name: 'Alpina', domain: 'alpina.com' })], false);
  assert.equal(unknown.takenEverywhere, true);
});

test('C · sin coincidencias: lo dice, y avisa si HubSpot no respondió', () => {
  assert.equal(describeKnownRecords(summarizeNameSearchCheck('Panaca', [], false)), 'No está en SellUp ni en HubSpot.');
  assert.match(describeKnownRecords(summarizeNameSearchCheck('Panaca', [], true)), /HubSpot no respondió/);
});

// ── D ─────────────────────────────────────────────────────────────────────────

const takenAlpina = summarizeNameSearchCheck('Alpina', [record({ name: 'Alpina', countryCode: 'CO' })], false);
const freePanaca = summarizeNameSearchCheck('Panaca', [], false);

test('D · lo que ya está sin países pedidos no se busca; en otros países sólo los libres', () => {
  const request = nameSearchRunRequestSchema.parse({
    searchMode: 'name_search',
    clientRequestId: RUN_ID,
    companies: [{ query: 'Panaca' }, { query: 'Alpina', countryCodes: ['CO', 'EC'] }],
  });
  const { lookups, alreadyKnown } = allowedNameSearchLookups(request, [freePanaca, takenAlpina]);
  assert.deepEqual(lookups, [
    { query: 'Panaca', countryCode: null },
    { query: 'Alpina', countryCode: 'EC' },
  ]);
  assert.deepEqual(alreadyKnown, []);

  const bypass = nameSearchRunRequestSchema.parse({ searchMode: 'name_search', clientRequestId: RUN_ID, companies: [{ query: 'Alpina' }] });
  assert.deepEqual(allowedNameSearchLookups(bypass, [takenAlpina]), { lookups: [], alreadyKnown: ['Alpina'] });
});

test('D · la solicitud tiene tope de fichas (empresa × país)', () => {
  const tooMany = nameSearchRunRequestSchema.safeParse({
    searchMode: 'name_search',
    clientRequestId: RUN_ID,
    companies: [{ query: 'Alpina', countryCodes: ['CO', 'EC', 'PE', 'MX', 'CL', 'AR', 'BO', 'PY', 'UY', 'GT', 'HN'] }],
  });
  assert.equal(tooMany.success, false);
  assert.equal(NAME_SEARCH_MAX_LOOKUPS, 10);
});

function deps(overrides: Partial<NameSearchRunDeps> = {}): NameSearchRunDeps & { imported: unknown[]; resolved: string[] } {
  const imported: unknown[] = [];
  const resolved: string[] = [];
  return {
    imported,
    resolved,
    check: async () => [freePanaca, takenAlpina],
    resolve: async (lookup) => {
      resolved.push(lookupQueryText(lookup));
      return {
        ok: true,
        card: { name: lookup.query, domain: `${lookup.query.toLowerCase()}.com`, description: null, accountId: null, countryCode: 'CO', industryId: null },
      };
    },
    importBatch: async (body) => {
      imported.push(body);
      return { ok: true, batchId: 'batch-1', created: body.candidates.length };
    },
    industries: async () => [],
    report: () => undefined,
    nowMs: () => 0,
    lookupDeadlineAtMs: 1,
    ...overrides,
  };
}

test('D · la corrida: busca sólo lo permitido, en el país pedido, y lo importa con su id', async () => {
  const d = deps();
  const request = nameSearchRunRequestSchema.parse({
    searchMode: 'name_search',
    clientRequestId: RUN_ID,
    companies: [{ query: 'Panaca' }, { query: 'Alpina', countryCodes: ['CO', 'EC'] }],
  });
  const result = await runNameSearch(request, d);
  assert.deepEqual(d.resolved, ['Panaca', 'Alpina en Ecuador']);
  assert.equal(result.ok, true);
  const body = d.imported[0] as { client_request_id: string; candidates: Array<{ country_code?: string }> };
  assert.equal(body.client_request_id, RUN_ID);
  // En otro país manda el país pedido, no el de la ficha.
  assert.deepEqual(body.candidates.map((c) => c.country_code), ['CO', 'EC']);
});

test('D · todas ya estaban: no paga ninguna ficha', async () => {
  const d = deps({ check: async () => [takenAlpina] });
  const request = nameSearchRunRequestSchema.parse({ searchMode: 'name_search', clientRequestId: RUN_ID, companies: [{ query: 'Alpina' }] });
  const result = await runNameSearch(request, d);
  assert.equal(result.ok, false);
  assert.deepEqual(d.resolved, []);
  assert.deepEqual(d.imported, []);
});

test('D · pasado el plazo no se empiezan fichas nuevas', async () => {
  const d = deps({ check: async () => [freePanaca], nowMs: () => 10 });
  const request = nameSearchRunRequestSchema.parse({ searchMode: 'name_search', clientRequestId: RUN_ID, companies: [{ query: 'Panaca' }] });
  const result = await runNameSearch(request, d);
  assert.equal(result.ok, false);
  assert.deepEqual(result.notFound, ['Panaca']);
  assert.deepEqual(d.resolved, []);
});

// ── E ─────────────────────────────────────────────────────────────────────────

test('E · el cuerpo pasa el MISMO esquema que la importación', () => {
  const body = buildNameSearchImportBody(
    [
      {
        lookup: { query: 'alpina', countryCode: null },
        card: { name: 'Alpina', domain: 'alpina.com', description: 'Lácteos', accountId: null, countryCode: 'CO', industryId: 'ind-food' },
      },
    ],
    [{ id: 'ind-food', name: 'Alimentos y bebidas' }],
    RUN_ID,
  );
  const validation = validateImportBatchInput(body);
  assert.equal(validation.ok, true, validation.ok ? '' : validation.message);
  assert.equal(body.import_type, 'name_search');
  const [alpina] = body.candidates;
  assert.equal(alpina.website, 'alpina.com');
  assert.equal(alpina.industry_id, 'ind-food');
  assert.match(alpina.source_evidence ?? '', /«alpina»/);
});

test('E · la ruta de importación nombra el lote y guarda la corrida (Centro de procesos)', () => {
  const route = readFileSync('src/app/api/prospect-batches/create-import-batch/route.ts', 'utf8');
  assert.match(route, /input\.import_type === 'name_search'/);
  assert.match(route, /client_request_id: input\.client_request_id/);
  assert.match(route, /validateImportedCandidatesBatch\(batch\.id/);
  assert.match(route, /scheduleClaudeRescueAfterImport\(/);
  const runRoute = readFileSync('src/app/api/prospect-batches/name-search-runs/route.ts', 'utf8');
  assert.match(runRoute, /from '\.\.\/create-import-batch\/route'/);
});
