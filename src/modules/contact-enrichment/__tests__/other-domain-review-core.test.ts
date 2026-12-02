// Propuesta 01-12 — «Descartar» desde el modo «otro dominio» y deshacer el descarte (vuelve al apartado).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runDiscardCandidate, runRestoreCandidateToReview, type CandidateRecord } from '../candidate-review-core';

function record(status: string, metadata: Record<string, unknown>, email: string | null = null): CandidateRecord {
  return { id: 'c1', status, email, enrichment_metadata: metadata } as unknown as CandidateRecord;
}

describe('candidatos de «otro dominio»', () => {
  it('se pueden descartar desde `other_domain_pending`', async () => {
    const patches: Array<Record<string, unknown>> = [];
    const result = await runDiscardCandidate('c1', 'Otro dominio', {
      actorId: 'u1',
      nowIso: '2026-12-02T00:00:00Z',
      loadCandidate: async () => record('other_domain_pending', { other_domain: { domain: 'x.com' } }),
      updateCandidate: async (_id, patch) => {
        patches.push(patch as unknown as Record<string, unknown>);
        return {};
      },
    });
    assert.equal(result.ok, true);
    assert.equal(patches[0].status, 'discarded');
  });

  it('deshacer el descarte sin correo → vuelve al apartado (other_domain_pending)', async () => {
    const patches: Array<Record<string, unknown>> = [];
    await runRestoreCandidateToReview('c1', {
      actorId: 'u1',
      nowIso: '2026-12-02T00:00:00Z',
      loadCandidate: async () => record('discarded', { other_domain: { domain: 'x.com' } }),
      updateCandidate: async (_id, patch) => {
        patches.push(patch as unknown as Record<string, unknown>);
        return {};
      },
    });
    assert.equal(patches[0].status, 'other_domain_pending');
  });

  it('un rechazado normal (o con correo) vuelve a «Por revisar» como siempre', async () => {
    for (const r of [record('discarded', {}), record('discarded', { other_domain: { domain: 'x.com' } }, 'a@x.com')]) {
      const patches: Array<Record<string, unknown>> = [];
      await runRestoreCandidateToReview('c1', {
        actorId: 'u1',
        nowIso: '2026-12-02T00:00:00Z',
        loadCandidate: async () => r,
        updateCandidate: async (_id, patch) => {
          patches.push(patch as unknown as Record<string, unknown>);
          return {};
        },
      });
      assert.equal(patches[0].status, 'pending_review');
    }
  });
});
