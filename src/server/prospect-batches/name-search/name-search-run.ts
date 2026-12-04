/**
 * A1-NAME-SEARCH-2 — la corrida de «Empresas por nombre». Sin red: todo entra inyectado.
 *
 *   1. Vuelve a mirar en SellUp y HubSpot (el navegador no decide): lo que ya está no se
 *      busca; en otros países, sólo los países donde aún no está.
 *   2. Rumbo arma la ficha de cada empresa (de a varias a la vez, con un plazo para
 *      EMPEZAR fichas: lo que no alcance se reporta como no buscado).
 *   3. Lo encontrado entra por el camino de «Importar prospectos».
 */

import {
  NAME_SEARCH_CONCURRENCY,
  buildNameSearchImportBody,
  lookupQueryText,
  planNameSearchLookups,
  type NameSearchCheck,
  type NameSearchFound,
  type NameSearchLookup,
  type NameSearchRunRequest,
} from '@/modules/prospect-batches/name-search/name-search';
import type { ImportBatchInput } from '@/modules/prospect-batches/import-batch-schema';
import type { CompetitorReferenceCard } from '@/modules/prospect-batches/competitor-search/competitor-reference';
import type { RunProgressStage } from '@/modules/prospect-batches/chat-wizard-execution/run-progress';

export type NameSearchRunDeps = {
  check: (names: readonly string[]) => Promise<NameSearchCheck[]>;
  resolve: (lookup: NameSearchLookup) => Promise<{ ok: true; card: CompetitorReferenceCard } | { ok: false; message: string }>;
  importBatch: (body: ImportBatchInput) => Promise<{ ok: true; batchId: string; created: number } | { ok: false; message: string }>;
  industries: () => Promise<ReadonlyArray<{ id: string; name: string }>>;
  report: (stage: RunProgressStage) => void;
  nowMs: () => number;
  /** Después de esto no se empiezan fichas nuevas. */
  lookupDeadlineAtMs: number;
};

export type NameSearchRunResult =
  | { ok: true; batchId: string; created: number; alreadyKnown: string[]; notFound: string[] }
  | { ok: false; message: string; alreadyKnown: string[]; notFound: string[] };

/** Las fichas que se pueden pedir: sin lo que ya está en SellUp o HubSpot. */
export function allowedNameSearchLookups(
  request: NameSearchRunRequest,
  checks: readonly NameSearchCheck[],
): { lookups: NameSearchLookup[]; alreadyKnown: string[] } {
  const byQuery = new Map(checks.map((c) => [c.query, c]));
  const alreadyKnown: string[] = [];
  const companies = request.companies.flatMap((company) => {
    const check = byQuery.get(company.query);
    if (!check || check.known.length === 0) return [company];
    if (company.countryCodes.length === 0 || check.takenEverywhere) {
      alreadyKnown.push(company.query);
      return [];
    }
    const free = company.countryCodes.filter((code) => !check.takenCountryCodes.includes(code));
    if (free.length === 0) {
      alreadyKnown.push(company.query);
      return [];
    }
    return [{ ...company, countryCodes: free }];
  });
  return { lookups: planNameSearchLookups(companies), alreadyKnown };
}

async function resolveAll(
  lookups: readonly NameSearchLookup[],
  deps: NameSearchRunDeps,
): Promise<{ found: NameSearchFound[]; notFound: string[] }> {
  const results: Array<NameSearchFound | { notFound: string } | null> = new Array(lookups.length).fill(null);
  let next = 0;
  async function worker() {
    while (next < lookups.length) {
      const index = next++;
      const lookup = lookups[index];
      if (deps.nowMs() >= deps.lookupDeadlineAtMs) {
        results[index] = { notFound: lookupQueryText(lookup) };
        continue;
      }
      try {
        const outcome = await deps.resolve(lookup);
        results[index] = outcome.ok ? { lookup, card: outcome.card } : { notFound: lookupQueryText(lookup) };
      } catch {
        results[index] = { notFound: lookupQueryText(lookup) };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(NAME_SEARCH_CONCURRENCY, lookups.length) }, worker));
  const found: NameSearchFound[] = [];
  const notFound: string[] = [];
  for (const result of results) {
    if (!result) continue;
    if ('notFound' in result) notFound.push(result.notFound);
    else found.push(result);
  }
  return { found, notFound };
}

export async function runNameSearch(request: NameSearchRunRequest, deps: NameSearchRunDeps): Promise<NameSearchRunResult> {
  deps.report('name_search_checking');
  const checks = await deps.check(request.companies.map((c) => c.query));
  const { lookups, alreadyKnown } = allowedNameSearchLookups(request, checks);
  if (lookups.length === 0) {
    return { ok: false, message: 'Todas ya estaban en SellUp o en HubSpot: no busqué ninguna.', alreadyKnown, notFound: [] };
  }

  deps.report('name_search_web');
  const { found, notFound } = await resolveAll(lookups, deps);
  if (found.length === 0) {
    return {
      ok: false,
      message: 'Rumbo no encontró estas empresas en la web. Prueba con su sitio web (por ejemplo, alpina.com).',
      alreadyKnown,
      notFound,
    };
  }

  deps.report('name_search_checking');
  const imported = await deps.importBatch(buildNameSearchImportBody(found, await deps.industries(), request.clientRequestId));
  if (!imported.ok) return { ok: false, message: imported.message, alreadyKnown, notFound };
  return { ok: true, batchId: imported.batchId, created: imported.created, alreadyKnown, notFound };
}
