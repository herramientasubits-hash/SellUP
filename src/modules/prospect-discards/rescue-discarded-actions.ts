'use server';

// Dueña 14-11 — «Claude tiene que revisar siempre todo lo que pueda para rescatarlo».
// Lanza el mismo rescate de siempre sobre TODAS las búsquedas que tienen descartadas
// rescatables sin revisar. Lo que pasa vuelve a revisión en el MISMO lote (de quien hizo
// la búsqueda) hasta 10 por búsqueda; el resto va al banco gratuito. Sólo administradores.
// La lógica vive en `rescue-pending-sweep.server.ts` (también la usa el cron diario).

import { getCurrentUser, isCurrentUserAdmin } from '@/modules/access/actions';
import { isAgent1ClaudeRescueEnabled } from '@/lib/feature-flags.server';
import { schedulePendingDiscardRescues, triggerRescueSweep } from '@/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-pending-sweep.server';
import { RESCUE_SWEEP_ACTION_WINDOW_MS } from '@/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-sweep-chain';

export type RescueDiscardedResult =
  | { ok: true; batches: number; companies: number; scheduled: number }
  | { ok: false; error: string };

export async function rescueDiscardedWithClaudeAction(): Promise<RescueDiscardedResult> {
  if (!isAgent1ClaudeRescueEnabled()) {
    return { ok: false, error: 'El rescate con IA está apagado.' };
  }
  const [me, isAdmin] = await Promise.all([getCurrentUser(), isCurrentUserAdmin()]).catch(() => [null, false] as const);
  if (!me || me.access_status !== 'active' || !isAdmin) {
    return { ok: false, error: 'Sólo un administrador puede lanzar el rescate.' };
  }
  // Dueña 11-12 — una sola pulsada: esta ronda lanza lo que alcance en unos segundos y,
  // si quedan búsquedas, el barrido sigue solo por rondas internas hasta lanzarlas todas.
  const sweep = await schedulePendingDiscardRescues({ triggeredBy: me.id, deadlineMs: Date.now() + RESCUE_SWEEP_ACTION_WINDOW_MS });
  if (!sweep) return { ok: false, error: 'No se pudieron leer las descartadas. Intenta de nuevo.' };
  const continues = sweep.complete ? true : await triggerRescueSweep({ round: 1, triggeredBy: me.id });
  // `scheduled` = búsquedas que van a correr: todas si el barrido sigue solo.
  return { ok: true, batches: sweep.batches, companies: sweep.companies, scheduled: continues ? sweep.batches : sweep.scheduled };
}
