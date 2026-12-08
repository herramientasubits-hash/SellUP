import { Suspense } from 'react';
import { ListActionRailProvider } from "@/components/action-rail";
import { DataTablePage } from '@/components/shared/data-table-page';
import { ListPageSkeleton } from '@/components/shared/list-page-skeleton';
import { AccountsScreenActions } from '@/components/accounts/accounts-screen-actions';
import { AccountsDataTableClient } from '@/components/accounts/accounts-data-table-client';
import { loadAccountNextSteps } from '@/modules/accounts/next-step.server';
import { loadAccountListSignals } from '@/modules/accounts/list-signals.server';
import { getHubSpotPortalId } from '@/server/agents/prospecting-toolkit/hubspot-duplicate-checker';
import { Breadcrumbs } from '@/components/navigation/breadcrumbs';
import {
  ProspectsModulePanel,
  loadGenerateProspectsAgent,
  type ProspectsPanelSearchParams,
} from '@/components/prospects/prospects-module-panel';
import {
  EMPRESAS_TAB_DESCRIPTIONS,
  EMPRESAS_VIEW_TITLES,
  empresasViewCrumbs,
  type ModuleTabId,
} from '@/components/prospects/empresas-module-copy';
import { getAccountsList, getActiveUsers } from '@/modules/accounts/actions';
import { getCommercialScopeFilterOptions } from '@/modules/access/commercial-scope-filter-options';
import { getCurrentUser } from '@/modules/access/actions';
import { isAgent3FirstCallEnabled } from '@/lib/feature-flags.server';
import { checkCapability } from '@/modules/access/capabilities.server';
import { SearchesPanel } from '@/components/searches/searches-panel';
import {
  ACCOUNT_SALES_STATUS_LABELS,
  EMPTY_ACCOUNT_VIEWS_MENU,
  SALES_STATUSES_HIDDEN_FROM_MAIN,
  parseAccountsListSelection,
  type AccountsListSelection,
} from '@/modules/accounts/sales-status';
import { getAccountViewsMenu, getMyAccountView } from '@/modules/accounts/sales-status-actions';

interface PageProps {
  /** `focus`: en Búsquedas, la búsqueda que se pidió ver («Ver búsqueda» desde Por revisar). */
  searchParams: Promise<
    {
      tab?: string;
      focus?: string;
      /** Propuesta 03-12: una vista de estado (`?estado=no_answer`) o todas (`?estado=todas`). */
      estado?: string;
      /** Propuesta 03-12: una vista tuya (`?vista=<id>`). */
      vista?: string;
    } & ProspectsPanelSearchParams
  >;
}

const SKELETON_NOUN: Record<ModuleTabId, string> = {
  empresas: 'empresas',
  busquedas: 'búsquedas',
  prospectos: 'empresas por revisar',
  descartadas: 'empresas descartadas',
};

// Prod 24-11 — «Aprobar» en masa en Prospectos corre en esta ruta: cada aprobación crea la
// empresa y su ficha en HubSpot, de a una (hasta 25). Necesita más que el tiempo por defecto.
export const maxDuration = 300;

export default async function AccountsPage({ searchParams }: PageProps) {
  // «Empresas» aloja sus tres vistas (Empresas / Por revisar / Descartadas), a
  // las que se llega desde el menú lateral: con `?tab=prospectos` se pinta su
  // panel de servidor en el sitio, sin cambiar de ruta. La página no lleva
  // pestañas: el título dice la vista y las migas, el módulo.
  const { tab, focus, estado, vista, ...prospectsParams } = await searchParams;
  // Estados y «Tus vistas»: la misma Lista de empresas, filtrada.
  const selection = parseAccountsListSelection({ estado, vista });
  const activeTab: ModuleTabId =
    tab === 'busquedas'
      ? 'busquedas'
      : tab !== 'prospectos'
        ? 'empresas'
        : prospectsParams.view === 'descartadas'
          ? 'descartadas'
          : 'prospectos';

  // Mientras llegan los datos se ve la pantalla con su forma (cabecera,
  // tabla fantasma) en vez de la pantalla anterior congelada.
  // La `key` hace que el esqueleto vuelva a salir al cambiar de pestaña.
  const skeletonCrumbs = empresasViewCrumbs(activeTab);

  return (
    <Suspense
      key={activeTab === 'empresas' ? `empresas:${selectionKey(selection)}` : activeTab}
      fallback={
        <ListPageSkeleton
          title={EMPRESAS_VIEW_TITLES[activeTab]}
          description={EMPRESAS_TAB_DESCRIPTIONS[activeTab]}
          breadcrumbs={skeletonCrumbs ? <Breadcrumbs items={skeletonCrumbs} /> : undefined}
          noun={SKELETON_NOUN[activeTab]}
          columns={activeTab === 'empresas' ? 10 : 6}
        />
      }
    >
      {activeTab === 'empresas' ? (
        <AccountsPanel selection={selection} />
      ) : activeTab === 'busquedas' ? (
        <SearchesPanel focusSearchId={focus ?? null} />
      ) : (
        <ProspectsModulePanel params={prospectsParams} />
      )}
    </Suspense>
  );
}

function selectionKey(selection: AccountsListSelection): string {
  if (selection.kind === 'status') return `estado:${selection.status}`;
  if (selection.kind === 'view') return `vista:${selection.viewId}`;
  return selection.kind;
}

/** Título y descripción de la lista según la vista elegida en el menú lateral. */
async function describeSelection(selection: AccountsListSelection): Promise<{ title: string; description: string }> {
  switch (selection.kind) {
    case 'all':
      return {
        title: 'Todas las empresas',
        description: 'Todas las empresas activas de tu alcance, también las que están en una vista de estado o en tus vistas.',
      };
    case 'status':
      return {
        title: ACCOUNT_SALES_STATUS_LABELS[selection.status],
        description: (SALES_STATUSES_HIDDEN_FROM_MAIN as readonly string[]).includes(selection.status)
          ? 'Vista de estado (la ve todo el equipo). Estas empresas no salen en la Lista de empresas; no están archivadas. «Quitar estado» las devuelve.'
          : 'Vista de estado (la ve todo el equipo). Estas empresas siguen también en la Lista de empresas.',
      };
    case 'view': {
      const view = await getMyAccountView(selection.viewId);
      return view
        ? {
            title: view.name,
            description: view.hideFromMainList
              ? 'Tu vista (solo tú la ves). Sus empresas no salen en tu Lista de empresas; no cambia su estado.'
              : 'Tu vista (solo tú la ves). Sus empresas siguen también en tu Lista de empresas.',
          }
        : { title: 'Vista no encontrada', description: 'Esa vista no existe o no es tuya.' };
    }
    default:
      return { title: EMPRESAS_VIEW_TITLES.empresas, description: EMPRESAS_TAB_DESCRIPTIONS.empresas };
  }
}

async function AccountsPanel({ selection }: { selection: AccountsListSelection }) {
  // El agente «Generar con IA» es el mismo asistente de «Por revisar», resuelto
  // por la misma carga de servidor y en paralelo con los datos de la pestaña.
  const [accounts, users, scopeFilterOptions, generateAgent, currentUser, enrichBulkCheck, hubspotPortalId, importCheck, heading, viewsMenu] = await Promise.all([
    getAccountsList(selection),
    getActiveUsers(),
    getCommercialScopeFilterOptions(),
    loadGenerateProspectsAgent(),
    getCurrentUser(),
    checkCapability('enriquecerMasivo'),
    // Para abrir la empresa en HubSpot desde la tabla (como en Contactos).
    getHubSpotPortalId(),
    checkCapability('importarArchivos'),
    describeSelection(selection),
    // Para el aviso «N empresas en otras vistas · Ver todas» de la Lista de empresas.
    selection.kind === 'main' ? getAccountViewsMenu().catch(() => EMPTY_ACCOUNT_VIEWS_MENU) : Promise.resolve(EMPTY_ACCOUNT_VIEWS_MENU),
  ]);
  const canEnrichBulk = enrichBulkCheck.ok;
  // El siguiente paso de cada empresa (contactos, Agente 2 y Agente 3), en lotes.
  // Y sus cifras de la lista (contactos, actividad en SellUp y HubSpot), en paralelo.
  const [nextSteps, signals] = await Promise.all([loadAccountNextSteps(accounts), loadAccountListSignals(accounts)]);
  const accountsWithSteps = accounts.map((account) => ({
    ...account,
    next_step: nextSteps[account.id],
    signals: signals[account.id],
  }));
  // ALWAYS-OWNER-ON-CREATE-1 — al crear una empresa, el responsable por defecto es quien la crea.
  const currentUserId = currentUser?.id ?? null;

  return (
    <ListActionRailProvider label="Acciones de empresas" gender="f">
      <DataTablePage
        compact
        title={heading.title}
        description={heading.description}
        actions={
          <AccountsScreenActions users={users} currentUserId={currentUserId} generateAgent={generateAgent} firstCallEnabled={isAgent3FirstCallEnabled()} canImport={importCheck.ok} />
        }
      >
        <AccountsDataTableClient
          accounts={accountsWithSteps}
          users={users}
          scopeFilterOptions={scopeFilterOptions}
          firstCallEnabled={isAgent3FirstCallEnabled()}
          canEnrichBulk={canEnrichBulk}
          hubspotPortalId={hubspotPortalId}
          selection={selection}
          listTitle={heading.title}
          outsideMainCount={viewsMenu.outsideMainCount}
        />
      </DataTablePage>
    </ListActionRailProvider>
  );
}
