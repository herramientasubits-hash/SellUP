// AGENT2A-LUSHA-EMAIL-FALLBACK-1 — correo en cascada Apollo → Lusha por persona.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  fillMissingEmailsWithLusha,
  type LushaEmailFallbackDeps,
} from '../lusha-email-fallback';
import type { NormalizedApolloContact } from '../contact-normalizer';
import type {
  LushaContactEnrichResult,
  LushaContactSearchResult,
} from '@/server/integrations/lusha-client';

function contact(over: Partial<NormalizedApolloContact> = {}): NormalizedApolloContact {
  return {
    firstName: 'Ana',
    lastName: 'Pérez',
    fullName: 'Ana Pérez',
    title: 'HR Specialist',
    seniority: null,
    department: null,
    country: 'Mexico',
    linkedinUrl: 'https://www.linkedin.com/in/ana',
    email: null,
    phone: null,
    source: 'apollo',
    sourceContactId: 'ap-1',
    confidence: 0.8,
    enrichmentMetadata: { provider: 'apollo' },
    ...over,
  };
}

const CTX = {
  companyName: 'Ferrero De Mexico',
  companyDomain: 'ferrero.com.mx',
  triggeredBy: 'user-1',
  agentRunId: 'ar-1',
  agentRunStepId: null,
};

const found = (id = 'lu-1', domain = 'ferrero.com.mx'): LushaContactSearchResult => ({
  ok: true,
  status: 'success',
  resultsReturned: 1,
  creditsCharged: 1,
  sanitizedResults: [
    { id, fullName: 'Ana Pérez', title: null, companyName: 'Ferrero', companyDomain: domain, linkedinUrl: null, has: null, canReveal: null },
  ],
});

const revealed = (email: string | null): LushaContactEnrichResult => ({
  ok: true,
  status: 'success',
  resultsReturned: 1,
  creditsCharged: 1,
  sanitizedResults: [
    { id: 'lu-1', hasEmail: !!email, emailType: 'work', emailDomain: null, hasPhone: false, internalEmail: email },
  ],
});

function makeDeps(over: Partial<LushaEmailFallbackDeps> = {}) {
  const calls = { search: [] as unknown[], enrich: [] as unknown[], logs: [] as Array<Record<string, unknown>> };
  const deps: LushaEmailFallbackDeps = {
    isEnabled: () => true,
    getApiKey: async () => 'key',
    timeoutMs: 1000,
    searchContacts: async (input) => {
      calls.search.push(input);
      return found();
    },
    enrichContact: async (input) => {
      calls.enrich.push(input);
      return revealed('ana@ferrero.com.mx');
    },
    logUsage: async (input) => {
      calls.logs.push(input as unknown as Record<string, unknown>);
      return true;
    },
    priceEnrich: async (credits) => ({
      operationKey: 'lusha_contact_enrich',
      estimatedCostUsd: credits === null ? null : credits * 0.1,
      realCostUsd: null,
      truthSource: 'estimated',
      costTrace: { truth_source: 'estimated' } as never,
    }),
    priceSearch: async (credits) => ({
      operationKey: 'lusha_contact_search',
      estimatedCostUsd: credits === null ? null : credits * 0.1,
      realCostUsd: null,
      truthSource: credits === null ? 'unknown' : 'estimated',
      costTrace: { truth_source: credits === null ? 'unknown' : 'estimated' } as never,
    }),
    ...over,
  };
  return { deps, calls };
}

describe('fillMissingEmailsWithLusha', () => {
  it('apagada: no llama a Lusha y devuelve los mismos contactos', async () => {
    const { deps, calls } = makeDeps({ isEnabled: () => false });
    const input = [contact()];
    const res = await fillMissingEmailsWithLusha(input, CTX, deps);
    assert.equal(calls.search.length, 0);
    assert.equal(res.summary.enabled, false);
    assert.equal(res.summary.without_email_count, 1);
    assert.equal(res.contacts[0], input[0]);
  });

  it('Apollo sin correo → Lusha trae el correo, sólo reveal de correos y por LinkedIn', async () => {
    const { deps, calls } = makeDeps();
    const original = contact();
    const res = await fillMissingEmailsWithLusha([original], CTX, deps);
    assert.equal(res.contacts[0]?.email, 'ana@ferrero.com.mx');
    assert.equal(original.email, null, 'no muta el contacto recibido');
    assert.deepEqual(calls.search[0], {
      apiKey: 'key',
      timeoutMs: 1000,
      contacts: [{ linkedinUrl: 'https://www.linkedin.com/in/ana' }],
    });
    assert.deepEqual((calls.enrich[0] as { reveal: string[] }).reveal, ['emails']);
    assert.equal(res.contacts[0]?.enrichmentMetadata.email_source, 'lusha');
    assert.equal(res.summary.emails_found_count, 1);
    assert.equal(res.summary.search_credits, 1);
    assert.equal(res.summary.enrich_credits, 1);
    assert.equal(res.summary.known_cost_usd, 0.1);
    assert.deepEqual(calls.logs.map((l) => l.operation_key), ['lusha_contact_search', 'lusha_contact_enrich']);
    assert.ok(calls.logs.every((l) => l.provider_key === 'lusha' && l.triggered_by === 'user-1'));
  });

  it('quien ya tiene correo no se toca ni se paga', async () => {
    const { deps, calls } = makeDeps();
    const res = await fillMissingEmailsWithLusha([contact({ email: 'ana@ferrero.com.mx' })], CTX, deps);
    assert.equal(calls.search.length, 0);
    assert.equal(res.summary.attempted_count, 0);
  });

  it('respeta el tope por búsqueda', async () => {
    const { deps, calls } = makeDeps({ maxPerRun: 2 });
    const res = await fillMissingEmailsWithLusha([contact(), contact(), contact()], CTX, deps);
    assert.equal(calls.search.length, 2);
    assert.equal(res.summary.skipped_over_cap_count, 1);
    assert.equal(res.contacts[2]?.email, null);
  });

  it('sin LinkedIn ni nombre completo: 0 llamadas', async () => {
    const { deps, calls } = makeDeps();
    const res = await fillMissingEmailsWithLusha([contact({ linkedinUrl: null, lastName: null })], CTX, deps);
    assert.equal(calls.search.length, 0);
    assert.equal(res.summary.skipped_no_identifier_count, 1);
  });

  it('persona de otra empresa en Lusha: no revela correo', async () => {
    const { deps, calls } = makeDeps({ searchContacts: async () => found('lu-9', 'otra.com') });
    const res = await fillMissingEmailsWithLusha([contact()], CTX, deps);
    assert.equal(calls.enrich.length, 0);
    assert.equal(res.summary.identity_ambiguous_count, 1);
    assert.equal(res.contacts[0]?.email, null);
  });

  it('Lusha sin créditos: corta la cascada para el resto', async () => {
    const { deps, calls } = makeDeps({
      searchContacts: async (input) => {
        calls.search.push(input);
        return { ok: false, status: 'insufficient_credits', resultsReturned: 0 };
      },
    });
    const res = await fillMissingEmailsWithLusha([contact(), contact()], CTX, deps);
    assert.equal(calls.search.length, 1);
    assert.equal(res.summary.stopped_reason, 'insufficient_credits');
  });

  it('Lusha conoce a la persona pero no tiene correo', async () => {
    const { deps } = makeDeps({ enrichContact: async () => revealed(null) });
    const res = await fillMissingEmailsWithLusha([contact()], CTX, deps);
    assert.equal(res.contacts[0]?.email, null);
    assert.equal(res.summary.enrich_without_email_count, 1);
  });

  it('Lusha sin conexión: no llama', async () => {
    const { deps, calls } = makeDeps({ getApiKey: async () => null });
    const res = await fillMissingEmailsWithLusha([contact()], CTX, deps);
    assert.equal(calls.search.length, 0);
    assert.equal(res.summary.stopped_reason, 'lusha_not_connected');
  });

  it('un error de red no tumba la búsqueda', async () => {
    const { deps } = makeDeps({ searchContacts: async () => { throw new Error('boom'); } });
    const res = await fillMissingEmailsWithLusha([contact()], CTX, deps);
    assert.equal(res.contacts.length, 1);
    assert.equal(res.summary.identity_error_count, 1);
  });
});
