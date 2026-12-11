// Dueña 10-12 — «no hay forma de ver cómo va el rescate con IA»: su panel, igual al de Rumbo.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  RESCUE_IDLE_FINISHED_MS,
  rescueOutcomeOf,
  summarizeRescueProgress,
  type RescueDecidedRow,
} from '../rescue-progress';

const START = Date.parse('2026-12-11T01:00:00.000Z');
const at = (minutes: number) => new Date(START + minutes * 60_000).toISOString();
const decided = (batchId: string, name: string, status: string, decision: string | null, minute: number): RescueDecidedRow => ({
  batchId,
  name,
  status,
  decision,
  decidedAt: at(minute),
});

describe('rescate con IA · qué pasó con cada empresa', () => {
  it('a revisión manda sobre la decisión; las que pasaron sin lugar van al banco', () => {
    assert.equal(rescueOutcomeOf('sent_to_review', 'admit'), 'to_review');
    assert.equal(rescueOutcomeOf('sent_to_review', 'data_completed'), 'to_review');
    assert.equal(rescueOutcomeOf('discarded', 'admit'), 'banked');
    assert.equal(rescueOutcomeOf('discarded', 'reassign'), 'banked');
    assert.equal(rescueOutcomeOf('discarded', 'duplicate'), 'duplicate');
    assert.equal(rescueOutcomeOf('discarded', 'possible_duplicate'), 'duplicate');
    assert.equal(rescueOutcomeOf('discarded', 'discard'), 'discarded');
    assert.equal(rescueOutcomeOf('discarded', 'unchanged'), 'unchanged');
  });

  it('sin veredicto (en curso o para reintentar) no cuenta como revisada', () => {
    assert.equal(rescueOutcomeOf('discarded', 'retryable'), null);
    assert.equal(rescueOutcomeOf('discarded', 'in_progress'), null);
    assert.equal(rescueOutcomeOf('discarded', null), null);
  });
});

describe('rescate con IA · el avance', () => {
  const personByBatch = { b1: 'Carla', b2: 'Rocío' };

  it('cuenta por resultado y por persona, y saca el porcentaje sobre revisadas + pendientes', () => {
    const view = summarizeRescueProgress({
      decided: [
        decided('b1', 'Viamar', 'discarded', 'duplicate', 1),
        decided('b1', 'Acme', 'sent_to_review', 'admit', 2),
        decided('b2', 'Beta', 'discarded', 'admit', 3),
      ],
      pending: [{ batchId: 'b2', reviewing: true }],
      personByBatch,
      startedAtMs: START,
      nowMs: START + 4 * 60_000,
    });
    assert.equal(view.processed, 3);
    assert.equal(view.pending, 1);
    assert.equal(view.reviewing, 1);
    assert.deepEqual(view.outcomes, { to_review: 1, banked: 1, duplicate: 1, discarded: 0, unchanged: 0 });
    assert.equal(view.percent, 75);
    assert.equal(view.finished, false);
    assert.deepEqual(view.people.map((p) => p.name), ['Carla', 'Rocío']);
    assert.equal(view.people[1].pending, 1);
    assert.equal(view.recent[0].name, 'Beta');
    assert.equal(view.lastActivityAt, at(3));
  });

  it('ignora lo decidido antes de lanzar el rescate', () => {
    const view = summarizeRescueProgress({
      decided: [decided('b1', 'Vieja', 'discarded', 'discard', -5)],
      pending: [],
      personByBatch,
      startedAtMs: START,
      nowMs: START + 60_000,
    });
    assert.equal(view.processed, 0);
    assert.equal(view.recent.length, 0);
  });

  it('🔴 termina sólo sin nada en curso y tras un rato sin revisiones nuevas', () => {
    const base = { decided: [decided('b1', 'Acme', 'sent_to_review', 'admit', 1)], personByBatch, startedAtMs: START };
    const lastMs = START + 60_000;
    assert.equal(summarizeRescueProgress({ ...base, pending: [], nowMs: lastMs + RESCUE_IDLE_FINISHED_MS - 1 }).finished, false);
    assert.equal(summarizeRescueProgress({ ...base, pending: [], nowMs: lastMs + RESCUE_IDLE_FINISHED_MS }).finished, true);
    assert.equal(
      summarizeRescueProgress({ ...base, pending: [{ batchId: 'b1', reviewing: true }], nowMs: lastMs + 10 * RESCUE_IDLE_FINISHED_MS }).finished,
      false,
    );
  });

  it('sin responsable conocido, se agrupa aparte', () => {
    const view = summarizeRescueProgress({ decided: [], pending: [{ batchId: 'zz', reviewing: false }], personByBatch, startedAtMs: START, nowMs: START });
    assert.equal(view.people[0].name, 'Sin responsable');
  });
});

describe('rescate con IA · cableado del panel', () => {
  const root = path.resolve(__dirname, '../../../..');
  const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

  it('🔴 la ruta del avance es sólo para administradores activos y sólo lee', () => {
    const route = read('src/app/api/claude-rescue/progress/route.ts');
    assert.match(route, /if \(me\.access_status !== 'active' \|\| !isAdmin\) return NextResponse\.json\(\{ error: 'forbidden' \}/);
    assert.ok(route.indexOf('!isAdmin') < route.indexOf('readRescueProgress(since, now)'));
    const server = read('src/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-progress.server.ts');
    assert.doesNotMatch(server, /\.(update|insert|upsert|delete)\(/);
  });

  it('🔴 un solo sondeo: lo conduce el Centro de procesos; el panel y el botón sólo leen', () => {
    const tray = read('src/components/prospect-batches/agent-runs-tray/agent-runs-tray.tsx');
    assert.match(tray, /useRescueProgressDriver\(rescueRun\);/);
    assert.match(tray, /<RescueProgressGlobalHost \/>/);
    assert.match(tray, /<RescueRunRow run=\{rescueRun\} view=\{rescueView\} onNavigate=\{close\} \/>/);
    for (const file of ['src/components/prospects/rescue-progress-panel.tsx', 'src/components/prospects/rescue-discarded-button.tsx']) {
      assert.doesNotMatch(read(file), /useRescueProgressDriver/);
    }
  });

  it('el panel es el de Rumbo: ChatPanel, la espera de la IA y minimizar al Centro de procesos', () => {
    const panel = read('src/components/prospects/rescue-progress-panel.tsx');
    assert.match(panel, /<ChatPanel/);
    assert.match(panel, /<AiAnalyzingState/);
    assert.match(panel, /onMinimize=\{working \? minimize : undefined\}/);
    assert.match(panel, /onOpenChange=\{\(next\) => \(!next && working \? minimize\(\) : onOpenChange\(next\)\)\}/);
  });

  it('el botón recuerda el rescate desde antes de lanzarlo y abre su panel; en curso, sólo lo abre', () => {
    const button = read('src/components/prospects/rescue-discarded-button.tsx');
    assert.ok(button.indexOf('const startedAtMs = Date.now();') < button.indexOf('await rescueDiscardedWithClaudeAction()'));
    assert.match(button, /startRescueRun\(\{ startedAtMs, companies: result\.companies, batches: result\.batches \}\);\s*requestOpenRescuePanel\(\);/);
    assert.match(button, /if \(working\) \{\s*requestOpenRescuePanel\(\);\s*return;\s*\}/);
  });
});
