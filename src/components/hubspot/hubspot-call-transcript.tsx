'use client';

/**
 * Pedido de la dueña 04-12: «traer la transcripción y el audio … pero que no lleve a HubSpot,
 * sino aquí en SellUp». La grabación se escucha en la ficha y la transcripción se lee aquí,
 * plegada hasta que alguien la pide (una por llamada, sólo lectura).
 */

import * as React from 'react';
import { ChevronDown, ExternalLink, RefreshCw } from '@/icons';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Spinner } from '@/components/feedback/spinner';
import { fetchHubSpotCallTranscript } from '@/modules/hubspot-lookup/client';
import type { HubSpotCallTranscriptResult, HubSpotTranscriptUtterance } from '@/modules/hubspot-lookup/types';

const LINK_CLASS =
  'inline-flex items-center gap-1 rounded-sm text-xs text-primary hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40';

/** «3:07» desde el inicio de la llamada. */
export function formatCallOffset(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return null;
  const total = Math.floor(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

/** La grabación de la llamada, para escucharla sin salir de SellUp. */
export function CallRecordingPlayer({ url }: { url: string }) {
  return (
    <div className="space-y-1">
      {/* Sin subtítulos propios: la transcripción va justo debajo. */}
      <audio controls preload="none" src={url} aria-label="Grabación de la llamada" className="h-9 w-full max-w-md" />
      <a href={url} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
        Abrir la grabación en otra pestaña <ExternalLink className="h-3 w-3" />
      </a>
    </div>
  );
}

type TranscriptState = { status: 'idle' } | { status: 'loading' } | HubSpotCallTranscriptResult;

/** Lee la transcripción sólo cuando se pide (y otra vez al «Reintentar»). */
export function useCallTranscript(callId: string, requested: boolean) {
  const [attempt, setAttempt] = React.useState(0);
  const key = requested ? `${callId}:${attempt}` : null;
  const [loaded, setLoaded] = React.useState<{ key: string; result: HubSpotCallTranscriptResult } | null>(null);

  React.useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    fetchHubSpotCallTranscript(callId, controller.signal)
      .then((result) => setLoaded({ key, result }))
      .catch(() => {
        // Abortada: se cerró la ficha o cambió la llamada.
      });
    return () => controller.abort();
  }, [callId, key]);

  const state: TranscriptState = !key ? { status: 'idle' } : loaded?.key === key ? loaded.result : { status: 'loading' };
  const retry = React.useCallback(() => setAttempt((n) => n + 1), []);
  return { state, retry };
}

export function CallTranscript({ callId, hubspotUrl }: { callId: string; hubspotUrl: string | null }) {
  // Se pide al abrirla por primera vez y queda leída aunque se pliegue.
  const [open, setOpen] = React.useState(false);
  const [requested, setRequested] = React.useState(false);
  const { state, retry } = useCallTranscript(callId, requested);

  return (
    <Collapsible
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setRequested(true);
      }}
      className="space-y-1.5"
    >
      <CollapsibleTrigger render={<Button type="button" variant="ghost" size="xs" />}>
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        {open ? 'Ocultar transcripción' : 'Ver transcripción'}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <TranscriptBody state={state} onRetry={retry} hubspotUrl={hubspotUrl} />
      </CollapsibleContent>
    </Collapsible>
  );
}

function TranscriptBody({
  state,
  onRetry,
  hubspotUrl,
}: {
  state: TranscriptState;
  onRetry: () => void;
  hubspotUrl: string | null;
}) {
  if (state.status === 'idle' || state.status === 'loading') {
    return (
      <div role="status" className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
        <Spinner size="xs" decorative /> Leyendo la transcripción…
      </div>
    );
  }
  if (state.status === 'missing_scope') {
    return (
      <p className="rounded-xl border border-border/60 bg-surface-subtle px-3 py-2 text-xs leading-relaxed text-muted-foreground">
        La conexión con HubSpot todavía no tiene permiso para leer transcripciones. Un admin de HubSpot debe agregar el
        permiso «crm.extensions_calling_transcripts.read» a la app de SellUp.{' '}
        {hubspotUrl && (
          <a href={hubspotUrl} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
            Mientras tanto, verla en HubSpot <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </p>
    );
  }
  if (state.status === 'none') {
    return <p className="py-1 text-xs text-muted-foreground">HubSpot no tiene el texto de esta llamada.</p>;
  }
  if (state.status === 'unavailable') {
    return (
      <div className="flex items-center gap-2 py-1">
        <p className="text-xs text-muted-foreground">
          {state.reason === 'not_connected' ? 'HubSpot no está conectado.' : 'HubSpot no respondió.'}
        </p>
        {state.reason === 'unavailable' && (
          <Button type="button" variant="outline" size="xs" onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" /> Reintentar
          </Button>
        )}
      </div>
    );
  }
  return <TranscriptLines utterances={state.utterances} />;
}

function TranscriptLines({ utterances }: { utterances: readonly HubSpotTranscriptUtterance[] }) {
  return (
    <ol
      aria-label="Transcripción de la llamada"
      className="max-h-80 space-y-2 overflow-y-auto rounded-xl border border-border/60 bg-surface-subtle px-3 py-2"
    >
      {utterances.map((u, index) => {
        const at = formatCallOffset(u.startMs);
        return (
          <li key={`${index}-${u.startMs ?? 'x'}`} className="text-xs leading-relaxed">
            <span className="font-medium text-foreground">{u.speaker}</span>
            {at && <span className="ml-1.5 tabular-nums text-muted-foreground">{at}</span>}
            <p className="whitespace-pre-line break-words text-muted-foreground">{u.text}</p>
          </li>
        );
      })}
    </ol>
  );
}
