import { notFound } from 'next/navigation';
import { EMPRESAS_SEARCHES_ROUTE } from '@/config/navigation';
import { PageHeader } from '@/components/shared/page-header';
import { Breadcrumbs } from '@/components/navigation/breadcrumbs';
import { CorporateTreeBatchSections } from '@/components/prospect-batches/corporate-tree/corporate-tree-batch-sections';
import { RumboBulkRunPanel } from '@/components/prospect-batches/rumbo-bulk/rumbo-bulk-run-panel';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { currentScopeUserIds } from '@/modules/access/record-scope.server';
import { requireActiveUser } from '@/modules/prospect-batches/actions';
import {
  loadCorporateTreeBatchRelationships,
  loadConvertedAccountHubSpotIds,
} from '@/modules/prospect-batches/corporate-tree/corporate-tree-relationships.server';
import type { CorporateTreeBatchCandidateInput } from '@/modules/prospect-batches/corporate-tree/corporate-tree-batch-groups';
import { loadFoundCompaniesByBatch } from '@/modules/prospect-batches/reference-company/company-related-searches.server';
import { collectRumboBulkServerGroups } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-view';

interface Props {
  params: Promise<{ groupId: string }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Propuesta 15-12 (sección 7) — «[Proceso] por lotes»: junta la búsqueda de cada empresa.
 *
 * Opción A (16-12, sin tablas nuevas): el servidor sólo tiene los lotes que ya dejó cada
 * empresa (`metadata.bulk_parent_id`). Los ve quien los lanzó, su cadena hacia arriba y el
 * admin. Lo que aún no dejó búsqueda (en espera, buscando, fallida, no encontrada) lo
 * agrega el navegador que lanzó el lote.
 */
export default async function RumboBulkGroupPage({ params }: Props) {
  const { groupId } = await params;
  if (!UUID.test(groupId)) notFound();
  const { internalUserId } = await requireActiveUser();

  const admin = createSupabaseAdminClient();
  const { data } = await admin
    .from('prospect_batches')
    .select('id, created_at, created_by, owner_id, metadata')
    .eq('metadata->>bulk_parent_id', groupId)
    .limit(80);
  const scope = await currentScopeUserIds();
  type Row = { id: string; created_at: string; created_by: string | null; owner_id: string | null; metadata: unknown };
  const batches = ((data as Row[] | null) ?? []).filter(
    (batch) => scope === null || batch.created_by === internalUserId || (!!batch.created_by && scope.includes(batch.created_by)),
  );
  const server = collectRumboBulkServerGroups(batches)[0] ?? null;
  const found = await loadFoundCompaniesByBatch(batches).catch(() => new Map());

  // Árbol: la jerarquía de cada empresa (la misma de la página de su búsqueda).
  const treeSlots: Record<number, React.ReactNode> = {};
  if (server?.mode === 'corporate_tree') {
    await Promise.all(
      server.items.map(async (item) => {
        const batchId = item.batchIds[0];
        const batch = batches.find((row) => row.id === batchId);
        if (!batchId || !batch) return;
        const [relationships, candidateRows] = await Promise.all([
          loadCorporateTreeBatchRelationships(batchId).catch(() => []),
          admin.from('prospect_candidates').select('*').eq('batch_id', batchId).limit(300),
        ]);
        const rows = (candidateRows.data ?? []) as Array<{ id: string; converted_account_id?: string | null }>;
        const accountHubSpotIds = await loadConvertedAccountHubSpotIds(rows).catch(() => new Map<string, string>());
        treeSlots[item.position] = (
          <CorporateTreeBatchSections
            batchId={batchId}
            batchMetadata={batch.metadata}
            candidates={rows as unknown as CorporateTreeBatchCandidateInput[]}
            relationships={relationships}
            accountHubSpotIds={accountHubSpotIds}
          />
        );
      }),
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumbs={<Breadcrumbs items={[{ label: 'Empresas', href: '/accounts' }, { label: 'Búsquedas', href: EMPRESAS_SEARCHES_ROUTE }, 'Por lotes']} />}
        backHref={EMPRESAS_SEARCHES_ROUTE}
        title="Búsqueda por lotes"
        description="Cada empresa tiene su propia búsqueda; aquí se ven juntas, cada una con su desplegable."
      />
      <RumboBulkRunPanel groupId={groupId} server={server} found={Object.fromEntries(found)} treeSlots={treeSlots} />
    </div>
  );
}
