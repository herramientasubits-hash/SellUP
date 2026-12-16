'use client';

/**
 * Las búsquedas del Agente IA en curso (AGENT1-PARALLEL-RUNS-TRAY-1): el Centro
 * de procesos de la cabecera, el sondeo de su avance y la fila que también usa la
 * página «Búsquedas».
 */

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, CheckCircle2, ChevronDown, Queue } from '@/icons';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Progress } from '@/components/ui/progress';
import { Text } from '@/components/typography';
import { UploadProgress } from '@/components/upload/UploadProgress';
import { cn } from '@/lib/utils';
import {
  RUN_PROGRESS_FALLBACK_LABEL,
  nextRunProgressPercent,
  type RunProgressStage,
} from '@/modules/prospect-batches/chat-wizard-execution/run-progress';
import type { AgentRun } from '@/modules/prospect-batches/agent-runs/agent-runs-store';
import {
  fetchAgentRunsStatus,
  getAgentRunsStore,
  useAgentRuns,
} from '@/modules/prospect-batches/agent-runs/agent-runs-client';
import { WizardApolloContinuationPanel } from '@/components/prospect-batches/chat-wizard/wizard-apollo-continuation-panel';
import {
  agentRunsFallbackHref,
  requestOpenAgentRunsInChat,
} from '@/modules/prospect-batches/agent-runs/agent-chat-events';
import {
  AGENT_RUNS_TRAY_COPY,
  agentRunProcessState,
  describeAgentRun,
  isDetachedRunFinished,
  processCenterSummary,
  processRowAction,
  type ProcessState,
} from './agent-runs-tray-copy';
import { openAgentRun } from './agent-run-opener';
import { useRefreshOnFinishedRuns } from './finished-runs';
import { FirstContactRunRow, useFirstContactLiveStages } from '@/components/first-call/first-contact-run-rows';
import { FirstContactGlobalPanelHost } from '@/components/first-call/first-contact-global-panel-host';
import { RescueProgressGlobalHost, RescueRunRow } from '@/components/prospects/rescue-progress-panel';
import { clearRescueRun, useRescueProgress, useRescueProgressDriver, useRescueRun } from '@/modules/prospect-discards/rescue-run-client';
import { getFirstContactRunsStore, useFirstContactRuns } from '@/modules/speech/first-contact-runs-client';
import { ContactSearchRunRow, useContactSearchTicker } from '@/components/contact-enrichment/contact-search-run-rows';
import {
  CONTACT_SEARCH_REVIEW_HREF,
  getContactSearchRunsStore,
  useContactSearchRuns,
} from '@/modules/contact-enrichment/contact-search-runs-client';
import { HEADER_ICON_BUTTON } from '@/components/layout/header-icon';
import {
  BulkSearchErrorRow,
  BulkSearchRow,
  useBulkSearches,
} from '@/components/prospect-batches/bulk-search/bulk-search-rows';
import { bulkDisplayState } from '@/modules/prospect-batches/bulk-search/bulk-search-display';
import { useRumboBulkDriver } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-client';
import { buildRumboBulkGroupView } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-view';
import { RumboBulkProcessRow } from '@/components/prospect-batches/rumbo-bulk/rumbo-bulk-process-row';
import {
  agentRunProcessItem,
  bulkSearchProcessItem,
  contactSearchProcessItem,
  firstContactProcessItem,
  sortProcessCenterItems,
} from './process-center-items';

/** Cada cuánto se pregunta por la etapa de las corridas en curso. */
const POLL_MS = 2_000;

type LiveProgress = { stage: RunProgressStage | null; label: string; percent: number };

export function useLiveProgress(runs: readonly AgentRun[]): Record<string, LiveProgress> {
  const [live, setLive] = React.useState<Record<string, LiveProgress>>({});
  const activeIds = runs.filter((run) => run.status === 'running').map((run) => run.clientRequestId);
  const key = activeIds.join(',');

  React.useEffect(() => {
    if (key.length === 0) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ids = key.split(',');

    const tick = async () => {
      // AGENT1-AUDIT-WS2 § 8 — las desligadas que ya no pueden estar corriendo
      // (más de 10 min) se cierran, haya red o no: antes ocupaban un lugar para siempre.
      getAgentRunsStore()?.expireStaleDetached();
      try {
        const statuses = await fetchAgentRunsStatus(ids);
        if (cancelled) return;
        setLive((previous) => {
          const next = { ...previous };
          for (const status of statuses) {
            const before = previous[status.clientRequestId];
            const stage = status.progress?.stage ?? null;
            next[status.clientRequestId] = {
              stage,
              label: status.progress?.label ?? before?.label ?? RUN_PROGRESS_FALLBACK_LABEL,
              percent: nextRunProgressPercent(before?.percent ?? 5, stage),
            };
          }
          return next;
        });
        // Corridas lanzadas en una carga anterior de la página: su respuesta ya
        // no llega aquí, así que se cierran cuando su lote deja de generar.
        const store = getAgentRunsStore();
        for (const status of statuses) {
          const run = runs.find((r) => r.clientRequestId === status.clientRequestId);
          if (run?.detached && isDetachedRunFinished(status)) {
            store?.settleDetached(status.clientRequestId, {
              status: status.batch?.status === 'failed' ? 'failed' : 'succeeded',
              batchId: status.batch?.id ?? null,
            });
          }
        }
      } catch {
        // Sin red un momento: se reintenta en el siguiente ciclo.
      }
      if (!cancelled) timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // `runs` se lee dentro sólo para cerrar las desligadas; la clave manda.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return live;
}

export function RunRow({ run, live }: { run: AgentRun; live: LiveProgress | undefined }) {
  const view = describeAgentRun(run, live?.label ?? null);
  const percent = run.status === 'running' ? (live?.percent ?? 5) : run.status === 'queued' ? 0 : 100;
  const store = getAgentRunsStore();

  return (
    <li className="flex flex-col gap-2 border-b border-border px-4 py-3 last:border-b-0">
      <UploadProgress
        value={percent}
        status={view.progressStatus}
        label={run.title}
        description={view.description}
        error={view.error}
        showValue={run.status === 'running'}
      />
      {(view.showLink || view.dismissible) && (
        <div className="flex items-center justify-end gap-2">
          {view.showLink && run.redirectPath && (
            <Button asChild size="sm" variant="outline">
              <Link href={run.redirectPath}>{AGENT_RUNS_TRAY_COPY.openBatch}</Link>
            </Button>
          )}
          {view.dismissible && (
            <Button size="sm" variant="ghost" onClick={() => store?.dismiss(run.clientRequestId)}>
              {AGENT_RUNS_TRAY_COPY.dismiss}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/** La baldosa dice el estado sin leer: con color si corre, verde si acabó, rojo si falló, gris si espera. */
const TILE_TONE: Record<ProcessState, string> = {
  running: 'bg-primary/10 text-primary',
  waiting: 'bg-surface-muted text-text-muted',
  done: 'bg-success/15 text-success',
  failed: 'bg-destructive/10 text-destructive',
};

const TILE_ICON: Record<ProcessState, React.ComponentType<{ className?: string }>> = {
  running: Queue,
  waiting: Queue,
  done: CheckCircle2,
  failed: AlertCircle,
};

function ProcessRow({
  run,
  live,
  onOpen,
  onOpenBatch,
}: {
  run: AgentRun;
  live: LiveProgress | undefined;
  onOpen: (clientRequestId: string) => void;
  onOpenBatch: (href: string) => void;
}) {
  const state = agentRunProcessState(run);
  const view = describeAgentRun(run, live?.label ?? null);
  const meta = view.error ?? view.description;
  const percent = live?.percent ?? 5;
  const Icon = TILE_ICON[state];
  const action = processRowAction(run);
  const actionLabel = AGENT_RUNS_TRAY_COPY[action.kind === 'batch' ? 'openBatch' : state === 'running' || state === 'waiting' ? 'openRun' : 'viewRun'];

  return (
    <li className="flex items-start gap-3 border-b border-border/60 px-4 py-3 last:border-b-0">
      <span className={cn('mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg', TILE_TONE[state])}>
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        {/* Spec 08-12: hasta 2 líneas en vez de cortar con «…»; el texto completo sigue en `title`. */}
        <Text size="sm" weight="medium" className="line-clamp-2 break-words" title={run.title}>
          {run.title}
        </Text>
        {state === 'running' ? (
          // El detalle a la izquierda, el porcentaje a la derecha y el avance
          // debajo. El color de marca queda sólo aquí: significa progreso.
          <>
            <div className="flex items-baseline justify-between gap-2">
              <Text size="xs" tone="secondary" truncate title={meta}>
                {meta}
              </Text>
              <Text size="xs" weight="medium" tabular className="shrink-0">
                {Math.round(percent)}%
              </Text>
            </div>
            <Progress value={percent} aria-label={AGENT_RUNS_TRAY_COPY.progressOf(run.title)} className="h-1.5" />
          </>
        ) : (
          <Text size="xs" tone={state === 'failed' ? 'negative' : 'secondary'} className="line-clamp-2" title={meta}>
            {meta}
          </Text>
        )}
      </div>
      {/* La acción tiene columna propia: el título puede pasar a dos líneas sin moverla.
          Terminada con lote ⇒ va DIRECTO al lote (dueña 06-10: sin pasar por el chat).
          En curso, en espera o fallida sin lote ⇒ abre la corrida en el drawer del chat. */}
      <Button
        size="sm"
        variant="outline"
        className="shrink-0 self-center"
        aria-label={`${actionLabel} ${run.title}`}
        onClick={() => (action.kind === 'batch' ? onOpenBatch(action.href) : onOpen(run.clientRequestId))}
      >
        {actionLabel}
      </Button>
    </li>
  );
}

/** Evento para que el chat («Minimizar») abra el Centro de procesos. */
export const AGENT_RUNS_PROCESS_CENTER_OPEN_EVENT = 'sellup:agent-runs:open-process-center';

/**
 * AgentRunsProcessCenter — el Centro de procesos de la cabecera (port de Thema
 * `app-shell/ProcessCenter`): las búsquedas del Agente IA que siguen trabajando
 * aunque se cierre el chat o se cambie de pantalla, con su avance, y las que ya
 * terminaron. Sustituye a la bandeja flotante (AGENT1-PARALLEL-RUNS-TRAY-1).
 *
 * Vive en la cabecera del shell, no en el chat: cerrar el asistente no pierde la
 * corrida. El botón lleva un punto mientras algo corre, para saberlo sin abrirlo.
 * El contenido se queda montado con el popover cerrado (`keepMounted`): la
 * continuación de una corrida a medias se CONDUCE aunque no se vea.
 */
export function AgentRunsProcessCenter({ className }: { className?: string }) {
  const runs = useAgentRuns();
  const live = useLiveProgress(runs);
  // Las preparaciones del Agente 3 también viven aquí (dueña 18-10).
  const firstContactRuns = useFirstContactRuns();
  // Y las búsquedas de contactos con Rumbo (dueña 20-10).
  const contactSearchRuns = useContactSearchRuns();
  // Y el rescate con IA de descartadas (dueña 10-12). Su avance lo pregunta este centro.
  const rescueRun = useRescueRun();
  useRescueProgressDriver(rescueRun);
  const rescueView = useRescueProgress(rescueRun);
  const rescueWorking = rescueRun !== null && !(rescueView?.finished ?? false);
  const [open, setOpen] = React.useState(false);
  const [isCollapsed, setIsCollapsed] = React.useState(false);
  const [continuationActive, setContinuationActive] = React.useState(false);
  // GROWTH-BULK-SEARCH-1 — la búsqueda masiva de Growth: sus rondas las conduce
  // este centro mientras SellUp esté abierto (el hook vive aquí, siempre montado).
  const bulk = useBulkSearches();
  const bulkSearchActive = bulk.active;
  const bulkSearchVisible = bulk.visible.length > 0;
  // Propuesta 15-12 — Rumbo «por lotes»: este centro conduce los lotes en curso de quien
  // los lanzó (2 empresas a la vez) mientras SellUp esté abierto.
  const rumboBulkGroups = useRumboBulkDriver();
  const rumboBulk = React.useMemo(
    () => ({
      runs: rumboBulkGroups
        .map((group) => buildRumboBulkGroupView(null, group))
        .filter((view): view is NonNullable<typeof view> => view !== null),
    }),
    [rumboBulkGroups],
  );
  // El avance en vivo del Agente 3 y el cierre de búsquedas de contactos desligadas.
  const firstContactStages = useFirstContactLiveStages(firstContactRuns);
  useContactSearchTicker(contactSearchRuns);

  React.useEffect(() => {
    const openCenter = () => {
      setIsCollapsed(false);
      setOpen(true);
    };
    window.addEventListener(AGENT_RUNS_PROCESS_CENTER_OPEN_EVENT, openCenter);
    return () => window.removeEventListener(AGENT_RUNS_PROCESS_CENTER_OPEN_EVENT, openCenter);
  }, []);

  // Una corrida que termina EN PAUSA hace que la continuación vuelva a preguntar.
  const pausedRunSignal = runs.filter((run) => run.continuationPending).length;

  const counts: Record<ProcessState, number> = { running: 0, waiting: 0, done: 0, failed: 0 };
  for (const run of runs) counts[agentRunProcessState(run)] += 1;
  // La corrida a medias también es trabajo en curso.
  if (continuationActive) counts.running += 1;
  if (bulkSearchActive) counts.running += 1;
  for (const run of rumboBulk.runs) counts[run.status === 'running' ? 'running' : run.counts.failed > 0 ? 'failed' : 'done'] += 1;
  for (const run of firstContactRuns) counts[run.status === 'running' ? 'running' : run.status === 'succeeded' ? 'done' : 'failed'] += 1;
  for (const run of contactSearchRuns) counts[run.status === 'running' ? 'running' : run.status === 'succeeded' ? 'done' : 'failed'] += 1;
  if (rescueRun) counts[rescueWorking ? 'running' : 'done'] += 1;
  const running = counts.running;
  const finished = counts.done + counts.failed;
  const isEmpty =
    runs.length === 0 && firstContactRuns.length === 0 && contactSearchRuns.length === 0 && !continuationActive && !bulkSearchVisible && !rescueRun && rumboBulk.runs.length === 0;
  const summary = processCenterSummary(counts);
  const store = getAgentRunsStore();
  const router = useRouter();
  // Terminó una búsqueda (aunque el asistente esté minimizado): se recarga para verla.
  const refreshScreen = React.useCallback(() => router.refresh(), [router]);
  useRefreshOnFinishedRuns(runs, refreshScreen);
  // Igual con las búsquedas de contactos: «Por revisar» muestra lo nuevo sin recargar a mano.
  const contactSearchStates = React.useMemo(
    () => contactSearchRuns.map((run) => ({ clientRequestId: run.id, status: run.status })),
    [contactSearchRuns],
  );
  useRefreshOnFinishedRuns(contactSearchStates, refreshScreen);
  const close = () => setOpen(false);
  const openRun = (clientRequestId: string) => {
    close();
    openAgentRun(clientRequestId, (href) => router.push(href));
  };
  const openBatch = (href: string) => {
    close();
    router.push(href);
  };
  // AGENT1-RUNS-INSIDE-CHAT-1 — «Historial» abre el CHAT en su pestaña «Búsquedas»
  // (en curso + últimos 7 días). Si esta pantalla no tiene el asistente, lleva a
  // Empresas y el cajón se abre ahí en esa pestaña.
  const openContactSearchReview = () => {
    close();
    router.push(CONTACT_SEARCH_REVIEW_HREF);
  };
  // Spec 08-12 — UNA lista por fecha: lo que no termina arriba (por inicio) y lo terminado
  // por fecha de cierre, sin importar el tipo. Se ordena el DOM de verdad (teclado y lector
  // de pantalla leen lo que se ve). La continuación de Apollo va aparte, siempre de primera.
  const orderedItems = sortProcessCenterItems([
    ...firstContactRuns.map((run) => ({ ...firstContactProcessItem(run), firstContact: run })),
    ...contactSearchRuns.map((run) => ({ ...contactSearchProcessItem(run), contactSearch: run })),
    ...bulk.visible.map((search) => ({ ...bulkSearchProcessItem(search), bulkSearch: search })),
    ...runs.map((run) => ({ ...agentRunProcessItem(run), agentRun: run })),
  ]);
  const openHistory = () => {
    close();
    if (!requestOpenAgentRunsInChat()) router.push(agentRunsFallbackHref());
  };

  return (
    <>
    {/* «Abrir» una preparación del Agente 3 en curso abre su panel aquí mismo. */}
    <FirstContactGlobalPanelHost />
    <RescueProgressGlobalHost />
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            title={AGENT_RUNS_TRAY_COPY.processCenter}
            aria-label={
              running > 0
                ? `${AGENT_RUNS_TRAY_COPY.processCenter}, ${AGENT_RUNS_TRAY_COPY.running(running)}`
                : AGENT_RUNS_TRAY_COPY.processCenter
            }
            data-testid="shell-processes"
            className={cn(
              HEADER_ICON_BUTTON,
              className,
            )}
          >
            <Queue className="size-4" />
            {running > 0 && (
              <span
                aria-hidden
                data-slot="process-running-dot"
                className="absolute right-1.5 top-1.5 size-2 rounded-full border-2 border-background bg-primary animate-su-pulse"
              />
            )}
          </button>
        }
      />
      <PopoverContent
        keepMounted
        align="end"
        sideOffset={8}
        aria-label={AGENT_RUNS_TRAY_COPY.processCenter}
        className="flex w-[min(420px,calc(100vw-1rem))] flex-col overflow-hidden p-0"
      >
        {/* Plegar anima la altura (Collapsible). `keepMounted`: la continuación
            se CONDUCE aunque el centro esté plegado o cerrado, así que la lista
            se oculta y no se desmonta. */}
        <Collapsible
          open={!isCollapsed}
          onOpenChange={(open) => setIsCollapsed(!open)}
          className="flex min-h-0 flex-col"
        >
          <div className="flex items-center gap-3 px-4 py-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-muted text-muted-foreground">
              <Queue className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <Text weight="semibold" className="leading-tight">
                {AGENT_RUNS_TRAY_COPY.processCenter}
              </Text>
              {/* Sin truncar: con algo terminado y algo fallido el resumen pasa a dos líneas antes que cortarse. */}
              <Text size="sm" tone="secondary" aria-live="polite" className="leading-snug">
                {summary}
              </Text>
            </div>
            <CollapsibleTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={isCollapsed ? AGENT_RUNS_TRAY_COPY.expand : AGENT_RUNS_TRAY_COPY.collapse}
                  title={isCollapsed ? AGENT_RUNS_TRAY_COPY.expand : AGENT_RUNS_TRAY_COPY.collapse}
                />
              }
            >
              <ChevronDown
                className={cn('size-4 transition-transform duration-200 ease-out', !isCollapsed && 'rotate-180')}
              />
            </CollapsibleTrigger>
          </div>

          <CollapsibleContent keepMounted>
            {isEmpty && (
              <div className="flex flex-col items-center gap-1 border-t border-dashed border-border/70 px-6 py-8 text-center">
                <span className="mb-2 grid size-12 place-items-center rounded-2xl bg-primary/10 text-primary">
                  <Queue className="size-6" />
                </span>
                <Text weight="semibold">{AGENT_RUNS_TRAY_COPY.emptyTitle}</Text>
                <Text size="sm" tone="secondary">
                  {AGENT_RUNS_TRAY_COPY.emptyHint}
                </Text>
              </div>
            )}

            <ul
              className="max-h-[min(360px,55vh)] overflow-y-auto border-t border-border/60"
              hidden={isEmpty}
              data-testid="process-center-list"
            >
              <WizardApolloContinuationPanel
                variant="tray"
                pausedRunSignal={pausedRunSignal}
                onActiveChange={setContinuationActive}
              />
              {rescueRun && <RescueRunRow run={rescueRun} view={rescueView} onNavigate={close} />}
              {rumboBulk.runs.map((run) => (
                <RumboBulkProcessRow key={`rumbo-bulk:${run.id}`} run={run} onNavigate={close} />
              ))}
              {orderedItems.map((item) => {
                if ('firstContact' in item) {
                  return (
                    <FirstContactRunRow
                      key={`first-contact:${item.id}`}
                      run={item.firstContact}
                      stage={firstContactStages[item.id] ?? null}
                      onNavigate={close}
                    />
                  );
                }
                if ('contactSearch' in item) {
                  return <ContactSearchRunRow key={`contact-search:${item.id}`} run={item.contactSearch} onView={openContactSearchReview} />;
                }
                if ('bulkSearch' in item) {
                  return (
                    <BulkSearchRow
                      key={`bulk-search:${item.id}`}
                      search={item.bulkSearch}
                      state={bulkDisplayState(item.bulkSearch, bulk.now, bulk.driving.has(item.id))}
                      onControl={(action) => void bulk.control(item.id, action)}
                      onNavigate={close}
                    />
                  );
                }
                return (
                  <ProcessRow
                    key={`agent-run:${item.id}`}
                    run={item.agentRun}
                    live={live[item.id]}
                    onOpen={openRun}
                    onOpenBatch={openBatch}
                  />
                );
              })}
              {bulk.error && <BulkSearchErrorRow error={bulk.error} />}
            </ul>

            <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-surface-subtle px-4 py-2">
              {/* Sólo mientras algo corre, y puede pasar a dos líneas: con «Limpiar»
                  al lado no cabe en una y cortado no se entiende. */}
              <Text size="xs" tone="muted" className="min-w-0 leading-snug">
                {running > 0 ? AGENT_RUNS_TRAY_COPY.keepRunning : ''}
              </Text>
              <div className="-mr-2 flex shrink-0 items-center gap-1">
                {finished > 0 && (
                  <Button variant="ghost" size="sm" title={AGENT_RUNS_TRAY_COPY.closeAll} onClick={() => {
                      store?.dismissFinished();
                      getFirstContactRunsStore()?.dismissFinished();
                      getContactSearchRunsStore()?.dismissFinished();
                      if (rescueRun && !rescueWorking) clearRescueRun();
                    }}>
                    {AGENT_RUNS_TRAY_COPY.clearFinished}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  title={AGENT_RUNS_TRAY_COPY.openPage}
                  onClick={openHistory}
                  data-testid="shell-processes-history"
                >
                  {AGENT_RUNS_TRAY_COPY.history}
                </Button>
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </PopoverContent>
    </Popover>
    </>
  );
}
