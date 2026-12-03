/**
 * Ficha de empresa (propuesta 02-12) — la línea «agrega otros dominios o LinkedIn» al final del
 * aviso: sólo desde una empresa, sólo con 0 contactos y sólo si falta algo.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { buildContactSearchNotice, contactSearchProfileHint, type ContactSearchRun } from '../contact-search-runs-store';
import type { RunAutomaticContactEnrichmentForRequestResult } from '../automatic-routing-action-core';

function result(over: Partial<RunAutomaticContactEnrichmentForRequestResult> = {}): RunAutomaticContactEnrichmentForRequestResult {
  return {
    success: true,
    status: 'fallback_executed' as RunAutomaticContactEnrichmentForRequestResult['status'],
    automaticRoutingEnabled: true,
    fallbackExecuted: true,
    attempt1AttemptId: 'a1',
    attempt2AttemptId: null,
    blockedReason: null,
    reusedExistingCandidates: 0,
    providerCandidatesCreated: { apollo: 0, lusha: 0 },
    failedProviders: [],
    accountProfileGaps: { accountId: 'acc-1', missing: ['additional_domains', 'linkedin'], canEdit: true },
    ...over,
  };
}

function run(over: Partial<ContactSearchRun> = {}): ContactSearchRun {
  return {
    id: 'r1',
    requestId: 'q1',
    accountId: 'acc-1',
    companyName: 'Comercial Castro',
    status: 'succeeded',
    startedAtMs: 0,
    finishedAtMs: 1,
    found: 0,
    message: null,
    detached: false,
    fromAccount: true,
    result: result(),
    ...over,
  };
}

describe('línea de completar datos', () => {
  it('desde la empresa, 0 contactos y faltan datos: aparece con «Agregar»', () => {
    const hint = contactSearchProfileHint(run());
    assert.equal(hint?.accountId, 'acc-1');
    assert.equal(hint?.editField, 'additional_domains');
    assert.match(hint?.text ?? '', /otros dominios o tiene página de LinkedIn/);
    assert.ok(buildContactSearchNotice(run()).profileHint);
  });
  it('sin permiso para editar: la línea va sin «Agregar»', () => {
    const hint = contactSearchProfileHint(run({ result: result({ accountProfileGaps: { accountId: 'acc-1', missing: ['linkedin'], canEdit: false } }) }));
    assert.equal(hint?.editField, null);
    assert.match(hint?.text ?? '', /LinkedIn/);
  });
  it('con 1 o más contactos: no cambia el mensaje', () => {
    assert.equal(contactSearchProfileHint(run({ result: result({ providerCandidatesCreated: { apollo: 1, lusha: 0 } }) })), null);
    assert.equal(contactSearchProfileHint(run({ result: result({ hubspotFirstCandidates: 2 }) })), null);
  });
  it('no lanzada desde una empresa, de un lote o con los datos completos: nada', () => {
    assert.equal(contactSearchProfileHint(run({ fromAccount: false })), null);
    assert.equal(contactSearchProfileHint(run({ quiet: true })), null);
    assert.equal(contactSearchProfileHint(run({ result: result({ accountProfileGaps: { accountId: 'acc-1', missing: [], canEdit: true } }) })), null);
    assert.equal(contactSearchProfileHint(run({ result: result({ accountProfileGaps: undefined }) })), null);
  });
  it('búsqueda fallida: nada', () => {
    assert.equal(buildContactSearchNotice(run({ status: 'failed', message: 'x' })).profileHint, undefined);
  });
});
