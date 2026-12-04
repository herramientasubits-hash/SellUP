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

  it('cambia el responsable cuando quien trabajó es otro usuario activo de SellUp', () => {
    assert.deepEqual(
      decideActivityOwnerChange({ currentOwnerId: 'u-hubspot', activity, activityOwnerUserId: 'u-activity' }),
      { change: true, ownerId: 'u-activity' },
    );
  });

  it('no cambia si ya es el responsable, si no usa SellUp o si no hubo actividad', () => {
    assert.deepEqual(decideActivityOwnerChange({ currentOwnerId: 'u1', activity, activityOwnerUserId: 'u1' }), { change: false, reason: 'same_owner' });
    assert.deepEqual(decideActivityOwnerChange({ currentOwnerId: 'u1', activity, activityOwnerUserId: null }), { change: false, reason: 'not_sellup_user' });
    assert.deepEqual(decideActivityOwnerChange({ currentOwnerId: 'u1', activity: null, activityOwnerUserId: 'u2' }), { change: false, reason: 'no_activity' });
  });
});
