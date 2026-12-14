/**
 * Dueña 14-12 — completar con Claude lo que ya está en «Por revisar» y nunca se completó
 * (importaciones sin web: EC, CO, PE, MX). Usa el MISMO rescate de la plataforma: Claude
 * busca la web si falta y completa tamaño, industria y LinkedIn.
 *
 * Por defecto SIMULA: lista los lotes y cuántas candidatas entrarían, sin llamar a Claude
 * ni escribir nada. Para escribir hace falta `--apply --confirm-claude-enrichment-backfill`
 * y un tope total de gasto (`--max-total-usd`, por defecto 50).
 *
 * Sólo toca candidatas en revisión: no lee Descartadas (eso sigue con su propio rescate) y
 * no aplica el tope de 10 por búsqueda (una importación no es una búsqueda: la de otra
 * industria queda en revisión con la industria corregida, no se va al banco).
 *
 *   node --env-file=../../../.env.local --import tsx scripts/agent1/backfill-review-candidates-claude-enrichment.ts
 *   … --batches=<id>,<id>  (por defecto: lotes con importadas sin completar)
 *   … --apply --confirm-claude-enrichment-backfill --max-total-usd=50
 */

import { createSupabaseAdminClient } from '../../src/lib/supabase/admin';
import { needsCandidateRescue, type RescueBatchDeps } from '../../src/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-batch';
import type { ClassifiableCandidateRow } from '../../src/server/agents/prospecting-toolkit/claude-classifier/classification-metadata';

const ROUND_DEADLINE_MS = 240_000;
const MAX_ROUNDS_PER_BATCH = 40;

function arg(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}
const has = (flag: string) => process.argv.includes(`--${flag}`);

const apply = has('apply');
const confirmed = has('confirm-claude-enrichment-backfill');
const maxTotalUsd = Number(arg('max-total-usd') ?? '50');
const AVG_USD_NO_WEB = 0.062;
const AVG_USD_WITH_WEB = 0.035;

async function loadCandidates(batchId: string): Promise<ClassifiableCandidateRow[]> {
  const { data, error } = await createSupabaseAdminClient()
    .from('prospect_candidates')
    .select('id, industry_id, industry, source_primary, name, website, domain, country_code, country, status, metadata, tax_identifier, employee_count, company_size')
    .eq('batch_id', batchId)
    .eq('status', 'needs_review');
  if (error) throw new Error(error.message);
  return (data ?? []) as ClassifiableCandidateRow[];
}

async function defaultBatchIds(): Promise<string[]> {
  const { data, error } = await createSupabaseAdminClient()
    .from('prospect_candidates')
    .select('batch_id')
    .eq('status', 'needs_review')
    .eq('source_primary', 'external_import')
    .is('metadata->claude_classification', null);
  if (error) throw new Error(error.message);
  return [...new Set((data ?? []).map((r: { batch_id: string }) => r.batch_id))];
}

async function main() {
  if (apply && !confirmed) throw new Error('Falta --confirm-claude-enrichment-backfill');
  if (!Number.isFinite(maxTotalUsd) || maxTotalUsd <= 0) throw new Error('--max-total-usd inválido');
  const batchIds = arg('batches')?.split(',').filter(Boolean) ?? (await defaultBatchIds());
  const nowMs = Date.now();

  const plan = [];
  for (const batchId of batchIds) {
    const rows = await loadCandidates(batchId);
    const eligible = rows.filter((r) => needsCandidateRescue(r, nowMs, { includeUnassessed: true, canSearchWebsite: true }));
    const noWeb = eligible.filter((r) => !r.website && !r.domain).length;
    plan.push({ batchId, inReview: rows.length, eligible: eligible.length, noWeb, estUsd: noWeb * AVG_USD_NO_WEB + (eligible.length - noWeb) * AVG_USD_WITH_WEB });
  }
  console.table(plan.map((p) => ({ ...p, estUsd: p.estUsd.toFixed(2) })));
  const totalEst = plan.reduce((a, p) => a + p.estUsd, 0);
  console.log(`Total: ${plan.reduce((a, p) => a + p.eligible, 0)} candidatas · estimado US$${totalEst.toFixed(2)} · tope US$${maxTotalUsd}`);
  if (!apply) return console.log('Simulación: no se llamó a Claude ni se escribió nada.');

  // El proceso local imita las banderas de Producción (rescate y buscador de web encendidos).
  process.env.ENABLE_AGENT1_CLAUDE_RESCUE = 'true';
  process.env.ENABLE_AGENT1_CLAUDE_DOMAIN_FINDER = 'true';
  const [{ rescueBatchWithClaude }, server] = await Promise.all([
    import('../../src/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-batch'),
    import('../../src/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-batch.server'),
  ]);

  let spentTotal = 0;
  const totals = { completed: 0, discarded: 0, unchanged: 0, reassigned: 0, failed: 0 };
  for (const p of plan.filter((x) => x.eligible > 0)) {
    const live = server.buildLiveRescueBatchDeps(null);
    const deps: RescueBatchDeps = {
      ...live,
      loadDispositions: async () => [],
      deliverySlots: async () => null,
    };
    for (let round = 0; round < MAX_ROUNDS_PER_BATCH; round++) {
      const left = maxTotalUsd - spentTotal;
      if (left <= 0.1) break;
      const admin = createSupabaseAdminClient();
      const [spentBefore, searchesBefore] = await Promise.all([
        server.readBatchRescueSpentUsd(admin, p.batchId),
        server.readBatchDomainSearchCount(admin, p.batchId),
      ]);
      const summary = await rescueBatchWithClaude(
        {
          batchId: p.batchId,
          triggeredBy: null,
          includeUnassessed: true,
          deadlineMs: ROUND_DEADLINE_MS,
          batchCostCapUsd: (spentBefore ?? 0) + left,
          maxDomainSearches: (searchesBefore ?? 0) + p.noWeb,
        },
        deps,
      );
      if (!summary.ok) {
        console.error(`[${p.batchId}] vuelta ${round}: ${summary.error} ${summary.detail ?? ''}`);
        break;
      }
      spentTotal += summary.estimatedCostUsd;
      totals.completed += summary.candidatesCompleted;
      totals.discarded += summary.candidatesDiscarded;
      totals.unchanged += summary.candidatesUnchanged;
      totals.reassigned += summary.reassigned;
      totals.failed += summary.failed;
      const progress = summary.candidatesCompleted + summary.candidatesDiscarded + summary.candidatesUnchanged + summary.reassigned;
      console.log(
        `[${p.batchId}] vuelta ${round}: completadas ${summary.candidatesCompleted}, descartadas ${summary.candidatesDiscarded}, sin web ${summary.candidatesUnchanged}, otra industria ${summary.reassigned}, fallos ${summary.failed}, quedan ${summary.remaining}, US$${summary.estimatedCostUsd.toFixed(3)} (total US$${spentTotal.toFixed(2)})`,
      );
      if (summary.remaining <= 0 || progress === 0) break;
    }
  }
  console.log('RESUMEN', JSON.stringify({ ...totals, spentUsd: Number(spentTotal.toFixed(3)) }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
