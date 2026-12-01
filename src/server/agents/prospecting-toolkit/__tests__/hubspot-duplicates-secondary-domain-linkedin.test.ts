/**
 * Duplicados del Agente 1 contra HubSpot: dominio secundario (fase 1) y página de LinkedIn
 * (fase 1b). Sin red real: `fetch` se sustituye por un enrutador de Supabase y HubSpot.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { checkHubSpotDuplicates } from '../hubspot-duplicate-checker';
import { linkedinCompanySlug, matchHubSpotLinkedin } from '@/server/integrations/hubspot-company-linkedin';

/** supabase-js exige WebSocket nativo (Node ≥ 22); el CI corre en Node 24. */
const SKIP_WITHOUT_WEBSOCKET =
  typeof (globalThis as { WebSocket?: unknown }).WebSocket === 'undefined'
    ? 'supabase-js exige WebSocket nativo (Node ≥ 22); el CI corre en Node 24'
    : false;

type Hit = { id: string; properties: Record<string, string | null> };

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
let searchBodies: Array<Record<string, unknown>> = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** HubSpot devuelve `domainHits` a la búsqueda por filtros y `nameHits` a la de texto libre. */
function installFetch(domainHits: Hit[], nameHits: Hit[] = []) {
  searchBodies = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === 'supabase.test') {
      if (url.pathname.endsWith('/external_integrations')) return json({ id: 'int-1' });
      if (url.pathname.endsWith('/external_integration_connections')) {
        return json({ connection_status: 'connected', credentials_status: 'stored' });
      }
      if (url.pathname.endsWith('/rpc/get_vault_secret_decrypted')) return json('token-de-prueba');
      return json([]);
    }
    if (url.hostname === 'api.hubapi.com') {
      if (url.pathname.endsWith('/companies/search')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        searchBodies.push(body);
        return json({ results: body.query ? nameHits : domainHits });
      }
      if (url.pathname.includes('/companies/')) return json({ id: url.pathname.split('/').pop(), properties: {} });
      return json({});
    }
    throw new Error(`fetch inesperado: ${url.href}`);
  }) as typeof fetch;
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://supabase.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-de-prueba';
  delete process.env.ENABLE_HUBSPOT_FREE_POOL;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.env = { ...originalEnv };
});

describe('linkedinCompanySlug / matchHubSpotLinkedin', () => {
  it('saca el identificador de la página de empresa, sin protocolo, www ni barra final', () => {
    assert.equal(linkedinCompanySlug('http://www.linkedin.com/company/keko-latam/'), 'keko-latam');
    assert.equal(linkedinCompanySlug('https://linkedin.com/company/Keko-Latam?trk=x'), 'keko-latam');
    assert.equal(linkedinCompanySlug('https://www.linkedin.com/in/una-persona'), null);
    assert.equal(linkedinCompanySlug(null), null);
  });

  it('confirma el identificador exacto: «pasteleria-santa-elena» no es «santa-elena»', () => {
    const page = (url: string) => ({ linkedin_company_page: url });
    assert.equal(matchHubSpotLinkedin(page('linkedin.com/company/santa-elena'), 'santa-elena'), true);
    assert.equal(matchHubSpotLinkedin(page('linkedin.com/company/pasteleria-santa-elena'), 'santa-elena'), false);
    assert.equal(matchHubSpotLinkedin({}, 'santa-elena'), false);
  });
});

describe('checkHubSpotDuplicates · dominio secundario y LinkedIn', { skip: SKIP_WITHOUT_WEBSOCKET }, () => {
  it('dominio secundario (caso KEKO) ⇒ ya existe, 92, con el motivo y matched_by', async () => {
    installFetch([
      { id: '61', properties: { name: 'KEKO Latam', domain: 'kekoapp.co', hs_additional_domains: 'kekoar.com;kekomx.com' } },
    ]);
    const outcome = await checkHubSpotDuplicates({ name: 'KEKO Argentina', domain: 'kekoar.com' });
    assert.equal(outcome.connected, true);
    const match = outcome.matches[0];
    assert.equal(match.status, 'existing_in_hubspot');
    assert.equal(match.confidence, 92);
    assert.match(match.reason, /Dominio secundario coincide en HubSpot: kekoar\.com \(principal: kekoapp\.co\)/);
    assert.equal((match.raw as Record<string, unknown>).matched_by, 'additional_domain');
    const groups = searchBodies[0].filterGroups as Array<{ filters: Array<{ propertyName: string }> }>;
    assert.deepEqual(groups.map((g) => g.filters[0].propertyName), ['domain', 'hs_additional_domains']);
  });

  it('www guardado en HubSpot (caso Brenntag) ⇒ dominio exacto, no cae al nombre', async () => {
    installFetch([{ id: '44', properties: { name: 'Brenntag', domain: 'www.brenntag.com', hs_additional_domains: null } }]);
    const outcome = await checkHubSpotDuplicates({ name: 'Brenntag Colombia', domain: 'brenntag.com' });
    assert.equal(outcome.matches[0].confidence, 92);
  });

  it('un parecido de dominio que tampoco se parece por nombre (caso OTEC) no cuenta', async () => {
    installFetch([{ id: '70', properties: { name: 'Listas OTEC', domain: 'otec-lista.cl', hs_additional_domains: null } }]);
    const outcome = await checkHubSpotDuplicates({ name: 'Moodle Chile', domain: 'otec.cl' });
    assert.deepEqual(outcome.matches, []);
  });

  it('misma página de LinkedIn ⇒ posible duplicado (70) para revisión, nunca «ya existe»', async () => {
    installFetch([
      {
        id: '2449522508',
        properties: {
          name: 'Grupo Santa Elena',
          domain: 'santaelena.com.pe',
          hs_additional_domains: null,
          linkedin_company_page: 'http://www.linkedin.com/company/santa-elena',
        },
      },
      {
        id: '999',
        properties: {
          name: 'Pastelería Santa Elena',
          domain: 'pasteleriasantaelena.com',
          hs_additional_domains: null,
          linkedin_company_page: 'https://linkedin.com/company/pasteleria-santa-elena',
        },
      },
    ]);
    const outcome = await checkHubSpotDuplicates({
      name: 'Santa Elena',
      domain: 'santaelena.com',
      linkedinUrl: 'https://www.linkedin.com/company/santa-elena/',
    });
    const linkedin = outcome.matches.filter((m) => (m.raw as Record<string, unknown>).matched_by === 'linkedin');
    assert.equal(linkedin.length, 1);
    assert.equal(linkedin[0].matchedId, '2449522508');
    assert.equal(linkedin[0].status, 'possible_duplicate');
    assert.equal(linkedin[0].confidence, 70);
    const groups = searchBodies[0].filterGroups as Array<{ filters: Array<{ propertyName: string; operator: string; value?: string }> }>;
    assert.equal(groups.length, 3);
    assert.deepEqual(groups[2].filters[0], { propertyName: 'linkedin_company_page', operator: 'CONTAINS_TOKEN', value: 'santa-elena' });
    // La pastelería no se parece por dominio, LinkedIn ni nombre exacto: si aparece, es por nombre parecido, nunca por LinkedIn.
    assert.ok(outcome.matches.every((m) => m.matchedId !== '999' || (m.raw as Record<string, unknown>).matched_by !== 'linkedin'));
  });

  it('sólo con LinkedIn (sin dominio) también busca por la página', async () => {
    installFetch([
      {
        id: '61',
        properties: { name: 'KEKO Latam', domain: 'kekoapp.co', hs_additional_domains: null, linkedin_company_page: 'linkedin.com/company/keko-latam' },
      },
    ]);
    const outcome = await checkHubSpotDuplicates({ name: 'KEKO', linkedinUrl: 'https://linkedin.com/company/keko-latam' });
    assert.equal(outcome.matches[0].confidence, 70);
    assert.equal(outcome.matches[0].status, 'possible_duplicate');
  });
});
