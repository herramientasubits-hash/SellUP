// A quién le sirve un aumento sobre una regla: la misma respuesta que da el
// chequeo de presupuesto (`matchRule`), y lo que se acepta como cantidad.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { BudgetRule } from '@/modules/usage-tracking/types';
import { groupAncestorChain, peopleUnderRule } from '../rule-match-core';
import { parsePersonCredits } from '../credit-input-core';
import { matchesOptionText } from '@/components/forms/multi-select';

const GROUPS = [
  { id: 'chile', name: 'Chile', parent_group_id: null },
  { id: 'chile-carla', name: 'Chile · Carla', parent_group_id: 'chile' },
  { id: 'mexico', name: 'México', parent_group_id: null },
];
const rule = (id: string, scope_type: BudgetRule['scope_type'], scope_id: string | null) =>
  ({ id, scope_type, scope_id }) as BudgetRule;
const person = (id: string, groupId: string | null, roleKey: string | null = 'seller_bd') => ({ id, groupId, roleKey });

describe('peopleUnderRule', () => {
  const people = [person('ana', 'chile-carla'), person('beto', 'chile'), person('caro', 'mexico'), person('dani', null)];

  it('una regla de grupo alcanza a sus subgrupos y a nadie más', () => {
    const found = peopleUnderRule('r-chile', [rule('r-chile', 'group', 'chile')], GROUPS, people);
    assert.deepEqual(found.map((p) => p.id), ['ana', 'beto']);
  });

  it('quien tiene una regla propia o de un subgrupo más cercano no entra', () => {
    const rules = [rule('r-beto', 'user', 'beto'), rule('r-carla', 'group', 'chile-carla'), rule('r-chile', 'group', 'chile')];
    assert.deepEqual(peopleUnderRule('r-chile', rules, GROUPS, people), []);
    assert.deepEqual(peopleUnderRule('r-carla', rules, GROUPS, people).map((p) => p.id), ['ana']);
  });

  it('la regla global cubre a quien no tiene otra', () => {
    const rules = [rule('r-chile', 'group', 'chile'), rule('r-all', 'global', null)];
    assert.deepEqual(peopleUnderRule('r-all', rules, GROUPS, people).map((p) => p.id), ['caro', 'dani']);
  });

  it('un ciclo en los grupos no cuelga', () => {
    const loop = [
      { id: 'a', name: 'A', parent_group_id: 'b' },
      { id: 'b', name: 'B', parent_group_id: 'a' },
    ];
    assert.deepEqual(groupAncestorChain('a', loop), ['a', 'b']);
  });
});

describe('parsePersonCredits', () => {
  it('acepta cantidades distintas por persona', () => {
    const entries = [{ userId: 'ana', credits: 200 }, { userId: 'beto', credits: 50 }];
    assert.deepEqual(parsePersonCredits(entries), entries);
  });

  it('rechaza listas vacías, ceros, negativos, infinitos y personas repetidas', () => {
    assert.equal(parsePersonCredits([]), null);
    for (const credits of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, 1_000_001]) {
      assert.equal(parsePersonCredits([{ userId: 'ana', credits }]), null);
    }
    assert.equal(parsePersonCredits([{ userId: 'ana', credits: 1 }, { userId: 'ana', credits: 2 }]), null);
  });
});

describe('búsqueda del selector múltiple', () => {
  it('busca por nombre y correo, sin importar tildes, y no por el id', () => {
    const keywords = ['Noé Sánchez', 'nsanchez@ubits.co'];
    assert.equal(matchesOptionText('a1b2', 'noe sanch', keywords), 1);
    assert.equal(matchesOptionText('a1b2', 'nsanchez@', keywords), 1);
    assert.equal(matchesOptionText('a1b2', 'a1b2', keywords), 0);
  });
});
