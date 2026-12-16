/**
 * Regla comercial 04-12 — el responsable es quien trabajó la empresa en los últimos 3 meses.
 * Datos ficticios.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  decideActivityOwnerChange,
  isOwnerAssignedOnPurpose,
  decideRecentActivityOwner,
} from '../account-owner-recent-activity';
import { isAccountOwnerProtected } from '../account-owner-recent-activity.server';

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

// Rosario 16-12 (Corporación Fernández): lo que alguien asignó no lo mueve la actividad de otro.
describe('isOwnerAssignedOnPurpose', () => {
  const at = '2026-12-16T13:08:31Z';
  const change = (details: Record<string, unknown>) => ({ ownerId: 'u1', lastChange: { at, details }, metadata: {} });

  it('protege lo asignado a mano, por el Llamatón o por un cambio en HubSpot', () => {
    assert.equal(isOwnerAssignedOnPurpose(change({ from: 'u2', to: 'u1' })), true);
    assert.equal(isOwnerAssignedOnPurpose(change({ from: null, to: 'u1', via: 'llamaton' })), true);
    assert.equal(isOwnerAssignedOnPurpose(change({ to: 'u1', source: 'hubspot_owner_changed', automatic: true })), true);
  });

  it('no protege lo que SellUp dedujo solo, ni sin responsable o historial', () => {
    assert.equal(isOwnerAssignedOnPurpose(change({ to: 'u1', source: 'recent_activity', automatic: true })), false);
    assert.equal(isOwnerAssignedOnPurpose(change({ to: 'u1', source: 'searcher', automatic: true })), false);
    assert.equal(isOwnerAssignedOnPurpose(change({ to: 'u-otro' })), false);
    assert.equal(isOwnerAssignedOnPurpose({ ownerId: 'u1', lastChange: null, metadata: null }), false);
    assert.equal(isOwnerAssignedOnPurpose({ ...change({ to: 'u1' }), ownerId: null }), false);
  });

  it('el Llamatón protege aunque la empresa ya fuera de esa persona; un cambio posterior manda', () => {
    const metadata = { llamaton: { outcome: 'ready', processed_at: '2026-12-16T13:06:34Z' } };
    const automatic = (when: string) => ({ at: when, details: { to: 'u1', source: 'recent_activity', automatic: true } });
    assert.equal(isOwnerAssignedOnPurpose({ ownerId: 'u1', lastChange: null, metadata }), true);
    assert.equal(isOwnerAssignedOnPurpose({ ownerId: 'u1', lastChange: automatic('2026-12-01T00:00:00Z'), metadata }), true);
    assert.equal(isOwnerAssignedOnPurpose({ ownerId: 'u1', lastChange: automatic('2026-12-16T20:59:50Z'), metadata }), false);
    assert.equal(isOwnerAssignedOnPurpose({ ownerId: 'u1', lastChange: null, metadata: { llamaton: { outcome: 'pending_user', processed_at: null } } }), false);
  });
});

describe('isAccountOwnerProtected', () => {
  const adminWith = (result: { data: unknown; error: unknown }) => {
    const query: Record<string, unknown> = { maybeSingle: async () => result };
    for (const method of ['select', 'eq', 'order', 'limit']) query[method] = () => query;
    return { from: () => query } as unknown as Parameters<typeof isAccountOwnerProtected>[0];
  };
  const account = { id: 'a1', owner_id: 'u1', metadata: {} };

  it('lee el último cambio de responsable', async () => {
    const row = { created_at: '2026-12-16T13:08:31Z', details: { to: 'u1', via: 'llamaton' } };
    assert.equal(await isAccountOwnerProtected(adminWith({ data: row, error: null }), account), true);
    assert.equal(await isAccountOwnerProtected(adminWith({ data: null, error: null }), account), false);
  });

  it('si el historial no se puede leer, no se le quita a nadie', async () => {
    assert.equal(await isAccountOwnerProtected(adminWith({ data: null, error: { message: 'x' } }), account), true);
  });
});
