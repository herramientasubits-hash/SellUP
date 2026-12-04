/**
 * «Resumir con IA» una llamada de HubSpot — conexión con HubSpot (sólo lectura), Claude y el
 * registro de gasto. El resumen se guarda en el MISMO registro de su gasto
 * (`provider_usage_logs.metadata.call_summary`): así se ve en «Uso de IA», no se vuelve a
 * cobrar y no hace falta una tabla nueva. Nunca lanza.
 */

import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { checkProviderQuotaAvailable } from '@/modules/budgets/budget-resolution';
import { logProviderUsage } from '@/modules/usage-tracking/logging';
import { runAnthropicConversation } from '@/server/agents/prospecting-toolkit/claude-classifier/anthropic-messages-client';
import { resolveActiveAnthropicModel } from '@/server/agents/prospecting-toolkit/claude-classifier/classify-batch-candidates.server';
import { estimateClassifierCost } from '@/server/agents/prospecting-toolkit/claude-classifier/cost';
import { CLAUDE_CLASSIFIER_PROVIDER_KEY } from '@/server/agents/prospecting-toolkit/claude-classifier/types';
import { isHubSpotObjectId, transcriptPlainText } from '@/server/integrations/hubspot-lookup/hubspot-lookup-core';
import { readHubSpotCallTranscript } from '@/server/integrations/hubspot-lookup/hubspot-lookup.server';
import {
  CALL_SUMMARY_AGENT_KEY,
  CALL_SUMMARY_AGENT_STEP,
  CALL_SUMMARY_OPERATION_KEY,
  buildCallSummaryRequest,
  parseCallSummary,
  storedSummaryFromLog,
  type CallSummaryResult,
  type StoredCallSummary,
} from './call-summary-core';

const CALL_SUMMARY_TIMEOUT_MS = 60_000;

/** El último resumen guardado de esa llamada (`null` si no hay). */
async function readStoredSummary(callId: string): Promise<StoredCallSummary | null> {
  const { data, error } = await createSupabaseAdminClient()
    .from('provider_usage_logs')
    .select('metadata, model, created_at')
    .eq('operation_key', CALL_SUMMARY_OPERATION_KEY)
    .eq('status', 'success')
    .eq('metadata->>hubspot_call_id', callId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`readStoredSummary: ${error.message}`);
  return storedSummaryFromLog(data);
}

/** Sólo lee: el resumen guardado, si alguien ya lo pidió. */
export async function getHubSpotCallSummary(callId: unknown): Promise<CallSummaryResult> {
  if (!isHubSpotObjectId(callId)) return { status: 'not_generated' };
  try {
    const stored = await readStoredSummary(callId);
    return stored ? { status: 'ok', stored, cached: true } : { status: 'not_generated' };
  } catch (error) {
    console.warn('[call-summary] leer:', error instanceof Error ? error.message : error);
    return { status: 'unavailable' };
  }
}

/** Resume la llamada con Claude (o devuelve el resumen ya guardado, sin volver a gastar). */
export async function summarizeHubSpotCall(callId: unknown, triggeredBy: string): Promise<CallSummaryResult> {
  if (!isHubSpotObjectId(callId)) return { status: 'no_transcript' };
  try {
    const stored = await readStoredSummary(callId);
    if (stored) return { status: 'ok', stored, cached: true };

    const transcript = await readHubSpotCallTranscript(callId);
    if (transcript.status === 'missing_scope') return { status: 'missing_scope' };
    if (transcript.status === 'none') return { status: 'no_transcript' };

    const quota = await checkProviderQuotaAvailable(CLAUDE_CLASSIFIER_PROVIDER_KEY);
    if (!quota.allowed) return { status: 'no_budget' };
    const active = await resolveActiveAnthropicModel();
    if ('error' in active) return { status: 'unavailable' };

    return await runSummary(callId, transcriptPlainText(transcript.utterances), active, triggeredBy);
  } catch (error) {
    // Sin poder leer el presupuesto (o HubSpot), no se gasta.
    console.warn('[call-summary] resumir:', error instanceof Error ? error.message : error);
    return { status: 'unavailable' };
  }
}

async function runSummary(
  callId: string,
  transcriptText: string,
  active: { model: string; apiKey: string },
  triggeredBy: string,
): Promise<CallSummaryResult> {
  const startedMs = Date.now();
  let usage = null as Awaited<ReturnType<typeof runAnthropicConversation>>['usage'] | null;
  let summary = null as ReturnType<typeof parseCallSummary>;
  let errorCode: string | null = null;
  try {
    const result = await runAnthropicConversation({
      apiKey: active.apiKey,
      body: buildCallSummaryRequest(active.model, transcriptText),
      timeoutMs: CALL_SUMMARY_TIMEOUT_MS,
    });
    usage = result.usage;
    summary = parseCallSummary(result.content);
    if (!summary) errorCode = 'empty_summary';
  } catch (error) {
    errorCode = error instanceof Error && 'code' in error ? String((error as { code: unknown }).code) : 'provider_error';
    usage = error && typeof error === 'object' && 'partialUsage' in error ? ((error as { partialUsage: typeof usage }).partialUsage ?? null) : null;
  }

  const cost = usage ? estimateClassifierCost(usage, active.model) : null;
  const generatedAt = new Date().toISOString();
  await logProviderUsage({
    provider_key: CLAUDE_CLASSIFIER_PROVIDER_KEY,
    operation_key: CALL_SUMMARY_OPERATION_KEY,
    agent_key: CALL_SUMMARY_AGENT_KEY,
    agent_step: CALL_SUMMARY_AGENT_STEP,
    model: active.model,
    input_tokens: usage?.inputTokens ?? 0,
    output_tokens: usage?.outputTokens ?? 0,
    results_returned: summary ? 1 : 0,
    estimated_cost_usd: cost?.usd ?? null,
    status: summary ? 'success' : 'error',
    ...(errorCode ? { error_code: errorCode } : {}),
    duration_ms: Date.now() - startedMs,
    triggered_by: triggeredBy,
    metadata: {
      flow: CALL_SUMMARY_OPERATION_KEY,
      hubspot_call_id: callId,
      pricing_source: cost?.pricingSource ?? null,
      // El resumen queda con su gasto: la próxima vez se lee de aquí y no se cobra.
      ...(summary ? { call_summary: summary } : {}),
    },
  });

  if (!summary) return { status: 'unavailable' };
  return { status: 'ok', stored: { summary, model: active.model, generatedAt }, cached: false };
}
