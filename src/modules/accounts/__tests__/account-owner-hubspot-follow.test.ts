// HUBSPOT-OWNER-FOLLOW-1 (16-12, caso Moderna Alimentos: en HubSpot pasó a Rosario y SellUp
// la seguía bloqueando porque el responsable era Jesús).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { decideHubSpotOwnerFollow, latestOwnerDecisionMs } from '../account-owner-hubspot-follow';
import { followHubSpotOwnerNow, handedOverAtMs, resolveHubSpotOwnerFollow } from '../account-owner-hubspot-follow.server';
import { mapHubSpotCompanyProfile } from '../hubspot-company-profile-mapping';
import { describeOwnerVsHubSpot } from '../account-owner-hubspot';
import type { HubSpotCompanyOwnership } from '../hubspot-owner-guard';

const PERSON: HubSpotCompanyOwnership = { kind: 'person', hubspotOwnerId: '209', ownerEmail: 'r@ubits.co', ownerUserId: 'u-rosario' };
const OPEN: HubSpotCompanyOwnership = { kind: 'open', reason: 'recycled' };
const BASE = {
  currentOwnerId: 'u-jesus',
  hubspotOwnerUserId: 'u-rosario',
  hubspotOwnerAssignedAt: '2026-12-16T20:30:00.000Z',
  ownership: PERSON,
  hubspotOwnerId: '209',
  previousHubspotOwnerId: null,
  sellupDecidedAtMs: Date.parse('2026-11-25T21:30:49.005Z'),
};

describe('decideHubSpotOwnerFollow', () => {
  it('la pasaron a otra persona en HubSpot: SellUp la sigue', () => {
    assert.deepEqual(decideHubSpotOwnerFollow(BASE), { change: true, ownerId: 'u-rosario' });
  });

  it('empresa libre: sólo si SellUp conocía a otro dueño (no vuelve al vendedor anterior)', () => {
    const open = { ...BASE, ownership: OPEN };
    assert.deepEqual(decideHubSpotOwnerFollow({ ...open, previousHubspotOwnerId: '354' }), { change: true, ownerId: 'u-rosario' });
    assert.deepEqual(decideHubSpotOwnerFollow(open), { change: false, reason: 'open_without_change' });
    assert.deepEqual(decideHubSpotOwnerFollow({ ...open, previousHubspotOwnerId: '209' }), { change: false, reason: 'open_without_change' });
  });

  it('acepta la fecha de HubSpot en milisegundos', () => {
    const ms = String(Date.parse(BASE.hubspotOwnerAssignedAt));
    assert.equal(decideHubSpotOwnerFollow({ ...BASE, hubspotOwnerAssignedAt: ms }).change, true);
  });

  it('si SellUp decidió después, el dueño viejo de HubSpot no la recupera', () => {
    const sellupDecidedAtMs = Date.parse('2026-12-16T21:00:00.000Z');
    assert.deepEqual(decideHubSpotOwnerFollow({ ...BASE, sellupDecidedAtMs }), { change: false, reason: 'older_than_sellup' });
  });

  it('no cambia sin dueño activo en SellUp, sin fechas o si HubSpot no se pudo comprobar', () => {
    assert.deepEqual(decideHubSpotOwnerFollow({ ...BASE, hubspotOwnerUserId: null }), { change: false, reason: 'not_sellup_user' });
    assert.deepEqual(decideHubSpotOwnerFollow({ ...BASE, hubspotOwnerAssignedAt: null }), { change: false, reason: 'no_date' });
    assert.deepEqual(decideHubSpotOwnerFollow({ ...BASE, sellupDecidedAtMs: null }), { change: false, reason: 'no_date' });
    assert.deepEqual(decideHubSpotOwnerFollow({ ...BASE, ownership: { kind: 'unknown', reason: 'x' } }), { change: false, reason: 'unknown_ownership' });
    assert.deepEqual(decideHubSpotOwnerFollow({ ...BASE, currentOwnerId: 'u-rosario' }), { change: false, reason: 'same_owner' });
  });
});

describe('latestOwnerDecisionMs', () => {
  it('toma la más reciente e ignora las ilegibles', () => {
    assert.equal(latestOwnerDecisionMs(['2026-11-25T00:00:00Z', null, 'x', '2026-12-01T00:00:00Z']), Date.parse('2026-12-01T00:00:00Z'));
    assert.equal(latestOwnerDecisionMs([null, undefined]), null);
  });
});

describe('resolveHubSpotOwnerFollow', () => {
  const profile = {
    status: 'found' as const,
    mapping: mapHubSpotCompanyProfile({ hubspot_owner_id: '209', hubspot_owner_assigneddate: BASE.hubspotOwnerAssignedAt }, () => null),
    hubspotOwnerUserId: 'u-rosario',
    ownership: PERSON,
  };
  const account = { id: 'a1', owner_id: 'u-jesus', metadata: {} };

  function adminWith(changedAt: string | null, auditError = false) {
    const result = (table: string) =>
      table === 'accounts'
        ? { data: { created_at: '2026-11-25T21:30:48Z' }, error: null }
        : { data: changedAt ? { created_at: changedAt } : null, error: auditError ? { message: 'x' } : null };
    const chain = (table: string): unknown => {
      const query: Record<string, unknown> = { maybeSingle: async () => result(table) };
      for (const method of ['select', 'eq', 'order', 'limit']) query[method] = () => query;
      return query;
    };
    return { from: chain } as unknown as Parameters<typeof resolveHubSpotOwnerFollow>[0];
  }

  it('usa la fecha de asignación de HubSpot y el historial de SellUp', async () => {
    assert.equal(await resolveHubSpotOwnerFollow(adminWith(null), account, profile), 'u-rosario');
    assert.equal(await resolveHubSpotOwnerFollow(adminWith('2026-12-16T22:00:00Z'), account, profile), null);
  });

  it('sin historial legible no cambia nada', async () => {
    assert.equal(await resolveHubSpotOwnerFollow(adminWith(null, true), account, profile), null);
  });

  it('handedOverAtMs sólo vale si el dueño de HubSpot es el responsable', () => {
    assert.equal(handedOverAtMs(profile, 'u-rosario'), Date.parse(BASE.hubspotOwnerAssignedAt));
    assert.equal(handedOverAtMs(profile, 'u-jesus'), null);
  });
});

describe('aviso de la ficha tras seguir el cambio', () => {
  const metadata = {
    hubspot_owner: { hubspot_owner_id: '209', email: 'r@ubits.co', sellup_user_id: 'u-rosario', read_at: '2026-12-16T20:39:00Z' },
    hubspot_activity_owner: {
      hubspot_owner_id: '354', email: 'j@ubits.co', sellup_user_id: 'u-jesus', count: 4, total: 6,
      last_activity_at: '2026-10-13T20:49:52Z', read_at: '2026-12-16T20:39:00Z',
    },
  };

  it('no dice que debería volver a quien la trabajó antes', () => {
    const followed = { ...metadata, owner_origin: { source: 'hubspot_owner_changed', decided_at: '2026-12-16T20:40:00Z' } };
    assert.equal(describeOwnerVsHubSpot({ ownerId: 'u-rosario', metadata: followed }), null);
    assert.equal(describeOwnerVsHubSpot({ ownerId: 'u-rosario', metadata })?.kind, 'activity_other');
  });
});

describe('followHubSpotOwnerNow (antes de bloquear)', () => {
  const found = {
    status: 'found' as const,
    mapping: mapHubSpotCompanyProfile(
      { hubspot_owner_id: '209', owneremail: 'r@ubits.co', hubspot_owner_assigneddate: BASE.hubspotOwnerAssignedAt },
      () => null,
    ),
    hubspotOwnerUserId: 'u-rosario',
    ownership: PERSON,
  };
  const NOW = '2026-12-16T21:00:00.000Z';

  /** Admin mínimo: guarda lo escrito; `updatedRows` simula si la fila seguía igual. */
  function fakeAdmin(updatedRows: unknown[] = [{ id: 'a1' }]) {
    const updates: Array<Record<string, unknown>> = [];
    const audits: Array<Record<string, unknown>> = [];
    const guards: Array<[string, unknown]> = [];
    const from = (table: string) => {
      let writing = false;
      const query: Record<string, unknown> = {
        maybeSingle: async () => ({
          data:
            table === 'accounts'
              ? { id: 'a1', owner_id: 'u-jesus', hubspot_company_id: '676', metadata: { keep: 1 }, created_at: '2026-11-25T21:30:48Z' }
              : null,
          error: null,
        }),
        update: (value: Record<string, unknown>) => { writing = true; updates.push(value); return query; },
        insert: async (value: Record<string, unknown>) => { audits.push(value); return { error: null }; },
        eq: (column: string, value: unknown) => { if (writing) guards.push([column, value]); return query; },
        select: () => (writing ? Promise.resolve({ data: updatedRows, error: null }) : query),
      };
      for (const method of ['is', 'order', 'limit']) query[method] = () => query;
      return query;
    };
    return { admin: { from } as unknown as Parameters<typeof followHubSpotOwnerNow>[0], updates, audits, guards };
  }

  it('cambia el responsable, conserva la metadata y lo deja en el historial', async () => {
    const fake = fakeAdmin();
    assert.equal(await followHubSpotOwnerNow(fake.admin, 'a1', NOW, async () => found), true);
    assert.equal(fake.updates[0].owner_id, 'u-rosario');
    const metadata = fake.updates[0].metadata as Record<string, Record<string, unknown>>;
    assert.equal(metadata.keep, 1);
    assert.equal(metadata.owner_origin.source, 'hubspot_owner_changed');
    assert.equal(metadata.hubspot_owner.sellup_user_id, 'u-rosario');
    assert.deepEqual(fake.guards, [['id', 'a1'], ['owner_id', 'u-jesus']]);
    assert.deepEqual(fake.audits[0].details, { from: 'u-jesus', to: 'u-rosario', source: 'hubspot_owner_changed', automatic: true });
  });

  it('si alguien la reasignó mientras tanto, no pisa ni audita', async () => {
    const fake = fakeAdmin([]);
    assert.equal(await followHubSpotOwnerNow(fake.admin, 'a1', NOW, async () => found), false);
    assert.equal(fake.audits.length, 0);
  });

  it('HubSpot caído o con error: sigue el bloqueo, sin escribir', async () => {
    const fake = fakeAdmin();
    assert.equal(await followHubSpotOwnerNow(fake.admin, 'a1', NOW, async () => ({ status: 'unavailable', reason: 'x' })), false);
    assert.equal(await followHubSpotOwnerNow(fake.admin, 'a1', NOW, async () => { throw new Error('x'); }), false);
    assert.equal(fake.updates.length, 0);
  });
});
