// ============================================================
// budgets — qué regla le aplica a cada persona
// ============================================================
// Puro: sin base de datos. Lo usan el chequeo de presupuesto y la lista de
// personas a las que se les pueden subir los créditos de una regla, para que
// nunca digan cosas distintas.

import type { BudgetRule } from '@/modules/usage-tracking/types';
import type { OrgGroupLike } from '@/modules/access/group-tree';
import type { BudgetScopeApplied } from './types';

/**
 * Picks the most specific active rule for a user from a pre-sorted list.
 * Priority: user → group (closest ancestor wins) → role → global.
 *
 * scope_id stores:
 *   user   → userId (UUID string)
 *   group  → groupId (UUID string) — matched against the ancestor chain
 *   role   → role key (text)
 *   global → null
 *
 * groupAncestorIds: ordered closest-first [userGroupId, parentId, …].
 * The first ancestor that has a group rule wins, so a child group rule
 * always beats a parent group rule.
 */
export function matchRule(
  rules: BudgetRule[],
  userId: string,
  roleKey: string | null,
  groupAncestorIds: string[],
): { rule: BudgetRule; scope: Exclude<BudgetScopeApplied, 'none'> } | null {
  // 1. user
  const userRule = rules.find((r) => r.scope_type === 'user' && r.scope_id === userId);
  if (userRule) return { rule: userRule, scope: 'user' };

  // 2. group — walk up the ancestor chain so the most specific group wins
  for (const ancestorId of groupAncestorIds) {
    const groupRule = rules.find((r) => r.scope_type === 'group' && r.scope_id === ancestorId);
    if (groupRule) return { rule: groupRule, scope: 'group' };
  }

  // 3. role
  if (roleKey) {
    const roleRule = rules.find((r) => r.scope_type === 'role' && r.scope_id === roleKey);
    if (roleRule) return { rule: roleRule, scope: 'role' };
  }

  // 4. global
  const globalRule = rules.find((r) => r.scope_type === 'global');
  if (globalRule) return { rule: globalRule, scope: 'global' };

  return null;
}

/** Grupos de una persona, del suyo hacia arriba. Un ciclo en los datos no cuelga. */
export function groupAncestorChain(groupId: string, allGroups: readonly OrgGroupLike[]): string[] {
  const parentById = new Map(allGroups.map((group) => [group.id, group.parent_group_id]));
  const chain: string[] = [];
  const visited = new Set<string>();
  let current: string | null = groupId;
  while (current !== null && !visited.has(current)) {
    visited.add(current);
    chain.push(current);
    current = parentById.get(current) ?? null;
  }
  return chain;
}

export interface RuleCandidate {
  id: string;
  roleKey: string | null;
  groupId: string | null;
}

/**
 * Las personas que hoy gastan bajo `ruleId`. Quien está en el grupo pero tiene
 * una regla propia (o una de un subgrupo más cercano) NO entra: un aumento
 * sobre esta regla no le serviría de nada.
 */
export function peopleUnderRule<T extends RuleCandidate>(
  ruleId: string,
  providerRules: BudgetRule[],
  allGroups: readonly OrgGroupLike[],
  people: readonly T[],
): T[] {
  return people.filter((person) => {
    const ancestors = person.groupId ? groupAncestorChain(person.groupId, allGroups) : [];
    return matchRule(providerRules, person.id, person.roleKey, ancestors)?.rule.id === ruleId;
  });
}
