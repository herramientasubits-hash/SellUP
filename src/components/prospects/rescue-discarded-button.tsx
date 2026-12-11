'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { Loader2, Sparkles } from '@/icons';
import { Button } from '@/components/ui/button';
import { rescueDiscardedWithClaudeAction } from '@/modules/prospect-discards/rescue-discarded-actions';
import { requestOpenRescuePanel, startRescueRun, useRescueProgress, useRescueRun } from '@/modules/prospect-discards/rescue-run-client';

export const RESCUE_DISCARDED_LABEL = 'Rescatar con IA';
export const RESCUE_DISCARDED_RUNNING_LABEL = 'Ver el rescate';

/**
 * Dueña 14-11 — un administrador lanza el rescate con IA sobre todas las
 * descartadas rescatables. Corre en segundo plano; lo que pasa vuelve a revisión
 * en su búsqueda (de quien la hizo) hasta 10 por búsqueda; el resto, al banco.
 */
export function RescueDiscardedButton() {
  const [pending, setPending] = React.useState(false);
  // Dueña 10-12 — con un rescate en curso, el botón abre su panel en vez de lanzar otro.
  const run = useRescueRun();
  const view = useRescueProgress(run);
  const working = run !== null && !(view?.finished ?? false);

  async function handleClick() {
    if (pending) return;
    if (working) {
      requestOpenRescuePanel();
      return;
    }
    setPending(true);
    // Desde ANTES de lanzar: lo que la IA decida mientras se lanzan las búsquedas también cuenta.
    const startedAtMs = Date.now();
    try {
      const result = await rescueDiscardedWithClaudeAction();
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      if (result.companies === 0) {
        toast.info('No hay descartadas que la IA pueda rescatar ahora.');
        return;
      }
      startRescueRun({ startedAtMs, companies: result.companies, batches: result.batches });
      requestOpenRescuePanel();
      if (result.scheduled < result.batches) {
        toast.warning(
          `La IA empezó con ${result.scheduled} de ${result.batches} búsquedas. Vuelve a intentarlo en unos minutos para las demás.`,
        );
      }
    } catch (err) {
      console.error('[claude-rescue] action failed:', err);
      toast.error('No se pudo lanzar la revisión. Intenta de nuevo.');
    } finally {
      setPending(false);
    }
  }

  return (
    <Button type="button" variant="outline" size="sm" onClick={handleClick} disabled={pending} aria-busy={pending || undefined}>
      {pending || working ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Sparkles aria-hidden="true" />}
      {working ? RESCUE_DISCARDED_RUNNING_LABEL : RESCUE_DISCARDED_LABEL}
    </Button>
  );
}
