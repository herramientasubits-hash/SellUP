// ============================================================
// Aprobar una candidata de fuente pública (registro oficial).
//
// Dueña 04-12: «Marcar revisado» era un paso obligatorio previo que sólo podían
// dar admin y Growth, y trababa a cada vendedor con sus propias empresas (85
// candidatas de 19 personas en Prod). Ya no existe: quien aprueba ES la revisión
// humana. Sólo se frena lo que de verdad no se debe convertir.
// ============================================================

/** review_status que ya cerraron la candidata: no se aprueba desde aquí. */
const CLOSED_REVIEW_STATUSES: ReadonlySet<string> = new Set([
  'rejected',
  'blocked_duplicate',
  'blocked_customer',
]);

export const STRUCTURED_APPROVAL_BLOCK_MESSAGES = {
  closed: 'Este prospecto ya fue descartado o bloqueado en la revisión. Actualiza la vista.',
  liquidation: 'No se puede aprobar: la empresa tiene señal de liquidación o disolución en su razón social.',
  inactive: 'No se puede aprobar: la empresa puede estar inactiva o disuelta según el registro oficial.',
} as const;

/**
 * Motivo por el que una candidata de fuente pública NO se puede aprobar, o null
 * si se puede. Las candidatas sin `review_status` (no estructuradas) siempre
 * devuelven null: esta regla no las toca.
 */
export function structuredApprovalBlock(
  reviewStatus: string | null | undefined,
  reviewFlags: readonly string[] | null | undefined,
): string | null {
  if (reviewStatus === null || reviewStatus === undefined) return null;
  if (CLOSED_REVIEW_STATUSES.has(reviewStatus)) return STRUCTURED_APPROVAL_BLOCK_MESSAGES.closed;
  const flags = Array.isArray(reviewFlags) ? reviewFlags : [];
  if (flags.includes('liquidation_signal')) return STRUCTURED_APPROVAL_BLOCK_MESSAGES.liquidation;
  if (flags.includes('inactive_company')) return STRUCTURED_APPROVAL_BLOCK_MESSAGES.inactive;
  return null;
}

/**
 * Mensajes de bloqueo que se le pueden mostrar tal cual a quien aprueba. El
 * resto de fallos de la conversión (errores de base de datos, carreras) se
 * quedan en el texto genérico: nunca se muestra un error técnico.
 */
export function friendlyApprovalBlockMessage(
  message: string | null | undefined,
  duplicateBlockMessages: Readonly<Record<string, string | undefined>>,
): string | null {
  if (!message) return null;
  const known = new Set<string>([
    ...Object.values(STRUCTURED_APPROVAL_BLOCK_MESSAGES),
    ...Object.values(duplicateBlockMessages).filter((m): m is string => typeof m === 'string'),
  ]);
  return known.has(message) ? message : null;
}
