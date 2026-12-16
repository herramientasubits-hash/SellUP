'use client';

/**
 * Búsqueda extendida de UN dato (correo o teléfono) en la ficha del contacto.
 * Va debajo del dato cuando Apollo y Lusha no lo encontraron. Según la última
 * búsqueda de ese dato muestra:
 *
 * - nada en curso → el botón con su costo (sólo si la persona la activó);
 * - en curso → «Buscando… te avisamos»;
 * - encontrado → el dato «Por revisar» con Guardar / Descartar;
 * - sin resultado / error → la frase y, si aplica, el botón para reintentar.
 *
 * Sin la función disponible no pinta nada.
 */

import * as React from 'react';
import { toast } from 'sonner';
import { Check, Layers, Loader2, X } from '@/icons';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  EXTENDED_SEARCH_PENDING_COPY,
  extendedSearchButtonHelper,
  extendedSearchButtonLabel,
  extendedSearchErrorCopy,
  extendedSearchNotFoundCopy,
  type ExtendedSearchChannel,
} from '@/modules/contact-enrichment/apollo-extended-search-core';
import {
  decideExtendedSearchAction,
  getCandidateExtendedSearchesAction,
  startExtendedSearchAction,
} from '@/modules/contact-enrichment/apollo-extended-search-actions';
import type { ExtendedSearchRow } from '@/modules/contact-enrichment/apollo-extended-search.server';
import { openExtendedSearchDialog, useExtendedSearchSettings } from './extended-search-store';
import { EXTENDED_SEARCH_STARTED_EVENT } from './extended-search-host';

/** Cada cuánto se vuelve a mirar una búsqueda en curso mientras la ficha está abierta. */
const REFRESH_MS = 20_000;

export interface ExtendedSearchControlProps {
  candidateId: string;
  channel: ExtendedSearchChannel;
  /** Avisa a la ficha que se guardó un dato (para recargarla). */
  onSaved?: () => void;
}

export function ExtendedSearchControl({ candidateId, channel, onSaved }: ExtendedSearchControlProps) {
  const settings = useExtendedSearchSettings();
  const [search, setSearch] = React.useState<ExtendedSearchRow | null>(null);
  const [loaded, setLoaded] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const reload = React.useCallback(async () => {
    try {
      const rows = await getCandidateExtendedSearchesAction(candidateId);
      setSearch(rows[channel] ?? null);
    } catch {
      // Se queda con lo último que sabía.
    } finally {
      setLoaded(true);
    }
  }, [candidateId, channel]);

  React.useEffect(() => {
    if (!settings.available) return;
    let cancelled = false;
    getCandidateExtendedSearchesAction(candidateId)
      .then((rows) => {
        if (!cancelled) setSearch(rows[channel] ?? null);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [settings.available, candidateId, channel]);

  const pending = search?.status === 'pending';
  React.useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => void reload(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [pending, reload]);

  if (!settings.available || !loaded) return null;

  async function launch() {
    setBusy(true);
    setError(null);
    try {
      const result = await startExtendedSearchAction({ candidateId, channel });
      if (result.ok) {
        setSearch(result.search);
        window.dispatchEvent(new Event(EXTENDED_SEARCH_STARTED_EVENT));
      } else {
        setError(result.message ?? extendedSearchErrorCopy(result.errorCode));
      }
    } catch {
      setError(extendedSearchErrorCopy('provider_error'));
    } finally {
      setBusy(false);
    }
  }

  async function decide(decision: 'save' | 'discard') {
    if (!search) return;
    setBusy(true);
    setError(null);
    try {
      const result = await decideExtendedSearchAction({ searchId: search.id, candidateId, decision });
      if (result.ok) {
        toast.success(decision === 'save' ? 'Guardado. Sigue el flujo de siempre hacia HubSpot.' : 'Descartado.');
        await reload();
        if (decision === 'save') onSaved?.();
      } else {
        setError(extendedSearchErrorCopy(result.errorCode));
      }
    } catch {
      setError(extendedSearchErrorCopy('unavailable'));
    } finally {
      setBusy(false);
    }
  }

  const launchButton = settings.enabled ? (
    <span className="flex flex-col items-start gap-1">
      <Button type="button" variant="outline" size="xs" className="gap-1.5" disabled={busy} onClick={() => void launch()}>
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Layers className="size-3.5" />}
        {extendedSearchButtonLabel(channel)}
      </Button>
      <span className="text-xs text-muted-foreground">{extendedSearchButtonHelper(channel)}</span>
    </span>
  ) : (
    <button
      type="button"
      className="text-left text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      onClick={openExtendedSearchDialog}
    >
      Activa la búsqueda extendida para buscarlo en más fuentes de Apollo.
    </button>
  );

  let body: React.ReactNode;
  if (pending) {
    body = (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        {EXTENDED_SEARCH_PENDING_COPY}
      </span>
    );
  } else if (search?.status === 'found' && search.foundValue) {
    body = (
      <span className="flex flex-col items-start gap-1.5">
        <span className="inline-flex flex-wrap items-center gap-2">
          <span className="break-all tabular-nums">{search.foundValue}</span>
          <Badge variant="warning">Por revisar · búsqueda extendida</Badge>
        </span>
        <span className="inline-flex gap-1.5">
          <Button type="button" size="xs" className="gap-1" disabled={busy} onClick={() => void decide('save')}>
            <Check className="size-3.5" />
            Guardar
          </Button>
          <Button type="button" variant="outline" size="xs" className="gap-1" disabled={busy} onClick={() => void decide('discard')}>
            <X className="size-3.5" />
            Descartar
          </Button>
        </span>
      </span>
    );
  } else if (search?.status === 'saved') {
    body = null;
  } else {
    body = (
      <span className="flex flex-col items-start gap-1.5">
        {search?.status === 'not_found' && (
          <span className="text-xs text-muted-foreground">{extendedSearchNotFoundCopy(channel)}</span>
        )}
        {search?.status === 'error' && (
          <span className="text-xs text-destructive">{extendedSearchErrorCopy(search.errorCode)}</span>
        )}
        {launchButton}
      </span>
    );
  }

  return (
    <span data-slot="extended-search" data-channel={channel} className="mt-1.5 flex flex-col items-start gap-1">
      {body}
      {error && <span className="text-xs text-destructive">{error}</span>}
    </span>
  );
}
