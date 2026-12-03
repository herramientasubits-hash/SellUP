'use client';

/**
 * Anfitrión de la búsqueda extendida, montado una vez en el shell:
 *
 * - **Modal**: explica qué es, cuánto cuesta y cómo se usa. Sale solo la
 *   primera vez (a todos, si la función está disponible) y cada vez que la
 *   persona entra a «Búsqueda extendida» desde el menú de SellUp para activarla
 *   o desactivarla.
 * - **Avisos emergentes**: mientras la persona tiene búsquedas en curso,
 *   pregunta cada poco si alguna terminó y lo dice con un toast (la campanita y
 *   Slack los manda el servidor). Sin búsquedas en curso no pregunta nada.
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Layers } from '@/icons';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Text } from '@/components/typography';
import {
  EXTENDED_SEARCH_CHANNEL_NOUN,
  EXTENDED_SEARCH_INTRO,
} from '@/modules/contact-enrichment/apollo-extended-search-core';
import { takeMyFinishedExtendedSearchesAction } from '@/modules/contact-enrichment/apollo-extended-search-actions';
import {
  updateExtendedSearchSettings,
  useExtendedSearchSettings,
  useOpenExtendedSearchDialogListener,
} from './extended-search-store';

/** Cada cuánto se pregunta mientras hay búsquedas en curso. */
const POLL_INTERVAL_MS = 30_000;
/** Evento que la ficha dispara al lanzar una búsqueda (empieza a preguntar ya). */
export const EXTENDED_SEARCH_STARTED_EVENT = 'sellup:extended-search-started';

export function ExtendedSearchHost() {
  const settings = useExtendedSearchSettings();
  const [open, setOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const autoOpened = React.useRef(false);

  // La primera vez, el modal sale solo.
  React.useEffect(() => {
    if (settings.available && !settings.introSeen && !autoOpened.current) {
      autoOpened.current = true;
      setOpen(true);
    }
  }, [settings.available, settings.introSeen]);

  const openFromMenu = React.useCallback(() => setOpen(true), []);
  useOpenExtendedSearchDialogListener(openFromMenu);

  async function decide(enabled: boolean | undefined) {
    setSaving(true);
    try {
      const next = await updateExtendedSearchSettings({ enabled, introSeen: true });
      if (enabled === true && next.enabled) toast.success('Búsqueda extendida activada.');
      if (enabled === false && !next.enabled) toast.success('Búsqueda extendida desactivada.');
      setOpen(false);
    } catch {
      toast.error('No pudimos guardar el cambio. Intenta de nuevo.');
    } finally {
      setSaving(false);
    }
  }

  // Cerrar el modal sin elegir también cuenta como «ya lo vi».
  function handleOpenChange(next: boolean) {
    if (!next && !settings.introSeen) void updateExtendedSearchSettings({ introSeen: true }).catch(() => undefined);
    setOpen(next);
  }

  if (!settings.available) return null;

  return (
    <>
      <ExtendedSearchToasts enabled={settings.enabled} />
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <span aria-hidden className="mb-1 inline-flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Layers className="size-5" />
            </span>
            <DialogTitle>{EXTENDED_SEARCH_INTRO.title}</DialogTitle>
            <DialogDescription>{EXTENDED_SEARCH_INTRO.lead}</DialogDescription>
          </DialogHeader>

          <ul className="flex flex-col gap-2.5">
            {EXTENDED_SEARCH_INTRO.points.map((point) => (
              <li key={point} className="flex gap-2.5">
                <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
                <Text as="span" size="sm">
                  {point}
                </Text>
              </li>
            ))}
          </ul>
          <Text as="p" size="xs" tone="muted">
            {EXTENDED_SEARCH_INTRO.where}
          </Text>
          <Text as="p" size="sm" weight="semibold">
            Estado: {settings.enabled ? 'activada' : 'desactivada'}
          </Text>

          <DialogFooter>
            {settings.enabled ? (
              <>
                <Button type="button" variant="outline" disabled={saving} onClick={() => setOpen(false)}>
                  Mantener activada
                </Button>
                <Button type="button" variant="destructive" disabled={saving} onClick={() => void decide(false)}>
                  Desactivar
                </Button>
              </>
            ) : (
              <>
                <Button type="button" variant="outline" disabled={saving} onClick={() => void decide(undefined)}>
                  Ahora no
                </Button>
                <Button type="button" disabled={saving} onClick={() => void decide(true)}>
                  Activar
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ExtendedSearchToasts({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [watching, setWatching] = React.useState(enabled);
  // Cada búsqueda lanzada reinicia la escucha: una vuelta en vuelo que leyó
  // «0 en curso» justo antes queda cancelada y no la apaga.
  const [kick, setKick] = React.useState(0);

  // Lanzar una búsqueda (desde la ficha) enciende la escucha.
  React.useEffect(() => {
    const start = () => {
      setWatching(true);
      setKick((k) => k + 1);
    };
    window.addEventListener(EXTENDED_SEARCH_STARTED_EVENT, start);
    return () => window.removeEventListener(EXTENDED_SEARCH_STARTED_EVENT, start);
  }, []);

  React.useEffect(() => {
    if (!watching) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function tick() {
      try {
        const { toasts, pending } = await takeMyFinishedExtendedSearchesAction();
        if (cancelled) return;
        for (const item of toasts) {
          const noun = EXTENDED_SEARCH_CHANNEL_NOUN[item.channel];
          const who = item.contactName ?? 'tu contacto';
          const open = () => router.push(`/contacts?candidate=${item.candidateId}`);
          if (item.found) {
            toast.success(`Encontramos el ${noun} de ${who}`, {
              description: 'Revísalo para guardarlo o descartarlo.',
              action: { label: 'Revisar', onClick: open },
            });
          } else {
            toast(`Sin ${noun} para ${who}`, {
              description: 'La búsqueda extendida terminó sin resultados.',
              action: { label: 'Ver', onClick: open },
            });
          }
        }
        if (pending === 0) {
          setWatching(false);
          return;
        }
      } catch {
        // Un fallo de red no rompe nada: se reintenta en la próxima vuelta.
      }
      if (!cancelled) timer = setTimeout(tick, POLL_INTERVAL_MS);
    }

    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [watching, kick, router]);

  return null;
}
