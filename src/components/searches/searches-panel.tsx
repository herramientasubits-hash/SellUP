import { ListActionRailProvider } from '@/components/action-rail';
import { Breadcrumbs } from '@/components/navigation/breadcrumbs';
import { DataTablePage } from '@/components/shared/data-table-page';
import { ProspectsScreenActions } from '@/components/prospects/prospects-screen-actions';
import { resolveGenerateProspectsAgent } from '@/components/prospects/prospects-module-panel';
import {
  EMPRESAS_TAB_DESCRIPTIONS,
  EMPRESAS_VIEW_TITLES,
  empresasViewCrumbs,
} from '@/components/prospects/empresas-module-copy';
import { createClient } from '@/lib/supabase/server';
import { checkCapability } from '@/modules/access/capabilities.server';
import { getActiveUsers } from '@/modules/accounts/actions';
import { hasCandidateAssignmentColumn } from '@/modules/assignment/assignment.server';
import { getSearchesForViewer } from '@/modules/prospect-batches/actions';
import {
  listBulkSearchesForUser,
  resolveBulkSearchAccess,
} from '@/modules/prospect-batches/bulk-search/bulk-search-service.server';
import { markRumboBulkParents, toSearchRow } from '@/modules/prospect-batches/searches/search-rows';
import { rumboBulkRunTitle } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-core';
import { collectRumboBulkServerGroups, formatRumboBulkDate } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-view';
import { RumboBulkRunsCard } from '@/components/prospect-batches/rumbo-bulk/rumbo-bulk-runs-card';
import { SearchesTableClient } from './searches-table-client';

/**
 * Empresas › Búsquedas (dueña 28-10): todas las búsquedas que ve quien mira —las
 * cinco formas de Rumbo, los archivos y las fuentes— con lo que encontró cada una y
 * lo que falta por revisar. Las acciones de la pantalla son las de «Por revisar»:
 * Rumbo para todos e «Importar archivo» para quien trabaja en masa.
 */
export async function SearchesPanel({ focusSearchId = null }: { focusSearchId?: string | null }) {
  const [searches, agent, canProspectBulk, enrichBulk, bulkAccess, assignmentEnabled] = await Promise.all([
    getSearchesForViewer(),
    resolveGenerateProspectsAgent(),
    checkCapability('importarArchivos').then((check) => check.ok),
    checkCapability('enriquecerMasivo').then((check) => check.ok),
    resolveBulkSearchAccess(),
    createClient()
      .then((supabase) => hasCandidateAssignmentColumn(supabase))
      .catch(() => false),
  ]);
  const bulkSearches = bulkAccess.ok ? await listBulkSearchesForUser(bulkAccess.userId).catch(() => []) : [];
  const assignableUsers = assignmentEnabled ? await getActiveUsers().catch(() => []) : [];
  // Propuesta 15-12 (sección 7) — Rumbo «por lotes»: la entrada que agrupa y, en cada
  // búsqueda, «Parte de: … por lotes». Sin tablas nuevas (opción A): sale de la metadata
  // de las mismas búsquedas que ya se listan.
  const rumboBulkGroups = collectRumboBulkServerGroups(searches);
  const bulkParents = new Map(
    rumboBulkGroups.flatMap((group) => group.items.flatMap((item) => item.batchIds.map((batchId) => [batchId, group] as const))),
  );
  const parentLabels = new Map(
    [...bulkParents.entries()].map(([batchId, parent]) => [
      batchId,
      { runId: parent.id, label: `${rumboBulkRunTitle(parent.mode)} · ${formatRumboBulkDate(parent.createdAt)}` },
    ]),
  );

  return (
    <ListActionRailProvider label="Acciones de búsquedas" gender="f">
      <DataTablePage
        compact
        title={EMPRESAS_VIEW_TITLES.busquedas}
        description={EMPRESAS_TAB_DESCRIPTIONS.busquedas}
        breadcrumbs={<Breadcrumbs items={empresasViewCrumbs('busquedas') ?? []} />}
        actions={
          <ProspectsScreenActions
            generateDrawer={agent.generateDrawer}
            isGenerateAvailable={agent.isGenerateAvailable}
            canProspectBulk={canProspectBulk}
          />
        }
      >
        {rumboBulkGroups.length > 0 && <RumboBulkRunsCard groups={rumboBulkGroups} />}
        <SearchesTableClient
          searches={markRumboBulkParents(searches.map(toSearchRow), parentLabels)}
          bulkSearches={bulkSearches}
          assignableUsers={assignableUsers}
          canEnrichBulk={enrichBulk}
          focusSearchId={focusSearchId}
        />
      </DataTablePage>
    </ListActionRailProvider>
  );
}
