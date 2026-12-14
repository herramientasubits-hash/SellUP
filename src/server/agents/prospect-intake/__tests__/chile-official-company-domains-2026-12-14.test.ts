/**
 * Corrección 14-12 — empresas grandes de Chile reconocidas por su web oficial
 * (bolsa libre de HubSpot: «AFP Capital», «Coopeuch», «AQUA Chile» quedaban sin RUT).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createChileOfficialSourceResolver, type ChileNameRow } from '../resolvers/chile-official-source-resolver';
import type { OfficialSourceResolverInput } from '../source-enrichment';
import {
  chileEntityByOfficialDomain,
  CL_GROUP_BRANDS,
  CL_OFFICIAL_COMPANY_DOMAINS,
  CL_PUBLIC_ENTITY_SIGLAS,
} from '@/server/source-catalog/connectors/sii-chile/cl-name-keys';
import { normalizeChileRut } from '@/server/source-catalog/connectors/res-chile/cl-res-registry-row';

function input(canonicalName: string, domain: string | null): OfficialSourceResolverInput {
  return {
    candidate: { canonicalName, countryCode: 'CL', domain, websiteUrl: null },
    criteria: { countryCode: 'CL' },
  } as unknown as OfficialSourceResolverInput;
}

const AQUA_HOMONYMS: Record<string, ChileNameRow[]> = {
  'AQUA CHILE': [{ taxId: '11111111-1', legalName: 'AQUA CHILE SPA', normalizedLegalName: 'AQUA CHILE' }],
  AQUA: [
    { taxId: '22222222-2', legalName: 'AQUA SPA', normalizedLegalName: 'AQUA' },
    { taxId: '33333333-3', legalName: 'AQUA LTDA', normalizedLegalName: 'AQUA' },
  ],
};

describe('empresas grandes por su web oficial', () => {
  it('cada RUT tiene la forma del SII y cada web es de una sola entidad', () => {
    const seen = new Map<string, string>();
    const others = [
      ...Object.values(CL_GROUP_BRANDS).flatMap((b) => b.domains),
      ...Object.values(CL_PUBLIC_ENTITY_SIGLAS).flatMap((e) => e.domains),
    ];
    for (const company of CL_OFFICIAL_COMPANY_DOMAINS) {
      assert.equal(normalizeChileRut(company.rut), company.rut, company.legalName);
      for (const domain of company.domains) {
        assert.equal(seen.has(domain), false, `${domain} repetida`);
        assert.equal(others.includes(domain), false, `${domain} ya está en otra tabla`);
        seen.set(domain, company.rut);
      }
    }
  });

  it('la web oficial (también un subdominio o con www) da el RUT de la sociedad principal', () => {
    assert.deepEqual(chileEntityByOfficialDomain('afpcapital.cl'), {
      rut: '98000000-1',
      legalName: 'ADMINISTRADORA DE FONDOS DE PENSIONES CAPITAL S.A.',
      via: 'company_domain',
    });
    assert.equal(chileEntityByOfficialDomain('https://www.coopeuch.cl/personas')?.rut, '82878900-7');
    assert.equal(chileEntityByOfficialDomain('web.minerazaldivar.cl')?.rut, '76485762-3');
  });

  it('una web parecida o sin web no decide', () => {
    assert.equal(chileEntityByOfficialDomain('afpcapital.com'), null);
    assert.equal(chileEntityByOfficialDomain('miaquachile.com'), null);
    assert.equal(chileEntityByOfficialDomain(null), null);
  });

  it('el resolvedor usa la web antes que los homónimos del SII («AQUA Chile» con aquachile.com)', async () => {
    const resolver = createChileOfficialSourceResolver({ querySnapshots: async (core) => AQUA_HOMONYMS[core] ?? [] });
    const withWeb = await resolver.resolve(input('AQUA Chile', 'aquachile.com'));
    assert.equal(withWeb.status, 'matched');
    assert.equal(withWeb.taxIdentifier, '86247400-7');
    assert.equal(withWeb.legalName, 'AQUACHILE S.A.');

    // Sin la web oficial sigue la regla de siempre: el nombre exacto del SII.
    const withoutWeb = await resolver.resolve(input('AQUA Chile', 'otra-aqua.cl'));
    assert.equal(withoutWeb.taxIdentifier, '11111111-1');
  });
});
