'use client';

import * as React from 'react';
import Link from 'next/link';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/feedback/spinner';
import { Skeleton } from '@/components/ui/skeleton';
import { DrawerSection } from '@/components/shared/drawer-section';
import { getFlagEmoji } from '@/components/accounts/account-form-helpers';
import { ExternalLink, GitBranch } from '@/icons';
import { ViewCompanyInHubSpotRowButton } from '@/components/hubspot/view-in-hubspot-button';
import {
  describeCorporateTreeItemStatus,
  type CorporateTreeAssociationsResponse,
} from '@/modules/prospect-batches/corporate-tree/corporate-tree-associations';
import { CORPORATE_TREE_RELATION_LABELS } from '@/modules/prospect-batches/corporate-tree/corporate-tree-types';
import {
  canOfferApproveFromTreeLabel,
  resolveTreeRowOpenTarget,
  type TreeCompanyOpenRequest,
} from '@/modules/prospect-batches/corporate-tree/tree-company-view';
import { TreeCompanyName, TreeStatusLabel } from './tree-company-row-parts';
import {
  groupCorporateTreeHubSpotItems,
  hasCorporateTreeContent,
  type CorporateTreeHubSpotItem,
} from '@/modules/prospect-batches/corporate-tree/corporate-tree-hubspot-family';

export type CorporateTreeTabState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'ready'; data: CorporateTreeAssociationsResponse };

/**
 * Carga lo de la pestaña «Árbol» al abrir la ficha: los árboles buscados en SellUp y las
 * asociadas que la empresa ya tiene en HubSpot. `visible` = hay algo que mostrar (dueña
 * 04-12: en la ficha de candidato, sin empresas en el árbol la pestaña no aparece). En las
 * vistas de empresa la pestaña ya sale siempre (propuesta 08-12), con el botón «Buscar árbol».
 * `reload()` la vuelve a leer (al terminar una búsqueda de árbol), sin pasar por «cargando».
 */
export function useCorporateTreeTab(ref: {
  candidateId?: string | null;
  accountId?: string | null;
  /**
   * Propuesta 09-12 — la ficha se abrió desde este árbol: si la empresa es de otro equipo, el
   * servidor deja leer su pestaña «Árbol» porque la persona puede ver ese árbol.
   */
  treeBatchId?: string | null;
}): {
  state: CorporateTreeTabState;
  visible: boolean;
  reload: () => void;
} {
  const [state, setState] = React.useState<CorporateTreeTabState>({ kind: 'loading' });
  const [reloadNonce, setReloadNonce] = React.useState(0);
  const reload = React.useCallback(() => setReloadNonce((n) => n + 1), []);
  // Una ficha de «Por revisar» o una cuenta (AGENT1-CORPORATE-TREE-4).
  const baseQuery = ref.candidateId
    ? `candidateId=${encodeURIComponent(ref.candidateId)}`
    : ref.accountId
      ? `accountId=${encodeURIComponent(ref.accountId)}`
      : null;
  const query = baseQuery && ref.treeBatchId ? `${baseQuery}&treeBatchId=${encodeURIComponent(ref.treeBatchId)}` : baseQuery;

  // Al cambiar de empresa, la pestaña vuelve a «cargando»; al recargar, se queda con lo que tenía.
  const loadedQuery = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!query) return;
    let alive = true;
    if (loadedQuery.current !== query) {
      loadedQuery.current = query;
      // Al cambiar de empresa, la pestaña vuelve a «cargando» hasta saber si hay árbol.
      setState({ kind: 'loading' });
    }
    fetch(`/api/prospect-batches/corporate-tree-runs/associations?${query}`, { cache: 'no-store' })
      .then((response) => (response.ok ? (response.json() as Promise<CorporateTreeAssociationsResponse>) : Promise.reject(new Error(String(response.status)))))
      .then((data) => alive && setState({ kind: 'ready', data }))
      .catch(() => alive && setState({ kind: 'error' }));
    return () => {
      alive = false;
    };
  }, [query, reloadNonce]);

  return { state, visible: state.kind === 'ready' && hasCorporateTreeContent(state.data), reload };
}

/**
 * El botón «Buscar árbol» de la pestaña (propuesta 08-12). Opcional: la ficha de candidato
 * no lo lleva. `running` = ya hay una búsqueda de árbol de esta empresa en cola o en curso.
 */
export type CorporateTreeTabSearch = {
  running: boolean;
  onSearch: (options: { refresh: boolean }) => void;
};

/** Costo con las opciones por defecto: 3 ramas × ≈US$0,20 + 1 crédito de la base comercial. */
export const CORPORATE_TREE_QUICK_SEARCH_COST = '≈US$0,60 + 1 crédito (3 ramas, todos los países)';

export const CORPORATE_TREE_TAB_EMPTY_WITH_SEARCH =
  'Esta empresa todavía no tiene empresas relacionadas. Rumbo puede buscar su grupo, filiales y otros países.';

function CorporateTreeSearchButton({ search, hasSavedTree }: { search: CorporateTreeTabSearch; hasSavedTree: boolean }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        type="button"
        size="sm"
        variant="ai"
        disabled={search.running}
        aria-busy={search.running || undefined}
        onClick={() => search.onSearch({ refresh: hasSavedTree })}
        data-testid="corporate-tree-tab-search"
      >
        {search.running ? <Spinner size="xs" decorative /> : <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />}
        {search.running ? 'Buscando…' : hasSavedTree ? 'Buscar de nuevo' : 'Buscar árbol'}
      </Button>
      <p className="text-xs text-muted-foreground">{CORPORATE_TREE_QUICK_SEARCH_COST}</p>
    </div>
  );
}

/**
 * Agente 1 · Búsqueda en árbol — pestaña «Árbol» de la ficha (AGENT1-CORPORATE-TREE-1):
 * las asociadas que la empresa ya tiene en HubSpot y, por cada búsqueda en árbol, con qué
 * empresas está relacionada y en qué quedó cada una.
 */
export function CorporateTreeTabContent({
  state,
  search = null,
  onOpenCompany = null,
}: {
  state: CorporateTreeTabState;
  search?: CorporateTreeTabSearch | null;
  /**
   * Propuesta 09-12 — abre la ficha de una empresa del árbol (encima, con «Volver»). Sin esto, los
   * nombres no son enlaces.
   */
  onOpenCompany?: ((request: TreeCompanyOpenRequest) => void) | null;
}) {
  if (state.kind === 'loading') {
    return (
      <div className="space-y-2" aria-busy="true">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }
  if (state.kind === 'error') {
    return (
      <Alert variant="destructive">
        <AlertDescription className="text-xs">No pudimos cargar las asociaciones. Cierra y vuelve a abrir la ficha.</AlertDescription>
      </Alert>
    );
  }
  const hubspot = state.data.hubspot;
  const hubspotItems = hubspot?.status === 'ok' ? hubspot.items : [];
  // «Buscar de nuevo» cuando ya hay un árbol guardado en SellUp: fuerza una búsqueda nueva.
  const searchButton = search ? <CorporateTreeSearchButton search={search} hasSavedTree={state.data.trees.length > 0} /> : null;
  if (!hasCorporateTreeContent(state.data)) {
    if (searchButton) {
      return (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{CORPORATE_TREE_TAB_EMPTY_WITH_SEARCH}</p>
          {searchButton}
        </div>
      );
    }
    return <p className="text-sm text-muted-foreground">Esta empresa todavía no tiene empresas relacionadas.</p>;
  }

  return (
    <div className="space-y-6">
      {searchButton}
      {hubspotItems.length > 0 && <HubSpotFamilySection items={hubspotItems} />}
      {hubspot?.status === 'unavailable' && (
        <Alert variant="info">
          <AlertDescription className="text-xs">No pudimos leer sus asociadas en HubSpot ahora; abajo está lo que encontró SellUp.</AlertDescription>
        </Alert>
      )}
      {state.data.trees.map((tree) => (
        <div key={tree.batchId} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-base font-semibold text-foreground">Árbol de {tree.rootName}</p>
            <Link href={`/prospect-batches/${tree.batchId}`} className="text-xs font-medium text-primary hover:underline">
              Ver el lote
            </Link>
          </div>
          {tree.selfRelation && tree.selfRelation !== 'root' && (
            <p className="text-xs text-muted-foreground">
              Esta empresa está en la rama «{CORPORATE_TREE_RELATION_LABELS[tree.selfRelation]}».
            </p>
          )}
          {tree.groups.map((group) => (
            <DrawerSection key={group.relation} title={`${group.label} (${group.items.length})`}>
              <ul className="flex flex-col divide-y divide-border/60">
                {group.items.map((item) => (
                  <li key={`${item.name}-${item.countryCode ?? ''}`} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-foreground">
                        <span>
                          {item.countryCode ? `${getFlagEmoji(item.countryCode)} ` : ''}
                          <TreeCompanyName
                            name={item.name}
                            target={onOpenCompany ? resolveTreeRowOpenTarget(item) : null}
                            onOpen={(target) => onOpenCompany?.({ name: item.name, target, treeBatchId: tree.batchId })}
                          />
                          {item.isSelf && <span className="font-normal text-muted-foreground"> · esta empresa</span>}
                        </span>
                        {/* «Ver en HubSpot» de cada empresa que está en HubSpot (Bryan 09-12). */}
                        <ViewCompanyInHubSpotRowButton hubspotCompanyId={item.hubspotLinkId} companyName={item.name} />
                      </p>
                      {item.relationDetail && <p className="text-xs text-muted-foreground">{item.relationDetail}</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <TreeStatusLabel
                        label={describeCorporateTreeItemStatus(item)}
                        variant={item.hubspotCompanyId ? 'info' : item.status === 'needs_review' ? 'brand' : 'neutral'}
                        companyName={item.name}
                        onApprove={
                          onOpenCompany && item.candidateId && canOfferApproveFromTreeLabel(item) && describeCorporateTreeItemStatus(item) === 'Por revisar'
                            ? () =>
                                onOpenCompany({
                                  name: item.name,
                                  target: { kind: 'candidate', candidateId: item.candidateId! },
                                  treeBatchId: tree.batchId,
                                  intent: 'approve',
                                })
                            : null
                        }
                      />
                      {item.evidenceUrl && (
                        <a
                          href={item.evidenceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Fuente de la relación con ${item.name}`}
                          className="inline-flex items-center rounded-md p-1 text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                        >
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </DrawerSection>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Las asociadas que la empresa ya tiene en HubSpot (matriz, filiales, otras), sólo lectura. */
function HubSpotFamilySection({ items }: { items: readonly CorporateTreeHubSpotItem[] }) {
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p className="text-base font-semibold text-foreground">En HubSpot</p>
        <p className="text-xs text-muted-foreground">Las empresas que ya están asociadas a ésta en HubSpot.</p>
      </div>
      {groupCorporateTreeHubSpotItems(items).map((group) => (
        <DrawerSection key={group.relation} title={`${group.label} (${group.items.length})`}>
          <ul className="flex flex-col divide-y divide-border/60">
            {group.items.map((item) => (
              <li key={item.hubspotCompanyId} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-foreground">
                    {item.sellupAccountId ? (
                      <Link href={`/accounts/${item.sellupAccountId}`} className="hover:text-primary hover:underline">
                        {item.name}
                      </Link>
                    ) : (
                      <span>{item.name}</span>
                    )}
                    <ViewCompanyInHubSpotRowButton hubspotCompanyId={item.hubspotCompanyId} companyName={item.name} />
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {[item.label, item.domain, item.country, item.ownerName ? `Responsable: ${item.ownerName}` : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {item.lifecycle && <Badge variant="neutral">{item.lifecycle}</Badge>}
                  <Badge variant={item.sellupAccountId ? 'brand' : 'info'}>{item.sellupAccountId ? 'En SellUp' : 'Sólo en HubSpot'}</Badge>
                </div>
              </li>
            ))}
          </ul>
        </DrawerSection>
      ))}
    </div>
  );
}
