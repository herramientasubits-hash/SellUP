/**
 * Tests — Apollo Enrichment Runner (Agente 2A, Hito 17A.3A)
 *
 * Orquestación completa con inyección de dependencias (sin DB, sin red).
 * Verifica transiciones de estado, preservación del snapshot, manejo del
 * proveedor no conectado y que NO se crean contactos finales.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  executeContactEnrichmentApolloRun,
  type ContactEnrichmentRunRow,
  type ApolloEnrichmentRunnerDeps,
  type RunPatch,
} from '../apollo-enrichment-runner';
import type { ApolloPeopleAdapterResult, SearchGuardrailMeta } from '../apollo-people-adapter';
import {
  isActionableContactCandidate,
  type CompleteContactResult,
} from '../contact-completion-adapter';
import type { ApolloPerson } from '@/server/integrations/apollo-client';
import type { AgentRunStep } from '@/modules/usage-tracking/types';
import type { LogProviderUsageInput, UpdateAgentRunInput } from '@/modules/usage-tracking/types';

/** Vista mínima de un candidato escrito (para inspeccionar metadata en tests). */
interface DeduplicatedContactLike {
  enrichmentMetadata: Record<string, unknown>;
}

const DEFAULT_SEARCH_GUARDRAIL: SearchGuardrailMeta = {
  max_search_attempts: 3,
  max_results_per_attempt: 5,
  max_results_per_run: 15,
  estimated_search_credits: 2,
  blocked_by_search_budget: false,
  stopped_early_reason: 'target_reviewable_reached',
};

function person(id: string, email: string): ApolloPerson {
  return {
    id,
    first_name: 'Persona',
    last_name: id,
    title: 'HR Manager',
    email,
    linkedin_url: null,
    phone_numbers: [],
    organization: { id: 'org-1', name: 'Corp', website_url: 'https://corp.com' },
    seniority: 'manager',
    departments: ['human_resources'],
    country: 'Colombia',
  };
}

function makeRun(overrides: Partial<ContactEnrichmentRunRow> = {}): ContactEnrichmentRunRow {
  return {
    id: 'run-1',
    agent_run_id: 'ar-1',
    company_name: 'Corp',
    company_domain: 'corp.com',
    company_country_code: 'CO',
    status: 'ready_to_enrich',
    summary: {
      totalCandidates: 0,
      company_resolution_source: 'sellup',
      existing_contacts_snapshot: {
        combined: {
          existing_emails: ['existing@corp.com'],
          existing_linkedin_urls: [],
          existing_contact_names: ['Contacto Existente'],
        },
      },
    },
    ...overrides,
  };
}

interface Harness {
  deps: ApolloEnrichmentRunnerDeps;
  getStore: () => ContactEnrichmentRunRow;
  getWriteCalls: () => number;
  /** @deprecated usa getUsageLogs() para verificar argumentos */
  getUsageLogged: () => boolean;
  getUsageLogs: () => LogProviderUsageInput[];
  getAgentRunUpdates: () => Array<{ id: string; input: UpdateAgentRunInput }>;
  /** Raw patches passed to updateRun — used to assert providers_used writes
   *  (17B.4X.7C.3F), since ContactEnrichmentRunRow itself has no such field. */
  getRunPatches: () => RunPatch[];
}

function makeHarness(
  initialRun: ContactEnrichmentRunRow,
  apolloResult: ApolloPeopleAdapterResult,
): Harness {
  let store = initialRun;
  let writeCalls = 0;
  const usageLogs: LogProviderUsageInput[] = [];
  const agentRunUpdates: Array<{ id: string; input: UpdateAgentRunInput }> = [];
  const runPatches: RunPatch[] = [];

  const deps: ApolloEnrichmentRunnerDeps = {
    loadRun: async () => store,
    updateRun: async (_id, patch) => {
      runPatches.push(patch);
      store = {
        ...store,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      };
    },
    // In-memory stand-in for the atomic claim (17B.4X.7C.2): mirrors the
    // production UPDATE ... WHERE status='ready_to_enrich' contract against
    // this harness's in-memory store instead of a real database.
    claimRunForExecution: async (runId) => {
      if (store.id !== runId) return { status: 'not_found' };
      if (store.status !== 'ready_to_enrich') {
        return { status: 'not_ready', currentStatus: store.status };
      }
      store = { ...store, status: 'enriching' };
      return { status: 'claimed', row: store };
    },
    runApollo: async () => apolloResult,
    writeCandidates: async (_runId, candidates) => {
      writeCalls += 1;
      return { inserted: candidates.length, skippedNoName: 0 };
    },
    // Stub por defecto: NUNCA ejecuta Apollo real. Refleja si el candidato ya
    // es accionable; no completa nada. Tests específicos lo sobreescriben.
    completeContact: async ({ candidate, relevanceStatus }) => {
      const actionable = isActionableContactCandidate(candidate, relevanceStatus);
      return {
        status: 'skipped',
        contact: candidate,
        completedFields: [],
        wasActionableBefore: actionable,
        isActionableAfter: actionable,
        reason: actionable ? 'candidate_already_actionable' : 'insufficient_input_for_match',
      } satisfies CompleteContactResult;
    },
    loadApolloUnitCost: async () => 0.00875,
    logUsage: async (input) => {
      usageLogs.push(input);
      return true;
    },
    createStep: async () => ({ id: 'step-1' }) as unknown as AgentRunStep,
    finishStep: async () => true,
    // In-memory stand-in for agent_runs terminalization (Hito 17B.4X.7C.3B.2) —
    // never hits Supabase; tests assert against getAgentRunUpdates().
    updateAgentRun: async (id, input) => {
      agentRunUpdates.push({ id, input });
      return true;
    },
  };

  return {
    deps,
    getStore: () => store,
    getWriteCalls: () => writeCalls,
    getUsageLogged: () => usageLogs.length > 0,
    getUsageLogs: () => usageLogs,
    getAgentRunUpdates: () => agentRunUpdates,
    getRunPatches: () => runPatches,
  };
}

describe('executeContactEnrichmentApolloRun', () => {
  it('inserta candidatos y deja el run en ready_for_review', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [person('a', 'a@corp.com'), person('b', 'b@corp.com')],
      attempts: [
        { attempt: 'strict_hr_department', filters: 'org(dominio=corp.com); department=HR', rawResultsCount: 2 },
      ],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 2, rawResultsCount: 2 },
    };
    const h = makeHarness(makeRun(), apollo);

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'ready_for_review');
    assert.equal(result.candidatesCreated, 2);
    assert.equal(h.getStore().status, 'ready_for_review');
    assert.equal(h.getUsageLogged(), true);
    // 17B.4X.7C.3B.2 — agent_runs también terminaliza cuando hay candidatos.
    const updates = h.getAgentRunUpdates();
    assert.equal(updates.length, 1);
    assert.equal(updates[0].id, 'ar-1');
    assert.equal(updates[0].input.status, 'completed');
    assert.equal(typeof updates[0].input.finished_at, 'string');
    assert.equal(updates[0].input.results_generated, 2);
    assert.equal(updates[0].input.metadata, undefined, 'no debe tocar metadata existente');
  });

  it('preserva existing_contacts_snapshot y actualiza summary', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [person('a', 'a@corp.com')],
      attempts: [
        { attempt: 'strict_hr_department', filters: 'org(dominio=corp.com); department=HR', rawResultsCount: 1 },
      ],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 1, rawResultsCount: 1 },
    };
    const h = makeHarness(makeRun(), apollo);

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    const summary = h.getStore().summary as Record<string, unknown>;
    // snapshot intacto
    const snapshot = summary.existing_contacts_snapshot as Record<string, unknown>;
    const combined = snapshot.combined as Record<string, unknown>;
    assert.deepEqual(combined.existing_emails, ['existing@corp.com']);
    // summary enriquecido
    assert.equal(summary.totalCandidates, 1);
    const apolloBlock = summary.apollo_enrichment as Record<string, unknown>;
    assert.equal(apolloBlock.status, 'success');
    assert.equal(apolloBlock.inserted_candidates_count, 1);
  });

  it('omite exact_duplicates contra el snapshot (no se insertan)', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      // 'existing@corp.com' ya está en el snapshot → exact_duplicate
      people: [person('a', 'existing@corp.com'), person('b', 'nuevo@corp.com')],
      attempts: [
        { attempt: 'strict_hr_department', filters: 'org(dominio=corp.com); department=HR', rawResultsCount: 2 },
      ],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 2, rawResultsCount: 2 },
    };
    const h = makeHarness(makeRun(), apollo);

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.candidatesCreated, 1);
    assert.equal(result.duplicatesSkipped, 1);
    const apolloBlock = (h.getStore().summary as Record<string, unknown>)
      .apollo_enrichment as Record<string, unknown>;
    assert.equal(apolloBlock.exact_duplicates_count, 1);
  });

  it('proveedor no conectado → run failed controlado, snapshot preservado', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'error',
      people: [],
      attempts: [],
      reason: 'Apollo no está conectado o no tiene credenciales disponibles',
    };
    const h = makeHarness(makeRun(), apollo);

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'error');
    assert.equal(result.providerStatus, 'error');
    assert.equal(h.getStore().status, 'failed');
    assert.equal(h.getWriteCalls(), 0); // nunca intenta escribir candidatos
    const summary = h.getStore().summary as Record<string, unknown>;
    const snapshot = summary.existing_contacts_snapshot as Record<string, unknown>;
    assert.ok(snapshot.combined, 'snapshot debe seguir presente');
    const apolloBlock = summary.apollo_enrichment as Record<string, unknown>;
    assert.equal(apolloBlock.status, 'error');
    // 17B.4X.7C.3B.2 — agent_runs debe terminalizar como failed también.
    const updates = h.getAgentRunUpdates();
    assert.equal(updates.length, 1);
    assert.equal(updates[0].input.status, 'failed');
    assert.equal(typeof updates[0].input.finished_at, 'string');
    assert.equal(updates[0].input.results_generated, 0);
    assert.ok(updates[0].input.error_message, 'error_message debe estar presente');
    assert.equal(updates[0].input.metadata, undefined, 'no debe tocar metadata existente');
  });

  it('los 3 intentos en 0 → completed, no_contacts_found y search_attempts en summary', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [],
      attempts: [
        { attempt: 'strict_hr_department', filters: 'org(dominio=corp.com); department=HR', rawResultsCount: 0 },
        { attempt: 'hr_titles_without_department', filters: 'org(dominio=corp.com); titles=HR', rawResultsCount: 0 },
        { attempt: 'broad_seniorities_only', filters: 'org(dominio=corp.com); seniorities', rawResultsCount: 0 },
      ],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 0, rawResultsCount: 0 },
    };
    const h = makeHarness(makeRun(), apollo);

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'completed');
    assert.equal(result.totalCandidates, 0);
    assert.equal(h.getStore().status, 'completed');
    const summary = h.getStore().summary as Record<string, unknown>;
    assert.equal(summary.no_contacts_found, true);
    // snapshot intacto tras 0 resultados
    const snapshot = summary.existing_contacts_snapshot as Record<string, unknown>;
    assert.ok(snapshot.combined, 'snapshot debe seguir presente');
    // search_attempts presentes en el bloque apollo_enrichment
    const apolloBlock = summary.apollo_enrichment as Record<string, unknown>;
    const attempts = apolloBlock.search_attempts as Array<Record<string, unknown>>;
    assert.equal(attempts.length, 3);
    assert.deepEqual(
      attempts.map((a) => a.attempt),
      ['strict_hr_department', 'hr_titles_without_department', 'broad_seniorities_only'],
    );

    // ── 17B.4X.7C.3B.2 — regresión del bug live (SITECO, run fe613742) ──────
    // raw_results_count=0, inserted_candidates_count=0, credits_used=0,
    // contact_enrichment_runs.status=completed → agent_runs también debe
    // terminalizar (antes quedaba running/finished_at=null indefinidamente).
    const updates = h.getAgentRunUpdates();
    assert.equal(updates.length, 1, 'agent_runs debe recibir exactamente una terminalización');
    const [update] = updates;
    assert.equal(update.id, 'ar-1');
    assert.equal(update.input.status, 'completed');
    assert.equal(typeof update.input.finished_at, 'string');
    assert.ok(update.input.finished_at, 'finished_at debe estar seteado');
    assert.equal(update.input.results_generated, 0);
    assert.equal(update.input.error_message, undefined);
    assert.equal(update.input.metadata, undefined, 'requestId/attemptOrder/intendedProvider no deben tocarse');
  });

  it('summary incluye search_attempts cuando hubo fallback con resultados', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [person('a', 'a@corp.com')],
      attempts: [
        { attempt: 'strict_hr_department', filters: 'org(dominio=corp.com); department=HR', rawResultsCount: 0 },
        { attempt: 'hr_titles_without_department', filters: 'org(dominio=corp.com); titles=HR', rawResultsCount: 4 },
      ],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 4, rawResultsCount: 4 },
    };
    const h = makeHarness(makeRun(), apollo);

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    const apolloBlock = (h.getStore().summary as Record<string, unknown>)
      .apollo_enrichment as Record<string, unknown>;
    const attempts = apolloBlock.search_attempts as Array<Record<string, unknown>>;
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0].raw_results_count, 0);
    assert.equal(attempts[1].raw_results_count, 4);
    assert.equal(attempts[1].attempt, 'hr_titles_without_department');
  });

  it('rechaza runs que no están en ready_to_enrich (sin mutar estado)', async () => {
    const h = makeHarness(makeRun({ status: 'completed' }), {
      status: 'success',
      people: [],
      attempts: [],
    });

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'error');
    assert.equal(h.getStore().status, 'completed'); // sin cambios
    assert.equal(h.getWriteCalls(), 0);
  });

  // ── Atomic execution claim (Hito 17B.4X.7C.2) ───────────────────────────────

  it('claim not_ready: NUNCA llama a Apollo, ni escribe candidatos, ni registra usage', async () => {
    let apolloCalled = false;
    const h = makeHarness(makeRun({ status: 'enriching' }), {
      status: 'success',
      people: [person('a', 'a@corp.com')],
      attempts: [],
    });
    h.deps.runApollo = async () => {
      apolloCalled = true;
      throw new Error('runApollo NUNCA debe llamarse cuando el claim falla');
    };

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(apolloCalled, false, 'Apollo no debe ejecutarse tras un claim fallido');
    assert.equal(result.status, 'error');
    assert.equal(h.getWriteCalls(), 0);
    assert.equal(h.getUsageLogged(), false);
    assert.equal(h.getStore().status, 'enriching'); // sin mutar — el claim no reabre ni cambia el estado ajeno
  });

  it('claim not_found: NUNCA llama a Apollo cuando el run no existe', async () => {
    let apolloCalled = false;
    const h = makeHarness(makeRun(), {
      status: 'success',
      people: [person('a', 'a@corp.com')],
      attempts: [],
    });
    h.deps.claimRunForExecution = async () => ({ status: 'not_found' });
    h.deps.runApollo = async () => {
      apolloCalled = true;
      throw new Error('runApollo NUNCA debe llamarse cuando el run no existe');
    };

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(apolloCalled, false);
    assert.equal(result.status, 'error');
    assert.equal(result.error, 'Run de enriquecimiento no encontrado');
    assert.equal(h.getWriteCalls(), 0);
  });

  it('dos llamadas concurrentes al mismo runId: solo una gana el claim y llama a Apollo', async () => {
    let apolloCallCount = 0;
    const h = makeHarness(makeRun(), {
      status: 'success',
      people: [person('a', 'a@corp.com')],
      attempts: [],
    });
    const originalClaim = h.deps.claimRunForExecution!;
    h.deps.runApollo = async () => {
      apolloCallCount += 1;
      return { status: 'success', people: [person('a', 'a@corp.com')], attempts: [] };
    };

    // Simula dos llamadas concurrentes reclamando el mismo attempt: el claim
    // atómico del harness ya serializa sobre `store`, así que la segunda
    // observa 'enriching' y pierde — exactamente el contrato que el UPDATE
    // condicional real garantiza en Postgres.
    const [resultA, resultB] = await Promise.all([
      executeContactEnrichmentApolloRun('run-1', 'user-1', { ...h.deps, claimRunForExecution: originalClaim }),
      executeContactEnrichmentApolloRun('run-1', 'user-1', { ...h.deps, claimRunForExecution: originalClaim }),
    ]);

    const statuses = [resultA.status, resultB.status].sort();
    assert.deepEqual(statuses, ['error', 'ready_for_review']);
    assert.equal(apolloCallCount, 1, 'Apollo debe ejecutarse exactamente una vez entre ambas llamadas');
  });

  // ── Filtro de relevancia/calidad (Hito 17A.3B) ──────────────────────────────

  it('10 perfiles, 0 insertables (todo ruido) → completed, NO ready_for_review', async () => {
    const noise = (id: string): ApolloPerson => ({
      id,
      first_name: 'Dev',
      last_name: id,
      title: 'Software Engineer',
      email: `${id}@corp.com`,
      linkedin_url: null,
      phone_numbers: [],
      organization: null,
    });
    const people = Array.from({ length: 10 }, (_, i) => noise(`n${i}`));
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people,
      attempts: [{ attempt: 'broad_org_name_only', filters: 'org(nombre=Corp)', rawResultsCount: 10 }],
      chosenAttempt: 'broad_org_name_only',
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 10, rawResultsCount: 10 },
    };
    const h = makeHarness(makeRun(), apollo);

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'completed');
    assert.equal(result.candidatesCreated, 0);
    assert.equal(result.evaluatedCount, 10);
    assert.equal(result.rejectedByRelevance, 10);
    assert.equal(result.noReviewableContactsFound, true);
    assert.equal(h.getStore().status, 'completed');
    const summary = h.getStore().summary as Record<string, unknown>;
    assert.equal(summary.no_reviewable_contacts_found, true);
    assert.equal(summary.no_contacts_found, false);
    const apolloBlock = summary.apollo_enrichment as Record<string, unknown>;
    const filter = apolloBlock.relevance_filter as Record<string, unknown>;
    assert.equal(filter.evaluated_count, 10);
    assert.equal(filter.inserted_for_review_count, 0);
    assert.equal(filter.rejected_count, 10);
    assert.equal(filter.not_relevant_count, 10);
  });

  it('10 perfiles, 2 insertables (HR) → ready_for_review y summary cuenta insertados/rechazados', async () => {
    const noise = (id: string): ApolloPerson => ({
      id,
      first_name: 'Dev',
      last_name: id,
      title: 'Software Engineer',
      email: `${id}@corp.com`,
      linkedin_url: null,
      phone_numbers: [],
      organization: null,
    });
    const people: ApolloPerson[] = [
      ...Array.from({ length: 8 }, (_, i) => noise(`n${i}`)),
      person('hr1', 'hr1@corp.com'),
      person('hr2', 'hr2@corp.com'),
    ];
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people,
      attempts: [{ attempt: 'broad_seniorities_only', filters: 'org(dominio=corp.com); seniorities', rawResultsCount: 10 }],
      chosenAttempt: 'broad_seniorities_only',
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 10, rawResultsCount: 10 },
    };
    const h = makeHarness(makeRun(), apollo);

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'ready_for_review');
    assert.equal(result.candidatesCreated, 2);
    assert.equal(result.evaluatedCount, 10);
    assert.equal(result.rejectedByRelevance, 8);
    assert.equal(result.noReviewableContactsFound, false);
    assert.equal(h.getStore().status, 'ready_for_review');
    const summary = h.getStore().summary as Record<string, unknown>;
    const apolloBlock = summary.apollo_enrichment as Record<string, unknown>;
    const filter = apolloBlock.relevance_filter as Record<string, unknown>;
    assert.equal(filter.evaluated_count, 10);
    assert.equal(filter.inserted_for_review_count, 2);
    assert.equal(filter.rejected_count, 8);
    assert.equal(filter.high_relevance_count, 2);
  });

  it('candidatos insertados llevan relevance + apollo_search_attempt en enrichment_metadata', async () => {
    let writtenRows: DeduplicatedContactLike[] = [];
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [person('hr1', 'hr1@corp.com')],
      attempts: [{ attempt: 'org_name_hr_titles', filters: 'org(nombre=Corp); titles=HR', rawResultsCount: 1 }],
      chosenAttempt: 'org_name_hr_titles',
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 1, rawResultsCount: 1 },
    };
    const h = makeHarness(makeRun(), apollo);
    h.deps.writeCandidates = async (_runId, candidates) => {
      writtenRows = candidates as unknown as DeduplicatedContactLike[];
      return { inserted: candidates.length, skippedNoName: 0 };
    };

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(writtenRows.length, 1);
    const meta = writtenRows[0].enrichmentMetadata;
    assert.equal(meta.apollo_search_attempt, 'org_name_hr_titles');
    const relevance = meta.relevance as Record<string, unknown>;
    assert.equal(relevance.status, 'high_relevance');
    assert.ok(Array.isArray(relevance.matched_keywords));
  });

  it('NO crea contactos finales: solo escribe en staging vía writeCandidates', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [person('a', 'a@corp.com'), person('b', 'b@corp.com')],
      attempts: [
        { attempt: 'strict_hr_department', filters: 'org(dominio=corp.com); department=HR', rawResultsCount: 2 },
      ],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 2, rawResultsCount: 2 },
    };
    const h = makeHarness(makeRun(), apollo);

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    // El único canal de escritura de personas es el writer de staging.
    assert.equal(h.getWriteCalls(), 1);
    // El estado final es de revisión, nunca promueve a contactos reales.
    assert.equal(result.runStatus, 'ready_for_review');
  });

  // ── Completado selectivo + filtro accionable (Hito 17A.3C) ──────────────────

  /** Perfil HR relevante PERO sin canal accionable (legacy "Mauricio"). */
  function personNoChannel(id: string): ApolloPerson {
    return {
      id,
      first_name: 'Persona',
      last_name: id,
      title: 'HR Manager',
      email: null,
      linkedin_url: null,
      phone_numbers: [],
      organization: { id: 'org-1', name: 'Corp', website_url: 'https://corp.com' },
      seniority: 'manager',
      departments: ['human_resources'],
      country: 'Colombia',
    };
  }

  function apolloWith(people: ApolloPerson[]): ApolloPeopleAdapterResult {
    return {
      status: 'success',
      people,
      attempts: [
        { attempt: 'hr_titles_without_department', filters: 'org(dominio=corp.com); titles=HR', rawResultsCount: people.length },
      ],
      chosenAttempt: 'hr_titles_without_department',
      providerUsage: {
        provider: 'apollo',
        operation: 'people_search',
        creditsUsed: people.length,
        rawResultsCount: people.length,
      },
    };
  }

  it('completa email vía match → inserta candidato y queda ready_for_review', async () => {
    const h = makeHarness(makeRun(), apolloWith([personNoChannel('m1')]));
    h.deps.completeContact = async ({ candidate }) => ({
      status: 'completed',
      contact: { ...candidate, email: 'm1@corp.com' },
      completedFields: ['email'],
      wasActionableBefore: false,
      isActionableAfter: true,
      providerUsage: { provider: 'apollo', operation: 'person_match', creditsUsed: 1 },
    });

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'ready_for_review');
    assert.equal(result.candidatesCreated, 1);
    assert.equal(result.completionCompleted, 1);
    assert.equal(result.actionableContactsCount, 1);
  });

  it('completa LinkedIn vía match → inserta candidato', async () => {
    const h = makeHarness(makeRun(), apolloWith([personNoChannel('m1')]));
    h.deps.completeContact = async ({ candidate }) => ({
      status: 'completed',
      contact: { ...candidate, linkedinUrl: 'https://linkedin.com/in/m1' },
      completedFields: ['linkedin_url'],
      wasActionableBefore: false,
      isActionableAfter: true,
      providerUsage: { provider: 'apollo', operation: 'person_match', creditsUsed: 1 },
    });

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.candidatesCreated, 1);
    assert.equal(result.status, 'ready_for_review');
  });

  it('AGENT2A-LUSHA-EMAIL-FALLBACK-1 — Apollo deja sin correo → Lusha lo completa antes de escribir', async () => {
    const h = makeHarness(makeRun(), apolloWith([personNoChannel('m1')]));
    h.deps.completeContact = async ({ candidate }) => ({
      status: 'completed',
      contact: { ...candidate, linkedinUrl: 'https://linkedin.com/in/m1' },
      completedFields: ['linkedin_url'],
      wasActionableBefore: false,
      isActionableAfter: true,
      providerUsage: { provider: 'apollo', operation: 'person_match', creditsUsed: 1 },
    });
    let written: Array<{ email: string | null; enrichmentMetadata: Record<string, unknown> }> = [];
    h.deps.writeCandidates = async (_runId, candidates) => {
      written = candidates as unknown as typeof written;
      return { inserted: candidates.length, skippedNoName: 0 };
    };
    let receivedWithoutEmail = 0;
    h.deps.fillMissingEmails = async (contacts) => {
      receivedWithoutEmail = contacts.filter((c) => !c.email).length;
      return {
        contacts: contacts.map((c) => ({ ...c, email: 'm1@acme.com', enrichmentMetadata: { ...c.enrichmentMetadata, email_source: 'lusha' } })),
        summary: {
          enabled: true, without_email_count: 1, attempted_count: 1, skipped_over_cap_count: 0,
          skipped_no_identifier_count: 0, identity_not_found_count: 0, identity_ambiguous_count: 0,
          identity_error_count: 0, emails_found_count: 1, enrich_without_email_count: 0,
          search_credits: 1, enrich_credits: 1, known_cost_usd: 0.05, stopped_reason: null, max_per_run: 5,
        },
      };
    };

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(receivedWithoutEmail, 1);
    assert.equal(result.candidatesCreated, 1);
    assert.equal(written[0]?.email, 'm1@acme.com');
    assert.equal(written[0]?.enrichmentMetadata.email_source, 'lusha');
    assert.ok(written[0]?.enrichmentMetadata.company_consistency, 'pertenencia recalculada con el correo');
    const summary = h.getStore().summary as { apollo_enrichment?: { lusha_email_fallback?: { emails_found_count: number } } };
    assert.equal(summary.apollo_enrichment?.lusha_email_fallback?.emails_found_count, 1);
  });

  it('match falla → no rompe el run, candidato sin canal NO se inserta', async () => {
    const h = makeHarness(makeRun(), apolloWith([personNoChannel('m1')]));
    h.deps.completeContact = async ({ candidate }) => ({
      status: 'error',
      contact: candidate,
      completedFields: [],
      wasActionableBefore: false,
      isActionableAfter: false,
      reason: 'boom',
    });

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'completed');
    assert.equal(result.candidatesCreated, 0);
    assert.equal(h.getStore().status, 'completed');
  });

  it('ningún candidato queda accionable → status completed, no_actionable_contacts_found', async () => {
    const h = makeHarness(makeRun(), apolloWith([personNoChannel('m1'), personNoChannel('m2')]));
    // completeContact default skip (no completa) → siguen sin canal.

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'completed');
    assert.equal(result.candidatesCreated, 0);
    assert.equal(result.noActionableContactsFound, true);
    const summary = h.getStore().summary as Record<string, unknown>;
    assert.equal(summary.no_actionable_contacts_found, true);
  });

  it('2 candidatos quedan accionables → ready_for_review', async () => {
    const h = makeHarness(makeRun(), apolloWith([personNoChannel('m1'), personNoChannel('m2')]));
    h.deps.completeContact = async ({ candidate }) => ({
      status: 'completed',
      contact: { ...candidate, email: `${candidate.lastName}@corp.com` },
      completedFields: ['email'],
      wasActionableBefore: false,
      isActionableAfter: true,
      providerUsage: { provider: 'apollo', operation: 'person_match', creditsUsed: 1 },
    });

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'ready_for_review');
    assert.equal(result.candidatesCreated, 2);
    assert.equal(result.actionableContactsCount, 2);
  });

  // ── Trazabilidad provider_usage_logs (Hito 17A.6E) ──────────────────────────

  it('Caso A — 0 resultados registra usage log con credits=0, status=success', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [],
      attempts: [
        { attempt: 'strict_hr_department', filters: 'org(dominio=siesa.com); department=HR', rawResultsCount: 0 },
        { attempt: 'hr_titles_without_department', filters: 'org(dominio=siesa.com); titles=HR', rawResultsCount: 0 },
        { attempt: 'broad_seniorities_only', filters: 'org(dominio=siesa.com); seniorities', rawResultsCount: 0 },
      ],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 0, rawResultsCount: 0 },
      searchGuardrail: {
        max_search_attempts: 3,
        max_results_per_attempt: 5,
        max_results_per_run: 15,
        estimated_search_credits: 0,
        blocked_by_search_budget: false,
        stopped_early_reason: 'all_attempts_exhausted',
      },
    };
    const h = makeHarness(makeRun({ company_name: 'Siesa', company_domain: 'siesa.com' }), apollo);

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    const logs = h.getUsageLogs();
    assert.ok(logs.length >= 1, 'debe haber al menos un usage log');
    const searchLog = logs.find((l) => l.operation_key === 'people_search');
    assert.ok(searchLog, 'debe existir log people_search');
    assert.equal(searchLog.status, 'success');
    assert.equal(searchLog.credits_used, 0);
    assert.equal(searchLog.results_returned, 0);
    assert.equal(searchLog.estimated_cost_usd, 0);
    assert.equal((searchLog.metadata as Record<string, unknown>)?.company_name, 'Siesa');
    assert.equal((searchLog.metadata as Record<string, unknown>)?.company_domain, 'siesa.com');
    assert.equal((searchLog.metadata as Record<string, unknown>)?.raw_results_count, 0);
    assert.ok(
      (searchLog.metadata as Record<string, unknown>)?.search_guardrail,
      'metadata debe incluir search_guardrail',
    );
  });

  it('Caso A — 0 resultados: credits_used=0 y estimated_cost_usd=0 en el log', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [],
      attempts: [],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 0, rawResultsCount: 0 },
    };
    const h = makeHarness(makeRun(), apollo);

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    const searchLog = h.getUsageLogs().find((l) => l.operation_key === 'people_search');
    assert.ok(searchLog);
    assert.equal(searchLog.credits_used, 0);
    assert.equal(searchLog.estimated_cost_usd, 0);
  });

  it('Caso B — error de proveedor registra usage log con status=error', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'error',
      people: [],
      attempts: [],
      reason: 'Apollo no está conectado o no tiene credenciales disponibles',
    };
    const h = makeHarness(makeRun({ company_name: 'Siesa', company_domain: 'siesa.com' }), apollo);

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'error');
    const logs = h.getUsageLogs();
    assert.ok(logs.length >= 1, 'debe haber al menos un usage log incluso con error');
    const errorLog = logs.find((l) => l.operation_key === 'people_search');
    assert.ok(errorLog, 'debe existir log people_search');
    assert.equal(errorLog.status, 'error');
    assert.equal(errorLog.credits_used, 0);
    assert.ok(errorLog.error_message, 'debe incluir error_message');
    assert.equal((errorLog.metadata as Record<string, unknown>)?.company_name, 'Siesa');
  });

  it('Caso C — resultados normales conservan logging existente', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [person('a', 'a@corp.com'), person('b', 'b@corp.com')],
      attempts: [{ attempt: 'strict_hr_department', filters: 'org(dominio=corp.com)', rawResultsCount: 2 }],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 2, rawResultsCount: 2 },
    };
    const h = makeHarness(makeRun(), apollo);

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    const searchLog = h.getUsageLogs().find((l) => l.operation_key === 'people_search');
    assert.ok(searchLog, 'debe existir log people_search');
    assert.equal(searchLog.status, 'success');
    // AGENT2A-APOLLO-PEOPLE-SEARCH-BILLING-TRUTH-1 — antes se afirmaba
    // `credits_used === 2` (1 por resultado). People Search no cobra: el costo es 0 y
    // el VOLUMEN sigue siendo 2 en los campos operativos.
    assert.equal(searchLog.credits_used, 0);
    assert.equal(searchLog.estimated_cost_usd, 0);
    assert.equal(searchLog.results_returned, 2);
    assert.equal((searchLog.metadata as Record<string, unknown>)?.raw_results_count, 2);
  });

  it('Caso D — búsqueda bloqueada (skipped) no registra success falso', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'skipped',
      people: [],
      attempts: [],
      reason: 'Datos insuficientes para Apollo: falta dominio y nombre de empresa',
    };
    const h = makeHarness(makeRun(), apollo);

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    const successLog = h.getUsageLogs().find((l) => l.status === 'success');
    assert.equal(successLog, undefined, 'no debe haber log success cuando se saltó sin llamar Apollo');
  });

  it('metadata incluye search_guardrail cuando hay resultados', async () => {
    const guardrail: SearchGuardrailMeta = {
      max_search_attempts: 3,
      max_results_per_attempt: 5,
      max_results_per_run: 15,
      estimated_search_credits: 1,
      blocked_by_search_budget: false,
      stopped_early_reason: 'target_reviewable_reached',
    };
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [person('a', 'a@corp.com')],
      attempts: [{ attempt: 'strict_hr_department', filters: 'org(dominio=corp.com)', rawResultsCount: 1 }],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 1, rawResultsCount: 1 },
      searchGuardrail: guardrail,
    };
    const h = makeHarness(makeRun(), apollo);

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    const searchLog = h.getUsageLogs().find((l) => l.operation_key === 'people_search');
    assert.ok(searchLog);
    const sg = (searchLog.metadata as Record<string, unknown>)?.search_guardrail as Record<string, unknown>;
    assert.ok(sg, 'search_guardrail debe estar en metadata');
    assert.equal(sg.stopped_early_reason, 'target_reviewable_reached');
  });

  it('no ejecuta Apollo real en ningún test — todos usan stub runApollo', async () => {
    // Este test verifica que el harness intercepte la llamada Apollo sin red real.
    let apolloCalled = false;
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [],
      attempts: [],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 0, rawResultsCount: 0 },
    };
    const h = makeHarness(makeRun(), apollo);
    h.deps.runApollo = async () => {
      apolloCalled = true;
      return apollo;
    };

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(apolloCalled, true, 'runApollo stub fue invocado');
    // Si hubiera llamada real, necesitaría credenciales y fallaría en CI.
  });

  it('summary incluye el bloque contact_completion', async () => {
    const h = makeHarness(makeRun(), apolloWith([personNoChannel('m1')]));
    h.deps.completeContact = async ({ candidate }) => ({
      status: 'completed',
      contact: { ...candidate, email: 'm1@corp.com' },
      completedFields: ['email'],
      wasActionableBefore: false,
      isActionableAfter: true,
      providerUsage: { provider: 'apollo', operation: 'person_match', creditsUsed: 1 },
    });

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    const apolloBlock = (h.getStore().summary as Record<string, unknown>)
      .apollo_enrichment as Record<string, unknown>;
    const completion = apolloBlock.contact_completion as Record<string, unknown>;
    assert.ok(completion, 'contact_completion debe existir');
    assert.equal(completion.eligible_count, 1);
    assert.equal(completion.completed_count, 1);
    assert.equal(completion.actionable_after_completion_count, 1);
    assert.equal(completion.max_completion_candidates, 5);
    const fields = completion.completed_fields_count as Record<string, number>;
    assert.equal(fields.email, 1);
  });

  it('budget_check presente en log cuando triggeredBy es null (no_triggered_by)', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [],
      attempts: [],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 0, rawResultsCount: 0 },
    };
    const h = makeHarness(makeRun(), apollo);
    // triggeredBy = undefined → debe producir budget_check con technical_error='no_triggered_by'
    await executeContactEnrichmentApolloRun('run-1', undefined, h.deps);

    const searchLog = h.getUsageLogs().find((l) => l.operation_key === 'people_search');
    assert.ok(searchLog, 'debe existir log people_search');
    const bc = (searchLog.metadata as Record<string, unknown>)?.budget_check as Record<string, unknown>;
    assert.ok(bc, 'budget_check no debe ser null cuando triggeredBy es undefined');
    assert.equal(bc.mode, 'alert_only');
    assert.equal(bc.allowed, true);
    assert.equal(bc.technical_error, 'no_triggered_by');
  });

  it('budget_check presente en log cuando Apollo devuelve 0 resultados con triggeredBy', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [],
      attempts: [],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 0, rawResultsCount: 0 },
    };
    const h = makeHarness(makeRun(), apollo);
    h.deps.evaluateBudget = async () => ({
      mode: 'alert_only',
      provider_key: 'apollo',
      allowed: true,
      would_block_in_enforcement: false,
      scope_applied: 'global',
      matched_rule_id: null,
      on_exceed: null,
      reason: null,
      consumed_credits: 10,
      projected_credits: 1,
      remaining_credits: 490,
    });

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    const searchLog = h.getUsageLogs().find((l) => l.operation_key === 'people_search');
    assert.ok(searchLog);
    const bc = (searchLog.metadata as Record<string, unknown>)?.budget_check as Record<string, unknown>;
    assert.ok(bc, 'budget_check no debe ser null');
    assert.equal(bc.mode, 'alert_only');
    assert.equal(bc.consumed_credits, 10);
  });

  it('budget_check presente en log cuando Apollo devuelve error', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'error',
      people: [],
      attempts: [],
      reason: 'Apollo no conectado',
    };
    const h = makeHarness(makeRun(), apollo);
    h.deps.evaluateBudget = async () => ({
      mode: 'alert_only',
      provider_key: 'apollo',
      allowed: true,
      would_block_in_enforcement: false,
      scope_applied: 'global',
      matched_rule_id: null,
      on_exceed: null,
      reason: null,
      consumed_credits: 5,
      projected_credits: 1,
      remaining_credits: 495,
    });

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    const errorLog = h.getUsageLogs().find((l) => l.operation_key === 'people_search');
    assert.ok(errorLog, 'debe existir log people_search en rama error');
    assert.equal(errorLog.status, 'error');
    const bc = (errorLog.metadata as Record<string, unknown>)?.budget_check as Record<string, unknown>;
    assert.ok(bc, 'budget_check no debe ser null en rama error');
    assert.equal(bc.mode, 'alert_only');
  });

  // ── Tests adicionales — costos Apollo por tipo de operación (aclaración crítica) ──

  // Test 1 — Perfil prometedor entra a completion solo si hay presupuesto (guardrail permite)
  it('completeContact es llamado para perfiles elegibles cuando el guardrail permite', async () => {
    let completionCalls = 0;
    const h = makeHarness(makeRun(), apolloWith([personNoChannel('m1'), personNoChannel('m2')]));
    h.deps.completeContact = async ({ candidate }) => {
      completionCalls += 1;
      return {
        status: 'completed',
        contact: { ...candidate, email: `${candidate.lastName}@corp.com` },
        completedFields: ['email'],
        wasActionableBefore: false,
        isActionableAfter: true,
        providerUsage: { provider: 'apollo', operation: 'person_match', creditsUsed: 1 },
      };
    };

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    // Con 2 perfiles elegibles y guardrail que permite (2 × 1 = 2 créditos ≤ 10 max),
    // completeContact debe ser invocado exactamente 2 veces.
    assert.equal(completionCalls, 2, 'completeContact debe llamarse por cada perfil elegible dentro del presupuesto');
  });

  // Test 2 — Máximo 3 perfiles entran a completion
  it('completeContact se llama como máximo 5 veces aunque haya más perfiles elegibles', async () => {
    let completionCalls = 0;
    // 7 perfiles HR relevantes — solo 5 deben pasar a completion (MAX_COMPLETION_CANDIDATES=5,
    // AGENT2A-COVERAGE-DECISION-MAKERS-1)
    const people = Array.from({ length: 7 }, (_, i) => personNoChannel(`m${i}`));
    const h = makeHarness(makeRun(), apolloWith(people));
    h.deps.completeContact = async ({ candidate }) => {
      completionCalls += 1;
      return {
        status: 'completed',
        contact: { ...candidate, email: `${candidate.lastName}@corp.com` },
        completedFields: ['email'],
        wasActionableBefore: false,
        isActionableAfter: true,
        providerUsage: { provider: 'apollo', operation: 'person_match', creditsUsed: 1 },
      };
    };

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(completionCalls, 5, 'máximo 5 perfiles deben entrar a completion (MAX_COMPLETION_CANDIDATES)');
  });

  // Test 3 — Si search budget excedido → guardrail_blocked=true y completeContact NO se llama
  it('search budget excedido → guardrail_blocked=true en summary y completeContact no se llama', async () => {
    let completionCalls = 0;
    const blockedApollo: ApolloPeopleAdapterResult = {
      ...apolloWith([personNoChannel('m1'), personNoChannel('m2')]),
      searchGuardrail: {
        max_search_attempts: 3,
        max_results_per_attempt: 5,
        max_results_per_run: 15,
        estimated_search_credits: 20, // excede el límite
        blocked_by_search_budget: true,
        stopped_early_reason: 'search_budget_reached',
      },
    };
    const h = makeHarness(makeRun(), blockedApollo);
    h.deps.completeContact = async ({ candidate }) => {
      completionCalls += 1;
      return {
        status: 'completed',
        contact: { ...candidate, email: `${candidate.lastName}@corp.com` },
        completedFields: ['email'],
        wasActionableBefore: false,
        isActionableAfter: true,
        providerUsage: { provider: 'apollo', operation: 'person_match', creditsUsed: 1 },
      };
    };

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    // completeContact nunca debe llamarse cuando el guardrail bloquea.
    assert.equal(completionCalls, 0, 'completeContact no debe llamarse cuando guardrail bloquea');
    // El summary debe reflejar guardrail_blocked=true.
    const apolloBlock = (h.getStore().summary as Record<string, unknown>)
      .apollo_enrichment as Record<string, unknown>;
    const completion = apolloBlock.contact_completion as Record<string, unknown>;
    assert.ok(completion, 'contact_completion debe existir en el summary');
    const guardrail = completion.cost_guardrail as Record<string, unknown>;
    assert.equal(guardrail.guardrail_blocked, true, 'guardrail_blocked debe ser true');
    // Ningún candidato insertado porque completion fue bloqueado y los perfiles no tienen canal.
    assert.equal(result.candidatesCreated, 0);
  });

  // Test 5 — actual_credits_phone = 0 en el summary del guardrail de completion
  it('cost_guardrail.actual_credits_phone = 0 aunque el match devuelva datos', async () => {
    const h = makeHarness(makeRun(), apolloWith([personNoChannel('m1')]));
    h.deps.completeContact = async ({ candidate }) => ({
      status: 'completed',
      // Simula que el match devuelve email (canal accionable sin phone reveal).
      contact: { ...candidate, email: 'm1@corp.com' },
      completedFields: ['email'],
      wasActionableBefore: false,
      isActionableAfter: true,
      providerUsage: { provider: 'apollo', operation: 'person_match', creditsUsed: 1 },
    });

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    const apolloBlock = (h.getStore().summary as Record<string, unknown>)
      .apollo_enrichment as Record<string, unknown>;
    const completion = apolloBlock.contact_completion as Record<string, unknown>;
    const guardrail = completion.cost_guardrail as Record<string, unknown>;
    // Phone reveal automático desactivado → actual_credits_phone siempre 0.
    assert.equal(guardrail.actual_credits_phone, 0, 'actual_credits_phone debe ser siempre 0 (phone reveal desactivado)');
    assert.equal(guardrail.phone_completion_enabled, false, 'phone_completion_enabled debe ser false');
  });

  // Test 8 — Summary separa search credits de completion/reveal credits (logs independientes)
  it('logs separados para people_search y person_match cuando hay completion', async () => {
    const h = makeHarness(makeRun(), apolloWith([personNoChannel('m1'), personNoChannel('m2')]));
    h.deps.completeContact = async ({ candidate }) => ({
      status: 'completed',
      contact: { ...candidate, email: `${candidate.lastName}@corp.com` },
      completedFields: ['email'],
      wasActionableBefore: false,
      isActionableAfter: true,
      providerUsage: { provider: 'apollo', operation: 'person_match', creditsUsed: 1 },
    });

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    const logs = h.getUsageLogs();
    const searchLog = logs.find((l) => l.operation_key === 'people_search');
    const matchLog = logs.find((l) => l.operation_key === 'person_match');

    // Ambos logs deben existir por separado.
    assert.ok(searchLog, 'debe existir log people_search (búsqueda inicial)');
    assert.ok(matchLog, 'debe existir log person_match (completion/reveal)');

    // Los créditos de búsqueda y de completion son independientes.
    assert.ok((searchLog.credits_used ?? 0) >= 0, 'search log tiene sus propios créditos');
    assert.ok((matchLog.credits_used ?? 0) > 0, 'match log tiene créditos positivos (completion ejecutada)');

    // Los operation_key deben ser diferentes (separación explícita).
    assert.notEqual(searchLog.operation_key, matchLog.operation_key);
  });

  it('candidato insertado lleva bloque completion en enrichment_metadata', async () => {
    interface MetaRow { enrichmentMetadata: Record<string, unknown> }
    let written: MetaRow[] = [];
    const h = makeHarness(makeRun(), apolloWith([personNoChannel('m1')]));
    h.deps.completeContact = async ({ candidate }) => ({
      status: 'completed',
      contact: { ...candidate, email: 'm1@corp.com' },
      completedFields: ['email'],
      wasActionableBefore: false,
      isActionableAfter: true,
      providerUsage: { provider: 'apollo', operation: 'person_match', creditsUsed: 1 },
    });
    h.deps.writeCandidates = async (_runId, candidates) => {
      written = candidates as unknown as MetaRow[];
      return { inserted: candidates.length, skippedNoName: 0 };
    };

    await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(written.length, 1);
    const completion = written[0].enrichmentMetadata.completion as Record<string, unknown>;
    assert.equal(completion.status, 'completed');
    assert.equal(completion.had_actionable_channel, true);
    assert.deepEqual(completion.completed_fields, ['email']);
  });
});

// ── providers_used trace consistency (Hito 17B.4X.7C.3F) ──────────────────
//
// Apollo runs were reaching terminal states (completed/ready_for_review/
// failed) with providers_used=[] even though Apollo actually executed —
// while Lusha already persists providers_used=['lusha'] on its own success
// path. This suite locks in the fix contract: providers_used=['apollo'] is
// written in every branch where a real Apollo provider call happened, and
// is NEVER written when the run never reached Apollo (claim failures,
// missing credentials/not-connected).
describe('executeContactEnrichmentApolloRun — providers_used trace (17B.4X.7C.3F)', () => {
  it('A — success con 0 resultados (completed) → providers_used=["apollo"]', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [],
      attempts: [
        { attempt: 'strict_hr_department', filters: 'org(dominio=corp.com)', rawResultsCount: 0 },
      ],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 0, rawResultsCount: 0 },
    };
    const h = makeHarness(makeRun(), apollo);

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'completed');
    assert.equal(result.candidatesCreated, 0);
    assert.equal(h.getStore().status, 'completed');
    const finalPatch = h.getRunPatches().at(-1);
    assert.deepEqual(finalPatch?.providers_used, ['apollo']);
    // No cambia el resto del contrato existente.
    assert.equal(h.getAgentRunUpdates().at(-1)?.input.status, 'completed');
  });

  it('B — success con candidatos (ready_for_review) → providers_used=["apollo"]', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [person('a', 'a@corp.com'), person('b', 'b@corp.com')],
      attempts: [
        { attempt: 'strict_hr_department', filters: 'org(dominio=corp.com)', rawResultsCount: 2 },
      ],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 2, rawResultsCount: 2 },
    };
    const h = makeHarness(makeRun(), apollo);

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'ready_for_review');
    assert.equal(result.candidatesCreated, 2);
    const finalPatch = h.getRunPatches().at(-1);
    assert.deepEqual(finalPatch?.providers_used, ['apollo']);
  });

  it('C — provider error después de un intento real (network/response error) → providers_used=["apollo"]', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'error',
      people: [],
      attempts: [
        { attempt: 'strict_hr_department', filters: 'org(dominio=corp.com)', rawResultsCount: 0 },
      ],
      reason: 'Error de red consultando Apollo: fetch failed',
    };
    const h = makeHarness(makeRun(), apollo);

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'error');
    assert.equal(h.getStore().status, 'failed');
    const finalPatch = h.getRunPatches().at(-1);
    assert.deepEqual(finalPatch?.providers_used, ['apollo']);
    // No fallback, no reintento automático, no Lusha.
    assert.equal(h.getWriteCalls(), 0);
  });

  it('D — error al escribir candidatos después de un intento real → providers_used=["apollo"]', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'success',
      people: [person('a', 'a@corp.com')],
      attempts: [
        { attempt: 'strict_hr_department', filters: 'org(dominio=corp.com)', rawResultsCount: 1 },
      ],
      providerUsage: { provider: 'apollo', operation: 'people_search', creditsUsed: 1, rawResultsCount: 1 },
    };
    const h = makeHarness(makeRun(), apollo);
    h.deps.writeCandidates = async () => ({
      inserted: 0,
      skippedNoName: 0,
      error: 'insert failed: boom',
    });

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'error');
    assert.equal(h.getStore().status, 'failed');
    const finalPatch = h.getRunPatches().at(-1);
    assert.deepEqual(finalPatch?.providers_used, ['apollo']);
  });

  it('E — proveedor no conectado (sin credenciales, sin llamada real) → providers_used NUNCA se escribe', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'error',
      people: [],
      attempts: [],
      reason: 'Apollo no está conectado o no tiene credenciales disponibles',
    };
    const h = makeHarness(makeRun(), apollo);

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'error');
    assert.equal(h.getStore().status, 'failed');
    const finalPatch = h.getRunPatches().at(-1);
    assert.equal(finalPatch?.providers_used, undefined);
  });

  it('E2 — claim not_ready (run fuera de ready_to_enrich) → nunca llama a Apollo, providers_used no se toca', async () => {
    const h = makeHarness(makeRun({ status: 'enriching' }), {
      status: 'success',
      people: [],
      attempts: [],
    });

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'error');
    assert.equal(h.getRunPatches().length, 0, 'no debe actualizar el run cuando el claim falla');
  });

  it('E3 — claim not_found → nunca llama a Apollo, providers_used no se toca', async () => {
    const h = makeHarness(makeRun(), { status: 'success', people: [], attempts: [] });

    const result = await executeContactEnrichmentApolloRun('missing-run', 'user-1', h.deps);

    assert.equal(result.status, 'error');
    assert.equal(h.getRunPatches().length, 0);
  });

  it('skipped (datos insuficientes, sin llamada real) → providers_used no se toca', async () => {
    const apollo: ApolloPeopleAdapterResult = {
      status: 'skipped',
      people: [],
      attempts: [],
      reason: 'Datos insuficientes para Apollo: falta dominio y nombre de empresa',
    };
    const h = makeHarness(makeRun(), apollo);

    const result = await executeContactEnrichmentApolloRun('run-1', 'user-1', h.deps);

    assert.equal(result.status, 'skipped');
    const finalPatch = h.getRunPatches().at(-1);
    assert.equal(finalPatch?.providers_used, undefined);
  });
});
