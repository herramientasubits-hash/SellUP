// 🔴 Decisión 3 (10-12): el ensayo es sólo lectura — 0 cambios en SellUp y en HubSpot, sin
// Claude, sin Apollo y sin avisos. Esta guarda falla si alguien le agrega una escritura.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../../../..');
const code = (p: string) =>
  fs.readFileSync(path.join(root, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const SHADOW_FILES = [
  'src/modules/llamaton/llamaton-shadow.server.ts',
  'src/modules/llamaton/llamaton-hubspot.server.ts',
  'src/modules/llamaton/actions.ts',
];

describe('llamatón · el ensayo no escribe nada', () => {
  for (const file of SHADOW_FILES) {
    it(`${file}: sin escrituras en la base`, () => {
      assert.doesNotMatch(code(file), /\.(insert|update|upsert|delete)\(/);
      assert.doesNotMatch(code(file), /\.rpc\(/);
    });
    it(`${file}: sin escrituras en HubSpot ni proveedores con costo`, () => {
      const source = code(file);
      assert.doesNotMatch(source, /method:\s*'(PATCH|PUT|DELETE)'/);
      for (const banned of [
        'hubspot-company-update',
        'updateHubSpotCompanyProperties',
        'completeAccountProfile',
        'syncAccountFromHubSpotProfile',
        'enrichAccountWithOfficialSources',
        'notifySlackUsers',
        'apollo',
        'lusha',
        'classifyWithClaude',
      ]) {
        assert.ok(!source.toLowerCase().includes(banned.toLowerCase()), `${file} no debe usar ${banned}`);
      }
    });
  }

  it('el único POST a HubSpot es la búsqueda de empresas (leer)', () => {
    const source = code('src/modules/llamaton/llamaton-hubspot.server.ts');
    const posts = source.match(/method:\s*'POST'/g) ?? [];
    assert.equal(posts.length, 1);
    assert.match(source, /\/crm\/v3\/objects\/companies\/search/);
  });
});
