'use client';

// LLAMATON-1 — corridas reales con selector de corrida (mejora de Bryan: una sola pantalla).

import { useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable, DataTableColumnHeader } from '@/components/data-table';
import { StatusBadge, type StatusType } from '@/components/data-display/status-badge';
import { MetricStrip } from '@/components/shared/metric-strip';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PhoneCall } from '@/icons';
import { formatAppDateTime } from '@/lib/format-date';
import type { LlamatonApplyResult } from '@/modules/llamaton/llamaton-apply';
import type { LlamatonRealRun } from '@/modules/llamaton/llamaton-history';
import { LLAMATON_OUTCOME_LABELS } from '@/modules/llamaton/llamaton-plan';
import { describeApplyContact, describeApplyOwner, describeApplyStatus, describeApplyStatusTone } from '@/modules/llamaton/llamaton-report-text';
import { ENRICHMENT_FIELD_LABELS, type EnrichmentField } from '@/modules/accounts/hubspot-enrichment-request';

const TONE: Record<ReturnType<typeof describeApplyStatusTone>, StatusType> = {
  done: 'active',
  held: 'warning',
  recent: 'neutral',
  error: 'error',
};

function runLabel(run: LlamatonRealRun): string {
  return `${run.label} · ${formatAppDateTime(run.startedAt)}`;
}

export function LlamatonRealRuns({ runs }: { runs: LlamatonRealRun[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(runs[0]?.id ?? null);
  const run = runs.find((candidate) => candidate.id === selectedId) ?? runs[0] ?? null;

  const columns = useMemo<ColumnDef<LlamatonApplyResult, unknown>[]>(
    () => [
      {
        id: 'name',
        accessorFn: (row) => row.name,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Empresa" />,
        cell: ({ row }) =>
          row.original.accountId ? (
            <a className="truncate text-sm font-medium text-foreground hover:underline" href={`/accounts/${row.original.accountId}`}>
              {row.original.name}
            </a>
          ) : (
            <span className="truncate text-sm font-medium text-foreground">{row.original.name}</span>
          ),
        meta: { label: 'Empresa', disableFilter: true },
      },
      {
        id: 'status',
        accessorFn: (row) => describeApplyStatus(row),
        header: ({ column }) => <DataTableColumnHeader column={column} title="Qué pasó" />,
        cell: ({ row }) => <StatusBadge status={TONE[describeApplyStatusTone(row.original)]} label={describeApplyStatus(row.original)} />,
        meta: { label: 'Qué pasó' },
      },
      {
        id: 'outcome',
        accessorFn: (row) => LLAMATON_OUTCOME_LABELS[row.outcome],
        header: ({ column }) => <DataTableColumnHeader column={column} title="Grupo" />,
        cell: ({ getValue }) => <span className="text-sm text-muted-foreground">{getValue<string>()}</span>,
        meta: { label: 'Grupo' },
      },
      {
        id: 'owner',
        accessorFn: (row) => describeApplyOwner(row),
        header: ({ column }) => <DataTableColumnHeader column={column} title="Responsable" />,
        cell: ({ getValue }) => <span className="text-sm text-foreground">{getValue<string>()}</span>,
        meta: { label: 'Responsable' },
      },
      {
        id: 'missing',
        accessorFn: (row) =>
          row.stillMissing.length === 0
            ? 'Completa'
            : row.stillMissing.map((field) => ENRICHMENT_FIELD_LABELS[field as EnrichmentField] ?? field).join(', '),
        header: ({ column }) => <DataTableColumnHeader column={column} title="Datos que faltan" />,
        cell: ({ getValue }) => <span className="text-sm text-muted-foreground">{getValue<string>()}</span>,
        meta: { label: 'Datos que faltan', disableFilter: true },
      },
      {
        id: 'contact',
        accessorFn: (row) => describeApplyContact(row),
        header: ({ column }) => <DataTableColumnHeader column={column} title="Contacto" />,
        cell: ({ getValue }) => <span className="text-sm text-muted-foreground">{getValue<string>()}</span>,
        meta: { label: 'Contacto' },
      },
    ],
    [],
  );

  if (!run) {
    return (
      <EmptyState
        icon={PhoneCall}
        title="Todavía no hay corridas reales"
        description="Con el modo real encendido, el llamatón corre cada día a las 8:00 y cada corrida aparece aquí."
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Select value={run.id} onValueChange={(value) => setSelectedId(value)}>
          <SelectTrigger size="sm" className="min-w-64" aria-label="Corrida">
            <SelectValue>{runLabel(run)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {runs.map((candidate) => (
              <SelectItem key={candidate.id} value={candidate.id} className="text-xs">
                {runLabel(candidate)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-sm text-muted-foreground">
          {run.rounds} {run.rounds === 1 ? 'ronda' : 'rondas'}
          {run.finished ? '' : ` · faltan ${run.remaining} empresas (siguen en la próxima corrida)`}
        </span>
      </div>

      {run.error && (
        <Alert variant="destructive">
          <AlertTitle>La corrida no pudo leer HubSpot</AlertTitle>
          <AlertDescription>{run.error}</AlertDescription>
        </Alert>
      )}

      <MetricStrip
        aria-label="Resumen de la corrida"
        items={[
          { label: 'Procesadas', value: run.counts.done },
          { label: 'En espera', value: run.counts.held, hint: 'Su dueño aún no tiene usuario en SellUp o no tiene dueño en HubSpot.' },
          { label: 'Ya tomadas', value: run.counts.recent, hint: 'Un llamatón de los últimos 14 días ya las tomó.' },
          { label: 'Con error', value: run.counts.error, hint: 'Se reintentan en la próxima corrida.' },
        ]}
      />

      <DataTable
        tableId="llamaton-real"
        columns={columns}
        data={run.results}
        getRowId={(row) => row.hubspotCompanyId}
        getRowLabel={(row) => row.name}
        noun="empresas"
        nounGender="f"
        fillHeight
        emptyState={<EmptyState icon={PhoneCall} title="Esta corrida no tuvo empresas" description="No había empresas en «Envío SellUp»." />}
      />
    </div>
  );
}
