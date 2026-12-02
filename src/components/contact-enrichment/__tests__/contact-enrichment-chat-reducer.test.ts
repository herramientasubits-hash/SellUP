/**
 * Tests — Contact Enrichment Conversational Wizard reducer (Hito 17A.2B)
 *
 * Pure unit tests. No network, no DOM. Uses Node.js built-in test runner.
 *
 * Sections:
 *   A — Initial state (blank + preloaded)
 *   B — Query classification + resolve input
 *   C — Resolution planning (planResolution)
 *   D — Reducer transitions
 *   E — Message integrity (unique ids, snapshot preservation)
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  contactEnrichmentChatReducer,
  createInitialContactEnrichmentChatState,
  classifyCompanyQuery,
  buildResolveInput,
  extractHubSpotCompanyId,
  buildExtraDataResolveInput,
  extraDataPrefill,
  planExtraDataResolution,
  planResolution,
  companyQueryBatch,
  isComposerUnlocked,
} from '../contact-enrichment-chat-reducer';
import type { ContactEnrichmentChatState } from '../contact-enrichment-chat-types';
import type {
  CompanyCandidate,
  CompanyResolutionResult,
  ContactEnrichmentRunResult,
} from '@/modules/contact-enrichment/types';

// ── Fixtures ────────────────────────────────────────────────────────────────

function sellupCandidate(overrides: Partial<CompanyCandidate> = {}): CompanyCandidate {
  return {
    source: 'sellup',
    name: 'Bancolombia',
    domain: 'bancolombia.com',
    country: 'CO',
    sellupAccountId: 'acc-1',
    matchConfidence: 1,
    ...overrides,
  };
}

function resolution(overrides: Partial<CompanyResolutionResult> = {}): CompanyResolutionResult {
  return {
    resolved: true,
    singleMatch: false,
    candidates: [],
    skippedHubSpot: false,
    ...overrides,
  };
}

function runResult(): ContactEnrichmentRunResult {
  return {
    runId: 'run-1',
    agentRunId: 'agent-1',
    status: 'ready_to_enrich',
    candidatesCount: 0,
    existingContactsSnapshot: {
      sellup: { status: 'skipped', contacts: [], count: 0, reason: 'Sin account ID de SellUp' },
      hubspot: { status: 'skipped', contacts: [], count: 0, reason: 'Sin HubSpot Company ID' },
      combined: {
        totalExistingContacts: 0,
        existingContactNames: [],
        existingEmails: [],
        existingLinkedinUrls: [],
        incompleteContacts: { missingEmail: 0, missingPhone: 0, missingLinkedin: 0 },
        sourceCounts: { sellup: 0, hubspot: 0 },
      },
    },
  };
}

// ── A — Initial state ─────────────────────────────────────────────────────────

describe('A — initial state', () => {
  it('A1 blank state starts at await_company with one assistant greeting', () => {
    const state = createInitialContactEnrichmentChatState();
    assert.equal(state.step, 'await_company');
    assert.equal(state.messages.length, 1);
    assert.equal(state.messages[0].role, 'assistant');
    assert.equal(state.selectedCandidate, null);
  });

  // Bryan 01-12: con empresa precargada se busca de una vez (sin «Confirmar empresa»).
  it('A2 preloaded company starts creating the request (direct search) with selected candidate', () => {
    const state = createInitialContactEnrichmentChatState({
      name: 'Empresa QA',
      domain: 'qa.example.com',
      country: 'CO',
      sellupAccountId: 'acc-9',
    });
    assert.equal(state.step, 'creating_run');
    assert.equal(state.autoSearch, true);
    assert.ok(state.selectedCandidate);
    assert.equal(state.selectedCandidate?.name, 'Empresa QA');
    assert.equal(state.selectedCandidate?.source, 'sellup');
    assert.equal(state.messages.length, 1);
    assert.equal(state.messages[0].role, 'assistant');
  });
});

// ── B — Query classification ────────────────────────────────────────────────

describe('B — query classification', () => {
  it('B1 plain name', () => {
    assert.equal(classifyCompanyQuery('Empresa QA Snapshot Vercel 2'), 'name');
  });
  it('B2 domain', () => {
    assert.equal(classifyCompanyQuery('qa-vercel-2.example.com'), 'domain');
  });
  it('B3 hubspot id', () => {
    assert.equal(classifyCompanyQuery('1234567'), 'hubspot_id');
  });
  it('B3b el ID de HubSpot escrito junto al nombre se busca por ID (feedback líder 11-11)', () => {
    const q = 'citibank Republica Dominicana - id hubspot:22069687728 · Rep. Dominicana';
    assert.equal(classifyCompanyQuery(q), 'hubspot_id');
    assert.deepEqual(buildResolveInput(q), { hubspotCompanyId: '22069687728' });
    assert.equal(extraDataPrefill(q).name, 'citibank Republica Dominicana');
    assert.equal(extractHubSpotCompanyId('Banco Popular ID 1234567'), '1234567');
    assert.equal(extractHubSpotCompanyId('https://app.hubspot.com/contacts/1/record/0-2/22069687728'), '22069687728');
    assert.equal(extraDataPrefill('https://app.hubspot.com/contacts/1/company/22069687728/').name, '');
    // Un número dentro del nombre, sin «id»/«hubspot», sigue siendo nombre.
    assert.equal(classifyCompanyQuery('Grupo 1234567 SA'), 'name');
    assert.equal(classifyCompanyQuery('Video Identidad 2020'), 'name');
  });

  it('B4 buildResolveInput maps to the right field', () => {
    assert.deepEqual(buildResolveInput('Acme'), { companyName: 'Acme' });
    assert.deepEqual(buildResolveInput('acme.com'), { companyDomain: 'acme.com' });
    assert.deepEqual(buildResolveInput('9988776'), { hubspotCompanyId: '9988776' });
  });
  // Feedback 29-10: un correo se buscaba como NOMBRE y la empresa nunca aparecía.
  it('B5 un correo de empresa se busca por su dominio', () => {
    assert.equal(classifyCompanyQuery('ana.gomez@acmelatam.co'), 'domain');
    assert.deepEqual(buildResolveInput('ana.gomez@acmelatam.co'), { companyDomain: 'acmelatam.co' });
  });
  it('B6 un enlace se busca por su sitio', () => {
    assert.deepEqual(buildResolveInput('https://www.acmelatam.co/contacto'), { companyDomain: 'acmelatam.co' });
    assert.deepEqual(buildResolveInput('www.acme.com'), { companyDomain: 'acme.com' });
  });
  it('B7 un correo personal no se toma como dominio de empresa', () => {
    assert.equal(classifyCompanyQuery('ana.perez@gmail.com'), 'personal_email');
    assert.deepEqual(extraDataPrefill('ana.perez@gmail.com'), { name: '', domain: '' });
  });
  it('B8 lo que el formulario trae ya escrito', () => {
    assert.deepEqual(extraDataPrefill('Acme Latam'), { name: 'Acme Latam', domain: '' });
    assert.deepEqual(extraDataPrefill('ana.gomez@acmelatam.co'), { name: '', domain: 'acmelatam.co' });
  });
});

// ── C — Resolution planning ─────────────────────────────────────────────────

describe('C — planResolution', () => {
  it('C1 no candidates + name → needs extra data', () => {
    const action = planResolution('Acme', resolution({ candidates: [] }));
    assert.equal(action.type, 'RESOLVED_NONE_NEEDS_DATA');
  });

  it('C2 no candidates + domain → pide nombre, país y dominio (dominio ya escrito)', () => {
    const action = planResolution('acme.com', resolution({ candidates: [] }));
    assert.deepEqual(action, { type: 'RESOLVED_NONE_NEEDS_DATA', prefill: { name: '', domain: 'acme.com' } });
  });

  it('C2b con los datos del formulario: si aparece se elige; si no, empresa nueva con SU nombre', () => {
    const data = { name: 'Acme Latam', domain: 'https://acmelatam.co', countryCode: 'CO', countryName: 'Colombia' };
    assert.deepEqual(buildExtraDataResolveInput(data), {
      companyName: 'Acme Latam',
      companyDomain: 'acmelatam.co',
      companyCountryCode: 'CO',
    });
    const found = planExtraDataResolution(data, resolution({ candidates: [sellupCandidate()], singleMatch: true, selected: sellupCandidate() }));
    assert.equal(found.type, 'RESOLVED_SINGLE');
    const none = planExtraDataResolution(data, resolution({ candidates: [] }));
    assert.equal(none.type, 'RESOLVED_MANUAL');
    if (none.type === 'RESOLVED_MANUAL') {
      assert.equal(none.candidate.name, 'Acme Latam');
      assert.equal(none.candidate.domain, 'acmelatam.co');
      assert.equal(none.candidate.countryCode, 'CO');
      assert.equal(none.candidate.country, 'Colombia');
    }
  });

  it('C3 single match → single', () => {
    const selected = sellupCandidate();
    const action = planResolution('Bancolombia', resolution({
      singleMatch: true,
      selected,
      candidates: [selected],
    }));
    assert.equal(action.type, 'RESOLVED_SINGLE');
  });

  it('C4 multiple matches → multiple', () => {
    const action = planResolution('Banco', resolution({
      candidates: [sellupCandidate(), sellupCandidate({ name: 'Banco B', source: 'hubspot' })],
    }));
    assert.equal(action.type, 'RESOLVED_MULTIPLE');
  });
});

// ── D — Reducer transitions ─────────────────────────────────────────────────

describe('D — reducer transitions', () => {
  const blank = (): ContactEnrichmentChatState => createInitialContactEnrichmentChatState();

  it('D1 SUBMIT_QUERY → resolving + user bubble', () => {
    const next = contactEnrichmentChatReducer(blank(), { type: 'SUBMIT_QUERY', query: '  Acme  ' });
    assert.equal(next.step, 'resolving');
    assert.equal(next.query, 'Acme');
    assert.equal(next.messages.at(-1)?.role, 'user');
    assert.equal(next.messages.at(-1)?.content, 'Acme');
  });

  it('D2 empty query is ignored', () => {
    const start = blank();
    const next = contactEnrichmentChatReducer(start, { type: 'SUBMIT_QUERY', query: '   ' });
    assert.equal(next, start);
  });

  it('D3 RESOLVED_SINGLE → confirming with selected + assistant bubble', () => {
    const candidate = sellupCandidate();
    const next = contactEnrichmentChatReducer(blank(), {
      type: 'RESOLVED_SINGLE',
      candidate,
      skippedHubSpot: false,
    });
    assert.equal(next.step, 'confirming');
    assert.equal(next.selectedCandidate?.name, 'Bancolombia');
    assert.equal(next.messages.at(-1)?.role, 'assistant');
  });

  it('D4 RESOLVED_MULTIPLE → selecting_company with candidates', () => {
    const next = contactEnrichmentChatReducer(blank(), {
      type: 'RESOLVED_MULTIPLE',
      candidates: [sellupCandidate(), sellupCandidate({ name: 'B' })],
      skippedHubSpot: false,
    });
    assert.equal(next.step, 'selecting_company');
    assert.equal(next.candidates.length, 2);
  });

  it('D5 skippedHubSpot adds a warning system message', () => {
    const next = contactEnrichmentChatReducer(blank(), {
      type: 'RESOLVED_SINGLE',
      candidate: sellupCandidate(),
      skippedHubSpot: true,
    });
    const warning = next.messages.find((m) => m.role === 'system' && m.tone === 'warning');
    assert.ok(warning, 'expected a warning system message');
  });

  it('D6 SELECT_CANDIDATE → confirming + user + assistant bubbles', () => {
    const start = contactEnrichmentChatReducer(blank(), {
      type: 'RESOLVED_MULTIPLE',
      candidates: [sellupCandidate(), sellupCandidate({ name: 'B' })],
      skippedHubSpot: false,
    });
    const next = contactEnrichmentChatReducer(start, {
      type: 'SELECT_CANDIDATE',
      candidate: sellupCandidate(),
    });
    assert.equal(next.step, 'confirming');
    assert.equal(next.selectedCandidate?.name, 'Bancolombia');
  });

  it('D7 SUBMIT_EXTRA_DATA → vuelve a buscar con los datos y los muestra como respuesta', () => {
    const start = contactEnrichmentChatReducer(blank(), {
      type: 'SUBMIT_QUERY',
      query: 'Empresa QA Snapshot Vercel 2',
    });
    const next = contactEnrichmentChatReducer(start, {
      type: 'SUBMIT_EXTRA_DATA',
      data: { name: 'Empresa QA', domain: 'qa-vercel-2.example.com', countryCode: 'CO', countryName: 'Colombia' },
    });
    assert.equal(next.step, 'resolving');
    assert.equal(next.selectedCandidate, null);
    assert.equal(next.messages.at(-1)?.content, 'Empresa QA · Colombia · qa-vercel-2.example.com');
  });

  it('D7b sin coincidencias pide los datos; con correo personal lo explica', () => {
    const start = contactEnrichmentChatReducer(blank(), { type: 'SUBMIT_QUERY', query: 'ana@gmail.com' });
    const next = contactEnrichmentChatReducer(start, {
      type: 'RESOLVED_NONE_NEEDS_DATA',
      prefill: { name: '', domain: '' },
    });
    assert.equal(next.step, 'needs_extra_data');
    assert.match(String(next.messages.at(-1)?.content), /servicio personal/);
    assert.deepEqual(next.extraDataPrefill, { name: '', domain: '' });
  });

  it('D8 CONFIRM → creating_run + "Confirmar empresa" bubble', () => {
    const start = contactEnrichmentChatReducer(blank(), {
      type: 'RESOLVED_SINGLE',
      candidate: sellupCandidate(),
      skippedHubSpot: false,
    });
    const next = contactEnrichmentChatReducer(start, { type: 'CONFIRM' });
    assert.equal(next.step, 'creating_run');
    assert.equal(next.messages.at(-1)?.content, 'Confirmar empresa');
  });

  it('D9 CONFIRM without selected candidate is a no-op', () => {
    const start = blank();
    const next = contactEnrichmentChatReducer(start, { type: 'CONFIRM' });
    assert.equal(next, start);
  });

  it('D10 RUN_SUCCEEDED → done with runResult', () => {
    const start = contactEnrichmentChatReducer(
      contactEnrichmentChatReducer(blank(), {
        type: 'RESOLVED_SINGLE',
        candidate: sellupCandidate(),
        skippedHubSpot: false,
      }),
      { type: 'CONFIRM' },
    );
    const next = contactEnrichmentChatReducer(start, { type: 'RUN_SUCCEEDED', result: runResult() });
    assert.equal(next.step, 'done');
    assert.equal(next.runResult?.runId, 'run-1');
    assert.ok(next.runResult?.existingContactsSnapshot, 'snapshot must be preserved');
  });

  it('D11 RUN_FAILED → error with message', () => {
    const next = contactEnrichmentChatReducer(blank(), {
      type: 'RUN_FAILED',
      message: 'boom',
    });
    assert.equal(next.step, 'error');
    assert.equal(next.errorMessage, 'boom');
    assert.equal(next.messages.at(-1)?.tone, 'error');
  });

  it('D12 RESET returns a fresh greeting', () => {
    const dirty = contactEnrichmentChatReducer(blank(), { type: 'RUN_FAILED', message: 'x' });
    const next = contactEnrichmentChatReducer(dirty, { type: 'RESET' });
    assert.equal(next.step, 'await_company');
    assert.equal(next.messages.length, 1);
    assert.equal(next.errorMessage, null);
  });
});

// ── F — Request/attempt cutover (Hito 17B.4X.7C.2) ──────────────────────────

describe('F — request/attempt cutover', () => {
  function confirmedState(): ContactEnrichmentChatState {
    const resolved = contactEnrichmentChatReducer(createInitialContactEnrichmentChatState(), {
      type: 'RESOLVED_SINGLE',
      candidate: sellupCandidate(),
      skippedHubSpot: false,
    });
    return contactEnrichmentChatReducer(resolved, { type: 'CONFIRM' });
  }

  it('F1 REQUEST_CREATED → done with requestId, runResult stays null (no attempt yet)', () => {
    const next = contactEnrichmentChatReducer(confirmedState(), {
      type: 'REQUEST_CREATED',
      requestId: 'req-1',
    });
    assert.equal(next.step, 'done');
    assert.equal(next.requestId, 'req-1');
    assert.equal(next.runResult, null);
  });

  it('F2 desde REQUEST_CREATED, SELECT_PROVIDER funciona (step ya es done)', () => {
    const afterRequest = contactEnrichmentChatReducer(confirmedState(), {
      type: 'REQUEST_CREATED',
      requestId: 'req-2',
    });
    const next = contactEnrichmentChatReducer(afterRequest, {
      type: 'SELECT_PROVIDER',
      provider: 'lusha',
    });
    assert.equal(next.selectedProvider, 'lusha');
  });

  it('F3 APOLLO_SUCCEEDED con runResult adjunto lo escribe en el estado (attempt result)', () => {
    const afterRequest = contactEnrichmentChatReducer(confirmedState(), {
      type: 'REQUEST_CREATED',
      requestId: 'req-3',
    });
    const attemptResult = runResult();
    const next = contactEnrichmentChatReducer(afterRequest, {
      type: 'APOLLO_SUCCEEDED',
      result: {
        status: 'ready_for_review',
        candidatesCreated: 2,
        duplicatesSkipped: 0,
        possibleDuplicates: 0,
        totalCandidates: 2,
        rawResultsCount: 2,
        rejectedByRelevance: 0,
        noReviewableContactsFound: false,
        completionAttempted: 0,
        actionableContactsCount: 2,
        noActionableContactsFound: false,
        providerStatus: 'success',
        estimatedCostUsd: 0.01,
      },
      runResult: attemptResult,
    });
    assert.equal(next.step, 'done');
    assert.equal(next.requestId, 'req-3');
    assert.equal(next.runResult?.runId, attemptResult.runId);
    assert.equal(next.apolloResult?.candidatesCreated, 2);
  });

  it('F4 LUSHA_SUCCEEDED con runResult adjunto lo escribe en el estado (attempt result)', () => {
    const afterRequest = contactEnrichmentChatReducer(confirmedState(), {
      type: 'REQUEST_CREATED',
      requestId: 'req-4',
    });
    const attemptResult = runResult();
    const next = contactEnrichmentChatReducer(afterRequest, {
      type: 'LUSHA_SUCCEEDED',
      result: {
        status: 'ready_for_review',
        candidatesCreated: 1,
        duplicatesSkipped: 0,
        rawResultsCount: 1,
        creditsUsed: 1,
        providerStatus: 'success',
        noReviewableContactsFound: false,
      },
      runResult: attemptResult,
    });
    assert.equal(next.step, 'done');
    assert.equal(next.runResult?.runId, attemptResult.runId);
    assert.equal(next.lushaResult?.candidatesCreated, 1);
  });

  it('F5 APOLLO_SUCCEEDED sin runResult adjunto no rompe el estado (runResult permanece null)', () => {
    const afterRequest = contactEnrichmentChatReducer(confirmedState(), {
      type: 'REQUEST_CREATED',
      requestId: 'req-5',
    });
    const next = contactEnrichmentChatReducer(afterRequest, {
      type: 'APOLLO_SUCCEEDED',
      result: {
        status: 'completed',
        candidatesCreated: 0,
        duplicatesSkipped: 0,
        possibleDuplicates: 0,
        totalCandidates: 0,
        rawResultsCount: 0,
        rejectedByRelevance: 0,
        noReviewableContactsFound: true,
        completionAttempted: 0,
        actionableContactsCount: 0,
        noActionableContactsFound: false,
        providerStatus: 'success',
        estimatedCostUsd: 0,
      },
    });
    assert.equal(next.runResult, null);
  });

  it('F6 el estado inicial siempre trae requestId=null', () => {
    const state = createInitialContactEnrichmentChatState();
    assert.equal(state.requestId, null);
  });
});

// ── G — Lusha empty-after-filtering vs unavailable messaging (17B.4X.7C.3D) ──
//
// Reproduces contact_enrichment_run_id 5e6fcc30-8449-4816-b46b-63a190704665
// (SITECO): Lusha executed correctly (1 credit consumed, providers_used
// includes lusha, provider_usage_logs.status=success) but every raw result
// was filtered out (candidates=0). The UI must not claim missing
// credentials/unavailable for this outcome.

describe('G — Lusha empty-after-filtering vs unavailable', () => {
  function confirmedState(): ContactEnrichmentChatState {
    const resolved = contactEnrichmentChatReducer(createInitialContactEnrichmentChatState(), {
      type: 'RESOLVED_SINGLE',
      candidate: sellupCandidate(),
      skippedHubSpot: false,
    });
    return contactEnrichmentChatReducer(resolved, { type: 'CONFIRM' });
  }

  it('G1 LUSHA_SUCCEEDED with 0 candidates does NOT show the credentials/unavailable message', () => {
    const afterRequest = contactEnrichmentChatReducer(confirmedState(), {
      type: 'REQUEST_CREATED',
      requestId: 'req-g1',
    });
    const next = contactEnrichmentChatReducer(afterRequest, {
      type: 'LUSHA_SUCCEEDED',
      result: {
        status: 'no_reviewable_candidate',
        candidatesCreated: 0,
        duplicatesSkipped: 0,
        rawResultsCount: 4,
        creditsUsed: 1,
        providerStatus: 'success',
        noReviewableContactsFound: true,
      },
      runResult: runResult(),
    });
    const content = next.messages.at(-1)?.content ?? '';
    assert.doesNotMatch(content, /no está disponible/i);
    assert.doesNotMatch(content, /no tiene credenciales/i);
  });

  it('G2 LUSHA_SUCCEEDED with 0 candidates states the search executed correctly and lists what did not happen', () => {
    const afterRequest = contactEnrichmentChatReducer(confirmedState(), {
      type: 'REQUEST_CREATED',
      requestId: 'req-g2',
    });
    const next = contactEnrichmentChatReducer(afterRequest, {
      type: 'LUSHA_SUCCEEDED',
      result: {
        status: 'no_reviewable_candidate',
        candidatesCreated: 0,
        duplicatesSkipped: 0,
        rawResultsCount: 4,
        creditsUsed: 1,
        providerStatus: 'success',
        noReviewableContactsFound: true,
      },
      runResult: runResult(),
    });
    const content = next.messages.at(-1)?.content ?? '';
    assert.match(content, /ejecutó la búsqueda correctamente/i);
    assert.match(content, /filtros de relevancia o consistencia/i);
    assert.match(content, /no se sincronizó nada a HubSpot/i);
    assert.match(content, /no se revelaron teléfonos/i);
  });

  it('G3 LUSHA_FAILED with status=missing_api_key still shows the credentials/unavailable message (real case)', () => {
    const afterRequest = contactEnrichmentChatReducer(confirmedState(), {
      type: 'REQUEST_CREATED',
      requestId: 'req-g3',
    });
    const next = contactEnrichmentChatReducer(afterRequest, {
      type: 'LUSHA_FAILED',
      result: {
        status: 'missing_api_key',
        candidatesCreated: 0,
        duplicatesSkipped: 0,
        rawResultsCount: 0,
        creditsUsed: null,
        providerStatus: 'skipped',
        noReviewableContactsFound: true,
      },
    });
    const content = next.messages.at(-1)?.content ?? '';
    assert.match(content, /no está disponible o no tiene credenciales/i);
  });

  it('G4 LUSHA_FAILED with an unrelated real error (invalid_account) does NOT fall back to the credentials message', () => {
    const afterRequest = contactEnrichmentChatReducer(confirmedState(), {
      type: 'REQUEST_CREATED',
      requestId: 'req-g4',
    });
    const next = contactEnrichmentChatReducer(afterRequest, {
      type: 'LUSHA_FAILED',
      result: {
        status: 'invalid_account',
        candidatesCreated: 0,
        duplicatesSkipped: 0,
        rawResultsCount: 0,
        creditsUsed: null,
        providerStatus: 'error',
        noReviewableContactsFound: true,
      },
    });
    const content = next.messages.at(-1)?.content ?? '';
    assert.doesNotMatch(content, /no tiene credenciales configuradas/i);
  });
});

// ── E — Message integrity ───────────────────────────────────────────────────

describe('E — message integrity', () => {
  it('E1 every message id is unique across a full flow', () => {
    let state = createInitialContactEnrichmentChatState();
    state = contactEnrichmentChatReducer(state, { type: 'SUBMIT_QUERY', query: 'Acme' });
    state = contactEnrichmentChatReducer(state, {
      type: 'RESOLVED_MULTIPLE',
      candidates: [sellupCandidate(), sellupCandidate({ name: 'B' })],
      skippedHubSpot: true,
    });
    state = contactEnrichmentChatReducer(state, {
      type: 'SELECT_CANDIDATE',
      candidate: sellupCandidate(),
    });
    state = contactEnrichmentChatReducer(state, { type: 'CONFIRM' });
    state = contactEnrichmentChatReducer(state, { type: 'RUN_SUCCEEDED', result: runResult() });

    const ids = state.messages.map((m) => m.id);
    assert.equal(new Set(ids).size, ids.length, 'message ids must be unique');
  });
});

describe('E — varios HubSpot IDs en «Por empresa» (Bryan 17-11)', () => {
  it('E1 una lista de 2 o más IDs se ofrece como lote (coma, punto y coma, espacios o filas)', () => {
    assert.deepEqual(companyQueryBatch('65498491,65498497'), { kind: 'batch', ids: ['65498491', '65498497'] });
    assert.deepEqual(companyQueryBatch(' 111\n222 ; 333 '), { kind: 'batch', ids: ['111', '222', '333'] });
    assert.deepEqual(companyQueryBatch('111 111 222'), { kind: 'batch', ids: ['111', '222'] });
  });

  it('E2 un solo ID, un nombre o un ID con nombre siguen el flujo de una empresa', () => {
    assert.equal(companyQueryBatch('65498491'), null);
    assert.equal(companyQueryBatch('111, 111'), null);
    assert.equal(companyQueryBatch('Acme'), null);
    assert.equal(companyQueryBatch('citibank - id hubspot:22069687728'), null);
    assert.equal(companyQueryBatch('acme.com, 111'), null);
  });

  it('E3 más de 10 IDs: avisa el tope', () => {
    const many = Array.from({ length: 11 }, (_, i) => `${100 + i}`).join(',');
    assert.deepEqual(companyQueryBatch(many), { kind: 'too_many', count: 11 });
  });

  it('E4 OFFER_BATCH deja la oferta con la caja activa; escribir otra empresa la quita', () => {
    const start = createInitialContactEnrichmentChatState();
    const offered = contactEnrichmentChatReducer(start, { type: 'OFFER_BATCH', query: '111,222', ids: ['111', '222'] });
    assert.equal(offered.step, 'offer_batch');
    assert.deepEqual(offered.batchOffer, { raw: '111,222', ids: ['111', '222'] });
    assert.equal(offered.messages.at(-2)?.role, 'user');
    assert.match(offered.messages.at(-1)?.content ?? '', /lista de 2 HubSpot IDs/);
    assert.equal(isComposerUnlocked(offered), true);
    const next = contactEnrichmentChatReducer(offered, { type: 'NEXT_COMPANY' });
    assert.equal(next.step, 'await_company');
    assert.equal(next.batchOffer ?? null, null);
    assert.equal(next.messages.length, offered.messages.length);
  });

  it('E5 BATCH_TOO_MANY avisa sin oferta', () => {
    const next = contactEnrichmentChatReducer(createInitialContactEnrichmentChatState(), {
      type: 'BATCH_TOO_MANY',
      query: '1,2',
      count: 11,
    });
    assert.equal(next.step, 'offer_batch');
    assert.equal(next.batchOffer, null);
    assert.equal(next.messages.at(-1)?.tone, 'warning');
  });
});
