/**
 * Propuesta 03-12 — notas de la empresa editables ahí mismo.
 *
 *  - Regla pura `planAccountNotesSave`: permiso, vaciar borra, límite de 5.000.
 *  - `saveAccountNotes` (estático): pasa por `updateAccount` (auditoría) y no toca HubSpot.
 *  - «Editar empresa» ya deja borrar las notas (antes `notes: form.notes || undefined`).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACCOUNT_NOTES_MAX_LENGTH,
  ACCOUNT_NOTES_TOO_LONG_MESSAGE,
  accountNotesChanged,
  planAccountNotesSave,
} from '../account-notes';
import { ACCOUNT_EDIT_FORBIDDEN_MESSAGE } from '../account-profile-edit';

describe('planAccountNotesSave', () => {
  it('sin permiso de edición, no guarda y da el mensaje de siempre', () => {
    assert.deepEqual(planAccountNotesSave({ canEdit: false, notes: 'hola' }), {
      ok: false,
      error: ACCOUNT_EDIT_FORBIDDEN_MESSAGE,
    });
  });

  it('guarda el texto sin espacios de más', () => {
    assert.deepEqual(planAccountNotesSave({ canEdit: true, notes: '  Llamar en enero \n' }), {
      ok: true,
      notes: 'Llamar en enero',
    });
  });

  it('vaciar el texto (o dejar sólo espacios) borra las notas', () => {
    assert.deepEqual(planAccountNotesSave({ canEdit: true, notes: '' }), { ok: true, notes: null });
    assert.deepEqual(planAccountNotesSave({ canEdit: true, notes: '   \n ' }), { ok: true, notes: null });
    assert.deepEqual(planAccountNotesSave({ canEdit: true, notes: undefined }), { ok: true, notes: null });
  });

  it('hasta 5.000 caracteres', () => {
    assert.equal(ACCOUNT_NOTES_MAX_LENGTH, 5000);
    const max = 'a'.repeat(5000);
    assert.deepEqual(planAccountNotesSave({ canEdit: true, notes: max }), { ok: true, notes: max });
    assert.deepEqual(planAccountNotesSave({ canEdit: true, notes: `${max}b` }), {
      ok: false,
      error: ACCOUNT_NOTES_TOO_LONG_MESSAGE,
    });
  });

  it('cambios sin guardar: los espacios de los bordes no cuentan', () => {
    assert.equal(accountNotesChanged('Hola', ' Hola '), false);
    assert.equal(accountNotesChanged(null, ''), false);
    assert.equal(accountNotesChanged('Hola', 'Hola!'), true);
    assert.equal(accountNotesChanged(null, 'x'), true);
  });
});

function functionBody(source: string, signature: string): string {
  const start = source.indexOf(signature);
  assert.ok(start > -1, `existe ${signature}`);
  return source.slice(start, source.indexOf('\n}\n', start));
}

describe('saveAccountNotes (estático)', () => {
  const actions = readFileSync('src/modules/accounts/actions.ts', 'utf8');
  const body = functionBody(actions, 'export async function saveAccountNotes(');

  it('usa la regla de permiso y de largo de la ficha', () => {
    assert.match(body, /planAccountNotesSave\(\{ canEdit: current\.can_edit === true, notes \}\)/);
  });

  it('guarda sólo las notas con updateAccount (que deja la auditoría)', () => {
    assert.match(body, /updateAccount\(accountId, \{ notes: plan\.notes \?\? '' \}\)/);
    assert.match(functionBody(actions, 'export async function updateAccount('), /actionType: 'account_updated'/);
  });

  it('no lee ni escribe HubSpot', () => {
    assert.doesNotMatch(body, /HubSpot|hubspot|saveAccountProfileEdit/);
  });

  it('updateAccount convierte texto vacío en null (borra)', () => {
    assert.match(actions, /if \(input\.notes !== undefined\) payload\.notes = input\.notes\.trim\(\) \|\| null;/);
  });
});

describe('«Editar empresa» deja borrar las notas', () => {
  it('envía el texto tal cual (vacío borra), ya no `|| undefined`', () => {
    const drawer = readFileSync('src/components/accounts/account-edit-drawer.tsx', 'utf8');
    assert.match(drawer, /\bnotes: form\.notes,/);
    assert.doesNotMatch(drawer, /notes: form\.notes \|\| undefined/);
  });
});
