/**
 * Fase 2 (migración 171) — dominios secundarios guardados en `accounts.additional_domains`.
 * Datos ficticios con la forma del caso KEKO.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  accountAdditionalDomainsFromHubSpot,
  accountDomainContainsOrFilter,
  accountDomainOrFilter,
  safeAccountDomain,
  sameDomainList,
} from '../account-domain-filter';
import { buildAccountProfileUpdate, type AccountProfileSnapshot } from '../hubspot-company-profile-sync.server';
import { HUBSPOT_COMPANY_PROFILE_PROPERTIES, mapHubSpotCompanyProfile } from '../hubspot-company-profile-mapping';

const ACCOUNT: AccountProfileSnapshot = {
  id: 'acc-1',
  owner_id: 'u-1',
  domain: 'kekoapp.co',
  website: null,
  country: null,
  country_code: null,
  city: null,
  region: null,
  industry: null,
  company_size: null,
  tax_identifier: null,
  linkedin_url: null,
  additional_domains: [],
  metadata: {},
};

function found(props: Record<string, string | null>) {
  return {
    status: 'found' as const,
    mapping: mapHubSpotCompanyProfile(props, () => null),
    hubspotOwnerUserId: null, ownership: { kind: 'open' as const, reason: 'no_owner' as const },
  };
}

describe('filtro de dominio de accounts', () => {
  it('principal O secundario, con el dominio limpio', () => {
    // También `www.d` en el principal: 9 cuentas de Prod lo guardan así (visto 01-12).
    assert.equal(
      accountDomainOrFilter('https://www.KekoAR.com/es'),
      'domain.in.(kekoar.com,www.kekoar.com),additional_domains.cs.{kekoar.com}',
    );
    assert.equal(accountDomainContainsOrFilter('kekoar.com'), 'domain.ilike.*kekoar.com*,additional_domains.cs.{kekoar.com}');
  });

  it('nunca interpola algo que no sea un dominio (comas, llaves, paréntesis)', () => {
    assert.equal(accountDomainOrFilter('a.com,owner_id.eq.x'), null);
    assert.equal(accountDomainOrFilter('a.com}'), null);
    assert.equal(accountDomainOrFilter('sin-punto'), null);
    assert.equal(safeAccountDomain('bad domain.com'), null);
  });
});

describe('secundarios desde la ficha de HubSpot', () => {
  it('normaliza, quita repetidos y el dominio que la empresa ya tiene en SellUp, y ordena', () => {
    assert.deepEqual(
      accountAdditionalDomainsFromHubSpot({ domain: 'kekoapp.co', hs_additional_domains: 'www.KekoMX.com;kekoar.com;kekoapp.co;kekoar.com' }, 'kekoapp.co'),
      ['kekoar.com', 'kekomx.com'],
    );
  });

  it('guarda el principal de HubSpot cuando no es el de SellUp (caso Comercial Castro, 01-12)', () => {
    assert.deepEqual(
      accountAdditionalDomainsFromHubSpot(
        { domain: 'castro.red', hs_additional_domains: 'www.comercialcastro.cl;comercialcastro.cl' },
        'www.comercialcastro.cl',
      ),
      ['castro.red'],
    );
  });

  it('la lectura de perfil pide hs_additional_domains', () => {
    assert.ok((HUBSPOT_COMPANY_PROFILE_PROPERTIES as readonly string[]).includes('hs_additional_domains'));
  });

  it('sameDomainList no depende del orden', () => {
    assert.equal(sameDomainList(['b.com', 'a.com'], ['a.com', 'b.com']), true);
    assert.equal(sameDomainList(null, []), true);
    assert.equal(sameDomainList(['a.com'], []), false);
  });
});

describe('buildAccountProfileUpdate · additional_domains', () => {
  it('copia los secundarios de HubSpot a la empresa (caso KEKO)', () => {
    const update = buildAccountProfileUpdate(
      ACCOUNT,
      found({ domain: 'kekoapp.co', hs_additional_domains: 'kekoar.com;kekomx.com' }),
      null,
    );
    assert.deepEqual(update.patch.additional_domains, ['kekoar.com', 'kekomx.com']);
  });

  it('si ya están iguales, no los reescribe', () => {
    const update = buildAccountProfileUpdate(
      { ...ACCOUNT, additional_domains: ['kekomx.com', 'kekoar.com'] },
      found({ domain: 'kekoapp.co', hs_additional_domains: 'kekoar.com;kekomx.com' }),
      null,
    );
    assert.equal('additional_domains' in update.patch, false);
  });

  it('si HubSpot ya no los tiene, se vacían (es copia de HubSpot)', () => {
    const update = buildAccountProfileUpdate(
      { ...ACCOUNT, additional_domains: ['kekoar.com'] },
      found({ domain: 'kekoapp.co', hs_additional_domains: null }),
      null,
    );
    assert.deepEqual(update.patch.additional_domains, []);
  });

  it('nunca guarda como secundario el dominio de la empresa en SellUp; sí el principal de HubSpot', () => {
    const update = buildAccountProfileUpdate(
      { ...ACCOUNT, domain: 'kekoar.com' },
      found({ domain: 'kekoapp.co', hs_additional_domains: 'kekoar.com;kekomx.com' }),
      null,
    );
    assert.deepEqual(update.patch.additional_domains, ['kekoapp.co', 'kekomx.com']);
  });

  it('sin ficha de HubSpot no se toca', () => {
    const update = buildAccountProfileUpdate({ ...ACCOUNT, additional_domains: ['kekoar.com'] }, null, null);
    assert.equal('additional_domains' in update.patch, false);
  });
});

describe('migración 171', () => {
  it('sólo agrega la columna con valor por defecto y su índice GIN', () => {
    const sql = readFileSync(path.join(process.cwd(), 'supabase/migrations/171_accounts_additional_domains.sql'), 'utf8')
      .split('\n')
      .filter((l) => !l.trim().startsWith('--'))
      .join('\n');
    assert.match(sql, /ADD COLUMN IF NOT EXISTS additional_domains TEXT\[\] NOT NULL DEFAULT '\{\}'::text\[\]/);
    assert.match(sql, /USING GIN \(additional_domains\)/);
    assert.doesNotMatch(sql, /\b(UPDATE|DELETE|DROP|GRANT|REVOKE|POLICY)\b/i);
  });
});
