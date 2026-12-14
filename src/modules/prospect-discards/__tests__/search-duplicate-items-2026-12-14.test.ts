import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importDuplicateToItem, isDuplicateCandidate, resolveSearchDuplicateReason } from '../import-duplicate-items';

test('los duplicados de cualquier búsqueda entran a Descartadas', () => {
  assert.equal(isDuplicateCandidate({ status: 'duplicate' }), true);
  assert.equal(isDuplicateCandidate({ status: 'needs_review' }), false);
});

test('motivo: ya existe en HubSpot, con la frase del chequeo', () => {
  const r = resolveSearchDuplicateReason({ duplicate_check: { status: 'existing_in_hubspot', summary: '"Mitta" ya existe en HubSpot CRM.' } });
  assert.equal(r.disposition, 'hubspot_duplicate');
  assert.equal(r.reasonDetail, '"Mitta" ya existe en HubSpot CRM.');
});

test('motivo: otro vendedor la tiene', () => {
  assert.equal(resolveSearchDuplicateReason({ global_identity_claim_conflict: true }).reasonDetail, 'Otro vendedor ya tiene esta empresa en SellUp.');
});

test('el ítem de búsqueda no dice «al importar»', () => {
  const item = importDuplicateToItem({
    id: 'c1', batch_id: 'b1', batch: null, name: 'Mitta', domain: 'mitta.cl', country_code: 'CL', industry: null,
    source_primary: 'web_ai', status: 'duplicate', created_at: '2026-12-14', updated_at: '2026-12-14',
    metadata: { duplicate_check: { status: 'existing_in_sellup' } },
  });
  assert.equal(item.disposition, 'sellup_duplicate');
  assert.doesNotMatch(item.sendToReviewBlockedReason ?? '', /importar/);
});
