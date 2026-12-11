/**
 * FEEDBACK 11-12 (Cemex / El Puerto de Liverpool, búsqueda México) — el camino Lusha
 * tiraba la ficha LIBRE de HubSpot: el candidato decía «Sin coincidencias» aunque la
 * empresa ya estaba en HubSpot (reciclada). Ahora guarda y muestra lo mismo que el
 * escritor del Agente 1: `metadata.hubspot_free_pool`, el resumen «ya está en HubSpot,
 * libre…», la coincidencia `new_candidate` y `free_to_take` en Validación.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLushaDuplicateCheckMetadata,
  buildLushaHubSpotFreePoolMetadata,
  buildLushaValidationMetadata,
  resolveLushaCandidateDuplicateState,
} from '@/server/prospect-batches/lusha-pending-review';
import type { DuplicateCheckResult, DuplicateMatch } from '@/server/agents/prospecting-toolkit/types';
import type { DuplicateGuardMatch } from '@/server/agents/prospecting-toolkit/active-candidate-identity-guard';

const NO_GUARD: DuplicateGuardMatch = {
  matched: false,
  reason: null,
  matchedCandidateId: null,
  matchedDomain: null,
  matchedName: null,
};

const FREE_SUMMARY =
  '"Cemex" ya está en HubSpot, libre (reciclada (120 días sin avanzar)): no es de otro vendedor y al aprobar se enlaza a esa ficha.';

function freeMatch(): DuplicateMatch {
  return {
    source: 'hubspot',
    status: 'new_candidate',
    confidence: 92,
    matchedId: '531357207',
    matchedName: 'Cemex',
    matchedDomain: 'cemex.com',
    matchedWebsite: 'https://www.cemex.com',
    reason: 'Libre en HubSpot (reciclada (120 días sin avanzar)) — Dominio exacto coincide en HubSpot: cemex.com',
    hubspotFreeToTake: { hubspotCompanyId: '531357207', reason: 'recycled', ownerId: '101716819' },
  };
}

function dupResult(overrides: Partial<DuplicateCheckResult> = {}): DuplicateCheckResult {
  return {
    status: 'new_candidate',
    confidence: 0,
    input: { name: 'Cemex', domain: 'cemex.com' },
    matches: [],
    summary: 'Sin coincidencias',
    checkedSources: ['sellup', 'hubspot'],
    ...overrides,
  };
}

const FREE_RESULT = dupResult({
  matches: [freeMatch()],
  summary: FREE_SUMMARY,
  hubspotFreeToTake: { hubspotCompanyId: '531357207', reason: 'recycled', ownerId: '101716819' },
});

describe('Lusha · ficha LIBRE de HubSpot (FEEDBACK 11-12)', () => {
  it('sigue sin ser duplicado, pero la resolución conserva la ficha libre', () => {
    const r = resolveLushaCandidateDuplicateState(FREE_RESULT, NO_GUARD);
    assert.equal(r.dbDuplicateStatus, 'no_match');
    assert.equal(r.matchedHubspotCompanyId, null, 'una ficha libre no es «coincidencia en CRM»');
    assert.equal(r.hubspotFree?.toTake.hubspotCompanyId, '531357207');
    assert.equal(r.hubspotFree?.summary, FREE_SUMMARY);
    assert.equal(r.hubspotFree?.matchedName, 'Cemex');
  });

  it('el bloque duplicate_check dice «ya está en HubSpot, libre» y lista la ficha', () => {
    const meta = buildLushaDuplicateCheckMetadata(resolveLushaCandidateDuplicateState(FREE_RESULT, NO_GUARD));
    assert.equal(meta.summary, FREE_SUMMARY);
    const matches = meta.matches as Array<Record<string, unknown>>;
    assert.equal(matches.length, 1);
    assert.equal(matches[0].source, 'hubspot');
    assert.equal(matches[0].status, 'new_candidate');
    assert.equal(matches[0].matched_id, '531357207');
  });

  it('Validación lleva free_to_take sin matched_company_id', () => {
    const validation = buildLushaValidationMetadata(resolveLushaCandidateDuplicateState(FREE_RESULT, NO_GUARD));
    const hs = validation.hubspot_duplicate_check as Record<string, unknown>;
    assert.equal(hs.status, 'no_match');
    assert.equal(hs.matched_company_id, undefined);
    assert.equal(hs.matched_company_name, 'Cemex');
    assert.deepEqual(hs.free_to_take, { company_id: '531357207', reason: 'recycled', owner_id: '101716819' });
  });

  it('hubspot_free_pool tiene la misma forma que el escritor del Agente 1', () => {
    const r = resolveLushaCandidateDuplicateState(FREE_RESULT, NO_GUARD);
    assert.ok(r.hubspotFree);
    assert.deepEqual(buildLushaHubSpotFreePoolMetadata(r.hubspotFree), {
      company_id: '531357207',
      reason: 'recycled',
      owner_id: '101716819',
    });
  });

  it('ex cliente: lleva la marca de churn', () => {
    const churn = { churnedAt: '2025-03-01', reason: 'Presupuesto' };
    const r = resolveLushaCandidateDuplicateState(
      dupResult({
        matches: [{ ...freeMatch(), hubspotFreeToTake: { ...freeMatch().hubspotFreeToTake!, churn } }],
        summary: FREE_SUMMARY,
        hubspotFreeToTake: { hubspotCompanyId: '531357207', reason: 'recycled', ownerId: '101716819', churn },
      }),
      NO_GUARD,
    );
    assert.ok(r.hubspotFree);
    assert.deepEqual(buildLushaHubSpotFreePoolMetadata(r.hubspotFree).ex_customer, {
      churned_at: '2025-03-01',
      churn_reason: 'Presupuesto',
    });
  });

  it('sin ficha libre nada cambia: «Sin coincidencias» y sin hubspot_free_pool', () => {
    const r = resolveLushaCandidateDuplicateState(dupResult(), NO_GUARD);
    assert.equal(r.hubspotFree, null);
    const meta = buildLushaDuplicateCheckMetadata(r);
    assert.equal(meta.summary, 'Sin coincidencias');
    assert.deepEqual(meta.matches, []);
    const hs = buildLushaValidationMetadata(r).hubspot_duplicate_check as Record<string, unknown>;
    assert.equal(hs.free_to_take, undefined);
  });

  it('una ficha TOMADA por dominio sigue siendo duplicado exacto (sin aviso de libre)', () => {
    const taken: DuplicateMatch = { ...freeMatch(), status: 'existing_in_hubspot', hubspotFreeToTake: undefined, reason: 'Dominio exacto coincide en HubSpot: cemex.com' };
    const r = resolveLushaCandidateDuplicateState(dupResult({ status: 'existing_in_hubspot', matches: [taken] }), NO_GUARD);
    assert.equal(r.dbDuplicateStatus, 'exact_duplicate');
    assert.equal(r.hubspotFree, null);
  });
});
