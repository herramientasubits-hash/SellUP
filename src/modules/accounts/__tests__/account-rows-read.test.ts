// LISTA-COMPLETA-1 (16-12): la Lista de empresas decía «200 empresas» habiendo 735, y buscar
// «Moderna» (creada antes del Llamatón) no la encontraba.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readAllAccountRows } from '../account-rows-read';

const ROWS = Array.from({ length: 2350 }, (_, i) => ({ id: `a${i}`, name: i === 2349 ? 'Moderna alimentos' : `Empresa ${i}` }));

describe('readAllAccountRows', () => {
  it('trae todas las empresas aunque la API corte en 1.000 por pedido', async () => {
    const asked: Array<[number, number]> = [];
    const result = await readAllAccountRows<{ id: string; name: string }>(async (from, to) => {
      asked.push([from, to]);
      return { data: ROWS.slice(from, Math.min(to + 1, from + 1000)), error: null };
    });
    assert.equal(result.error, null);
    assert.equal(result.rows.length, 2350);
    assert.equal(result.rows.at(-1)?.name, 'Moderna alimentos');
    assert.deepEqual(asked, [[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it('con pocas empresas hace un solo pedido', async () => {
    let calls = 0;
    const result = await readAllAccountRows(async (from, to) => {
      calls += 1;
      return { data: ROWS.slice(0, 67).slice(from, to + 1), error: null };
    });
    assert.equal(result.rows.length, 67);
    assert.equal(calls, 1);
  });

  it('no repite una empresa si entra otra entre dos páginas', async () => {
    const pages = [[{ id: 'a' }, { id: 'b' }], [{ id: 'b' }]];
    const result = await readAllAccountRows(async (from) => ({ data: pages[from / 2], error: null }), 2);
    assert.deepEqual(result.rows, [{ id: 'a' }, { id: 'b' }]);
  });

  it('un error conserva su código y no devuelve filas a medias', async () => {
    const failure = { message: 'column does not exist', code: '42703' };
    const result = await readAllAccountRows(
      async (from) => (from === 0 ? { data: [{ id: 'a' }], error: null } : { data: null, error: failure }),
      1,
    );
    assert.deepEqual(result, { rows: [], error: failure });
  });
});

describe('lecturas de empresas (código)', () => {
  const source = readFileSync(join(__dirname, '..', 'actions.ts'), 'utf8');
  const body = (name: string) => {
    const start = source.indexOf(`export async function ${name}(`);
    assert.ok(start >= 0, name);
    return source.slice(start, source.indexOf('\nexport async function ', start + 1));
  };

  for (const name of ['getAccountsList', 'getActiveAccountsForPicker', 'getAccountsSummary']) {
    it(`${name}: lee todas, sin tope fijo, y respeta el alcance`, () => {
      const code = body(name);
      assert.match(code, /readAllAccountRows/);
      assert.doesNotMatch(code, /\.limit\(/);
      assert.match(code, /\.order\('id'/);
      assert.match(code, /resolveAccountScopeIds\(\)/);
      assert.match(code, /ownerOrClause\(scopeIds\)/);
    });
  }
});
