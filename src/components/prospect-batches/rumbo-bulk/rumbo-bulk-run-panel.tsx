'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { SurfaceCard } from '@/components/shared/surface-card';
import { ViewCompanyInHubSpotRowButton } from '@/components/hubspot/view-in-hubspot-button';
import { ChevronDown, RotateCcw } from '@/icons';
import { cn } from '@/lib/utils';
import { useTreeCompanyNav } from '@/components/prospect-batches/corporate-tree/tree-company-nav';
import type { TreeCompanyOpenRequest } from '@/modules/prospect-batches/corporate-tree/tree-company-view';
import type { FoundCompanyRow } from '@/modules/prospect-batches/reference-company/company-related-searches';
import type { RumboBulkItemStatus } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-core';
import { retryRumboBulkItemViaRoute, announceRumboBulkStarted } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-client';
import { rumboBulkFoundLabel, type RumboBulkItemView, type RumboBulkRunView } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-view';
import { FoundCompaniesList } from './found-companies-list';

const STATUS: Record<RumboBulkItemStatus, { label: string; variant: 'brand' | 'neutral' | 'positive' | 'negative' | 'info' }> = {
  pending: { label: 'En espera', variant: 'neutral' },
  running: { label: '⟳ Buscando…', variant: 'info' },
  done: { label: '✔ Lista', variant: 'positive' },
  failed: { label: '✖ Falló', variant: 'negative' },
  not_found: { label: '✖ No encontrada', variant: 'negative' },
};

type Filter = 'all' | RumboBulkItemStatus;

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'all', label: 'Todas' },
  { value: 'done', label: 'Listas' },
  { value: 'running', label: 'Buscando' },
  { value: 'pending', label: 'En espera' },
  { value: 'failed', label: 'Fallaron' },
  { value: 'not_found', label: 'No encontradas' },
];

/**
 * Sección 7 — «[Proceso] por lotes»: una fila por empresa (nombre, Company ID, país,
 * responsable, estado, resultados y la nota si el ID y el nombre no coincidían), con
 * desplegable de lo que se buscó para ella, «Expandir todo» / «Contraer todo», filtro por
 * estado y «Reintentar» en las que fallaron. Mientras corre, se relee sola.
 */
export function RumboBulkRunPanel({
  run,
  found,
  treeSlots,
}: {
  run: RumboBulkRunView;
  /** Empresas encontradas por lote (Competidores, Proveedores y árbol). */
  found: Record<string, FoundCompanyRow[]>;
  /** Árbol: la jerarquía de cada empresa, ya armada en el servidor (por id de fila). */
  treeSlots: Record<string, React.ReactNode>;
}) {
  const router = useRouter();
  const [filter, setFilter] = React.useState<Filter>('all');
  const [openIds, setOpenIds] = React.useState<Set<string>>(new Set());
  const [retrying, setRetrying] = React.useState<string | null>(null);
  const nav = useTreeCompanyNav();
  const onOpenCompany = React.useMemo(
    () => (nav ? (request: TreeCompanyOpenRequest) => nav.open(request, { fromName: run.title, onClosed: () => router.refresh() }) : null),
    [nav, run.title, router],
  );

  // Mientras corre, se relee cada 15 s (el Centro de procesos lo conduce).
  React.useEffect(() => {
    if (run.status !== 'running') return;
    const id = setInterval(() => router.refresh(), 15_000);
    return () => clearInterval(id);
  }, [run.status, router]);

  const visible = run.items.filter((item) => filter === 'all' || item.status === filter);
  const toggle = (id: string, open: boolean) =>
    setOpenIds((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });

  const retry = async (item: RumboBulkItemView) => {
    setRetrying(item.id);
    const result = await retryRumboBulkItemViaRoute(run.id, item.id);
    setRetrying(null);
    if (!result.ok) {
      toast.error(result.message ?? 'No se pudo reintentar.');
      return;
    }
    announceRumboBulkStarted(run.id);
    router.refresh();
  };

  return (
    <SurfaceCard noPadding>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filtrar por estado">
          {FILTERS.map((option) => (
            <Button
              key={option.value}
              type="button"
              size="xs"
              variant={filter === option.value ? 'secondary' : 'ghost'}
              aria-pressed={filter === option.value}
              onClick={() => setFilter(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <Button type="button" size="xs" variant="ghost" onClick={() => setOpenIds(new Set(visible.map((item) => item.id)))}>
            Expandir todo
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => setOpenIds(new Set())}>
            Contraer todo
          </Button>
        </div>
      </div>
      {visible.length === 0 ? (
        <p className="px-5 py-6 text-sm text-muted-foreground">Ninguna empresa con ese estado.</p>
      ) : (
        <ul className="divide-y divide-border/60">
          {visible.map((item) => {
            const status = STATUS[item.status];
            const companies = item.batchIds.flatMap((batchId) => found[batchId] ?? []);
            const foundCount = item.foundCount ?? companies.length;
            const open = openIds.has(item.id);
            const details = [
              item.hubspotId ? `ID ${item.hubspotId}` : 'sin ID',
              item.countryCode ?? null,
              `Resp.: ${item.responsibleName ?? '—'}`,
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <li key={item.id} data-testid="rumbo-bulk-item">
                <Collapsible open={open} onOpenChange={(next) => toggle(item.id, next)}>
                  <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
                    <CollapsibleTrigger
                      render={
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-start gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                          aria-label={`${open ? 'Contraer' : 'Desplegar'}: ${item.name}`}
                        />
                      }
                    >
                      <ChevronDown className={cn('mt-0.5 size-4 shrink-0 transition-transform duration-200', !open && '-rotate-90')} aria-hidden="true" />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-foreground">{item.name}</span>
                        <span className="block text-xs text-muted-foreground">{details}</span>
                        {item.note && <span className="block text-xs text-warning-foreground dark:text-warning">{item.note}</span>}
                        {item.error && item.status !== 'done' && <span className="block text-xs text-destructive">{item.error}</span>}
                      </span>
                    </CollapsibleTrigger>
                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                      <ViewCompanyInHubSpotRowButton hubspotCompanyId={item.hubspotId} companyName={item.name} />
                      <Badge variant={status.variant}>{status.label}</Badge>
                      {item.status === 'done' && run.mode !== 'hubspot_enrichment' && (
                        <span className="text-xs tabular-nums text-muted-foreground">{rumboBulkFoundLabel(run.mode, foundCount)}</span>
                      )}
                      {item.status === 'failed' && run.isOwn && (
                        <Button type="button" size="xs" variant="outline" disabled={retrying === item.id} onClick={() => void retry(item)}>
                          <RotateCcw className="h-3 w-3" aria-hidden="true" /> Reintentar
                        </Button>
                      )}
                      {item.batchIds.map((batchId, index) => (
                        <Button key={batchId} size="xs" variant="outline" asChild>
                          <Link href={`/prospect-batches/${batchId}`}>{item.batchIds.length > 1 ? `Abrir búsqueda ${index + 1}` : 'Abrir búsqueda'}</Link>
                        </Button>
                      ))}
                      {item.accountId && (
                        <Button size="xs" variant="outline" asChild>
                          <Link href={`/accounts/${item.accountId}`}>Ver la empresa</Link>
                        </Button>
                      )}
                    </div>
                  </div>
                  <CollapsibleContent>
                    <div className="border-t border-border/60 bg-surface-subtle px-5 py-3">
                      {run.mode === 'hubspot_enrichment' ? (
                        <p className="text-sm text-muted-foreground">{item.summary ?? (item.status === 'done' ? 'Completada.' : 'Todavía no hay datos completados.')}</p>
                      ) : treeSlots[item.id] ? (
                        treeSlots[item.id]
                      ) : item.batchIds.length === 0 ? (
                        <p className="text-sm text-muted-foreground">Todavía no hay resultados.</p>
                      ) : (
                        item.batchIds.map((batchId) => (
                          <FoundCompaniesList key={batchId} companies={found[batchId] ?? []} batchId={batchId} onOpenCompany={onOpenCompany} />
                        ))
                      )}
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </li>
            );
          })}
        </ul>
      )}
    </SurfaceCard>
  );
}
