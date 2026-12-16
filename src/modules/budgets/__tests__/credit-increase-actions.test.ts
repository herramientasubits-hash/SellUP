// Subir créditos a personas de una regla (dueña 16-12), contra las acciones
// REALES: sólo se simulan la sesión, la base de datos (en memoria) y los avisos.

import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { getPeriodBounds } from '../periods';

type Row = Record<string, unknown>;
type Result = { success: boolean; error?: string };

const PERIOD = getPeriodBounds('monthly').start.toISOString();
const OLD_PERIOD = '2026-01-01T00:00:00.000Z';

let db: Record<string, Row[]>;
let isAdmin: boolean;
let failInsert: boolean;
let notified: Array<{ userId: string; credits: number }>;
let nextId: number;

/** Lo justo de PostgREST: filtros por igualdad, insert, update y delete. */
function query(table: string) {
  const filters: Array<(row: Row) => boolean> = [];
  let run = (): { data: Row[] | null; error: { message: string } | null } => ({ data: matching(), error: null });
  const matching = () => db[table].filter((row) => filters.every((filter) => filter(row)));
  const builder = {
    select: () => builder,
    order: () => builder,
    eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), builder),
    in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), builder),
    insert: (rows: Row[]) => {
      run = () => {
        if (failInsert) return { data: null, error: { message: 'insert failed' } };
        const created = rows.map((row) => ({ id: `adj-${nextId++}`, created_at: PERIOD, ...row }));
        db[table] = [...db[table], ...created];
        return { data: created, error: null };
      };
      return builder;
    },
    update: (patch: Row) => {
      run = () => {
        const hits = matching();
        db[table] = db[table].map((row) => (hits.includes(row) ? { ...row, ...patch } : row));
        return { data: hits, error: null };
      };
      return builder;
    },
    delete: () => {
      run = () => {
        const hits = matching();
        db[table] = db[table].filter((row) => !hits.includes(row));
        return { data: hits, error: null };
      };
      return builder;
    },
    maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
  };
  return builder;
}

mock.module('../../access/actions', {
  namedExports: {
    isCurrentUserAdmin: async () => isAdmin,
    getCurrentUser: async () => ({ id: 'admin', full_name: 'Admin', email: 'admin@ubits.co' }),
  },
});
mock.module('../queries', {
  namedExports: {
    getAdminClient: () => ({ from: query }),
    getActiveRulesForProvider: async () => db.budget_rules.filter((rule) => rule.is_active),
    getAllOrgGroups: async () => [{ id: 'chile', name: 'Chile', parent_group_id: null }],
  },
});
mock.module('../approval-requests.server', {
  namedExports: {
    notifyDirectGrants: async (_admin: unknown, input: { grants: Array<{ userId: string; credits: number }> }) => {
      notified.push(...input.grants.map(({ userId, credits }) => ({ userId, credits })));
    },
  },
});
mock.module('next/cache', { namedExports: { revalidatePath: () => {} } });

let actions: typeof import('../credit-increase-actions');
before(async () => {
  actions = await import('../credit-increase-actions');
});

const user = (id: string, group: string | null) => ({
  id, full_name: id, email: `${id}@ubits.co`, role_id: 'role', group_id: group, access_status: 'active',
});

beforeEach(() => {
  isAdmin = true;
  failInsert = false;
  notified = [];
  nextId = 1;
  db = {
    budget_rules: [{
      id: 'rule', provider_key: 'apollo', scope_type: 'group', scope_id: 'chile',
      period_type: 'monthly', limit_credits: 5020, is_active: true,
    }],
    internal_users: [user('admin', 'chile'), user('ana', 'chile'), user('beto', 'chile'), user('caro', null)],
    roles: [{ id: 'role', key: 'seller_bd' }],
    budget_rule_adjustments: [],
    budget_approval_requests: [],
  };
});

const grant = (entries: Array<{ userId: string; credits: number }>): Promise<Result> =>
  actions.grantCreditsToPeople({ ruleId: 'rule', entries, note: ' campaña ' });

describe('grantCreditsToPeople', () => {
  it('da a cada persona su propia cantidad, sin tocar el límite de la regla', async () => {
    assert.deepEqual(await grant([{ userId: 'ana', credits: 200 }, { userId: 'beto', credits: 50 }]), { success: true });
    assert.deepEqual(
      db.budget_rule_adjustments.map((row) => [row.beneficiary_user_id, row.credits, row.kind, row.period_start, row.note]),
      [['ana', 200, 'grant', PERIOD, 'campaña'], ['beto', 50, 'grant', PERIOD, 'campaña']],
    );
    assert.equal(db.budget_rules[0].limit_credits, 5020);
    assert.deepEqual(notified, [{ userId: 'ana', credits: 200 }, { userId: 'beto', credits: 50 }]);
  });

  it('se pueden hacer varios aumentos a la misma persona', async () => {
    await grant([{ userId: 'ana', credits: 200 }]);
    await grant([{ userId: 'ana', credits: 30 }]);
    assert.deepEqual(db.budget_rule_adjustments.map((row) => row.credits), [200, 30]);
  });

  it('no guarda nada si alguien no usa la regla, si es uno mismo o si no es administrador', async () => {
    assert.equal((await grant([{ userId: 'ana', credits: 10 }, { userId: 'caro', credits: 10 }])).success, false);
    assert.equal((await grant([{ userId: 'admin', credits: 10 }])).success, false);
    isAdmin = false;
    assert.equal((await grant([{ userId: 'ana', credits: 10 }])).success, false);
    assert.equal(db.budget_rule_adjustments.length, 0);
    assert.equal(notified.length, 0);
  });

  it('responde la solicitud que esa persona tenía esperando', async () => {
    db.budget_approval_requests = [{ id: 'req', rule_id: 'rule', requester_user_id: 'ana', period_start: PERIOD, status: 'pending' }];
    await grant([{ userId: 'ana', credits: 80 }]);
    assert.equal(db.budget_approval_requests[0].status, 'approved');
    assert.equal(db.budget_approval_requests[0].approved_credits, 80);
    assert.equal(db.budget_rule_adjustments[0].approval_request_id, 'req');
  });

  it('si el guardado falla, la solicitud sigue pendiente y nadie recibe aviso', async () => {
    db.budget_approval_requests = [{ id: 'req', rule_id: 'rule', requester_user_id: 'ana', period_start: PERIOD, status: 'pending' }];
    failInsert = true;
    assert.equal((await grant([{ userId: 'ana', credits: 80 }])).success, false);
    assert.equal(db.budget_approval_requests[0].status, 'pending');
    assert.equal(notified.length, 0);
  });
});

describe('editar y quitar aumentos', () => {
  const increase = (overrides: Row = {}): Row => ({
    id: 'inc', rule_id: 'rule', period_start: PERIOD, kind: 'grant', credits: 100,
    beneficiary_user_id: 'ana', approval_request_id: null, note: null, created_by: 'admin', created_at: PERIOD, ...overrides,
  });

  it('cambia sólo el aumento elegido', async () => {
    db.budget_rule_adjustments = [increase(), increase({ id: 'other', credits: 7 })];
    assert.deepEqual(await actions.updateCreditIncrease({ increaseId: 'inc', credits: 300, note: 'más' }), { success: true });
    assert.deepEqual(db.budget_rule_adjustments.map((row) => [row.id, row.credits, row.note]), [['inc', 300, 'más'], ['other', 7, null]]);
  });

  it('mantiene igual la solicitud de la que salió: al editar y al quitar', async () => {
    db.budget_approval_requests = [{ id: 'req', status: 'approved', approved_credits: 100 }];
    db.budget_rule_adjustments = [increase({ approval_request_id: 'req' })];
    await actions.updateCreditIncrease({ increaseId: 'inc', credits: 60 });
    assert.equal(db.budget_approval_requests[0].approved_credits, 60);
    assert.deepEqual(await actions.removeCreditIncrease('inc'), { success: true });
    assert.equal(db.budget_rule_adjustments.length, 0);
    assert.equal(db.budget_approval_requests[0].status, 'cancelled');
    assert.equal(db.budget_approval_requests[0].approved_credits, null);
  });

  it('no toca períodos cerrados, ni los créditos propios, ni sin ser administrador', async () => {
    const blocked = async () => {
      const before = structuredClone(db.budget_rule_adjustments);
      assert.equal((await actions.updateCreditIncrease({ increaseId: 'inc', credits: 5 })).success, false);
      assert.equal((await actions.removeCreditIncrease('inc')).success, false);
      assert.deepEqual(db.budget_rule_adjustments, before);
    };
    db.budget_rule_adjustments = [increase({ period_start: OLD_PERIOD })];
    await blocked();
    db.budget_rule_adjustments = [increase({ beneficiary_user_id: 'admin' })];
    await blocked();
    db.budget_rule_adjustments = [increase()];
    isAdmin = false;
    await blocked();
  });

  it('la lista trae los aumentos del período y las personas de la regla, sin quien mira', async () => {
    db.budget_rule_adjustments = [increase(), increase({ id: 'pool', kind: 'top_up', beneficiary_user_id: null }), increase({ id: 'old', period_start: OLD_PERIOD })];
    const result = await actions.getRuleCreditIncreases('rule');
    assert.deepEqual(result?.people.map((person) => person.id), ['ana', 'beto']);
    assert.deepEqual(result?.increases.map((row) => [row.id, row.beneficiaryName]), [['inc', 'ana'], ['pool', null]]);
  });
});
