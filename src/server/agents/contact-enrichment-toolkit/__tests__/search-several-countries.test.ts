/** Varios países en una búsqueda (28-12, caso Gensler): 0 red, 0 créditos. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { apolloSearchLocations } from '../apollo-people-adapter';
import { isLocalProfile } from '../apollo-people-priority';
import { buildPeopleSearchV2Plans } from '../apollo-people-search-v2-plans';
import { buildCompanySearchIdentity, candidateCountry, rankByAccountCountry } from '../company-search-identity';
import { createContactEnrichmentAttempt } from '../contact-enrichment-attempt-creator';

const summary = { existing_contacts_snapshot: { combined: {}, search_country_codes: ['US', 'MX'] } };

describe('buscar contactos en varios países', () => {
  it('los países llegan al summary de los dos intentos (Apollo y Lusha)', async () => {
    for (const [attemptOrder, intendedProvider] of [[1, 'apollo'], [2, 'lusha']] as const) {
      let saved: Record<string, unknown> = {};
      await createContactEnrichmentAttempt(
        { requestId: 'r1', attemptOrder, intendedProvider, triggeredBy: 'u1', searchCountryCodes: ['US', 'MX'] },
        {
          loadRequest: async () => ({
            id: 'r1', account_id: 'a1', company_name: 'Gensler', company_domain: 'gensler.com',
            company_country_code: 'US', hubspot_company_id: null, company_resolution_source: 'sellup',
          }),
          buildExistingContactsSnapshot: async () => ({ combined: { existing_emails: ['a@gensler.com'] } }),
          callRpc: async (params) => {
            saved = params.existingContactsSnapshot;
            return { data: { status: 'created', attempt_id: 'x', agent_run_id: null }, error: null };
          },
        },
      );
      assert.deepEqual(saved, { combined: { existing_emails: ['a@gensler.com'] }, search_country_codes: ['US', 'MX'] });
    }
  });
  it('la identidad los trae sólo si son varios', () => {
    assert.deepEqual(buildCompanySearchIdentity(null, { company_country_code: 'US', summary }).countryCodes, ['US', 'MX']);
    assert.equal(buildCompanySearchIdentity(null, { company_country_code: 'US', summary: {} }).countryCodes, undefined);
  });
  it('Apollo: una sola consulta por país con todos', () => {
    const locations = apolloSearchLocations('US', ['US', 'MX']);
    assert.deepEqual(locations, ['United States', 'Mexico']);
    assert.deepEqual(apolloSearchLocations('US'), ['United States']);
    const plans = buildPeopleSearchV2Plans({
      organizationId: 'o1', companyDomain: null, personLocation: locations, titles: ['HR'], perPage: 10, maxAttempts: 3,
    });
    assert.equal(plans.length, 3, 'las mismas llamadas de siempre');
    assert.deepEqual(plans[0].query.person_locations, ['United States', 'Mexico']);
  });
  it('gente de cualquiera de los países cuenta como local', () => {
    assert.equal(isLocalProfile({ country: 'Mexico' }, ['United States', 'Mexico']), true);
    assert.equal(isLocalProfile({ country: 'France' }, ['United States', 'Mexico']), false);
    assert.equal(isLocalProfile({ country: null }, []), false);
  });
  it('Lusha: ordena primero a los de todos los países y guarda el país de cada persona', () => {
    const ranked = rankByAccountCountry(['France', 'Mexico', 'United States'], ['US', 'MX'], (c) => c);
    assert.deepEqual(ranked, ['Mexico', 'United States', 'France']);
    assert.equal(candidateCountry('Mexico', { countryCodes: ['US', 'MX'] }, 'US'), 'MX');
    assert.equal(candidateCountry(null, { countryCodes: ['US', 'MX'] }, 'US'), null, 'no se adivina');
    assert.equal(candidateCountry('Mexico', {}, 'US'), 'US', 'con un país, como siempre');
  });
});
