// Dueña 10-12 — una recuperación puntual de descartadas entrega todo lo rescatado al
// «Por revisar» del vendedor; la marca vence y sólo la mira el rescate con IA.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isDeliveryCapExemptBatch, isRescueRecoveryUncappedBatch, RESCUE_RECOVERY_UNCAPPED_KEY } from '../delivery-cap';

const root = path.resolve(__dirname, '../../../..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const NOW = Date.parse('2026-12-11T00:00:00Z');

describe('recuperación de descartadas sin tope', () => {
  it('vale mientras no venza', () => {
    const md = { [RESCUE_RECOVERY_UNCAPPED_KEY]: { by: 'x', until: '2026-12-18T00:00:00Z' } };
    assert.equal(isRescueRecoveryUncappedBatch(md, NOW), true);
    assert.equal(isRescueRecoveryUncappedBatch(md, Date.parse('2026-12-18T00:00:01Z')), false);
  });

  it('sin fecha de vencimiento válida no quita el tope', () => {
    assert.equal(isRescueRecoveryUncappedBatch({ [RESCUE_RECOVERY_UNCAPPED_KEY]: {} }, NOW), false);
    assert.equal(isRescueRecoveryUncappedBatch({ [RESCUE_RECOVERY_UNCAPPED_KEY]: { until: 'mañana' } }, NOW), false);
    assert.equal(isRescueRecoveryUncappedBatch({ [RESCUE_RECOVERY_UNCAPPED_KEY]: true }, NOW), false);
    assert.equal(isRescueRecoveryUncappedBatch(null, NOW), false);
    assert.equal(isRescueRecoveryUncappedBatch({ search_mode: 'apollo_two_round_adaptive' }, NOW), false);
  });

  it('no convierte la búsqueda en Árbol/Competidores/Proveedores', () => {
    const md = { [RESCUE_RECOVERY_UNCAPPED_KEY]: { until: '2026-12-18T00:00:00Z' } };
    assert.equal(isDeliveryCapExemptBatch(md), false);
  });

  it('cableado: el rescate con IA la mira al contar lugares', () => {
    const src = read('src/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-batch.server.ts');
    assert.match(src, /if \(isRescueRecoveryUncappedBatch\(\(batch as \{ metadata\?: unknown \} \| null\)\?\.metadata, Date\.now\(\)\)\) return null;/);
  });
});
