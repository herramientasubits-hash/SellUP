import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { isAgent1ClaudeCompanySearchAutoEnabled } from '@/lib/feature-flags.server';
import { openRunProgress } from '@/modules/prospect-batches/chat-wizard-execution/run-progress.server';
import type { WizardExecutionActionResult } from '@/modules/prospect-batches/chat-wizard-execution/wizard-execution-types';
import { resolveCompetitorReferenceAction } from '@/modules/prospect-batches/competitor-search/actions';
import { readCreateImportBatchResponse } from '@/components/prospect-batches/import-candidates-helpers';
import { loadActiveDiscoveryCatalog } from '@/modules/industry-catalog/discovery-catalog-loader';
import { lookupQueryText, nameSearchRunRequestSchema } from '@/modules/prospect-batches/name-search/name-search';
import { checkNamesInSellUpAndHubSpot } from '@/server/prospect-batches/name-search/name-search-check.server';
import { runNameSearch } from '@/server/prospect-batches/name-search/name-search-run';
import { POST as createImportBatch } from '../create-import-batch/route';

/**
 * Agente 1 · «Empresas por nombre» (A1-NAME-SEARCH-2) — una corrida como las demás: la
 * lleva el Centro de procesos y responde con la misma forma que el asistente y el árbol.
 *
 * Lo encontrado entra por la ruta de «Importar prospectos», llamada AQUÍ MISMO (misma
 * sesión, mismas validaciones): un solo camino para número fiscal, HubSpot, duplicados,
 * reclamo global, enriquecimiento y rescate con Claude.
 */
export const maxDuration = 300;

/** Fichas nuevas sólo en los primeros 100 s: lo demás es para importar y validar. */
const LOOKUP_DEADLINE_MS = 100_000;

const NO_STORE = { 'Cache-Control': 'no-store' };

function failure(
  message: string,
  code: 'EXECUTION_DISABLED' | 'INVALID_REQUEST' | 'GENERATION_FAILED' = 'GENERATION_FAILED',
): WizardExecutionActionResult {
  return { ok: false, code, message, retryable: code === 'GENERATION_FAILED' };
}

export async function POST(request: NextRequest) {
  const startedAtMs = Date.now();
  if (!isAgent1ClaudeCompanySearchAutoEnabled()) {
    return NextResponse.json(
      failure('La búsqueda por nombre necesita a Rumbo, que no está activo en este momento.', 'EXECUTION_DISABLED'),
      { headers: NO_STORE },
    );
  }
  const parsed = nameSearchRunRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(failure('No pudimos leer la búsqueda. Vuelve a intentarlo.', 'INVALID_REQUEST'), {
      headers: NO_STORE,
    });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'No autorizado' }, { status: 401 });

  const progress = await openRunProgress({ clientRequestId: parsed.data.clientRequestId });
  try {
    const result = await runNameSearch(parsed.data, {
      check: checkNamesInSellUpAndHubSpot,
      resolve: async (lookup) => {
        const outcome = await resolveCompetitorReferenceAction({
          query: lookupQueryText(lookup),
          purpose: 'name_search',
          ...(lookup.countryCode ? { countryCode: lookup.countryCode } : {}),
        });
        return outcome.ok ? { ok: true, card: outcome.reference } : { ok: false, message: outcome.message };
      },
      importBatch: async (body) => {
        const response = await createImportBatch(
          new NextRequest(new URL('/api/prospect-batches/create-import-batch', request.url), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
        );
        const outcome = readCreateImportBatchResponse(response.ok, await response.json().catch(() => null));
        return outcome.ok
          ? { ok: true, batchId: outcome.batchId, created: outcome.candidatesCreated }
          : { ok: false, message: outcome.message };
      },
      industries: async () => (await loadActiveDiscoveryCatalog()).industries,
      report: progress.report,
      nowMs: Date.now,
      lookupDeadlineAtMs: startedAtMs + LOOKUP_DEADLINE_MS,
    });
    const nameSearch = { alreadyKnown: result.alreadyKnown, notFound: result.notFound };
    const response: WizardExecutionActionResult = result.ok
      ? {
          ok: true,
          status: result.created > 0 ? 'success_partial' : 'no_new_candidates',
          batchId: result.batchId,
          batchStatus: 'ready_for_review',
          candidateCount: result.created,
          redirectPath: `/prospect-batches/${result.batchId}`,
          nameSearch,
        }
      : failure(result.message);
    return NextResponse.json(response, { headers: NO_STORE });
  } catch (error) {
    console.error('[name-search-runs] Error:', error);
    return NextResponse.json(failure('No fue posible completar la búsqueda por nombre.'), { headers: NO_STORE });
  } finally {
    await progress.finish();
  }
}
