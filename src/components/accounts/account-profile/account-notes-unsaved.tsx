'use client';

/**
 * Notas con cambios sin guardar (propuesta 03-12): si la persona cambia de pestaña o cierra la
 * ficha con el texto a medio escribir, se le pide confirmar antes de perderlo.
 *
 * Un registro de módulo (no React) porque quien pregunta (las pestañas, el cierre del panel)
 * no es quien edita (la tarjeta «Notas»).
 */

import * as React from 'react';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';

const editors = new Map<string, { dirty: boolean; discard: () => void }>();

/** La tarjeta «Notas» avisa si tiene cambios y cómo descartarlos. Devuelve cómo darse de baja. */
export function registerAccountNotesEditor(key: string, dirty: boolean, discard: () => void): () => void {
  editors.set(key, { dirty, discard });
  return () => {
    if (editors.get(key)?.discard === discard) editors.delete(key);
  };
}

export function hasUnsavedAccountNotes(): boolean {
  for (const editor of editors.values()) if (editor.dirty) return true;
  return false;
}

export function discardUnsavedAccountNotes(): void {
  for (const editor of [...editors.values()]) if (editor.dirty) editor.discard();
}

/**
 * `guard(seguir)`: si hay notas sin guardar, pregunta antes; si no, sigue de inmediato.
 * `dialog` se pinta una vez donde se use.
 */
export function useAccountNotesLeaveGuard(): { guard: (proceed: () => void) => void; dialog: React.ReactNode } {
  const [pending, setPending] = React.useState<(() => void) | null>(null);
  const guard = React.useCallback((proceed: () => void) => {
    if (!hasUnsavedAccountNotes()) {
      proceed();
      return;
    }
    setPending(() => proceed);
  }, []);
  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
      variant="warning"
      title="¿Descartar las notas sin guardar?"
      description="Escribiste cambios en las notas que todavía no se guardaron."
      cancelLabel="Seguir editando"
      confirmLabel="Descartar"
      onCancel={() => setPending(null)}
      onConfirm={() => {
        const proceed = pending;
        setPending(null);
        discardUnsavedAccountNotes();
        proceed?.();
      }}
    />
  );
  return { guard, dialog };
}
