'use client';

import * as React from 'react';
import Link from 'next/link';
import { AlertCircle, CheckCircle2, Layers } from '@/icons';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Text } from '@/components/typography';
import { cn } from '@/lib/utils';
import { rumboBulkRunHref, type RumboBulkGroupView } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-view';

/**
 * Rumbo por lotes en el Centro de procesos: «Competidores por lotes · 12 empresas» con
 * su avance («10 listas · 1 buscando · 1 falló») y «Ver», que abre el grupo en Búsquedas.
 */
export function RumboBulkProcessRow({ run, onNavigate }: { run: RumboBulkGroupView; onNavigate?: () => void }) {
  const live = run.status === 'running';
  const failed = !live && run.counts.failed > 0;
  const Icon = failed ? AlertCircle : live ? Layers : CheckCircle2;
  const title = `${run.title} · ${run.counts.total} ${run.counts.total === 1 ? 'empresa' : 'empresas'}`;
  const settled = run.counts.done + run.counts.failed + run.counts.notFound;
  const percent = run.counts.total > 0 ? Math.round((settled / run.counts.total) * 100) : 0;
  return (
    <li className="flex items-start gap-3 border-b border-border/60 px-4 py-3 last:border-b-0" data-testid="rumbo-bulk-row">
      <span
        className={cn(
          'mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg',
          failed ? 'bg-destructive/10 text-destructive' : live ? 'bg-primary/10 text-primary' : 'bg-success/15 text-success',
        )}
      >
        <Icon className={cn('size-4', live && 'animate-su-pulse')} />
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <Text size="sm" weight="medium" className="line-clamp-2 break-words" title={title}>
          {title}
        </Text>
        <Text size="xs" tone={failed ? 'negative' : 'secondary'} className="line-clamp-2" title={run.countsLabel}>
          {run.countsLabel}
        </Text>
        {live && <Progress value={percent} aria-label={`Avance: ${title}`} className="h-1.5" />}
        <div className="flex items-center justify-end gap-2">
          <Button size="xs" variant="outline" asChild>
            <Link href={rumboBulkRunHref(run.id)} onClick={onNavigate}>
              Ver
            </Link>
          </Button>
        </div>
      </div>
    </li>
  );
}
