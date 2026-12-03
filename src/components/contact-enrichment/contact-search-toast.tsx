'use client';

/**
 * Bryan 01-12 — el aviso de una búsqueda de contactos terminada, en dos bloques:
 *
 *   ✓ La Flor de …                                   ✕
 *     0 contactos aprobados | 0 contactos nuevos
 *     2 contactos por aprobar | 0 encontrados, 2 de ejecuciones anteriores
 *     [Revisar en empresa]  [Ver en Por revisar]
 *
 * Sonner pinta icono | texto | botones | cerrar en UNA fila: con dos botones el texto se
 * encogía a ~40 px. Aquí el texto va a todo lo ancho y los botones en su propia fila,
 * debajo. Se pinta con `toast.custom`, así que la tarjeta, el icono y la X son nuestros
 * (mismos colores y bordes que el `Toaster` de `ui/sonner.tsx`). Sólo este aviso.
 */

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { CircleCheck, Info, OctagonX, X } from '@/icons';
import { cn } from '@/lib/utils';

export interface ContactSearchToastAction {
  label: string;
  onClick: () => void;
}

export interface ContactSearchToastProps {
  kind: 'success' | 'info' | 'error';
  title: string;
  description: string;
  /** Principal (relleno). */
  action?: ContactSearchToastAction;
  /** Secundaria (contorno). */
  secondaryAction?: ContactSearchToastAction;
  /**
   * Ficha de empresa (02-12) — línea al final del texto («Si la empresa usa otros dominios…»)
   * con un enlace de texto opcional («Agregar»), no un botón.
   */
  hint?: { text: string; link?: ContactSearchToastAction };
  onDismiss: () => void;
}

const BORDER_BY_KIND: Record<ContactSearchToastProps['kind'], string> = {
  success: 'border-success/20',
  info: 'border-info/20',
  error: 'border-destructive/20',
};

function KindIcon({ kind }: { kind: ContactSearchToastProps['kind'] }) {
  if (kind === 'error') return <OctagonX className="size-4 text-destructive" aria-hidden />;
  if (kind === 'info') return <Info className="size-4 text-info" aria-hidden />;
  return <CircleCheck className="size-4 text-success" aria-hidden />;
}

export function ContactSearchToast({ kind, title, description, action, secondaryAction, hint, onDismiss }: ContactSearchToastProps) {
  const hasActions = Boolean(action || secondaryAction);
  return (
    <div
      data-contact-search-toast=""
      data-kind={kind}
      role={kind === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex w-[var(--width,356px)] max-w-full gap-3 rounded-xl border bg-popover p-4 text-sm text-popover-foreground shadow-drawer',
        BORDER_BY_KIND[kind],
      )}
    >
      <span className="mt-0.5 flex shrink-0">
        <KindIcon kind={kind} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p data-contact-search-toast-title="" className="truncate font-semibold" title={title}>
          {title}
        </p>
        <p data-contact-search-toast-description="" className="whitespace-pre-line text-muted-foreground">
          {description}
        </p>
        {hint ? (
          <p data-contact-search-toast-hint="" className="text-muted-foreground">
            {hint.text}
            {hint.link ? (
              <>
                {' '}
                <button
                  type="button"
                  className="rounded-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
                  onClick={() => {
                    hint.link?.onClick();
                    onDismiss();
                  }}
                >
                  {hint.link.label}
                </button>
              </>
            ) : null}
          </p>
        ) : null}
        {hasActions ? (
          <div data-contact-search-toast-actions="" className="mt-2 flex flex-wrap items-center gap-2">
            {action ? (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  action.onClick();
                  onDismiss();
                }}
              >
                {action.label}
              </Button>
            ) : null}
            {secondaryAction ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  secondaryAction.onClick();
                  onDismiss();
                }}
              >
                {secondaryAction.label}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="-mr-1 -mt-1 shrink-0 text-muted-foreground"
        aria-label="Cerrar aviso"
        onClick={onDismiss}
      >
        <X className="size-4" />
      </Button>
    </div>
  );
}
