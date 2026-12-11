/**
 * HUBSPOT-OWNER-GUARD-1 (dueña 11-12, caso Coppel) — una empresa de HubSpot que no está
 * libre nunca queda a nombre de otra persona que su dueño en HubSpot.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canAssignHubSpotCompanyTo,
  classifyHubSpotCompanyOwnership,
  decideAllowedAccountOwner,
  decideAllowedAccountOwnerAcross,
  describeHubSpotOwnerBlock,
  type HubSpotCompanyOwnership,
} from '../hubspot-owner-guard';

const NOW = new Date('2026-12-11T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const owners = {
  activeIds: new Set(['chantal', 'joseluis', 'pool']),
  deactivatedIds: new Set(['gone']),
  poolIds: new Set(['pool']),
};

function classify(properties: Record<string, unknown>, ownerUserId: string | null = 'u-chantal') {
  return classifyHubSpotCompanyOwnership({ properties, owners, ownerEmail: 'CRoldan@ubits.co', ownerUserId, now: NOW });
}

describe('classifyHubSpotCompanyOwnership', () => {
  it('Coppel: dueña activa y no libre ⇒ es de esa persona', () => {
    const o = classify({ hubspot_owner_id: 'chantal', notes_last_updated: new Date(NOW.getTime() - 5 * DAY).toISOString() });
    assert.deepEqual(o, { kind: 'person', hubspotOwnerId: 'chantal', ownerEmail: 'croldan@ubits.co', ownerUserId: 'u-chantal' });
  });

  it('dueña activa sin actividad reciente pero no reciclada ⇒ sigue siendo suya', () => {
    assert.equal(classify({ hubspot_owner_id: 'chantal' }).kind, 'person');
  });

  it('reciclada ⇒ libre aunque tenga dueño', () => {
    assert.deepEqual(classify({ hubspot_owner_id: 'chantal', hs_lead_status: 'Recycled' }), { kind: 'open', reason: 'recycled' });
  });

  it('bolsa, sin dueño o dueño desactivado ⇒ libre', () => {
    assert.equal(classify({ hubspot_owner_id: 'pool' }).kind, 'open');
    assert.equal(classify({}).kind, 'open');
    assert.equal(classify({ hubspot_owner_id: 'gone' }).kind, 'open');
  });

  it('ocupada pero sin persona dueña (cliente de la bolsa) ⇒ abierta', () => {
    assert.deepEqual(classify({ hubspot_owner_id: 'pool', lifecyclestage: '1443029400' }), { kind: 'open', reason: 'no_person_owner' });
  });

  it('cliente con dueña activa ⇒ de esa persona', () => {
    assert.equal(classify({ hubspot_owner_id: 'chantal', lifecyclestage: '1443029400' }).kind, 'person');
  });

  it('sin directorio de dueños ⇒ desconocido (se frena)', () => {
    const o = classifyHubSpotCompanyOwnership({ properties: {}, owners: null, ownerEmail: null, ownerUserId: null, now: NOW });
    assert.deepEqual(o, { kind: 'unknown', reason: 'owner_directory_unavailable' });
  });

  it('dueño que no está en ningún listado ⇒ desconocido', () => {
    assert.deepEqual(classify({ hubspot_owner_id: 'ghost' }), { kind: 'unknown', reason: 'unknown_owner' });
  });
});

describe('decideAllowedAccountOwner', () => {
  const person: HubSpotCompanyOwnership = { kind: 'person', hubspotOwnerId: 'chantal', ownerEmail: 'croldan@ubits.co', ownerUserId: 'u-chantal' };

  it('libre ⇒ queda a nombre de quien la trae', () => {
    assert.deepEqual(decideAllowedAccountOwner({ kind: 'open', reason: 'recycled' }, 'u-jl'), { ok: true, ownerId: 'u-jl', fromHubSpot: false });
  });

  it('de una persona en SellUp ⇒ queda a nombre de ella, nunca de quien busca', () => {
    assert.deepEqual(decideAllowedAccountOwner(person, 'u-jl'), { ok: true, ownerId: 'u-chantal', fromHubSpot: true });
  });

  it('de una persona que no está en SellUp ⇒ se bloquea', () => {
    assert.deepEqual(decideAllowedAccountOwner({ ...person, ownerUserId: null }, 'u-jl'), {
      ok: false,
      reason: 'owner_not_in_sellup',
      ownerEmail: 'croldan@ubits.co',
    });
  });

  it('HubSpot no respondió ⇒ se bloquea (nunca a quien busca)', () => {
    assert.deepEqual(decideAllowedAccountOwner({ kind: 'unknown', reason: 'x' }, 'u-jl'), {
      ok: false,
      reason: 'hubspot_unavailable',
      ownerEmail: null,
    });
  });
});

describe('canAssignHubSpotCompanyTo', () => {
  const person: HubSpotCompanyOwnership = { kind: 'person', hubspotOwnerId: 'chantal', ownerEmail: null, ownerUserId: 'u-chantal' };
  it('sólo al dueño de HubSpot si no está libre', () => {
    assert.equal(canAssignHubSpotCompanyTo(person, 'u-chantal'), true);
    assert.equal(canAssignHubSpotCompanyTo(person, 'u-jl'), false);
  });
  it('libre ⇒ a cualquiera; desconocido ⇒ a nadie', () => {
    assert.equal(canAssignHubSpotCompanyTo({ kind: 'open', reason: 'no_owner' }, 'u-jl'), true);
    assert.equal(canAssignHubSpotCompanyTo({ kind: 'unknown', reason: 'x' }, 'u-chantal'), false);
  });
});

describe('describeHubSpotOwnerBlock', () => {
  it('nombra al dueño de HubSpot', () => {
    const msg = describeHubSpotOwnerBlock('Coppel', { kind: 'person', hubspotOwnerId: 'c', ownerEmail: 'croldan@ubits.co', ownerUserId: null });
    assert.match(msg, /Coppel/);
    assert.match(msg, /croldan@ubits\.co/);
  });
});

describe('decideAllowedAccountOwnerAcross', () => {
  const open: HubSpotCompanyOwnership = { kind: 'open', reason: 'no_owner' };
  const chantal: HubSpotCompanyOwnership = { kind: 'person', hubspotOwnerId: 'c', ownerEmail: 'c@u.co', ownerUserId: 'u-chantal' };
  const jl: HubSpotCompanyOwnership = { kind: 'person', hubspotOwnerId: 'j', ownerEmail: 'j@u.co', ownerUserId: 'u-jl' };

  it('sin fichas o todas libres ⇒ quien la trae', () => {
    assert.deepEqual(decideAllowedAccountOwnerAcross([], 'u-x'), { ok: true, ownerId: 'u-x', fromHubSpot: false });
    assert.deepEqual(decideAllowedAccountOwnerAcross([open, open], 'u-x'), { ok: true, ownerId: 'u-x', fromHubSpot: false });
  });

  it('una ficha de una persona ⇒ esa persona', () => {
    assert.deepEqual(decideAllowedAccountOwnerAcross([open, chantal], 'u-x'), { ok: true, ownerId: 'u-chantal', fromHubSpot: true });
  });

  it('dos personas distintas o una ficha sin comprobar ⇒ se bloquea', () => {
    assert.equal(decideAllowedAccountOwnerAcross([chantal, jl], 'u-x').ok, false);
    assert.equal(decideAllowedAccountOwnerAcross([open, { kind: 'unknown', reason: 'x' }], 'u-x').ok, false);
  });
});
