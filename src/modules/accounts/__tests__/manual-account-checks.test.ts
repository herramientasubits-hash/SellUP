/**
 * «Agregar empresa» no deja entrar basura: sin sitio web ni NIT no se agrega, lo que ya
 * es cliente o lo trabaja otro en HubSpot tampoco, y lo reciclable se vincula.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decideManualAccountHubSpot,
  decideManualLinkedOwner,
  manualAccountIdentityError,
  MANUAL_ACCOUNT_MESSAGES,
} from '../manual-account-checks';
import type { HubSpotCompanyOwnership } from '../hubspot-owner-guard';

const HERE = dirname(fileURLToPath(import.meta.url));

describe('manualAccountIdentityError', () => {
  it('sin dominio ni NIT no se puede agregar', () => {
    assert.equal(manualAccountIdentityError({ domain: null, taxIdentifier: '  ' }), MANUAL_ACCOUNT_MESSAGES.missingIdentity);
  });

  it('con uno de los dos basta', () => {
    assert.equal(manualAccountIdentityError({ domain: 'empresa.com', taxIdentifier: null }), null);
    assert.equal(manualAccountIdentityError({ domain: null, taxIdentifier: '900123456' }), null);
  });
});

describe('decideManualAccountHubSpot', () => {
  const match = { hubspotCompanyId: 'hs-1' };

  it('sin coincidencia se crea sin aviso', () => {
    assert.deepEqual(decideManualAccountHubSpot({ hubspotMatchStatus: 'no_match', match: null }), {
      kind: 'create',
      notice: null,
    });
  });

  it('un cliente de HubSpot no se agrega como prospecto', () => {
    const decision = decideManualAccountHubSpot({ hubspotMatchStatus: 'exact_match_customer', match });
    assert.equal(decision.kind, 'block');
  });

  it('un prospecto activo de otro no se agrega', () => {
    const decision = decideManualAccountHubSpot({ hubspotMatchStatus: 'exact_match_prospect_active', match });
    assert.equal(decision.kind, 'block');
  });

  it('un reciclable o ex cliente se vincula, no se duplica', () => {
    for (const status of ['exact_match_prospect_recyclable', 'exact_match_ex_customer'] as const) {
      assert.deepEqual(decideManualAccountHubSpot({ hubspotMatchStatus: status, match }), {
        kind: 'link',
        hubspotCompanyId: 'hs-1',
        notice: MANUAL_ACCOUNT_MESSAGES.hubspotLinked,
      });
    }
  });

  it('parecida: se crea sin vincular y con aviso (se revisa antes del primer contacto)', () => {
    const decision = decideManualAccountHubSpot({ hubspotMatchStatus: 'possible_match_requires_review', match: null });
    assert.equal(decision.kind, 'create');
    assert.ok(decision.kind === 'create' && decision.notice);
  });

  it('HUBSPOT-OWNER-GUARD-1: si HubSpot no responde NO se agrega (falla cerrada)', () => {
    for (const status of ['hubspot_lookup_failed', 'not_attempted'] as const) {
      assert.deepEqual(decideManualAccountHubSpot({ hubspotMatchStatus: status, match: null }), {
        kind: 'block',
        error: MANUAL_ACCOUNT_MESSAGES.hubspotUnavailable,
      });
    }
  });
});

describe('decideManualLinkedOwner (HUBSPOT-OWNER-GUARD-1)', () => {
  const ME = 'user-me';
  const person = (ownerUserId: string | null): HubSpotCompanyOwnership => ({
    kind: 'person',
    hubspotOwnerId: '501',
    ownerEmail: 'chantal@ubits.co',
    ownerUserId,
  });

  it('libre en HubSpot: se vincula a nombre de quien la agrega', () => {
    assert.deepEqual(decideManualLinkedOwner({ kind: 'open', reason: 'recycled' }, ME, 'Coppel'), { kind: 'allow' });
  });

  it('es de esa misma persona en HubSpot: se vincula', () => {
    assert.deepEqual(decideManualLinkedOwner(person(ME), ME, 'Coppel'), { kind: 'allow' });
  });

  it('es de OTRA persona en HubSpot (con usuario en SellUp): no se agrega', () => {
    const decision = decideManualLinkedOwner(person('user-chantal'), ME, 'Coppel');
    assert.equal(decision.kind, 'block');
    assert.ok(decision.kind === 'block' && decision.error.includes('chantal@ubits.co'));
  });

  it('su dueño en HubSpot no tiene usuario en SellUp: no se agrega', () => {
    assert.equal(decideManualLinkedOwner(person(null), ME, 'CEMEX').kind, 'block');
  });

  it('no se pudo comprobar el dueño: no se agrega', () => {
    assert.equal(decideManualLinkedOwner({ kind: 'unknown', reason: 'hubspot_down' }, ME, 'Coppel').kind, 'block');
  });
});

describe('el drawer «Agregar empresa»', () => {
  const drawer = readFileSync(join(HERE, '..', '..', '..', 'components', 'accounts', 'create-account-drawer.tsx'), 'utf8');
  const actions = readFileSync(join(HERE, '..', 'actions.ts'), 'utf8');

  it('usa la acción con revisión de duplicados, no createAccount directo', () => {
    assert.ok(drawer.includes('addAccountManually('));
    assert.ok(!drawer.includes('createAccount('));
  });

  it('la acción revisa SellUp y HubSpot antes de crear', () => {
    const fn = actions.slice(actions.indexOf('export async function addAccountManually('));
    const create = fn.indexOf('createAccount(input)');
    assert.ok(fn.indexOf('manualAccountIdentityError(') < create);
    assert.ok(fn.indexOf('findExistingAccountForCandidate(') < create);
    assert.ok(fn.indexOf('checkHubSpotCompanyCommercialStatus(') < create);
  });

  it('HUBSPOT-OWNER-GUARD-1: antes de vincular revisa el dueño en HubSpot, y si HubSpot falla no crea', () => {
    const fn = actions.slice(actions.indexOf('export async function addAccountManually('));
    const end = fn.indexOf('\n}\n');
    const body = fn.slice(0, end);
    const create = body.indexOf('createAccount(input)');
    assert.ok(body.indexOf('loadHubSpotCompanyOwnership(') > -1 && body.indexOf('loadHubSpotCompanyOwnership(') < create);
    assert.ok(body.indexOf('decideManualLinkedOwner(') > -1 && body.indexOf('decideManualLinkedOwner(') < create);
    assert.ok(!/kind: 'create', notice: MANUAL_ACCOUNT_MESSAGES\.hubspotUnavailable/.test(body), 'si HubSpot falla no se crea');
  });
});
