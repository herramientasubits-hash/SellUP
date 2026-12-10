import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHubSpotWebPresenceFill,
  missingWebPresenceFields,
  isSameSite,
  pickVerifiedLinkedIn,
  websiteFromDomain,
} from '../account-web-presence';

describe('missingWebPresenceFields', () => {
  it('dice qué falta: sitio web y LinkedIn', () => {
    assert.deepEqual(missingWebPresenceFields({ website: null, linkedin_url: null }), ['website', 'linkedin']);
    assert.deepEqual(missingWebPresenceFields({ website: ' ', linkedin_url: 'https://www.linkedin.com/company/alpina' }), ['website']);
    assert.deepEqual(missingWebPresenceFields({ website: 'https://alpina.com', linkedin_url: '' }), ['linkedin']);
    assert.deepEqual(
      missingWebPresenceFields({ website: 'https://alpina.com', linkedin_url: 'https://www.linkedin.com/company/alpina' }),
      [],
    );
  });
});

describe('websiteFromDomain', () => {
  it('arma el sitio desde el dominio, sin www ni rutas', () => {
    assert.equal(websiteFromDomain('alpina.com'), 'https://alpina.com');
    assert.equal(websiteFromDomain(' https://www.Alpina.com.co/inicio '), 'https://alpina.com.co');
  });

  it('no inventa nada con dominios vacíos o inválidos', () => {
    assert.equal(websiteFromDomain(null), null);
    assert.equal(websiteFromDomain('  '), null);
    assert.equal(websiteFromDomain('alpina'), null);
    assert.equal(websiteFromDomain('alpina .com'), null);
  });

  it('nunca toma una red social o plataforma como sitio propio', () => {
    assert.equal(websiteFromDomain('linkedin.com'), null);
    assert.equal(websiteFromDomain('www.facebook.com'), null);
  });
});

const COMPANY = { name: 'Alpina Productos Alimenticios', domain: 'alpina.com', countryCode: 'CO' };

describe('pickVerifiedLinkedIn', () => {
  it('primero lo que diga HubSpot, si es una página de empresa', () => {
    const picked = pickVerifiedLinkedIn({
      ...COMPANY,
      hubspotValue: 'linkedin.com/company/Alpina/?trk=x',
      siteLinks: ['https://www.linkedin.com/company/otra'],
      claude: null,
    });
    assert.deepEqual(picked, { url: 'https://www.linkedin.com/company/alpina', source: 'hubspot' });
  });

  it('ignora en HubSpot un perfil personal y sigue con el sitio oficial', () => {
    const picked = pickVerifiedLinkedIn({
      ...COMPANY,
      hubspotValue: 'https://www.linkedin.com/in/juan-perez',
      siteLinks: ['https://co.linkedin.com/company/alpina'],
      claude: null,
    });
    assert.deepEqual(picked, { url: 'https://www.linkedin.com/company/alpina', source: 'official_site' });
  });

  it('si el sitio enlaza a varias páginas distintas, no adivina', () => {
    const picked = pickVerifiedLinkedIn({
      ...COMPANY,
      hubspotValue: null,
      siteLinks: ['https://www.linkedin.com/company/alpina', 'https://www.linkedin.com/company/alpina-ecuador'],
      claude: null,
    });
    assert.equal(picked, null);
  });

  it('acepta lo que Claude ya verificó (enlace del sitio o resultado de búsqueda con nombre que coincide)', () => {
    const picked = pickVerifiedLinkedIn({
      ...COMPANY,
      hubspotValue: null,
      siteLinks: [],
      claude: { url: 'https://www.linkedin.com/company/alpina', slug: 'alpina', source: 'provided_search_result' },
    });
    assert.deepEqual(picked, { url: 'https://www.linkedin.com/company/alpina', source: 'claude_search' });
  });

  it('sin nada verificado, queda vacío', () => {
    assert.equal(pickVerifiedLinkedIn({ ...COMPANY, hubspotValue: '', siteLinks: [], claude: null }), null);
  });
});

describe('buildHubSpotWebPresenceFill', () => {
  it('escribe sólo lo que en HubSpot está vacío', () => {
    assert.deepEqual(
      buildHubSpotWebPresenceFill({
        current: { website: null, linkedin_company_page: '' },
        website: 'https://alpina.com',
        linkedin: 'https://www.linkedin.com/company/alpina',
      }),
      { website: 'https://alpina.com', linkedin_company_page: 'https://www.linkedin.com/company/alpina' },
    );
  });

  it('nunca pisa un valor que ya existe en HubSpot', () => {
    assert.deepEqual(
      buildHubSpotWebPresenceFill({
        current: { website: 'https://www.alpina.com.co', linkedin_company_page: 'https://www.linkedin.com/company/x' },
        website: 'https://alpina.com',
        linkedin: 'https://www.linkedin.com/company/alpina',
      }),
      {},
    );
  });

  it('sin nada nuevo, no escribe nada', () => {
    assert.deepEqual(buildHubSpotWebPresenceFill({ current: {}, website: null, linkedin: null }), {});
  });
});

describe('isSameSite', () => {
  it('acepta el mismo sitio, con o sin www y en subdominios propios', () => {
    assert.equal(isSameSite('https://alpina.com', 'https://www.alpina.com/es/'), true);
    assert.equal(isSameSite('https://alpina.com', 'https://tienda.alpina.com/'), true);
    assert.equal(isSameSite('https://alpina.com', null), true, 'sin redirección: es el mismo');
  });

  it('rechaza una redirección a otro dominio (grupo, revendedor, dominio estacionado)', () => {
    assert.equal(isSameSite('https://alpina.com', 'https://grupo-lacteo.com/'), false);
    assert.equal(isSameSite('https://alpina.com', 'https://alpina.com.parking.example/'), false);
  });
});
