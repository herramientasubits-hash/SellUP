/**
 * Centro de procesos · orden por fecha en que terminó (spec 08-12).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  agentRunProcessItem,
  bulkSearchProcessItem,
  contactSearchProcessItem,
  firstContactProcessItem,
  sortProcessCenterItems,
  type ProcessCenterItem,
} from '../process-center-items';
import type { AgentRun } from '@/modules/prospect-batches/agent-runs/agent-runs-store';
import type { BulkSearchView } from '@/modules/prospect-batches/bulk-search/bulk-search-view';
import type { ContactSearchRun } from '@/modules/contact-enrichment/contact-search-runs-store';
import type { FirstContactRun } from '@/modules/speech/first-contact-runs-store';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', '..', '..', '..');
const read = (path: string) => readFileSync(join(SRC, path), 'utf8');

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 8, 15, 0, 0);

function item(partial: Partial<ProcessCenterItem> & Pick<ProcessCenterItem, 'id'>): ProcessCenterItem {
  return { kind: 'agentRun', finished: true, finishedAtMs: null, startedAtMs: 0, ...partial };
}

const ids = (list: readonly ProcessCenterItem[]) => list.map((i) => i.id);

describe('sortProcessCenterItems', () => {
  it('lo que no termina va antes que lo terminado, por fecha de inicio descendente', () => {
    const sorted = sortProcessCenterItems([
      item({ id: 'done-reciente', finished: true, finishedAtMs: NOW - MIN, startedAtMs: NOW - 5 * MIN }),
      item({ id: 'corre-viejo', kind: 'contactSearch', finished: false, startedAtMs: NOW - 60 * MIN }),
      item({ id: 'corre-nuevo', kind: 'bulkSearch', finished: false, startedAtMs: NOW - 2 * MIN }),
    ]);
    assert.deepEqual(ids(sorted), ['corre-nuevo', 'corre-viejo', 'done-reciente']);
  });

  it('los terminados van por fecha de cierre descendente entre tipos distintos', () => {
    const sorted = sortProcessCenterItems([
      item({ id: 'contactos-hace-2-dias', kind: 'contactSearch', finishedAtMs: NOW - 2 * 24 * 60 * MIN, startedAtMs: NOW - 2 * 24 * 60 * MIN - MIN }),
      item({ id: 'agente3-hace-1h', kind: 'firstContact', finishedAtMs: NOW - 60 * MIN, startedAtMs: NOW - 61 * MIN }),
      item({ id: 'empresas-hace-5min', kind: 'agentRun', finishedAtMs: NOW - 5 * MIN, startedAtMs: NOW - 30 * MIN }),
    ]);
    assert.deepEqual(ids(sorted), ['empresas-hace-5min', 'agente3-hace-1h', 'contactos-hace-2-dias']);
  });

  it('un proceso que empezó antes pero terminó después va más arriba', () => {
    const sorted = sortProcessCenterItems([
      item({ id: 'empezo-despues-termino-antes', kind: 'contactSearch', startedAtMs: NOW - 10 * MIN, finishedAtMs: NOW - 8 * MIN }),
      item({ id: 'empezo-antes-termino-despues', kind: 'agentRun', startedAtMs: NOW - 40 * MIN, finishedAtMs: NOW - 2 * MIN }),
    ]);
    assert.deepEqual(ids(sorted), ['empezo-antes-termino-despues', 'empezo-despues-termino-antes']);
  });

  it('si un terminado no trae fecha de cierre, se usa la de inicio (no se deja fuera)', () => {
    const sorted = sortProcessCenterItems([
      item({ id: 'cierre-hace-20', finishedAtMs: NOW - 20 * MIN, startedAtMs: NOW - 25 * MIN }),
      item({ id: 'sin-cierre-inicio-hace-10', kind: 'bulkSearch', finishedAtMs: null, startedAtMs: NOW - 10 * MIN }),
      item({ id: 'cierre-hace-5', kind: 'firstContact', finishedAtMs: NOW - 5 * MIN, startedAtMs: NOW - 6 * MIN }),
    ]);
    assert.deepEqual(ids(sorted), ['cierre-hace-5', 'sin-cierre-inicio-hace-10', 'cierre-hace-20']);
  });

  it('en empate manda el orden de tipo de antes y, dentro del mismo tipo, el orden recibido', () => {
    const at = NOW - 3 * MIN;
    const sorted = sortProcessCenterItems([
      item({ id: 'agente-ia', kind: 'agentRun', finishedAtMs: at }),
      item({ id: 'masiva', kind: 'bulkSearch', finishedAtMs: at }),
      item({ id: 'contactos-1', kind: 'contactSearch', finishedAtMs: at }),
      item({ id: 'contactos-2', kind: 'contactSearch', finishedAtMs: at }),
      item({ id: 'agente-3', kind: 'firstContact', finishedAtMs: at }),
    ]);
    assert.deepEqual(ids(sorted), ['agente-3', 'contactos-1', 'contactos-2', 'masiva', 'agente-ia']);
  });

  it('no cambia la lista recibida', () => {
    const input = [item({ id: 'a', finishedAtMs: 1 }), item({ id: 'b', finishedAtMs: 2 })];
    sortProcessCenterItems(input);
    assert.deepEqual(ids(input), ['a', 'b']);
  });
});

describe('las fechas de cada tipo', () => {
  const agentRun = (over: Partial<AgentRun>): AgentRun => ({
    clientRequestId: 'run-1',
    title: 'México · Retail',
    status: 'succeeded',
    createdAtMs: NOW - 30 * MIN,
    startedAtMs: NOW - 29 * MIN,
    finishedAtMs: NOW - 5 * MIN,
    batchId: null,
    redirectPath: null,
    candidateCount: null,
    message: null,
    detached: false,
    ...over,
  });

  it('Agente IA: cierre e inicio; sin inicio, la fecha de creación', () => {
    assert.deepEqual(agentRunProcessItem(agentRun({})), {
      kind: 'agentRun',
      id: 'run-1',
      finished: true,
      finishedAtMs: NOW - 5 * MIN,
      startedAtMs: NOW - 29 * MIN,
    });
    assert.equal(agentRunProcessItem(agentRun({ status: 'queued', startedAtMs: null, finishedAtMs: null })).startedAtMs, NOW - 30 * MIN);
  });

  it('Agente IA en cola o en curso es no terminado aunque traiga un cierre viejo', () => {
    for (const status of ['queued', 'running'] as const) {
      const view = agentRunProcessItem(agentRun({ status, finishedAtMs: NOW - 90 * MIN }));
      assert.equal(view.finished, false);
      assert.equal(view.finishedAtMs, null);
    }
  });

  it('Agente 3 y Buscar contactos: cierre e inicio', () => {
    const fc = { id: 'fc-1', status: 'failed', startedAtMs: 10, finishedAtMs: 20 } as FirstContactRun;
    assert.deepEqual(firstContactProcessItem(fc), { kind: 'firstContact', id: 'fc-1', finished: true, finishedAtMs: 20, startedAtMs: 10 });
    const cs = { id: 'cs-1', status: 'running', startedAtMs: 30, finishedAtMs: 40 } as ContactSearchRun;
    assert.deepEqual(contactSearchProcessItem(cs), { kind: 'contactSearch', id: 'cs-1', finished: false, finishedAtMs: null, startedAtMs: 30 });
  });

  it('Masiva: completedAt / createdAt; en curso o en pausa, no terminada', () => {
    const base = { id: 'bulk-1', createdAt: '2026-12-08T10:00:00.000Z', completedAt: '2026-12-08T11:00:00.000Z' };
    const done = bulkSearchProcessItem({ ...base, status: 'completed' } as BulkSearchView);
    assert.deepEqual(done, {
      kind: 'bulkSearch',
      id: 'bulk-1',
      finished: true,
      finishedAtMs: Date.parse('2026-12-08T11:00:00.000Z'),
      startedAtMs: Date.parse('2026-12-08T10:00:00.000Z'),
    });
    for (const status of ['running', 'paused'] as const) {
      assert.equal(bulkSearchProcessItem({ ...base, status } as BulkSearchView).finished, false);
    }
  });
});

describe('el Centro de procesos usa una sola lista (estático)', () => {
  const TRAY = read('components/prospect-batches/agent-runs-tray/agent-runs-tray.tsx');

  it('ordena el DOM con sortProcessCenterItems y hace un solo .map', () => {
    assert.match(TRAY, /const orderedItems = sortProcessCenterItems\(\[/);
    assert.match(TRAY, /\{orderedItems\.map\(\(item\) => \{/);
    assert.doesNotMatch(TRAY, /<FirstContactRunRows|<ContactSearchRunRows|<BulkSearchRows/);
    assert.doesNotMatch(TRAY, /(?<![a-z-])order-\d|style=\{\{ order/);
  });

  it('la continuación de Apollo va de primera, antes de la lista ordenada', () => {
    const continuation = TRAY.indexOf('<WizardApolloContinuationPanel');
    const list = TRAY.indexOf('{orderedItems.map(');
    assert.ok(continuation > 0 && continuation < list);
  });

  it('el aviso de error de la masiva va al final de la lista', () => {
    const list = TRAY.indexOf('{orderedItems.map(');
    const errorRow = TRAY.indexOf('{bulk.error && <BulkSearchErrorRow');
    const closeUl = TRAY.indexOf('</ul>', list);
    assert.ok(errorRow > list && errorRow < closeUl);
  });

  it('el panel mide 420 px y las notificaciones siguen en 340 px', () => {
    assert.match(TRAY, /w-\[min\(420px,calc\(100vw-1rem\)\)\]/);
    assert.doesNotMatch(TRAY, /min\(340px/);
    const BELL = read('components/notifications/notification-bell.tsx');
    assert.match(BELL, /w-\[min\(340px,calc\(100vw-1\.5rem\)\)\]/);
  });

  it('los títulos pasan a 2 líneas (sin truncate) y «Buscar contactos» muestra hasta 3 líneas de detalle', () => {
    const rows: Record<string, string> = {
      tray: TRAY,
      firstContact: read('components/first-call/first-contact-run-rows.tsx'),
      contactSearch: read('components/contact-enrichment/contact-search-run-rows.tsx'),
      bulk: read('components/prospect-batches/bulk-search/bulk-search-rows.tsx'),
    };
    for (const [name, source] of Object.entries(rows)) {
      assert.match(source, /<Text size="sm" weight="medium" className="line-clamp-2 break-words" title=\{/, `${name}: título en 2 líneas`);
      assert.doesNotMatch(source, /<Text size="sm" weight="medium" truncate/, `${name}: sin truncate en el título`);
    }
    assert.match(rows.contactSearch, /line-clamp-3 whitespace-pre-line/);
  });
});
