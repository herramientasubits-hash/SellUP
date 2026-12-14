/**
 * FEEDBACK 11-12 (México Retail, GRUPO TRACSA) — las fuentes públicas piden el chequeo
 * canónico de duplicados cuando su chequeo comercial no encuentra nada.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveStructuredCanonicalOpinion } from '@/server/agents/prospecting-toolkit/structured-source-canonical-dedupe';
import type { DuplicateCheckResult, DuplicateMatch } from '@/server/agents/prospecting-toolkit/types';

function result(matches: DuplicateMatch[], extra: Partial<DuplicateCheckResult> = {}): DuplicateCheckResult {
  return {
    status: 'possible_duplicate',
    confidence: 0,
    input: { name: 'GRUPO TRACSA', domain: 'grupotracsa.mx', countryCode: 'MX' },
    matches,
    summary: 'x',
    checkedSources: ['sellup', 'hubspot'],
    ...extra,
  };
}

const sameBrand: DuplicateMatch = {
  source: 'hubspot',
  status: 'possible_duplicate',
  confidence: 65,
  matchedId: '1066312943',
  matchedName: 'Tracsa Cat',
  matchedDomain: 'tracsa.com.mx',
  reason: 'Misma marca en HubSpot y mismo país, con otro dominio: "Tracsa Cat" (tracsa.com.mx)',
};

describe('fuentes públicas — segunda opinión canónica', () => {
  it('GRUPO TRACSA: misma marca y país en HubSpot ⇒ posible duplicado', () => {
    const opinion = resolveStructuredCanonicalOpinion(result([sameBrand]));
    assert.equal(opinion.verdict, 'possible');
    assert.match(opinion.summary ?? '', /Tracsa Cat/);
    assert.equal(opinion.matches.length, 1);
  });

  it('dominio exacto de una ficha tomada ⇒ ya existe', () => {
    const opinion = resolveStructuredCanonicalOpinion(
      result([{ ...sameBrand, status: 'existing_in_hubspot', confidence: 92, matchedDomain: 'grupotracsa.mx', reason: 'Dominio exacto' }]),
    );
    assert.equal(opinion.verdict, 'duplicate');
  });

  it('cuenta de SellUp con el mismo dominio ⇒ ya existe', () => {
    const opinion = resolveStructuredCanonicalOpinion(
      result([{ source: 'sellup', status: 'existing_in_sellup', confidence: 95, matchedId: 'acc-1', matchedDomain: 'grupotracsa.mx', reason: 'Mismo dominio en SellUp' }]),
    );
    assert.equal(opinion.verdict, 'duplicate');
  });

  it('ficha libre ⇒ entra con `hubspot_free_pool` para enlazarse al aprobar', () => {
    const opinion = resolveStructuredCanonicalOpinion(
      result(
        [{ ...sameBrand, status: 'new_candidate', confidence: 92, matchedDomain: 'grupotracsa.mx', reason: 'libre' }],
        { status: 'new_candidate', hubspotFreeToTake: { hubspotCompanyId: '99', reason: 'recycled', ownerId: '7' } },
      ),
    );
    assert.equal(opinion.verdict, 'free');
    assert.deepEqual(opinion.hubspotFreePool, { company_id: '99', reason: 'recycled', owner_id: '7' });
  });

  it('error, sin revisar o sin coincidencias ⇒ manda el chequeo comercial', () => {
    assert.equal(resolveStructuredCanonicalOpinion(null).verdict, 'none');
    assert.equal(resolveStructuredCanonicalOpinion(result([], { status: 'error' })).verdict, 'none');
    assert.equal(resolveStructuredCanonicalOpinion(result([], { status: 'new_candidate' })).verdict, 'none');
  });

  it('el escritor lo pide sólo cuando el comercial no encontró nada y guarda la ficha libre', () => {
    const writer = readFileSync('src/server/agents/prospecting-toolkit/structured-source-candidate-writer.ts', 'utf8');
    assert.match(writer, /if \(hubspotMatchStatus === 'no_match'\) \{\s*const canonical = await checkCompanyDuplicate\(/);
    assert.match(writer, /hubspot_free_pool: p\.hubspotFreePool/);
  });
});
