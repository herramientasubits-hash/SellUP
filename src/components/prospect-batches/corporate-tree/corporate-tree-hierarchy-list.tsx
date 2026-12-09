'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { getFlagEmoji } from '@/components/prospect-batches/candidate-detail-helpers';
import { ExternalLink, GitBranch } from '@/icons';
import { ViewCompanyInHubSpotRowButton } from '@/components/hubspot/view-in-hubspot-button';
import type { CorporateTreeNodeView } from '@/modules/prospect-batches/corporate-tree/corporate-tree-batch-groups';
import { useCorporateTreeAction } from './corporate-tree-search-panel';
import {
  canOfferApproveFromTreeLabel,
  resolveTreeRowOpenTarget,
  type TreeCompanyOpenRequest,
} from '@/modules/prospect-batches/corporate-tree/tree-company-view';
import { useTreeCompanyNav } from './tree-company-nav';
import { TreeCompanyName, TreeStatusLabel } from './tree-company-row-parts';

/** Como mucho, niveles del árbol (lo fija la migración 157). */
const MAX_DEPTH = 4;

/**
 * Agente 1 · Búsqueda en árbol — FASE C: el lote como árbol (la empresa de partida arriba y
 * cada empresa debajo de la que depende). Desde cualquier empresa se puede «Buscar su árbol»:
 * se abre el agente con esa empresa ya elegida y el árbol nuevo queda un nivel más abajo.
 */
export function CorporateTreeHierarchyList({
  nodes,
  batchId = null,
  rootName = '',
}: {
  nodes: readonly CorporateTreeNodeView[];
  /** Propuesta 09-12 (árbol → ficha) — el lote del árbol: con él, el nombre abre la ficha. */
  batchId?: string | null;
  /** «← Volver a Árbol de X». */
  rootName?: string;
}) {
  const tree = useCorporateTreeAction();
  const nav = useTreeCompanyNav();
  const router = useRouter();
  // Al volver de la ficha se relee la página: la etiqueta se actualiza sola si se aprobó o descartó.
  const onOpenCompany = React.useMemo(
    () =>
      nav && batchId
        ? (request: TreeCompanyOpenRequest) =>
            nav.open(request, { fromName: rootName ? `Árbol de ${rootName}` : 'el árbol', onClosed: () => router.refresh() })
        : null,
    [nav, batchId, rootName, router],
  );
  return (
    <>
      <ul className="flex flex-col gap-1" aria-label="Árbol de empresas">
        {nodes.map((node) => (
          <TreeNode
            key={node.item.id}
            node={node}
            level={0}
            onBranch={tree.enabled ? tree.open : null}
            batchId={batchId}
            onOpenCompany={onOpenCompany}
          />
        ))}
      </ul>
      {tree.panel}
    </>
  );
}

function TreeNode({
  node,
  level,
  onBranch,
  batchId,
  onOpenCompany,
}: {
  node: CorporateTreeNodeView;
  level: number;
  onBranch: ReturnType<typeof useCorporateTreeAction>['open'] | null;
  batchId: string | null;
  onOpenCompany: ((request: TreeCompanyOpenRequest) => void) | null;
}) {
  const { item } = node;
  const row = {
    name: item.name,
    candidateId: item.candidateId,
    accountId: item.accountId ?? null,
    status: item.status ?? null,
    // La empresa de partida ya es la de la página del lote: su nombre no abre nada nuevo.
    isSelf: false,
  };
  const canBranch = !!onBranch && node.relation !== 'root' && (item.depth ?? 1) < MAX_DEPTH;
  return (
    <li>
      <div className="flex flex-col gap-1 rounded-xl px-3 py-2.5 transition-colors hover:bg-surface-subtle sm:flex-row sm:items-start sm:justify-between sm:gap-x-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
            <span>
              {item.countryCode ? `${getFlagEmoji(item.countryCode)} ` : ''}
              <TreeCompanyName
                name={item.name}
                target={onOpenCompany && batchId ? resolveTreeRowOpenTarget(row) : null}
                onOpen={(target) => batchId && onOpenCompany?.({ name: item.name, target, treeBatchId: batchId })}
              />
            </span>
            <Badge variant="neutral">{node.relationLabel}</Badge>
            {/* «Ver en HubSpot» de cada empresa que está en HubSpot (Bryan 09-12). */}
            <ViewCompanyInHubSpotRowButton hubspotCompanyId={item.hubspotLinkId} companyName={item.name} />
          </p>
          {item.relationDetail && <p className="text-xs text-muted-foreground">{item.relationDetail}</p>}
          {item.groupWebsite && (
            <p className="text-xs text-muted-foreground">
              {item.candidateId
                ? `Sin web propia: usa la del grupo (${item.groupWebsite}). Entró por su número fiscal oficial.`
                : `Web del grupo: ${item.groupWebsite}`}
            </p>
          )}
          {item.foundInApollo && <p className="text-xs text-muted-foreground">Filial y web según la fuente principal.</p>}
          {item.websiteUnverified && (
            <p className="text-xs text-warning">Web no comprobada: el sitio no deja revisarla. Confírmala antes de aprobar.</p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <TreeStatusLabel
            label={item.statusLabel}
            variant={item.statusTone}
            companyName={item.name}
            onApprove={
              onOpenCompany && batchId && item.candidateId && item.statusLabel === 'Por revisar' && canOfferApproveFromTreeLabel(row)
                ? () =>
                    onOpenCompany({
                      name: item.name,
                      target: { kind: 'candidate', candidateId: item.candidateId! },
                      treeBatchId: batchId,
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
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              Fuente
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
          {canBranch && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                onBranch!({
                  name: item.name,
                  countryCode: item.countryCode,
                  candidateId: item.candidateId,
                  parentRelationshipId: item.relationshipId ?? null,
                })
              }
            >
              <GitBranch aria-hidden="true" />
              Buscar su árbol
            </Button>
          )}
        </div>
      </div>
      {node.children.length > 0 && (
        <ul className="ml-2 flex flex-col gap-1 border-l border-border/60 pl-2 sm:ml-4 sm:pl-3">
          {node.children.map((child) => (
            <TreeNode
              key={child.item.id}
              node={child}
              level={level + 1}
              onBranch={onBranch}
              batchId={batchId}
              onOpenCompany={onOpenCompany}
            />
          ))}
        </ul>
      )}
    </li>
  );
}
