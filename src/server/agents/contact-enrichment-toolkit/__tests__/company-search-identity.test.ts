// Propuesta 01-12 — identidad completa de la empresa para buscar personas.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompanySearchIdentity,
  isCompanyDomain,
  normalizeLinkedinCompanyUrl,
  rankByAccountCountry,
} from '../company-search-identity';

describe('buildCompanySearchIdentity', () => {
  it('principal primero, sin www, mayúsculas ni repetidos, con todos los secundarios', () => {
    const identity = buildCompanySearchIdentity(
      { domain: 'WWW.ComercialCastro.cl', additional_domains: ['castro.red', 'comercialcastro.cl', 'CASTRO.RED', 'castro.com.pe'] },
      { company_domain: 'https://www.comercialcastro.cl/contacto' },
    );
    assert.deepEqual(identity.domains, ['comercialcastro.cl', 'castro.red', 'castro.com.pe']);
  });

  it('sin tope de negocio: van todos los dominios', () => {
    const many = Array.from({ length: 50 }, (_, i) => `d${i}.com`);
    assert.equal(buildCompanySearchIdentity({ domain: 'a.com', additional_domains: many }, null).domains.length, 51);
  });

  it('el dominio de la corrida manda como principal', () => {
    const identity = buildCompanySearchIdentity({ domain: 'b.com', additional_domains: [] }, { company_domain: 'a.com' });
    assert.deepEqual(identity.domains, ['a.com', 'b.com']);
  });

  it('LinkedIn válido o inválido', () => {
    assert.equal(normalizeLinkedinCompanyUrl('linkedin.com/company/Castro-Red/?trk=x'), 'https://www.linkedin.com/company/castro-red');
    assert.equal(normalizeLinkedinCompanyUrl('https://es.linkedin.com/company/castro'), 'https://www.linkedin.com/company/castro');
    assert.equal(normalizeLinkedinCompanyUrl('https://www.linkedin.com/in/juan'), null);
    assert.equal(normalizeLinkedinCompanyUrl('https://notlinkedin.com/company/x'), null);
    assert.equal(normalizeLinkedinCompanyUrl(''), null);
  });

  it('país de la corrida o de la cuenta, e industria', () => {
    const identity = buildCompanySearchIdentity({ country_code: 'cl', industry: ' Retail ' }, { company_country_code: null });
    assert.equal(identity.countryCode, 'CL');
    assert.equal(identity.industry, 'Retail');
  });

  it('sin cuenta: sólo lo de la corrida', () => {
    const identity = buildCompanySearchIdentity(null, { company_domain: 'acme.co', company_country_code: 'CO' });
    assert.deepEqual(identity, { domains: ['acme.co'], linkedinCompanyUrl: null, countryCode: 'CO', industry: null });
  });
});

describe('isCompanyDomain / rankByAccountCountry', () => {
  it('coincidencia exacta con cualquiera de los dominios', () => {
    assert.equal(isCompanyDomain('castro.red', ['comercialcastro.cl', 'castro.red']), true);
    assert.equal(isCompanyDomain('mail.castro.red', ['castro.red']), false);
  });

  it('los del país de la cuenta primero, orden estable', () => {
    const people = [
      { id: 1, c: 'MX' },
      { id: 2, c: 'CL' },
      { id: 3, c: 'Chile' },
      { id: 4, c: null },
      { id: 5, c: 'cl' },
    ];
    assert.deepEqual(rankByAccountCountry(people, 'CL', (p) => p.c).map((p) => p.id), [2, 3, 5, 1, 4]);
    assert.deepEqual(rankByAccountCountry(people, null, (p) => p.c).map((p) => p.id), [1, 2, 3, 4, 5]);
  });
});
