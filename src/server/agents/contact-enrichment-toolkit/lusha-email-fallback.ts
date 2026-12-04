// Agente 2A — Correo en cascada Apollo → Lusha por persona (AGENT2A-LUSHA-EMAIL-FALLBACK-1).
//
// Caso real (Luis Pacheco, 02-12): Apollo encontraba a la persona y `people/match` sólo
// devolvía su LinkedIn. El candidato llegaba «sin correo» aunque Lusha sí la conocía
// (la cascada de TELÉFONO la resolvía en Lusha minutos después). Hasta hoy Lusha sólo
// entraba cuando Apollo no traía a NADIE de la empresa; nunca por persona.
//
// Qué hace, por cada candidato accionable SIN correo (tope por búsqueda):
//   1. UNA búsqueda de identidad en Lusha con el mejor identificador exacto
//      (LinkedIn > nombre+dominio > nombre+empresa). Mismo criterio que la cascada de
//      teléfono: exactamente una persona y de la misma empresa; si no, no se revela nada.
//   2. Revela SÓLO el correo (`reveal: ['emails']`). Nunca teléfonos.
//   3. Registra cada llamada en provider_usage_logs (resta del cupo como cualquier
//      gasto de Lusha).
//
// Frenos:
//   - Bandera `ENABLE_AGENT2A_LUSHA_EMAIL_FALLBACK` (apagada por defecto) Y el interruptor
//     general de Lusha `ENABLE_LUSHA_CONTACT_ENRICHMENT`.
//   - Tope de personas por búsqueda (LUSHA_EMAIL_FALLBACK_MAX_PER_RUN).
//   - Sin identificador exacto ⇒ 0 llamadas, 0 créditos.
//   - Lusha sin créditos / sin autorización ⇒ se detiene la cascada en esa búsqueda.
//   - Nunca muta los contactos recibidos: devuelve copias.

import type { NormalizedApolloContact } from './contact-normalizer';
import {
  buildLushaIdentitySearchQuery,
  evaluateLushaIdentitySearchResponse,
  type LushaIdentitySearchCandidateFacts,
} from '@/modules/contact-enrichment/lusha-identity-search-core';
import type {
  LushaContactEnrichResult,
  LushaContactSearchResult,
} from '@/server/integrations/lusha-client';
import type { LogProviderUsageInput } from '@/modules/usage-tracking/types';
import type { LushaRunCostComponentV1 } from './lusha-enrichment-runner';

export const LUSHA_EMAIL_FALLBACK_MAX_PER_RUN = 5;

/** Estados de Lusha que significan «no tiene sentido seguir llamando en esta búsqueda». */
const STOP_STATUSES = new Set<string>([
  'insufficient_credits',
  'provider_auth_error',
  'feature_unavailable',
  'rate_limited',
  'compliance_blocked',
]);

export interface LushaEmailFallbackSummary {
  enabled: boolean;
  /** Candidatos accionables que llegaron sin correo. */
  without_email_count: number;
  attempted_count: number;
  skipped_over_cap_count: number;
  skipped_no_identifier_count: number;
  identity_not_found_count: number;
  identity_ambiguous_count: number;
  identity_error_count: number;
  emails_found_count: number;
  enrich_without_email_count: number;
  search_credits: number;
  enrich_credits: number;
  /** USD conocido (sólo el reveal tiene precio; la búsqueda queda como desconocida). */
  known_cost_usd: number;
  stopped_reason: string | null;
  max_per_run: number;
}

export interface LushaEmailFallbackContext {
  companyName: string | null;
  companyDomain: string | null;
  triggeredBy: string | null;
  agentRunId: string | null;
  agentRunStepId: string | null;
}

export interface LushaEmailFallbackDeps {
  isEnabled: () => boolean;
  getApiKey: () => Promise<string | null>;
  timeoutMs: number;
  searchContacts: (input: {
    apiKey: string;
    timeoutMs: number;
    contacts: Array<Record<string, string>>;
  }) => Promise<LushaContactSearchResult>;
  enrichContact: (input: {
    apiKey: string;
    timeoutMs: number;
    contacts: Array<{ id: string }>;
    reveal: Array<'emails'>;
  }) => Promise<LushaContactEnrichResult>;
  logUsage: (input: LogProviderUsageInput) => Promise<unknown>;
  priceEnrich: (credits: number | null) => Promise<LushaRunCostComponentV1>;
  priceSearch: (credits: number | null) => Promise<LushaRunCostComponentV1>;
  maxPerRun?: number;
}

export interface LushaEmailFallbackResult {
  contacts: NormalizedApolloContact[];
  summary: LushaEmailFallbackSummary;
}

function emptySummary(enabled: boolean, withoutEmail: number, max: number): LushaEmailFallbackSummary {
  return {
    enabled,
    without_email_count: withoutEmail,
    attempted_count: 0,
    skipped_over_cap_count: 0,
    skipped_no_identifier_count: 0,
    identity_not_found_count: 0,
    identity_ambiguous_count: 0,
    identity_error_count: 0,
    emails_found_count: 0,
    enrich_without_email_count: 0,
    search_credits: 0,
    enrich_credits: 0,
    known_cost_usd: 0,
    stopped_reason: null,
    max_per_run: max,
  };
}

function hasEmail(contact: NormalizedApolloContact): boolean {
  return typeof contact.email === 'string' && contact.email.trim().length > 0;
}

function toFacts(
  contact: NormalizedApolloContact,
  ctx: LushaEmailFallbackContext,
): LushaIdentitySearchCandidateFacts {
  return {
    firstName: contact.firstName,
    lastName: contact.lastName,
    linkedinUrl: contact.linkedinUrl,
    email: null,
    companyName: ctx.companyName,
    companyDomain: ctx.companyDomain,
  };
}

function toIdentityResponse(search: LushaContactSearchResult) {
  if (search.status === 'success') {
    return {
      status: 'success' as const,
      results: (search.sanitizedResults ?? []).map((r) => ({
        id: r.id,
        companyName: r.companyName,
        companyDomain: r.companyDomain,
      })),
    };
  }
  if (search.status === 'no_results') return { status: 'no_results' as const };
  if (search.status === 'provider_timeout') return { status: 'provider_timeout' as const };
  return { status: 'provider_error' as const };
}

function emailDomainOf(email: string): string | null {
  const at = email.lastIndexOf('@');
  return at >= 0 ? email.slice(at + 1).toLowerCase() || null : null;
}

/** Resultado de intentar UN candidato. `stop` corta la cascada del resto. */
interface OneAttempt {
  contact: NormalizedApolloContact;
  stop: string | null;
}

async function tryOne(
  contact: NormalizedApolloContact,
  apiKey: string,
  ctx: LushaEmailFallbackContext,
  deps: LushaEmailFallbackDeps,
  summary: LushaEmailFallbackSummary,
): Promise<OneAttempt> {
  const facts = toFacts(contact, ctx);
  const query = buildLushaIdentitySearchQuery(facts);
  if (!query) {
    summary.skipped_no_identifier_count += 1;
    return { contact, stop: null };
  }

  summary.attempted_count += 1;
  const searchStart = Date.now();
  const search = await deps.searchContacts({
    apiKey,
    timeoutMs: deps.timeoutMs,
    contacts: [query.contact as Record<string, string>],
  });
  const searchCredits = typeof search.creditsCharged === 'number' ? search.creditsCharged : null;
  if (searchCredits !== null) summary.search_credits += searchCredits;
  const searchCost = await deps.priceSearch(searchCredits);
  await deps.logUsage({
    agent_run_id: ctx.agentRunId ?? undefined,
    agent_run_step_id: ctx.agentRunStepId ?? undefined,
    provider_key: 'lusha',
    operation_key: 'lusha_contact_search',
    ...(searchCredits !== null ? { credits_used: searchCredits } : {}),
    results_returned: search.resultsReturned ?? 0,
    estimated_cost_usd: searchCost.estimatedCostUsd,
    real_cost_usd: searchCost.realCostUsd,
    status: search.ok ? 'success' : 'error',
    triggered_by: ctx.triggeredBy ?? undefined,
    duration_ms: Date.now() - searchStart,
    metadata: {
      endpoint: 'contacts_search',
      source: 'agent2a_lusha_email_fallback',
      match_key: query.matchKey,
      search_status: search.status,
      request_id: search.requestId ?? null,
      cost: searchCost.costTrace,
      hito: 'AGENT2A-LUSHA-EMAIL-FALLBACK-1',
    },
  });

  if (!search.ok && STOP_STATUSES.has(search.status)) {
    summary.identity_error_count += 1;
    return { contact, stop: search.status };
  }

  const outcome = evaluateLushaIdentitySearchResponse({
    candidate: facts,
    matchKey: query.matchKey,
    response: toIdentityResponse(search),
  });
  if (outcome.status === 'not_found') {
    summary.identity_not_found_count += 1;
    return { contact, stop: null };
  }
  if (outcome.status === 'ambiguous') {
    summary.identity_ambiguous_count += 1;
    return { contact, stop: null };
  }
  if (outcome.status !== 'resolved') {
    summary.identity_error_count += 1;
    return { contact, stop: null };
  }

  const enrichStart = Date.now();
  const enrich = await deps.enrichContact({
    apiKey,
    timeoutMs: deps.timeoutMs,
    contacts: [{ id: outcome.contactId }],
    reveal: ['emails'],
  });
  const enrichCredits = typeof enrich.creditsCharged === 'number' ? enrich.creditsCharged : null;
  if (enrichCredits !== null) summary.enrich_credits += enrichCredits;
  const enrichCost = await deps.priceEnrich(enrichCredits);
  if (enrichCost.estimatedCostUsd !== null) {
    summary.known_cost_usd = Number((summary.known_cost_usd + enrichCost.estimatedCostUsd).toFixed(6));
  }
  const revealed = enrich.ok ? enrich.sanitizedResults?.[0] : undefined;
  const email = revealed?.internalEmail?.trim() || null;
  const emailDomain = email ? emailDomainOf(email) : null;

  await deps.logUsage({
    agent_run_id: ctx.agentRunId ?? undefined,
    agent_run_step_id: ctx.agentRunStepId ?? undefined,
    provider_key: 'lusha',
    operation_key: 'lusha_contact_enrich',
    ...(enrichCredits !== null ? { credits_used: enrichCredits } : {}),
    results_returned: email ? 1 : 0,
    estimated_cost_usd: enrichCost.estimatedCostUsd,
    real_cost_usd: enrichCost.realCostUsd,
    status: enrich.ok ? 'success' : 'error',
    triggered_by: ctx.triggeredBy ?? undefined,
    duration_ms: Date.now() - enrichStart,
    metadata: {
      endpoint: 'contacts_enrich',
      source: 'agent2a_lusha_email_fallback',
      reveal: ['emails'],
      phone_reveal_enabled: false,
      enrich_status: enrich.status,
      email_domain: emailDomain,
      request_id: enrich.requestId ?? null,
      cost: enrichCost.costTrace,
      hito: 'AGENT2A-LUSHA-EMAIL-FALLBACK-1',
    },
  });

  if (!enrich.ok && STOP_STATUSES.has(enrich.status)) {
    return { contact, stop: enrich.status };
  }
  if (!email) {
    summary.enrich_without_email_count += 1;
    return { contact, stop: null };
  }

  summary.emails_found_count += 1;
  return {
    contact: {
      ...contact,
      email,
      enrichmentMetadata: {
        ...contact.enrichmentMetadata,
        email_source: 'lusha',
        lusha_email_fallback: {
          lusha_id: outcome.contactId,
          match_key: outcome.matchKey,
          email_domain: emailDomain,
          email_type: revealed?.emailType ?? null,
          credits_search: searchCredits,
          credits_enrich: enrichCredits,
        },
      },
    },
    stop: null,
  };
}

/**
 * Completa con Lusha el correo de los candidatos que Apollo dejó sin correo.
 * Devuelve SIEMPRE la lista en el mismo orden; sólo cambian los que obtuvieron correo.
 */
export async function fillMissingEmailsWithLusha(
  contacts: readonly NormalizedApolloContact[],
  ctx: LushaEmailFallbackContext,
  deps: LushaEmailFallbackDeps,
): Promise<LushaEmailFallbackResult> {
  const max = deps.maxPerRun ?? LUSHA_EMAIL_FALLBACK_MAX_PER_RUN;
  const withoutEmail = contacts.filter((c) => !hasEmail(c)).length;
  if (!deps.isEnabled()) {
    return { contacts: [...contacts], summary: emptySummary(false, withoutEmail, max) };
  }
  const summary = emptySummary(true, withoutEmail, max);
  if (withoutEmail === 0) return { contacts: [...contacts], summary };

  const apiKey = await deps.getApiKey();
  if (!apiKey) {
    summary.stopped_reason = 'lusha_not_connected';
    return { contacts: [...contacts], summary };
  }

  const out: NormalizedApolloContact[] = [];
  let used = 0;
  for (const contact of contacts) {
    if (hasEmail(contact) || summary.stopped_reason) {
      out.push(contact);
      continue;
    }
    if (used >= max) {
      summary.skipped_over_cap_count += 1;
      out.push(contact);
      continue;
    }
    used += 1;
    try {
      const attempt = await tryOne(contact, apiKey, ctx, deps, summary);
      out.push(attempt.contact);
      if (attempt.stop) summary.stopped_reason = attempt.stop;
    } catch {
      // Un fallo de red/lectura no puede tumbar la búsqueda de Apollo que ya terminó.
      summary.identity_error_count += 1;
      out.push(contact);
    }
  }
  return { contacts: out, summary };
}
