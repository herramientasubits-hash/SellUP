/**
 * Propuesta 15-12 (sección 8) — lo encontrado se añade a la empresa en SellUp: la empresa
 * muestra lo que se buscó de ella si coincide cualquiera de sus datos.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBatchReferenceCompany,
  matchBatchToCompany,
  normalizeReferenceCompanyDomain,
  readBatchReferenceSignals,
} from '../reference-company';
import { referenceCompanyFromWizardBody } from '../reference-company-from-request';
import { foundCompanyStatusLabel } from '../company-related-searches';

const ACC = '11111111-1111-4111-8111-111111111111';
const CAND = '22222222-2222-4222-8222-222222222222';

const company = { accountId: ACC, candidateIds: [CAND], hubspotCompanyId: '50517964104', domains: ['bimbo.com'], name: 'Grupo Bimbo' };

describe('enlace de una búsqueda con la empresa', () => {
  it('coincide por cuenta, ficha, Company ID o dominio (de quien sea la búsqueda)', () => {
    const block = (patch: Record<string, unknown>) => ({ reference_company: { name: 'X', domains: [], aliases: [], ...patch } });
    assert.equal(matchBatchToCompany(readBatchReferenceSignals(block({ account_id: ACC })), company), 'linked');
    assert.equal(matchBatchToCompany(readBatchReferenceSignals(block({ candidate_id: CAND })), company), 'linked');
    assert.equal(matchBatchToCompany(readBatchReferenceSignals(block({ hubspot_company_id: '50517964104' })), company), 'linked');
    assert.equal(matchBatchToCompany(readBatchReferenceSignals(block({ domains: ['https://www.Bimbo.com/mx'] })), company), 'linked');
    assert.equal(matchBatchToCompany(readBatchReferenceSignals(block({ domains: ['otra.com'] })), company), null);
  });

  it('Competidores de antes: su referencia (cuenta o dominio) también enlaza', () => {
    const meta = { competitor_search: { reference: { name: 'Bimbo', domain: 'bimbo.com', account_id: null } } };
    assert.equal(matchBatchToCompany(readBatchReferenceSignals(meta), { ...company, accountId: null }), 'linked');
  });

  it('Proveedores viejos (sólo el nombre): nombre normalizado exacto, con la marca «buscada por nombre»', () => {
    const meta = { supplier_search: { reference_company_name: 'grupo  BIMBO' } };
    assert.equal(matchBatchToCompany(readBatchReferenceSignals(meta), { ...company, accountId: null, candidateIds: [], hubspotCompanyId: null, domains: [] }), 'by_name');
    assert.equal(matchBatchToCompany(readBatchReferenceSignals({ supplier_search: { reference_company_name: 'Bimbo Bakeries' } }), { ...company, accountId: null, candidateIds: [], hubspotCompanyId: null, domains: [] }), null);
  });

  it('el bloque guardado normaliza dominios y deja fuera ids inválidos', () => {
    const block = buildBatchReferenceCompany({ name: 'Bimbo', domain: 'https://www.bimbo.com/', accountId: 'no-uuid', hubspotCompanyId: 'HS 123', aliases: ['Bimbo', 'Grupo Bimbo'] });
    assert.deepEqual(block, { name: 'Bimbo', account_id: null, candidate_id: null, hubspot_company_id: '123', domains: ['bimbo.com'], aliases: ['Grupo Bimbo'] });
    assert.equal(normalizeReferenceCompanyDomain('no es dominio'), null);
  });

  it('lee la empresa de referencia del cuerpo de una corrida (Competidores y Proveedores)', () => {
    assert.deepEqual(referenceCompanyFromWizardBody({ searchMode: 'competitors', referenceCompany: { name: 'Alpina', domain: 'alpina.com', accountId: ACC } }), {
      name: 'Alpina',
      domain: 'alpina.com',
      accountId: ACC,
    });
    assert.deepEqual(referenceCompanyFromWizardBody({ searchMode: 'suppliers', referenceCompanyName: 'Ecopetrol' }), { name: 'Ecopetrol' });
    assert.equal(referenceCompanyFromWizardBody({ searchMode: 'suppliers', supplierScope: 'frequent_public' }), null);
    assert.equal(referenceCompanyFromWizardBody({ countryCode: 'CO' }), null);
  });

  it('estado de cada empresa encontrada', () => {
    assert.equal(foundCompanyStatusLabel({ status: 'needs_review' }), 'Por revisar');
    assert.equal(foundCompanyStatusLabel({ status: 'duplicate', matched_hubspot_company_id: '1' }), 'Ya en HubSpot');
    assert.equal(foundCompanyStatusLabel({ status: 'duplicate', matched_account_id: ACC }), 'Ya en SellUp');
    assert.equal(foundCompanyStatusLabel({ status: 'converted_to_account', converted_account_id: ACC }), 'Ya en SellUp');
    assert.equal(foundCompanyStatusLabel({ status: 'discarded' }), 'Descartada');
  });
});
