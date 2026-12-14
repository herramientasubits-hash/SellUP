import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideFreePoolTaxIdPatch,
  FREE_POOL_TAX_ID_BACKFILL_KEY,
  type FreePoolTaxIdRow,
  type OfficialIdentityResult,
} from '../free-pool-tax-id-backfill';

const NOW = '2026-12-14T22:00:00.000Z';

const row = (over: Partial<FreePoolTaxIdRow> = {}): FreePoolTaxIdRow => ({
  id: 'c1',
  tax_identifier: null,
  legal_name: null,
  legal_status: null,
  metadata: { hubspot_free_pool: { hubspot_company_id: '123' }, duplicate_check: { status: 'new_candidate' } },
  ...over,
});

const identity = (over: Partial<OfficialIdentityResult> = {}): OfficialIdentityResult => ({
  strongIdentityAvailable: true,
  typedColumns: { tax_identifier: '76123456-7', tax_identifier_type: 'RUT', legal_name: 'ACME SPA', legal_status: 'active' },
  officialSourceMetadata: { status: 'matched', source_key: 'cl_sii_registry' },
  ...over,
});

test('identidad fuerte ⇒ escribe RUT, razón social y estado, y conserva el metadata', () => {
  const decision = decideFreePoolTaxIdPatch(row(), identity(), NOW);
  assert.equal(decision.kind, 'write');
  if (decision.kind !== 'write') return;
  assert.equal(decision.patch.tax_identifier, '76123456-7');
  assert.equal(decision.patch.tax_identifier_type, 'RUT');
  assert.equal(decision.patch.legal_name, 'ACME SPA');
  assert.equal(decision.patch.legal_status, 'active');
  assert.deepEqual(decision.patch.metadata.hubspot_free_pool, { hubspot_company_id: '123' });
  assert.deepEqual(decision.patch.metadata.duplicate_check, { status: 'new_candidate' });
  assert.deepEqual(decision.patch.metadata.official_source_enrichment, { status: 'matched', source_key: 'cl_sii_registry' });
  assert.deepEqual(decision.patch.metadata[FREE_POOL_TAX_ID_BACKFILL_KEY], { at: NOW, tax_identifier: '76123456-7' });
});

test('nunca pisa razón social ni estado legal que ya existen', () => {
  const decision = decideFreePoolTaxIdPatch(row({ legal_name: 'Propia SA', legal_status: 'x' }), identity(), NOW);
  assert.equal(decision.kind, 'write');
  if (decision.kind !== 'write') return;
  assert.equal('legal_name' in decision.patch, false);
  assert.equal('legal_status' in decision.patch, false);
});

test('ya tiene número fiscal ⇒ no toca nada', () => {
  assert.deepEqual(decideFreePoolTaxIdPatch(row({ tax_identifier: '1-9' }), identity(), NOW), {
    kind: 'skip',
    reason: 'already_has_tax_id',
  });
});

test('sin identidad o identidad débil ⇒ no escribe', () => {
  assert.deepEqual(decideFreePoolTaxIdPatch(row(), null, NOW), { kind: 'skip', reason: 'no_identity' });
  assert.deepEqual(decideFreePoolTaxIdPatch(row(), identity({ strongIdentityAvailable: false }), NOW), {
    kind: 'skip',
    reason: 'not_strong',
  });
  const noTax = identity({
    typedColumns: { tax_identifier: null, tax_identifier_type: null, legal_name: 'X', legal_status: null },
  });
  assert.deepEqual(decideFreePoolTaxIdPatch(row(), noTax, NOW), { kind: 'skip', reason: 'not_strong' });
});

test('metadata nulo ⇒ crea uno con la marca', () => {
  const decision = decideFreePoolTaxIdPatch(row({ metadata: null }), identity(), NOW);
  assert.equal(decision.kind, 'write');
  if (decision.kind !== 'write') return;
  assert.ok(decision.patch.metadata[FREE_POOL_TAX_ID_BACKFILL_KEY]);
});
