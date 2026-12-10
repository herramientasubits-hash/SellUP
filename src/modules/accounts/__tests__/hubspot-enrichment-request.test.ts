import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ENRICHMENT_REQUEST_LOCK_MS,
  decideEnrichmentOwnership,
  isEnrichmentRequestInFlight,
  missingEnrichmentFields,
  parseHubSpotCompanyReference,
  summarizeEnrichmentRequest,
  type EnrichmentSnapshot,
} from '../hubspot-enrichment-request';

const REQUESTER = 'user-requester';
const OTHER = 'user-other';

const EMPTY: EnrichmentSnapshot = {
  owner_id: null,
  tax_identifier: null,
  legal_name: null,
  country: null,
  industry: null,
  company_size: null,
  website: null,
  linkedin_url: null,
};

const FULL: EnrichmentSnapshot = {
  owner_id: REQUESTER,
  tax_identifier: 'LVP123456AB1',
  legal_name: 'LVP REAL ESTATE INVESTMENT S.A. DE C.V.',
  country: 'México',
  industry: 'Bienes raíces',
  company_size: '120',
  website: 'https://lvp.mx',
  linkedin_url: 'https://www.linkedin.com/company/lvp',
};

describe('enriquecer empresa de HubSpot — campos', () => {
  it('un texto en blanco cuenta como vacío', () => {
    assert.deepEqual(missingEnrichmentFields({ ...FULL, legal_name: '   ', company_size: null, linkedin_url: ' ' }), [
      'legal_name',
      'company_size',
      'linkedin_url',
    ]);
    assert.deepEqual(missingEnrichmentFields(FULL), []);
  });
});

describe('enriquecer empresa de HubSpot — responsable', () => {
  it('sin responsable antes y a nombre de quien pidió después: se le asignó', () => {
    assert.equal(
      decideEnrichmentOwnership({ ownerBefore: null, ownerAfter: REQUESTER, requesterId: REQUESTER }),
      'assigned_to_requester',
    );
  });

  it('ya era de quien pidió', () => {
    assert.equal(
      decideEnrichmentOwnership({ ownerBefore: REQUESTER, ownerAfter: REQUESTER, requesterId: REQUESTER }),
      'already_requester',
    );
  });

  it('de otra persona (o del dueño en HubSpot): no se le quita', () => {
    assert.equal(
      decideEnrichmentOwnership({ ownerBefore: OTHER, ownerAfter: OTHER, requesterId: REQUESTER }),
      'kept_other_owner',
    );
    assert.equal(
      decideEnrichmentOwnership({ ownerBefore: null, ownerAfter: OTHER, requesterId: REQUESTER }),
      'kept_other_owner',
    );
  });
});

describe('enriquecer empresa de HubSpot — pedido en curso', () => {
  const now = Date.parse('2026-11-17T12:00:00.000Z');
  const block = (status: string, startedMsAgo: number) => ({
    hubspot_enrichment_request: { status, started_at: new Date(now - startedMsAgo).toISOString() },
  });

  it('un pedido reciente en curso bloquea otro', () => {
    assert.equal(isEnrichmentRequestInFlight(block('running', 30_000), now), true);
  });

  it('uno viejo (caído) o ya terminado no bloquea', () => {
    assert.equal(isEnrichmentRequestInFlight(block('running', ENRICHMENT_REQUEST_LOCK_MS + 1), now), false);
    assert.equal(isEnrichmentRequestInFlight(block('completed', 1_000), now), false);
    assert.equal(isEnrichmentRequestInFlight(null, now), false);
    assert.equal(isEnrichmentRequestInFlight({}, now), false);
  });
});

describe('enriquecer empresa de HubSpot — resumen', () => {
  it('completó todo y quedó a nombre de quien pidió', () => {
    const summary = summarizeEnrichmentRequest({ before: EMPTY, after: FULL, requesterId: REQUESTER });
    assert.equal(summary.status, 'completed');
    assert.deepEqual(summary.filled, [
      'tax_identifier',
      'legal_name',
      'country',
      'industry',
      'company_size',
      'website',
      'linkedin_url',
    ]);
    assert.deepEqual(summary.stillMissing, []);
    assert.equal(summary.ownership, 'assigned_to_requester');
    assert.equal(
      summary.message,
      'Completé número fiscal, razón social, país, industria, tamaño, sitio web y LinkedIn. Quedó a tu nombre.',
    );
  });

  it('parcial: dice qué completó y qué no encontró', () => {
    const after = { ...FULL, tax_identifier: null, legal_name: null, linkedin_url: null };
    const summary = summarizeEnrichmentRequest({ before: EMPTY, after, requesterId: REQUESTER });
    assert.equal(summary.status, 'partial');
    assert.deepEqual(summary.filled, ['country', 'industry', 'company_size', 'website']);
    assert.deepEqual(summary.stillMissing, ['tax_identifier', 'legal_name', 'linkedin_url']);
    assert.equal(
      summary.message,
      'Completé país, industria, tamaño y sitio web. No encontré número fiscal, razón social y LinkedIn. Quedó a tu nombre.',
    );
  });

  it('nada encontrado y de otra persona: lo dice con su nombre', () => {
    const before = { ...EMPTY, owner_id: OTHER, country: 'México' };
    const summary = summarizeEnrichmentRequest({
      before,
      after: before,
      requesterId: REQUESTER,
      ownerName: 'Carla Pía',
    });
    assert.equal(summary.status, 'nothing_found');
    assert.deepEqual(summary.filled, []);
    assert.equal(summary.ownership, 'kept_other_owner');
    assert.equal(
      summary.message,
      'No encontré número fiscal, razón social, industria, tamaño, sitio web y LinkedIn en HubSpot ni en las fuentes oficiales. ' +
        'Sigue a nombre de Carla Pía: una empresa tiene un solo responsable.',
    );
  });

  it('ya tenía todo', () => {
    const summary = summarizeEnrichmentRequest({ before: FULL, after: FULL, requesterId: REQUESTER });
    assert.equal(summary.status, 'completed');
    assert.equal(summary.message, 'La empresa ya tenía todos sus datos. Ya estaba a tu nombre.');
  });
});

describe('enriquecer empresa de HubSpot — lo que se pega', () => {
  it('el ID solo, con espacios alrededor', () => {
    assert.deepEqual(parseHubSpotCompanyReference(' 55403069082 '), { ok: true, hubspotCompanyId: '55403069082' });
  });

  it('el enlace de la ficha de empresa (record/0-2 y company)', () => {
    assert.deepEqual(
      parseHubSpotCompanyReference('https://app.hubspot.com/contacts/4325874/record/0-2/55403069082/view/1'),
      { ok: true, hubspotCompanyId: '55403069082' },
    );
    assert.deepEqual(parseHubSpotCompanyReference('https://app.hubspot.com/contacts/4325874/company/55403069082'), {
      ok: true,
      hubspotCompanyId: '55403069082',
    });
  });

  it('enlace de contacto, texto suelto o vacío: dice qué pegar', () => {
    const contact = parseHubSpotCompanyReference('https://app.hubspot.com/contacts/4325874/record/0-1/987');
    assert.equal(contact.ok, false);
    if (!contact.ok) assert.match(contact.error, /contacto/);
    assert.equal(parseHubSpotCompanyReference('LVP Real Estate').ok, false);
    assert.equal(parseHubSpotCompanyReference('   ').ok, false);
  });
});
