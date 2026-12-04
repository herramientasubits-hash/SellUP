/**
 * «Resumir con IA» una llamada (pedido de la dueña 04-12) — núcleo puro, sin red.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CALL_SUMMARY_MAX_TRANSCRIPT_CHARS,
  CALL_SUMMARY_TOOL,
  buildCallSummaryRequest,
  normalizeCallSummary,
  parseCallSummary,
  storedSummaryFromLog,
} from '../call-summary-core';

describe('pedido a Claude', () => {
  it('obliga a devolver el resumen por la herramienta y manda la transcripción', () => {
    const body = buildCallSummaryRequest('claude-x', 'Ana: Hola');
    assert.equal(body.model, 'claude-x');
    assert.deepEqual(body.tool_choice, { type: 'tool', name: CALL_SUMMARY_TOOL });
    assert.match(JSON.stringify(body.messages), /Ana: Hola/);
    assert.match(String(body.system), /no inventes/);
  });

  it('una transcripción muy larga se recorta y lo dice', () => {
    const body = buildCallSummaryRequest('m', 'a'.repeat(CALL_SUMMARY_MAX_TRANSCRIPT_CHARS + 500));
    const content = String(body.messages[0].content);
    assert.ok(content.length < CALL_SUMMARY_MAX_TRANSCRIPT_CHARS + 100);
    assert.match(content, /transcripción recortada/);
  });
});

describe('respuesta de Claude', () => {
  it('lee el resumen de la herramienta y limpia las listas', () => {
    const summary = parseCallSummary([
      { type: 'text', text: 'listo' },
      {
        type: 'tool_use',
        name: CALL_SUMMARY_TOOL,
        input: { overview: '  Hablaron de  licencias. ', keyPoints: ['200 personas', '', 3], nextSteps: Array.from({ length: 9 }, (_, i) => `p${i}`), objections: 'no' },
      },
    ]);
    assert.deepEqual(summary, {
      overview: 'Hablaron de licencias.',
      keyPoints: ['200 personas'],
      nextSteps: ['p0', 'p1', 'p2', 'p3', 'p4', 'p5'],
      objections: [],
    });
  });

  it('sin herramienta o sin frase general no hay resumen', () => {
    assert.equal(parseCallSummary([{ type: 'text', text: 'hola' }]), null);
    assert.equal(normalizeCallSummary({ overview: '  ', keyPoints: ['x'] }), null);
    assert.equal(normalizeCallSummary(null), null);
  });
});

describe('resumen guardado con su gasto', () => {
  it('se lee de metadata.call_summary del registro', () => {
    const stored = storedSummaryFromLog({
      metadata: { flow: 'call_summary', call_summary: { overview: 'Ok', keyPoints: [], nextSteps: ['Demo el lunes'], objections: [] } },
      model: 'claude-x',
      created_at: '2026-12-04T18:00:00Z',
    });
    assert.deepEqual(stored, {
      summary: { overview: 'Ok', keyPoints: [], nextSteps: ['Demo el lunes'], objections: [] },
      model: 'claude-x',
      generatedAt: '2026-12-04T18:00:00Z',
    });
  });

  it('un registro sin resumen no sirve', () => {
    assert.equal(storedSummaryFromLog(null), null);
    assert.equal(storedSummaryFromLog({ metadata: { flow: 'call_summary' }, created_at: '2026-12-04T18:00:00Z' }), null);
  });
});
