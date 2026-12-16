import { notFound } from 'next/navigation';
import { EMPRESAS_SEARCHES_ROUTE } from '@/config/navigation';
import { PageHeader } from '@/components/shared/page-header';
import { Breadcrumbs } from '@/components/navigation/breadcrumbs';
import { MetricStrip } from '@/components/shared/metric-strip';
import { CorporateTreeBatchSections } from '@/components/prospect-batches/corporate-tree/corporate-tree-batch-sections';
import { RumboBulkRunPanel } from '@/components/prospect-batches/rumbo-bulk/rumbo-bulk-run-panel';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { requireActiveUser } from '@/modules/prospect-batches/actions';
import {
  loadCorporateTreeBatchRelationships,
  loadConvertedAccountHubSpotIds,
} from '@/modules/prospect-batches/corporate-tree/corporate-tree-relationships.server';
import { loadFoundCompaniesByBatch } from '@/modules/prospect-batches/reference-company/company-related-searches.server';
import { getRumboBulkRunForViewer } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-service.server';
import { formatRumboBulkDate } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-view';
import type { CorporateTreeBatchCandidateInput } from '@/modules/prospect-batches/corporate-tree/corporate-tree-batch-groups';

interface Props {
  params: Promise<{ runId: string }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Propuesta 15-12 (sección 7) — «[Proceso] por lotes»: el grupo que junta la búsqueda de
 * cada empresa. Cada empresa sigue teniendo su propia búsqueda en Búsquedas (aunque sea de
 * otro dueño o no esté en SellUp); aquí se ven juntas, cada una con su desplegable. Lo ven
 * quien lo lanzó, su cadena hacia arriba y el admin.
 */
export default async function RumboBulkRunPage({ params }: Props) {
  const { runId } = await params;
  if (!UUID.test(runId)) notFound();
  const { internalUserId } = await requireActiveUser();
  const run = await getRumboBulkRunForViewer(internalUserId, runId).catch(() => null);
  if (!run) notFound();

  const batchIds = [...new Set(run.items.flatMap((item) => item.batchIds))];
  const admin = createSupabaseAdminClient();
  const { data: batchRows } = batchIds.length
    ? await admin.from('prospect_batches').select('id, owner_id, created_by, metadata').in('id', batchIds)
    : { data: [] };
  const batches = (batchRows as Array<{ id: string; owner_id: string | null; created_by: string | null; metadata: unknown }> | null) ?? [];
  const found = await loadFoundCompaniesByBatch(batches).catch(() => new Map());

  // Árbol: la jerarquía de cada empresa (la misma de la página de su búsqueda).
  const treeSlots: Record<string, React.ReactNode> = {};
  if (run.mode === 'corporate_tree') {
    await Promise.all(
      run.items.map(async (item) => {
        const batchId = item.batchIds[0];
        const batch = batches.find((row) => row.id === batchId);
        if (!batchId || !batch) return;
        const [relationships, candidateRows] = await Promise.all([
          loadCorporateTreeBatchRelationships(batchId).catch(() => []),
          admin.from('prospect_candidates').select('*').eq('batch_id', batchId).limit(300),
        ]);
        const rows = (candidateRows.data ?? []) as Array<{ id: string; converted_account_id?: string | null }>;
        const candidates = rows as unknown as CorporateTreeBatchCandidateInput[];
        const accountHubSpotIds = await loadConvertedAccountHubSpotIds(rows).catch(() => new Map<string, string>());
        treeSlots[item.id] = (
          <CorporateTreeBatchSections
            batchId={batchId}
            batchMetadata={batch.metadata}
            candidates={candidates}
            relationships={relationships}
            accountHubSpotIds={accountHubSpotIds}
          />
        );
      }),
    );
  }

  const title = `${run.title} · ${formatRumboBulkDate(run.createdAt)} · ${run.counts.total} ${run.counts.total === 1 ? 'empresa' : 'empresas'}`;
  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumbs={<Breadcrumbs items={[{ label: 'Empresas', href: '/accounts' }, { label: 'Búsquedas', href: EMPRESAS_SEARCHES_ROUTE }, run.title]} />}
        backHref={EMPRESAS_SEARCHES_ROUTE}
        title={title}
        description={`${run.countsLabel}${run.createdByName ? ` · lanzado por ${run.createdByName}` : ''}`}
      />
      <MetricStrip
        aria-label="Resumen del lote"
        items={[
          { label: 'Empresas', value: run.counts.total },
          { label: 'Listas', value: run.counts.done },
          { label: 'Buscando', value: run.counts.running },
          { label: 'En espera', value: run.counts.pending },
          { label: 'Fallaron', value: run.counts.failed },
          { label: 'No encontradas', value: run.counts.notFound },
        ]}
      />
      <RumboBulkRunPanel run={run} found={Object.fromEntries(found)} treeSlots={treeSlots} />
    </div>
  );
}
