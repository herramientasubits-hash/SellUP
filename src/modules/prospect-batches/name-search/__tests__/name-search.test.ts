/**
 * A1-NAME-SEARCH-1 — «Empresas por nombre»: leer lo escrito y armar el cuerpo de la
 * importación. Puras: sin red ni base de datos.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  NAME_SEARCH_MAX_COMPANIES,
  buildNameSearchBatchName,
  buildNameSearchImportBody,
  nameSearchMatchMissingIndustry,
  parseNameSearchInput,
  type NameSearchMatch,
} from '../name-search';
import { validateImportBatchInput } from '../../import-batch-schema';

const INDUSTRIES = [
  { id: 'ind-food', name: 'Alimentos y bebidas' },
  { id: 'ind-tour', name: 'Turismo y hotelería' },
];

function match(partial: Partial<NameSearchMatch['card']> & { name: string }, query = partial.name): NameSearchMatch {
  return {
    query,
    industryId: null,
    card: {
      domain: null,
      description: null,
      accountId: null,
      countryCode: null,
      industryId: null,
      ...partial,
    },
  };
}

test('una empresa por línea, con viñetas y numeración', () => {
  const parsed = parseNameSearchInput('1. Alpina\n- Postobón\n• Grupo Puntacana\n');
  assert.deepEqual(parsed.names, ['Alpina', 'Postobón', 'Grupo Puntacana']);
  assert.equal(parsed.overflow, 0);
});

test('varias en una línea separadas por comas o punto y coma, sin repetidas', () => {
  const parsed = parseNameSearchInput('Alpina, postobon; ALPINA ; Postobón');
  assert.deepEqual(parsed.names, ['Alpina', 'postobon']);
});

test('se queda con el tope y cuenta las que sobran', () => {
  const text = Array.from({ length: NAME_SEARCH_MAX_COMPANIES + 2 }, (_, i) => `Empresa ${i + 1}`).join('\n');
  const parsed = parseNameSearchInput(text);
  assert.equal(parsed.names.length, NAME_SEARCH_MAX_COMPANIES);
  assert.equal(parsed.overflow, 2);
});

test('descarta lo demasiado corto', () => {
  const parsed = parseNameSearchInput('A\nAlpina');
  assert.deepEqual(parsed.names, ['Alpina']);
  assert.equal(parsed.invalid, 1);
});

test('nombre del lote: hasta tres empresas y «y N más»', () => {
  assert.equal(buildNameSearchBatchName(['Alpina'], '04 dic 2026'), 'Búsqueda por nombre · Alpina · 04 dic 2026');
  assert.equal(
    buildNameSearchBatchName(['A1', 'B2', 'C3', 'D4', 'E5'], '04 dic 2026'),
    'Búsqueda por nombre · A1, B2, C3 y 2 más · 04 dic 2026',
  );
});

test('falta industria si ni la ficha ni la persona la eligieron', () => {
  const m = match({ name: 'Alpina' });
  assert.equal(nameSearchMatchMissingIndustry(m), true);
  assert.equal(nameSearchMatchMissingIndustry({ ...m, industryId: 'ind-food' }), false);
  assert.equal(nameSearchMatchMissingIndustry(match({ name: 'Alpina', industryId: 'ind-food' })), false);
});

test('el cuerpo pasa el MISMO esquema que la importación, con web, país e industria', () => {
  const body = buildNameSearchImportBody(
    [
      match({ name: 'Alpina', domain: 'alpina.com', countryCode: 'CO', industryId: 'ind-food', description: 'Lácteos' }, 'alpina'),
      { ...match({ name: 'Grupo Puntacana', countryCode: 'DO' }), industryId: 'ind-tour' },
    ],
    INDUSTRIES,
  );
  const validation = validateImportBatchInput(body);
  assert.equal(validation.ok, true, validation.ok ? '' : validation.message);
  assert.equal(body.import_type, 'name_search');
  assert.equal(body.total_rows, 2);
  const [alpina, puntacana] = body.candidates;
  assert.equal(alpina.website, 'alpina.com');
  assert.equal(alpina.country_code, 'CO');
  assert.equal(alpina.industry_id, 'ind-food');
  assert.equal(alpina.industry, 'Alimentos y bebidas');
  assert.match(alpina.source_evidence ?? '', /«alpina»/);
  // La industria elegida a mano gana cuando la ficha no trajo una.
  assert.equal(puntacana.industry_id, 'ind-tour');
  assert.equal(puntacana.website, undefined);
});

test('la ruta nombra el lote como búsqueda por nombre (mismo camino que importar)', () => {
  const route = readFileSync('src/app/api/prospect-batches/create-import-batch/route.ts', 'utf8');
  assert.match(route, /input\.import_type === 'name_search'/);
  assert.match(route, /buildNameSearchBatchName\(/);
  // Sigue pasando por la validación y el rescate de siempre.
  assert.match(route, /validateImportedCandidatesBatch\(batch\.id/);
  assert.match(route, /scheduleClaudeRescueAfterImport\(/);
});
