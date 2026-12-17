import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { isAgent1CorporateTreeSearchEnabled, isAgent1SupplierSearchEnabled } from '@/lib/feature-flags.server';
import { parseRumboBulkAnswers, RUMBO_BULK_MAX_SELECTED_COMPANIES } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-core';
import { isRumboBulkUuid, parseRumboBulkItemState } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-item-state';
import { runRumboBulkItemStep } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-runner.server';

/**
 * Rumbo «para empresas por lotes» (propuesta 15-12, opción A del 16-12: sin tablas nuevas).
 *
 * Corre UN paso de UNA empresa del lote con la sesión de quien lo pide: la búsqueda
 * interna por ID y nombre, o la siguiente corrida (la misma de «para una empresa»).
 * El Centro de procesos del navegador conduce el lote (2 empresas a la vez) y guarda su
 * estado; el servidor no guarda nada propio del lote, sólo deja en cada búsqueda
 * `metadata.bulk_parent_id` / `metadata.bulk_item` para verla agrupada en Búsquedas.
 *
 * Por ruta y no server action: un paso dura hasta 300 s y el navegador no puede quedar
 * en cola detrás de él.
 */
export const maxDuration = 300;

const NO_STORE = { 'Cache-Control': 'no-store' };

function fail(message: string, status = 400) {
  return NextResponse.json({ ok: false, message }, { status, headers: NO_STORE });
}

export async function POST(request: Request) {
  const actionStartedAtMs = Date.now();
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return fail('No autorizado', 401);
  const { data: internalUser } = await supabase
    .from('internal_users')
    .select('id')
    .eq('auth_user_id', user.id)
    .eq('access_status', 'active')
    .maybeSingle();
  if (!internalUser) return fail('No autorizado', 401);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return fail('No pudimos leer el paso.');
  }
  if (!isRumboBulkUuid(body.groupId)) return fail('Lote no válido.');
  const answers = parseRumboBulkAnswers(body.answers);
  if (!answers.ok) return fail(answers.message);
  if (answers.answers.mode === 'corporate_tree' && !isAgent1CorporateTreeSearchEnabled()) return fail('La búsqueda en árbol todavía no está activada.');
  if (answers.answers.mode === 'suppliers' && !isAgent1SupplierSearchEnabled()) return fail('La búsqueda de proveedores todavía no está activada.');
  const item = parseRumboBulkItemState(body.item);
  if (!item) return fail('Empresa no válida.');
  const total = typeof body.total === 'number' && Number.isInteger(body.total) ? Math.min(Math.max(body.total, 1), RUMBO_BULK_MAX_SELECTED_COMPANIES) : 1;
  const groupCreatedAt = typeof body.groupCreatedAt === 'string' && !Number.isNaN(Date.parse(body.groupCreatedAt)) ? body.groupCreatedAt : new Date().toISOString();

  const outcome = await runRumboBulkItemStep(item, answers.answers, {
    groupId: body.groupId,
    internalUserId: internalUser.id as string,
    actionStartedAtMs,
    bulkItem: {
      mode: answers.answers.mode,
      position: item.position,
      total,
      group_created_at: groupCreatedAt,
      input_hubspot_id: item.input.hubspotId,
      input_name: item.input.name,
      ...(item.input.accountId ? { input_account_id: item.input.accountId } : {}),
    },
  });
  return NextResponse.json({ ok: true, outcome }, { headers: NO_STORE });
}
