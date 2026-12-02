/**
 * 6.6 llevado a Apollo (02-12) — sin red, sin DB.
 *  - Descartado en OTRA empresa con correo de ESTA ⇒ se usa ese correo y NO se paga `people/match`.
 *  - Correo anterior de otra empresa ⇒ se paga como siempre y el anterior queda secundario.
 *  - Los teléfonos del descartado no se copian.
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
import type { PreviousDiscardedCandidate } from '../discarded-candidate-recovery';
import { recoverApolloContactFromDiscarded } from '../discarded-candidate-recovery';
import type { ApolloPerson } from '@/server/integrations/apollo-client';
import type { AgentRunStep } from '@/modules/usage-tracking/types';

const DOMAINS = ['levi.com.mx', 'levistrauss.com'];

function person(id: string): ApolloPerson {
  return {
    id,
    first_name: `Nombre${id}`,
    last_name: 'Perez',
    title: 'HR Manager',
    email: null,
    linkedin_url: `https://www.linkedin.com/in/${id}`,
    phone_numbers: [],
    organization: null,
    seniority: 'manager',
    country: 'Mexico',
  } as ApolloPerson;
}

function previous(id: string, email: string): PreviousDiscardedCandidate {
  return {
    id: `cand-${id}`,
    account_id: 'acc-otra',
    account_name: 'Empresa A',
    discarded_at: '2026-11-20T00:00:00Z',
    email,
    phone: '+52 55 1111 2222',
    phones: ['+52 55 3333 4444'],
    linkedin_url: `https://www.linkedin.com/in/${id}`,
  };
}

function makeRun(): ContactEnrichmentRunRow {
  return {
    id: 'run-rec',
    agent_run_id: 'ar-rec',
    account_id: 'acc-levis',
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

async function runWith(previousById: Record<string, PreviousDiscardedCandidate>) {
  const people = [person('p1'), person('p2'), person('p3')];
  const apollo: ApolloPeopleAdapterResult = {
    status: 'success',
    people,
    attempts: [{ attempt: 'v2_hr_titles_country', filters: 'v2; location=Mexico', rawResultsCount: people.length }],
    providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 0, rawResultsCount: people.length },
  };
  const paid: string[] = [];
  const lookups: Array<Record<string, unknown>> = [];
  const written: Array<Record<string, unknown>> = [];
  let lastSummary: Record<string, unknown> = {};
  const deps: ApolloEnrichmentRunnerDeps = {
    loadRun: async () => makeRun(),
    updateRun: async (_id, patch) => {
      if (patch.summary) lastSummary = patch.summary;
    },
    claimRunForExecution: async () => ({ status: 'claimed', row: makeRun() }),
    runApollo: async () => apollo,
    loadSearchIdentity: async () => ({ domains: DOMAINS, linkedinCompanyUrl: null, countryCode: 'MX', industry: null }),
    findDiscardedElsewhere: async (input) => {
      lookups.push(input);
      return previousById[String(input.apolloPersonId)] ?? null;
    },
    writeCandidates: async (_runId, candidates) => {
      for (const c of candidates) written.push(c as unknown as Record<string, unknown>);
      return { inserted: candidates.length, skippedNoName: 0 };
    },
    completeContact: async ({ candidate }) => {
      paid.push(String(candidate.sourceContactId));
      const contact: NormalizedApolloContact = { ...candidate, email: `${candidate.sourceContactId}@levi.com.mx` };
      return {
        status: 'completed',
        contact,
        completedFields: ['email'],
        wasActionableBefore: false,
        isActionableAfter: true,
        providerUsage: { provider: 'apollo', operation: 'person_match', creditsUsed: 1 },
      } as CompleteContactResult;
    },
    loadKnownProviderIdentities: async () => ({ rows: [], lookupError: null }),
    loadApolloUnitCost: async () => 0,
    logUsage: async () => true,
    createStep: async () => ({ id: 'step-1' }) as unknown as AgentRunStep,
    finishStep: async () => true,
    updateAgentRun: async () => true,
  };
  await executeContactEnrichmentApolloRun('run-rec', null, deps);
  const completion = (lastSummary.apollo_enrichment as Record<string, unknown>)?.contact_completion as Record<string, unknown>;
  const byId = (id: string) => written.find((c) => c.sourceContactId === id);
  return { paid, lookups, written, completion, byId };
}

describe('Apollo — recuperar descartados de otra empresa (6.6)', () => {
  it('correo anterior de ESTA empresa ⇒ se usa y no se paga people/match', async () => {
    const r = await runWith({ p1: previous('p1', 'nombrep1.perez@levistrauss.com') });
    assert.ok(!r.paid.includes('p1'), 'no se pagó el match de p1');
    assert.ok(r.paid.includes('p2') && r.paid.includes('p3'), 'los demás se pagan como siempre');
    const c = r.byId('p1');
    assert.ok(c, 'p1 se escribe como candidato');
    assert.equal(c.email, 'nombrep1.perez@levistrauss.com');
    assert.equal(c.phone ?? null, null, 'el teléfono del descartado no se copia');
    const meta = c.enrichmentMetadata as Record<string, unknown>;
    assert.equal((meta.recovered_from as { candidate_id: string }).candidate_id, 'cand-p1');
    assert.equal(meta.email_reused_from_previous, true);
    assert.equal((meta.completion as { operation: string }).operation, 'discarded_candidate_recovery');
    assert.equal(r.completion.enrich_skipped_by_recovery, 1);
    assert.equal(r.completion.recovered_from_other_account_count, 1);
    const guardrail = r.completion.cost_guardrail as Record<string, number>;
    assert.equal(guardrail.actual_credits_total, 2, 'sólo se cobran p2 y p3');
  });

  it('correo anterior de OTRA empresa ⇒ se paga y el anterior queda secundario', async () => {
    const r = await runWith({ p2: previous('p2', 'ana@empresaa.com') });
    assert.ok(r.paid.includes('p2'));
    const meta = r.byId('p2')?.enrichmentMetadata as Record<string, unknown>;
    assert.equal((meta.recovered_from as { candidate_id: string }).candidate_id, 'cand-p2');
    assert.deepEqual(meta.secondary_emails, ['ana@empresaa.com']);
    assert.equal(meta.email_reused_from_previous, undefined);
    assert.equal(r.completion.enrich_skipped_by_recovery, 0);
  });

  it('busca por ID de Apollo, LinkedIn y correo de cada persona antes de pagar', async () => {
    const r = await runWith({});
    assert.equal(r.lookups.length, 3);
    assert.deepEqual(r.lookups[0], {
      accountId: 'acc-levis',
      apolloPersonId: 'p1',
      linkedinUrl: 'https://www.linkedin.com/in/p1',
      email: null,
    });
    assert.equal(r.paid.length, 3);
  });
});

describe('recoverApolloContactFromDiscarded', () => {
  const contact = { title: 'HR Manager', department: null, seniority: null, linkedinUrl: null, email: null, sourceContactId: 'p1' };

  it('dominio exacto de la empresa ⇒ reuseEmail, toma el LinkedIn y no copia teléfonos', () => {
    const out = recoverApolloContactFromDiscarded({ contact, previous: previous('p1', 'a@levi.com.mx'), domains: DOMAINS, nowIso: 'now' });
    assert.equal(out.reuseEmail, true);
    assert.equal(out.email, 'a@levi.com.mx');
    assert.equal(out.linkedinUrl, 'https://www.linkedin.com/in/p1');
    assert.deepEqual((out.metadata.recovered_from as { phones: string[] }).phones, []);
  });

  it('subdominio o parecido NO cuenta como de la empresa', () => {
    const out = recoverApolloContactFromDiscarded({ contact, previous: previous('p1', 'a@mx.levi.com.mx'), domains: DOMAINS, nowIso: 'now' });
    assert.equal(out.reuseEmail, false);
    assert.equal(out.email, null);
  });

  it('si Apollo ya trae correo, no se reemplaza ni se marca reutilizado', () => {
    const out = recoverApolloContactFromDiscarded({
      contact: { ...contact, email: 'nuevo@levi.com.mx' },
      previous: previous('p1', 'viejo@levi.com.mx'),
      domains: DOMAINS,
      nowIso: 'now',
    });
    assert.equal(out.reuseEmail, false);
    assert.equal(out.email, 'nuevo@levi.com.mx');
    assert.deepEqual(out.metadata.secondary_emails, ['viejo@levi.com.mx']);
  });
});
