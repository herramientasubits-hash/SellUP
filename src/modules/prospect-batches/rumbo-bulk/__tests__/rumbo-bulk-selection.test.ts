/**
 * Propuesta 17-12 — Lista de empresas: con varias marcadas, «Buscar con Rumbo IA» ofrece
 * Árbol, Competidores, Proveedores y Enriquecer en HubSpot, por lotes y sin la tabla.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  RUMBO_BULK_CONCURRENCY,
  RUMBO_BULK_MAX_COMPANIES,
  describeRumboBulkSelectionSkips,
  parseRumboBulkTable,
  resolveBulkRowFromAccount,
  rumboBulkSelectionRows,
  type RumboBulkSelectedAccount,
} from '../rumbo-bulk-core';
import { parseRumboBulkItemState } from '../rumbo-bulk-item-state';
import { createRumboBulkLocalGroup, nextRumboBulkPositions } from '../rumbo-bulk-view';

const read = (path: string) => readFileSync(path, 'utf8');
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function account(n: number, over: Partial<RumboBulkSelectedAccount> = {}): RumboBulkSelectedAccount {
  return { id: uuid(n), name: `Empresa ${n}`, domain: `EMPRESA${n}.COM`, countryCode: 'co', hubspotCompanyId: String(50000 + n), archived: false, ...over };
}

describe('las marcadas son la tabla (2.2, 2.3, 2.4, 2.7)', () => {
  it('35 marcadas → 35 filas con su cuenta, web y país (sin tope de 20)', () => {
    const selection = rumboBulkSelectionRows('competitors', Array.from({ length: 35 }, (_, i) => account(i + 1)));
    assert.equal(selection.rows.length, 35);
    assert.ok(selection.rows.length > RUMBO_BULK_MAX_COMPANIES);
    assert.deepEqual(selection.rows[0], {
      hubspotId: '50001',
      name: 'Empresa 1',
      accountId: uuid(1),
      domain: 'empresa1.com',
      countryCode: 'CO',
    });
    assert.deepEqual([selection.archivedNames, selection.notInHubSpotNames], [[], []]);
  });

  it('la tabla pegada a mano sigue con tope 20', () => {
    const text = Array.from({ length: 21 }, (_, i) => `Empresa ${i + 1}`).join('\n');
    assert.equal(parseRumboBulkTable(text).overLimit, true);
  });

  it('archivadas se saltan en todos los procesos; repetidas se juntan', () => {
    const selection = rumboBulkSelectionRows('corporate_tree', [account(1), account(2, { archived: true }), account(1)]);
    assert.deepEqual(selection.rows.map((r) => r.accountId), [uuid(1)]);
    assert.deepEqual(selection.archivedNames, ['Empresa 2']);
  });

  it('Enriquecer salta las que no están vinculadas a HubSpot; Árbol/Competidores/Proveedores no', () => {
    const accounts = [account(1), account(2, { hubspotCompanyId: null }), account(3, { hubspotCompanyId: '' }), account(4, { archived: true })];
    const enrich = rumboBulkSelectionRows('hubspot_enrichment', accounts);
    assert.deepEqual(enrich.rows.map((r) => r.name), ['Empresa 1']);
    assert.deepEqual(enrich.notInHubSpotNames, ['Empresa 2', 'Empresa 3']);
    assert.equal(
      describeRumboBulkSelectionSkips('hubspot_enrichment', enrich),
      '1 se enriquece · 2 no están vinculadas a HubSpot y se saltan (Empresa 2, Empresa 3) · 1 archivada se salta (Empresa 4)',
    );
    const suppliers = rumboBulkSelectionRows('suppliers', accounts);
    assert.deepEqual(suppliers.rows.map((r) => r.name), ['Empresa 1', 'Empresa 2', 'Empresa 3']);
    assert.equal(suppliers.rows[1].hubspotId, null, 'sin ID corre con nombre y web');
    assert.equal(describeRumboBulkSelectionSkips('suppliers', suppliers), '3 se buscan · 1 archivada se salta (Empresa 4)');
    assert.equal(describeRumboBulkSelectionSkips('competitors', rumboBulkSelectionRows('competitors', [account(1)])), null);
  });

  it('35 marcadas → un solo grupo con 35 empresas, 2 a la vez', () => {
    const selection = rumboBulkSelectionRows('corporate_tree', Array.from({ length: 35 }, (_, i) => account(i + 1)));
    const group = createRumboBulkLocalGroup({ id: uuid(99), answers: { mode: 'corporate_tree', branches: ['subsidiary'], countryCodes: ['CO'] }, rows: selection.rows, createdAt: '2026-12-17T12:00:00Z' });
    assert.equal(group.items.length, 35);
    assert.equal(group.items[34].input.accountId, uuid(35));
    assert.equal(nextRumboBulkPositions(group).length, RUMBO_BULK_CONCURRENCY);
  });
});

describe('filas con cuenta: no se re-resuelven (2.3)', () => {
  const row = { hubspotId: '123', name: 'Bimbo', accountId: uuid(1), domain: 'bimbo.com', countryCode: 'MX' };

  it('se usa la cuenta tal cual (id, web, país, HubSpot y responsable)', () => {
    const resolution = resolveBulkRowFromAccount(row, {
      id: uuid(1),
      name: 'Grupo Bimbo',
      domain: 'GrupoBimbo.com',
      countryCode: 'MX',
      hubspotCompanyId: '50517964104',
      ownerName: 'Ana',
      archived: false,
    });
    assert.ok(resolution.ok);
    assert.deepEqual(resolution.company, {
      hubspotId: '50517964104',
      name: 'Grupo Bimbo',
      aliases: [],
      domains: ['grupobimbo.com'],
      countryCode: 'MX',
      accountId: uuid(1),
      ownerName: 'Ana',
      note: null,
    });
  });

  it('la cuenta ya no existe o está archivada → no se busca', () => {
    assert.equal(resolveBulkRowFromAccount(row, null).ok, false);
    const archived = resolveBulkRowFromAccount(row, { id: uuid(1), name: 'B', domain: null, countryCode: null, hubspotCompanyId: null, ownerName: null, archived: true });
    assert.ok(!archived.ok && /archivada/.test(archived.message));
  });

  it('el servidor resuelve por la cuenta antes de buscar por ID o nombre', () => {
    const source = read('src/modules/prospect-batches/rumbo-bulk/rumbo-bulk-resolve.server.ts');
    const fn = source.slice(source.indexOf('export async function resolveBulkReferenceRow'));
    assert.ok(fn.indexOf('if (row.accountId)') < fn.indexOf('readById('), 'la cuenta va primero');
    assert.match(fn, /resolveBulkRowFromAccount\(row, account\)/);
  });

  it('lo que llega del navegador: la cuenta viaja validada', () => {
    const state = parseRumboBulkItemState({ position: 30, input: { name: 'Bimbo', accountId: uuid(1), domain: 'BIMBO.COM', countryCode: 'MX' } });
    assert.deepEqual(state?.input, { hubspotId: null, name: 'Bimbo', accountId: uuid(1), domain: 'bimbo.com', countryCode: 'MX' });
    const bad = parseRumboBulkItemState({ position: 0, input: { name: 'Bimbo', accountId: "x');--", countryCode: 'mexico' } });
    assert.deepEqual(bad?.input, { hubspotId: null, name: 'Bimbo' });
  });
});

describe('cableado (estático)', () => {
  it('la Lista de empresas abre el flujo por lotes con las marcadas y sin el corte de Growth', () => {
    const table = read('src/components/accounts/accounts-data-table-client.tsx');
    assert.doesNotMatch(table, /canEnrichBulk/);
    assert.doesNotMatch(table, /es del equipo de Growth/);
    assert.match(table, /requestOpenRumboBulkInChat\(\{ mode, selection: rumboBulkSelectionRows\(mode, accounts\)/);
    assert.match(table, /readContactSearchAccessAction/);
    assert.doesNotMatch(read('src/app/(sellup)/accounts/page.tsx'), /canEnrichBulk/);
  });

  it('el flujo con las marcadas salta la tabla y «Volver» en la primera pregunta cierra', () => {
    const wizard = read('src/components/prospect-batches/rumbo-bulk/rumbo-bulk-wizard.tsx');
    assert.match(wizard, /React\.useState<Step>\(\(\) => \(selection \? afterTable\(\) : 'table'\)\)/);
    assert.match(wizard, /const backToStart = \(\) => \(selection \? onBack\(\) : setStep\('table'\)\)/);
    const step = read('src/components/prospect-batches/chat-wizard/wizard-active-step.tsx');
    assert.match(step, /selection=\{bulkSelection\}/);
    assert.match(step, /onBulkPrefillExit\?\.\(\)/);
    assert.match(read('src/components/prospect-batches/generate-ai-batch-drawer.tsx'), /AGENT_CHAT_OPEN_RUMBO_BULK_EVENT/);
  });

  it('contactos: se revisa por empresa con la regla del servidor y se revalida al lanzar', () => {
    const actions = read('src/modules/contact-enrichment/actions.ts');
    const read1 = actions.slice(actions.indexOf('export async function readContactSearchAccessAction'));
    assert.match(read1.slice(0, 800), /filterAccountIdsInScope\(requestedIds\)/);
    const create = actions.slice(actions.indexOf('export async function createBulkContactEnrichmentRunAction'));
    assert.match(create.slice(0, 2000), /filterAccountIdsInScope\(requestedIds\)/, 'al lanzar se vuelve a filtrar');
  });

  it('la ruta del paso acepta lotes de más de 20 (guarda técnica, no tope de producto)', () => {
    const route = read('src/app/api/prospect-batches/rumbo-bulk-step/route.ts');
    assert.match(route, /RUMBO_BULK_MAX_SELECTED_COMPANIES/);
    assert.doesNotMatch(route, /RUMBO_BULK_MAX_COMPANIES\b/);
  });
});
