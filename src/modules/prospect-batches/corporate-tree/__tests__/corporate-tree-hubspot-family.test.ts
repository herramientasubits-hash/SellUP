import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildCorporateTreeHubSpotItems,
  groupCorporateTreeHubSpotItems,
  hasCorporateTreeContent,
  readHubSpotCompanyAssociations,
  type HubSpotAssociatedCompanyRaw,
} from '../corporate-tree-hubspot-family';

const read = (rel: string) => readFileSync(rel, 'utf8');

function company(id: string, name: string, parentCompanyId: string | null = null): HubSpotAssociatedCompanyRaw {
  return { id, name, domain: `${name.toLowerCase().replace(/\s+/g, '')}.com`, country: 'Guatemala', lifecycle: null, ownerId: '7', parentCompanyId };
}

test('lee las asociaciones v4: una fila por empresa, sin las etiquetas de padre/hija', () => {
  const body = {
    results: [
      { toObjectId: 22428928149, associationTypes: [{ category: 'HUBSPOT_DEFINED', typeId: 14, label: 'Parent Company' }] },
      { toObjectId: '1117128460', associationTypes: [{ category: 'HUBSPOT_DEFINED', typeId: 13, label: 'Child Company' }] },
      { toObjectId: '540084567', associationTypes: [{ category: 'USER_DEFINED', typeId: 99, label: 'Socio' }, { typeId: 279, label: null }] },
      { toObjectId: 'no-numérico', associationTypes: [] },
    ],
  };
  assert.deepEqual(readHubSpotCompanyAssociations(body), [
    { toObjectId: '22428928149', labels: [] },
    { toObjectId: '1117128460', labels: [] },
    { toObjectId: '540084567', labels: ['Socio'] },
  ]);
  assert.deepEqual(readHubSpotCompanyAssociations(null), []);
});

test('matriz = la que la empresa apunta como padre; filial = la que la apunta a ella; el resto, asociada', () => {
  const items = buildCorporateTreeHubSpotItems({
    selfId: '50517964104',
    selfParentId: '22428928149',
    associations: [{ toObjectId: '540084567', labels: ['Socio'] }],
    companies: [
      company('1117128460', 'CBC', '50517964104'),
      company('22428928149', 'Grupo Mariposa Holding'),
      company('540084567', 'Postobón'),
      company('50517964104', 'Grupo Mariposa'),
    ],
    ownerNames: new Map([['7', 'Andrea López']]),
    sellupAccountIds: new Map([['1117128460', 'acc-cbc']]),
  });
  assert.deepEqual(
    items.map((i) => [i.name, i.relation, i.label, i.sellupAccountId, i.ownerName]),
    [
      ['Grupo Mariposa Holding', 'parent', null, null, 'Andrea López'],
      ['CBC', 'child', null, 'acc-cbc', 'Andrea López'],
      ['Postobón', 'associated', 'Socio', null, 'Andrea López'],
    ],
  );
  assert.deepEqual(
    groupCorporateTreeHubSpotItems(items).map((g) => [g.label, g.items.length]),
    [
      ['Matriz en HubSpot', 1],
      ['Filiales en HubSpot', 1],
      ['Otras asociadas en HubSpot', 1],
    ],
  );
});

test('sin árboles ni asociadas en HubSpot no hay pestaña; con cualquiera de las dos, sí', () => {
  assert.equal(hasCorporateTreeContent({ trees: [] }), false);
  assert.equal(hasCorporateTreeContent({ trees: [], hubspot: { status: 'none' } }), false);
  assert.equal(hasCorporateTreeContent({ trees: [], hubspot: { status: 'unavailable' } }), false);
  assert.equal(hasCorporateTreeContent({ trees: [], hubspot: { status: 'ok', hubspotCompanyId: '1', items: [] } }), false);
  assert.equal(hasCorporateTreeContent({ trees: [{}] }), true);
  const one = buildCorporateTreeHubSpotItems({
    selfId: '1',
    selfParentId: null,
    associations: [],
    companies: [company('2', 'Filial', '1')],
    ownerNames: new Map(),
    sellupAccountIds: new Map(),
  });
  assert.equal(hasCorporateTreeContent({ trees: [], hubspot: { status: 'ok', hubspotCompanyId: '1', items: one } }), true);
});

test('la pestaña se llama «Árbol» en la ficha de «Por revisar» y sólo aparece si hay algo', () => {
  const sheet = read('src/components/prospect-batches/candidate-detail-sheet.tsx');
  assert.match(sheet, /\{corporateTree\.visible && \(\s*<TabsTrigger value="asociaciones"><GitBranch className="h-4 w-4" \/> Árbol<\/TabsTrigger>/);
  assert.doesNotMatch(sheet, /> Asociaciones</);
});

test('en la ficha de la empresa «Árbol» sale siempre, con «Buscar árbol» (propuesta 08-12)', () => {
  const drawer = read('src/components/accounts/account-detail-sheet.tsx');
  assert.doesNotMatch(drawer, /\{corporateTree\.visible && \(\s*<TabsTrigger value="asociaciones">/);
  assert.match(drawer, /<TabsTrigger value="asociaciones"><GitBranch className="h-4 w-4" \/> Árbol<\/TabsTrigger>/);
});

test('la ruta trae las asociadas de HubSpot por la ficha de la empresa (candidata o cuenta)', () => {
  const route = read('src/app/api/prospect-batches/corporate-tree-runs/associations/route.ts');
  assert.match(route, /select\('batch_id, matched_hubspot_company_id'\)/);
  assert.match(route, /loadCorporateTreeHubSpotFamily\(lookup\.hubspotCompanyId\)/);
});

test('las asociadas se leen de HubSpot sin escribir: GET y lecturas por lotes', () => {
  const server = read('src/server/integrations/hubspot-lookup/hubspot-lookup.server.ts');
  const fn = server.slice(server.indexOf('export async function readHubSpotCompanyFamily'), server.indexOf('// ── Dueños y etapas'));
  assert.match(fn, /hubspotGet\(token, `\/crm\/v4\/objects\/companies\/\$\{encodeURIComponent\(companyId\)\}\/associations\/companies/);
  assert.match(fn, /batchRead\(token, 'companies'/);
  assert.doesNotMatch(fn, /hubspotPost|method:/);
});
