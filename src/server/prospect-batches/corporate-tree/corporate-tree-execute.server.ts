import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { openRunProgress } from '@/modules/prospect-batches/chat-wizard-execution/run-progress.server';
import type { WizardExecutionActionResult } from '@/modules/prospect-batches/chat-wizard-execution/wizard-execution-types';
import { corporateTreeRowKey } from './corporate-tree-plan';
import { runCorporateTreeSearch, type CorporateTreeRequest } from './corporate-tree-run';
import { buildLiveCorporateTreeDeps } from './corporate-tree-run.server';

/**
 * Una corrida de «Árbol de una empresa», con la respuesta del asistente. La usan la ruta
 * del navegador (`/api/prospect-batches/corporate-tree-runs`) y Rumbo por lotes
 * (propuesta 15-12): cada empresa del lote corre EXACTAMENTE esto.
 */

/**
 * Desde el inicio: última escritura que se empieza; deja tiempo para sellar el lote.
 * AUDIT-HARDENING-1 — 220 s (antes 240): una escritura con chequeos de HubSpot que
 * empezaba en el segundo 239 podía pasar de los 300 s y dejar el lote sin sellar.
 */
export const CORPORATE_TREE_WRITE_DEADLINE_MS = 220_000;

function failure(message: string): WizardExecutionActionResult {
  return { ok: false, code: 'GENERATION_FAILED', message, retryable: true };
}

export async function executeCorporateTreeRun(params: {
  request: CorporateTreeRequest;
  supabase: SupabaseClient;
  internalUserId: string;
  actionStartedAtMs: number;
}): Promise<WizardExecutionActionResult> {
  const { request, supabase, internalUserId, actionStartedAtMs } = params;
  const progress = await openRunProgress({ clientRequestId: request.clientRequestId });
  try {
    const result = await runCorporateTreeSearch(
      request,
      {
        internalUserId,
        keyOf: corporateTreeRowKey,
        writeDeadlineAtMs: actionStartedAtMs + CORPORATE_TREE_WRITE_DEADLINE_MS,
      },
      buildLiveCorporateTreeDeps({
        supabase,
        internalUserId,
        clientRequestId: request.clientRequestId,
        actionStartedAtMs,
        rootNameForLogs: () => request.rootName,
        report: progress.report,
      }),
    );
    return result.ok
      ? {
          ok: true,
          status: result.alreadyStarted ? 'already_started' : result.inReview > 0 ? 'success_partial' : 'no_new_candidates',
          batchId: result.batchId,
          batchStatus: 'ready_for_review',
          // Como en «por criterios»: las que quedaron para revisar.
          candidateCount: result.inReview,
          redirectPath: result.redirectPath,
          corporateTree: {
            waitingWebsite: result.waitingWebsite,
            groupReferences: result.groupReferences,
            alreadyKnown: result.alreadyKnown,
            possibleKnown: result.possibleKnown,
            reusedSavedTree: result.reusedSavedTree === true,
            groupSignal: result.groupSignal ?? null,
          },
        }
      : {
          ...failure(result.message),
          // El lote se reservó al empezar: aunque falle, se puede abrir («Ver lote»).
          ...(result.batchId
            ? { freeContribution: { batchId: result.batchId, persistedCandidates: 0, redirectPath: `/prospect-batches/${result.batchId}` } }
            : {}),
        };
  } catch (error) {
    console.error('[corporate-tree-runs] Error:', error);
    return failure('No fue posible completar la búsqueda en árbol.');
  } finally {
    await progress.finish();
  }
}
