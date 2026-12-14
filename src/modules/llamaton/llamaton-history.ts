// LLAMATON-1 — Historial de corridas reales (puro): agrupa las rondas de `agent_runs` por
// corrida y deja el último resultado de cada empresa (selector de corrida, mejora de Bryan).

import type { LlamatonApplyResult } from './llamaton-apply';
import { latestResultPerCompany } from './llamaton-notices';

export type LlamatonRoundRow = {
  id: string;
  createdAt: string;
  status: string;
  errorMessage: string | null;
  metadata: { chain_id?: unknown; round?: unknown; label?: unknown; remaining?: unknown; finished?: unknown; results?: unknown } | null;
};

export type LlamatonRealRun = {
  id: string;
  label: string;
  startedAt: string;
  rounds: number;
  finished: boolean;
  remaining: number;
  error: string | null;
  counts: { done: number; held: number; recent: number; error: number; gaveUp: number };
  results: LlamatonApplyResult[];
};

export function groupLlamatonRounds(rows: readonly LlamatonRoundRow[]): LlamatonRealRun[] {
  const chains = new Map<string, LlamatonRoundRow[]>();
  for (const row of rows) {
    const chainId = typeof row.metadata?.chain_id === 'string' ? row.metadata.chain_id : row.id;
    chains.set(chainId, [...(chains.get(chainId) ?? []), row]);
  }
  const runs = [...chains.entries()].map(([id, rounds]): LlamatonRealRun => {
    const ordered = [...rounds].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const last = ordered[ordered.length - 1] as LlamatonRoundRow;
    const results = latestResultPerCompany(
      ordered.flatMap((round) => (Array.isArray(round.metadata?.results) ? (round.metadata.results as LlamatonApplyResult[]) : [])),
    );
    return {
      id,
      label: typeof last.metadata?.label === 'string' && last.metadata.label ? last.metadata.label : 'Llamatón',
      startedAt: (ordered[0] as LlamatonRoundRow).createdAt,
      rounds: ordered.length,
      finished: last.metadata?.finished === true,
      remaining: typeof last.metadata?.remaining === 'number' ? last.metadata.remaining : 0,
      error: ordered.map((round) => round.errorMessage).find((message) => Boolean(message)) ?? null,
      counts: {
        done: results.filter((r) => r.status === 'done').length,
        held: results.filter((r) => r.status === 'held').length,
        recent: results.filter((r) => r.status === 'recent').length,
        error: results.filter((r) => r.status === 'error').length,
        gaveUp: results.filter((r) => r.status === 'gave_up').length,
      },
      results,
    };
  });
  return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
