'use server';

// ============================================================
// Estados comerciales y «Tus vistas» (migración 175) — acciones del servidor.
//
// · Estado (compartido): lo cambia quien puede editar la empresa (su alcance
//   comercial, con «Ver como…» incluido). Se escribe con el cliente de la sesión
//   (RLS de `accounts`, 166) y queda en el historial
//   (`account_sales_status_changed`: de → a, motivo, quién, origen).
//   Los estados de HubSpot ganan: con negocio abierto o siendo cliente no se
//   cambia a mano.
// · Tus vistas (personales): sólo las lee y escribe su dueño. Las tablas sólo
//   las toca el servidor (llave de servicio); el dueño sale de la sesión, nunca
//   del navegador.
//
// Nada de esto archiva empresas, toca `pipeline_status` ni escribe en HubSpot.
// ============================================================

import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { requireActiveActor } from '@/modules/contact-enrichment/current-actor.server';
import { anyInScope, currentScopeUserIds, OUT_OF_SCOPE_MESSAGE } from '@/modules/access/record-scope.server';
import {
  ACCOUNT_VIEWS_MAX_PER_USER,
  EMPTY_ACCOUNT_VIEWS_MENU,
  SALES_STATUSES_HIDDEN_FROM_MAIN,
  SALES_STATUS_HUBSPOT_WINS_MESSAGE,
  SALES_STATUS_UNAVAILABLE_MESSAGE,
  buildStatusMenu,
  canChangeSalesStatusManually,
  cleanAccountIds,
  hasReturnedToList,
  isAccountSalesStatus,
  isUuid,
  normalizeAccountViewName,
  normalizeSalesStatusInput,
  salesStatusAuditDetails,
  type AccountSalesStatus,
  type AccountSalesStatusSource,
  type AccountViewsMenu,
  type SetSalesStatusInput,
} from './sales-status';
import { accountIdsHiddenByViews, appToday, isSalesStatusSchemaMissing, loadMyAccountViews } from './sales-status.server';

type Admin = ReturnType<typeof createSupabaseAdminClient>;

export type SalesStatusActionResult =
  | { success: true; changed: number; skipped: number }
  | { success: false; error: string };

export type AccountViewActionResult =
  | { success: true; view: { id: string; name: string; hideFromMainList: boolean } }
  | { success: false; error: string };

export type SimpleActionResult = { success: true } | { success: false; error: string };

export type MoveToViewResult = { success: true; moved: number } | { success: false; error: string };

interface StatusRow {
  id: string;
  owner_id: string | null;
  created_by: string | null;
  archived_at: string | null;
  sales_status: string | null;
  sales_status_source: string | null;
  sales_status_at: string | null;
  sales_status_retry_at: string | null;
  sales_status_reason: string | null;
}

const STATUS_COLUMNS =
  'id, owner_id, created_by, archived_at, sales_status, sales_status_source, sales_status_at, sales_status_retry_at, sales_status_reason';

/** Las empresas pedidas, si TODAS existen y están en el alcance de quien pide. */
async function loadScopedRows(
  admin: Admin,
  ids: string[],
): Promise<{ ok: true; rows: StatusRow[] } | { ok: false; error: string }> {
  const { data, error } = await admin.from('accounts').select(STATUS_COLUMNS).in('id', ids);
  if (isSalesStatusSchemaMissing(error)) return { ok: false, error: SALES_STATUS_UNAVAILABLE_MESSAGE };
  if (error) return { ok: false, error: error.message };
  const rows = (data ?? []) as StatusRow[];
  if (rows.length !== ids.length) return { ok: false, error: 'Alguna de las empresas ya no existe.' };
  const scopeIds = await currentScopeUserIds();
  if (!rows.every((row) => anyInScope(scopeIds, [row.owner_id, row.created_by]))) {
    return { ok: false, error: OUT_OF_SCOPE_MESSAGE };
  }
  return { ok: true, rows };
}

function notifyChanged(): void {
  revalidatePath('/accounts');
}

// ── Estado (compartido) ─────────────────────────────────────────────────────

/** «Mover a… › Estado» y «Cambiar estado»: una o varias empresas. */
export async function setAccountsSalesStatus(
  ids: string[],
  input: SetSalesStatusInput,
): Promise<SalesStatusActionResult> {
  const actor = await requireActiveActor();
  const accountIds = cleanAccountIds(ids);
  if (!accountIds) return { success: false, error: 'Elige entre 1 y 200 empresas.' };
  const normalized = normalizeSalesStatusInput(input, appToday());
  if (!normalized.ok) return { success: false, error: normalized.error };

  const admin = createSupabaseAdminClient();
  const loaded = await loadScopedRows(admin, accountIds);
  if (!loaded.ok) return { success: false, error: loaded.error };

  const active = loaded.rows.filter((row) => !row.archived_at);
  const eligible = active.filter((row) => canChangeSalesStatusManually(row));
  if (eligible.length === 0) {
    return {
      success: false,
      error: active.length === 0 ? 'Las empresas están archivadas.' : SALES_STATUS_HUBSPOT_WINS_MESSAGE,
    };
  }

  const { update } = normalized;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('accounts')
    .update({
      ...update,
      sales_status_at: new Date().toISOString(),
      sales_status_by: actor.internalUserId,
      updated_by: actor.internalUserId,
    })
    .in(
      'id',
      eligible.map((row) => row.id),
    )
    .is('archived_at', null)
    .or('sales_status_source.is.null,sales_status_source.eq.manual')
    .select('id');
  if (isSalesStatusSchemaMissing(error)) return { success: false, error: SALES_STATUS_UNAVAILABLE_MESSAGE };
  if (error) return { success: false, error: error.message };

  const changedIds = new Set((data ?? []).map((row) => row.id as string));
  const before = new Map(eligible.map((row) => [row.id, row.sales_status]));
  await logSalesStatusAudit(
    supabase,
    [...changedIds].map((accountId) => ({
      accountId,
      details: salesStatusAuditDetails({
        from: before.get(accountId) ?? null,
        to: update.sales_status,
        reason: update.sales_status_reason,
        retryAt: update.sales_status_retry_at,
        source: 'manual',
        bulk: accountIds.length > 1 ? { selection_size: accountIds.length } : undefined,
      }),
    })),
    actor.internalUserId,
  );

  notifyChanged();
  return { success: true, changed: changedIds.size, skipped: accountIds.length - changedIds.size };
}

/** «Quitar estado»: la empresa vuelve a la Lista de empresas. */
export async function clearAccountsSalesStatus(ids: string[]): Promise<SalesStatusActionResult> {
  const actor = await requireActiveActor();
  const accountIds = cleanAccountIds(ids);
  if (!accountIds) return { success: false, error: 'Elige entre 1 y 200 empresas.' };

  const admin = createSupabaseAdminClient();
  const loaded = await loadScopedRows(admin, accountIds);
  if (!loaded.ok) return { success: false, error: loaded.error };

  const withStatus = loaded.rows.filter((row) => row.sales_status !== null && !row.archived_at);
  const eligible = withStatus.filter((row) => canChangeSalesStatusManually(row));
  if (eligible.length === 0) {
    return {
      success: false,
      error: withStatus.length === 0 ? 'Esas empresas no tienen estado.' : SALES_STATUS_HUBSPOT_WINS_MESSAGE,
    };
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from('accounts')
    .update({
      sales_status: null,
      sales_status_source: null,
      sales_status_reason: null,
      sales_status_retry_at: null,
      sales_status_at: new Date().toISOString(),
      sales_status_by: actor.internalUserId,
      updated_by: actor.internalUserId,
    })
    .in(
      'id',
      eligible.map((row) => row.id),
    )
    .eq('sales_status_source', 'manual')
    .select('id');
  if (isSalesStatusSchemaMissing(error)) return { success: false, error: SALES_STATUS_UNAVAILABLE_MESSAGE };
  if (error) return { success: false, error: error.message };

  const changedIds = new Set((data ?? []).map((row) => row.id as string));
  const before = new Map(eligible.map((row) => [row.id, row.sales_status]));
  await logSalesStatusAudit(
    supabase,
    [...changedIds].map((accountId) => ({
      accountId,
      details: salesStatusAuditDetails({
        from: before.get(accountId) ?? null,
        to: null,
        reason: null,
        retryAt: null,
        source: 'manual',
        bulk: accountIds.length > 1 ? { selection_size: accountIds.length } : undefined,
      }),
    })),
    actor.internalUserId,
  );

  notifyChanged();
  return { success: true, changed: changedIds.size, skipped: accountIds.length - changedIds.size };
}

async function logSalesStatusAudit(
  supabase: Awaited<ReturnType<typeof createClient>>,
  entries: Array<{ accountId: string; details: Record<string, unknown> }>,
  actorUserId: string,
): Promise<void> {
  if (entries.length === 0) return;
  // El estado ya cambió: si el historial falla no se deshace el cambio, pero
  // tampoco se calla (mismo criterio que `assignAccountsToUser`).
  const { error } = await supabase.from('account_audit').insert(
    entries.map((entry) => ({
      account_id: entry.accountId,
      actor_user_id: actorUserId,
      action_type: 'account_sales_status_changed',
      details: entry.details,
    })),
  );
  if (error) {
    console.error('[logSalesStatusAudit] audit insert failed:', error.message, { accounts: entries.length });
  }
}

export interface AccountSalesStatusInfo {
  available: boolean;
  status: AccountSalesStatus | null;
  source: AccountSalesStatusSource | null;
  reason: string | null;
  retryAt: string | null;
  at: string | null;
  /** Volvió sola a la lista («Volvió: retomar»). */
  returned: boolean;
  canChange: boolean;
  /** La vista tuya en la que está (si está en alguna). */
  view: { id: string; name: string } | null;
}

const UNAVAILABLE_INFO: AccountSalesStatusInfo = {
  available: false,
  status: null,
  source: null,
  reason: null,
  retryAt: null,
  at: null,
  returned: false,
  canChange: false,
  view: null,
};

/** El chip de estado de la ficha. */
export async function getAccountSalesStatus(accountId: string): Promise<AccountSalesStatusInfo> {
  const actor = await requireActiveActor();
  if (!isUuid(accountId)) return UNAVAILABLE_INFO;
  const admin = createSupabaseAdminClient();
  const loaded = await loadScopedRows(admin, [accountId.toLowerCase()]);
  if (!loaded.ok) return UNAVAILABLE_INFO;
  const row = loaded.rows[0];
  const status = isAccountSalesStatus(row.sales_status) ? row.sales_status : null;

  const { data: item, error: itemError } = await admin
    .from('account_view_items')
    .select('view_id, account_views!inner(id, name)')
    .eq('owner_id', actor.internalUserId)
    .eq('account_id', row.id)
    .maybeSingle();
  const viewRow = itemError ? null : (item as { account_views?: { id: string; name: string } | null } | null)?.account_views ?? null;

  const now = new Date();
  return {
    available: true,
    status,
    source: (row.sales_status_source as AccountSalesStatusSource | null) ?? null,
    reason: row.sales_status_reason,
    retryAt: row.sales_status_retry_at,
    at: row.sales_status_at,
    returned: hasReturnedToList(
      { sales_status: status, sales_status_at: row.sales_status_at, sales_status_retry_at: row.sales_status_retry_at },
      appToday(now),
      now,
    ),
    canChange: !row.archived_at && canChangeSalesStatusManually(row),
    view: viewRow ? { id: viewRow.id, name: viewRow.name } : null,
  };
}

// ── Menú lateral ────────────────────────────────────────────────────────────

/** Los grupos «Estados» y «Tus vistas» del menú, con cuántas empresas de tu alcance hay en cada uno. */
export async function getAccountViewsMenu(): Promise<AccountViewsMenu> {
  const actor = await requireActiveActor();
  const admin = createSupabaseAdminClient();
  const scopeIds = await currentScopeUserIds();
  if (scopeIds !== null && scopeIds.length === 0) return { ...EMPTY_ACCOUNT_VIEWS_MENU, available: true, states: buildStatusMenu({}) };

  let statusQuery = admin
    .from('accounts')
    .select('id, sales_status, sales_status_at, sales_status_retry_at')
    .not('sales_status', 'is', null)
    .is('archived_at', null)
    .limit(10000);
  if (scopeIds !== null) {
    // HUBSPOT-OWNER-GUARD-1 — sólo el responsable (haber creado la empresa ya no da acceso).
    statusQuery = statusQuery.in('owner_id', scopeIds);
  }
  const [statusResult, viewsLoad] = await Promise.all([statusQuery, loadMyAccountViews(actor.internalUserId, admin)]);
  if (isSalesStatusSchemaMissing(statusResult.error) || !viewsLoad.available) return EMPTY_ACCOUNT_VIEWS_MENU;
  if (statusResult.error) throw new Error(`getAccountViewsMenu: ${statusResult.error.message}`);

  const now = new Date();
  const today = appToday(now);
  const counts: Partial<Record<AccountSalesStatus, number>> = {};
  const outside = new Set<string>();
  for (const row of (statusResult.data ?? []) as Array<{
    id: string;
    sales_status: string | null;
    sales_status_at: string | null;
    sales_status_retry_at: string | null;
  }>) {
    if (!isAccountSalesStatus(row.sales_status)) continue;
    const snapshot = { ...row, sales_status: row.sales_status };
    if (hasReturnedToList(snapshot, today, now)) continue;
    counts[row.sales_status] = (counts[row.sales_status] ?? 0) + 1;
    if ((SALES_STATUSES_HIDDEN_FROM_MAIN as readonly string[]).includes(row.sales_status)) outside.add(row.id);
  }

  // Las empresas de tus vistas que siguen activas (y en tu alcance).
  const itemIds = [...new Set(viewsLoad.items.map((item) => item.account_id))];
  const activeItemIds = await activeScopedAccountIds(admin, itemIds, scopeIds);
  const perView = new Map<string, number>();
  for (const item of viewsLoad.items) {
    if (!activeItemIds.has(item.account_id)) continue;
    perView.set(item.view_id, (perView.get(item.view_id) ?? 0) + 1);
  }
  for (const id of accountIdsHiddenByViews(viewsLoad)) if (activeItemIds.has(id)) outside.add(id);

  return {
    available: true,
    states: buildStatusMenu(counts),
    views: viewsLoad.views.map((view) => ({
      id: view.id,
      name: view.name,
      count: perView.get(view.id) ?? 0,
      hideFromMainList: view.hide_from_main_list,
    })),
    outsideMainCount: outside.size,
  };
}

async function activeScopedAccountIds(admin: Admin, ids: string[], scopeIds: string[] | null): Promise<Set<string>> {
  const result = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const { data } = await admin.from('accounts').select('id, owner_id, created_by').in('id', chunk).is('archived_at', null);
    for (const row of (data ?? []) as Array<{ id: string; owner_id: string | null; created_by: string | null }>) {
      if (anyInScope(scopeIds, [row.owner_id, row.created_by])) result.add(row.id);
    }
  }
  return result;
}

// ── Tus vistas (personales) ─────────────────────────────────────────────────

export interface MyAccountViewOption {
  id: string;
  name: string;
  hideFromMainList: boolean;
}

/** Tus vistas, para «Mover a…». */
export async function getMyAccountViewOptions(): Promise<{ available: boolean; views: MyAccountViewOption[] }> {
  const actor = await requireActiveActor();
  const load = await loadMyAccountViews(actor.internalUserId);
  if (!load.available) return { available: false, views: [] };
  return {
    available: true,
    views: load.views.map((view) => ({ id: view.id, name: view.name, hideFromMainList: view.hide_from_main_list })),
  };
}

/** El nombre de una vista TUYA (título de la lista); `null` si no existe o es de otra persona. */
export async function getMyAccountView(viewId: string): Promise<MyAccountViewOption | null> {
  const actor = await requireActiveActor();
  if (!isUuid(viewId)) return null;
  const { data, error } = await createSupabaseAdminClient()
    .from('account_views')
    .select('id, name, hide_from_main_list')
    .eq('id', viewId)
    .eq('owner_id', actor.internalUserId)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as { id: string; name: string; hide_from_main_list: boolean };
  return { id: row.id, name: row.name, hideFromMainList: row.hide_from_main_list };
}

export async function createAccountView(input: { name: string; hideFromMainList?: boolean }): Promise<AccountViewActionResult> {
  const actor = await requireActiveActor();
  const admin = createSupabaseAdminClient();
  const { data: existing, error: readError } = await admin
    .from('account_views')
    .select('id, name, position')
    .eq('owner_id', actor.internalUserId);
  if (isSalesStatusSchemaMissing(readError)) return { success: false, error: SALES_STATUS_UNAVAILABLE_MESSAGE };
  if (readError) return { success: false, error: readError.message };
  const views = (existing ?? []) as Array<{ id: string; name: string; position: number }>;
  if (views.length >= ACCOUNT_VIEWS_MAX_PER_USER) {
    return { success: false, error: `Puedes tener hasta ${ACCOUNT_VIEWS_MAX_PER_USER} vistas. Elimina alguna para crear otra.` };
  }
  const name = normalizeAccountViewName(input?.name, views);
  if (!name.ok) return { success: false, error: name.error };

  const { data, error } = await admin
    .from('account_views')
    .insert({
      owner_id: actor.internalUserId,
      name: name.name,
      hide_from_main_list: input?.hideFromMainList === true,
      position: views.reduce((max, view) => Math.max(max, view.position), -1) + 1,
    })
    .select('id, name, hide_from_main_list')
    .single();
  if (error?.code === '23505') return { success: false, error: `Ya tienes una vista que se llama «${name.name}».` };
  if (error || !data) return { success: false, error: error?.message ?? 'No se pudo crear la vista.' };
  notifyChanged();
  const row = data as { id: string; name: string; hide_from_main_list: boolean };
  return { success: true, view: { id: row.id, name: row.name, hideFromMainList: row.hide_from_main_list } };
}

/** La vista, si es de quien pide. */
async function loadOwnView(admin: Admin, viewId: string, ownerId: string) {
  if (!isUuid(viewId)) return null;
  const { data } = await admin
    .from('account_views')
    .select('id, name, hide_from_main_list')
    .eq('id', viewId)
    .eq('owner_id', ownerId)
    .maybeSingle();
  return (data as { id: string; name: string; hide_from_main_list: boolean } | null) ?? null;
}

const VIEW_NOT_FOUND = 'No encontramos esa vista (o no es tuya).';

export async function renameAccountView(viewId: string, newName: string): Promise<AccountViewActionResult> {
  const actor = await requireActiveActor();
  const admin = createSupabaseAdminClient();
  const view = await loadOwnView(admin, viewId, actor.internalUserId);
  if (!view) return { success: false, error: VIEW_NOT_FOUND };
  const { data: existing } = await admin.from('account_views').select('id, name').eq('owner_id', actor.internalUserId);
  const name = normalizeAccountViewName(newName, (existing ?? []) as Array<{ id: string; name: string }>, view.id);
  if (!name.ok) return { success: false, error: name.error };
  const { error } = await admin
    .from('account_views')
    .update({ name: name.name })
    .eq('id', view.id)
    .eq('owner_id', actor.internalUserId);
  if (error?.code === '23505') return { success: false, error: `Ya tienes una vista que se llama «${name.name}».` };
  if (error) return { success: false, error: error.message };
  notifyChanged();
  return { success: true, view: { id: view.id, name: name.name, hideFromMainList: view.hide_from_main_list } };
}

/** «Sacar o no de la lista principal». */
export async function setAccountViewHideFromMain(viewId: string, hide: boolean): Promise<AccountViewActionResult> {
  const actor = await requireActiveActor();
  const admin = createSupabaseAdminClient();
  const view = await loadOwnView(admin, viewId, actor.internalUserId);
  if (!view) return { success: false, error: VIEW_NOT_FOUND };
  const { error } = await admin
    .from('account_views')
    .update({ hide_from_main_list: hide === true })
    .eq('id', view.id)
    .eq('owner_id', actor.internalUserId);
  if (error) return { success: false, error: error.message };
  notifyChanged();
  return { success: true, view: { id: view.id, name: view.name, hideFromMainList: hide === true } };
}

/** Eliminar una vista NO borra ni archiva sus empresas: vuelven a la lista. */
export async function deleteAccountView(viewId: string): Promise<SimpleActionResult> {
  const actor = await requireActiveActor();
  const admin = createSupabaseAdminClient();
  const view = await loadOwnView(admin, viewId, actor.internalUserId);
  if (!view) return { success: false, error: VIEW_NOT_FOUND };
  const { error } = await admin.from('account_views').delete().eq('id', view.id).eq('owner_id', actor.internalUserId);
  if (error) return { success: false, error: error.message };
  notifyChanged();
  return { success: true };
}

/** «Mover a… › Tus vistas». Una empresa está en una sola vista tuya: si estaba en otra, se mueve. */
export async function moveAccountsToView(ids: string[], viewId: string): Promise<MoveToViewResult> {
  const actor = await requireActiveActor();
  const accountIds = cleanAccountIds(ids);
  if (!accountIds) return { success: false, error: 'Elige entre 1 y 200 empresas.' };
  const admin = createSupabaseAdminClient();
  const view = await loadOwnView(admin, viewId, actor.internalUserId);
  if (!view) return { success: false, error: VIEW_NOT_FOUND };
  const loaded = await loadScopedRows(admin, accountIds);
  if (!loaded.ok) return { success: false, error: loaded.error };

  const { error } = await admin.from('account_view_items').upsert(
    accountIds.map((accountId) => ({
      view_id: view.id,
      account_id: accountId,
      owner_id: actor.internalUserId,
      added_by: actor.internalUserId,
      added_at: new Date().toISOString(),
    })),
    { onConflict: 'owner_id,account_id' },
  );
  if (isSalesStatusSchemaMissing(error)) return { success: false, error: SALES_STATUS_UNAVAILABLE_MESSAGE };
  if (error) return { success: false, error: error.message };
  notifyChanged();
  return { success: true, moved: accountIds.length };
}

/** «Quitar de la vista»: la empresa sale de tu vista (no cambia nada más). */
export async function removeAccountsFromViews(ids: string[]): Promise<MoveToViewResult> {
  const actor = await requireActiveActor();
  const accountIds = cleanAccountIds(ids);
  if (!accountIds) return { success: false, error: 'Elige entre 1 y 200 empresas.' };
  const { data, error } = await createSupabaseAdminClient()
    .from('account_view_items')
    .delete()
    .eq('owner_id', actor.internalUserId)
    .in('account_id', accountIds)
    .select('account_id');
  if (isSalesStatusSchemaMissing(error)) return { success: false, error: SALES_STATUS_UNAVAILABLE_MESSAGE };
  if (error) return { success: false, error: error.message };
  notifyChanged();
  return { success: true, moved: (data ?? []).length };
}
