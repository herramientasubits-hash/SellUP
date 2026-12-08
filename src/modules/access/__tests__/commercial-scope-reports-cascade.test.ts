/**
 * Jefe directo ve toda su estructura (decisión 07-12).
 *
 * Cualquier rol que no sea admin ni líder/manager (vendedor, Growth, rol
 * desconocido) y que tenga gente a cargo por `manager_id` ve lo suyo + su línea
 * de reporte en cascada. NO hereda su grupo. Sin reportes, sólo lo suyo.
 *
 * Cliente de servicio falso: sin base de datos.
 *
 *   node --import tsx --test src/modules/access/__tests__/commercial-scope-reports-cascade.test.ts
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { resolveCommercialScopeForUser } from '../commercial-scope-core.server';
import { classifyRole, resolveScopedUserIds } from '../commercial-scope-logic';

type FakeUser = { id: string; group_id: string | null; access_status: string };

function fakeAdmin(opts: {
  groups?: { id: string; parent_group_id: string | null }[];
  users?: FakeUser[];
  /** Respuesta de `get_subordinate_ids` (ya en cascada) por jefe. */
  reports?: Record<string, string[]>;
  rpcThrows?: boolean;
}) {
  const rpcCalls: string[] = [];
  const client = {
    from(table: string) {
      if (table === 'organization_groups') {
        return { select: async () => ({ data: opts.groups ?? [] }) };
      }
      if (table === 'internal_users') {
        let groupIds: string[] = [];
        const q = {
          select: () => q,
          in: (_col: string, vals: string[]) => {
            groupIds = vals;
            return q;
          },
          eq: async (_col: string, status: string) => ({
            data: (opts.users ?? []).filter(
              (u) => u.group_id !== null && groupIds.includes(u.group_id) && u.access_status === status,
            ),
          }),
        };
        return q;
      }
      throw new Error(`tabla inesperada: ${table}`);
    },
    async rpc(name: string, args: { p_manager_id: string }) {
      assert.equal(name, 'get_subordinate_ids');
      rpcCalls.push(args.p_manager_id);
      if (opts.rpcThrows) throw new Error('rpc caída');
      return { data: (opts.reports?.[args.p_manager_id] ?? []).map((user_id) => ({ user_id })) };
    },
  };
  return { client: client as never, rpcCalls };
}

const me = (roleKey: string | null, groupId: string | null = null) => ({
  id: 'yo',
  email: 'yo@x.co',
  groupId,
  roleKey,
});

describe('jefe directo con rol no-equipo: su línea de reporte en cascada', () => {
  it('vendedor SIN gente a cargo: sólo lo suyo (sin cambio)', async () => {
    const { client } = fakeAdmin({});
    const scope = await resolveCommercialScopeForUser(client, me('seller_bd'));
    assert.equal(scope.scopeReason, 'self');
    assert.equal(scope.isRestrictedToSelf, true);
    assert.deepEqual(scope.allowedUserIds, ['yo']);
  });

  it('🔴 vendedor con reportes en varios niveles: él + toda la cascada', async () => {
    const { client } = fakeAdmin({ reports: { yo: ['directo', 'nieto', 'bisnieto'] } });
    const scope = await resolveCommercialScopeForUser(client, me('seller_bd'));
    assert.equal(scope.scopeReason, 'reports_cascade');
    assert.equal(scope.isRestrictedToSelf, false);
    assert.equal(scope.canViewAll, false);
    assert.deepEqual(scope.allowedUserIds, ['yo', 'directo', 'nieto', 'bisnieto']);
  });

  it('🔴 NO hereda su grupo: sólo la línea de reporte', async () => {
    const { client } = fakeAdmin({
      groups: [{ id: 'g1', parent_group_id: null }],
      users: [
        { id: 'yo', group_id: 'g1', access_status: 'active' },
        { id: 'companera', group_id: 'g1', access_status: 'active' },
      ],
      reports: { yo: ['directo'] },
    });
    const scope = await resolveCommercialScopeForUser(client, me('seller_bd', 'g1'));
    assert.deepEqual(scope.allowedUserIds, ['yo', 'directo']);
    assert.deepEqual(scope.allowedGroupIds, []);
    assert.deepEqual(scope.currentUserGroupIds, ['g1'], 'su grupo sigue informado, pero no da alcance');
  });

  it('Growth y rol desconocido/nulo con reportes: igual', async () => {
    for (const role of ['growth', 'rol_nuevo', null]) {
      const { client } = fakeAdmin({ reports: { yo: ['directo'] } });
      const scope = await resolveCommercialScopeForUser(client, me(role));
      assert.equal(scope.scopeReason, 'reports_cascade', String(role));
      assert.deepEqual(scope.allowedUserIds, ['yo', 'directo'], String(role));
    }
  });

  it('ids repetidos de la RPC no se duplican', async () => {
    const { client } = fakeAdmin({ reports: { yo: ['a', 'a', 'yo'] } });
    const scope = await resolveCommercialScopeForUser(client, me('seller_bd'));
    assert.deepEqual(scope.allowedUserIds, ['yo', 'a']);
  });

  it('si la RPC falla: sólo lo suyo (nunca más amplio)', async () => {
    const { client } = fakeAdmin({ rpcThrows: true });
    const scope = await resolveCommercialScopeForUser(client, me('seller_bd'));
    assert.equal(scope.scopeReason, 'self');
    assert.deepEqual(scope.allowedUserIds, ['yo']);
  });

  it('🔴 anti-manipulación: pedir por URL a alguien fuera de su línea no trae nada', async () => {
    const { client } = fakeAdmin({ reports: { yo: ['directo'] } });
    const scope = await resolveCommercialScopeForUser(client, me('seller_bd'));
    assert.deepEqual(resolveScopedUserIds(scope, 'directo'), ['directo']);
    assert.deepEqual(resolveScopedUserIds(scope, 'otra-persona'), []);
  });

  it('la clase de rol NO cambia: pantallas, dinero y permisos siguen siendo de vendedor', () => {
    assert.equal(classifyRole('seller_bd', false), 'self');
    assert.equal(classifyRole('growth', false), 'self');
  });
});

describe('roles que no cambian', () => {
  it('admin: todo, sin consultar reportes', async () => {
    const { client, rpcCalls } = fakeAdmin({ reports: { yo: ['directo'] } });
    const scope = await resolveCommercialScopeForUser(client, me('admin'));
    assert.equal(scope.canViewAll, true);
    assert.deepEqual(rpcCalls, []);
  });

  it('líder: grupo en cascada + reportes, como antes', async () => {
    const { client } = fakeAdmin({
      groups: [
        { id: 'g1', parent_group_id: null },
        { id: 'g2', parent_group_id: 'g1' },
      ],
      users: [{ id: 'vero', group_id: 'g2', access_status: 'active' }],
      reports: { yo: ['ruben'] },
    });
    const scope = await resolveCommercialScopeForUser(client, me('commercial_lead', 'g1'));
    assert.equal(scope.scopeReason, 'team_group_and_reports');
    assert.deepEqual(scope.allowedUserIds, ['yo', 'vero', 'ruben']);
  });
});
