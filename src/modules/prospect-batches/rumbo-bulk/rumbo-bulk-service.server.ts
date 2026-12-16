import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { isAgent1CorporateTreeSearchEnabled, isAgent1SupplierSearchEnabled } from '@/lib/feature-flags.server';
import { currentScopeUserIds } from '@/modules/access/record-scope.server';
import { loadDirectoryUsers } from '@/modules/access/user-directory.server';
import {
  RUMBO_BULK_CONCURRENCY,
  countRumboBulkItems,
  isRumboBulkRunSettled,
  parseRumboBulkAnswers,
  parseRumboBulkRows,
  type ResolvedBulkCompany,
  type RumboBulkAnswers,
  type RumboBulkItemStatus,
  type RumboBulkMode,
} from './rumbo-bulk-core';
import { runRumboBulkItemStep, type RumboBulkItemResult } from './rumbo-bulk-runner.server';
import { toRumboBulkRunView, type RumboBulkItemRow, type RumboBulkRunRow, type RumboBulkRunView } from './rumbo-bulk-view';

/**
 * Rumbo por lotes — el grupo y sus filas (servicio de servidor).
 *
 * Quién (D1): cualquier persona activa que ve la opción. Quién ve el grupo: quien lo
 * creó, su cadena hacia arriba (manager / líder en cascada) y el admin — el alcance
 * comercial de siempre. Quién lo conduce y reintenta: sólo quien lo creó, porque cada
 * corrida va con SU sesión y SU presupuesto.
 */

type Admin = ReturnType<typeof createSupabaseAdminClient>;

const RUN_COLUMNS = 'id, mode, created_at, created_by, status, answers';
const ITEM_COLUMNS =
  'id, run_id, position, input_hubspot_id, input_name, resolved, status, batch_ids, result, error, note, client_request_id';

export async function currentActiveInternalUserId(): Promise<string | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase
    .from('internal_users')
    .select('id')
    .eq('auth_user_id', user.id)
    .eq('access_status', 'active')
    .maybeSingle();
  return (data?.id as string | undefined) ?? null;
}

/** ¿Esta forma se puede lanzar hoy? (las mismas banderas que «para una empresa»). */
function modeAvailable(mode: RumboBulkMode): string | null {
  if (mode === 'corporate_tree' && !isAgent1CorporateTreeSearchEnabled()) return 'La búsqueda en árbol todavía no está activada.';
  if (mode === 'suppliers' && !isAgent1SupplierSearchEnabled()) return 'La búsqueda de proveedores todavía no está activada.';
  return null;
}

export type CreateRumboBulkRunResult = { ok: true; runId: string } | { ok: false; message: string };

export async function createRumboBulkRun(userId: string, body: unknown): Promise<CreateRumboBulkRunResult> {
  const value = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const answers = parseRumboBulkAnswers(value.answers);
  if (!answers.ok) return answers;
  const rows = parseRumboBulkRows(value.rows);
  if (!rows.ok) return rows;
  const unavailable = modeAvailable(answers.answers.mode);
  if (unavailable) return { ok: false, message: unavailable };

  const admin = createSupabaseAdminClient();
  const { data: run, error } = await admin
    .from('rumbo_bulk_runs')
    .insert({ created_by: userId, mode: answers.answers.mode, answers: answers.answers, total_items: rows.rows.length })
    .select('id')
    .single();
  if (error || !run) {
    console.error('[rumbo-bulk] no se pudo crear el grupo', error?.message);
    return { ok: false, message: 'No pude guardar el lote. ¿Está aplicada la migración 177?' };
  }
  const runId = run.id as string;
  const { error: itemsError } = await admin.from('rumbo_bulk_items').insert(
    rows.rows.map((row, position) => ({
      run_id: runId,
      position,
      input_hubspot_id: row.hubspotId,
      input_name: row.name,
    })),
  );
  if (itemsError) {
    console.error('[rumbo-bulk] no se pudieron guardar las filas', itemsError.message);
    await admin.from('rumbo_bulk_runs').update({ status: 'cancelled', finished_at: new Date().toISOString() }).eq('id', runId);
    return { ok: false, message: 'No pude guardar las empresas del lote. Intenta de nuevo.' };
  }
  return { ok: true, runId };
}

async function loadViews(admin: Admin, runs: RumboBulkRunRow[], viewerId: string | null): Promise<RumboBulkRunView[]> {
  if (runs.length === 0) return [];
  const [{ data: items }, people] = await Promise.all([
    admin.from('rumbo_bulk_items').select(ITEM_COLUMNS).in('run_id', runs.map((run) => run.id)),
    loadDirectoryUsers(runs.map((run) => run.created_by)).catch(() => new Map()),
  ]);
  const byRun = new Map<string, RumboBulkItemRow[]>();
  for (const item of (items as Array<RumboBulkItemRow & { run_id: string }> | null) ?? []) {
    byRun.set(item.run_id, [...(byRun.get(item.run_id) ?? []), item]);
  }
  return runs.map((run) =>
    toRumboBulkRunView(run, byRun.get(run.id) ?? [], {
      userId: viewerId,
      createdByName: people.get(run.created_by)?.name ?? null,
    }),
  );
}

/** Los grupos que ve quien mira (los suyos y los de su gente), más nuevos arriba. */
export async function listRumboBulkRunsForViewer(
  viewerId: string,
  options: { onlyOwnRunning?: boolean; limit?: number } = {},
): Promise<RumboBulkRunView[]> {
  const admin = createSupabaseAdminClient();
  let query = admin.from('rumbo_bulk_runs').select(RUN_COLUMNS).order('created_at', { ascending: false }).limit(options.limit ?? 30);
  if (options.onlyOwnRunning) {
    query = query.eq('created_by', viewerId).eq('status', 'running');
  } else {
    const scope = await currentScopeUserIds();
    if (scope !== null) query = query.in('created_by', scope.length > 0 ? [...new Set([viewerId, ...scope])] : [viewerId]);
  }
  const { data, error } = await query;
  if (error) return [];
  return loadViews(admin, (data as RumboBulkRunRow[] | null) ?? [], viewerId);
}

export async function getRumboBulkRunForViewer(viewerId: string, runId: string): Promise<RumboBulkRunView | null> {
  const admin = createSupabaseAdminClient();
  const { data } = await admin.from('rumbo_bulk_runs').select(RUN_COLUMNS).eq('id', runId).maybeSingle();
  const run = data as RumboBulkRunRow | null;
  if (!run) return null;
  if (run.created_by !== viewerId) {
    const scope = await currentScopeUserIds();
    if (scope !== null && !scope.includes(run.created_by)) return null;
  }
  return (await loadViews(admin, [run], viewerId))[0] ?? null;
}

export type RumboBulkStepResponse =
  | { ok: true; next: 'continue' | 'wait' | 'done'; itemId: string | null }
  | { ok: false; message: string };

type ClaimedItem = {
  id: string;
  run_id: string;
  input_hubspot_id: string | null;
  input_name: string | null;
  resolved: ResolvedBulkCompany | null;
  result: RumboBulkItemResult | null;
  client_request_id: string;
};

async function settleRunIfDone(admin: Admin, runId: string): Promise<boolean> {
  const { data } = await admin.from('rumbo_bulk_items').select('status').eq('run_id', runId);
  const counts = countRumboBulkItems((data as Array<{ status: RumboBulkItemStatus }> | null) ?? []);
  if (!isRumboBulkRunSettled(counts)) return false;
  await admin
    .from('rumbo_bulk_runs')
    .update({ status: 'completed', finished_at: new Date().toISOString() })
    .eq('id', runId)
    .eq('status', 'running');
  return true;
}

/**
 * Sección 5 / D4 — conduce UN paso del grupo: toma la siguiente empresa si hay menos de 2
 * corriendo, corre su fase siguiente con la sesión de quien lo lanzó y la deja escrita.
 * La llaman el Centro de procesos (2 pedidos a la vez) y la cadena del servidor.
 */
export async function stepRumboBulkRun(userId: string, runId: string): Promise<RumboBulkStepResponse> {
  const actionStartedAtMs = Date.now();
  const admin = createSupabaseAdminClient();
  const { data: runData } = await admin.from('rumbo_bulk_runs').select(RUN_COLUMNS).eq('id', runId).maybeSingle();
  const run = runData as (RumboBulkRunRow & { answers: unknown }) | null;
  if (!run || run.created_by !== userId) return { ok: false, message: 'No encontré ese lote.' };
  if (run.status !== 'running') return { ok: true, next: 'done', itemId: null };
  const answers = parseRumboBulkAnswers(run.answers);
  if (!answers.ok) return { ok: false, message: answers.message };

  const { data: claimed, error } = await admin.rpc('claim_rumbo_bulk_item', {
    p_run_id: runId,
    p_max_running: RUMBO_BULK_CONCURRENCY,
  });
  if (error) {
    console.error('[rumbo-bulk] no se pudo tomar la siguiente empresa', error.message);
    return { ok: false, message: 'No pude seguir con el lote. Intenta de nuevo.' };
  }
  const item = ((claimed as ClaimedItem[] | null) ?? [])[0] ?? null;
  if (!item) {
    const done = await settleRunIfDone(admin, runId);
    return { ok: true, next: done ? 'done' : 'wait', itemId: null };
  }

  const outcome = await runRumboBulkItemStep(
    {
      id: item.id,
      runId,
      inputHubSpotId: item.input_hubspot_id,
      inputName: item.input_name,
      resolved: item.resolved,
      result: item.result,
      clientRequestId: item.client_request_id,
    },
    answers.answers as RumboBulkAnswers,
    { runId, internalUserId: userId, actionStartedAtMs },
  );
  const finished = outcome.status === 'done' || outcome.status === 'failed' || outcome.status === 'not_found';
  await admin
    .from('rumbo_bulk_items')
    .update({
      status: outcome.status,
      resolved: outcome.resolved,
      result: outcome.result,
      batch_ids: outcome.batchIds,
      error: 'error' in outcome ? outcome.error : null,
      note: outcome.note,
      finished_at: finished ? new Date().toISOString() : null,
    })
    .eq('id', item.id)
    .eq('status', 'running');
  await settleRunIfDone(admin, runId);
  return { ok: true, next: 'continue', itemId: item.id };
}

/** «Reintentar» relanza SÓLO esa empresa (desde la fase que falló). */
export async function retryRumboBulkItem(userId: string, runId: string, itemId: string): Promise<{ ok: boolean; message?: string }> {
  const admin = createSupabaseAdminClient();
  const { data: run } = await admin.from('rumbo_bulk_runs').select('id, created_by').eq('id', runId).maybeSingle();
  if (!run || run.created_by !== userId) return { ok: false, message: 'No encontré ese lote.' };
  const { data: updated, error } = await admin
    .from('rumbo_bulk_items')
    .update({ status: 'pending', error: null, finished_at: null })
    .eq('id', itemId)
    .eq('run_id', runId)
    .eq('status', 'failed')
    .select('id');
  if (error || !updated || (updated as unknown[]).length === 0) return { ok: false, message: 'Esa empresa no se puede reintentar.' };
  await admin.from('rumbo_bulk_runs').update({ status: 'running', finished_at: null }).eq('id', runId);
  return { ok: true };
}

/** Los grupos en curso de una persona (la cadena del servidor los retoma). */
export async function listRunningRumboBulkRunIds(userId: string): Promise<string[]> {
  const { data } = await createSupabaseAdminClient()
    .from('rumbo_bulk_runs')
    .select('id')
    .eq('created_by', userId)
    .eq('status', 'running');
  return ((data as Array<{ id: string }> | null) ?? []).map((row) => row.id);
}

/** Para Búsquedas: de qué grupo salió cada lote («Parte de: … por lotes»). */
export async function loadBulkParentsByBatch(batchIds: readonly string[]): Promise<Map<string, { runId: string; mode: RumboBulkMode; createdAt: string }>> {
  const out = new Map<string, { runId: string; mode: RumboBulkMode; createdAt: string }>();
  if (batchIds.length === 0) return out;
  const admin = createSupabaseAdminClient();
  type Row = { batch_ids: string[]; run: { id: string; mode: RumboBulkMode; created_at: string } | Array<{ id: string; mode: RumboBulkMode; created_at: string }> };
  const ids = [...new Set(batchIds)];
  // De a 100 ids: la lista va en la dirección de la consulta.
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await admin
      .from('rumbo_bulk_items')
      .select('batch_ids, run:rumbo_bulk_runs!inner(id, mode, created_at)')
      .overlaps('batch_ids', ids.slice(i, i + 100));
    for (const row of (data as Row[] | null) ?? []) {
      const run = Array.isArray(row.run) ? row.run[0] : row.run;
      if (!run) continue;
      for (const batchId of row.batch_ids ?? []) out.set(batchId, { runId: run.id, mode: run.mode, createdAt: run.created_at });
    }
  }
  return out;
}
