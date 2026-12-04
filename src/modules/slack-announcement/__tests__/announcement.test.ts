/**
 * «Enviar anuncio» por Slack — núcleo puro y candados estáticos de las acciones.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ANNOUNCEMENT_MAX_CHARS,
  DEFAULT_CHANNEL_TEXT,
  DEFAULT_PERSONAL_TEXT,
  NAME_PLACEHOLDER,
  announcementKey,
  chunk,
  firstNameOf,
  isValidChannelId,
  personalize,
  validateAnnouncementText,
} from '../announcement-core';

describe('anuncio — núcleo', () => {
  it('cambia {nombre} por el primer nombre', () => {
    assert.equal(personalize(`Hola ${NAME_PLACEHOLDER}, ${NAME_PLACEHOLDER}`, 'Daniela Pérez Gómez'), 'Hola Daniela, Daniela');
  });

  it('sin nombre saluda al equipo', () => {
    assert.equal(firstNameOf(null), 'equipo');
    assert.equal(firstNameOf('   '), 'equipo');
  });

  it('valida texto vacío y demasiado largo', () => {
    assert.equal(validateAnnouncementText('  '), 'empty');
    assert.equal(validateAnnouncementText('x'.repeat(ANNOUNCEMENT_MAX_CHARS + 1)), 'too_long');
    assert.equal(validateAnnouncementText('Hola'), null);
  });

  it('la huella es estable, ignora espacios de los bordes y cambia con el texto', () => {
    assert.equal(announcementKey('Hola'), announcementKey('  Hola \n'));
    assert.notEqual(announcementKey('Hola'), announcementKey('Hola!'));
    assert.match(announcementKey('Hola'), /^anuncio-[0-9a-f]{8}$/);
  });

  it('valida el identificador del canal', () => {
    assert.ok(isValidChannelId('C0BRL8VRLMC'));
    assert.ok(!isValidChannelId('#sell-up'));
    assert.ok(!isValidChannelId('U0839CKCZUP'));
  });

  it('parte en lotes sin perder a nadie', () => {
    assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
    assert.deepEqual(chunk([], 8), []);
  });

  it('los textos sugeridos son válidos, sólo texto y el personal lleva {nombre}', () => {
    assert.equal(validateAnnouncementText(DEFAULT_CHANNEL_TEXT), null);
    assert.equal(validateAnnouncementText(DEFAULT_PERSONAL_TEXT), null);
    assert.ok(DEFAULT_PERSONAL_TEXT.includes(NAME_PLACEHOLDER));
    assert.doesNotMatch(DEFAULT_CHANNEL_TEXT + DEFAULT_PERSONAL_TEXT, /https?:\/\/|\.png/);
  });
});

describe('anuncio — candados de las acciones', () => {
  const SRC = readFileSync(join(process.cwd(), 'src/modules/slack-announcement/actions.ts'), 'utf8');

  it('es server action y cada acción exportada pide admin', () => {
    assert.match(SRC, /^'use server';/m);
    const bodies = SRC.split(/^export async function /m).slice(1);
    assert.equal(bodies.length, 4);
    for (const body of bodies) {
      const name = body.slice(0, body.indexOf('('));
      const head = body.slice(0, body.indexOf('\n}\n'));
      assert.match(head, /const auth = await requireAdmin\(\);\s*if \(!auth\.ok\) return auth;/, name);
    }
  });

  it('admin = usuario activo + isCurrentUserAdmin (respeta «Ver como…»)', () => {
    assert.match(SRC, /getCurrentActiveUser\(\)/);
    assert.match(SRC, /isCurrentUserAdmin\(\)/);
  });

  it('no repite el mismo texto: revisa el registro antes de enviar y registra después', () => {
    assert.match(SRC, /if \(await alreadyDelivered\(key, target\)\) return 'already_sent';/);
    assert.match(SRC, /if \(outcome === 'sent'\) \{\s*await recordDelivery/);
  });

  it('sólo escribe a usuarios activos', () => {
    assert.equal((SRC.match(/\.eq\('access_status', 'active'\)/g) ?? []).length, 2);
  });

  it('usa el event_type de mensajería que ya permite la CHECK (sin migración)', () => {
    assert.match(SRC, /const AUDIT_EVENT = 'test_message_sent';/);
  });
});
