// Propuesta 01-12 — Apollo con todos los dominios, varias organizaciones y LinkedIn.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveApolloOrganization } from '../apollo-organization-resolver';
import { buildPeopleSearchV2Plans } from '../apollo-people-search-v2-plans';
import { checkCompanyConsistency } from '../company-consistency-checker';
import type { ApolloOrganization, SearchOrganizationsParams } from '@/server/integrations/apollo-client';

function org(id: string, domain: string, extra: Partial<ApolloOrganization> = {}): ApolloOrganization {
  return {
    id,
    name: `Org ${id}`,
    website_url: `http://${domain}`,
    primary_domain: domain,
    linkedin_url: null,
    industry: null,
    country: null,
    ...extra,
  } as ApolloOrganization;
}

describe('resolveApolloOrganization — varios dominios', () => {
  it('manda todos los dominios en UNA llamada y se queda con todas las que coinciden', async () => {
    const calls: SearchOrganizationsParams[] = [];
    const result = await resolveApolloOrganization(['castro.cl', 'castro.pe', 'castro.red'], 'Castro', {
      searchOrganizations: async (params) => {
        calls.push(params);
        return { success: true, data: [org('pe', 'castro.pe'), org('cl', 'castro.cl'), org('x', 'otra.com')] };
      },
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].q_organization_domains_list, ['castro.cl', 'castro.pe', 'castro.red']);
    assert.equal(result.organizationId, 'cl', 'el del dominio principal pesa más');
    assert.deepEqual(result.organizationIds, ['cl', 'pe']);
    assert.equal(result.resolutionMethod, 'domain');
  });

  it('sin organizaciones por dominio: Organization Enrichment con domain + linkedin_url antes del nombre', async () => {
    const enrichCalls: unknown[] = [];
    const nameCalls: unknown[] = [];
    const result = await resolveApolloOrganization(
      ['castro.cl'],
      'Castro',
      {
        searchOrganizations: async (params) => {
          if (params.q_organization_name) nameCalls.push(params);
          return { success: true, data: [] };
        },
        enrichOrganization: async (params) => {
          enrichCalls.push(params);
          return { success: true, data: org('li', 'castro.cl') };
        },
      },
      { linkedinUrl: 'https://www.linkedin.com/company/castro' },
    );
    assert.equal(enrichCalls.length, 1);
    assert.deepEqual(enrichCalls[0], { domain: 'castro.cl', linkedinUrl: 'https://www.linkedin.com/company/castro', name: 'Castro' });
    assert.equal(nameCalls.length, 0);
    assert.equal(result.resolutionMethod, 'linkedin');
    assert.equal(result.diagnostics.enrichment_calls, 1);
  });

  it('por nombre sin dominio ni LinkedIn: prefiere la de la misma industria', async () => {
    const result = await resolveApolloOrganization(
      null,
      'Andes',
      {
        searchOrganizations: async () => ({
          success: true,
          data: [org('a', 'andes-mining.com', { name: 'Andes', industry: 'Mining & Metals' }), org('b', 'andes.bank', { name: 'Andes', industry: 'Banking' })],
        }),
      },
      { industry: 'banking' },
    );
    assert.equal(result.organizationId, 'b');
  });
});

describe('buildPeopleSearchV2Plans — varios IDs o dominios', () => {
  it('organization_ids con todos los IDs; misma cantidad de intentos', () => {
    const plans = buildPeopleSearchV2Plans({
      organizationId: 'cl',
      organizationIds: ['cl', 'pe'],
      companyDomain: 'castro.cl',
      personLocation: 'Chile',
      titles: ['HR'],
      perPage: 10,
      maxAttempts: 3,
    });
    assert.equal(plans.length, 3);
    for (const plan of plans) assert.deepEqual(plan.query.organization_ids, ['cl', 'pe']);
  });

  it('sin IDs: q_organization_domains_list con todos los dominios', () => {
    const plans = buildPeopleSearchV2Plans({
      organizationId: null,
      companyDomain: 'castro.cl',
      companyDomains: ['castro.cl', 'WWW.castro.red'],
      personLocation: null,
      titles: ['HR'],
      perPage: 10,
      maxAttempts: 3,
    });
    for (const plan of plans) assert.deepEqual(plan.query.q_organization_domains_list, ['castro.cl', 'castro.red']);
  });
});

describe('checkCompanyConsistency — dominio secundario', () => {
  it('un correo @castro.red en Comercial Castro da match', () => {
    const result = checkCompanyConsistency({
      email: 'ana@castro.red',
      apolloOrganizationName: null,
      apolloOrganizationWebsiteUrl: null,
      companyDomain: 'comercialcastro.cl',
      companyDomains: ['comercialcastro.cl', 'castro.red'],
      companyName: 'Comercial Castro',
    });
    assert.equal(result.status, 'match');
  });

  it('sin la lista, como siempre: mismatch', () => {
    const result = checkCompanyConsistency({
      email: 'ana@castro.red',
      apolloOrganizationName: null,
      apolloOrganizationWebsiteUrl: null,
      companyDomain: 'comercialcastro.cl',
      companyName: 'Comercial Castro',
    });
    assert.notEqual(result.status, 'match');
  });
});
