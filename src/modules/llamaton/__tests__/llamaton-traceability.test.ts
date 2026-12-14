import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeLlamatonAccountNotice } from '../llamaton-account-notice';
import { groupLlamatonRounds } from '../llamaton-history';

describe('llamatón · banner de la ficha', () => {
  it('sin bloque ⇒ nada', () => {
    assert.equal(describeLlamatonAccountNotice({}), null);
    assert.equal(describeLlamatonAccountNotice(null), null);
  });

  it('muestra estado previo, responsable anterior y descartada', () => {
    const notice = describeLlamatonAccountNotice({
      llamaton: {
        label: 'Llamatón 12/12',
        outcome: 'ready',
        previous_status: { archivedAt: null, salesStatus: 'not_interested', reason: 'Sin presupuesto', at: '2026-11-01T15:00:00Z' },
        previous_owner: { id: 'u-luis', name: 'Luis' },
        previously_discarded: null,
      },
    });
    assert.equal(notice?.title, 'Llegó por el Llamatón 12/12');
    assert.equal(notice?.pending, false);
    assert.match(notice!.lines[0]!, /«Sin presupuesto»/);
    assert.match(notice!.lines[1]!, /Era de Luis/);
  });

  it('pendiente de usuario ⇒ aviso de espera', () => {
    const notice = describeLlamatonAccountNotice({ llamaton: { label: 'Llamatón 12/12', outcome: 'pending_user', hubspot_owner_name: 'Pepe' } });
    assert.equal(notice?.pending, true);
    assert.match(notice!.lines[0]!, /Pepe/);
  });
});

describe('llamatón · historial de corridas', () => {
  it('agrupa rondas por corrida y deja el último resultado de cada empresa', () => {
    const r = (id: string, status: string) => ({ hubspotCompanyId: id, name: id, status, outcome: 'ready' });
    const runs = groupLlamatonRounds([
      { id: 'c1', createdAt: '2026-12-12T13:00:00Z', status: 'completed', errorMessage: null, metadata: { label: 'Llamatón 12/12', results: [r('1', 'error'), r('2', 'done')], finished: false, remaining: 1 } },
      { id: 'c1b', createdAt: '2026-12-12T13:05:00Z', status: 'completed', errorMessage: null, metadata: { chain_id: 'c1', label: 'Llamatón 12/12', results: [r('1', 'done')], finished: true, remaining: 0 } },
      { id: 'c0', createdAt: '2026-12-11T13:00:00Z', status: 'failed', errorMessage: 'option: falta', metadata: { label: 'Llamatón 11/12', results: [] } },
    ]);
    assert.deepEqual(runs.map((run) => run.id), ['c1', 'c0']);
    assert.equal(runs[0]!.rounds, 2);
    assert.equal(runs[0]!.finished, true);
    assert.deepEqual(runs[0]!.counts, { done: 2, held: 0, recent: 0, error: 0, gaveUp: 0 });
    assert.equal(runs[1]!.error, 'option: falta');
  });
});
