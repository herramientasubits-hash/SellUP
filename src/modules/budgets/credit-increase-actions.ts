'use server';

// ============================================================
// budgets — subir créditos a personas de una regla (dueña 16-12)
// ============================================================
// La regla es de un grupo y a alguien se le acabaron: un administrador le da
// más sólo a esa persona, o a varias, cada una con su cantidad. Se guarda como
// `grant` (migración 163): el límite del grupo no cambia. Los aumentos del
// período en curso se pueden editar o quitar; los de un período cerrado no,
// porque ya cuentan en la reserva.

import { revalidatePath } from 'next/cache';
import { getCurrentUser, isCurrentUserAdmin } from '@/modules/access/actions';
import { getActiveRulesForProvider, getAdminClient, getAllOrgGroups } from './queries';
import { getPeriodBounds } from './periods';
import { peopleUnderRule, type RuleCandidate } from './rule-match-core';
import { cleanCreditNote, parseCreditAmount, parsePersonCredits, type PersonCredits } from './credit-input-core';
import { notifyDirectGrants } from './approval-requests.server';
import type { BudgetRule } from './types';

type AdminClient = ReturnType<typeof getAdminClient>;

export interface ActionResult {
  success: boolean;
  error?: string;
}

const NOT_ALLOWED: ActionResult = { success: false, error: 'No autorizado.' };
const OWN_CREDITS_ERROR = 'No puedes cambiar tus propios créditos: pídeselo a otro administrador.';

interface Person extends RuleCandidate {
  name: string;
  email: string;
}

export interface CreditIncreaseRow {
  id: string;
  /** `null` = recarga para todos los que comparten la regla. */
  beneficiaryName: string | null;
  credits: number;
  note: string | null;
  createdByName: string | null;
  createdAt: string;
  /** Viene de una solicitud aprobada. */
  fromRequest: boolean;
  /** Es de quien mira: lo cambia otro administrador. */
  isOwn: boolean;
}

export interface RuleCreditIncreases {
  people: Array<{ id: string; name: string; email: string }>;
  increases: CreditIncreaseRow[];
}

function refreshScreens(): void {
  revalidatePath('/settings/providers', 'layout');
  revalidatePath('/credit-approvals');
}

function displayName(user: { full_name?: unknown; email?: unknown } | null | undefined): string {
  return (user?.full_name as string | null) || (user?.email as string | null) || 'Alguien';
}

async function readCreditRule(admin: AdminClient, ruleId: string): Promise<BudgetRule | null> {
  const { data } = await admin.from('budget_rules').select('*').eq('id', ruleId).maybeSingle();
  const rule = data as BudgetRule | null;
  return rule && rule.is_active && rule.limit_credits !== null ? rule : null;
}

/** Personas activas que hoy gastan bajo esta regla. */
async function readPeopleUnderRule(admin: AdminClient, rule: BudgetRule): Promise<Person[]> {
  const [rules, groups, users, roles] = await Promise.all([
    getActiveRulesForProvider(admin, rule.provider_key),
    getAllOrgGroups(admin),
    admin
      .from('internal_users')
      .select('id, full_name, email, role_id, group_id')
      .eq('access_status', 'active')
      .order('full_name'),
    admin.from('roles').select('id, key'),
  ]);
  if (users.error || roles.error) throw new Error('people read failed');
  const roleKeys = new Map((roles.data ?? []).map((role) => [role.id as string, role.key as string]));
  const people = (users.data ?? []).map((user) => ({
    id: user.id as string,
    name: displayName(user),
    email: user.email as string,
    roleKey: roleKeys.get(user.role_id as string) ?? null,
    groupId: (user.group_id as string | null) ?? null,
  }));
  return peopleUnderRule(rule.id, rules, groups, people);
}

// ─── Leer: a quién se le puede subir y qué se dio este período ───────────────

export async function getRuleCreditIncreases(ruleId: string): Promise<RuleCreditIncreases | null> {
  if (!(await isCurrentUserAdmin())) return null;
  try {
    const admin = getAdminClient();
    const [me, rule] = await Promise.all([getCurrentUser(), readCreditRule(admin, ruleId)]);
    if (!rule) return null;

    const [people, adjustments] = await Promise.all([
      readPeopleUnderRule(admin, rule),
      admin
        .from('budget_rule_adjustments')
        .select('id, credits, note, beneficiary_user_id, approval_request_id, created_by, created_at')
        .eq('rule_id', rule.id)
        .eq('period_start', getPeriodBounds(rule.period_type).start.toISOString())
        .order('created_at', { ascending: false }),
    ]);
    if (adjustments.error) throw new Error(adjustments.error.message);

    const rows = adjustments.data ?? [];
    const userIds = [...new Set(rows.flatMap((row) => [row.beneficiary_user_id, row.created_by]).filter(Boolean))] as string[];
    const { data: users } = userIds.length
      ? await admin.from('internal_users').select('id, full_name, email').in('id', userIds)
      : { data: [] };
    const names = new Map((users ?? []).map((user) => [user.id as string, displayName(user)]));

    return {
      people: people
        .filter((person) => person.id !== me?.id)
        .map(({ id, name, email }) => ({ id, name, email })),
      increases: rows.map((row) => ({
        id: row.id as string,
        beneficiaryName: row.beneficiary_user_id ? (names.get(row.beneficiary_user_id) ?? 'Alguien') : null,
        credits: Number(row.credits),
        note: (row.note as string | null) ?? null,
        createdByName: row.created_by ? (names.get(row.created_by) ?? null) : null,
        createdAt: row.created_at as string,
        fromRequest: row.approval_request_id !== null,
        isOwn: row.beneficiary_user_id !== null && row.beneficiary_user_id === me?.id,
      })),
    };
  } catch (err) {
    console.error('[getRuleCreditIncreases]', err instanceof Error ? err.message.slice(0, 200) : 'error');
    return null;
  }
}

// ─── Dar créditos a una o varias personas ────────────────────────────────────

interface CreatedGrant {
  adjustmentId: string;
  userId: string;
  credits: number;
}

/**
 * Si la persona ya tenía una solicitud esperando, este aumento la responde: se
 * cierra como aprobada para que nadie le dé los mismos créditos otra vez. Va
 * DESPUÉS de guardar los créditos: si algo falla aquí, la solicitud sigue
 * pendiente, nunca aprobada sin créditos.
 */
async function answerPendingRequests(
  admin: AdminClient,
  input: { ruleId: string; periodStart: string; grants: readonly CreatedGrant[]; deciderId: string; note: string | null },
): Promise<void> {
  for (const grant of input.grants) {
    const { data, error } = await admin
      .from('budget_approval_requests')
      .update({
        status: 'approved',
        approved_credits: grant.credits,
        decided_by: input.deciderId,
        decided_at: new Date().toISOString(),
        decision_note: input.note,
      })
      .eq('rule_id', input.ruleId)
      .eq('requester_user_id', grant.userId)
      .eq('period_start', input.periodStart)
      .eq('status', 'pending')
      .select('id');
    if (error) console.error('[grantCreditsToPeople] request close', error.message.slice(0, 200));
    const requestId = data?.[0]?.id as string | undefined;
    if (!requestId) continue;
    const { error: linkError } = await admin
      .from('budget_rule_adjustments')
      .update({ approval_request_id: requestId })
      .eq('id', grant.adjustmentId);
    if (linkError) console.error('[grantCreditsToPeople] request link', linkError.message.slice(0, 200));
  }
}

export async function grantCreditsToPeople(input: {
  ruleId: string;
  entries: PersonCredits[];
  note?: string | null;
}): Promise<ActionResult> {
  if (!(await isCurrentUserAdmin())) return NOT_ALLOWED;
  const entries = parsePersonCredits(input.entries);
  if (!entries) {
    return { success: false, error: 'Elige al menos una persona y escribe cuántos créditos le das (un número entero mayor a 0).' };
  }
  const me = await getCurrentUser();
  if (!me) return NOT_ALLOWED;
  if (entries.some((entry) => entry.userId === me.id)) return { success: false, error: OWN_CREDITS_ERROR };

  const admin = getAdminClient();
  const rule = await readCreditRule(admin, input.ruleId);
  if (!rule) return { success: false, error: 'La regla ya no está activa o no tiene límite en créditos.' };

  let eligible: Set<string>;
  try {
    eligible = new Set((await readPeopleUnderRule(admin, rule)).map((person) => person.id));
  } catch (err) {
    console.error('[grantCreditsToPeople]', err instanceof Error ? err.message.slice(0, 200) : 'error');
    return { success: false, error: 'No pudimos comprobar las personas de esta regla. Vuelve a probar.' };
  }
  if (entries.some((entry) => !eligible.has(entry.userId))) {
    return { success: false, error: 'Alguna persona ya no usa esta regla. Cierra el panel y vuelve a abrirlo.' };
  }

  const note = cleanCreditNote(input.note);
  const periodStart = getPeriodBounds(rule.period_type).start.toISOString();

  // Un solo insert: o quedan todos los aumentos o ninguno.
  const { data: created, error } = await admin
    .from('budget_rule_adjustments')
    .insert(
      entries.map((entry) => ({
        rule_id: rule.id,
        period_start: periodStart,
        kind: 'grant',
        credits: entry.credits,
        beneficiary_user_id: entry.userId,
        note,
        created_by: me.id,
      })),
    )
    .select('id, beneficiary_user_id, credits');
  if (error) {
    console.error('[grantCreditsToPeople]', error.message.slice(0, 200));
    return { success: false, error: 'No pudimos guardar los aumentos. No se le dieron créditos a nadie.' };
  }

  const grants = (created ?? []).map((row) => ({
    adjustmentId: row.id as string,
    userId: row.beneficiary_user_id as string,
    credits: Number(row.credits),
  }));
  await answerPendingRequests(admin, { ruleId: rule.id, periodStart, grants, deciderId: me.id, note });
  await notifyDirectGrants(admin, {
    providerKey: rule.provider_key,
    granterName: displayName(me as { full_name?: unknown; email?: unknown }),
    grants,
  });
  refreshScreens();
  return { success: true };
}

// ─── Editar o quitar un aumento del período en curso ─────────────────────────

interface EditableIncrease {
  id: string;
  requestId: string | null;
}

async function readEditableIncrease(
  admin: AdminClient,
  increaseId: string,
  myId: string,
): Promise<EditableIncrease | { error: string }> {
  const { data: row } = await admin
    .from('budget_rule_adjustments')
    .select('id, rule_id, period_start, beneficiary_user_id, approval_request_id')
    .eq('id', increaseId)
    .maybeSingle();
  if (!row) return { error: 'Este aumento ya no existe.' };
  if (row.beneficiary_user_id === myId) return { error: OWN_CREDITS_ERROR };
  const { data: rule } = await admin.from('budget_rules').select('period_type').eq('id', row.rule_id).maybeSingle();
  if (!rule) return { error: 'La regla de este aumento ya no existe.' };
  const currentStart = getPeriodBounds(rule.period_type as BudgetRule['period_type']).start.getTime();
  if (Date.parse(row.period_start as string) !== currentStart) {
    return { error: 'Sólo se pueden cambiar los aumentos del período en curso.' };
  }
  return { id: row.id as string, requestId: (row.approval_request_id as string | null) ?? null };
}

export async function updateCreditIncrease(input: {
  increaseId: string;
  credits: number;
  note?: string | null;
}): Promise<ActionResult> {
  if (!(await isCurrentUserAdmin())) return NOT_ALLOWED;
  const me = await getCurrentUser();
  if (!me) return NOT_ALLOWED;
  const credits = parseCreditAmount(input.credits);
  if (credits === null) return { success: false, error: 'Escribe un número entero mayor a 0. Para dejarlo en cero, quita el aumento.' };

  const admin = getAdminClient();
  const target = await readEditableIncrease(admin, input.increaseId, me.id);
  if ('error' in target) return { success: false, error: target.error };

  const { data, error } = await admin
    .from('budget_rule_adjustments')
    .update({ credits, note: cleanCreditNote(input.note) })
    .eq('id', target.id)
    .select('id');
  if (error) {
    console.error('[updateCreditIncrease]', error.message.slice(0, 200));
    return { success: false, error: 'No pudimos guardar el cambio.' };
  }
  if (!data?.length) return { success: false, error: 'Este aumento ya no existe.' };

  if (target.requestId) {
    // La solicitud muestra lo mismo que de verdad recibió la persona.
    const { error: requestError } = await admin
      .from('budget_approval_requests')
      .update({ approved_credits: credits })
      .eq('id', target.requestId)
      .eq('status', 'approved');
    if (requestError) console.error('[updateCreditIncrease] request sync', requestError.message.slice(0, 200));
  }
  refreshScreens();
  return { success: true };
}

export async function removeCreditIncrease(increaseId: string): Promise<ActionResult> {
  if (!(await isCurrentUserAdmin())) return NOT_ALLOWED;
  const me = await getCurrentUser();
  if (!me) return NOT_ALLOWED;

  const admin = getAdminClient();
  const target = await readEditableIncrease(admin, increaseId, me.id);
  if ('error' in target) return { success: false, error: target.error };

  const { error } = await admin.from('budget_rule_adjustments').delete().eq('id', target.id);
  if (error) {
    console.error('[removeCreditIncrease]', error.message.slice(0, 200));
    return { success: false, error: 'No pudimos quitar el aumento.' };
  }

  if (target.requestId) {
    const { error: requestError } = await admin
      .from('budget_approval_requests')
      .update({ status: 'cancelled', approved_credits: null, decided_by: me.id, decided_at: new Date().toISOString() })
      .eq('id', target.requestId);
    if (requestError) console.error('[removeCreditIncrease] request sync', requestError.message.slice(0, 200));
  }
  refreshScreens();
  return { success: true };
}
