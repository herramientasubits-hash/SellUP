/**
 * Dueña 10-12 — lee el avance del rescate con IA para el panel (sólo lectura).
 * Lo pendiente se mide igual que el barrido del botón; lo revisado, por la fecha de
 * decisión de cada empresa desde que se lanzó el rescate.
 */

import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { isAgent1ClaudeDomainFinderEnabled } from '@/lib/feature-flags.server';
import {
  summarizeRescueProgress,
  type RescueDecidedRow,
  type RescuePendingRow,
  type RescueProgressView,
} from '@/modules/prospect-discards/rescue-progress';
import { needsDispositionRescue } from './rescue-dispositions';
import { asWebsiteSearchRow } from './domain-search';
import { readRescuableDispositionRows } from './rescue-dispositions-read.server';
import { CLAUDE_RESCUE_METADATA_KEY, RESCUE_STALE_AFTER_MS } from './rescue-patch';

/** La API entrega como mucho 1.000 filas por consulta: lo decidido en un rescate cabe de sobra. */
const MAX_ROWS = 1_000;

function isReviewingNow(evidence: Record<string, unknown> | null, nowMs: number): boolean {
  const rescue = evidence?.[CLAUDE_RESCUE_METADATA_KEY] as { decision?: unknown; started_at?: unknown } | undefined;
  if (rescue?.decision !== 'in_progress' || typeof rescue.started_at !== 'string') return false;
  const at = Date.parse(rescue.started_at);
  return Number.isFinite(at) && nowMs - at < RESCUE_STALE_AFTER_MS;
}

async function readPending(nowMs: number): Promise<RescuePendingRow[]> {
  const domainSearchEnabled = isAgent1ClaudeDomainFinderEnabled();
  // Por páginas, como el barrido del botón (la API corta en 1.000 filas).
  const data = await readRescuableDispositionRows();
  if (!data) throw new Error('pending read failed');
  const out: RescuePendingRow[] = [];
  for (const raw of data) {
    const row = asWebsiteSearchRow(raw);
    const reviewing = isReviewingNow(row.evidence, nowMs);
    if (reviewing || needsDispositionRescue(row, nowMs, domainSearchEnabled)) out.push({ batchId: row.batch_id, reviewing });
  }
  return out;
}

async function readDecided(sinceIso: string): Promise<RescueDecidedRow[]> {
  const { data, error } = await createSupabaseAdminClient()
    .from('prospect_discarded_dispositions')
    .select('batch_id, name, status, decision:evidence->claude_rescue->>decision, decided_at:evidence->claude_rescue->>decided_at')
    .gte('evidence->claude_rescue->>decided_at', sinceIso)
    .limit(MAX_ROWS);
  if (error) throw new Error(`decided read failed: ${error.message}`);
  return ((data ?? []) as Array<{ batch_id: string; name: string | null; status: string; decision: string | null; decided_at: string | null }>).map(
    (row) => ({ batchId: row.batch_id, name: row.name ?? 'Empresa', status: row.status, decision: row.decision, decidedAt: row.decided_at }),
  );
}

async function readPeople(batchIds: readonly string[]): Promise<Record<string, string>> {
  if (batchIds.length === 0) return {};
  const admin = createSupabaseAdminClient();
  const { data: batches, error } = await admin.from('prospect_batches').select('id, created_by').in('id', [...batchIds]);
  if (error) throw new Error(`batches read failed: ${error.message}`);
  const creators = [...new Set((batches ?? []).map((b) => b.created_by as string | null).filter((id): id is string => !!id))];
  const names = new Map<string, string>();
  if (creators.length > 0) {
    const { data: users, error: usersError } = await admin.from('internal_users').select('id, full_name').in('id', creators);
    if (usersError) throw new Error(`users read failed: ${usersError.message}`);
    for (const user of users ?? []) if (user.full_name) names.set(user.id as string, user.full_name as string);
  }
  const out: Record<string, string> = {};
  for (const batch of batches ?? []) {
    const name = batch.created_by ? names.get(batch.created_by as string) : undefined;
    if (name) out[batch.id as string] = name;
  }
  return out;
}

export async function readRescueProgress(startedAtMs: number, nowMs = Date.now()): Promise<RescueProgressView> {
  const [pending, decided] = await Promise.all([readPending(nowMs), readDecided(new Date(startedAtMs).toISOString())]);
  const batchIds = [...new Set([...pending.map((r) => r.batchId), ...decided.map((r) => r.batchId)])];
  const personByBatch = await readPeople(batchIds);
  return summarizeRescueProgress({ decided, pending, personByBatch, startedAtMs, nowMs });
}
