// Agente 2A — Conversational wizard contracts (Hito 17A.2B)
// Pure types + actions for the contact-enrichment chat state machine.
// No React, no network — safe to import from unit tests.

import type { AgentChatMessage } from '@/components/agent-chat';
import type { CompanyCandidate, ContactEnrichmentRunResult } from '@/modules/contact-enrichment/types';

// ── Provider selection (17B.4K) ───────────────────────────────────────────────
//
// Retained as an internal enum only. Since AGENT2-ROUTING-WIRE-1 the user never
// picks a provider: Apollo runs as primary and Lusha as fallback automatically
// via runAutomaticContactEnrichmentForRequestAction. `selectedProvider` stays in
// state (defaulting to 'apollo') purely so the result-snapshot copy can special-
// case a Lusha attempt; it is no longer a user-facing decision.

export type ContactEnrichmentProvider = 'apollo' | 'lusha';

// ── Conversational steps ──────────────────────────────────────────────────────

export type ContactEnrichmentChatStep =
  | 'await_company' // waiting for the user to type a company (composer open)
  | 'resolving' // searching SellUp + HubSpot
  | 'selecting_company' // multiple matches — user picks one
  | 'needs_extra_data' // 0 matches with only a name — asks for domain / país
  | 'confirming' // a candidate is ready — user confirms
  | 'creating_run' // creating the run + reading existing contacts
  | 'done' // run created — snapshot shown
  | 'searching_contacts' // automatic Apollo→Lusha routing in flight (ROUTING-WIRE-1)
  | 'searching_apollo' // querying Apollo for real candidates (Hito 17A.3A) — legacy manual path, no longer wired to the wizard CTA
  | 'searching_lusha' // querying Lusha for contacts (17B.4K) — legacy manual path, no longer wired to the wizard CTA
  | 'offer_batch' // pegó varios HubSpot IDs: se ofrece «Buscarlas como lote» (composer open) — Bryan 17-11
  | 'offer_person' // pegó el perfil de LinkedIn de una persona: se ofrece buscarla (composer open) — dueña 24-11
  | 'error'; // controlled error

// ── Automatic routing result (AGENT2-ROUTING-WIRE-1) ──────────────────────────
//
// Structural mirror of RunAutomaticContactEnrichmentForRequestResult
// (modules/contact-enrichment/automatic-routing-action-core.ts). Kept as a
// local, server-free shape so this pure types file stays importable from unit
// tests. `status` is widened to string on purpose — the wizard forwards the
// server result verbatim and never re-narrows it.

export interface AutomaticRoutingUiResult {
  success: boolean;
  status: string;
  automaticRoutingEnabled: boolean;
  fallbackExecuted: boolean;
  attempt1AttemptId: string | null;
  attempt2AttemptId: string | null;
  blockedReason: string | null;
  /** Already-pending candidates reused instead of calling the fallback. */
  reusedExistingCandidates: number;
  /** Candidates created per provider in this call; null = provider did not run. */
  providerCandidatesCreated: { apollo: number | null; lusha: number | null };
  /** Sources that failed in this call (named at the end of the message). */
  failedProviders: Array<'Apollo' | 'Lusha'>;
  /** «Primero HubSpot»: candidatos que HubSpot ya tenía y quedaron para revisar. */
  hubspotFirstCandidates?: number;
  /** true cuando HubSpot bastó y no se llamó a Apollo ni a Lusha. */
  hubspotFirstSatisfied?: boolean;
  /** Banco de contactos: candidatos que SellUp ya conocía de otra ficha de la misma compañía. */
  contactBankCandidates?: number;
  /** true cuando lo ya conocido bastó y no se llamó a Apollo ni a Lusha. */
  contactBankSatisfied?: boolean;
  /** Personas que nombra el sitio web de la empresa, sin correo. */
  companySiteCandidates?: number;
  /** Por qué la búsqueda dejó lo que dejó (explica un cero). */
  diagnosis?: AutomaticRoutingUiDiagnosis;
  /** Contactos de HubSpot de esta búsqueda, completos, que pasaron directo a Contactos. */
  hubspotAutoApprovedContacts?: number;
  /** Contactos de HubSpot de búsquedas anteriores, completos, que pasaron a Contactos. */
  hubspotAutoApprovedEarlierContacts?: number;
  /** Pendientes en «Por revisar» de búsquedas anteriores de la misma empresa. */
  previousPendingReviewCandidates?: number;
  /**
   * CONTACT-CURRENT-EMPLOYMENT-SWEEP-1 — contactos de esta búsqueda que, según Apollo o la web, ya
   * trabajan en otra empresa. Siguen en «Por revisar», aparte, y nunca se aprueban solos.
   */
  contactsNoLongerAtCompany?: number;
  /** Contactos aprobados de la empresa, de esta búsqueda y de las anteriores. */
  approvedContactsTotal?: number;
}

export interface AutomaticRoutingUiDiagnosis {
  apolloSkipped: boolean;
  apolloOrganization: string | null;
  apolloPeopleFound: number | null;
  apolloRejected: number | null;
  apolloAlreadyKnown: number;
  freeStages: { hubspotFirst: string; contactBank: string; companySite: string };
  lushaRecentZeroAt: string | null;
  lushaRan: boolean;
  hubspotFirst?: {
    hubspotContacts: number;
    otherSeller: number;
    /** Con dueño sin poder verificar si está activo (sin directorio de HubSpot). */
    ownerUnverified?: number;
    knownInSellUp: number;
    notRelevant: number;
    noName: number;
    alreadyPending?: number;
  } | null;
}

// ── Lusha enrichment result (17B.4K) ─────────────────────────────────────────

export interface LushaEnrichmentUiResult {
  status: 'ready_for_review' | 'completed' | 'no_reviewable_candidate' | 'disabled' | 'missing_api_key' | 'not_found' | 'invalid_account' | 'invalid_run_status' | 'provider_error' | 'error';
  candidatesCreated: number;
  duplicatesSkipped: number;
  rawResultsCount: number;
  creditsUsed: number | null;
  providerStatus: 'success' | 'skipped' | 'error';
  noReviewableContactsFound: boolean;
  error?: string;
}

// ── Apollo enrichment result (Hito 17A.3A) ─────────────────────────────────────

export interface ApolloEnrichmentUiCostGuardrail {
  phone_completion_enabled: boolean;
  estimated_credits_before_completion: number;
  max_credits_per_run: number;
  guardrail_blocked: boolean;
  blocked_reason?: string;
  actual_credits_email: number;
  actual_credits_phone: number;
  actual_credits_total: number;
  blocked_profiles_count: number;
}

export interface ApolloEnrichmentUiResult {
  status: 'ready_for_review' | 'completed' | 'skipped' | 'error';
  candidatesCreated: number;
  duplicatesSkipped: number;
  possibleDuplicates: number;
  totalCandidates: number;
  /** Perfiles crudos encontrados en Apollo. */
  rawResultsCount: number;
  /** Perfiles descartados por baja relevancia o datos insuficientes. */
  rejectedByRelevance: number;
  /** Apollo encontró perfiles pero ninguno pasó el filtro de revisión. */
  noReviewableContactsFound: boolean;
  /** Candidatos a los que se intentó completar datos vía people/match. */
  completionAttempted: number;
  /** Candidatos relevantes que quedaron con datos accionables. */
  actionableContactsCount: number;
  /** Apollo trajo perfiles relevantes pero ninguno quedó accionable. */
  noActionableContactsFound: boolean;
  providerStatus: 'success' | 'skipped' | 'error';
  estimatedCostUsd: number;
  /** Guardrail de costo y completion (Hito 17A.6B). */
  costGuardrail?: ApolloEnrichmentUiCostGuardrail;
  /** Guardrail de volumen de búsqueda — People Search no cobra créditos (Hito 17A.6D). */
  searchGuardrail?: {
    max_search_attempts: number;
    max_results_per_attempt: number;
    max_results_per_run: number;
    estimated_search_credits: number;
    blocked_by_search_budget: boolean;
    stopped_early_reason: string | null;
  };
  error?: string;
}

// ── State ─────────────────────────────────────────────────────────────────────

export interface ContactEnrichmentChatState {
  step: ContactEnrichmentChatStep;
  /** Monotonic counter used to mint deterministic message ids. */
  seq: number;
  messages: AgentChatMessage[];
  /** Last company query the user typed (name / domain / HubSpot id). */
  query: string;
  candidates: CompanyCandidate[];
  selectedCandidate: CompanyCandidate | null;
  skippedHubSpot: boolean;
  runResult: ContactEnrichmentRunResult | null;
  /** contact_enrichment_requests id (Hito 17B.4X.7C.2). Created before any
   *  provider attempt exists; the attempt itself is created lazily when the
   *  user picks a provider and searches. */
  requestId: string | null;
  /** Selected provider for enrichment. Apollo is default. (17B.4K) */
  selectedProvider: ContactEnrichmentProvider;
  /** Apollo candidate-sourcing result (Hito 17A.3A). Null until Apollo runs. */
  apolloResult: ApolloEnrichmentUiResult | null;
  /** Lusha candidate-sourcing result (17B.4K). Null until Lusha runs. */
  lushaResult: LushaEnrichmentUiResult | null;
  /** Automatic Apollo→Lusha routing result (ROUTING-WIRE-1). Null until the
   *  automatic search runs; set once it settles so the CTA is not shown again. */
  automaticResult: AutomaticRoutingUiResult | null;
  errorMessage: string | null;
  /** Lo que el formulario «nombre, país y dominio» trae ya escrito (feedback 29-10). */
  extraDataPrefill?: ExtraDataPrefill;
  /** Bryan 17-11 — los HubSpot IDs pegados en «Por empresa» que se ofrecen buscar como lote. */
  batchOffer?: { raw: string; ids: string[] } | null;
  /** Dueña 24-11 — el perfil de LinkedIn de una persona pegado en «Por empresa». */
  personOffer?: { raw: string; canSearch: boolean; source: PersonLinkSource } | null;
  /**
   * Bryan 01-12 — abierto desde una empresa: sin «Confirmar empresa» ni «Buscar contactos con
   * IA». Dueña 28-12: sólo se eligen los países y se busca de una vez.
   */
  autoSearch?: boolean;
  /**
   * Bryan 01-12 — ya había una búsqueda en curso de esta empresa lanzada antes de recargar: su
   * respuesta no llega aquí, pero no se lanza otra. La caja queda lista para otra empresa.
   */
  searchElsewhere?: boolean;
  /**
   * Bryan 01-12 — al terminar con algo por revisar: «Revisar en empresa» (si se sabe la
   * empresa de SellUp) y «Ver en Por revisar». `null` si no hay nada por revisar.
   */
  reviewTarget?: { accountId: string | null } | null;
}

/** De dónde es el enlace de una persona pegado en «Contactos de una empresa». */
export type PersonLinkSource = 'linkedin' | 'hubspot';

/** Lo que ya se sabe de la empresa al pedir nombre, país y dominio. */
export interface ExtraDataPrefill {
  name: string;
  domain: string;
}

/** Lo que se completa en el formulario cuando la empresa no se reconoce. */
export interface ExtraCompanyData {
  name: string;
  domain: string;
  countryCode: string | null;
  countryName: string | null;
}

// ── Actions ───────────────────────────────────────────────────────────────────

export type ContactEnrichmentChatAction =
  | { type: 'SUBMIT_QUERY'; query: string }
  /** Otra empresa en la misma conversación (conserva los mensajes). */
  | { type: 'NEXT_COMPANY' }
  | { type: 'OFFER_BATCH'; query: string; ids: string[] }
  | { type: 'BATCH_TOO_MANY'; query: string; count: number }
  | { type: 'OFFER_PERSON'; query: string; canSearch: boolean; source: PersonLinkSource }
  | { type: 'RESOLVED_NONE_NEEDS_DATA'; prefill: ExtraDataPrefill }
  | { type: 'RESOLVED_MANUAL'; candidate: CompanyCandidate; skippedHubSpot: boolean }
  | { type: 'RESOLVED_SINGLE'; candidate: CompanyCandidate; skippedHubSpot: boolean }
  | { type: 'RESOLVED_MULTIPLE'; candidates: CompanyCandidate[]; skippedHubSpot: boolean }
  | { type: 'RESOLVE_FAILED'; message: string }
  | { type: 'SELECT_CANDIDATE'; candidate: CompanyCandidate }
  | { type: 'SUBMIT_EXTRA_DATA'; data: ExtraCompanyData }
  /** `countryName`: en qué país se busca, para dejarlo dicho en la conversación (28-12). */
  | { type: 'CONFIRM'; countryName?: string | null }
  /** 28-12 — abierta desde una empresa: se elige en qué países buscar antes de lanzar. */
  | { type: 'ASK_SEARCH_COUNTRY' }
  | { type: 'RUN_SUCCEEDED'; result: ContactEnrichmentRunResult }
  | { type: 'REQUEST_CREATED'; requestId: string }
  | { type: 'RUN_FAILED'; message: string }
  | { type: 'SELECT_PROVIDER'; provider: ContactEnrichmentProvider }
  | { type: 'APOLLO_START' }
  | { type: 'APOLLO_SUCCEEDED'; result: ApolloEnrichmentUiResult; runResult?: ContactEnrichmentRunResult }
  | { type: 'APOLLO_FAILED'; result: ApolloEnrichmentUiResult; runResult?: ContactEnrichmentRunResult }
  | { type: 'LUSHA_START' }
  | { type: 'LUSHA_SUCCEEDED'; result: LushaEnrichmentUiResult; runResult?: ContactEnrichmentRunResult }
  | { type: 'LUSHA_FAILED'; result: LushaEnrichmentUiResult; runResult?: ContactEnrichmentRunResult }
  | { type: 'AUTOMATIC_ROUTING_START' }
  | { type: 'AUTOMATIC_ROUTING_SETTLED'; result: AutomaticRoutingUiResult }
  /** Bryan 01-12 — ya hay una búsqueda en curso de esta empresa: se muestra esa (no otra). */
  | { type: 'ATTACH_RUNNING_SEARCH'; requestId: string }
  /** Bryan 01-12 — hay una en curso, pero lanzada antes de recargar: no se puede seguir aquí. */
  | { type: 'SEARCH_RUNNING_ELSEWHERE' }
  | { type: 'RESET' };

// ── Manual contact context (Hito 17A.7C.2) ────────────────────────────────────

export interface ManualContactContext {
  accountId: string;
  runId: string;
  companyName: string | null;
  companyDomain: string | null;
}

// ── Preloaded company (contextual sidepanel entry from /accounts) ──────────────

export interface ContactEnrichmentInitialCompany {
  name: string;
  domain?: string | null;
  country?: string | null;
  /** ISO-2 country code (e.g. "CO"). Used to filter Apollo people_search by location (Hito 17A.9B.2). */
  countryCode?: string | null;
  sellupAccountId?: string;
  /** HubSpot company ID when the account is synced with HubSpot. */
  hubspotCompanyId?: string | null;
}
