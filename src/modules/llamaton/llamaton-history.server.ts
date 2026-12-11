// LLAMATON-1 — Lee las corridas reales del llamatón (sólo SELECT de `agent_runs`).

import type { SupabaseClient } from '@supabase/supabase-js';
import { groupLlamatonRounds, type LlamatonRealRun, type LlamatonRoundRow } from './llamaton-history';

const LLAMATON_AGENT_KEY = 'llamaton';
/** Rondas recientes que se leen (≈ las corridas de las últimas semanas). */
const MAX_ROUNDS = 200;
/** Corridas que se muestran en el selector. */
const MAX_RUNS = 20;

export async function loadLlamatonRealRuns(admin: SupabaseClient): Promise<LlamatonRealRun[]> {
  const { data, error } = await admin
    .from('agent_runs')
    .select('id, created_at, status, error_message, metadata')
    .eq('agent_key', LLAMATON_AGENT_KEY)
    .order('created_at', { ascending: false })
    .limit(MAX_ROUNDS);
  if (error) {
    console.error('[llamaton] history read failed', error.message);
    return [];
  }
  const rows: LlamatonRoundRow[] = (data ?? []).map((row) => ({
    id: row.id as string,
    createdAt: row.created_at as string,
    status: row.status as string,
    errorMessage: (row.error_message as string | null) ?? null,
    metadata: (row.metadata as LlamatonRoundRow['metadata']) ?? null,
  }));
  return groupLlamatonRounds(rows).slice(0, MAX_RUNS);
}
