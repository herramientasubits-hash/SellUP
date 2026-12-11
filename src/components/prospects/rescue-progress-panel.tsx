'use client';

/**
 * Dueña 10-12 — «no hay forma de ver cómo va el rescate con IA»: su panel, igual al de
 * Rumbo (mismo `ChatPanel`, misma espera de la IA, minimizar al Centro de procesos).
 * Mientras trabaja muestra cuántas lleva, qué pasó con cada una y por persona; al
 * terminar, el resumen. Cerrar mientras trabaja es minimizar: el rescate sigue.
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, CheckCircle2, Sparkles } from '@/icons';
import { ChatPanel } from '@/components/chat';
import { AiAnalyzingState } from '@/components/ai/ai-analyzing-state';
import { StatusBadge, type StatusType } from '@/components/data-display/status-badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Text } from '@/components/typography';
import { cn } from '@/lib/utils';
import { PROSPECTOS_DISCARDED_TAB_ROUTE } from '@/config/navigation';
import { formatInAppZone } from '@/lib/format-date';
import { AGENT_RUNS_PROCESS_CENTER_OPEN_EVENT } from '@/components/prospect-batches/agent-runs-tray/agent-runs-tray';
import {
  RESCUE_OUTCOMES,
  RESCUE_OUTCOME_HINTS,
  RESCUE_OUTCOME_LABELS,
  type RescueOutcome,
  type RescueProgressView,
} from '@/modules/prospect-discards/rescue-progress';
import {
  RESCUE_PANEL_OPEN_EVENT,
  clearRescueRun,
  requestOpenRescuePanel,
  useRescueProgress,
  useRescueRun,
  type RescueRun,
} from '@/modules/prospect-discards/rescue-run-client';

const OUTCOME_STATUS: Readonly<Record<RescueOutcome, StatusType>> = {
  to_review: 'completed',
  banked: 'info',
  duplicate: 'neutral',
  discarded: 'inactive',
  unchanged: 'neutral',
};


function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('es')} ${n === 1 ? one : many}`;
}

function elapsedLabel(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function timeLabel(iso: string): string {
  return formatInAppZone(iso, { hour: '2-digit', minute: '2-digit' });
}

/** Lo que dice el titular de la espera. */
function runningTitle(view: RescueProgressView | null): string {
  if (!view) return 'Empezando';
  if (view.reviewing > 0) return `Revisando ${plural(view.reviewing, 'empresa', 'empresas')}`;
  return view.processed > 0 ? 'Pasando a la siguiente búsqueda' : 'Preparando la revisión';
}

function OutcomeGrid({ view }: { view: RescueProgressView }) {
  return (
    <dl className="grid grid-cols-2 gap-2" aria-label="Qué pasó con las revisadas">
      {RESCUE_OUTCOMES.filter((key) => key !== 'unchanged' || view.outcomes.unchanged > 0).map((key) => (
        <div key={key} className="rounded-xl border border-border/60 bg-surface-subtle px-3 py-2.5" title={RESCUE_OUTCOME_HINTS[key]}>
          <Text as="dt" size="xs" tone="secondary">
            {RESCUE_OUTCOME_LABELS[key]}
          </Text>
          <Text as="dd" size="lg" weight="semibold" tabular className={cn(key === 'to_review' && view.outcomes[key] > 0 && 'text-success')}>
            {view.outcomes[key].toLocaleString('es')}
          </Text>
        </div>
      ))}
      <div className="rounded-xl border border-border/60 bg-surface-subtle px-3 py-2.5" title="Esperan que la IA las revise.">
        <Text as="dt" size="xs" tone="secondary">
          Por revisar todavía
        </Text>
        <Text as="dd" size="lg" weight="semibold" tabular>
          {view.pending.toLocaleString('es')}
        </Text>
      </div>
    </dl>
  );
}

function PeopleList({ view }: { view: RescueProgressView }) {
  const people = view.people.filter((p) => p.pending > 0 || RESCUE_OUTCOMES.some((k) => p.outcomes[k] > 0));
  if (people.length === 0) return null;
  return (
    <section aria-labelledby="rescue-people" className="space-y-2">
      <Text as="h3" id="rescue-people" size="sm" weight="semibold">
        Por persona
      </Text>
      <ul className="divide-y divide-border/60 rounded-xl border border-border/60">
        {people.map((person) => {
          const reviewed = RESCUE_OUTCOMES.reduce((sum, k) => sum + person.outcomes[k], 0);
          const total = reviewed + person.pending;
          return (
            <li key={person.name} className="space-y-1.5 px-3 py-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <Text size="sm" weight="medium" truncate title={person.name}>
                  {person.name}
                </Text>
                <Text size="xs" tone="secondary" tabular className="shrink-0">
                  {reviewed} de {total}
                </Text>
              </div>
              <Progress value={total === 0 ? 0 : Math.round((reviewed / total) * 100)} aria-label={`Avance de ${person.name}`} className="h-1" />
              <Text size="xs" tone="secondary">
                {[
                  person.outcomes.to_review > 0 && `${person.outcomes.to_review} a Por revisar`,
                  person.outcomes.banked > 0 && `${person.outcomes.banked} al banco`,
                  person.outcomes.duplicate > 0 && `${person.outcomes.duplicate} ya existían`,
                  person.outcomes.discarded > 0 && `${person.outcomes.discarded} siguen descartadas`,
                  person.pending > 0 && `${person.pending} por revisar`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function RecentList({ view }: { view: RescueProgressView }) {
  if (view.recent.length === 0) return null;
  return (
    <section aria-labelledby="rescue-recent" className="space-y-2">
      <Text as="h3" id="rescue-recent" size="sm" weight="semibold">
        Lo último que revisó
      </Text>
      <ul className="space-y-1.5">
        {view.recent.map((item) => (
          <li key={`${item.decidedAt}:${item.name}`} className="flex items-center gap-2 rounded-xl px-1 py-1">
            <div className="min-w-0 flex-1">
              <Text size="sm" truncate title={item.name}>
                {item.name}
              </Text>
              <Text size="xs" tone="secondary" truncate>
                {item.person} · {timeLabel(item.decidedAt)}
              </Text>
            </div>
            <StatusBadge status={OUTCOME_STATUS[item.outcome]} label={RESCUE_OUTCOME_LABELS[item.outcome]} className="shrink-0" />
          </li>
        ))}
      </ul>
    </section>
  );
}

function FinishedSummary({ view, onSeeDiscards }: { view: RescueProgressView; onSeeDiscards: () => void }) {
  return (
    <div className="flex items-start gap-3 rounded-xl border border-border/60 bg-surface-subtle p-4">
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-success/15 text-success">
        <CheckCircle2 className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <Text weight="semibold">Terminó el rescate</Text>
        <Text size="sm" tone="secondary">
          {view.processed === 0
            ? 'No hubo empresas que la IA pudiera revisar esta vez.'
            : `Revisó ${plural(view.processed, 'empresa', 'empresas')}: ${plural(view.outcomes.to_review, 'volvió', 'volvieron')} a Por revisar de quien hizo la búsqueda.`}
          {view.pending > 0 && ` Quedan ${plural(view.pending, 'empresa', 'empresas')} por revisar: vuelve a lanzar el rescate para seguir.`}
        </Text>
        {view.pending > 0 && (
          <Button size="sm" variant="outline" className="mt-2" onClick={onSeeDiscards}>
            Ir a Descartadas
          </Button>
        )}
      </div>
    </div>
  );
}

export interface RescueProgressPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function RescueProgressPanel({ open, onOpenChange }: RescueProgressPanelProps) {
  const router = useRouter();
  const run = useRescueRun();
  const view = useRescueProgress(run);
  const working = run !== null && !(view?.finished ?? false);

  const [elapsed, setElapsed] = React.useState(0);
  const startedAtMs = run?.startedAtMs ?? null;
  const ticking = open && working && startedAtMs !== null;
  React.useEffect(() => {
    if (!ticking || startedAtMs === null) return undefined;
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [ticking, startedAtMs]);

  // Minimizar: el rescate sigue y queda a la vista en el Centro de procesos.
  const minimize = () => {
    onOpenChange(false);
    window.dispatchEvent(new Event(AGENT_RUNS_PROCESS_CENTER_OPEN_EVENT));
  };

  return (
    <ChatPanel
      open={open}
      onOpenChange={(next) => (!next && working ? minimize() : onOpenChange(next))}
      subtitle="Rescate con IA · descartadas"
      markMotion={working ? 'thinking' : 'breathing'}
      onMinimize={working ? minimize : undefined}
    >
      <div className="flex h-full min-h-0 flex-1 flex-col" data-testid="rescue-progress-panel">
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-5">
          {!run ? (
            <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
              <span className="grid size-12 place-items-center rounded-2xl bg-primary/10 text-primary">
                <Sparkles className="size-6" aria-hidden />
              </span>
              <Text weight="semibold">No hay un rescate en curso</Text>
              <Text size="sm" tone="secondary">
                Lánzalo con «Rescatar con IA» en Descartadas.
              </Text>
            </div>
          ) : working ? (
            <AiAnalyzingState
              title={runningTitle(view)}
              progress={view?.percent ?? 2}
              detail={view ? `${view.processed.toLocaleString('es')} de ${(view.processed + view.pending).toLocaleString('es')} revisadas` : 'Leyendo las descartadas'}
              caption={`Rescatando descartadas${elapsed > 0 ? ` · ${elapsedLabel(elapsed)}` : ''}`}
              className="min-h-[260px]"
            />
          ) : (
            view && <FinishedSummary view={view} onSeeDiscards={() => { onOpenChange(false); router.push(PROSPECTOS_DISCARDED_TAB_ROUTE); }} />
          )}
          {view && <OutcomeGrid view={view} />}
          {view && <PeopleList view={view} />}
          {view && <RecentList view={view} />}
        </div>
        <div className="shrink-0 border-t border-border/60 px-4 py-3">
          {working ? (
            <Text size="xs" tone="secondary" className="text-center leading-relaxed">
              Puedes minimizar o cerrar este panel: sigue trabajando y lo ves en el Centro de procesos, arriba a la derecha.
            </Text>
          ) : (
            run && (
              <div className="flex justify-end">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    clearRescueRun();
                    onOpenChange(false);
                  }}
                >
                  Cerrar el rescate
                </Button>
              </div>
            )
          )}
        </div>
      </div>
    </ChatPanel>
  );
}

/** El panel del rescate, abrible desde cualquier pantalla (vive junto al Centro de procesos). */
export function RescueProgressGlobalHost() {
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(RESCUE_PANEL_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(RESCUE_PANEL_OPEN_EVENT, onOpen);
  }, []);
  return <RescueProgressPanel open={open} onOpenChange={setOpen} />;
}

/** El rescate como fila del Centro de procesos (igual que una preparación de Rumbo). */
export function RescueRunRow({ run, view, onNavigate }: { run: RescueRun; view: RescueProgressView | null; onNavigate: () => void }) {
  const working = !(view?.finished ?? false);
  const title = 'Rescate con IA · descartadas';
  const meta = working
    ? view
      ? `${view.processed} de ${view.processed + view.pending} revisadas · ${view.outcomes.to_review} a Por revisar`
      : `Revisando ${plural(run.companies, 'empresa', 'empresas')}…`
    : view
      ? `${plural(view.processed, 'revisada', 'revisadas')} · ${view.outcomes.to_review} a Por revisar${view.pending > 0 ? ` · quedan ${view.pending}` : ''}`
      : 'Terminó';
  const Icon = working ? Sparkles : view && view.processed === 0 && view.pending > 0 ? AlertCircle : CheckCircle2;
  const percent = view?.percent ?? 2;
  return (
    <li className="flex items-start gap-3 border-b border-border/60 px-4 py-3 last:border-b-0" data-testid="rescue-run-row">
      <span className={cn('mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg', working ? 'bg-primary/10 text-primary' : 'bg-success/15 text-success')}>
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <Text size="sm" weight="medium" className="line-clamp-2 break-words" title={title}>
          {title}
        </Text>
        {working ? (
          <>
            <div className="flex items-baseline justify-between gap-2">
              <Text size="xs" tone="secondary" truncate title={meta}>
                {meta}
              </Text>
              <Text size="xs" weight="medium" tabular className="shrink-0">
                {percent}%
              </Text>
            </div>
            <Progress value={percent} aria-label={`Avance: ${title}`} className="h-1.5" />
          </>
        ) : (
          <Text size="xs" tone="secondary" className="line-clamp-2" title={meta}>
            {meta}
          </Text>
        )}
      </div>
      <Button
        size="sm"
        variant="outline"
        className="shrink-0 self-center"
        aria-label={`${working ? 'Abrir' : 'Ver'} ${title}`}
        onClick={() => {
          onNavigate();
          requestOpenRescuePanel();
        }}
      >
        {working ? 'Abrir' : 'Ver'}
      </Button>
    </li>
  );
}
