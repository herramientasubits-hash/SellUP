import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildClaudeSizeLabel, withClaudeSizeLabel } from '../rescue-patch';

const range = { min: 51, max: 200, quote: 'Tamaño de la empresa: 51-200', sourceUrl: 'https://x', confidence: 0.9, verification: 'quote_verified', status: 'estimated' } as const;

test('rango de Claude en texto legible', () => {
  assert.equal(buildClaudeSizeLabel(range), '51-200 empleados (según la web, Claude)');
  assert.equal(buildClaudeSizeLabel({ ...range, max: null }), '51+ empleados (según la web, Claude)');
  assert.equal(buildClaudeSizeLabel(null), null);
});

test('sin ningún tamaño: se muestra el rango de Claude', () => {
  const out = withClaudeSizeLabel({ metadata: {} }, { employee_count: null, company_size: null }, range);
  assert.equal(out.company_size, '51-200 empleados (según la web, Claude)');
});

test('nunca pisa un tamaño ya conocido ni el número que el rescate pone', () => {
  assert.equal(withClaudeSizeLabel({ metadata: {} }, { employee_count: 300 }, range).company_size, undefined);
  assert.equal(withClaudeSizeLabel({ metadata: {} }, { company_size: '201-500' }, range).company_size, undefined);
  assert.equal(withClaudeSizeLabel({ metadata: {}, employee_count: 51 }, {}, range).company_size, undefined);
});
