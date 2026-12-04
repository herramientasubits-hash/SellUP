'use client';

/**
 * «Resumir con IA» una llamada de HubSpot (pedido de la dueña 04-12). Sólo cuando alguien lo
 * pide: la primera vez gasta (va a «Uso de IA»); después se lee lo guardado, sin cobrar.
 */

import * as React from 'react';
import { RefreshCw } from '@/icons';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/feedback/spinner';
import { RumboIcon } from '@/components/chat/chat-mark';
import { formatInAppZone } from '@/lib/format-date';
import { fetchCallSummary } from '@/modules/hubspot-lookup/client';
import type { CallSummary, CallSummaryResult } from '@/modules/hubspot-lookup/call-summary-core';

type SummaryState = { status: 'idle' } | { status: 'loading' } | CallSummaryResult;

const FAILURE_COPY: Record<Exclude<CallSummaryResult['status'], 'ok' | 'not_generated'>, string> = {
  no_transcript: 'Esta llamada no tiene transcripción: no hay qué resumir.',
  missing_scope: 'Para resumir hay que leer la transcripción, y la conexión con HubSpot todavía no tiene ese permiso.',
  no_budget: 'No queda presupuesto de IA este mes. Un admin puede revisarlo en Presupuestos.',
  unavailable: 'No se pudo resumir ahora. Intenta de nuevo en un momento.',
};

export function CallAiSummary({ callId }: { callId: string }) {
  const [state, setState] = React.useState<SummaryState>({ status: 'idle' });
  const controller = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => controller.current?.abort(), []);

  const summarize = () => {
    controller.current?.abort();
    controller.current = new AbortController();
    setState({ status: 'loading' });
    fetchCallSummary(callId, true, controller.current.signal)
      .then(setState)
      .catch(() => {
        // Abortada: se cerró la ficha.
      });
  };

  if (state.status === 'ok') return <SummaryCard summary={state.stored.summary} generatedAt={state.stored.generatedAt} />;

  const failure = state.status in FAILURE_COPY ? FAILURE_COPY[state.status as keyof typeof FAILURE_COPY] : null;
  return (
    <div className="space-y-1">
      <Button
        type="button"
        variant="ai-outline"
        size="xs"
        disabled={state.status === 'loading'}
        onClick={summarize}
      >
        {state.status === 'loading' ? <Spinner size="xs" decorative /> : failure ? <RefreshCw className="h-3.5 w-3.5" /> : <RumboIcon />}
        {state.status === 'loading' ? 'Resumiendo…' : failure ? 'Intentar de nuevo' : 'Resumir con IA'}
      </Button>
      {failure ? (
        <p role="status" className="text-xs text-muted-foreground">
          {failure}
        </p>
      ) : state.status === 'idle' ? (
        <p className="text-xs text-muted-foreground">Lee la transcripción y la resume. Si ya se resumió, no se vuelve a cobrar.</p>
      ) : null}
    </div>
  );
}

function SummaryList({ title, items }: { title: string; items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-0.5">
      <p className="text-xs font-medium text-foreground">{title}</p>
      <ul className="list-disc space-y-0.5 pl-4 text-xs leading-relaxed text-muted-foreground">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

function SummaryCard({ summary, generatedAt }: { summary: CallSummary; generatedAt: string }) {
  return (
    <section
      aria-label="Resumen de la reunión con IA"
      className="space-y-2 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <RumboIcon /> Resumen de la reunión
        </p>
        <span className="text-xs text-muted-foreground">{formatInAppZone(generatedAt, { day: '2-digit', month: 'short', year: 'numeric' }, 'es-CO')}</span>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{summary.overview}</p>
      <SummaryList title="Puntos clave" items={summary.keyPoints} />
      <SummaryList title="Próximos pasos" items={summary.nextSteps} />
      <SummaryList title="Objeciones" items={summary.objections} />
    </section>
  );
}
