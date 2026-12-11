// LLAMATON-1 — Las piezas reales de la corrida (registro en `agent_runs`, siguiente ronda,
// avisos por Slack). Sin migración: cada ronda es una fila de `agent_runs` con
// agent_key = 'llamaton'; la primera ronda es el id de la corrida.

import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { notifySlackUsers } from '@/modules/notifications/slack-notify.server';
import { rescueContinuationBaseUrl } from '@/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-chain.server';
import { defaultLlamatonApplyDeps } from './llamaton-apply.server';
import { applyLlamatonPlan, type LlamatonApplyResult } from './llamaton-apply';
import { canWriteLlamatonStatus, readLlamatonSwitches } from './llamaton-flags';
import { readLlamatonStatusFilter, resolveLlamatonToken } from './llamaton-hubspot.server';
import { buildLlamatonShadowReport, defaultLlamatonShadowDeps } from './llamaton-shadow.server';
import { runLlamatonRound, type LlamatonRoundRecord, type LlamatonRoundRequest, type LlamatonRunDeps } from './llamaton-run';

export const LLAMATON_AGENT_KEY = 'llamaton';
export const LLAMATON_ROUND_PATH = '/api/cron/llamaton';
const TRIGGER_TIMEOUT_MS = 10_000;
/** Rondas de una corrida que se leen para el aviso final (más que LLAMATON_MAX_ROUNDS). */
const LLAMATON_MAX_ROUNDS_READ = 60;

/** Pide una ronda a la ruta del llamatón (responde 202 al instante). `true` si la aceptó. */
export async function triggerLlamatonRound(request: LlamatonRoundRequest): Promise<boolean> {
  const base = rescueContinuationBaseUrl();
  const secret = process.env.CRON_SECRET;
  if (!base || !secret) {
    console.warn('[llamaton] round not scheduled: missing app URL or CRON_SECRET');
    return false;
  }
  try {
    const response = await fetch(new URL(LLAMATON_ROUND_PATH, base), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(TRIGGER_TIMEOUT_MS),
    });
    if (!response.ok) console.error('[llamaton] round rejected:', response.status);
    return response.ok;
  } catch (err) {
    console.error('[llamaton] round trigger failed:', err instanceof Error ? err.message : err);
    return false;
  }
}

/** Lo que se guarda de cada empresa en la ronda (sin datos personales de contactos). */
function compactResult(result: LlamatonApplyResult): LlamatonApplyResult {
  return { ...result, error: result.error ? result.error.slice(0, 300) : null };
}

async function recordRound(admin: SupabaseClient, record: LlamatonRoundRecord): Promise<string | null> {
  const nowIso = new Date().toISOString();
  const metadata = {
    chain_id: record.chainId,
    round: record.round,
    label: record.label,
    remaining: record.remaining,
    finished: record.finished,
    counts: {
      done: record.results.filter((r) => r.status === 'done').length,
      held: record.results.filter((r) => r.status === 'held').length,
      recent: record.results.filter((r) => r.status === 'recent').length,
      error: record.results.filter((r) => r.status === 'error').length,
    },
    results: record.results.map(compactResult),
  };
  const { data, error } = await admin
    .from('agent_runs')
    .insert({
      agent_key: LLAMATON_AGENT_KEY,
      agent_name: 'Llamatón HubSpot → SellUp',
      triggered_by: null,
      status: record.error ? 'failed' : 'completed',
      input_params: { round: record.round, chain_id: record.chainId },
      metadata,
      error_message: record.error,
      started_at: nowIso,
      finished_at: nowIso,
    })
    .select('id')
    .single();
  if (error) {
    console.error('[llamaton] round record failed', error.message);
    return null;
  }
  return (data?.id as string | undefined) ?? null;
}

async function loadChainResults(admin: SupabaseClient, chainId: string): Promise<LlamatonApplyResult[]> {
  const { data, error } = await admin
    .from('agent_runs')
    .select('id, metadata')
    .eq('agent_key', LLAMATON_AGENT_KEY)
    .or(`id.eq.${chainId},metadata->>chain_id.eq.${chainId}`)
    .order('created_at', { ascending: true })
    .limit(LLAMATON_MAX_ROUNDS_READ);
  if (error) {
    console.error('[llamaton] chain read failed', error.message);
    return [];
  }
  return (data ?? []).flatMap((row) => {
    const results = (row.metadata as { results?: unknown } | null)?.results;
    return Array.isArray(results) ? (results as LlamatonApplyResult[]) : [];
  });
}

async function growthRecipients(admin: SupabaseClient): Promise<string[]> {
  const { data, error } = await admin
    .from('internal_users')
    .select('id, roles!inner(key)')
    .in('roles.key', ['admin', 'growth'])
    .eq('access_status', 'active');
  if (error) {
    console.error('[llamaton] growth recipients failed', error.message);
    return [];
  }
  return (data ?? []).map((row) => row.id as string);
}

export function defaultLlamatonRunDeps(admin: SupabaseClient = createSupabaseAdminClient()): LlamatonRunDeps {
  const applyDeps = defaultLlamatonApplyDeps(admin);
  return {
    switches: () => readLlamatonSwitches(),
    buildReport: () => buildLlamatonShadowReport(defaultLlamatonShadowDeps(admin)),
    resolveStatusValues: async (switches) => {
      if (!canWriteLlamatonStatus(switches) || !switches.partialValueLabel || !switches.completeValueLabel) return null;
      const token = await resolveLlamatonToken();
      if (!token) return null;
      const [partial, complete] = await Promise.all([
        readLlamatonStatusFilter(token, { valueLabel: switches.partialValueLabel }),
        readLlamatonStatusFilter(token, { valueLabel: switches.completeValueLabel }),
      ]);
      // Si Growth aún no creó alguna de las dos opciones, el estado no se escribe.
      if (!partial.ok || !complete.ok) return null;
      return { propertyName: partial.filter.propertyName, partial: partial.filter.value, complete: complete.filter.value };
    },
    apply: (plan, ctx) => applyLlamatonPlan(plan, ctx, applyDeps),
    recordRound: (record) => recordRound(admin, record),
    loadChainResults: (chainId) => loadChainResults(admin, chainId),
    triggerNextRound: triggerLlamatonRound,
    growthRecipients: () => growthRecipients(admin),
    notify: (userIds, input, options) => notifySlackUsers(userIds, input, options),
    now: () => new Date(),
    nowMs: () => Date.now(),
  };
}

export async function runLlamatonRoundWithDefaults(request: LlamatonRoundRequest, deadlineMs: number) {
  return runLlamatonRound(request, { deadlineMs }, defaultLlamatonRunDeps());
}
