// Dueña 11-12 — «Rescatar con IA» es UNA pulsada: el barrido sigue solo por rondas
// internas hasta lanzar todas las búsquedas (antes arrancaba 17 de 51 y luego 12 de 37).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RESCUE_SWEEP_MAX_ROUNDS, parseRescueSweepRequest, shouldContinueSweep } from '../rescue-sweep-chain';
import { parseRescueContinuationRequest } from '../rescue-chain';

describe('barrido del rescate por rondas · pedido', () => {
  it('acepta una ronda válida y descarta quien no tenga forma de id', () => {
    assert.deepEqual(parseRescueSweepRequest({ kind: 'sweep', round: 1, triggeredBy: 'abc-123' }), { kind: 'sweep', round: 1, triggeredBy: 'abc-123' });
    assert.deepEqual(parseRescueSweepRequest({ kind: 'sweep', round: 2, triggeredBy: 'x y' }), { kind: 'sweep', round: 2, triggeredBy: null });
  });

  it('🔴 rechaza rondas fuera de rango y lo que no es un barrido', () => {
    assert.equal(parseRescueSweepRequest({ kind: 'sweep', round: 0, triggeredBy: null }), null);
    assert.equal(parseRescueSweepRequest({ kind: 'sweep', round: RESCUE_SWEEP_MAX_ROUNDS + 1, triggeredBy: null }), null);
    assert.equal(parseRescueSweepRequest({ kind: 'sweep', round: 1.5, triggeredBy: null }), null);
    assert.equal(parseRescueSweepRequest({ batchId: '00000000-0000-4000-8000-000000000000', continuation: 1, spentUsd: 0, triggeredBy: null }), null);
    assert.equal(parseRescueSweepRequest(null), null);
  });

  it('un pedido de barrido no pasa por una vuelta de lote (y al revés)', () => {
    assert.equal(parseRescueContinuationRequest({ kind: 'sweep', round: 1, triggeredBy: null }), null);
  });
});

describe('barrido del rescate por rondas · cuándo seguir', () => {
  it('sigue sólo si la ronda no alcanzó a lanzar todas y queda cupo', () => {
    assert.equal(shouldContinueSweep({ complete: false }, 1), true);
    assert.equal(shouldContinueSweep({ complete: true }, 1), false);
    assert.equal(shouldContinueSweep({ complete: false }, RESCUE_SWEEP_MAX_ROUNDS), false);
    assert.equal(shouldContinueSweep(null, 1), false);
  });
});

describe('barrido del rescate por rondas · cableado', () => {
  const root = path.resolve(__dirname, '../../../../../../..');
  const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
  const sweep = read('src/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-pending-sweep.server.ts');

  it('cada ronda deja de lanzar al vencer su tiempo y dice si alcanzó a todas', () => {
    assert.match(sweep, /if \(options\.deadlineMs !== undefined && Date\.now\(\) >= options\.deadlineMs\) break;/);
    assert.match(sweep, /complete: started\.length === perBatch\.size,/);
  });

  it('la ronda en segundo plano pide la siguiente si quedaron búsquedas', () => {
    assert.match(sweep, /if \(shouldContinueSweep\(result, params\.round\)\) \{\s*await triggerRescueSweep\(\{ round: params\.round \+ 1, triggeredBy: params\.triggeredBy \}\);/);
  });

  it('🔴 el botón corre una ronda corta y, si quedan, deja seguir el barrido solo', () => {
    const action = read('src/modules/prospect-discards/rescue-discarded-actions.ts');
    assert.match(action, /schedulePendingDiscardRescues\(\{ triggeredBy: me\.id, deadlineMs: Date\.now\(\) \+ RESCUE_SWEEP_ACTION_WINDOW_MS \}\)/);
    assert.match(action, /const continues = sweep\.complete \? true : await triggerRescueSweep\(\{ round: 1, triggeredBy: me\.id \}\);/);
  });

  it('🔴 la ruta de las vueltas atiende el barrido con la misma autorización (CRON_SECRET primero)', () => {
    const route = read('src/app/api/cron/claude-rescue-continuation/route.ts');
    const auth = route.indexOf('if (!auth.authorized)');
    const sweepAt = route.indexOf('const sweep = parseRescueSweepRequest(body);');
    assert.ok(auth > 0 && sweepAt > auth);
    assert.ok(sweepAt < route.indexOf('const parsed = parseRescueContinuationRequest(body);'));
    assert.match(route, /await runRescueSweepRound\(\{ round: sweep\.round, triggeredBy: sweep\.triggeredBy \}\);/);
  });

  it('el cron diario sigue igual: sin tiempo límite, lanza todo lo de 72 h', () => {
    const cron = read('src/app/api/cron/apollo-round-continuation/route.ts');
    assert.match(cron, /schedulePendingDiscardRescues\(\{ triggeredBy: null, sinceHours: 72 \}\)/);
  });
});
