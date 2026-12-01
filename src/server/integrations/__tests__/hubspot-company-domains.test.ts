/**
 * Dominios secundarios de HubSpot (propuesta 25-11, fase 1) — la pieza compartida.
 * Datos ficticios con la forma de los casos reales (KEKO, OTEC, Brenntag).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildHubSpotDomainFilterGroups,
  describeHubSpotDomainMatch,
  hubSpotAdditionalDomains,
  hubSpotCompanyDomains,
  matchHubSpotDomain,
  normalizeHubSpotSearchDomain,
} from '../hubspot-company-domains';

describe('normalizeHubSpotSearchDomain', () => {
  it('deja el dominio en minúsculas, sin protocolo, ruta ni www', () => {
    assert.equal(normalizeHubSpotSearchDomain('https://WWW.Kekoar.com/es/'), 'kekoar.com');
    assert.equal(normalizeHubSpotSearchDomain('  kekoar.com  '), 'kekoar.com');
  });

  it('devuelve null si no parece un dominio', () => {
    assert.equal(normalizeHubSpotSearchDomain(''), null);
    assert.equal(normalizeHubSpotSearchDomain(null), null);
    assert.equal(normalizeHubSpotSearchDomain('keko'), null);
  });
});

describe('buildHubSpotDomainFilterGroups', () => {
  it('arma un O en la misma llamada: principal EQ y secundarios IN con y sin www', () => {
    assert.deepEqual(buildHubSpotDomainFilterGroups('kekoar.com'), [
      { filters: [{ propertyName: 'domain', operator: 'EQ', value: 'kekoar.com' }] },
      {
        filters: [
          { propertyName: 'hs_additional_domains', operator: 'IN', values: ['kekoar.com', 'www.kekoar.com'] },
        ],
      },
    ]);
  });
});

describe('hubSpotAdditionalDomains / hubSpotCompanyDomains', () => {
  it('separa por ; y limpia espacios, mayúsculas y www', () => {
    const props = { domain: 'kekoapp.co', hs_additional_domains: ' KekoAR.com ; www.kekomx.com;;' };
    assert.deepEqual(hubSpotAdditionalDomains(props), ['kekoar.com', 'kekomx.com']);
    assert.deepEqual(hubSpotCompanyDomains(props), ['kekoapp.co', 'kekoar.com', 'kekomx.com']);
  });

  it('sin secundarios devuelve sólo el principal', () => {
    assert.deepEqual(hubSpotCompanyDomains({ domain: 'www.brenntag.com', hs_additional_domains: null }), [
      'brenntag.com',
    ]);
    assert.deepEqual(hubSpotAdditionalDomains({ domain: 'brenntag.com' }), []);
  });

  it('no repite un secundario igual al principal', () => {
    assert.deepEqual(hubSpotCompanyDomains({ domain: 'moodle.cl', hs_additional_domains: 'moodle.cl;otec.cl' }), [
      'moodle.cl',
      'otec.cl',
    ]);
  });
});

describe('matchHubSpotDomain', () => {
  it('caso KEKO: el secundario coincide como «additional»', () => {
    const props = { domain: 'kekoapp.co', hs_additional_domains: 'kekoar.com;kekomx.com' };
    assert.equal(matchHubSpotDomain(props, 'kekoar.com'), 'additional');
    assert.equal(matchHubSpotDomain(props, 'https://www.kekomx.com'), 'additional');
    assert.equal(matchHubSpotDomain(props, 'kekoapp.co'), 'primary');
  });

  it('caso Brenntag: el www guardado en HubSpot no impide la coincidencia principal', () => {
    assert.equal(matchHubSpotDomain({ domain: 'www.brenntag.com', hs_additional_domains: null }, 'brenntag.com'), 'primary');
  });

  it('caso OTEC: un parecido de `domain EQ` se descarta (null)', () => {
    assert.equal(matchHubSpotDomain({ domain: 'otec-lista.cl', hs_additional_domains: null }, 'otec.cl'), null);
    assert.equal(matchHubSpotDomain({ domain: 'pro-otec.cl', hs_additional_domains: '' }, 'otec.cl'), null);
    assert.equal(matchHubSpotDomain({ domain: 'moodle.cl', hs_additional_domains: 'otec.cl' }, 'otec.cl'), 'additional');
  });

  it('si la respuesta no trae hs_additional_domains, no descarta: «unknown»', () => {
    assert.equal(matchHubSpotDomain({ domain: 'kekoapp.co' }, 'kekoar.com'), 'unknown');
    assert.equal(matchHubSpotDomain({ domain: 'kekoar.com' }, 'kekoar.com'), 'primary');
  });

  it('sin dominio buscado no hay coincidencia', () => {
    assert.equal(matchHubSpotDomain({ domain: 'kekoapp.co' }, null), null);
    assert.equal(matchHubSpotDomain(null, 'kekoar.com'), 'unknown');
  });
});

describe('describeHubSpotDomainMatch', () => {
  it('explica el secundario con su principal', () => {
    assert.equal(
      describeHubSpotDomainMatch('additional', 'kekoar.com', 'kekoapp.co'),
      'Dominio secundario coincide en HubSpot: kekoar.com (principal: kekoapp.co)',
    );
    assert.equal(
      describeHubSpotDomainMatch('primary', 'brenntag.com', 'brenntag.com'),
      'Dominio exacto coincide en HubSpot: brenntag.com',
    );
  });
});

describe('Agente 2A: empresa encontrada por un dominio secundario', () => {
  it('los contactos se buscan con el dominio con que llegó, no con el principal de la ficha', async () => {
    const { hubspotMatchToCandidate } = await import(
      '@/server/agents/contact-enrichment-toolkit/company-resolver-core'
    );
    const viaAdditional = hubspotMatchToCandidate({
      id: '61',
      name: 'KEKO Latam',
      domain: 'kekoapp.co',
      website: null,
      matchedAdditionalDomain: 'kekoar.com',
    });
    assert.equal(viaAdditional.domain, 'kekoar.com');
    assert.equal(viaAdditional.hubspotCompanyId, '61');

    const viaPrimary = hubspotMatchToCandidate({ id: '61', name: 'KEKO Latam', domain: 'kekoapp.co', website: null });
    assert.equal(viaPrimary.domain, 'kekoapp.co');
  });
});
