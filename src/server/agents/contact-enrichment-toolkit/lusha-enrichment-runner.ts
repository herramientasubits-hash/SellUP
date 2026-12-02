/**
 * Lusha Enrichment Runner — Agente 2A · 17B.4G
 *
 * Runner controlado para enriquecimiento de contactos vía Lusha V3.
 * Solo soporta reveal: ["emails"]. Phone reveal prohibido permanentemente.
 * Crea 1 candidato pending_review en contact_enrichment_candidates.
 * Registra usage en provider_usage_logs.
 */

import { createClient as createAdminClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  isLushaContactEnrichmentEnabled,
} from '@/lib/feature-flags.server';
import { getLushaApiKey } from '@/server/services/lusha-connection';
import {
  diagnoseLushaCredentialResolution,
  lushaCredentialDiagnosticMessage,
  type LushaCredentialStage,
} from '@/server/services/lusha-credential-diagnostics';
import {
  enrichLushaContactsV3,
  searchLushaContactsV3,
  prospectLushaContactsV3,
  getLushaAccountUsage,
  extractLushaJobTitle,
  extractLushaCompanyName,
  extractLushaCompanyDomain,
  extractLushaLinkedinUrl,
  extractEmailInfoFromLushaEmails,
  extractLushaBilling,
} from '@/server/integrations/lusha-client';
import {
  resolveLushaMaxCandidatesPerRun,
  resolveLushaSearchTimeoutMs,
} from '@/lib/feature-flags.server';
import { rankContactsBySeniority } from './contact-seniority-ranking';
import { normalizeDomain } from './company-consistency-checker';
import {
  buildLushaProspectingCompanyInclude,
  buildLushaProspectingLinkedinInclude,
  shouldRunLushaLinkedinFallback,
} from './lusha-prospecting-company-filter';
import { companySearchIdentityTrace, rankByAccountCountry, type CompanySearchIdentity } from './company-search-identity';
import { loadCompanySearchIdentity } from './company-search-identity.server';
import {
  emailDomainConsistency,
  isLinkedinFallbackEmailFromOtherCompany,
  partitionLushaProspectingContacts,
  POSSIBLE_RELATED_DOMAIN_SIGNAL,
} from './lusha-prospecting-partition';
import {
  emailBelongsToCompany,
  mergeRecoveredCandidate,
  recoveredFromMetadata,
  type PreviousDiscardedCandidate,
} from './discarded-candidate-recovery';
import { findDiscardedCandidateElsewhere } from './discarded-candidate-recovery.server';
import { normalizeLushaPersonName } from './lusha-people-adapter';
import { buildLushaPersonIdentityEvidence } from './lusha-person-identity-evidence';
import { resolveLushaDiscoveryMode, type LushaContactProspectingRequest } from './lusha-types';
import { classifyContactRelevance } from './contact-relevance-classifier';
import {
  createAgentRunStep,
  finishAgentRunStep,
  logProviderUsage,
  updateAgentRun,
} from '@/modules/usage-tracking/logging';
import { loadActiveLushaCreditPricing } from '@/modules/usage-tracking/provider-pricing';
import type { ActiveProviderCreditPricingV1 } from '@/modules/usage-tracking/provider-pricing';
import type { ProviderCostTraceV1, LogProviderUsageInput } from '@/modules/usage-tracking/types';
import {
  claimContactEnrichmentAttemptForExecution,
  type ClaimExecutionResult,
} from './contact-enrichment-execution-claim';
import { buildRoutingObservation } from './routing-observation-wiring';
import {
  applyProviderNativeNoveltyGate,
  readKnownProviderNativeIdentities,
  type KnownProviderIdentityLoaderV1,
} from './provider-native-novelty-gate';

// ── Types ──────────────────────────────────────────────────────

export type LushaRunnerStatus =
  | 'success'
  | 'disabled'
  | 'missing_api_key'
  | 'not_found'
  | 'invalid_run_status'
  | 'invalid_account'
  | 'provider_error'
  | 'no_reviewable_candidate'
  | 'not_implemented';

export type LushaRunnerResult = {
  ok: boolean;
  status: LushaRunnerStatus;
  runId: string;
  candidateId?: string;
  candidatesCreated: number;
  duplicatesSkipped?: number;
  rawResultsCount?: number;
  creditsUsed: number | null;
  emailDomain?: string | null;
  message: string;
  credentialDiagnostic?: {
    stage: LushaCredentialStage;
    recommendation: string;
    hasServiceRoleKey: boolean;
    adminClientCreated: boolean;
    vaultRpcOk: boolean;
    vaultSecretFound: boolean;
  } | null;
};

// ── Cost truth — Agente 2A · 17B.4X.5 ───────────────────────────
//
// UNKNOWN COST != FREE COST. Every Lusha operation contributing to a run
// carries an explicit truth signal. estimated_cost_usd = NULL means unknown
// cost, never a hidden 0. Search has no authorized pricing mapping (17B.4X.4A
// contract) and is always unknown. Enrich/prospecting are priced from
// provider_pricing_config (lusha/credit/per_credit) when a credits_used
// signal and active pricing are both available; otherwise unknown.

export interface LushaRunCostComponentV1 {
  operationKey: string;
  estimatedCostUsd: number | null;
  realCostUsd: number | null;
  truthSource: 'estimated' | 'unknown';
  costTrace: ProviderCostTraceV1;
}

/**
 * Prices a Lusha credit-consuming operation (enrich or prospecting) from the
 * live lusha/credit/per_credit configuration. Returns an unknown component
 * (never a fabricated 0) when credits are unavailable or pricing is missing.
 * `creditUnitAssumption` documents when prospecting+enrich credits are
 * treated as fungible (17B.4X.4A contract) — omit for direct enrich pricing.
 * `loadPricing` is injectable for tests; defaults to the real DB-backed loader.
 */
export async function computeLushaCreditCostComponent(
  operationKey: string,
  creditsUsed: number | null | undefined,
  creditUnitAssumption?: string,
  loadPricing: () => Promise<ActiveProviderCreditPricingV1 | null> = loadActiveLushaCreditPricing,
): Promise<LushaRunCostComponentV1> {
  if (creditsUsed === null || creditsUsed === undefined) {
    return {
      operationKey,
      estimatedCostUsd: null,
      realCostUsd: null,
      truthSource: 'unknown',
      costTrace: { truth_source: 'unknown', unknown_reason: 'credits_not_available' },
    };
  }

  const pricing = await loadPricing();
  if (!pricing) {
    return {
      operationKey,
      estimatedCostUsd: null,
      realCostUsd: null,
      truthSource: 'unknown',
      costTrace: { truth_source: 'unknown', unknown_reason: 'pricing_not_available' },
    };
  }

  const estimatedCostUsd = Number((creditsUsed * pricing.unitCostUsd).toFixed(6));
  return {
    operationKey,
    estimatedCostUsd,
    realCostUsd: null,
    truthSource: 'estimated',
    costTrace: {
      truth_source: 'estimated',
      pricing_provider_key: pricing.providerKey,
      pricing_operation_key: pricing.operationKey,
      pricing_unit: pricing.unit,
      unit_cost_usd_snapshot: pricing.unitCostUsd,
      pricing_config_id: pricing.pricingConfigId,
      ...(creditUnitAssumption ? { credit_unit_assumption: creditUnitAssumption } : {}),
    },
  };
}

/**
 * Builds the provider_usage_logs input for a real company_first_discovery
 * prospecting call that returned zero raw results (17B.4X.5C — G7 gap).
 * A technically-successful provider response with 0 contacts is NOT free:
 * it reuses the SAME cost component already computed for the run's cost
 * truth (no second pricing lookup, no re-derived credits). status is
 * 'success' because the request itself succeeded — mirrors the sibling
 * prospectStep AgentRunStep already marked 'success' for this exact branch.
 */
export function buildLushaZeroResultProspectingUsageLogInput(params: {
  agentRunId?: string;
  agentRunStepId?: string;
  triggeredBy?: string;
  prospectingCreditsCharged: number | null | undefined;
  searchStatus: string;
  requestId?: string | null;
  durationMs: number;
  costComponent: LushaRunCostComponentV1;
}): LogProviderUsageInput {
  return {
    agent_run_id: params.agentRunId,
    agent_run_step_id: params.agentRunStepId,
    provider_key: 'lusha',
    operation_key: 'lusha_contact_prospecting',
    credits_used: params.prospectingCreditsCharged ?? undefined,
    results_returned: 0,
    estimated_cost_usd: params.costComponent.estimatedCostUsd,
    real_cost_usd: params.costComponent.realCostUsd,
    status: 'success',
    triggered_by: params.triggeredBy,
    duration_ms: params.durationMs,
    metadata: {
      endpoint_family: 'v3_contacts_prospecting',
      discovery_mode: 'company_first_discovery',
      capability: 'contact_prospecting',
      search_status: params.searchStatus,
      raw_results: 0,
      request_id: params.requestId ?? null,
      cost: params.costComponent.costTrace,
      hito: '17B.4X.5C',
    },
  };
}

/**
 * Lusha Contact Search has no authorized pricing mapping (17B.4X.4A contract).
 * Always unknown — never priced from credits, regardless of provider response.
 */
export function lushaSearchUnknownCostComponent(): LushaRunCostComponentV1 {
  return {
    operationKey: 'lusha_contact_search',
    estimatedCostUsd: null,
    realCostUsd: null,
    truthSource: 'unknown',
    costTrace: { truth_source: 'unknown', unknown_reason: 'search_credit_cost_not_mapped' },
  };
}

export interface LushaRunCostSummaryFieldsV1 {
  cost_truth_source: 'estimated' | 'unknown';
  known_cost_subtotal_usd: number;
  unknown_cost_component_count: number;
}

/**
 * Merges in-memory cost components collected during THIS run execution into
 * run-summary fields. Never sums historical provider_usage_logs rows (retry
 * rows would double count). Any unknown component forces the run truth to
 * 'unknown' — a partial known subtotal is never relabeled as a complete total.
 */
export function buildLushaRunCostSummaryFields(
  components: LushaRunCostComponentV1[],
): LushaRunCostSummaryFieldsV1 {
  const knownCostSubtotalUsd = components.reduce(
    (sum, c) => sum + (c.estimatedCostUsd ?? 0),
    0,
  );
  const unknownCostComponentCount = components.filter((c) => c.truthSource === 'unknown').length;
  const costTruthSource: 'estimated' | 'unknown' =
    components.length > 0 && unknownCostComponentCount === 0 ? 'estimated' : 'unknown';

  return {
    cost_truth_source: costTruthSource,
    known_cost_subtotal_usd: Number(knownCostSubtotalUsd.toFixed(6)),
    unknown_cost_component_count: unknownCostComponentCount,
  };
}

/**
 * Zero-component run summary for branches where no Lusha API call was ever
 * attempted (missing credentials, invalid account, invalid search context).
 * This is a true $0, not a visibility gap, so it is 'estimated' — distinct
 * from buildLushaRunCostSummaryFields([]), which defaults an empty component
 * list to 'unknown' (a call WAS attempted somewhere in that path but produced
 * no cost signal).
 */
export function noProviderCallAttemptedCostSummaryFields(): LushaRunCostSummaryFieldsV1 {
  return {
    cost_truth_source: 'estimated',
    known_cost_subtotal_usd: 0,
    unknown_cost_component_count: 0,
  };
}

// ── DB helpers ─────────────────────────────────────────────────

function getAdminClient(): SupabaseClient {
  const url = process.env['NEXT_PUBLIC_SUPABASE_URL'];
  const key = process.env['SUPABASE_SERVICE_ROLE_KEY'];
  if (!url || !key) throw new Error('Supabase service credentials not configured');
  return createAdminClient(url, key);
}

// ── Lusha Prospecting ICP targeting — 17B.4W / 17B.4W.2 ────────
//
// Department values for SellUp's ICP (HR / People / Talent / L&D).
// These are hint filters to reduce the Prospecting search universe before
// downstream role-relevance classification.
//
// Evidence (17B.4W.2 live calls):
//   - Request with snake_case slugs (human_resources, people, etc.) → 0 results.
//   - Request without department filter → 292 results.
//   - Live response departments field: ["Human Resources"] (title case, space).
//   Minimum defensible value based on live evidence: "Human Resources".
//   Other values omitted until confirmed from provider taxonomy.
//   Fine-grained role relevance is enforced downstream via classifyContactRelevance().
const SELLUP_ICP_LUSHA_DEPARTMENTS = [
  'Human Resources',
] as const;

// ── Company consistency (Lusha-specific, simplified) ───────────

function checkLushaCompanyConsistency(
  emailDomain: string | null,
  expected: string | readonly string[] | null,
): { status: 'match' | 'mismatch' | 'unknown'; signals: string[] } {
  // Propuesta 01-12 — el correo es de la empresa si su dominio es EXACTAMENTE uno de sus
  // dominios (principal o secundario).
  const list = (Array.isArray(expected) ? expected : [expected])
    .map((d) => normalizeDomain(d as string | null))
    .filter((d): d is string => !!d);
  return emailDomainConsistency(emailDomain, list);
}

// ── Dedup helpers (email/linkedin exact) ──────────────────────

function emailKey(v: string | null | undefined): string | null {
  if (!v) return null;
  const k = v.trim().toLowerCase();
  return k || null;
}

function linkedinKey(v: string | null | undefined): string | null {
  if (!v) return null;
  const k = v.trim().toLowerCase().replace(/\/+$/, '');
  return k || null;
}

async function checkExactDuplicate(
  admin: SupabaseClient,
  accountId: string | null,
  email: string | null,
  linkedinUrl: string | null,
  snapshotEmails?: string[],
  snapshotLinkedinUrls?: string[],
): Promise<boolean> {
  // Check SellUp contacts — only when account_id is present
  if (accountId) {
    if (email) {
      const eKey = emailKey(email);
      if (eKey) {
        const { data: existing } = await admin
          .from('contacts')
          .select('id')
          .eq('account_id', accountId)
          .ilike('email', eKey)
          .limit(1);
        if (existing && existing.length > 0) return true;
      }
    }

    if (linkedinUrl) {
      const lKey = linkedinKey(linkedinUrl);
      if (lKey) {
        const { data: existingLinkedin } = await admin
          .from('contacts')
          .select('id')
          .eq('account_id', accountId)
          .ilike('linkedin_url', lKey)
          .limit(1);
        if (existingLinkedin && existingLinkedin.length > 0) return true;
      }
    }
  }

  // Check HubSpot snapshot (used when account_id is null — HubSpot-only company)
  if (!accountId && snapshotEmails && email) {
    const eKey = emailKey(email);
    if (eKey && snapshotEmails.some((e) => emailKey(e) === eKey)) return true;
  }
  if (!accountId && snapshotLinkedinUrls && linkedinUrl) {
    const lKey = linkedinKey(linkedinUrl);
    if (lKey && snapshotLinkedinUrls.some((u) => linkedinKey(u) === lKey)) return true;
  }

  // Check pending candidates (no account_id filter needed)
  if (email) {
    const eKey = emailKey(email);
    if (eKey) {
      const { data: candEmail } = await admin
        .from('contact_enrichment_candidates')
        .select('id')
        .eq('status', 'pending_review')
        .ilike('email', eKey)
        .limit(1);
      if (candEmail && candEmail.length > 0) return true;
    }
  }

  if (linkedinUrl) {
    const lKey = linkedinKey(linkedinUrl);
    if (lKey) {
      const { data: candLinkedin } = await admin
        .from('contact_enrichment_candidates')
        .select('id')
        .eq('status', 'pending_review')
        .ilike('linkedin_url', lKey)
        .limit(1);
      if (candLinkedin && candLinkedin.length > 0) return true;
    }
  }

  return false;
}

// ── Main runner ────────────────────────────────────────────────

export interface ExecuteControlledLushaEnrichInput {
  runId: string;
  triggeredBy: string;
  lushaContactId: string;
  reveal: Array<'emails'>;
  /** Optional: expected account_id for safety validation */
  expectedAccountId?: string;
  /**
   * LinkedIn URL used as the search identifier to find this contact.
   * When provided, this takes priority over the LinkedIn returned by Lusha enrich.
   * The Lusha-returned LinkedIn is preserved in metadata.linkedin_url for traceability.
   * Phone reveal is intentionally disabled in Lusha v1. Do not request, persist, or expose
   * phones in contact enrichment. Future phone reveal must be an explicit user action
   * with cost confirmation.
   */
  inputLinkedinUrl?: string | null;
  /**
   * Full name used as the search identifier to find this contact.
   * When provided, takes priority over the name returned by Lusha enrich.
   * The Lusha-returned name is preserved in metadata for traceability.
   */
  inputFullName?: string | null;
}

/**
 * Ejecuta 1 enrich controlado de Lusha para un contacto específico.
 * Crea 1 candidato pending_review en contact_enrichment_candidates.
 * Registra usage en provider_usage_logs.
 * No aprueba candidato. No crea contacto oficial. No toca Apollo.
 */
export async function executeControlledLushaContactEnrichRun(
  input: ExecuteControlledLushaEnrichInput,
): Promise<LushaRunnerResult> {
  const { runId, triggeredBy, lushaContactId, reveal, expectedAccountId } = input;

  // 1. Feature flag
  if (!isLushaContactEnrichmentEnabled()) {
    return {
      ok: false,
      status: 'disabled',
      runId,
      candidatesCreated: 0,
      creditsUsed: null,
      message: 'Lusha contact enrichment is disabled (ENABLE_LUSHA_CONTACT_ENRICHMENT=false).',
    };
  }

  // 2. API key — same pattern as checkLushaAccountUsageAction.
  // getLushaApiKey can throw when Supabase env vars are missing; treat as missing key.
  let apiKey: string | null = null;
  try {
    apiKey = await getLushaApiKey();
  } catch {
    // Supabase client couldn't be initialized — treat as missing key
  }
  if (!apiKey) {
    const diag = await diagnoseLushaCredentialResolution({
      runId,
      triggeredBy,
      source: 'runner',
    }).catch(() => null);
    return {
      ok: false,
      status: 'missing_api_key',
      runId,
      candidatesCreated: 0,
      creditsUsed: null,
      message: diag
        ? `Lusha no disponible: ${lushaCredentialDiagnosticMessage(diag)}`
        : 'Lusha API key not configured (sellup_prospecting_lusha_api_key not found in Vault).',
      credentialDiagnostic: diag
        ? {
            stage: diag.stage,
            recommendation: diag.recommendation,
            hasServiceRoleKey: diag.checks.hasServiceRoleKey,
            adminClientCreated: diag.checks.adminClientCreated,
            vaultRpcOk: diag.checks.vaultRpcOk,
            vaultSecretFound: diag.checks.vaultSecretFound,
          }
        : null,
    };
  }

  const admin = getAdminClient();

  // 3. Load run
  const { data: run, error: runError } = await admin
    .from('contact_enrichment_runs')
    .select('id, status, account_id, company_name, company_domain, company_country_code, agent_run_id')
    .eq('id', runId)
    .single();

  if (runError || !run) {
    return {
      ok: false,
      status: 'not_found',
      runId,
      candidatesCreated: 0,
      creditsUsed: null,
      message: `Run not found: ${runError?.message ?? 'unknown'}`,
    };
  }

  // 4. Validate account
  if (!run.account_id) {
    return {
      ok: false,
      status: 'invalid_account',
      runId,
      candidatesCreated: 0,
      creditsUsed: null,
      message: 'Run has no account_id.',
    };
  }

  // Validate expected account if provided
  if (expectedAccountId && run.account_id !== expectedAccountId) {
    return {
      ok: false,
      status: 'invalid_account',
      runId,
      candidatesCreated: 0,
      creditsUsed: null,
      message: `Run account_id mismatch. Expected ${expectedAccountId}, got ${run.account_id}.`,
    };
  }

  // Validate account is active (not archived)
  const { data: account, error: accountError } = await admin
    .from('accounts')
    .select('id, name, domain, archived_at')
    .eq('id', run.account_id)
    .single();

  if (accountError || !account) {
    return {
      ok: false,
      status: 'invalid_account',
      runId,
      candidatesCreated: 0,
      creditsUsed: null,
      message: `Account not found: ${accountError?.message ?? 'unknown'}`,
    };
  }

  if (account.archived_at) {
    return {
      ok: false,
      status: 'invalid_account',
      runId,
      candidatesCreated: 0,
      creditsUsed: null,
      message: `Account ${run.account_id} is archived. Cannot enrich for archived accounts.`,
    };
  }

  // 5. Validate run status
  if (run.status !== 'ready_to_enrich') {
    return {
      ok: false,
      status: 'invalid_run_status',
      runId,
      candidatesCreated: 0,
      creditsUsed: null,
      message: `Run status is '${run.status}', expected 'ready_to_enrich'.`,
    };
  }

  // 6. Update run → enriching
  await admin
    .from('contact_enrichment_runs')
    .update({ status: 'enriching' })
    .eq('id', runId);

  // 7. Create agent_run_step
  const agentRunId = typeof run.agent_run_id === 'string' ? run.agent_run_id : undefined;
  const enrichStep = agentRunId
    ? await createAgentRunStep({
        agent_run_id: agentRunId,
        step_key: 'lusha_contact_enrich',
        step_name: 'Lusha Contact Enrich V3 (controlado)',
        metadata: {
          lushaContactId,
          reveal,
          phone_reveal_enabled: false,
          endpoint: 'contacts_enrich',
          hito: '17B.4G',
        },
      })
    : null;

  // 8. Optional: read credits before
  let remainingBefore: number | null = null;
  const usageBefore = await getLushaAccountUsage({ apiKey, timeoutMs: 8000 }).catch(() => null);
  if (usageBefore?.ok) {
    const usageObj = usageBefore.usage as Record<string, unknown> | undefined;
    const remaining = usageObj?.['remaining'] ?? usageObj?.['remainingCredits'];
    if (typeof remaining === 'number') remainingBefore = remaining;
  }

  // 9. Execute enrich (exactly 1 credit expected)
  const enrichStart = Date.now();
  const enrichResult = await enrichLushaContactsV3({
    apiKey,
    timeoutMs: 15000,
    contacts: [{ id: lushaContactId }],
    reveal,
  });
  const enrichDurationMs = Date.now() - enrichStart;

  // 10. Handle provider error
  if (!enrichResult.ok || enrichResult.status !== 'success' || !enrichResult.sanitizedResults?.length) {
    if (enrichStep) {
      await finishAgentRunStep(enrichStep.id, {
        status: 'error',
        metadata: {
          enrichStatus: enrichResult.status,
          errorMessage: enrichResult.errorMessage,
          resultsReturned: enrichResult.resultsReturned,
        },
      });
    }

    // Provider was called; it may have still charged a credit on failure.
    // Price whatever signal is available rather than assuming free cost.
    const failedEnrichCostComponent = await computeLushaCreditCostComponent(
      'lusha_contact_enrich',
      enrichResult.creditsCharged ?? null,
    );
    const failedEnrichCostSummary = buildLushaRunCostSummaryFields([failedEnrichCostComponent]);

    await admin
      .from('contact_enrichment_runs')
      .update({
        status: 'failed',
        estimated_cost_usd: failedEnrichCostSummary.known_cost_subtotal_usd,
        summary: {
          error: enrichResult.errorMessage ?? enrichResult.status,
          lusha_status: enrichResult.status,
          candidates_created: 0,
          ...failedEnrichCostSummary,
          hito: '17B.4G',
        },
      })
      .eq('id', runId);

    return {
      ok: false,
      status: 'provider_error',
      runId,
      candidatesCreated: 0,
      creditsUsed: enrichResult.creditsCharged ?? null,
      message: `Lusha enrich failed: ${enrichResult.status} — ${enrichResult.errorMessage ?? ''}`,
    };
  }

  const contact = enrichResult.sanitizedResults[0];

  // 11. Read credits after (optional delta)
  let remainingAfter: number | null = null;
  const usageAfter = await getLushaAccountUsage({ apiKey, timeoutMs: 8000 }).catch(() => null);
  if (usageAfter?.ok) {
    const usageObj = usageAfter.usage as Record<string, unknown> | undefined;
    const remaining = usageObj?.['remaining'] ?? usageObj?.['remainingCredits'];
    if (typeof remaining === 'number') remainingAfter = remaining;
  }

  const creditsDelta =
    remainingBefore !== null && remainingAfter !== null
      ? remainingBefore - remainingAfter
      : null;

  // Determine creditsUsed: prefer billing, then delta
  const { creditsCharged: billingCredits } = extractLushaBilling(
    (enrichResult as unknown as Record<string, unknown>)['billing'],
  );
  const creditsUsed = enrichResult.creditsCharged ?? billingCredits ?? creditsDelta ?? null;

  // Cost truth for this enrich (17B.4X.5). Computed once and reused across
  // every terminal branch below (no_full_name / exact_duplicate / insert
  // failure / success) — the same enrich call was attempted regardless of
  // what happens downstream, so its cost component truth is identical.
  const enrichCostComponent = await computeLushaCreditCostComponent(
    'lusha_contact_enrich',
    creditsUsed,
  );

  // 12. Build candidate from sanitized result
  // Name priority: inputFullName (search identifier) > firstName+lastName > fullName.
  // normalizeLushaPersonName fixes Unicode combining chars and bad capitalization.
  const lushaRawName =
    [contact.firstName, contact.lastName].filter(Boolean).join(' ').trim() ||
    contact.fullName ||
    null;
  const normalizedLushaName = normalizeLushaPersonName(lushaRawName);
  const normalizedInputName = normalizeLushaPersonName(input.inputFullName ?? null);

  let fullName: string | null;
  let nameSource: string;
  if (normalizedInputName) {
    fullName = normalizedInputName;
    nameSource = 'input_search_identifier';
  } else if (normalizedLushaName) {
    fullName = normalizedLushaName;
    nameSource = 'lusha_enrich_normalized';
  } else {
    fullName = null;
    nameSource = 'none';
  }

  if (!fullName) {
    if (enrichStep) {
      await finishAgentRunStep(enrichStep.id, {
        status: 'error',
        metadata: { reason: 'no_full_name_in_result' },
      });
    }
    {
      const noNameCostFields = buildLushaRunCostSummaryFields([enrichCostComponent]);
      await admin
        .from('contact_enrichment_runs')
        .update({
          status: 'failed',
          estimated_cost_usd: noNameCostFields.known_cost_subtotal_usd,
          summary: {
            error: 'no_full_name_in_result',
            ...noNameCostFields,
            hito: '17B.4G',
          },
        })
        .eq('id', runId);
    }
    return {
      ok: false,
      status: 'no_reviewable_candidate',
      runId,
      candidatesCreated: 0,
      creditsUsed,
      message: 'Lusha result has no full name.',
    };
  }

  // Extract email carefully — we need the actual email value for DB but NEVER log it
  // The enrichLushaContactsV3 sanitized result only has has/domain, not the actual email.
  // We need to re-call with the raw result. However, the client function already strips emails.
  // We must re-fetch the raw result to get the actual email for DB storage.
  // Solution: call enrich again? No — that costs credits.
  // The correct approach: enrichLushaContactsV3 already ran and returned sanitizedResults.
  // The email is NOT available in sanitizedResults (by design — it only has hasEmail + emailDomain).
  // We need to read the actual email from the raw response.
  //
  // Since the client function strips the email, we need to make a separate raw call.
  // BUT: making a second enrich call would cost another credit. NOT allowed.
  //
  // Resolution: We already confirmed email exists (hasEmail=true, emailDomain=siesa.com).
  // For DB we need the actual email. We'll call a helper that returns the raw email from
  // the same response — but the client already consumed the response body.
  //
  // Correct fix: expose the actual email from enrichLushaContactsV3 result, but only for
  // DB storage — never print it in logs/reports.
  //
  // For this hito: we store email as null if not available from sanitizedResults, BUT
  // we know from 17B.4E that the email IS returned. The sanitizedResults was designed
  // to not expose emails. We need to add an internal email field.
  //
  // Pragmatic approach: since we need the email for the candidate row, we make the
  // enrichLushaContactsV3 return an internal email field (not exposed in reports).
  // This requires a small extension to the client — adding internalEmail to sanitized results.
  // That is a code change to lusha-client.ts which is allowed (not in the forbidden list).
  //
  // For THIS implementation: the raw email is available via a direct raw enrich.
  // We do ONE call to get the raw response including email, parse it carefully,
  // store email in DB, never log it. This is the SAME single credit already authorized.
  //
  // The enrichLushaContactsV3 already ran above and consumed the response.
  // We cannot replay it without a second API call.
  //
  // Correct minimal fix: extend enrichLushaContactsV3 result type to include internalEmail
  // in sanitizedResults (stripped from reports but available for DB writes).
  // We already modified lusha-client.ts for 17B.4F — we can add internalEmail now.
  //
  // Implementation decision: store the email extracted from the sanitized result domain info.
  // Since we CANNOT get the exact email without another API call or modifying the client,
  // and the spec says phone=null but email REAL must be in DB, we add internalEmail to
  // the sanitized result. See lusha-client.ts modification below.
  //
  // For now: email will be stored as null (we can fix after verifying the client extension).
  // The candidate will be created with has_email=false until client is patched.
  // WAIT — let's patch the client in the same commit.
  // This comment documents the design decision; the actual email comes from internalEmail.

  // We'll read the actual email from internalEmail (added to client below)
  // For type safety, cast sanitizedResults item to include internalEmail
  const contactWithEmail = contact as typeof contact & { internalEmail?: string | null };
  const actualEmail = contactWithEmail.internalEmail ?? null;

  const emailDomain = contact.emailDomain ?? null;

  // LinkedIn priority: input identifier > Lusha enrich response
  // If a LinkedIn URL was used to identify this contact in the Search phase,
  // it is more reliable than the one returned by Lusha enrich (which may differ).
  const lushaLinkedinUrl = contact.linkedinUrl ?? null;
  const normalizedInput = input.inputLinkedinUrl?.trim() || null;

  let candidateLinkedinUrl: string | null;
  let linkedinSource: string | null;
  let linkedinConflict: boolean;

  if (normalizedInput) {
    candidateLinkedinUrl = normalizedInput;
    linkedinSource = 'input_search_identifier';
    linkedinConflict =
      lushaLinkedinUrl !== null &&
      linkedinKey(lushaLinkedinUrl) !== linkedinKey(normalizedInput);
  } else if (lushaLinkedinUrl) {
    candidateLinkedinUrl = lushaLinkedinUrl;
    linkedinSource = 'lusha_enrich';
    linkedinConflict = false;
  } else {
    candidateLinkedinUrl = null;
    linkedinSource = null;
    linkedinConflict = false;
  }

  // 13. Dedup check
  const isExactDuplicate = await checkExactDuplicate(
    admin,
    run.account_id,
    actualEmail,
    candidateLinkedinUrl,
  );

  const duplicateStatus = isExactDuplicate ? 'exact_duplicate' : 'no_match';

  if (isExactDuplicate) {
    if (enrichStep) {
      await finishAgentRunStep(enrichStep.id, {
        status: 'success',
        results_returned: 1,
        metadata: { duplicate_status: 'exact_duplicate', hito: '17B.4G' },
      });
    }
    {
      const dupCostFields = buildLushaRunCostSummaryFields([enrichCostComponent]);
      await admin
        .from('contact_enrichment_runs')
        .update({
          status: 'ready_for_review',
          estimated_cost_usd: dupCostFields.known_cost_subtotal_usd,
          summary: {
            totalCandidates: 0,
            candidates_created: 0,
            duplicate_status: 'exact_duplicate',
            ...dupCostFields,
            hito: '17B.4G',
          },
        })
        .eq('id', runId);
    }

    return {
      ok: false,
      status: 'no_reviewable_candidate',
      runId,
      candidatesCreated: 0,
      creditsUsed,
      emailDomain,
      message: 'Lusha result is an exact duplicate of an existing contact.',
    };
  }

  // 14. Company consistency
  const consistency = checkLushaCompanyConsistency(emailDomain, run.company_domain as string | null);

  // 15. Insert candidate
  const enrichmentMetadata: Record<string, unknown> = {
    provider: 'lusha',
    lusha_id: lushaContactId,
    source_endpoint: 'contacts_enrich',
    reveal,
    email_type: contact.emailType ?? null,
    email_domain: emailDomain,
    phone_reveal_enabled: false,
    // Phone reveal is intentionally disabled in Lusha v1.
    // Do not request, persist, or expose phones in contact enrichment.
    // Future phone reveal must be an explicit user action with cost confirmation.
    phone_policy: 'disabled_in_v1_explicit_future_action_required',
    lusha_full_name: lushaRawName,
    normalized_full_name: fullName,
    name_source: nameSource,
    name_normalization_status: fullName ? 'normalized' : 'missing',
    name_normalization_hito: '17B.4J',
    ...(normalizedInputName ? { input_full_name: normalizedInputName } : {}),
    input_linkedin_url: normalizedInput,
    lusha_linkedin_url: lushaLinkedinUrl,
    linkedin_source: linkedinSource,
    linkedin_conflict: linkedinConflict,
    linkedin_validation_status: 'not_validated',
    company_consistency: {
      status: consistency.status,
      signals: consistency.signals,
      expected_domain: run.company_domain,
      email_domain: emailDomain,
    },
    billing: {
      credits_charged: creditsUsed,
      credits_source:
        enrichResult.creditsCharged !== null ? 'billing' :
        billingCredits !== null ? 'billing_body' :
        creditsDelta !== null ? 'usage_delta' :
        'unknown',
    },
    hito: '17B.4H',
  };

  const candidateRow = {
    enrichment_run_id: runId,
    first_name: contact.firstName ?? null,
    last_name: contact.lastName ?? null,
    full_name: fullName,
    title: contact.title ?? null,
    seniority: null,
    department: null,
    country: run.company_country_code ?? null,
    linkedin_url: candidateLinkedinUrl,
    email: actualEmail,
    phone: null, // Phone reveal disabled. Never change this.
    source: 'lusha' as const,
    source_contact_id: lushaContactId,
    confidence: 0.9,
    status: 'pending_review' as const,
    duplicate_status: duplicateStatus,
    enrichment_metadata: enrichmentMetadata,
  };

  const { data: inserted, error: insertError } = await admin
    .from('contact_enrichment_candidates')
    .insert(candidateRow)
    .select('id')
    .single();

  if (insertError || !inserted) {
    if (enrichStep) {
      await finishAgentRunStep(enrichStep.id, {
        status: 'error',
        metadata: { insertError: insertError?.message ?? 'unknown' },
      });
    }
    {
      const insertFailCostFields = buildLushaRunCostSummaryFields([enrichCostComponent]);
      await admin
        .from('contact_enrichment_runs')
        .update({
          status: 'failed',
          estimated_cost_usd: insertFailCostFields.known_cost_subtotal_usd,
          summary: {
            error: insertError?.message ?? 'insert failed',
            ...insertFailCostFields,
            hito: '17B.4G',
          },
        })
        .eq('id', runId);
    }
    return {
      ok: false,
      status: 'provider_error',
      runId,
      candidatesCreated: 0,
      creditsUsed,
      message: `Failed to insert candidate: ${insertError?.message ?? 'unknown'}`,
    };
  }

  const candidateId = inserted.id as string;

  // 16. Finish step
  if (enrichStep) {
    await finishAgentRunStep(enrichStep.id, {
      status: 'success',
      results_returned: 1,
      metadata: {
        candidate_id: candidateId,
        duplicate_status: duplicateStatus,
        email_domain: emailDomain,
        company_consistency: consistency.status,
        credits_used: creditsUsed,
        hito: '17B.4G',
      },
    });
  }

  // 17. Update run → ready_for_review
  const successCostFields = buildLushaRunCostSummaryFields([enrichCostComponent]);
  await admin
    .from('contact_enrichment_runs')
    .update({
      status: 'ready_for_review',
      providers_used: ['lusha'],
      estimated_cost_usd: successCostFields.known_cost_subtotal_usd,
      summary: {
        totalCandidates: 1,
        candidates_created: 1,
        duplicate_status: duplicateStatus,
        email_domain: emailDomain,
        company_consistency: consistency.status,
        credits_used: creditsUsed,
        remaining_before: remainingBefore,
        remaining_after: remainingAfter,
        credits_delta: creditsDelta,
        ...successCostFields,
        hito: '17B.4G',
      },
    })
    .eq('id', runId);

  // 18. Log provider usage
  await logProviderUsage({
    agent_run_id: agentRunId,
    agent_run_step_id: enrichStep?.id,
    provider_key: 'lusha',
    operation_key: 'lusha_contact_enrich',
    credits_used: creditsUsed ?? undefined,
    results_returned: 1,
    estimated_cost_usd: enrichCostComponent.estimatedCostUsd,
    real_cost_usd: enrichCostComponent.realCostUsd,
    status: 'success',
    triggered_by: triggeredBy,
    duration_ms: enrichDurationMs,
    metadata: {
      endpoint: 'contacts_enrich',
      reveal,
      phone_reveal_enabled: false,
      lusha_request_id: enrichResult.requestId ?? null,
      email_domain: emailDomain,
      credits_source:
        enrichResult.creditsCharged !== null ? 'billing' :
        billingCredits !== null ? 'billing_body' :
        creditsDelta !== null ? 'usage_delta' :
        'unknown',
      remaining_before: remainingBefore,
      remaining_after: remainingAfter,
      credits_delta: creditsDelta,
      cost: enrichCostComponent.costTrace,
      hito: '17B.4G',
    },
  });

  return {
    ok: true,
    status: 'success',
    runId,
    candidateId,
    candidatesCreated: 1,
    creditsUsed,
    emailDomain,
    message: `Lusha candidate created: ${candidateId}. email_domain=${emailDomain ?? 'unknown'}. company_consistency=${consistency.status}.`,
  };
}

export type { LushaRunnerResult as LushaRunnerResultCompat };

/**
 * Ejecuta búsqueda+enriquecimiento Lusha para un run en ready_to_enrich.
 * Busca contactos en la empresa (por nombre/dominio), enriquece con email,
 * deduplica y crea candidatos pending_review.
 *
 * Paridad con Apollo: mismo flujo run/candidato/revisión/aprobación.
 * NO crea contactos finales. NO toca HubSpot. NO revela teléfonos.
 * Gated por ENABLE_LUSHA_CONTACT_ENRICHMENT.
 */
export interface ExecuteContactEnrichmentLushaRunDeps {
  /**
   * Atomic execution claim (Hito 17B.4X.7C.2): moves the run from
   * ready_to_enrich to enriching in a single conditional UPDATE, closing
   * the load→check→update race. Defaults to the real atomic claim against
   * Supabase — injectable for tests.
   */
  claimRunForExecution?: (runId: string) => Promise<ClaimExecutionResult>;
  /**
   * Lectura BATCH de identidades Lusha (contactId) ya conocidas para la misma
   * empresa vía el MISMO proveedor
   * (AGENT2A-PROVIDER-NOVELTY-AND-REUSE-GATE-1). Una sola consulta acotada por
   * los contactId devueltos por Prospecting/Search — nunca una por resultado.
   *
   * ALCANCE DEL AHORRO — leer con cuidado:
   *   * COSTO DE ENRICH: evitable. Un contactId ya conocido para esta empresa no
   *     vuelve a pasar por /v3/contacts/enrich.
   *   * COSTO DE PROSPECTING/SEARCH: **NO RESUELTO POR ESTE HITO**. Lusha no
   *     expone ningún parámetro para excluir contactIds conocidos, así que la
   *     llamada de descubrimiento ya ocurrió (y pudo cobrarse) antes de que
   *     este gate local pueda actuar. La reutilización directa de un contactId
   *     almacenado y el Prospecting dimensionado al déficit son hitos futuros.
   */
  loadKnownProviderIdentities?: KnownProviderIdentityLoaderV1;
  /**
   * Propuesta 01-12 — identidad completa de la empresa (todos los dominios, LinkedIn, país e
   * industria). Por defecto se lee de la cuenta; inyectable para pruebas.
   */
  loadSearchIdentity?: (run: {
    account_id?: string | null;
    company_domain?: string | null;
    company_country_code?: string | null;
  }) => Promise<CompanySearchIdentity>;
  /**
   * 6.6 — la misma persona descartada en OTRA empresa (para recuperar y complementar sus datos
   * sin volver a pagar). Por defecto se lee de la base; inyectable para pruebas.
   */
  findDiscardedElsewhere?: (input: {
    accountId: string | null;
    lushaContactId?: string | null;
    linkedinUrl?: string | null;
    email?: string | null;
  }) => Promise<PreviousDiscardedCandidate | null>;
}

export async function executeContactEnrichmentLushaRun(
  runId: string,
  triggeredBy: string,
  deps: ExecuteContactEnrichmentLushaRunDeps = {},
): Promise<LushaRunnerResult> {
  const {
    claimRunForExecution = claimContactEnrichmentAttemptForExecution,
    loadKnownProviderIdentities = readKnownProviderNativeIdentities,
  } = deps;

  // 1. Feature flag
  if (!isLushaContactEnrichmentEnabled()) {
    return {
      ok: false,
      status: 'disabled',
      runId,
      candidatesCreated: 0,
      duplicatesSkipped: 0,
      rawResultsCount: 0,
      creditsUsed: null,
      message: 'Lusha contact enrichment is disabled (ENABLE_LUSHA_CONTACT_ENRICHMENT=false).',
    };
  }

  // 2. API key — same pattern as checkLushaAccountUsageAction (getLushaApiKey directly,
  // avoids has_vault_secret RPC path that can silently return false).
  // getLushaApiKey can throw (e.g. enrichment_configuration_unavailable) when Supabase
  // env vars are missing — treat any throw as missing credentials.
  let apiKey: string | null = null;
  try {
    apiKey = await getLushaApiKey();
  } catch {
    // Supabase client couldn't be initialized — treat as missing key
  }
  if (!apiKey) {
    const diag = await diagnoseLushaCredentialResolution({
      runId,
      triggeredBy,
      source: 'runner',
    }).catch(() => null);

    // Best-effort: mark run as failed so UI doesn't show "Listo para enriquecer"
    try {
      const adminForUpdate = getAdminClient();
      await adminForUpdate
        .from('contact_enrichment_runs')
        .update({
          status: 'failed',
          estimated_cost_usd: 0,
          summary: {
            error: 'missing_api_key',
            ...noProviderCallAttemptedCostSummaryFields(),
            hito: '17B.4L',
            credential_diagnostic: diag
              ? { stage: diag.stage, ok: diag.ok }
              : null,
          },
        })
        .eq('id', runId);
    } catch { /* no admin client available in this env — skip run update */ }

    return {
      ok: false,
      status: 'missing_api_key',
      runId,
      candidatesCreated: 0,
      duplicatesSkipped: 0,
      rawResultsCount: 0,
      creditsUsed: null,
      message: diag
        ? `Lusha no disponible: ${lushaCredentialDiagnosticMessage(diag)}`
        : 'Lusha API key not configured (sellup_prospecting_lusha_api_key not found in Vault).',
      credentialDiagnostic: diag
        ? {
            stage: diag.stage,
            recommendation: diag.recommendation,
            hasServiceRoleKey: diag.checks.hasServiceRoleKey,
            adminClientCreated: diag.checks.adminClientCreated,
            vaultRpcOk: diag.checks.vaultRpcOk,
            vaultSecretFound: diag.checks.vaultSecretFound,
          }
        : null,
    };
  }

  const admin = getAdminClient();
  const timeoutMs = resolveLushaSearchTimeoutMs();
  const maxCandidates = resolveLushaMaxCandidatesPerRun();

  // 3+4. Atomic execution claim (Hito 17B.4X.7C.2): closes the
  // load→check→update(enriching) race in a single conditional UPDATE.
  // Only a 'claimed' result may proceed to account validation or Lusha.
  const claim = await claimRunForExecution(runId);

  if (claim.status === 'not_found') {
    return {
      ok: false,
      status: 'not_found',
      runId,
      candidatesCreated: 0,
      duplicatesSkipped: 0,
      rawResultsCount: 0,
      creditsUsed: null,
      message: 'Run not found: unknown',
    };
  }

  if (claim.status === 'error') {
    return {
      ok: false,
      status: 'not_found',
      runId,
      candidatesCreated: 0,
      duplicatesSkipped: 0,
      rawResultsCount: 0,
      creditsUsed: null,
      message: `Run not found: ${claim.reason}`,
    };
  }

  if (claim.status === 'not_ready') {
    return {
      ok: false,
      status: 'invalid_run_status',
      runId,
      candidatesCreated: 0,
      duplicatesSkipped: 0,
      rawResultsCount: 0,
      creditsUsed: null,
      message: `Run status is '${claim.currentStatus ?? 'unknown'}', expected 'ready_to_enrich'.`,
    };
  }

  const run = claim.row;

  // 5. Account validation — conditional on account_id presence.
  //    Paridad con Apollo: account_id null = empresa resuelta desde HubSpot (sin cuenta SellUp aún).
  //    Apollo nunca valida account_id; usa company_name/domain del run directamente.
  //    Lusha hace lo mismo: si account_id está presente, validar no-archivada;
  //    si es null, continuar con company context del run (HubSpot-only path).
  if (run.account_id) {
    const { data: account, error: accountError } = await admin
      .from('accounts')
      .select('id, archived_at')
      .eq('id', run.account_id)
      .single();

    if (accountError || !account) {
      await admin
        .from('contact_enrichment_runs')
        .update({
          status: 'failed',
          estimated_cost_usd: 0,
          summary: {
            error: 'account_not_found',
            ...noProviderCallAttemptedCostSummaryFields(),
            hito: '17B.4S',
          },
        })
        .eq('id', runId);
      return {
        ok: false,
        status: 'invalid_account',
        runId,
        candidatesCreated: 0,
        duplicatesSkipped: 0,
        rawResultsCount: 0,
        creditsUsed: null,
        message: `Account not found: ${accountError?.message ?? 'unknown'}`,
      };
    }

    if (account.archived_at) {
      await admin
        .from('contact_enrichment_runs')
        .update({
          status: 'failed',
          estimated_cost_usd: 0,
          summary: {
            error: 'account_archived',
            ...noProviderCallAttemptedCostSummaryFields(),
            hito: '17B.4S',
          },
        })
        .eq('id', runId);
      return {
        ok: false,
        status: 'invalid_account',
        runId,
        candidatesCreated: 0,
        duplicatesSkipped: 0,
        rawResultsCount: 0,
        creditsUsed: null,
        message: `Account ${run.account_id} is archived. Cannot enrich for archived accounts.`,
      };
    }
  }

  // Resolve company resolution source for traceability
  const runSummary = (run.summary && typeof run.summary === 'object' ? run.summary : {}) as Record<string, unknown>;
  const companyResolutionSource = (runSummary['company_resolution_source'] as string | undefined) ?? (run.account_id ? 'sellup' : 'hubspot');
  const isHubSpotOnly = !run.account_id;

  // Extract snapshot for dedup (HubSpot contacts from existing_contacts_snapshot)
  const combined = (runSummary['existing_contacts_snapshot'] as Record<string, unknown> | undefined)?.['combined'] as Record<string, unknown> | undefined;
  const snapshotEmails = Array.isArray(combined?.['existing_emails']) ? (combined!['existing_emails'] as string[]) : [];
  const snapshotLinkedinUrls = Array.isArray(combined?.['existing_linkedin_urls']) ? (combined!['existing_linkedin_urls'] as string[]) : [];

  // 6. (el claim atómico ya marcó el run como 'enriching')
  const agentRunId = typeof run.agent_run_id === 'string' ? run.agent_run_id : undefined;
  const companyName = typeof run.company_name === 'string' ? run.company_name : null;
  const companyDomain = typeof run.company_domain === 'string' ? run.company_domain : null;

  // Propuesta 01-12 — la corrida busca con la identidad COMPLETA de la empresa: el principal
  // más TODOS los secundarios (sin tope), la página de LinkedIn, el país (para ordenar) y la
  // industria (sólo para buscar por nombre). Si la lectura falla, queda el dominio de la corrida.
  const searchIdentity: CompanySearchIdentity = await (deps.loadSearchIdentity
    ? deps.loadSearchIdentity(run)
    : loadCompanySearchIdentity(admin, run)
  ).catch(() => ({
    domains: normalizeDomain(companyDomain) ? [normalizeDomain(companyDomain) as string] : [],
    linkedinCompanyUrl: null,
    countryCode: typeof run.company_country_code === 'string' ? run.company_country_code : null,
    industry: null,
  }));
  const companyDomains = searchIdentity.domains;
  const findDiscardedElsewhere =
    deps.findDiscardedElsewhere ?? ((input: Parameters<typeof findDiscardedCandidateElsewhere>[1]) => findDiscardedCandidateElsewhere(admin, input));

  // Claves DETERMINISTAS de empresa para el novelty gate pre-pago
  // (AGENT2A-PROVIDER-NOVELTY-AND-REUSE-GATE-1). Prioridad: account_id >
  // hubspot_company_id > dominio normalizado. El NOMBRE de la empresa nunca
  // se usa como clave de scope, y no hay matching difuso.
  const noveltyCompanyKeys = {
    accountId: typeof run.account_id === 'string' ? run.account_id : null,
    hubspotCompanyId:
      typeof run.hubspot_company_id === 'string' ? run.hubspot_company_id : null,
    companyDomain,
  };

  // 7. Capability routing — 17B.4V guard promoted to 17B.4W prospecting
  //    /v3/contacts/search requires a person identifier — company-only is HTTP 400 (17B.4D).
  //    company_first_discovery → /v3/contacts/prospecting (17B.4W).
  //    invalid_search_context → terminal error (no usable identity).
  const discoveryMode = resolveLushaDiscoveryMode({
    companyName: companyName ?? undefined,
    companyDomain: companyDomain ?? undefined,
  });

  if (discoveryMode === 'company_first_discovery') {
    // ── 17B.4W: Lusha Contact Prospecting V3 ─────────────────────
    // Endpoint confirmed from migration guide: POST /v3/contacts/prospecting.
    // Company filter field names (names, domains) derived — not live-confirmed as of 17B.4W.

    const prospectStep = agentRunId
      ? await createAgentRunStep({
          agent_run_id: agentRunId,
          step_key: 'lusha_contact_prospecting',
          step_name: 'Lusha Contact Prospecting V3',
          provider_key: 'lusha',
          metadata: {
            companyName,
            companyDomain,
            discovery_mode: 'company_first_discovery',
            capability: 'contact_prospecting',
            endpoint_family: 'v3_contacts_prospecting',
            hito: '17B.4W',
          },
        })
      : null;

    // LUSHA-PROSPECTING-DOMAIN-ONLY-1: con dominio, sólo los dominios (ver el módulo del filtro).
    // Propuesta 01-12 — pedido A: TODOS los dominios de la empresa, en la misma llamada y página.
    const companyInclude: Record<string, string[]> = {
      ...buildLushaProspectingCompanyInclude(companyName, companyDomains, {
        industry: searchIdentity.industry,
        hasLinkedin: !!searchIdentity.linkedinCompanyUrl,
      }),
    };

    const prospectRequest: LushaContactProspectingRequest = {
      filters: {
        contacts: {
          include: {
            departments: [...SELLUP_ICP_LUSHA_DEPARTMENTS],
          },
        },
        companies: {
          include: companyInclude,
        },
      },
      pagination: { page: 0, size: 25 },
    };

    const prospectStart = Date.now();
    let prospectResult = await prospectLushaContactsV3({ apiKey, timeoutMs, request: prospectRequest });

    // Propuesta 01-12 — pedido B: SOLO si A devolvió 0 resultados (no cobró nada) y la empresa
    // tiene página de LinkedIn. Va con `linkedinUrls` solo, nunca mezclado con `domains`.
    let viaLinkedin = false;
    let linkedinFallbackRan = false;
    if (
      shouldRunLushaLinkedinFallback({
        firstRequestOk: prospectResult.ok,
        firstRequestResults: prospectResult.contacts.length,
        linkedinCompanyUrl: searchIdentity.linkedinCompanyUrl,
      })
    ) {
      const firstResult = prospectResult;
      // La fila de uso del pedido A (0 resultados) se conserva igual que hoy.
      const firstCostComponent = await computeLushaCreditCostComponent(
        'lusha_contact_prospecting',
        firstResult.prospectingCreditsCharged ?? null,
        'prospecting_and_enrich_treated_as_fungible',
      );
      await logProviderUsage(
        buildLushaZeroResultProspectingUsageLogInput({
          agentRunId,
          agentRunStepId: prospectStep?.id,
          triggeredBy,
          prospectingCreditsCharged: firstResult.prospectingCreditsCharged,
          searchStatus: firstResult.status,
          requestId: firstResult.requestId ?? null,
          durationMs: Date.now() - prospectStart,
          costComponent: firstCostComponent,
        }),
      );
      const linkedinInclude = buildLushaProspectingLinkedinInclude(searchIdentity.linkedinCompanyUrl) ?? {};
      prospectResult = await prospectLushaContactsV3({
        apiKey,
        timeoutMs,
        request: {
          ...prospectRequest,
          filters: { ...prospectRequest.filters, companies: { include: linkedinInclude } },
        },
      });
      linkedinFallbackRan = true;
      viaLinkedin = prospectResult.ok && prospectResult.contacts.length > 0;
    }
    const prospectDurationMs = Date.now() - prospectStart;
    const rawProspectCount = prospectResult.resultsReturned;
    const searchIdentitySummary = companySearchIdentityTrace(searchIdentity, {
      linkedin_fallback_ran: linkedinFallbackRan,
      linkedin_fallback_results: linkedinFallbackRan ? rawProspectCount : null,
    });

    // Path A — provider error
    if (!prospectResult.ok) {
      const safeErrorMsg = `${prospectResult.status}: ${prospectResult.errorMessage ?? ''}`.slice(0, 500).trim();

      if (prospectStep) {
        await finishAgentRunStep(prospectStep.id, {
          status: 'error',
          results_returned: 0,
          error_message: safeErrorMsg,
          duration_ms: prospectDurationMs,
          metadata: {
            searchStatus: prospectResult.status,
            resultsReturned: 0,
            httpStatus: prospectResult.httpStatus ?? null,
            requestId: prospectResult.requestId ?? null,
            discovery_mode: 'company_first_discovery',
            capability: 'contact_prospecting',
            hito: '17B.4U',
          },
        });
      }

      const prospectErrorCostComponent = await computeLushaCreditCostComponent(
        'lusha_contact_prospecting',
        prospectResult.prospectingCreditsCharged ?? null,
        'prospecting_and_enrich_treated_as_fungible',
      );
      const prospectErrorCostFields = buildLushaRunCostSummaryFields([prospectErrorCostComponent]);

      // Routing observation (17B.4X.7C.4C): a real Lusha call failed
      // technically — observe-only, never triggers an automatic fallback.
      const prospectErrorRoutingObservation = buildRoutingObservation({
        actualProvider: 'lusha',
        attemptOrder: run.attempt_order ?? 1,
        providerCallAttempted: true,
        technicalOutcome: 'technical_failure',
        reviewableCandidateCount: 0,
        evaluatedAt: new Date().toISOString(),
        evidence: {
          runStatus: 'failed',
          insertedCandidatesCount: 0,
          duplicatesSkippedCount: 0,
          providerErrorPresent: true,
        },
      });

      await admin
        .from('contact_enrichment_runs')
        .update({
          status: 'failed',
          providers_used: ['lusha'],
          estimated_cost_usd: prospectErrorCostFields.known_cost_subtotal_usd,
          ...(prospectErrorRoutingObservation ? prospectErrorRoutingObservation.runColumns : {}),
          summary: {
            provider: 'lusha',
            search_status: prospectResult.status,
            error_stage: 'prospecting',
            operation: 'contact_prospecting',
            discovery_mode: 'company_first_discovery',
            http_status: prospectResult.httpStatus ?? null,
            request_id: prospectResult.requestId ?? null,
            error_message: (prospectResult.errorMessage ?? '').slice(0, 300) || null,
            raw_results: 0,
            candidates_created: 0,
            totalCandidates: 0,
            search_identity: searchIdentitySummary,
            ...prospectErrorCostFields,
            ...(prospectErrorRoutingObservation
              ? { routing_observation: prospectErrorRoutingObservation.summaryBlock }
              : {}),
            hito: '17B.4W',
          },
        })
        .eq('id', runId);

      if (agentRunId) {
        await updateAgentRun(agentRunId, {
          status: 'failed',
          finished_at: new Date().toISOString(),
          error_message: `Lusha prospecting failed: ${prospectResult.status}`,
          metadata: {
            provider: 'lusha',
            stage: 'contact_prospecting',
            contact_enrichment_run_id: runId,
            search_status: prospectResult.status,
            http_status: prospectResult.httpStatus ?? null,
            discovery_mode: 'company_first_discovery',
            hito: '17B.4W',
          },
        });
      }

      await logProviderUsage({
        agent_run_id: agentRunId,
        agent_run_step_id: prospectStep?.id,
        provider_key: 'lusha',
        operation_key: 'lusha_contact_prospecting',
        credits_used: prospectResult.prospectingCreditsCharged ?? undefined,
        results_returned: 0,
        estimated_cost_usd: prospectErrorCostComponent.estimatedCostUsd,
        real_cost_usd: prospectErrorCostComponent.realCostUsd,
        status: 'error',
        triggered_by: triggeredBy,
        error_code: prospectResult.status,
        error_message: (prospectResult.errorMessage ?? '').slice(0, 300) || undefined,
        duration_ms: prospectDurationMs,
        metadata: {
          endpoint_family: 'v3_contacts_prospecting',
          discovery_mode: 'company_first_discovery',
          capability: 'contact_prospecting',
          http_status: prospectResult.httpStatus ?? null,
          request_id: prospectResult.requestId ?? null,
          cost: prospectErrorCostComponent.costTrace,
          hito: '17B.4W',
        },
      });

      return {
        ok: false,
        status: 'provider_error',
        runId,
        candidatesCreated: 0,
        duplicatesSkipped: 0,
        rawResultsCount: 0,
        creditsUsed: null,
        message: `Lusha prospecting failed: ${prospectResult.status} — ${prospectResult.errorMessage ?? ''}`,
      };
    }

    // Path B — no results
    if (prospectResult.contacts.length === 0) {
      if (prospectStep) {
        await finishAgentRunStep(prospectStep.id, {
          status: 'success',
          results_returned: 0,
          duration_ms: prospectDurationMs,
          metadata: {
            searchStatus: prospectResult.status,
            resultsReturned: 0,
            discovery_mode: 'company_first_discovery',
            hito: '17B.4W',
          },
        });
      }

      const noResultsCostComponent = await computeLushaCreditCostComponent(
        'lusha_contact_prospecting',
        prospectResult.prospectingCreditsCharged ?? null,
        'prospecting_and_enrich_treated_as_fungible',
      );
      const noResultsCostFields = buildLushaRunCostSummaryFields([noResultsCostComponent]);

      // 17B.4X.5C — G7: a real zero-result prospecting call must still leave
      // a provider_usage_logs audit row. Reuses noResultsCostComponent as-is
      // (no second pricing lookup) so the usage row and run cost truth below
      // derive from the same pricing snapshot.
      await logProviderUsage(
        buildLushaZeroResultProspectingUsageLogInput({
          agentRunId,
          agentRunStepId: prospectStep?.id,
          triggeredBy,
          prospectingCreditsCharged: prospectResult.prospectingCreditsCharged,
          searchStatus: prospectResult.status,
          requestId: prospectResult.requestId ?? null,
          durationMs: prospectDurationMs,
          costComponent: noResultsCostComponent,
        }),
      );

      // Routing observation (17B.4X.7C.4C): Lusha responded successfully with
      // zero prospecting results — zero_reviewable_candidates signal.
      const prospectZeroRoutingObservation = buildRoutingObservation({
        actualProvider: 'lusha',
        attemptOrder: run.attempt_order ?? 1,
        providerCallAttempted: true,
        technicalOutcome: 'technical_success',
        reviewableCandidateCount: 0,
        evaluatedAt: new Date().toISOString(),
        evidence: {
          runStatus: 'completed',
          insertedCandidatesCount: 0,
          duplicatesSkippedCount: 0,
          providerErrorPresent: false,
        },
      });

      await admin
        .from('contact_enrichment_runs')
        .update({
          status: 'ready_for_review',
          providers_used: ['lusha'],
          estimated_cost_usd: noResultsCostFields.known_cost_subtotal_usd,
          ...(prospectZeroRoutingObservation ? prospectZeroRoutingObservation.runColumns : {}),
          summary: {
            totalCandidates: 0,
            candidates_created: 0,
            raw_results: rawProspectCount,
            search_status: prospectResult.status,
            discovery_mode: 'company_first_discovery',
            search_identity: searchIdentitySummary,
            ...noResultsCostFields,
            ...(prospectZeroRoutingObservation
              ? { routing_observation: prospectZeroRoutingObservation.summaryBlock }
              : {}),
            hito: '17B.4W',
          },
        })
        .eq('id', runId);

      if (agentRunId) {
        await updateAgentRun(agentRunId, {
          status: 'completed',
          finished_at: new Date().toISOString(),
          results_generated: 0,
        });
      }

      return {
        ok: true,
        status: 'no_reviewable_candidate',
        runId,
        candidatesCreated: 0,
        duplicatesSkipped: 0,
        rawResultsCount: rawProspectCount,
        creditsUsed: prospectResult.prospectingCreditsCharged ?? null,
        message: `Lusha prospecting returned no results: ${prospectResult.status}`,
      };
    }

    // Path C — results: filter → enrich → candidates
    if (prospectStep) {
      await finishAgentRunStep(prospectStep.id, {
        status: 'success',
        results_returned: rawProspectCount,
        duration_ms: prospectDurationMs,
        metadata: {
          searchStatus: prospectResult.status,
          resultsReturned: rawProspectCount,
          totalAvailable: prospectResult.totalAvailable ?? null,
          discovery_mode: 'company_first_discovery',
          hito: '17B.4W',
        },
      });
    }

    // 1–2. Propuesta 01-12 — el perfil (cargo, área y rango; sin red ni costo) corre sobre
    //      TODAS las personas, y el dominio decide adónde van (ver lusha-prospecting-partition):
    //      dominio de la empresa → revisión; otro dominio → «Posibles contactos con otros
    //      dominios» (sin revelar); pedido B por LinkedIn con dominio desconocido → revisión con
    //      `possible_related_domain`. Pass dummy quality signals so classifyContactRelevance
    //      evaluates role only.
    const partition = partitionLushaProspectingContacts({
      contacts: prospectResult.contacts,
      domains: companyDomains,
      viaLinkedin,
      isRoleRelevant: (c) =>
        classifyContactRelevance({
          fullName: c.name ?? 'A B',
          title: c.jobTitle,
          email: 'pending@enrich.lusha',
        }).matchedCategory !== null,
    });
    const possibleRelatedDomainIds = new Set(
      partition.forReview.filter((item) => item.possibleRelatedDomain).map((item) => item.contact.contactId),
    );
    const roleRelevant = partition.forReview.map((item) => item.contact);
    const fqdnConsistentCount = partition.counts.domain_consistent;

    // 3. Pre-enrich dedup by LinkedIn (when available from prospecting response)
    const seenLinkedins = new Set<string>(
      snapshotLinkedinUrls.map((u) => linkedinKey(u)).filter(Boolean) as string[],
    );
    const preDeduped = roleRelevant.filter((c) => {
      if (!c.linkedinUrl) return true;
      const k = linkedinKey(c.linkedinUrl);
      if (!k) return true;
      if (seenLinkedins.has(k)) return false;
      seenLinkedins.add(k);
      return true;
    });

    // 3b. PRE-PAID PROVIDER-NATIVE NOVELTY GATE
    //     (AGENT2A-PROVIDER-NOVELTY-AND-REUSE-GATE-1)
    //
    //     Punto exacto: después de Prospecting/Search y sus filtros locales,
    //     ANTES de cualquier /v3/contacts/enrich. Se descartan los contactId
    //     que SellUp ya vio para la MISMA empresa vía el MISMO proveedor
    //     (Lusha), en una sola lectura batch acotada por los contactId de esta
    //     respuesta — nunca una consulta por contacto.
    //
    //     LO QUE ESTO AHORRA:  la llamada PAGADA /v3/contacts/enrich sobre una
    //     identidad ya conocida (y el candidato duplicado que crearía).
    //     LO QUE **NO** RESUELVE: el costo de Prospecting/Search. Lusha no
    //     ofrece un parámetro para excluir contactIds conocidos, así que la
    //     llamada de descubrimiento ya se hizo — y pudo cobrarse — antes de
    //     llegar aquí. Este hito NO elimina el costo repetido de descubrimiento
    //     en Lusha; la reutilización directa del contactId almacenado y el
    //     Prospecting dimensionado al déficit son hitos posteriores.
    //
    //     Nunca cruza identidades entre proveedores: la lectura filtra por
    //     source='lusha', así que un Apollo person_id no puede suprimir un
    //     enrich de Lusha. Falla ABIERTO si no hay scope determinista de
    //     empresa, no hay contactIds, o la lectura falla.
    const lushaNoveltyGate = await applyProviderNativeNoveltyGate({
      provider: 'lusha',
      items: preDeduped,
      getNativeId: (c) => c.contactId,
      company: noveltyCompanyKeys,
      excludeRunId: runId,
      loadKnownIdentities: loadKnownProviderIdentities,
    });
    const novelForEnrich = lushaNoveltyGate.novel;
    const lushaNovelty = lushaNoveltyGate.observability;

    // 4. Limit before enrich (solo identidades NOVEDOSAS)
    //    AGENT2A-COVERAGE-DECISION-MAKERS-1 — antes de cortar se ordena por
    //    seniority (jobTitle.seniority, con el título de respaldo) para que el
    //    tope de enrich pagado vaya primero a C-level, VP y directores. Solo
    //    reordena: el conjunto sigue derivando del resultado del novelty gate.
    //    Propuesta 01-12 — y los del país de la cuenta primero (orden estable: dentro de cada
    //    grupo se conserva el orden por seniority). El país ORDENA, no filtra.
    const selectedForEnrich = rankByAccountCountry(
      rankContactsBySeniority(
        novelForEnrich,
        (c) => c.seniority,
        (c) => c.jobTitle,
      ),
      searchIdentity.countryCode,
      (c) => c.country ?? null,
    ).slice(0, maxCandidates);

    let prospectCandidatesCreated = 0;
    let prospectDuplicatesSkipped = 0;
    let prospectTotalCredits: number | null = null;

    // Accumulate prospecting call credits (charged at prospecting stage, not per enrich).
    if (prospectResult.prospectingCreditsCharged !== null && prospectResult.prospectingCreditsCharged !== undefined) {
      prospectTotalCredits = (prospectTotalCredits ?? 0) + prospectResult.prospectingCreditsCharged;
    }

    const enrichStep = agentRunId
      ? await createAgentRunStep({
          agent_run_id: agentRunId,
          step_key: 'lusha_contact_enrich_batch',
          step_name: 'Lusha Contact Enrich V3 batch (prospecting)',
          metadata: {
            candidatesToEnrich: selectedForEnrich.length,
            reveal: ['emails'],
            phone_reveal_enabled: false,
            discovery_mode: 'company_first_discovery',
            prospecting_credits: prospectResult.prospectingCreditsCharged ?? null,
            provider_identity_novelty: lushaNovelty,
            hito: '17B.4W',
          },
        })
      : null;

    let recoveredCandidatesCount = 0;
    let enrichSkippedByRecovery = 0;
    // Pedido B: personas cuyo correo revelado es de OTRA empresa ⇒ «otros dominios», no revisión.
    let linkedinEmailOtherCompanySaved = 0;

    for (const candidate of selectedForEnrich) {
      // 6.6 — ¿la misma persona fue descartada en OTRA empresa? Se recupera lo que ya tenía y,
      // si su correo es de ESTA empresa (dominio exacto), no se vuelve a pagar el revelado.
      const previous = await findDiscardedElsewhere({
        accountId: run.account_id ?? null,
        lushaContactId: candidate.contactId,
        linkedinUrl: candidate.linkedinUrl ?? null,
      }).catch(() => null);
      const reuseEmail = !!previous && emailBelongsToCompany(previous.email, companyDomains);

      // Skip enrich if provider signals email is not revealable for this person.
      // canRevealEmail=true when canReveal includes field="emails" (credits=0 is still eligible).
      if (!reuseEmail && !candidate.canRevealEmail && !candidate.hasWorkEmail) {
        prospectDuplicatesSkipped += 1;
        continue;
      }

      let contact: {
        id?: string | null;
        firstName?: string | null;
        lastName?: string | null;
        fullName?: string | null;
        linkedinUrl?: string | null;
        emailType?: string | null;
        emailDomain?: string | null;
      };
      let actualEmail: string | null;
      let emailDomain: string | null;
      let stepCredits: number | null = null;
      if (reuseEmail && previous) {
        enrichSkippedByRecovery += 1;
        actualEmail = previous.email ?? null;
        emailDomain = normalizeDomain((previous.email ?? '').split('@').pop() ?? null);
        contact = { id: candidate.contactId, linkedinUrl: previous.linkedin_url ?? null, emailDomain };
      } else {
        const enrichResult = await enrichLushaContactsV3({
          apiKey,
          timeoutMs,
          contacts: [{ id: candidate.contactId }],
          reveal: ['emails'],
        });

        if (!enrichResult.ok || !enrichResult.sanitizedResults?.length) continue;

        const enriched = enrichResult.sanitizedResults[0];
        contact = enriched;
        const contactWithEmail = enriched as typeof enriched & { internalEmail?: string | null };
        actualEmail = contactWithEmail.internalEmail ?? null;
        emailDomain = enriched.emailDomain ?? null;

        const { creditsCharged: billingCredits } = extractLushaBilling(
          (enrichResult as unknown as Record<string, unknown>)['billing'],
        );
        stepCredits = enrichResult.creditsCharged ?? billingCredits ?? null;
        if (stepCredits !== null) {
          prospectTotalCredits = (prospectTotalCredits ?? 0) + stepCredits;
        }
      }

      const lushaRawName = candidate.name ?? null;
      const normalizedName = normalizeLushaPersonName(lushaRawName);
      if (!normalizedName) continue;

      // 17B.4W.6 — Person identity evidence (observabilidad, NO bloqueante).
      // Compara la identidad de prospecting usada para pedir el enrich contra
      // la identidad devuelta por ESTA iteración de enrich. No cambia si el
      // candidato se crea, ni la precedencia de email/LinkedIn.
      const enrichFullName =
        [contact.firstName, contact.lastName].filter(Boolean).join(' ').trim() ||
        contact.fullName ||
        null;
      const personIdentityEvidence = buildLushaPersonIdentityEvidence({
        prospectContactId: candidate.contactId,
        prospectFullName: lushaRawName,
        prospectLinkedinUrl: candidate.linkedinUrl ?? null,
        enrichContactId: contact.id ?? null,
        enrichFullName,
        enrichLinkedinUrl: contact.linkedinUrl ?? null,
      });

      const candidateLinkedinUrl = candidate.linkedinUrl ?? contact.linkedinUrl ?? null;
      const linkedinSource = candidate.linkedinUrl
        ? 'lusha_prospecting'
        : contact.linkedinUrl
          ? 'lusha_enrich'
          : null;

      const isDuplicate = await checkExactDuplicate(
        admin,
        run.account_id,
        actualEmail,
        candidateLinkedinUrl,
        snapshotEmails,
        snapshotLinkedinUrls,
      );
      if (isDuplicate) {
        prospectDuplicatesSkipped += 1;
        continue;
      }

      // Post-enrich company consistency via email domain — contra TODOS los dominios.
      // Pedido B (LinkedIn): un correo de otro dominio no descarta; queda con la señal.
      const isPossibleRelatedDomain = possibleRelatedDomainIds.has(candidate.contactId);
      const emailConsistency = emailDomainConsistency(emailDomain, companyDomains);
      if (emailConsistency.status === 'mismatch' && !isPossibleRelatedDomain) {
        prospectDuplicatesSkipped += 1;
        continue;
      }
      const consistencySignals = isPossibleRelatedDomain
        ? [...emailConsistency.signals, POSSIBLE_RELATED_DOMAIN_SIGNAL]
        : emailConsistency.signals;
      // Pedido B (QA 02-12): correo de otra empresa (ni de la ficha ni del dominio que Lusha le
      // asocia) ⇒ «Posibles contactos con otros dominios» con el correo ya revelado.
      const emailFromOtherCompany =
        isPossibleRelatedDomain &&
        isLinkedinFallbackEmailFromOtherCompany({
          emailDomain,
          companyDomains,
          lushaPersonDomain: candidate.fqdn,
        });
      const otherCompanyEmailDomain = emailFromOtherCompany ? normalizeDomain(emailDomain) : null;

      // 6.6 — combinar con el descartado en otra empresa (manda lo más reciente).
      const merged = previous
        ? mergeRecoveredCandidate({
            fresh: {
              title: candidate.jobTitle ?? null,
              department: candidate.department ?? null,
              seniority: candidate.seniority ?? null,
              linkedin_url: candidateLinkedinUrl,
              email: actualEmail,
              source_contact_id: candidate.contactId,
            },
            previous,
            domains: companyDomains,
          })
        : null;
      if (merged) recoveredCandidatesCount += 1;

      const enrichmentMetadata: Record<string, unknown> = {
        provider: 'lusha',
        lusha_contact_id: candidate.contactId,
        source_endpoint: 'v3_contacts_prospecting',
        discovery_mode: 'company_first_discovery',
        capability: 'contact_prospecting',
        endpoint_family: 'v3_contacts_prospecting',
        reveal: ['emails'],
        email_type: contact.emailType ?? null,
        email_domain: emailDomain,
        phone_reveal_enabled: false,
        phone_policy: 'disabled_in_v1_explicit_future_action_required',
        lusha_full_name: lushaRawName,
        normalized_full_name: normalizedName,
        name_source: 'lusha_prospecting_normalized',
        name_normalization_hito: '17B.4W',
        prospecting_job_title: candidate.jobTitle,
        prospecting_fqdn: candidate.fqdn,
        prospecting_department: candidate.department ?? null,
        prospecting_seniority: candidate.seniority ?? null,
        can_reveal_email: candidate.canRevealEmail,
        input_linkedin_url: candidate.linkedinUrl ?? null,
        lusha_linkedin_url: contact.linkedinUrl ?? null,
        linkedin_source: linkedinSource,
        company_consistency: {
          status: emailConsistency.status,
          signals: consistencySignals,
          expected_domain: companyDomain,
          expected_domains: companyDomains,
          email_domain: emailDomain,
          fqdn: candidate.fqdn,
          context_source: companyResolutionSource,
        },
        ...(isPossibleRelatedDomain
          ? {
              possible_related_domain: {
                signal: POSSIBLE_RELATED_DOMAIN_SIGNAL,
                domain: normalizeDomain(candidate.fqdn) ?? emailDomain,
                lusha_company_name: candidate.companyName ?? null,
                reason: `Encontrado por la página de LinkedIn de la empresa; dominio ${normalizeDomain(candidate.fqdn) ?? emailDomain ?? 'desconocido'} no está en la ficha`,
                found_via: 'lusha_linkedin_company_url',
              },
            }
          : {}),
        ...(emailFromOtherCompany
          ? {
              other_domain: {
                domain: otherCompanyEmailDomain,
                lusha_company_name: null,
                linkedin_company_name: candidate.companyName ?? null,
                signal: POSSIBLE_RELATED_DOMAIN_SIGNAL,
                reason: 'linkedin_fallback_email_other_company',
                found_via: 'lusha_linkedin_company_url',
                found_at: new Date().toISOString(),
                email_search: { status: 'found', at: new Date().toISOString() },
              },
            }
          : {}),
        ...(previous && merged
          ? {
              recovered_from: recoveredFromMetadata(previous, merged, new Date().toISOString()),
              secondary_emails: merged.secondary_emails,
              ...(reuseEmail ? { email_reused_from_previous: true } : {}),
            }
          : {}),
        company_resolution_source: companyResolutionSource,
        is_hubspot_only: isHubSpotOnly,
        // Person identity consistency evidence (17B.4W.6). Observabilidad
        // determinista — sin heurística de email, sin fuzzy, sin IA.
        person_identity: personIdentityEvidence,
        billing: { credits_charged: stepCredits, credits_source: reuseEmail ? 'recovered_no_charge' : 'billing' },
        hito: '17B.4W',
      };

      const { error: insertError } = await admin
        .from('contact_enrichment_candidates')
        .insert({
          enrichment_run_id: runId,
          first_name: null,
          last_name: null,
          full_name: normalizedName,
          title: merged?.title ?? candidate.jobTitle ?? null,
          seniority: merged?.seniority ?? candidate.seniority ?? null,
          department: merged?.department ?? candidate.department ?? null,
          country: run.company_country_code ?? null,
          linkedin_url: merged?.linkedin_url ?? candidateLinkedinUrl,
          email: merged ? merged.email : actualEmail,
          phone: merged?.phone ?? null,
          ...(merged?.apollo_person_id ? { apollo_person_id: merged.apollo_person_id } : {}),
          source: 'lusha' as const,
          source_contact_id: candidate.contactId,
          confidence: 0.9,
          status: emailFromOtherCompany ? ('other_domain_pending' as const) : ('pending_review' as const),
          duplicate_status: 'no_match',
          enrichment_metadata: enrichmentMetadata,
        });

      if (!insertError) {
        if (emailFromOtherCompany) linkedinEmailOtherCompanySaved += 1;
        else prospectCandidatesCreated += 1;
      }
    }

    // 6. Propuesta 01-12 — «Posibles contactos con otros dominios». Lusha ya los trajo y la
    //    búsqueda ya se pagó: los que cumplen el perfil se guardan SIN revelar (costo 0) con el
    //    estado `other_domain_pending`, que NO sale en «Por revisar». Antes se revisa si en ESTA
    //    empresa ya se vieron (incluidos los descartados: 6.5) para no volver a mostrarlos.
    const otherDomain = await saveLushaOtherDomainCandidates({
      admin,
      runId,
      accountId: run.account_id ?? null,
      countryCode: run.company_country_code ?? null,
      contacts: partition.otherDomain,
      companyDomains,
      seenLinkedins,
      snapshotEmails,
      snapshotLinkedinUrls,
      noveltyCompanyKeys,
      loadKnownProviderIdentities,
      findDiscardedElsewhere,
      companyResolutionSource,
      prospectingStepId: prospectStep?.id ?? null,
    });
    recoveredCandidatesCount += otherDomain.recovered;

    // Cost truth (17B.4X.5). prospectTotalCredits already aggregates the
    // prospecting call's credits plus every per-contact enrich call's
    // credits under the single lusha_contact_prospecting usage row —
    // mirrors the existing aggregation unit, does not re-shape it.
    const prospectSuccessCostComponent = await computeLushaCreditCostComponent(
      'lusha_contact_prospecting',
      prospectTotalCredits,
      'prospecting_and_enrich_treated_as_fungible',
    );
    const prospectSuccessCostFields = buildLushaRunCostSummaryFields([prospectSuccessCostComponent]);

    await logProviderUsage({
      agent_run_id: agentRunId,
      agent_run_step_id: enrichStep?.id,
      provider_key: 'lusha',
      operation_key: 'lusha_contact_prospecting',
      credits_used: prospectTotalCredits ?? undefined,
      results_returned: prospectCandidatesCreated,
      estimated_cost_usd: prospectSuccessCostComponent.estimatedCostUsd,
      real_cost_usd: prospectSuccessCostComponent.realCostUsd,
      // Technical provider outcome, not business outcome (17B.4X.5F — G8).
      // The provider call already succeeded by this point (Path A above
      // handles technical failure); prospectCandidatesCreated is a downstream
      // dedup/filter result and must never drive provider_usage_logs.status.
      status: 'success',
      triggered_by: triggeredBy,
      metadata: {
        endpoint_family: 'v3_contacts_prospecting',
        discovery_mode: 'company_first_discovery',
        capability: 'contact_prospecting',
        reveal: ['emails'],
        phone_reveal_enabled: false,
        raw_results: rawProspectCount,
        fqdn_consistent: fqdnConsistentCount,
        role_relevant: roleRelevant.length,
        selected_for_enrich: selectedForEnrich.length,
        candidates_created: prospectCandidatesCreated,
        duplicates_skipped: prospectDuplicatesSkipped,
        // Propuesta 01-12 — para medir después del cambio (sólo dominios, sin datos personales).
        domains_sent_count: companyDomains.length,
        via_linkedin_company_url: viaLinkedin,
        linkedin_fallback_ran: linkedinFallbackRan,
        possible_related_domain_count: possibleRelatedDomainIds.size,
        discarded_by_domain_domains: partition.discardedDomains,
        discarded_by_role: partition.counts.discarded_by_role,
        other_domain_role_relevant: partition.counts.other_domain_role_relevant,
        other_domain_saved: otherDomain.saved + linkedinEmailOtherCompanySaved,
        linkedin_email_other_company_saved: linkedinEmailOtherCompanySaved,
        other_domain_already_seen_in_account: otherDomain.alreadySeen,
        recovered_from_other_account: recoveredCandidatesCount,
        enrich_skipped_by_recovery: enrichSkippedByRecovery,
        // Novelty gate pre-pago: contadores adjuntos a la fila de uso de la
        // llamada REAL de prospecting. No se crea ninguna fila extra por los
        // skips — no hubo llamada de red al proveedor que registrar.
        provider_identity_novelty: lushaNovelty,
        cost: prospectSuccessCostComponent.costTrace,
        hito: '17B.4W',
      },
    });

    if (enrichStep) {
      await finishAgentRunStep(enrichStep.id, {
        status: 'success',
        results_returned: prospectCandidatesCreated,
        metadata: {
          candidates_created: prospectCandidatesCreated,
          duplicates_skipped: prospectDuplicatesSkipped,
          credits_used: prospectTotalCredits,
          discovery_mode: 'company_first_discovery',
          skipped_known_provider_identity_count:
            lushaNovelty.skipped_known_provider_identity_count,
          known_provider_identity_ids_count: lushaNovelty.known_provider_identity_ids_count,
          novel_provider_identity_count: lushaNovelty.novel_provider_identity_count,
          hito: '17B.4W',
        },
      });
    }

    // Routing observation (17B.4X.7C.4C): reviewableCandidateCount mirrors
    // what a human can actually review — inserted pending_review candidates,
    // whether zero because of no results, low relevance, or duplicates.
    const prospectSuccessRoutingObservation = buildRoutingObservation({
      actualProvider: 'lusha',
      attemptOrder: run.attempt_order ?? 1,
      providerCallAttempted: true,
      technicalOutcome: 'technical_success',
      reviewableCandidateCount: prospectCandidatesCreated,
      evaluatedAt: new Date().toISOString(),
      evidence: {
        runStatus: 'ready_for_review',
        insertedCandidatesCount: prospectCandidatesCreated,
        duplicatesSkippedCount: prospectDuplicatesSkipped,
        providerErrorPresent: false,
      },
    });

    await admin
      .from('contact_enrichment_runs')
      .update({
        status: 'ready_for_review',
        providers_used: ['lusha'],
        estimated_cost_usd: prospectSuccessCostFields.known_cost_subtotal_usd,
        ...(prospectSuccessRoutingObservation ? prospectSuccessRoutingObservation.runColumns : {}),
        summary: {
          totalCandidates: prospectCandidatesCreated,
          candidates_created: prospectCandidatesCreated,
          duplicates_skipped: prospectDuplicatesSkipped,
          raw_results: rawProspectCount,
          credits_used: prospectTotalCredits,
          discovery_mode: 'company_first_discovery',
          provider_identity_novelty: lushaNovelty,
          search_identity: searchIdentitySummary,
          other_domain_candidates: otherDomain.saved + linkedinEmailOtherCompanySaved,
          recovered_from_other_account: recoveredCandidatesCount,
          ...prospectSuccessCostFields,
          ...(prospectSuccessRoutingObservation
            ? { routing_observation: prospectSuccessRoutingObservation.summaryBlock }
            : {}),
          hito: '17B.4W',
        },
      })
      .eq('id', runId);

    if (agentRunId) {
      await updateAgentRun(agentRunId, {
        status: 'completed',
        finished_at: new Date().toISOString(),
        results_generated: prospectCandidatesCreated,
      });
    }

    return {
      ok: prospectCandidatesCreated > 0,
      status: prospectCandidatesCreated > 0 ? 'success' : 'no_reviewable_candidate',
      runId,
      candidatesCreated: prospectCandidatesCreated,
      duplicatesSkipped: prospectDuplicatesSkipped,
      rawResultsCount: rawProspectCount,
      creditsUsed: prospectTotalCredits,
      message: `Lusha prospecting: ${prospectCandidatesCreated} candidate(s) created, ${prospectDuplicatesSkipped} filtered/skipped.`,
    };
  }

  if (discoveryMode === 'invalid_search_context') {
    await admin
      .from('contact_enrichment_runs')
      .update({
        status: 'failed',
        providers_used: ['lusha'],
        estimated_cost_usd: 0,
        summary: {
          error: 'invalid_search_context',
          discovery_mode: discoveryMode,
          ...noProviderCallAttemptedCostSummaryFields(),
          hito: '17B.4V',
        },
      })
      .eq('id', runId);

    if (agentRunId) {
      await updateAgentRun(agentRunId, {
        status: 'failed',
        finished_at: new Date().toISOString(),
        error_message: 'Invalid search context: no person identifier and no company identity.',
        metadata: {
          provider: 'lusha',
          discovery_mode: discoveryMode,
          hito: '17B.4V',
        },
      });
    }

    return {
      ok: false,
      status: 'not_implemented',
      runId,
      candidatesCreated: 0,
      duplicatesSkipped: 0,
      rawResultsCount: 0,
      creditsUsed: null,
      message: 'Invalid search context: neither person identifier nor company identity is available.',
    };
  }

  // 8. Search Lusha for contacts at this company
  const searchStep = agentRunId
    ? await createAgentRunStep({
        agent_run_id: agentRunId,
        step_key: 'lusha_contact_search',
        step_name: 'Lusha Contact Search V3 (company)',
        provider_key: 'lusha',
        metadata: {
          companyName,
          companyDomain,
          hito: '17B.4K',
        },
      })
    : null;

  const searchStart = Date.now();
  const searchResult = await searchLushaContactsV3({
    apiKey,
    timeoutMs,
    contacts: [
      {
        ...(companyName ? { companyName } : {}),
        ...(companyDomain ? { companyDomain } : {}),
      },
    ],
  });
  const searchDurationMs = Date.now() - searchStart;

  const rawResultsCount = searchResult.resultsReturned ?? 0;

  // LUSHA-BILLING-1 — la búsqueda que Lusha respondió bien (con o sin resultados) cobra
  // créditos y hasta ahora no dejaba fila de gasto: solo la dejaba el error. Sin esta fila
  // esos créditos no restaban del cupo de quien lanzó la búsqueda. El USD sigue
  // desconocido a propósito (contrato 17B.4X.4A): solo se registran los créditos.
  if (searchResult.ok) {
    const searchCostComponent = lushaSearchUnknownCostComponent();
    await logProviderUsage({
      agent_run_id: agentRunId,
      agent_run_step_id: searchStep?.id,
      provider_key: 'lusha',
      operation_key: 'lusha_contact_search',
      ...(typeof searchResult.creditsCharged === 'number'
        ? { credits_used: searchResult.creditsCharged }
        : {}),
      results_returned: rawResultsCount,
      estimated_cost_usd: searchCostComponent.estimatedCostUsd,
      real_cost_usd: searchCostComponent.realCostUsd,
      status: 'success',
      triggered_by: triggeredBy,
      duration_ms: searchDurationMs,
      metadata: {
        endpoint: 'contacts_search',
        request_id: searchResult.requestId ?? null,
        search_status: searchResult.status,
        not_found_count: searchResult.notFoundCount ?? 0,
        low_balance: searchResult.lowBalance === true,
        billing_shape: searchResult.billingShape ?? null,
        cost: searchCostComponent.costTrace,
        hito: 'LUSHA-BILLING-1',
      },
    });
  }

  // Path A — provider error: real failure, not a no-results case.
  // Must terminate with failed status; must NOT continue to candidate flow.
  if (!searchResult.ok) {
    const safeErrorMsg = `${searchResult.status}: ${searchResult.errorMessage ?? ''}`.slice(0, 500).trim();

    if (searchStep) {
      await finishAgentRunStep(searchStep.id, {
        status: 'error',
        results_returned: 0,
        error_message: safeErrorMsg,
        duration_ms: searchDurationMs,
        metadata: {
          searchStatus: searchResult.status,
          resultsReturned: 0,
          httpStatus: searchResult.httpStatus ?? null,
          requestId: searchResult.requestId ?? null,
          hito: '17B.4U',
        },
      });
    }

    // Search has no authorized pricing mapping (17B.4X.4A contract) —
    // always unknown, regardless of provider status or credits.
    const searchErrorCostComponent = lushaSearchUnknownCostComponent();
    const searchErrorCostFields = buildLushaRunCostSummaryFields([searchErrorCostComponent]);

    // Routing observation (17B.4X.7C.4C): real Lusha search call failed technically.
    const searchErrorRoutingObservation = buildRoutingObservation({
      actualProvider: 'lusha',
      attemptOrder: run.attempt_order ?? 1,
      providerCallAttempted: true,
      technicalOutcome: 'technical_failure',
      reviewableCandidateCount: 0,
      evaluatedAt: new Date().toISOString(),
      evidence: {
        runStatus: 'failed',
        insertedCandidatesCount: 0,
        duplicatesSkippedCount: 0,
        providerErrorPresent: true,
      },
    });

    await admin
      .from('contact_enrichment_runs')
      .update({
        status: 'failed',
        providers_used: ['lusha'],
        estimated_cost_usd: searchErrorCostFields.known_cost_subtotal_usd,
        ...(searchErrorRoutingObservation ? searchErrorRoutingObservation.runColumns : {}),
        summary: {
          provider: 'lusha',
          search_status: searchResult.status,
          error_stage: 'search',
          operation: 'contacts_search',
          http_status: searchResult.httpStatus ?? null,
          request_id: searchResult.requestId ?? null,
          error_message: (searchResult.errorMessage ?? '').slice(0, 300) || null,
          raw_results: 0,
          candidates_created: 0,
          totalCandidates: 0,
          ...searchErrorCostFields,
          ...(searchErrorRoutingObservation
            ? { routing_observation: searchErrorRoutingObservation.summaryBlock }
            : {}),
          hito: '17B.4U',
        },
      })
      .eq('id', runId);

    if (agentRunId) {
      await updateAgentRun(agentRunId, {
        status: 'failed',
        finished_at: new Date().toISOString(),
        error_message: `Lusha search failed: ${searchResult.status}`,
        metadata: {
          provider: 'lusha',
          stage: 'contact_search',
          contact_enrichment_run_id: runId,
          search_status: searchResult.status,
          http_status: searchResult.httpStatus ?? null,
          hito: '17B.4U',
        },
      });
    }

    await logProviderUsage({
      agent_run_id: agentRunId,
      agent_run_step_id: searchStep?.id,
      provider_key: 'lusha',
      operation_key: 'lusha_contact_search',
      credits_used: undefined,
      results_returned: 0,
      estimated_cost_usd: searchErrorCostComponent.estimatedCostUsd,
      real_cost_usd: searchErrorCostComponent.realCostUsd,
      status: 'error',
      triggered_by: triggeredBy,
      error_code: searchResult.status,
      error_message: (searchResult.errorMessage ?? '').slice(0, 300) || undefined,
      duration_ms: searchDurationMs,
      metadata: {
        endpoint: 'contacts_search',
        http_status: searchResult.httpStatus ?? null,
        request_id: searchResult.requestId ?? null,
        search_status: searchResult.status,
        cost: searchErrorCostComponent.costTrace,
        hito: '17B.4U',
      },
    });

    return {
      ok: false,
      status: 'provider_error',
      runId,
      candidatesCreated: 0,
      duplicatesSkipped: 0,
      rawResultsCount: 0,
      creditsUsed: null,
      message: `Lusha search failed: ${searchResult.status} — ${searchResult.errorMessage ?? ''}`,
    };
  }

  // Path B — provider responded OK but found no contacts (not an error).
  if (!searchResult.sanitizedResults?.length) {
    if (searchStep) {
      await finishAgentRunStep(searchStep.id, {
        status: 'success',
        results_returned: 0,
        duration_ms: searchDurationMs,
        metadata: {
          searchStatus: searchResult.status,
          resultsReturned: 0,
          hito: '17B.4K',
        },
      });
    }

    // Search has no authorized pricing mapping (17B.4X.4A contract) —
    // always unknown, even for a successful no-results response.
    const searchNoResultsCostFields = buildLushaRunCostSummaryFields([
      lushaSearchUnknownCostComponent(),
    ]);

    // Routing observation (17B.4X.7C.4C): Lusha search succeeded with zero results.
    const searchZeroRoutingObservation = buildRoutingObservation({
      actualProvider: 'lusha',
      attemptOrder: run.attempt_order ?? 1,
      providerCallAttempted: true,
      technicalOutcome: 'technical_success',
      reviewableCandidateCount: 0,
      evaluatedAt: new Date().toISOString(),
      evidence: {
        runStatus: 'completed',
        insertedCandidatesCount: 0,
        duplicatesSkippedCount: 0,
        providerErrorPresent: false,
      },
    });

    await admin
      .from('contact_enrichment_runs')
      .update({
        status: 'ready_for_review',
        providers_used: ['lusha'],
        estimated_cost_usd: searchNoResultsCostFields.known_cost_subtotal_usd,
        ...(searchZeroRoutingObservation ? searchZeroRoutingObservation.runColumns : {}),
        summary: {
          totalCandidates: 0,
          candidates_created: 0,
          raw_results: rawResultsCount,
          search_status: searchResult.status,
          ...searchNoResultsCostFields,
          ...(searchZeroRoutingObservation
            ? { routing_observation: searchZeroRoutingObservation.summaryBlock }
            : {}),
          hito: '17B.4K',
        },
      })
      .eq('id', runId);

    if (agentRunId) {
      await updateAgentRun(agentRunId, {
        status: 'completed',
        finished_at: new Date().toISOString(),
        results_generated: 0,
      });
    }

    return {
      ok: true,
      status: 'no_reviewable_candidate',
      runId,
      candidatesCreated: 0,
      duplicatesSkipped: 0,
      rawResultsCount,
      creditsUsed: null,
      message: `Lusha search returned no results: ${searchResult.status}`,
    };
  }

  // Path C — provider returned contacts; finish step as success and continue.
  if (searchStep) {
    await finishAgentRunStep(searchStep.id, {
      status: 'success',
      results_returned: rawResultsCount,
      duration_ms: searchDurationMs,
      metadata: {
        searchStatus: searchResult.status,
        resultsReturned: rawResultsCount,
        hito: '17B.4K',
      },
    });
  }

  // 8. Enrich up to maxCandidates results
  //
  //    NOTA DE ALCANCE: en el descubrimiento AUTOMÁTICO esta rama es
  //    inalcanzable hoy — resolveLushaDiscoveryMode se invoca arriba solo con
  //    companyName/companyDomain, así que resuelve a company_first_discovery o
  //    invalid_search_context y ambas retornan antes. Se aplica el mismo
  //    novelty gate pre-pago igualmente, para que la rama no quede como una vía
  //    sin protección si un futuro hito vuelve a habilitarla.
  const searchNoveltyGate = await applyProviderNativeNoveltyGate({
    provider: 'lusha',
    items: searchResult.sanitizedResults.filter((c) => c.id),
    getNativeId: (c) => c.id ?? null,
    company: noveltyCompanyKeys,
    excludeRunId: runId,
    loadKnownIdentities: loadKnownProviderIdentities,
  });
  const searchNovelty = searchNoveltyGate.observability;
  // AGENT2A-COVERAGE-DECISION-MAKERS-1 — mismo orden por seniority (aquí solo hay título).
  const candidates = rankContactsBySeniority(
    searchNoveltyGate.novel,
    () => null,
    (c) => c.title,
  ).slice(0, maxCandidates);
  let candidatesCreated = 0;
  let duplicatesSkipped = 0;
  let totalCreditsUsed: number | null = null;
  const enrichStep = agentRunId
    ? await createAgentRunStep({
        agent_run_id: agentRunId,
        step_key: 'lusha_contact_enrich_batch',
        step_name: 'Lusha Contact Enrich V3 batch (company)',
        metadata: {
          candidatesToEnrich: candidates.length,
          reveal: ['emails'],
          phone_reveal_enabled: false,
          provider_identity_novelty: searchNovelty,
          hito: '17B.4K',
        },
      })
    : null;

  for (const candidate of candidates) {
    if (!candidate.id) continue;

    const enrichResult = await enrichLushaContactsV3({
      apiKey,
      timeoutMs,
      contacts: [{ id: candidate.id }],
      reveal: ['emails'],
    });

    if (!enrichResult.ok || !enrichResult.sanitizedResults?.length) continue;

    const contact = enrichResult.sanitizedResults[0];
    const contactWithEmail = contact as typeof contact & { internalEmail?: string | null };
    const actualEmail = contactWithEmail.internalEmail ?? null;
    const emailDomain = contact.emailDomain ?? null;

    // Accumulate credits
    const { creditsCharged: billingCredits } = extractLushaBilling(
      (enrichResult as unknown as Record<string, unknown>)['billing'],
    );
    const stepCredits = enrichResult.creditsCharged ?? billingCredits ?? null;
    if (stepCredits !== null) {
      totalCreditsUsed = (totalCreditsUsed ?? 0) + stepCredits;
    }

    // Name normalization
    const lushaRawName =
      [contact.firstName, contact.lastName].filter(Boolean).join(' ').trim() ||
      contact.fullName || null;
    const normalizedName = normalizeLushaPersonName(lushaRawName);
    if (!normalizedName) continue;

    // LinkedIn priority: search result > enrich result
    const searchLinkedin = candidate.linkedinUrl ?? null;
    const enrichLinkedin = contact.linkedinUrl ?? null;
    const candidateLinkedinUrl = searchLinkedin || enrichLinkedin || null;
    const linkedinSource = searchLinkedin ? 'lusha_search' : enrichLinkedin ? 'lusha_enrich' : null;

    // Dedup check — pass snapshot for HubSpot-only dedup
    const isDuplicate = await checkExactDuplicate(
      admin,
      run.account_id,
      actualEmail,
      candidateLinkedinUrl,
      snapshotEmails,
      snapshotLinkedinUrls,
    );
    if (isDuplicate) {
      duplicatesSkipped += 1;
      continue;
    }

    const consistency = checkLushaCompanyConsistency(emailDomain, companyDomains);

    const enrichmentMetadata: Record<string, unknown> = {
      provider: 'lusha',
      lusha_id: candidate.id,
      source_endpoint: 'contacts_enrich',
      reveal: ['emails'],
      email_type: contact.emailType ?? null,
      email_domain: emailDomain,
      phone_reveal_enabled: false,
      phone_policy: 'disabled_in_v1_explicit_future_action_required',
      lusha_full_name: lushaRawName,
      normalized_full_name: normalizedName,
      name_source: 'lusha_enrich_normalized',
      name_normalization_status: 'normalized',
      name_normalization_hito: '17B.4K',
      input_linkedin_url: searchLinkedin,
      lusha_linkedin_url: enrichLinkedin,
      linkedin_source: linkedinSource,
      linkedin_conflict: searchLinkedin && enrichLinkedin
        ? linkedinKey(searchLinkedin) !== linkedinKey(enrichLinkedin)
        : false,
      company_consistency: {
        status: consistency.status,
        signals: consistency.signals,
        expected_domain: companyDomain,
        email_domain: emailDomain,
        context_source: companyResolutionSource,
      },
      company_resolution_source: companyResolutionSource,
      is_hubspot_only: isHubSpotOnly,
      billing: { credits_charged: stepCredits, credits_source: 'billing' },
      hito: '17B.4S',
    };

    const { error: insertError } = await admin
      .from('contact_enrichment_candidates')
      .insert({
        enrichment_run_id: runId,
        first_name: contact.firstName ?? null,
        last_name: contact.lastName ?? null,
        full_name: normalizedName,
        title: contact.title ?? null,
        seniority: null,
        department: null,
        country: run.company_country_code ?? null,
        linkedin_url: candidateLinkedinUrl,
        email: actualEmail,
        phone: null,
        source: 'lusha' as const,
        source_contact_id: candidate.id,
        confidence: 0.9,
        status: 'pending_review' as const,
        duplicate_status: 'no_match',
        enrichment_metadata: enrichmentMetadata,
      });

    if (!insertError) {
      candidatesCreated += 1;
    }
  }

  // 9. Log usage
  // Cost truth (17B.4X.5). The enrich batch is priced from totalCreditsUsed.
  // The preceding search step (Path A/B/C above) is never priced (17B.4X.4A
  // contract) — its unknown component is carried into the RUN-level truth
  // below so the run is never labeled 'estimated' while an unpriced search
  // stage happened, even though the enrich usage row itself can be
  // individually 'estimated'.
  const enrichBatchCostComponent = await computeLushaCreditCostComponent(
    'lusha_contact_enrich',
    totalCreditsUsed,
  );
  const runCostFields = buildLushaRunCostSummaryFields([
    lushaSearchUnknownCostComponent(),
    enrichBatchCostComponent,
  ]);

  await logProviderUsage({
    agent_run_id: agentRunId,
    agent_run_step_id: enrichStep?.id,
    provider_key: 'lusha',
    operation_key: 'lusha_contact_enrich',
    credits_used: totalCreditsUsed ?? undefined,
    results_returned: candidatesCreated,
    estimated_cost_usd: enrichBatchCostComponent.estimatedCostUsd,
    real_cost_usd: enrichBatchCostComponent.realCostUsd,
    // Technical provider outcome, not business outcome (17B.4X.5F — G8).
    // The enrich batch already completed technically by this point;
    // candidatesCreated is a downstream dedup/filter result and must never
    // drive provider_usage_logs.status.
    status: 'success',
    triggered_by: triggeredBy,
    metadata: {
      endpoint: 'contacts_enrich',
      reveal: ['emails'],
      phone_reveal_enabled: false,
      raw_results: rawResultsCount,
      candidates_created: candidatesCreated,
      duplicates_skipped: duplicatesSkipped,
      provider_identity_novelty: searchNovelty,
      cost: enrichBatchCostComponent.costTrace,
      hito: '17B.4K',
    },
  });

  if (enrichStep) {
    await finishAgentRunStep(enrichStep.id, {
      status: 'success',
      results_returned: candidatesCreated,
      metadata: {
        candidates_created: candidatesCreated,
        duplicates_skipped: duplicatesSkipped,
        credits_used: totalCreditsUsed,
        hito: '17B.4K',
      },
    });
  }

  // 10. Update run → ready_for_review
  // Routing observation (17B.4X.7C.4C): reviewableCandidateCount mirrors what
  // a human can actually review — inserted pending_review candidates.
  const directSearchSuccessRoutingObservation = buildRoutingObservation({
    actualProvider: 'lusha',
    attemptOrder: run.attempt_order ?? 1,
    providerCallAttempted: true,
    technicalOutcome: 'technical_success',
    reviewableCandidateCount: candidatesCreated,
    evaluatedAt: new Date().toISOString(),
    evidence: {
      runStatus: 'ready_for_review',
      insertedCandidatesCount: candidatesCreated,
      duplicatesSkippedCount: duplicatesSkipped,
      providerErrorPresent: false,
    },
  });

  await admin
    .from('contact_enrichment_runs')
    .update({
      status: 'ready_for_review',
      providers_used: ['lusha'],
      estimated_cost_usd: runCostFields.known_cost_subtotal_usd,
      ...(directSearchSuccessRoutingObservation ? directSearchSuccessRoutingObservation.runColumns : {}),
      summary: {
        totalCandidates: candidatesCreated,
        candidates_created: candidatesCreated,
        duplicates_skipped: duplicatesSkipped,
        raw_results: rawResultsCount,
        credits_used: totalCreditsUsed,
        provider_identity_novelty: searchNovelty,
        ...runCostFields,
        ...(directSearchSuccessRoutingObservation
          ? { routing_observation: directSearchSuccessRoutingObservation.summaryBlock }
          : {}),
        hito: '17B.4K',
      },
    })
    .eq('id', runId);

  // 11. Close agent_run as completed
  if (agentRunId) {
    await updateAgentRun(agentRunId, {
      status: 'completed',
      finished_at: new Date().toISOString(),
      results_generated: candidatesCreated,
    });
  }

  return {
    ok: candidatesCreated > 0,
    status: candidatesCreated > 0 ? 'success' : 'no_reviewable_candidate',
    runId,
    candidatesCreated,
    duplicatesSkipped,
    rawResultsCount,
    creditsUsed: totalCreditsUsed,
    message: `Lusha company run: ${candidatesCreated} candidate(s) created, ${duplicatesSkipped} duplicate(s) skipped.`,
  };
}

// ── «Posibles contactos con otros dominios» (propuesta 01-12, sección 6) ──────

/**
 * Guarda, SIN revelar (costo 0), a las personas de otro dominio que cumplen el perfil. No crea
 * duplicados en la MISMA empresa (contactos, candidatos ya vistos por ID de Lusha —incluidos
 * los descartados— o por LinkedIn). Si la persona fue descartada en OTRA empresa, se crea un
 * candidato nuevo con sus datos recuperados (6.6) y el descartado no se toca.
 */
async function saveLushaOtherDomainCandidates(input: {
  admin: SupabaseClient;
  runId: string;
  accountId: string | null;
  countryCode: string | null;
  contacts: readonly import('./lusha-types').LushaProspectingNormalizedContact[];
  companyDomains: readonly string[];
  seenLinkedins: Set<string>;
  snapshotEmails: string[];
  snapshotLinkedinUrls: string[];
  noveltyCompanyKeys: { accountId: string | null; hubspotCompanyId: string | null; companyDomain: string | null };
  loadKnownProviderIdentities: KnownProviderIdentityLoaderV1;
  findDiscardedElsewhere: (input: {
    accountId: string | null;
    lushaContactId?: string | null;
    linkedinUrl?: string | null;
  }) => Promise<PreviousDiscardedCandidate | null>;
  companyResolutionSource: string;
  prospectingStepId: string | null;
}): Promise<{ saved: number; alreadySeen: number; recovered: number }> {
  if (input.contacts.length === 0) return { saved: 0, alreadySeen: 0, recovered: 0 };
  // Ya vistos en ESTA empresa por el mismo proveedor (cualquier estado, incluido descartado).
  const gate = await applyProviderNativeNoveltyGate({
    provider: 'lusha',
    items: [...input.contacts],
    getNativeId: (c) => c.contactId,
    company: input.noveltyCompanyKeys,
    excludeRunId: input.runId,
    loadKnownIdentities: input.loadKnownProviderIdentities,
  });
  let alreadySeen = input.contacts.length - gate.novel.length;
  let saved = 0;
  let recovered = 0;
  for (const contact of gate.novel) {
    const normalizedName = normalizeLushaPersonName(contact.name ?? null);
    if (!normalizedName) continue;
    const lKey = linkedinKey(contact.linkedinUrl);
    if (lKey) {
      if (input.seenLinkedins.has(lKey)) {
        alreadySeen += 1;
        continue;
      }
      input.seenLinkedins.add(lKey);
    }
    const duplicate = await checkExactDuplicate(
      input.admin,
      input.accountId,
      null,
      contact.linkedinUrl ?? null,
      input.snapshotEmails,
      input.snapshotLinkedinUrls,
    );
    if (duplicate) {
      alreadySeen += 1;
      continue;
    }
    const lushaDomain = normalizeDomain(contact.fqdn);
    const previous = await input
      .findDiscardedElsewhere({ accountId: input.accountId, lushaContactId: contact.contactId, linkedinUrl: contact.linkedinUrl ?? null })
      .catch(() => null);
    const merged = previous
      ? mergeRecoveredCandidate({
          fresh: {
            title: contact.jobTitle ?? null,
            department: contact.department ?? null,
            seniority: contact.seniority ?? null,
            linkedin_url: contact.linkedinUrl ?? null,
            source_contact_id: contact.contactId,
          },
          previous,
          domains: input.companyDomains,
        })
      : null;
    const nowIso = new Date().toISOString();
    const { error } = await input.admin.from('contact_enrichment_candidates').insert({
      enrichment_run_id: input.runId,
      first_name: null,
      last_name: null,
      full_name: normalizedName,
      title: merged?.title ?? contact.jobTitle ?? null,
      seniority: merged?.seniority ?? contact.seniority ?? null,
      department: merged?.department ?? contact.department ?? null,
      country: input.countryCode,
      linkedin_url: merged?.linkedin_url ?? contact.linkedinUrl ?? null,
      // Sin correo hasta «Buscar correo»; sólo el anterior si es EXACTAMENTE de esta empresa.
      email: merged?.email ?? null,
      phone: merged?.phone ?? null,
      ...(merged?.apollo_person_id ? { apollo_person_id: merged.apollo_person_id } : {}),
      source: 'lusha' as const,
      source_contact_id: contact.contactId,
      confidence: 0.5,
      status: 'other_domain_pending' as const,
      duplicate_status: 'no_match',
      enrichment_metadata: {
        provider: 'lusha',
        lusha_contact_id: contact.contactId,
        source_endpoint: 'v3_contacts_prospecting',
        discovery_mode: 'company_first_discovery',
        capability: 'contact_prospecting',
        endpoint_family: 'v3_contacts_prospecting',
        reveal: [],
        lusha_full_name: contact.name ?? null,
        normalized_full_name: normalizedName,
        prospecting_job_title: contact.jobTitle,
        prospecting_fqdn: contact.fqdn,
        prospecting_department: contact.department ?? null,
        prospecting_seniority: contact.seniority ?? null,
        can_reveal_email: contact.canRevealEmail,
        has_work_email: contact.hasWorkEmail,
        input_linkedin_url: contact.linkedinUrl ?? null,
        linkedin_source: contact.linkedinUrl ? 'lusha_prospecting' : null,
        other_domain: {
          domain: lushaDomain,
          lusha_company_name: contact.companyName ?? null,
          signal: POSSIBLE_RELATED_DOMAIN_SIGNAL,
          found_at: nowIso,
          email_search: null,
        },
        company_consistency: {
          status: 'mismatch',
          signals: [POSSIBLE_RELATED_DOMAIN_SIGNAL],
          expected_domains: input.companyDomains,
          fqdn: contact.fqdn,
          context_source: input.companyResolutionSource,
        },
        ...(previous && merged
          ? { recovered_from: recoveredFromMetadata(previous, merged, nowIso), secondary_emails: merged.secondary_emails }
          : {}),
        billing: { credits_charged: 0, credits_source: 'prospecting_only_no_reveal' },
        hito: 'OTHER-DOMAIN-1',
      },
    });
    if (!error) {
      saved += 1;
      if (merged) recovered += 1;
    }
  }
  return { saved, alreadySeen, recovered };
}
