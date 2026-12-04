'use client';

import * as React from 'react';
import Link from 'next/link';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { DrawerSection } from '@/components/shared/drawer-section';
import { getFlagEmoji } from '@/components/accounts/account-form-helpers';
import { ExternalLink } from '@/icons';
import {
  describeCorporateTreeItemStatus,
  type CorporateTreeAssociationsResponse,
} from '@/modules/prospect-batches/corporate-tree/corporate-tree-associations';
import { CORPORATE_TREE_RELATION_LABELS } from '@/modules/prospect-batches/corporate-tree/corporate-tree-types';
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
 * 04-12: sin empresas en el árbol la pestaña no aparece, confunde).
 */
export function useCorporateTreeTab(ref: { candidateId?: string | null; accountId?: string | null }): {
  state: CorporateTreeTabState;
  visible: boolean;
} {
  const [state, setState] = React.useState<CorporateTreeTabState>({ kind: 'loading' });
  // Una ficha de «Por revisar» o una cuenta (AGENT1-CORPORATE-TREE-4).
  const query = ref.candidateId
    ? `candidateId=${encodeURIComponent(ref.candidateId)}`
    : ref.accountId
      ? `accountId=${encodeURIComponent(ref.accountId)}`
      : null;

  React.useEffect(() => {
    if (!query) return;
    let alive = true;
    // Rationale: al cambiar de empresa, la pestaña vuelve a «cargando» hasta saber si hay árbol.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState({ kind: 'loading' });
    fetch(`/api/prospect-batches/corporate-tree-runs/associations?${query}`, { cache: 'no-store' })
      .then((response) => (response.ok ? (response.json() as Promise<CorporateTreeAssociationsResponse>) : Promise.reject(new Error(String(response.status)))))
      .then((data) => alive && setState({ kind: 'ready', data }))
      .catch(() => alive && setState({ kind: 'error' }));
    return () => {
      alive = false;
    };
  }, [query]);

  return { state, visible: state.kind === 'ready' && hasCorporateTreeContent(state.data) };
}

/**
 * Agente 1 · Búsqueda en árbol — pestaña «Árbol» de la ficha (AGENT1-CORPORATE-TREE-1):
 * las asociadas que la empresa ya tiene en HubSpot y, por cada búsqueda en árbol, con qué
 * empresas está relacionada y en qué quedó cada una.
 */
export function CorporateTreeTabContent({ state }: { state: CorporateTreeTabState }) {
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
  if (!hasCorporateTreeContent(state.data)) {
    return <p className="text-sm text-muted-foreground">Esta empresa todavía no tiene empresas relacionadas.</p>;
  }

  return (
    <div className="space-y-6">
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
                      <p className="text-sm font-medium text-foreground">
                        {item.countryCode ? `${getFlagEmoji(item.countryCode)} ` : ''}
                        {item.name}
                        {item.isSelf && <span className="font-normal text-muted-foreground"> · esta empresa</span>}
                      </p>
                      {item.relationDetail && <p className="text-xs text-muted-foreground">{item.relationDetail}</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Badge variant={item.hubspotCompanyId ? 'info' : item.status === 'needs_review' ? 'brand' : 'neutral'}>
                        {describeCorporateTreeItemStatus(item)}
                      </Badge>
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
                  <p className="text-sm font-medium text-foreground">
                    {item.sellupAccountId ? (
                      <Link href={`/accounts/${item.sellupAccountId}`} className="hover:text-primary hover:underline">
                        {item.name}
                      </Link>
                    ) : (
                      item.name
                    )}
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
