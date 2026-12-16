import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { SurfaceCard } from '@/components/shared/surface-card';
import { rumboBulkRunTitle } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-core';
import { formatRumboBulkDate, rumboBulkRunHref, type RumboBulkServerGroup } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-view';

/**
 * Búsquedas › las entradas que agrupan Rumbo «por lotes» (sección 7):
 * «Competidores por lotes · 15/12/2026 · 12 empresas — 10 con búsqueda».
 */
export function RumboBulkRunsCard({ groups }: { groups: readonly RumboBulkServerGroup[] }) {
  return (
    <SurfaceCard noPadding className="mb-4">
      <div className="border-b border-border/60 px-5 py-3">
        <p className="text-sm font-semibold text-foreground">Por lotes</p>
        <p className="text-xs text-muted-foreground">Cada empresa tiene su propia búsqueda abajo; aquí se ven juntas.</p>
      </div>
      <ul className="divide-y divide-border/60">
        {groups.slice(0, 10).map((group) => (
          <li key={group.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5" data-testid="rumbo-bulk-run-entry">
            <Link href={rumboBulkRunHref(group.id)} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
              {rumboBulkRunTitle(group.mode)} · {formatRumboBulkDate(group.createdAt)} · {group.total} {group.total === 1 ? 'empresa' : 'empresas'}
            </Link>
            <Badge variant="neutral">
              {group.items.length} con búsqueda
            </Badge>
          </li>
        ))}
      </ul>
    </SurfaceCard>
  );
}
