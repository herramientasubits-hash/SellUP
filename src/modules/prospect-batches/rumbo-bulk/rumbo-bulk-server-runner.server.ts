import 'server-only';
import { isEnvFlagEnabled } from '@/lib/env-flag-parser';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { runAsUser } from '@/lib/supabase/borrowed-session.server';
import { resolveOwnOrigin } from '@/modules/prospect-batches/bulk-search/bulk-search-server-chain';
import type { RumboBulkChainRequest } from './rumbo-bulk-server-chain';
import { currentActiveInternalUserId, stepRumboBulkRun, type RumboBulkStepResponse } from './rumbo-bulk-service.server';
import { RUMBO_BULK_CONCURRENCY } from './rumbo-bulk-core';

/**
 * Rumbo por lotes corre solo en el servidor: cerrar la pestaña no detiene el lote
 * (sección 5). Cada paso corre con una sesión de un solo uso a nombre de quien lo
 * lanzó (`runAsUser`, el mismo mecanismo de la búsqueda masiva y del asistente de
 * Slack): sus permisos, su alcance y su presupuesto.
 *
 * Apagada por defecto (`ENABLE_RUMBO_BULK_SERVER_RUNNER`): sin ella, el lote avanza con
 * SellUp abierto (el Centro de procesos lo conduce) y lo que estaba corriendo termina
 * igual en el servidor.
 */
export const RUMBO_BULK_SERVER_RUNNER_FLAG = 'ENABLE_RUMBO_BULK_SERVER_RUNNER';
export const RUMBO_BULK_SERVER_STEP_PATH = '/api/cron/rumbo-bulk-runs';
const KICK_TIMEOUT_MS = 10_000;

export function isRumboBulkServerRunnerEnabled(): boolean {
  return isEnvFlagEnabled(process.env[RUMBO_BULK_SERVER_RUNNER_FLAG]);
}

/** Pide al servidor el siguiente paso. Nunca lanza. */
export async function kickRumboBulkServerStep(request: RumboBulkChainRequest): Promise<boolean> {
  if (!isRumboBulkServerRunnerEnabled()) return false;
  const secret = process.env.CRON_SECRET?.trim();
  const origin = resolveOwnOrigin();
  if (!secret || !origin) return false;
  try {
    const response = await fetch(new URL(RUMBO_BULK_SERVER_STEP_PATH, origin), {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(KICK_TIMEOUT_MS),
    });
    return response.status === 202;
  } catch (error) {
    console.error('[RumboBulkServerRunner] no se pudo pedir el siguiente paso', request.runId, error instanceof Error ? error.message : error);
    return false;
  }
}

/** Arranca las 2 cadenas de un lote recién creado (o retomado). */
export async function startRumboBulkServerChains(runId: string): Promise<void> {
  for (let i = 0; i < RUMBO_BULK_CONCURRENCY; i += 1) {
    await kickRumboBulkServerStep({ runId, consecutiveWaits: 0, delayMs: 0 });
  }
}

/** UN paso del lote a nombre de quien lo lanzó. Nunca lanza. */
export async function runRumboBulkStepOnServer(runId: string): Promise<RumboBulkStepResponse> {
  try {
    const admin = createSupabaseAdminClient();
    const { data: run } = await admin.from('rumbo_bulk_runs').select('created_by, status').eq('id', runId).maybeSingle();
    const row = run as { created_by: string; status: string } | null;
    if (!row || row.status !== 'running') return { ok: true, next: 'done', itemId: null };
    const { data: user } = await admin
      .from('internal_users')
      .select('id, auth_user_id, access_status')
      .eq('id', row.created_by)
      .maybeSingle();
    const owner = user as { id: string; auth_user_id: string | null; access_status: string } | null;
    if (!owner?.auth_user_id || owner.access_status !== 'active') return { ok: false, message: 'La persona ya no está activa.' };
    const outcome = await runAsUser(owner.auth_user_id, async () => {
      // La misma comprobación que la ruta del navegador, ya con la sesión de la persona.
      const me = await currentActiveInternalUserId();
      if (me !== owner.id) return { ok: false, message: 'identity_mismatch' } as const;
      return stepRumboBulkRun(owner.id, runId);
    });
    return outcome.ok ? outcome.value : { ok: false, message: outcome.reason };
  } catch (error) {
    console.error('[RumboBulkServerRunner] paso fallido', runId, error instanceof Error ? error.message : error);
    return { ok: false, message: 'step_failed' };
  }
}
