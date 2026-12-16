import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { SurfaceCard } from '@/components/shared/surface-card';
import { formatRumboBulkDate, rumboBulkRunHref, type RumboBulkRunView } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-view';

/**
 * Búsquedas › las entradas que agrupan Rumbo «por lotes» (sección 7):
 * «Competidores por lotes · 15/12/2026 · 12 empresas — 10 listas · 1 buscando · 1 falló».
 */
export function RumboBulkRunsCard({ runs }: { runs: readonly RumboBulkRunView[] }) {
  return (
    <SurfaceCard noPadding className="mb-4">
      <div className="border-b border-border/60 px-5 py-3">
        <p className="text-sm font-semibold text-foreground">Por lotes</p>
        <p className="text-xs text-muted-foreground">Cada empresa tiene su propia búsqueda abajo; aquí se ven juntas.</p>
      </div>
      <ul className="divide-y divide-border/60">
        {runs.slice(0, 10).map((run) => (
          <li key={run.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5" data-testid="rumbo-bulk-run-entry">
            <Link href={rumboBulkRunHref(run.id)} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
              {run.title} · {formatRumboBulkDate(run.createdAt)} · {run.counts.total} {run.counts.total === 1 ? 'empresa' : 'empresas'}
            </Link>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              {run.createdByName && !run.isOwn && <span>{run.createdByName}</span>}
              <Badge variant={run.status === 'running' ? 'info' : run.counts.failed > 0 ? 'warning' : 'positive'}>{run.countsLabel}</Badge>
            </div>
          </li>
        ))}
      </ul>
    </SurfaceCard>
  );
}
