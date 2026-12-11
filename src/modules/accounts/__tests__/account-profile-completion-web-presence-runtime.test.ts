import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  completeAccountProfile,
  type ClaudeProfileOutcome,
  type ProfileCompletionDeps,
} from '../account-profile-completion.server';

// ACCOUNT-WEB-PRESENCE-1 — el motor compartido completa sitio web y LinkedIn, sin red.

const ACCOUNT_ID = '44444444-4444-4444-8444-444444444444';
const ACTOR = '11111111-1111-4111-8111-111111111111';
const NOW = '2026-12-10T12:00:00.000Z';

type Row = Record<string, unknown>;

function fakeAdmin(account: Row) {
  const state = { account: { ...account } };
  const from = () => {
    let patch: Row | null = null;
    const builder = {
      select: () => builder,
      update: (values: Row) => {
        patch = values;
        return builder;
      },
      eq: () => {
        if (patch) {
          state.account = { ...state.account, ...patch };
          return Promise.resolve({ error: null });
        }
        return builder;
      },
      is: () => builder,
      maybeSingle: async () => ({ data: { ...state.account }, error: null }),
    };
    return builder;
  };
  return { client: { from } as unknown as SupabaseClient, state };
}

function baseAccount(overrides: Row = {}): Row {
  return {
    id: ACCOUNT_ID,
    name: 'Alpina Productos Alimenticios',
    domain: 'alpina.com',
    website: null,
    country: 'Colombia',
    country_code: 'CO',
    industry: 'Consumo Masivo',
    linkedin_url: null,
    hubspot_company_id: '9001',
    metadata: {},
    ...overrides,
  };
}

interface Recorder {
  deps: ProfileCompletionDeps;
  calls: { claude: number; siteFetch: number; hubspotWrites: Array<Record<string, string>> };
}

function recorder(options: {
  hubspot?: Record<string, string | null>;
  siteLinks?: string[];
  claude?: ClaudeProfileOutcome;
  writebackEnabled?: boolean;
}): Recorder {
  const calls: Recorder['calls'] = { claude: 0, siteFetch: 0, hubspotWrites: [] };
  const hubspot = options.hubspot ?? {};
  const deps: ProfileCompletionDeps = {
    readHubSpotProperties: async (_id, names) => ({
      ok: true,
      properties: Object.fromEntries(names.map((n) => [n, hubspot[n] ?? null])),
    }),
    readHubSpotContactLocations: async () => [],
    updateHubSpotProperties: async (_id, properties) => {
      calls.hubspotWrites.push(properties);
      return { ok: true, written: Object.keys(properties), rejected: [] };
    },
    loadOfficialSiteLinkedInLinks: async () => {
      calls.siteFetch += 1;
      return options.siteLinks ?? [];
    },
    classifyWithClaude: async () => {
      calls.claude += 1;
      return options.claude ?? { industry: null, linkedin: null, attempted: true };
    },
    webPresenceWritebackEnabled: () => options.writebackEnabled ?? false,
  };
  return { deps, calls };
}

describe('completeAccountProfile — sitio web y LinkedIn', () => {
  it('sitio desde el dominio y LinkedIn del sitio oficial: gratis, sin Claude', async () => {
    const admin = fakeAdmin(baseAccount());
    const { deps, calls } = recorder({ siteLinks: ['https://www.linkedin.com/company/alpina'], writebackEnabled: true });

    const result = await completeAccountProfile(admin.client, { accountId: ACCOUNT_ID, actorUserId: ACTOR, nowIso: NOW }, deps);

    assert.deepEqual(result.filled, ['website', 'linkedin']);
    assert.equal(calls.claude, 0, 'no se gasta Claude si el sitio ya enlaza al LinkedIn');
    assert.equal(admin.state.account.website, 'https://alpina.com');
    assert.equal(admin.state.account.linkedin_url, 'https://www.linkedin.com/company/alpina');
    const completion = (admin.state.account.metadata as Row).profile_completion as Row;
    assert.deepEqual(completion.filled_columns, ['website', 'linkedin_url'], 'nombres de columna');
    assert.equal(completion.site_links_checked_at, NOW);
    assert.equal(completion.website_source, 'domain');
    assert.equal(completion.linkedin_source, 'official_site');
    assert.deepEqual(calls.hubspotWrites, [
      { website: 'https://alpina.com', linkedin_company_page: 'https://www.linkedin.com/company/alpina' },
    ]);
  });

  it('con la bandera apagada, el sitio web y el LinkedIn se quedan sólo en SellUp', async () => {
    const admin = fakeAdmin(baseAccount());
    const { deps, calls } = recorder({ siteLinks: ['https://www.linkedin.com/company/alpina'] });

    const result = await completeAccountProfile(admin.client, { accountId: ACCOUNT_ID, actorUserId: ACTOR, nowIso: NOW }, deps);

    assert.deepEqual(result.filled, ['website', 'linkedin']);
    assert.equal(admin.state.account.linkedin_url, 'https://www.linkedin.com/company/alpina');
    assert.deepEqual(calls.hubspotWrites, [], 'sin la bandera no se escribe nada nuevo en HubSpot');
  });

  it('el LinkedIn de HubSpot gana y no se descarga el sitio', async () => {
    const admin = fakeAdmin(baseAccount({ website: 'https://alpina.com' }));
    const { deps, calls } = recorder({ hubspot: { linkedin_company_page: 'linkedin.com/company/alpina' } });

    const result = await completeAccountProfile(admin.client, { accountId: ACCOUNT_ID, actorUserId: ACTOR, nowIso: NOW }, deps);

    assert.deepEqual(result.filled, ['linkedin']);
    assert.equal(calls.siteFetch, 0);
    assert.equal(calls.claude, 0);
    assert.deepEqual(calls.hubspotWrites, [], 'HubSpot ya tenía el LinkedIn: no se escribe nada');
  });

  it('sin LinkedIn gratis, una sola consulta a Claude trae industria y LinkedIn verificado', async () => {
    const admin = fakeAdmin(baseAccount({ industry: null, website: 'https://alpina.com' }));
    const { deps, calls } = recorder({
      claude: {
        industry: 'Consumo Masivo',
        linkedin: { url: 'https://www.linkedin.com/company/alpina', slug: 'alpina', source: 'provided_search_result' },
        attempted: true,
      },
    });

    const result = await completeAccountProfile(admin.client, { accountId: ACCOUNT_ID, actorUserId: ACTOR, nowIso: NOW }, deps);

    assert.equal(calls.claude, 1);
    assert.deepEqual(result.filled, ['industry', 'linkedin']);
    const completion = (admin.state.account.metadata as Row).profile_completion as Row;
    assert.equal(completion.linkedin_source, 'claude_search');
    assert.equal(completion.claude_attempted_at, NOW);
  });

  it('respeta los 30 días entre consultas a Claude (también con el nombre viejo del registro)', async () => {
    const admin = fakeAdmin(
      baseAccount({
        website: 'https://alpina.com',
        metadata: { profile_completion: { industry_attempted_at: '2026-12-01T00:00:00.000Z' } },
      }),
    );
    const { deps, calls } = recorder({});

    const result = await completeAccountProfile(admin.client, { accountId: ACCOUNT_ID, actorUserId: ACTOR, nowIso: NOW }, deps);

    assert.equal(calls.claude, 0);
    assert.equal(result.status, 'nothing_found');
    assert.deepEqual(result.stillMissing, ['linkedin']);
  });

  it('no vuelve a descargar el sitio oficial antes de 30 días, y anota cuándo lo revisó', async () => {
    const fresh = fakeAdmin(baseAccount({ website: 'https://alpina.com' }));
    const first = recorder({});
    await completeAccountProfile(
      fresh.client,
      { accountId: ACCOUNT_ID, actorUserId: ACTOR, nowIso: NOW, useClaude: false },
      first.deps,
    );
    assert.equal(first.calls.siteFetch, 1);
    const completion = (fresh.state.account.metadata as Row).profile_completion as Row;
    assert.equal(completion.site_links_checked_at, NOW, 'sin hallazgos igual queda anotado');

    const second = recorder({});
    await completeAccountProfile(
      fresh.client,
      { accountId: ACCOUNT_ID, actorUserId: ACTOR, nowIso: NOW, useClaude: false },
      second.deps,
    );
    assert.equal(second.calls.siteFetch, 0);
  });

  it('guarda el LinkedIn que Claude propuso y no pasó, para revisarlo', async () => {
    const admin = fakeAdmin(baseAccount({ website: 'https://oasishoteles.com', industry: 'Retail' }));
    const rec = recorder({
      claude: {
        industry: null,
        linkedin: null,
        attempted: true,
        linkedinRejected: { url: 'https://www.linkedin.com/company/oasis-consulting', reason: 'linkedin_slug_name_mismatch' },
      },
    });
    await completeAccountProfile(admin.client, { accountId: ACCOUNT_ID, actorUserId: ACTOR, nowIso: NOW }, rec.deps);
    const completion = (admin.state.account.metadata as Row).profile_completion as Row;
    assert.deepEqual(completion.linkedin_rejected, {
      url: 'https://www.linkedin.com/company/oasis-consulting',
      reason: 'linkedin_slug_name_mismatch',
      at: NOW,
    });
  });

  it('con useClaude: false no consulta a Claude', async () => {
    const admin = fakeAdmin(baseAccount({ website: 'https://alpina.com' }));
    const { deps, calls } = recorder({});

    await completeAccountProfile(
      admin.client,
      { accountId: ACCOUNT_ID, actorUserId: ACTOR, nowIso: NOW, useClaude: false },
      deps,
    );

    assert.equal(calls.claude, 0);
  });

  it('con writeHubSpot: false no escribe en HubSpot', async () => {
    const admin = fakeAdmin(baseAccount());
    const { deps, calls } = recorder({ siteLinks: ['https://www.linkedin.com/company/alpina'] });

    const result = await completeAccountProfile(
      admin.client,
      { accountId: ACCOUNT_ID, actorUserId: ACTOR, nowIso: NOW, writeHubSpot: false },
      deps,
    );

    assert.equal(result.hubspot.status, 'skipped');
    assert.deepEqual(calls.hubspotWrites, []);
    assert.equal(admin.state.account.linkedin_url, 'https://www.linkedin.com/company/alpina');
  });

  it('una empresa con todo completo no llama a nadie', async () => {
    const admin = fakeAdmin(
      baseAccount({ website: 'https://alpina.com', linkedin_url: 'https://www.linkedin.com/company/alpina' }),
    );
    const { deps, calls } = recorder({});

    const result = await completeAccountProfile(admin.client, { accountId: ACCOUNT_ID, actorUserId: ACTOR, nowIso: NOW }, deps);

    assert.equal(result.status, 'complete');
    assert.equal(calls.claude + calls.siteFetch + calls.hubspotWrites.length, 0);
  });
});
