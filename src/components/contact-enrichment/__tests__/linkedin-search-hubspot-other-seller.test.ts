// AGENT2A-HUBSPOT-BRING-OWNER-CHECK (Andrés 02-12) — «Traer de HubSpot» sólo si el contacto es tuyo.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  BRING_FROM_HUBSPOT_HINT,
  HUBSPOT_OTHER_SELLER_NOTE,
  linkedinResultMessage,
} from '../contact-enrichment-linkedin-search';

const base = {
  status: 'already_known' as const,
  where: 'hubspot_contact' as const,
  matchedBy: 'email' as const,
  match: { fullName: 'Eduardo Abad Flores', companyName: null },
  creditsSpent: true,
  message: 'El correo que encontramos ya existe en HubSpot.',
  candidateId: null,
};

describe('mensaje «ya existe en HubSpot»', () => {
  it('contacto tuyo o libre: ofrece traerlo', () => {
    const { content } = linkedinResultMessage({ ...base, hubspotContactId: '123' });
    assert.ok(content.includes(BRING_FROM_HUBSPOT_HINT));
    assert.ok(!content.includes(HUBSPOT_OTHER_SELLER_NOTE));
  });

  it('contacto de otro vendedor: lo dice y no ofrece traerlo', () => {
    const { content } = linkedinResultMessage({ ...base, hubspotContactId: null, hubspotOwnedByOtherSeller: true });
    assert.ok(content.includes(HUBSPOT_OTHER_SELLER_NOTE));
    assert.ok(!content.includes(BRING_FROM_HUBSPOT_HINT));
  });
});

describe('la acción comprueba el dueño antes de ofrecer el botón', () => {
  const src = readFileSync(
    path.join(process.cwd(), 'src/modules/contact-enrichment/linkedin-contact-search-actions.ts'),
    'utf8',
  );
  it('usa la misma regla de dueño que la búsqueda por ID y quita el ID si es de otro', () => {
    const fn = src.slice(src.indexOf('async function resolveBringFromHubSpotOffer'));
    assert.match(fn, /findHubSpotContactProfileById\(hubspotContactId\)/);
    assert.match(fn, /isOfferableForUser\(internalUserId, profile\.ownerId, profile\.associatedCompanyId, profile\.associatedCompanyIds\)/);
    assert.match(fn, /hubspotContactId: null, ownedByOtherSeller: true/);
  });
});
