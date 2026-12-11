'use client';

import { useMemo, useState, useTransition } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable, DataTableColumnHeader } from '@/components/data-table';
import { StatusBadge, type StatusType } from '@/components/data-display/status-badge';
import { MetricStrip } from '@/components/shared/metric-strip';
import { PageHeader } from '@/components/shared/page-header';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FlaskConical, PhoneCall } from '@/icons';
import { formatAppDateTime } from '@/lib/format-date';
import type { LlamatonMode, LlamatonShadowActionResult } from '@/modules/llamaton/actions';
import type { LlamatonRealRun } from '@/modules/llamaton/llamaton-history';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LlamatonRealRuns } from './llamaton-real-runs';
import type { LlamatonShadowPlanRow, LlamatonShadowReport } from '@/modules/llamaton/llamaton-shadow.server';
import { LLAMATON_NOTICE_LABELS, LLAMATON_OUTCOME_LABELS, type LlamatonOutcome } from '@/modules/llamaton/llamaton-plan';
import {
  describeAccountAction,
  describeContacts,
  describeFailure,
  describeMissingFields,
  describeOwnerAction,
  describeRestore,
} from '@/modules/llamaton/llamaton-report-text';

const OUTCOME_STATUS: Record<LlamatonOutcome, StatusType> = {
  ready: 'active',
  pending_user: 'warning',
  no_owner: 'neutral',
};

type OkReport = Extract<LlamatonShadowReport, { status: 'ok' }>;

interface LlamatonViewProps {
  runShadow: () => Promise<LlamatonShadowActionResult>;
  mode: LlamatonMode;
  runs: LlamatonRealRun[];
}

function onOff(on: boolean): string {
  return on ? 'encendido' : 'apagado';
}

function ModeAlert({ mode }: { mode: LlamatonMode }) {
  return (
    <Alert variant={mode.enabled ? 'info' : 'warning'}>
      <AlertTitle>{mode.enabled ? 'Modo real encendido: corre cada día a las 8:00' : 'Modo real apagado: sólo existe el ensayo'}</AlertTitle>
      <AlertDescription>
        Búsqueda de 1 contacto: {onOff(mode.contactSearch)} · Estado en HubSpot: {onOff(mode.hubspotStatus)}
        {mode.statusValuesDefined ? '' : ' (faltan definir «Enriquecido parcial» y «Completa»)'} · Datos en HubSpot: {onOff(mode.hubspotData)}.
      </AlertDescription>
    </Alert>
  );
}

export function LlamatonView({ runShadow, mode, runs }: LlamatonViewProps) {
  const [tab, setTab] = useState<string>(runs.length > 0 ? 'runs' : 'shadow');
  const [report, setReport] = useState<OkReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const runNow = () => {
    setError(null);
    startTransition(async () => {
      const result = await runShadow();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (result.report.status === 'unavailable') {
        setError(describeFailure(result.report.failure));
        return;
      }
      setReport(result.report);
      setTab('shadow');
    });
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Llamatón"
        description="Las empresas que Growth envía desde HubSpot con «Envío SellUp». El ensayo muestra qué haría SellUp con cada una, sin cambiar nada en SellUp ni en HubSpot."
        actions={
          <Button onClick={runNow} disabled={pending}>
            <FlaskConical aria-hidden />
            {pending ? 'Ensayando…' : report ? 'Ensayar de nuevo' : 'Ensayar ahora'}
          </Button>
        }
      />

      <ModeAlert mode={mode} />

      <Tabs value={tab} onValueChange={(value) => setTab(String(value))}>
        <TabsList variant="segmented" className="mb-5">
          <TabsTrigger value="runs">Corridas reales</TabsTrigger>
          <TabsTrigger value="shadow">Ensayo</TabsTrigger>
        </TabsList>
        <TabsContent value="runs">
          <LlamatonRealRuns runs={runs} />
        </TabsContent>
        <TabsContent value="shadow">
          <div className="flex flex-col gap-6">
            {error && (
              <Alert variant="destructive">
                <AlertTitle>No se pudo hacer el ensayo</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {report ? (
              <LlamatonReport report={report} />
            ) : (
              !pending && (
                <EmptyState
                  icon={PhoneCall}
                  title="Ensaya el llamatón"
                  description="Lee en HubSpot las empresas marcadas con «Envío SellUp» y muestra, para cada una, a quién llegaría, qué datos le faltan y qué avisos se mandarían. No cambia nada ni gasta créditos."
                />
              )
            )}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function LlamatonReport({ report }: { report: OkReport }) {
  const { summary } = report;
  const columns = useMemo<ColumnDef<LlamatonShadowPlanRow, unknown>[]>(
    () => [
      {
        id: 'name',
        accessorFn: (row) => `${row.name} ${row.domain ?? ''}`,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Empresa" />,
        cell: ({ row }) => (
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-medium text-foreground">{row.original.name}</span>
            <span className="truncate text-sm text-muted-foreground">{row.original.domain ?? 'Sin dominio'}</span>
          </div>
        ),
        meta: { label: 'Empresa', disableFilter: true },
      },
      {
        id: 'outcome',
        accessorFn: (row) => LLAMATON_OUTCOME_LABELS[row.outcome],
        header: ({ column }) => <DataTableColumnHeader column={column} title="Resultado" />,
        cell: ({ row }) => (
          <StatusBadge status={OUTCOME_STATUS[row.original.outcome]} label={LLAMATON_OUTCOME_LABELS[row.original.outcome]} />
        ),
        meta: { label: 'Resultado' },
      },
      {
        id: 'owner',
        accessorFn: (row) => describeOwnerAction(row),
        header: ({ column }) => <DataTableColumnHeader column={column} title="Responsable" />,
        cell: ({ getValue }) => <span className="text-sm text-foreground">{getValue<string>()}</span>,
        meta: { label: 'Responsable' },
      },
      {
        id: 'account',
        accessorFn: (row) => describeAccountAction(row),
        header: ({ column }) => <DataTableColumnHeader column={column} title="Ficha en SellUp" />,
        cell: ({ getValue }) => <span className="text-sm text-muted-foreground">{getValue<string>()}</span>,
        meta: { label: 'Ficha en SellUp' },
      },
      {
        id: 'restore',
        accessorFn: (row) => describeRestore(row) ?? 'Activa',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Antes" />,
        cell: ({ getValue }) => <span className="text-sm text-muted-foreground">{getValue<string>()}</span>,
        meta: { label: 'Antes' },
      },
      {
        id: 'missing',
        accessorFn: (row) => describeMissingFields(row),
        header: ({ column }) => <DataTableColumnHeader column={column} title="Datos que faltan" />,
        cell: ({ getValue }) => <span className="text-sm text-muted-foreground">{getValue<string>()}</span>,
        meta: { label: 'Datos que faltan', disableFilter: true },
      },
      {
        id: 'contacts',
        accessorFn: (row) => describeContacts(row),
        header: ({ column }) => <DataTableColumnHeader column={column} title="Contactos" />,
        cell: ({ getValue }) => <span className="text-sm text-muted-foreground">{getValue<string>()}</span>,
        meta: { label: 'Contactos', disableFilter: true },
      },
      {
        id: 'notices',
        accessorFn: (row) => row.notices.map((notice) => LLAMATON_NOTICE_LABELS[notice]).join(' · ') || 'Ninguno',
        header: ({ column }) => <DataTableColumnHeader column={column} title="Avisos" />,
        cell: ({ getValue }) => <span className="text-sm text-muted-foreground">{getValue<string>()}</span>,
        meta: { label: 'Avisos', disableFilter: true },
      },
    ],
    [],
  );

  return (
    <div className="flex flex-col gap-6">
      <Alert variant="info">
        <AlertTitle>Ensayo del {formatAppDateTime(report.generatedAt)} · {report.label}</AlertTitle>
        <AlertDescription>
          Es sólo un ensayo: no se creó, cambió ni avisó nada, ni en SellUp ni en HubSpot. Filtro en HubSpot: «{report.filter.propertyLabel}» = «{report.filter.valueLabel}».
          {report.truncated ? ' Había más empresas que el tope de una corrida; se muestran las primeras.' : ''}
          {report.failed.length > 0 ? ` ${report.failed.length} empresas no se pudieron revisar: ${report.failed.map((f) => f.name).join(', ')}.` : ''}
        </AlertDescription>
      </Alert>

      <MetricStrip
        aria-label="Resumen del ensayo"
        items={[
          { label: 'Empresas', value: summary.total },
          { label: 'Para vendedores', value: summary.byOutcome.ready },
          { label: 'Pendientes de usuario', value: summary.byOutcome.pending_user, hint: 'Su dueño en HubSpot aún no tiene usuario activo en SellUp.' },
          { label: 'Sin owner', value: summary.byOutcome.no_owner, hint: 'No tienen dueño en HubSpot.' },
          { label: 'Vuelven a la lista', value: summary.restored, hint: 'Estaban archivadas o con un estado (no interesada, etc.).' },
          { label: 'Búsquedas de contacto', value: summary.contactSearches, hint: 'Empresas sin ningún contacto con correo o teléfono: se buscaría 1 en Apollo, sin revelar.' },
        ]}
      />

      <DataTable
        tableId="llamaton-shadow"
        columns={columns}
        data={report.plans}
        getRowId={(row) => row.hubspotCompanyId}
        getRowLabel={(row) => row.name}
        noun="empresas"
        nounGender="f"
        fillHeight
        emptyState={
          <EmptyState
            icon={PhoneCall}
            title="No hay empresas en «Envío SellUp»"
            description="Aparecen aquí cuando Growth corre el workflow de asignación en HubSpot."
          />
        }
      />
    </div>
  );
}
