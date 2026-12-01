/**
 * Tests — Levi's México 01-12 (sin red, sin DB):
 *  - AGENT2A-APOLLO-KNOWN-FIRST-1: los ya vistos (person_id de corridas anteriores, o contacto ya
 *    conocido por nombre) se quitan ANTES del recorte a 10, así no ocupan cupo ni completado.
 *  - AGENT2A-APOLLO-STORE-MANAGER-1: «Store General Manager» no es sponsor ejecutivo ni C-level.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  executeContactEnrichmentApolloRun,
  type ApolloEnrichmentRunnerDeps,
  type ContactEnrichmentRunRow,
} from '../apollo-enrichment-runner';
import type { ApolloPeopleAdapterResult } from '../apollo-people-adapter';
import type { CompleteContactResult } from '../contact-completion-adapter';
import type { NormalizedApolloContact } from '../contact-normalizer';
import { classifyContactRelevance } from '../contact-relevance-classifier';
import { seniorityRank } from '../contact-seniority-ranking';
import type { ApolloPerson } from '@/server/integrations/apollo-client';
import type { AgentRunStep } from '@/modules/usage-tracking/types';

const ACCOUNT_ID = '7eb58de0-31b5-4bd5-ad53-2db2f0c06dbc';

function person(id: string, firstName: string, title: string): ApolloPerson {
  // Como la búsqueda gratuita: apellido oculto, sin canal ⇒ hay que completar.
  return {
    id,
    first_name: firstName,
    last_name: null,
    last_name_obfuscated: 'Lu***a',
    title,
    email: null,
    linkedin_url: null,
    phone_numbers: [],
    organization: { id: 'org-levis', name: "Levi's México", website_url: 'https://levi.com.mx' },
    seniority: 'manager',
    country: 'Mexico',
  };
}

function makeRun(): ContactEnrichmentRunRow {
  return {
    id: 'run-levis-2',
    agent_run_id: 'ar-levis-2',
    account_id: ACCOUNT_ID,
    company_name: "Levi's México",
    company_domain: 'levi.com.mx',
    company_country_code: 'MX',
    status: 'ready_to_enrich',
    summary: {
      totalCandidates: 0,
      existing_contacts_snapshot: {
        combined: { existing_emails: [], existing_linkedin_urls: [], existing_contact_names: ['Fabiola Luna'] },
      },
    },
  } as ContactEnrichmentRunRow;
}

function harness(apollo: ApolloPeopleAdapterResult, knownIds: string[]) {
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
    loadKnownProviderIdentities: async () => ({
      rows: knownIds.map((nativeId) => ({
        nativeId,
        provider: 'apollo',
        company: { accountId: ACCOUNT_ID, hubspotCompanyId: null, companyDomain: 'levi.com.mx' },
      })),
      lookupError: null,
    }),
    loadApolloUnitCost: async () => 0,
    logUsage: async () => true,
    createStep: async () => ({ id: 'step-1' }) as unknown as AgentRunStep,
    finishStep: async () => true,
    updateAgentRun: async () => true,
  };
  return { deps, completed, lastSummary: () => lastSummary };
}

describe('AGENT2A-APOLLO-KNOWN-FIRST-1 — los ya vistos no ocupan cupo', () => {
  it('se quitan antes del recorte a 10: el completado va sólo a gente nueva', async () => {
    const seenBefore = Array.from({ length: 5 }, (_, i) => person(`seen${i}`, `Vista${i}`, 'HR Generalist'));
    const fabiola = person('fabiola', 'Fabiola', 'Sr. Director Human Resources Latin America');
    const fresh = Array.from({ length: 12 }, (_, i) => person(`new${i}`, `Nueva${i}`, 'HR Manager'));
    const pool = [...seenBefore, fabiola, ...fresh];
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: pool.slice(0, 10),
      candidatePool: pool,
      attempts: [{ attempt: 'v2_hr_titles_country', filters: 'v2; location=Mexico', rawResultsCount: pool.length }],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 0, rawResultsCount: pool.length },
    };
    const { deps, completed, lastSummary } = harness(apollo, seenBefore.map((p) => p.id));

    await executeContactEnrichmentApolloRun('run-levis-2', null, deps);

    const ids = completed.map((c) => c.sourceContactId);
    assert.equal(ids.length, 5, 'mismo tope de completado: 5');
    for (const id of ids) assert.match(String(id), /^new\d+$/, `completó a ${id}, que ya era conocido`);
    const apolloBlock = lastSummary().apollo_enrichment as Record<string, unknown>;
    const completion = apolloBlock.contact_completion as Record<string, unknown>;
    assert.equal(completion.skipped_already_known_count, 1, 'Fabiola ya era contacto: no se paga');
  });

  it('sin lista completa (un solo intento) se comporta como antes', async () => {
    const people = Array.from({ length: 3 }, (_, i) => person(`p${i}`, `Persona${i}`, 'HR Manager'));
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people,
      attempts: [{ attempt: 'v2_hr_titles_country', filters: 'v2', rawResultsCount: 3 }],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 0, rawResultsCount: 3 },
    };
    const { deps, completed } = harness(apollo, []);
    await executeContactEnrichmentApolloRun('run-levis-2', null, deps);
    assert.deepEqual(completed.map((c) => c.sourceContactId).sort(), ['p0', 'p1', 'p2']);
  });
});

describe('AGENT2A-APOLLO-STORE-MANAGER-1 — gerente de tienda', () => {
  const classify = (title: string) =>
    classifyContactRelevance({
      fullName: 'Amy Ceron Salto',
      firstName: 'Amy',
      lastName: 'Ceron Salto',
      title,
      email: 'amy@levi.com',
      linkedinUrl: null,
      phone: null,
    });

  it('«Store General Manager» y «Gerente General de Tienda» no son sponsor ejecutivo', () => {
    for (const title of ['Store General Manager', 'Gerente General de Tienda', 'General Manager - Outlet Santa Fe']) {
      const result = classify(title);
      assert.notEqual(result.relevanceStatus, 'medium_relevance', title);
      assert.equal(result.matchedCategory, null, title);
    }
  });

  it('el gerente general de la empresa sigue siendo sponsor; RR. HH. de tienda sigue siendo RR. HH.', () => {
    assert.equal(classify('General Manager').relevanceStatus, 'medium_relevance');
    assert.equal(classify('Country Manager').relevanceStatus, 'medium_relevance');
    assert.equal(classify('Store HR Manager').relevanceStatus, 'high_relevance');
  });

  it('en el orden por cargo el gerente de tienda es gerencia, no C-level', () => {
    assert.equal(seniorityRank('c_suite', 'Store General Manager'), 3);
    assert.equal(seniorityRank(null, 'Gerente de Sucursal'), 3);
    assert.equal(seniorityRank(null, 'General Manager'), 0);
    assert.ok(seniorityRank('director', 'Sr. Director Human Resources Latin America') < seniorityRank(null, 'Store General Manager'));
  });
});
