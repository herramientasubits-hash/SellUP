// Dueña 11-12 — la API corta en 1.000 filas: el botón «Rescatar con IA» no veía las 85
// descartadas más viejas de la recuperación («No hay descartadas que la IA pueda rescatar»).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DISPOSITIONS_PAGE_SIZE, RESCUABLE_DISPOSITIONS_MAX_ROWS, rescuableReasonCodes } from '../rescue-dispositions-read.server';

const root = path.resolve(__dirname, '../../../../../../..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
/** Sin comentarios: las guardas miran el código, no lo que cuenta la historia. */
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const RESCUE = 'src/server/agents/prospecting-toolkit/claude-classifier/rescue';

describe('descartadas rescatables · lectura por páginas', () => {
  it('🔴 páginas del tamaño que entrega la API, y varias por pasada', () => {
    assert.equal(DISPOSITIONS_PAGE_SIZE, 1_000);
    assert.ok(RESCUABLE_DISPOSITIONS_MAX_ROWS >= 5 * DISPOSITIONS_PAGE_SIZE);
  });

  it('🔴 recorre las páginas con orden estable y para en la última incompleta', () => {
    const reader = code(`${RESCUE}/rescue-dispositions-read.server.ts`);
    assert.match(reader, /for \(let from = 0; from < RESCUABLE_DISPOSITIONS_MAX_ROWS; from \+= DISPOSITIONS_PAGE_SIZE\)/);
    assert.match(reader, /\.order\('created_at', \{ ascending: false \}\)\s*\.order\('id', \{ ascending: false \}\)\s*\.range\(from, from \+ DISPOSITIONS_PAGE_SIZE - 1\)/);
    assert.match(reader, /if \(page\.length < DISPOSITIONS_PAGE_SIZE\) break;/);
    assert.doesNotMatch(reader, /\.limit\(/);
  });

  it('con el buscador de sitio apagado, sólo los motivos de siempre', () => {
    assert.ok(!rescuableReasonCodes(false).includes('missing_domain_final'));
    assert.ok(rescuableReasonCodes(true).includes('missing_domain_final'));
  });

  it('🔴 el botón y el panel leen con el mismo lector (ya no con un .limit que la API recorta)', () => {
    for (const file of ['rescue-pending-sweep.server.ts', 'rescue-progress.server.ts']) {
      assert.match(read(`${RESCUE}/${file}`), /await readRescuableDispositionRows\(/);
    }
    assert.doesNotMatch(code(`${RESCUE}/rescue-pending-sweep.server.ts`), /\.limit\(MAX_ROWS\)/);
  });
});
