/**
 * Opción A (16-12) — el grupo por lotes en el navegador y lo que queda en el servidor.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { RumboBulkAnswers } from '../rumbo-bulk-core';
import { parseRumboBulkItemState, resetFailedLegs } from '../rumbo-bulk-item-state';
import {
  applyRumboBulkOutcome,
  buildRumboBulkGroupView,
  collectRumboBulkServerGroups,
  createRumboBulkLocalGroup,
  markRumboBulkItem,
  nextRumboBulkPositions,
  restoreRumboBulkGroup,
  retryRumboBulkItem,
} from '../rumbo-bulk-view';

const GROUP = '11111111-1111-4111-8111-111111111111';
const B1 = '22222222-2222-4222-8222-222222222222';
const B2 = '33333333-3333-4333-8333-333333333333';
const answers: RumboBulkAnswers = { mode: 'competitors', countryMode: 'each', countryCodes: [], additionalCriteriaRaw: null, catalogVersion: 'v1' };

function group(n = 3) {
  return createRumboBulkLocalGroup({
    id: GROUP,
    answers,
    createdAt: '2026-12-16T15:00:00.000Z',
    rows: Array.from({ length: n }, (_, i) => ({ hubspotId: null, name: `Empresa ${i + 1}` })),
  });
}

describe('el grupo en el navegador', () => {
  it('2 a la vez: entra la siguiente cuando una termina', () => {
    let g = group(3);
    assert.deepEqual(nextRumboBulkPositions(g), [0, 1]);
    g = markRumboBulkItem(markRumboBulkItem(g, 0, { status: 'running' }), 1, { status: 'running' });
    assert.deepEqual(nextRumboBulkPositions(g), []);
    g = applyRumboBulkOutcome(g, 0, { status: 'done', resolved: null, result: { legs: [] }, batchIds: [B1], error: null, note: null });
    assert.deepEqual(nextRumboBulkPositions(g), [2]);
  });

  it('una falla y las demás siguen; «Reintentar» relanza sólo esa con identidad nueva', () => {
    let g = group(2);
    const leg = { countryCode: 'CO', status: 'failed' as const, clientRequestId: 'old', batchId: null, candidateCount: null, message: 'x' };
    g = applyRumboBulkOutcome(g, 0, { status: 'failed', resolved: null, result: { legs: [leg] }, batchIds: [], error: 'falló', note: null });
    assert.deepEqual(nextRumboBulkPositions(g), [1]);
    g = retryRumboBulkItem(g, 0, () => 'new');
    assert.equal(g.items[0].status, 'pending');
    assert.equal(g.items[0].result?.legs?.[0].clientRequestId, 'new');
    assert.equal(g.items[0].result?.legs?.[0].status, 'pending');
    assert.equal(retryRumboBulkItem(g, 1, () => 'x'), g, 'sólo las que fallaron');
  });

  it('al recargar, lo que estaba «buscando» vuelve a la espera con la misma identidad', () => {
    const leg = { countryCode: 'CO', status: 'pending' as const, clientRequestId: 'same', batchId: null, candidateCount: null, message: null };
    const g = restoreRumboBulkGroup(markRumboBulkItem(group(1), 0, { status: 'running', result: { legs: [leg] } }));
    assert.equal(g.items[0].status, 'pending');
    assert.equal(g.items[0].result?.legs?.[0].clientRequestId, 'same');
  });

  it('resetFailedLegs no toca las corridas listas', () => {
    const result = resetFailedLegs(
      {
        legs: [
          { countryCode: 'CO', status: 'done', clientRequestId: 'a', batchId: B1, candidateCount: 3, message: null },
          { countryCode: 'PE', status: 'failed', clientRequestId: 'b', batchId: null, candidateCount: null, message: 'x' },
        ],
      },
      () => 'c',
    );
    assert.deepEqual(result?.legs?.map((l) => [l.status, l.clientRequestId]), [['done', 'a'], ['pending', 'c']]);
  });
});

describe('lo que llega del navegador se valida', () => {
  it('descarta posiciones, ids y países inválidos', () => {
    // Propuesta 17-12 (D2): las marcadas pasan todas; sólo queda la guarda técnica.
    assert.ok(parseRumboBulkItemState({ position: 25, input: { name: 'A' } }));
    assert.equal(parseRumboBulkItemState({ position: 1000, input: { name: 'A' } }), null);
    assert.equal(parseRumboBulkItemState({ position: 0, input: {} }), null);
    const state = parseRumboBulkItemState({
      position: 1,
      input: { hubspotId: '123', name: 'Bimbo' },
      resolved: { name: 'Bimbo', hubspotId: 'abc', countryCode: 'mexico', accountId: 'no-uuid', domains: ['BIMBO.COM'], aliases: [] },
      result: { legs: [{ countryCode: 'MX', status: 'weird', clientRequestId: 'x' }] },
    });
    assert.ok(state);
    assert.equal(state.resolved?.hubspotId, null);
    assert.equal(state.resolved?.countryCode, null);
    assert.equal(state.resolved?.accountId, null);
    assert.deepEqual(state.resolved?.domains, ['bimbo.com']);
    assert.equal(state.result?.legs?.[0].status, 'pending');
    assert.match(state.result?.legs?.[0].clientRequestId ?? '', /^[0-9a-f-]{36}$/);
  });
});

describe('lo que queda en el servidor (los lotes de cada empresa)', () => {
  const batches = [
    { id: B1, created_at: '2026-12-16T15:01:00Z', created_by: 'u1', metadata: { bulk_parent_id: GROUP, bulk_item: { mode: 'competitors', position: 0, total: 3, group_created_at: '2026-12-16T15:00:00.000Z', name: 'Empresa 1', country_code: 'CO' } } },
    { id: B2, created_at: '2026-12-16T15:02:00Z', created_by: 'u1', metadata: { bulk_parent_id: GROUP, bulk_item: { mode: 'competitors', position: 0, total: 3, name: 'Empresa 1', country_code: 'PE' } } },
    { id: 'otro', metadata: { search_mode: 'competitors' } },
  ];

  it('agrupa por grupo y por empresa (Competidores con varios países deja varias búsquedas)', () => {
    const groups = collectRumboBulkServerGroups(batches);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].total, 3);
    assert.deepEqual(groups[0].items.map((i) => [i.position, i.batchIds]), [[0, [B1, B2]]]);
  });

  it('en otro navegador se ven las que ya tienen búsqueda; en el que lo lanzó, todas', () => {
    const server = collectRumboBulkServerGroups(batches)[0];
    const remote = buildRumboBulkGroupView(server, null)!;
    assert.equal(remote.isLocal, false);
    assert.equal(remote.items.length, 1);
    let local = group(3);
    local = applyRumboBulkOutcome(local, 0, { status: 'done', resolved: null, result: { legs: [] }, batchIds: [B1], error: null, note: null });
    local = applyRumboBulkOutcome(local, 2, { status: 'not_found', resolved: null, result: null, batchIds: [], error: 'No encontré', note: null });
    const view = buildRumboBulkGroupView(server, local)!;
    assert.equal(view.isLocal, true);
    assert.deepEqual(view.items.map((i) => i.status), ['done', 'pending', 'not_found']);
    assert.deepEqual(view.items[0].batchIds, [B1, B2]);
    assert.equal(view.status, 'running');
    assert.equal(view.title, 'Competidores por lotes');
  });
});
