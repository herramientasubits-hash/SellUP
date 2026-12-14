/**
 * FEEDBACK 14-12 (Chile, Seguros SURA / Bci Seguros) — una empresa con coincidencia
 * exacta (SellUp o HubSpot tomada) nunca queda en «Por revisar», aunque la etiqueta de
 * calidad se haya calculado antes del chequeo final de duplicados.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveDuplicateAwareCandidateStatus } from '@/server/agents/prospecting-toolkit/candidate-writer';

describe('escritor — duplicado exacto manda sobre la etiqueta de calidad', () => {
  it('exact_duplicate ⇒ duplicate', () => {
    assert.equal(resolveDuplicateAwareCandidateStatus('needs_review', 'exact_duplicate'), 'duplicate');
  });
  it('posible duplicado o sin coincidencia ⇒ se respeta la etiqueta', () => {
    assert.equal(resolveDuplicateAwareCandidateStatus('needs_review', 'possible_duplicate'), 'needs_review');
    assert.equal(resolveDuplicateAwareCandidateStatus('needs_review', 'no_match'), 'needs_review');
    assert.equal(resolveDuplicateAwareCandidateStatus('duplicate', 'no_match'), 'duplicate');
  });
  it('el escritor lo aplica antes de la completitud', () => {
    const writer = readFileSync('src/server/agents/prospecting-toolkit/candidate-writer.ts', 'utf8');
    assert.match(writer, /resolveCandidateStatusForCompleteness\(\s*resolveDuplicateAwareCandidateStatus\(candidateStatus, dbDuplicateStatus\),/);
  });
  it('fuentes de Chile/CO/MX: se completa el lote aunque la última vuelta no guarde nada', () => {
    const src = readFileSync('src/server/agents/prospecting-toolkit/incremental-search.ts', 'utf8');
    assert.match(src, /await countBatchCandidates\(adminSupabase, writerBatchId\)/);
    assert.match(src, /writerBatchId &&\s*batchHasCandidates &&/);
  });
});
