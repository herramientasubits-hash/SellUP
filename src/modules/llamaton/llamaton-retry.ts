// LLAMATON-2 — Reintentos con tope (decisión 12 de la dueña: «error técnico reintenta 3 días»).
//
// Una empresa que falla por un error técnico se reintenta en la corrida del día siguiente.
// Tras LLAMATON_MAX_ERROR_DAYS días seguidos con error deja de reintentarse y Growth la ve en
// el resumen («revisar a mano»). Un día sin error (procesada, en espera o ya tomada) corta la
// racha. Puro: el día se cuenta en hora de Bogotá, donde corre el llamatón.

/** Días seguidos con error antes de dejar de reintentar. */
export const LLAMATON_MAX_ERROR_DAYS = 3;
/** Ventana que se lee del historial: holgada para encontrar una racha de 3 días. */
export const LLAMATON_ERROR_LOOKBACK_DAYS = 7;

const BOGOTA_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Bogota',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** «2026-12-14» en hora de Bogotá. */
export function llamatonDayKey(at: Date): string {
  return BOGOTA_DAY.format(at);
}

export type LlamatonAttempt = { hubspotCompanyId: string; at: string; status: string };

/**
 * Días seguidos con error por empresa, contados hacia atrás desde AYER (lo de hoy ya va en
 * `skipIds`). Un día con cualquier resultado sin error corta la racha.
 */
export function llamatonErrorStreaks(attempts: readonly LlamatonAttempt[], now: Date): Map<string, number> {
  const today = llamatonDayKey(now);
  const days = new Map<string, Map<string, boolean>>();
  for (const attempt of attempts) {
    const at = new Date(attempt.at);
    if (Number.isNaN(at.getTime())) continue;
    const day = llamatonDayKey(at);
    if (day >= today) continue;
    const perDay = days.get(attempt.hubspotCompanyId) ?? new Map<string, boolean>();
    // Un día cuenta como «con error» sólo si TODOS sus intentos fallaron.
    const failed = attempt.status === 'error';
    perDay.set(day, (perDay.get(day) ?? true) && failed);
    days.set(attempt.hubspotCompanyId, perDay);
  }
  const streaks = new Map<string, number>();
  for (const [id, perDay] of days) {
    const ordered = [...perDay.entries()].sort((a, b) => b[0].localeCompare(a[0]));
    let streak = 0;
    for (const [, failed] of ordered) {
      if (!failed) break;
      streak += 1;
    }
    if (streak > 0) streaks.set(id, streak);
  }
  return streaks;
}

/** ¿Se deja de reintentar? */
export function llamatonShouldGiveUp(streak: number | undefined): boolean {
  return (streak ?? 0) >= LLAMATON_MAX_ERROR_DAYS;
}
