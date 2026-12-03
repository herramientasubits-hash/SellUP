/**
 * Notas de la empresa editables ahí mismo (propuesta 03-12, «Página de empresa igual a la ficha»).
 *
 * Reglas puras (sin red ni base de datos) que usan la acción `saveAccountNotes` y la tarjeta
 * «Notas» de la ficha y de la página:
 *  - Sólo edita quien puede editar la empresa (responsable, su líder o un admin).
 *  - Hasta 5.000 caracteres.
 *  - Texto vacío (o sólo espacios) BORRA las notas.
 *  - Las notas no viajan a HubSpot.
 */

import { ACCOUNT_EDIT_FORBIDDEN_MESSAGE } from './account-profile-edit';

export const ACCOUNT_NOTES_MAX_LENGTH = 5000;

export const ACCOUNT_NOTES_TOO_LONG_MESSAGE = 'Las notas pueden tener hasta 5.000 caracteres.';

export type AccountNotesSavePlan =
  | { ok: true; notes: string | null }
  | { ok: false; error: string };

/** Qué guardar: `null` borra las notas. */
export function planAccountNotesSave(input: { canEdit: boolean; notes: unknown }): AccountNotesSavePlan {
  if (input.canEdit !== true) return { ok: false, error: ACCOUNT_EDIT_FORBIDDEN_MESSAGE };
  const raw = typeof input.notes === 'string' ? input.notes : '';
  const trimmed = raw.trim();
  if (trimmed.length > ACCOUNT_NOTES_MAX_LENGTH) return { ok: false, error: ACCOUNT_NOTES_TOO_LONG_MESSAGE };
  return { ok: true, notes: trimmed.length > 0 ? trimmed : null };
}

/** ¿Hay cambios sin guardar? Espacios al inicio o al final no cuentan. */
export function accountNotesChanged(original: string | null | undefined, draft: string): boolean {
  return (original ?? '').trim() !== draft.trim();
}
