import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RUMBO_BULK_CHAIN_MAX_WAITS, decideRumboBulkChain, parseRumboBulkChainRequest } from '../rumbo-bulk-server-chain';

describe('Rumbo por lotes — la cadena del servidor (se puede cerrar la pestaña)', () => {
  it('sigue sin esperar tras correr una empresa; espera si ya hay 2 corriendo; para al terminar', () => {
    assert.deepEqual(decideRumboBulkChain({ ok: true, next: 'continue' }, 3), { kind: 'chain', delayMs: 0, consecutiveWaits: 0 });
    assert.deepEqual(decideRumboBulkChain({ ok: true, next: 'wait' }, 0), { kind: 'chain', delayMs: 15_000, consecutiveWaits: 1 });
    assert.deepEqual(decideRumboBulkChain({ ok: true, next: 'done' }, 0), { kind: 'stop', reason: 'done' });
    assert.deepEqual(decideRumboBulkChain({ ok: false }, 0), { kind: 'stop', reason: 'failed' });
    assert.deepEqual(decideRumboBulkChain({ ok: true, next: 'wait' }, RUMBO_BULK_CHAIN_MAX_WAITS), { kind: 'stop', reason: 'too_many_waits' });
  });

  it('el pedido sólo acepta un id válido y acota la espera', () => {
    assert.equal(parseRumboBulkChainRequest({ runId: 'x' }), null);
    assert.deepEqual(parseRumboBulkChainRequest({ runId: '11111111-1111-4111-8111-111111111111', delayMs: 999_999, consecutiveWaits: -2 }), {
      runId: '11111111-1111-4111-8111-111111111111',
      consecutiveWaits: 0,
      delayMs: 30_000,
    });
  });
});
