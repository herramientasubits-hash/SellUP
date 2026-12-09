/**
 * «Ver en HubSpot» en el árbol (Bryan 09-12): pestaña Árbol (cuenta y «Por revisar»),
 * árbol del lote en «Búsquedas», tabla del lote y cabecera de la ficha de «Por revisar».
 * El botón usa el primer Company ID que haya (asociación → empresa del lote → su cuenta)
 * y la etiqueta de estado NO cambia.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildCorporateTreeViews,
  describeCorporateTreeItemStatus,
  pickHubSpotLinkId,
  type CorporateTreeRelationshipRecord,
} from '../corporate-tree-associations';
import { groupBatchCandidatesByTreeRelation, type CorporateTreeBatchCandidateInput } from '../corporate-tree-batch-groups';

const read = (rel: string) => readFileSync(rel, 'utf8');

function rec(over: Partial<CorporateTreeRelationshipRecord>): CorporateTreeRelationshipRecord {
  return {
    batch_id: 'b1',
    root_name: 'Smart Fit',
    root_candidate_id: null,
    root_account_id: null,
    related_candidate_id: null,
    related_name: 'Smart Fit Perú',
    related_country_code: 'PE',
    relation_type: 'other_country',
    relation_detail: null,
    evidence_url: null,
    matched_hubspot_company_id: null,
    created_at: '2026-12-09T00:00:00Z',
    ...over,
  };
}

function cand(over: Partial<CorporateTreeBatchCandidateInput>): CorporateTreeBatchCandidateInput {
  return {
    id: 'c1',
    name: 'Smart Fit Perú',
    country_code: 'PE',
    status: 'needs_review',
    matched_hubspot_company_id: null,
    metadata: { corporate_tree: { relation: 'other_country' } },
    ...over,
  };
}

describe('pickHubSpotLinkId', () => {
  it('toma el primer Company ID válido, en orden', () => {
    assert.equal(pickHubSpotLinkId(null, ' 123 ', '456'), '123');
    assert.equal(pickHubSpotLinkId(undefined, '', '456'), '456');
    assert.equal(pickHubSpotLinkId(789), '789');
  });
  it('descarta lo que no es un ID de HubSpot', () => {
    assert.equal(pickHubSpotLinkId('abc', 'x;drop', '1'.repeat(21)), null);
    assert.equal(pickHubSpotLinkId(), null);
  });
});

describe('Pestaña Árbol (cuenta y «Por revisar»)', () => {
  it('la asociación con ID lo usa para el botón y sigue «Ya en HubSpot»', () => {
    const [view] = buildCorporateTreeViews([rec({ matched_hubspot_company_id: '111', related_candidate_id: 'c1' })], 'x', new Map([['c1', 'duplicate']]), new Map([['c1', '222']]));
    const item = view.groups[0].items[0];
    assert.equal(item.hubspotLinkId, '111');
    assert.equal(describeCorporateTreeItemStatus(item), 'Ya en HubSpot');
  });

  it('«Por revisar», «Ya en SellUp» y «Aprobada» sin ID en la asociación toman el de la empresa o su cuenta, sin cambiar la etiqueta', () => {
    const records = [
      rec({ related_candidate_id: 'rev', related_name: 'Smart Fit Perú' }),
      rec({ related_candidate_id: 'dup', related_name: 'Smart Fit Chile' }),
      rec({ related_candidate_id: 'ok', related_name: 'Smart Fit México' }),
    ];
    const status = new Map([
      ['rev', 'needs_review'],
      ['dup', 'duplicate'],
      ['ok', 'converted_to_account'],
    ]);
    const ids = new Map([
      ['rev', '301'],
      ['dup', '302'],
      ['ok', '303'],
    ]);
    const items = buildCorporateTreeViews(records, 'x', status, ids)[0].groups[0].items;
    const byName = Object.fromEntries(items.map((i) => [i.name, i]));
    assert.equal(byName['Smart Fit Perú'].hubspotLinkId, '301');
    assert.equal(describeCorporateTreeItemStatus(byName['Smart Fit Perú']), 'Por revisar');
    assert.equal(byName['Smart Fit Chile'].hubspotLinkId, '302');
    assert.equal(describeCorporateTreeItemStatus(byName['Smart Fit Chile']), 'Ya en SellUp');
    assert.equal(byName['Smart Fit México'].hubspotLinkId, '303');
    assert.equal(describeCorporateTreeItemStatus(byName['Smart Fit México']), 'Aprobada');
  });

  it('«No entró al lote» sin ID no lleva botón', () => {
    const [view] = buildCorporateTreeViews([rec({})], 'x', new Map());
    assert.equal(view.groups[0].items[0].hubspotLinkId, null);
    assert.equal(describeCorporateTreeItemStatus(view.groups[0].items[0]), 'No entró al lote');
  });

  it('la ruta lee el ID de la empresa y el de su cuenta (sin llamar a HubSpot)', () => {
    const route = read('src/app/api/prospect-batches/corporate-tree-runs/associations/route.ts');
    assert.match(route, /matched_hubspot_company_id, converted_account_id/);
    assert.match(route, /from\('accounts'\)\.select\('id, hubspot_company_id'\)/);
    assert.match(route, /buildCorporateTreeViews\(records, lookup\.self, statusById, await loadHubSpotIdByCandidateId/);
  });

  it('cada fila del árbol y de «En HubSpot» pinta «Ver en HubSpot» al lado del nombre', () => {
    const tab = read('src/components/prospect-batches/corporate-tree/candidate-corporate-tree-tab.tsx');
    assert.match(tab, /<ViewCompanyInHubSpotRowButton hubspotCompanyId=\{item\.hubspotLinkId\} companyName=\{item\.name\} \/>/);
    assert.match(tab, /<ViewCompanyInHubSpotRowButton hubspotCompanyId=\{item\.hubspotCompanyId\} companyName=\{item\.name\} \/>/);
  });
});

describe('«Búsquedas»: árbol del lote', () => {
  it('orden: asociación → empresa → cuenta; la etiqueta no cambia', () => {
    const rels = [
      { related_candidate_id: 'a', related_name: 'A', related_country_code: 'PE', relation_type: 'other_country', relation_detail: null, evidence_url: null, matched_hubspot_company_id: '10' },
    ];
    const groups = groupBatchCandidatesByTreeRelation(
      [
        cand({ id: 'a', name: 'A', matched_hubspot_company_id: '20' }),
        cand({ id: 'b', name: 'B', matched_hubspot_company_id: '30', status: 'needs_review' }),
        cand({ id: 'c', name: 'C', status: 'converted_to_account' }),
        cand({ id: 'd', name: 'D', status: 'duplicate' }),
      ],
      rels,
      new Map([['c', '40']]),
    );
    const byName = Object.fromEntries(groups.flatMap((g) => g.items).map((i) => [i.name, i]));
    assert.equal(byName.A.hubspotLinkId, '10');
    assert.equal(byName.B.hubspotLinkId, '30');
    assert.equal(byName.C.hubspotLinkId, '40');
    assert.equal(byName.C.statusLabel, 'Aprobada');
    assert.equal(byName.D.hubspotLinkId, null);
    assert.equal(byName.D.statusLabel, 'Ya en SellUp');
  });

  it('una fila que no entró al lote pero tiene ID en la asociación lleva botón', () => {
    const groups = groupBatchCandidatesByTreeRelation([], [
      { related_candidate_id: null, related_name: 'O2', related_country_code: 'CL', relation_type: 'subsidiary', relation_detail: null, evidence_url: null, matched_hubspot_company_id: '55' },
    ]);
    assert.equal(groups[0].items[0].hubspotLinkId, '55');
  });

  it('la página del lote lee el ID de las cuentas y el árbol pinta el botón', () => {
    const page = read('src/app/(sellup)/prospect-batches/[batchId]/page.tsx');
    assert.match(page, /loadConvertedAccountHubSpotIds\(candidates\)/);
    assert.match(page, /accountHubSpotIds=\{corporateTreeAccountHubSpotIds\}/);
    const list = read('src/components/prospect-batches/corporate-tree/corporate-tree-hierarchy-list.tsx');
    assert.match(list, /<ViewCompanyInHubSpotRowButton hubspotCompanyId=\{item\.hubspotLinkId\} companyName=\{item\.name\} \/>/);
  });
});

describe('Tabla del lote y cabecera de «Por revisar»', () => {
  it('la tabla pinta el botón junto al nombre cuando la empresa está en HubSpot', () => {
    const table = read('src/components/prospect-batches/candidates-table-client.tsx');
    assert.match(table, /<ViewCompanyInHubSpotRowButton hubspotCompanyId=\{c\.matched_hubspot_company_id\} companyName=\{c\.name\} \/>/);
  });

  it('la ficha de «Por revisar» pone «Ver en HubSpot» junto al nombre', () => {
    const sheet = read('src/components/prospect-batches/candidate-detail-sheet.tsx');
    assert.match(sheet, /titleBadge=\{<ViewCompanyInHubSpotButton hubspotCompanyId=\{candidate\.matched_hubspot_company_id\} \/>\}/);
  });

  it('el botón de fila sigue la regla del de la cabecera (sin ID o sin portal no se pinta)', () => {
    const button = read('src/components/hubspot/view-in-hubspot-button.tsx');
    assert.match(button, /export function ViewCompanyInHubSpotRowButton[\s\S]*?viewCompanyInHubSpotHref\(hubspotCompanyId, portalId\);\n  if \(!href\) return null;/);
  });
});
