/**
 * Regla comercial 04-12 — el responsable es quien trabajó la empresa en los últimos 3 meses.
 * Datos ficticios.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  decideActivityOwnerChange,
  decideRecentActivityOwner,
} from '../account-owner-recent-activity';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

describe('decideRecentActivityOwner', () => {
  it('elige a quien tiene más actividades en los últimos 90 días', () => {
    const result = decideRecentActivityOwner(
      [
        { kind: 'call', occurredAt: daysAgo(5), ownerId: '111' },
        { kind: 'meeting', occurredAt: daysAgo(20), ownerId: '111' },
        { kind: 'note', occurredAt: daysAgo(2), ownerId: '222' },
      ],
      NOW,
    );
    assert.equal(result?.hubspotOwnerId, '111');
    assert.equal(result?.count, 2);
    assert.equal(result?.total, 3);
    assert.equal(result?.lastActivityAt, daysAgo(5));
  });

  it('ignora lo de hace más de 90 días, tareas, negocios y lo que no tiene dueño', () => {
    const result = decideRecentActivityOwner(
      [
        { kind: 'call', occurredAt: daysAgo(120), ownerId: '111' },
        { kind: 'call', occurredAt: daysAgo(100), ownerId: '111' },
        { kind: 'task', occurredAt: daysAgo(1), ownerId: '111' },
        { kind: 'deal', occurredAt: daysAgo(1), ownerId: '111' },
        { kind: 'email', occurredAt: daysAgo(1), ownerId: null },
        { kind: 'email', occurredAt: daysAgo(10), ownerId: '333' },
      ],
      NOW,
    );
    assert.equal(result?.hubspotOwnerId, '333');
    assert.equal(result?.total, 1);
  });

  it('a igualdad de actividades gana la más reciente', () => {
    const result = decideRecentActivityOwner(
      [
        { kind: 'call', occurredAt: daysAgo(30), ownerId: '111' },
        { kind: 'call', occurredAt: daysAgo(3), ownerId: '222' },
      ],
      NOW,
    );
    assert.equal(result?.hubspotOwnerId, '222');
  });

  it('sin actividad con dueño devuelve null', () => {
    assert.equal(decideRecentActivityOwner([], NOW), null);
    assert.equal(decideRecentActivityOwner([{ kind: 'call', occurredAt: null, ownerId: '1' }], NOW), null);
  });
});

describe('decideActivityOwnerChange', () => {
  const activity = { hubspotOwnerId: '111', count: 3, total: 4, lastActivityAt: daysAgo(2) };

  const open = { kind: 'open', reason: 'recycled' } as const;
  const chantal = { kind: 'person', hubspotOwnerId: '999', ownerEmail: 'croldan@ubits.co', ownerUserId: 'u-chantal' } as const;

  it('empresa libre: cambia el responsable a quien la trabajó si es usuario activo de SellUp', () => {
    assert.deepEqual(
      decideActivityOwnerChange({ currentOwnerId: 'u-hubspot', activity, activityOwnerUserId: 'u-activity', ownership: open }),
      { change: true, ownerId: 'u-activity' },
    );
  });

  // HUBSPOT-OWNER-GUARD-1 — caso Coppel: dueña activa en HubSpot y no libre.
  it('empresa de una persona en HubSpot (no libre): la actividad de otro nunca se la quita', () => {
    assert.deepEqual(
      decideActivityOwnerChange({ currentOwnerId: 'u-chantal', activity, activityOwnerUserId: 'u-jl', ownership: chantal }),
      { change: false, reason: 'not_free' },
    );
  });

  it('sin poder comprobar HubSpot, no cambia nada', () => {
    assert.deepEqual(
      decideActivityOwnerChange({ currentOwnerId: 'u1', activity, activityOwnerUserId: 'u2', ownership: null }),
      { change: false, reason: 'not_free' },
    );
    assert.deepEqual(
      decideActivityOwnerChange({ currentOwnerId: 'u1', activity, activityOwnerUserId: 'u2', ownership: { kind: 'unknown', reason: 'x' } }),
      { change: false, reason: 'not_free' },
    );
  });

  it('si en HubSpot la pasaron al responsable después de esa actividad, no se la quita', () => {
    const base = { currentOwnerId: 'u1', activity, activityOwnerUserId: 'u2', ownership: open };
    assert.deepEqual(decideActivityOwnerChange({ ...base, handedOverAtMs: Date.parse(daysAgo(1)) }), { change: false, reason: 'handed_over' });
    assert.deepEqual(decideActivityOwnerChange({ ...base, handedOverAtMs: Date.parse(daysAgo(5)) }), { change: true, ownerId: 'u2' });
  });

  it('no cambia si ya es el responsable, si no usa SellUp o si no hubo actividad', () => {
    assert.deepEqual(decideActivityOwnerChange({ currentOwnerId: 'u1', activity, activityOwnerUserId: 'u1', ownership: open }), { change: false, reason: 'same_owner' });
    assert.deepEqual(decideActivityOwnerChange({ currentOwnerId: 'u1', activity, activityOwnerUserId: null, ownership: open }), { change: false, reason: 'not_sellup_user' });
    assert.deepEqual(decideActivityOwnerChange({ currentOwnerId: 'u1', activity: null, activityOwnerUserId: 'u2', ownership: open }), { change: false, reason: 'no_activity' });
  });
});
