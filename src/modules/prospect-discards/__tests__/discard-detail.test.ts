import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDiscardedProspectExtras, collectEvidenceUrls, findHubSpotCompanyId } from '../discard-detail';

test('toma el ID de HubSpot de la candidata antes que el de la evidencia', () => {
  const extras = buildDiscardedProspectExtras({
    candidate: { matched_hubspot_company_id: '123', website: ' acme.com ', employee_count: 40 },
    evidence: { hubspotCompanyId: '999' },
  });
  assert.equal(extras.hubspotCompanyId, '123');
  assert.equal(extras.website, 'acme.com');
  assert.equal(extras.employeeCount, 40);
});

test('sin candidata, encuentra el ID de HubSpot anidado en la evidencia', () => {
  const extras = buildDiscardedProspectExtras({ candidate: null, evidence: { matches: [{ hubspot_company_id: 456 }] } });
  assert.equal(extras.hubspotCompanyId, '456');
  assert.equal(extras.legalName, null);
});

test('ignora IDs que no son numéricos', () => {
  assert.equal(findHubSpotCompanyId({ hubspot_company_id: 'abc' }), null);
});

test('junta sólo enlaces https, sin repetir y con tope', () => {
  const urls = collectEvidenceUrls({
    a: 'https://x.com/1',
    b: ['https://x.com/1', 'http://inseguro.com', 'https://x.com/2'],
    c: Array.from({ length: 10 }, (_, i) => `https://y.com/${i}`),
  });
  assert.ok(urls.includes('https://x.com/1'));
  assert.ok(!urls.includes('http://inseguro.com'));
  assert.equal(new Set(urls).size, urls.length);
  assert.ok(urls.length <= 6);
});

test('lee la descripción pública del enriquecimiento', () => {
  const extras = buildDiscardedProspectExtras({
    candidate: { metadata: { enrichment: { web: { public_description: { text: 'Fabrica cosas' } } } } },
    evidence: null,
  });
  assert.equal(extras.description, 'Fabrica cosas');
});
