/**
 * Propuesta 01-12 — Lusha con todos los dominios, LinkedIn y «Posibles contactos con otros
 * dominios». CERO red real: `globalThis.fetch` se sustituye por un router en memoria.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { executeContactEnrichmentLushaRun } from '../lusha-enrichment-runner';
import type { ClaimableRunRow } from '../contact-enrichment-execution-claim';
import type { CompanySearchIdentity } from '../company-search-identity';
import type { PreviousDiscardedCandidate } from '../discarded-candidate-recovery';

const SUPABASE_HOST = 'https://example.supabase.co';
const ACCOUNT = '11111111-1111-1111-1111-111111111111';
const RUN_ID = 'run-now';

type FetchImpl = typeof globalThis.fetch;
let originalFetch: FetchImpl;
let envSnapshot: Record<string, string | undefined>;

beforeEach(() => {
  originalFetch = globalThis.fetch;
  envSnapshot = {
    ENABLE_LUSHA_CONTACT_ENRICHMENT: process.env['ENABLE_LUSHA_CONTACT_ENRICHMENT'],
    LUSHA_API_KEY: process.env['LUSHA_API_KEY'],
    NEXT_PUBLIC_SUPABASE_URL: process.env['NEXT_PUBLIC_SUPABASE_URL'],
    SUPABASE_SERVICE_ROLE_KEY: process.env['SUPABASE_SERVICE_ROLE_KEY'],
  };
  process.env['ENABLE_LUSHA_CONTACT_ENRICHMENT'] = 'true';
  process.env['LUSHA_API_KEY'] = 'test-lusha-key-not-real';
  process.env['NEXT_PUBLIC_SUPABASE_URL'] = SUPABASE_HOST;
  process.env['SUPABASE_SERVICE_ROLE_KEY'] = 'test-service-role-key-placeholder';
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(envSnapshot)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    text: async () => JSON.stringify(body),
    json: async () => body,
  } as unknown as Response;
}

function person(id: string, domain: string, opts: { title?: string; country?: string } = {}) {
  return {
    id,
    firstName: `Nombre${id}`,
    lastName: 'Apellido',
    jobTitle: { title: opts.title ?? 'Director of Human Resources', departments: ['Human Resources'], seniority: 'director' },
    company: { id: 'co', name: `Empresa ${domain}`, domain },
    location: opts.country ? { country: opts.country } : undefined,
    socialLinks: { linkedin: `https://www.linkedin.com/in/${id}` },
    has: ['firstName', 'lastName', 'jobTitle', 'company', 'emails'],
    canReveal: [{ field: 'emails', credits: 0 }],
  };
}

function makeRouter(pages: Array<ReturnType<typeof person>[]>, emailDomain = 'comercialcastro.cl') {
  const prospectingBodies: Array<Record<string, unknown>> = [];
  const enrichIds: string[] = [];
  const candidates: Array<Record<string, unknown>> = [];
  const usage: Array<Record<string, unknown>> = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const body = typeof init?.body === 'string' ? init.body : null;
    if (url.startsWith('https://api.lusha.com/v3/contacts/prospecting')) {
      prospectingBodies.push(body ? JSON.parse(body) : {});
      const results = pages[prospectingBodies.length - 1] ?? [];
      return jsonResponse(200, {
        requestId: `req-${prospectingBodies.length}`,
        pagination: { total: results.length },
        billing: { creditsCharged: results.length > 0 ? 1 : 0 },
        results,
      });
    }
    if (url.startsWith('https://api.lusha.com/v3/contacts/enrich')) {
      const parsed = body ? (JSON.parse(body) as { ids?: string[] }) : {};
      const id = parsed.ids?.[0] ?? 'x';
      enrichIds.push(id);
      return jsonResponse(200, {
        requestId: 'req-enrich',
        billing: { creditsCharged: 1 },
        results: [{ id, firstName: 'N', lastName: 'A', emails: [{ email: `${id}@${emailDomain}`, type: 'work' }] }],
      });
    }
    if (url.startsWith(SUPABASE_HOST)) {
      if (url.includes('/rest/v1/contact_enrichment_candidates') && body) {
        const parsed = JSON.parse(body);
        for (const row of Array.isArray(parsed) ? parsed : [parsed]) candidates.push(row);
      }
      if (url.includes('/rest/v1/provider_usage_logs') && body) {
        const parsed = JSON.parse(body);
        for (const row of Array.isArray(parsed) ? parsed : [parsed]) usage.push(row);
      }
      return jsonResponse(200, []);
    }
    throw new Error(`Host no permitido en tests: ${url}`);
  }) as FetchImpl;
  globalThis.fetch = impl;
  return { prospectingBodies, enrichIds, candidates, usage };
}

function row(): ClaimableRunRow {
  return {
    id: RUN_ID,
    agent_run_id: null,
    account_id: ACCOUNT,
    company_name: 'Comercial Castro',
    company_domain: 'comercialcastro.cl',
    company_country_code: 'CL',
    hubspot_company_id: null,
    status: 'enriching',
    summary: { company_resolution_source: 'sellup' },
    attempt_order: 1,
  };
}

const IDENTITY: CompanySearchIdentity = {
  domains: ['comercialcastro.cl', 'castro.red'],
  linkedinCompanyUrl: 'https://www.linkedin.com/company/castro',
  countryCode: 'CL',
  industry: 'Retail',
};

async function run(pages: Array<ReturnType<typeof person>[]>, opts: { identity?: CompanySearchIdentity; previous?: PreviousDiscardedCandidate | null; emailDomain?: string } = {}) {
  const router = makeRouter(pages, opts.emailDomain);
  const result = await executeContactEnrichmentLushaRun(RUN_ID, 'user-1', {
    claimRunForExecution: async () => ({ status: 'claimed', row: row() }),
    loadKnownProviderIdentities: async () => ({ rows: [], lookupError: null }),
    loadSearchIdentity: async () => opts.identity ?? IDENTITY,
    findDiscardedElsewhere: async () => opts.previous ?? null,
  });
  return { result, ...router };
}

function companiesInclude(body: Record<string, unknown>) {
  return ((body.filters as Record<string, unknown>).companies as { include: Record<string, unknown> }).include;
}

describe('Lusha — todos los dominios y LinkedIn', () => {
  it('el pedido A lleva TODOS los dominios y no corre el B si hubo resultados', async () => {
    const r = await run([[person('a', 'castro.red')]]);
    assert.equal(r.prospectingBodies.length, 1);
    assert.deepEqual(companiesInclude(r.prospectingBodies[0]), { domains: ['comercialcastro.cl', 'castro.red'] });
    // El secundario se acepta: va a revisión y se revela.
    assert.deepEqual(r.enrichIds, ['a']);
    assert.equal(r.candidates.filter((c) => c.status === 'pending_review').length, 1);
  });

  it('A con 0 resultados y LinkedIn → pedido B con linkedinUrls SOLO', async () => {
    const r = await run([[], [person('b', 'otra-filial.com')]]);
    assert.equal(r.prospectingBodies.length, 2);
    assert.deepEqual(companiesInclude(r.prospectingBodies[1]), { linkedinUrls: ['https://www.linkedin.com/company/castro'] });
    // Dominio desconocido + perfil válido → revisión con la señal possible_related_domain.
    const created = r.candidates.find((c) => c.status === 'pending_review');
    assert.ok(created, 'debe crear el candidato');
    const meta = created.enrichment_metadata as Record<string, unknown>;
    assert.ok((meta.company_consistency as { signals: string[] }).signals.includes('possible_related_domain'));
    assert.match(String((meta.possible_related_domain as { reason: string }).reason), /LinkedIn/);
  });

  it('A con 0 resultados y sin LinkedIn → no hay pedido B', async () => {
    const r = await run([[]], { identity: { ...IDENTITY, linkedinCompanyUrl: null } });
    assert.equal(r.prospectingBodies.length, 1);
  });

  it('pedido B: correo de OTRA empresa (QA 02-12, Amarilo) → «otros dominios» con el correo ya revelado', async () => {
    const r = await run([[], [person('b', 'hunterdoglas.com.co')]], { emailDomain: 'amarilo.com' });
    assert.deepEqual(r.enrichIds, ['b'], 'el correo se reveló una sola vez');
    assert.equal(r.candidates.filter((c) => c.status === 'pending_review').length, 0, 'no entra a «Por revisar»');
    const other = r.candidates.find((c) => c.source_contact_id === 'b');
    assert.ok(other);
    assert.equal(other.status, 'other_domain_pending');
    assert.equal(other.email, 'b@amarilo.com', 'se guarda el correo ya pagado');
    const block = (other.enrichment_metadata as Record<string, unknown>).other_domain as Record<string, unknown>;
    assert.equal(block.domain, 'amarilo.com');
    assert.equal(block.reason, 'linkedin_fallback_email_other_company');
    assert.equal(block.lusha_company_name, null, 'el grupo no dice que amarilo.com es de la empresa de LinkedIn');
    assert.equal((block.email_search as { status: string }).status, 'found');
    const usageRow = r.usage.find((u) => (u.metadata as Record<string, unknown>)?.linkedin_email_other_company_saved !== undefined);
    const meta = usageRow?.metadata as Record<string, unknown>;
    assert.equal(meta.linkedin_email_other_company_saved, 1);
    assert.equal(meta.other_domain_saved, 1);
    assert.equal(meta.candidates_created, 0);
  });

  it('pedido B: correo del dominio que Lusha asocia a la persona → sigue a revisión con la señal', async () => {
    const r = await run([[], [person('b', 'otra-filial.com')]], { emailDomain: 'otra-filial.com' });
    const created = r.candidates.find((c) => c.source_contact_id === 'b');
    assert.equal(created?.status, 'pending_review');
    assert.equal(created?.email, 'b@otra-filial.com');
  });

  it('pedido B: dominio desconocido sin perfil → descartado', async () => {
    const r = await run([[], [person('c', 'otra.com', { title: 'Software Engineer' })]]);
    assert.equal(r.candidates.length, 0);
    assert.deepEqual(r.enrichIds, []);
  });
});

describe('«Posibles contactos con otros dominios»', () => {
  it('otro dominio + perfil válido → se guarda SIN revelar (0 enrich) y fuera de «Por revisar»', async () => {
    const r = await run([[person('o1', 'otra.com'), person('in', 'comercialcastro.cl')]]);
    assert.deepEqual(r.enrichIds, ['in'], 'sólo se revela al del dominio de la empresa');
    const other = r.candidates.find((c) => c.source_contact_id === 'o1');
    assert.ok(other);
    assert.equal(other.status, 'other_domain_pending');
    assert.equal(other.email, null);
    const meta = other.enrichment_metadata as Record<string, unknown>;
    assert.equal((meta.other_domain as { domain: string }).domain, 'otra.com');
    // Para medir: dominios descartados en la fila de uso (sin datos personales).
    const usageRow = r.usage.find((u) => (u.metadata as Record<string, unknown>)?.discarded_by_domain_domains);
    assert.deepEqual((usageRow?.metadata as Record<string, unknown>).discarded_by_domain_domains, ['otra.com']);
  });

  it('otro dominio sin perfil → descartado, no se guarda', async () => {
    const r = await run([[person('o2', 'otra.com', { title: 'Accountant' })]]);
    assert.equal(r.candidates.length, 0);
  });

  it('orden por país antes de revelar (los del país de la cuenta primero)', async () => {
    const pages = [[
      person('mx1', 'comercialcastro.cl', { country: 'Mexico' }),
      person('cl1', 'comercialcastro.cl', { country: 'Chile' }),
    ]];
    process.env['LUSHA_MAX_CANDIDATES_PER_RUN'] = '1';
    try {
      const r = await run(pages);
      assert.deepEqual(r.enrichIds, ['cl1']);
    } finally {
      delete process.env['LUSHA_MAX_CANDIDATES_PER_RUN'];
    }
  });
});

describe('6.6 — descartado en otra empresa', () => {
  const previous: PreviousDiscardedCandidate = {
    id: 'cand-a',
    account_id: 'acc-a',
    account_name: 'Empresa A',
    discarded_at: '2026-11-20T00:00:00Z',
    email: 'nombrea@castro.red',
    phone: '+56 9 1111 2222',
    phones: ['+56 9 3333 4444'],
    linkedin_url: 'https://www.linkedin.com/in/a',
  };

  it('correo anterior con dominio de la empresa → se reutiliza sin pagar el revelado', async () => {
    const r = await run([[person('a', 'comercialcastro.cl')]], { previous });
    assert.deepEqual(r.enrichIds, [], '0 llamadas nuevas a enrich');
    const created = r.candidates.find((c) => c.status === 'pending_review');
    assert.ok(created);
    assert.equal(created.email, 'nombrea@castro.red');
    assert.equal(created.phone, '+56 9 1111 2222');
    const meta = created.enrichment_metadata as Record<string, unknown>;
    assert.equal((meta.recovered_from as { candidate_id: string }).candidate_id, 'cand-a');
    assert.equal((meta.recovered_from as { phones: string[] }).phones.length, 2);
  });

  it('correo anterior de otro dominio → se revela el de esta empresa y el anterior queda secundario', async () => {
    const r = await run([[person('a', 'comercialcastro.cl')]], { previous: { ...previous, email: 'ana@empresaa.com' } });
    assert.deepEqual(r.enrichIds, ['a']);
    const created = r.candidates.find((c) => c.status === 'pending_review');
    assert.equal(created?.email, 'a@comercialcastro.cl');
    assert.deepEqual((created?.enrichment_metadata as Record<string, unknown>).secondary_emails, ['ana@empresaa.com']);
  });
});
