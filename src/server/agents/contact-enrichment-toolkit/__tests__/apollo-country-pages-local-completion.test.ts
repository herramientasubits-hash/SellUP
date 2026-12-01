/**
 * Tests — Levi's México 01-12, tercera corrida (sin red, sin DB):
 *  - AGENT2A-APOLLO-COUNTRY-PAGES-1: si la página 1 del país ya está vista, se piden las siguientes.
 *  - AGENT2A-APOLLO-LOCAL-COMPLETION-1: sólo se paga por completar a gente del país o la región.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { searchApolloPeopleForCompany, MAX_EXTRA_COUNTRY_PAGES } from '../apollo-people-adapter';
import {
  executeContactEnrichmentApolloRun,
  type ApolloEnrichmentRunnerDeps,
  type ContactEnrichmentRunRow,
} from '../apollo-enrichment-runner';
import type { ApolloPeopleAdapterResult } from '../apollo-people-adapter';
import type { CompleteContactResult } from '../contact-completion-adapter';
import type { NormalizedApolloContact } from '../contact-normalizer';
import type { ApolloPerson, PeopleApiSearchQuery } from '@/server/integrations/apollo-client';
import type { AgentRunStep } from '@/modules/usage-tracking/types';

function person(id: string, title: string, country: string | null = 'Mexico'): ApolloPerson {
  return {
    id,
    first_name: `Nombre${id}`,
    last_name: null,
    last_name_obfuscated: 'Pe***z',
    title,
    email: null,
    linkedin_url: null,
    phone_numbers: [],
    organization: null,
    seniority: 'manager',
    country,
  } as ApolloPerson;
}

const page = (prefix: string, n: number, country = 'Mexico') =>
  Array.from({ length: n }, (_, i) => person(`${prefix}${i}`, 'HR Manager', country));

const INPUT = { runId: 'run-p', companyName: "Levi's México", companyDomain: 'levi.com.mx', companyCountryCode: 'MX' };

function adapterDeps(countryPages: ApolloPerson[][], calls: PeopleApiSearchQuery[]) {
  return {
    isConnected: async () => true,
    resolveOrganization: async () =>
      ({
        organizationId: 'org-levis',
        organizationName: "Levi's México",
        organizationDomain: 'levistrauss.com',
        resolutionStatus: 'found_by_domain',
        resolutionMethod: 'domain',
        diagnostics: { domain_query_results: 1, name_query_results: 0 },
      }) as never,
    searchPeople: async () => ({ success: true, data: [] }),
    isDocumentedPeopleSearchEnabled: () => true,
    searchPeopleByQuery: async (query: PeopleApiSearchQuery) => {
      calls.push(query);
      if (query.person_locations?.length) return { success: true, data: countryPages[(query.page ?? 1) - 1] ?? [] };
      if (query.person_titles?.length) return { success: true, data: page('us', 10, 'United States') };
      return { success: true, data: [person('ceo', 'President & Chief Executive Officer', 'United States')] };
    },
  };
}

const countryPageNumbers = (calls: PeopleApiSearchQuery[]) =>
  calls.filter((q) => q.person_locations?.length).map((q) => q.page);

describe('AGENT2A-APOLLO-COUNTRY-PAGES-1 — más páginas del país', () => {
  it('página 1 ya vista ⇒ pide la 2 y su gente del país va antes que la de fuera', async () => {
    const calls: PeopleApiSearchQuery[] = [];
    const seen = new Set(page('mx1-', 10).map((p) => p.id));
    const result = await searchApolloPeopleForCompany(
      { ...INPUT, findKnownPersonIds: async (ids) => new Set(ids.filter((id) => seen.has(id))) },
      adapterDeps([page('mx1-', 10), page('mx2-', 10), page('mx3-', 4)], calls),
    );

    assert.deepEqual(countryPageNumbers(calls), [1, 2], 'con 10 nuevas del país en la 2 ya no pide la 3');
    const pool = (result.candidatePool ?? []).map((p) => p.id);
    const firstForeign = pool.findIndex((id) => id.startsWith('us') || id === 'ceo');
    const lastPage2 = Math.max(...pool.map((id, i) => (id.startsWith('mx2-') ? i : -1)));
    assert.ok(lastPage2 >= 0 && lastPage2 < firstForeign, 'la página 2 del país va antes que EE. UU.');
    assert.equal(result.providerUsage?.creditsUsed, 0, 'la búsqueda sigue siendo gratis');
  });

  it('marca quiénes llegaron por el intento por país (páginas incluidas), no los de fuera', async () => {
    const calls: PeopleApiSearchQuery[] = [];
    const seen = new Set(page('mx1-', 10).map((p) => p.id));
    const result = await searchApolloPeopleForCompany(
      { ...INPUT, findKnownPersonIds: async (ids) => new Set(ids.filter((id) => seen.has(id))) },
      adapterDeps([page('mx1-', 10), page('mx2-', 10)], calls),
    );
    const local = new Set(result.locationAttemptPersonIds ?? []);
    assert.equal(local.size, 20);
    assert.ok(local.has('mx1-0') && local.has('mx2-9'));
    assert.ok(!local.has('us0') && !local.has('ceo'));
  });

  it('se detiene en la última página del país (corta) y nunca pasa del tope', async () => {
    const calls: PeopleApiSearchQuery[] = [];
    await searchApolloPeopleForCompany(
      { ...INPUT, findKnownPersonIds: async (ids) => new Set(ids) },
      adapterDeps([page('a', 10), page('b', 10), page('c', 3)], calls),
    );
    assert.deepEqual(countryPageNumbers(calls), [1, 2, 3]);

    const callsAll: PeopleApiSearchQuery[] = [];
    const endless = Array.from({ length: 20 }, (_, i) => page(`p${i}-`, 10));
    await searchApolloPeopleForCompany(
      { ...INPUT, findKnownPersonIds: async (ids) => new Set(ids) },
      adapterDeps(endless, callsAll),
    );
    assert.equal(countryPageNumbers(callsAll).length, 1 + MAX_EXTRA_COUNTRY_PAGES);
  });

  it('sin saber quién está visto, o con la página 1 nueva, sólo la página 1', async () => {
    const callsNoFn: PeopleApiSearchQuery[] = [];
    await searchApolloPeopleForCompany(INPUT, adapterDeps([page('a', 10), page('b', 10)], callsNoFn));
    assert.deepEqual(countryPageNumbers(callsNoFn), [1]);

    const callsFresh: PeopleApiSearchQuery[] = [];
    await searchApolloPeopleForCompany(
      { ...INPUT, findKnownPersonIds: async () => new Set() },
      adapterDeps([page('a', 10), page('b', 10)], callsFresh),
    );
    assert.deepEqual(countryPageNumbers(callsFresh), [1]);

    const callsError: PeopleApiSearchQuery[] = [];
    const result = await searchApolloPeopleForCompany(
      { ...INPUT, findKnownPersonIds: async () => { throw new Error('lectura falló'); } },
      adapterDeps([page('a', 10), page('b', 10)], callsError),
    );
    assert.deepEqual(countryPageNumbers(callsError), [1]);
    assert.equal(result.status, 'success', 'un fallo al leer los vistos no tumba la búsqueda');
  });
});

// ── Runner: completado sólo local ────────────────────────────────

const ACCOUNT_ID = 'acc-levis';

function makeRun(): ContactEnrichmentRunRow {
  return {
    id: 'run-local',
    agent_run_id: 'ar-local',
    account_id: ACCOUNT_ID,
    company_name: "Levi's México",
    company_domain: 'levi.com.mx',
    company_country_code: 'MX',
    status: 'ready_to_enrich',
    summary: {
      totalCandidates: 0,
      existing_contacts_snapshot: {
        combined: { existing_emails: [], existing_linkedin_urls: [], existing_contact_names: [] },
      },
    },
  } as ContactEnrichmentRunRow;
}

describe('AGENT2A-APOLLO-LOCAL-COMPLETION-1 — sólo se completa gente del país o la región', () => {
  it('EE. UU./Indonesia no se completan; México, cargo Latam y sin país sí', async () => {
    const people = [
      person('ceo-global', 'President & Chief Executive Officer', 'United States'),
      person('hrbp-us', 'Director, HR Business Partner', 'United States'),
      person('cm-id', 'Country Manager', 'Indonesia'),
      person('mx', 'HR Manager', 'Mexico'),
      person('latam', 'Sr. Director HRBP Latam', 'United States'),
      person('sin-pais', 'HR Director', null),
    ];
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people,
      attempts: [{ attempt: 'v2_hr_titles_any_country', filters: 'v2; sin location', rawResultsCount: people.length }],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 0, rawResultsCount: people.length },
    };
    const completed: NormalizedApolloContact[] = [];
    let lastSummary: Record<string, unknown> = {};
    const deps: ApolloEnrichmentRunnerDeps = {
      loadRun: async () => makeRun(),
      updateRun: async (_id, patch) => {
        if (patch.summary) lastSummary = patch.summary;
      },
      claimRunForExecution: async () => ({ status: 'claimed', row: makeRun() }),
      runApollo: async () => apollo,
      writeCandidates: async (_runId, candidates) => ({ inserted: candidates.length, skippedNoName: 0 }),
      completeContact: async ({ candidate }) => {
        completed.push(candidate);
        return {
          status: 'skipped',
          contact: candidate,
          completedFields: [],
          wasActionableBefore: false,
          isActionableAfter: false,
          reason: 'insufficient_input_for_match',
        } satisfies CompleteContactResult;
      },
      loadKnownProviderIdentities: async () => ({ rows: [], lookupError: null }),
      loadApolloUnitCost: async () => 0,
      logUsage: async () => true,
      createStep: async () => ({ id: 'step-1' }) as unknown as AgentRunStep,
      finishStep: async () => true,
      updateAgentRun: async () => true,
    };

    await executeContactEnrichmentApolloRun('run-local', null, deps);

    assert.deepEqual(completed.map((c) => c.sourceContactId).sort(), ['latam', 'mx', 'sin-pais']);
    const completion = (lastSummary.apollo_enrichment as Record<string, unknown>).contact_completion as Record<
      string,
      unknown
    >;
    assert.equal(completion.skipped_non_local_count, 3);
  });
});

describe('AGENT2A-APOLLO-LOCAL-NO-COUNTRY-1 — sin país, sólo si vino del intento por país', () => {
  it('la búsqueda gratuita no trae país: se completa al del país y al regional, no al resto', async () => {
    const people = [
      person('cm-ph', 'Country Manager', null), // Charisse: llegó por el intento sin país
      person('mx-p2', 'HR Manager', null), // llegó por la página 2 del país
      person('latam', 'Talent Acquisition Manager Latam', null), // cargo regional
      person('ph-known', 'HR Director', 'Philippines'), // país conocido y de fuera
    ];
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people,
      locationAttemptPersonIds: ['mx-p2'],
      attempts: [{ attempt: 'v2_hr_titles_country', filters: 'v2; location=Mexico', rawResultsCount: people.length }],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 0, rawResultsCount: people.length },
    };
    const completed: NormalizedApolloContact[] = [];
    let lastSummary: Record<string, unknown> = {};
    const deps: ApolloEnrichmentRunnerDeps = {
      loadRun: async () => makeRun(),
      updateRun: async (_id, patch) => {
        if (patch.summary) lastSummary = patch.summary;
      },
      claimRunForExecution: async () => ({ status: 'claimed', row: makeRun() }),
      runApollo: async () => apollo,
      writeCandidates: async (_runId, candidates) => ({ inserted: candidates.length, skippedNoName: 0 }),
      completeContact: async ({ candidate }) => {
        completed.push(candidate);
        return {
          status: 'skipped',
          contact: candidate,
          completedFields: [],
          wasActionableBefore: false,
          isActionableAfter: false,
          reason: 'insufficient_input_for_match',
        } satisfies CompleteContactResult;
      },
      loadKnownProviderIdentities: async () => ({ rows: [], lookupError: null }),
      loadApolloUnitCost: async () => 0,
      logUsage: async () => true,
      createStep: async () => ({ id: 'step-1' }) as unknown as AgentRunStep,
      finishStep: async () => true,
      updateAgentRun: async () => true,
    };

    await executeContactEnrichmentApolloRun('run-local', null, deps);

    assert.deepEqual(completed.map((c) => c.sourceContactId).sort(), ['latam', 'mx-p2']);
    const completion = (lastSummary.apollo_enrichment as Record<string, unknown>).contact_completion as Record<
      string,
      unknown
    >;
    assert.equal(completion.skipped_non_local_count, 2);
  });
});
