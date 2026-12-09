/**
 * Propuesta 09-12 — más columnas en «Descartadas». Los datos de empresa salen de la ficha del
 * candidato o, si la disposición nunca llegó a candidato, de su `evidence`; si no están, `null`
 * (la celda pinta «—» sin romper). Nada sale de HubSpot.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EMPTY_DISCARDED_COMPANY,
  companyFromCandidateRow,
  companyFromEvidence,
  mergeDiscardedCompany,
} from '../discarded-company-fields';

describe('datos de empresa de una fila descartada', () => {
  it('de la ficha del candidato', () => {
    const company = companyFromCandidateRow({
      website: ' https://acme.co ',
      city: 'Bogotá',
      region: 'Cundinamarca',
      company_size: '201-500',
      employee_count: 320,
      linkedin_url: null,
      tax_identifier: '900123456',
      tax_identifier_type: 'NIT',
      matched_hubspot_company_id: null,
      account_hubspot_company_id: '12345',
      metadata: { enrichment: { web: { linkedin_company: { url: 'https://linkedin.com/company/acme' } } } },
    });
    assert.equal(company.website, 'https://acme.co');
    assert.equal(company.city, 'Bogotá');
    assert.equal(company.employeeCount, 320);
    assert.equal(company.linkedinUrl, 'https://linkedin.com/company/acme');
    assert.equal(company.hubspotCompanyId, '12345');
  });

  it('un Company ID que no es número no cuenta', () => {
    assert.equal(companyFromCandidateRow({ matched_hubspot_company_id: 'abc' }).hubspotCompanyId, null);
  });

  it('de la evidencia, sólo lo que trae', () => {
    const company = companyFromEvidence({ linkedin_url: 'https://linkedin.com/company/x', website: 'x.co' });
    assert.equal(company.linkedinUrl, 'https://linkedin.com/company/x');
    assert.equal(company.website, 'x.co');
    assert.equal(company.city, null);
    assert.equal(company.taxIdentifier, null);
  });

  it('sin evidencia: todo vacío, sin romper', () => {
    assert.deepEqual(companyFromEvidence(null), EMPTY_DISCARDED_COMPANY);
    assert.deepEqual(companyFromEvidence({}), EMPTY_DISCARDED_COMPANY);
  });

  it('primero la ficha; lo que falte, de la evidencia', () => {
    const merged = mergeDiscardedCompany(
      { ...EMPTY_DISCARDED_COMPANY, city: 'Lima' },
      { ...EMPTY_DISCARDED_COMPANY, city: 'Cusco', website: 'y.pe' },
    );
    assert.equal(merged.city, 'Lima');
    assert.equal(merged.website, 'y.pe');
  });
});

describe('la lectura de «Descartadas» no llama a HubSpot', () => {
  it('queries.ts y el lector de campos sólo leen SellUp', () => {
    for (const file of ['src/modules/prospect-discards/queries.ts', 'src/modules/prospect-discards/discarded-company-fields.ts']) {
      const source = readFileSync(file, 'utf8');
      assert.doesNotMatch(source, /hubspot-client|hubspotFetch|api\.hubapi\.com|integrations\/hubspot/i, file);
    }
  });
});
