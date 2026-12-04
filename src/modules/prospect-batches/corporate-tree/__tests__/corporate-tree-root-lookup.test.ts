import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  corporateTreeCountryCode,
  corporateTreeHubSpotHitDetail,
  corporateTreeLookupQuery,
  corporateTreeRootFromHubSpot,
} from '../corporate-tree-root-lookup';
import type { HubSpotCompanyHit } from '@/modules/hubspot-lookup/types';

function hit(overrides: Partial<HubSpotCompanyHit> = {}): HubSpotCompanyHit {
  return {
    id: '50517964104',
    name: 'Grupo Mariposa',
    domain: 'grupomariposa.com',
    website: 'https://grupomariposa.com',
    country: 'Guatemala',
    city: 'Ciudad de Guatemala',
    region: null,
    industry: null,
    employees: null,
    taxId: null,
    ownerId: '1',
    lifecycle: null,
    phone: null,
    linkedinUrl: null,
    description: null,
    createdAt: null,
    lastActivityAt: null,
    contactsCount: null,
    sellup: { status: 'none' },
    ownerName: 'Ana',
    ...overrides,
  };
}

test('un nombre se busca tal cual y deja buscar sólo por el nombre', () => {
  assert.deepEqual(corporateTreeLookupQuery('  Cap   Cana '), { query: 'Cap Cana', identifierOnly: false });
});

test('un ID de HubSpot (caso 50517964104) se busca como ID y no vale como nombre', () => {
  assert.deepEqual(corporateTreeLookupQuery('50517964104'), { query: '50517964104', identifierOnly: true });
});

test('un enlace de LinkedIn se busca por su nombre corto, no como nombre de empresa', () => {
  assert.deepEqual(corporateTreeLookupQuery('https://www.linkedin.com/company/somoscbc/home/'), {
    query: 'somoscbc',
    identifierOnly: true,
  });
  assert.deepEqual(corporateTreeLookupQuery('linkedin.com/company/grupo-mariposa'), { query: 'grupo mariposa', identifierOnly: true });
});

test('un enlace a la ficha de HubSpot se busca por su ID', () => {
  assert.deepEqual(corporateTreeLookupQuery('https://app.hubspot.com/contacts/123456/record/0-2/9385404002'), {
    query: '9385404002',
    identifierOnly: true,
  });
});

test('lo muy corto no se busca', () => {
  assert.equal(corporateTreeLookupQuery('ab'), null);
  assert.equal(corporateTreeLookupQuery('   '), null);
});

test('el país de HubSpot (nombre o código) pasa a código del árbol; lo desconocido queda en null', () => {
  assert.equal(corporateTreeCountryCode('Guatemala'), 'GT');
  assert.equal(corporateTreeCountryCode('República Dominicana'), 'DO');
  assert.equal(corporateTreeCountryCode('co'), 'CO');
  assert.equal(corporateTreeCountryCode('Narnia'), null);
  assert.equal(corporateTreeCountryCode(null), null);
});

test('la ficha elegida da nombre, web y país; la empresa de SellUp sólo si es visible', () => {
  assert.deepEqual(corporateTreeRootFromHubSpot(hit()), {
    name: 'Grupo Mariposa',
    website: 'https://grupomariposa.com',
    countryCode: 'GT',
    accountId: null,
  });
  const visible = corporateTreeRootFromHubSpot(hit({ sellup: { status: 'visible', id: '756c9736-66e3-4c7b-a671-5042092a53f4' } }));
  assert.equal(visible.accountId, '756c9736-66e3-4c7b-a671-5042092a53f4');
  const other = corporateTreeRootFromHubSpot(hit({ sellup: { status: 'other_owner', ownerName: 'Luis' } }));
  assert.equal(other.accountId, null);
  const domainOnly = corporateTreeRootFromHubSpot(hit({ website: null, domain: 'capcana.com' }));
  assert.equal(domainOnly.website, 'https://capcana.com');
});

test('el detalle deja reconocer la ficha: web, país, responsable e ID', () => {
  assert.equal(
    corporateTreeHubSpotHitDetail(hit({ sellup: { status: 'visible', id: 'x' } })),
    'grupomariposa.com · Ciudad de Guatemala, Guatemala · Responsable: Ana · Ya en SellUp · ID 50517964104',
  );
  assert.equal(corporateTreeHubSpotHitDetail(hit({ domain: null, city: null, country: null, ownerName: null })), 'Sin responsable · ID 50517964104');
});

test('el panel del árbol busca en HubSpot antes de pedir las ramas', () => {
  const flow = readFileSync('src/components/prospect-batches/corporate-tree/corporate-tree-flow.tsx', 'utf8');
  assert.match(flow, /fetchHubSpotSearch\(parsed\.query/);
  assert.match(flow, /setStep\('pick'\)/);
  assert.match(flow, /corporateTreeRootFromHubSpot\(hit\)/);
  // Lo escrito ya no pasa directo a «Ramas» sin confirmar.
  assert.doesNotMatch(flow, /setRoot\(\{ name: name\.slice/);
});
