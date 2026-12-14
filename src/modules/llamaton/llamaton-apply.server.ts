// LLAMATON-1 — Las piezas reales del modo real (base, enriquecimiento, Apollo, HubSpot).
// Sólo se usan con ENABLE_LLAMATON encendida (ver llamaton-run.server.ts).
//
// 🔴 Contacto blindado (decisión 1): sólo Apollo People Search, sin revelar (sin people/match),
// sin respaldo de Lusha, sin búsqueda extendida, sin resolver la organización (no gasta
// créditos). Lo que encuentra queda «por revisar» para el vendedor.

import type { SupabaseClient } from '@supabase/supabase-js';
import { requireOwnerForCreate } from '@/lib/ownership/resolve-owner-for-create';
import { enrichAccountWithOfficialSources } from '@/modules/accounts/account-official-enrichment.server';
import { completeAccountProfile } from '@/modules/accounts/account-profile-completion.server';
import { syncAccountFromHubSpotProfile } from '@/modules/accounts/hubspot-company-profile-sync.server';
import { missingEnrichmentFields, type EnrichmentSnapshot } from '@/modules/accounts/hubspot-enrichment-request';
import { executeContactEnrichmentApolloRun } from '@/server/agents/contact-enrichment-toolkit/apollo-enrichment-runner';
import { searchApolloPeopleForCompany } from '@/server/agents/contact-enrichment-toolkit/apollo-people-adapter';
import { writeContactCandidates } from '@/server/agents/contact-enrichment-toolkit/contact-candidate-writer';
import { startContactEnrichmentRun } from '@/server/agents/contact-enrichment-toolkit/contact-enrichment-runner';
import type { CompleteContactInput, CompleteContactResult } from '@/server/agents/contact-enrichment-toolkit/contact-completion-adapter';
import type { LushaEmailFallbackResult } from '@/server/agents/contact-enrichment-toolkit/lusha-email-fallback';
import type { NormalizedApolloContact } from '@/server/agents/contact-enrichment-toolkit/contact-normalizer';
import { updateHubSpotCompanyProperties } from '@/server/integrations/hubspot-company-update';
import type { LlamatonApplyDeps, LlamatonPreviousPending } from './llamaton-apply';

/** Perfiles que se piden a Apollo para dejar ≤1 contacto por revisar. */
export const LLAMATON_CONTACT_SEARCH_MAX_PROFILES = 5;
/** Contactos que deja por revisar (decisión 1: ≤1). */
export const LLAMATON_MAX_CONTACT_CANDIDATES = 1;

function normalizeName(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Sin people/match: el candidato queda como lo trajo la búsqueda (no se revela nada). */
export async function llamatonNoReveal(input: CompleteContactInput): Promise<CompleteContactResult> {
  return {
    status: 'skipped',
    contact: input.candidate,
    completedFields: [],
    wasActionableBefore: false,
    isActionableAfter: false,
    reason: 'llamaton_no_reveal',
  };
}

/** Sin Lusha: nadie recibe correo de respaldo. */
export async function llamatonNoLusha(contacts: readonly NormalizedApolloContact[]): Promise<LushaEmailFallbackResult> {
  return {
    contacts: [...contacts],
    summary: {
      enabled: false,
      without_email_count: contacts.filter((c) => !c.email?.trim()).length,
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
      stopped_reason: 'llamaton_no_lusha',
      max_per_run: 0,
    },
  };
}

async function step(label: string, accountId: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (err) {
    // Un paso caído no frena los siguientes: lo que falte queda en «Le falta».
    console.error(`[llamaton] ${label} failed`, { accountId, error: err instanceof Error ? err.message : String(err) });
  }
}

const SNAPSHOT_SELECT = 'owner_id, tax_identifier, legal_name, country, industry, company_size, website, linkedin_url';

export function defaultLlamatonApplyDeps(admin: SupabaseClient): LlamatonApplyDeps {
  return {
    createAccount: async ({ plan, ownerId, nowIso }) => {
      const { data, error } = await admin
        .from('accounts')
        .insert({
          name: plan.name,
          normalized_name: normalizeName(plan.name),
          domain: plan.domain,
          website: plan.domain ? `https://${plan.domain}` : null,
          hubspot_company_id: plan.hubspotCompanyId,
          source: 'hubspot',
          pipeline_status: 'new',
          owner_id: requireOwnerForCreate({ chosenOwnerId: ownerId }, 'la empresa'),
          created_at: nowIso,
          updated_at: nowIso,
        })
        .select('id')
        .single();
      if (error || !data) throw new Error(`crear ficha: ${error?.message ?? 'sin id'}`);
      const accountId = data.id as string;
      const { error: auditError } = await admin.from('account_audit').insert({
        account_id: accountId,
        actor_user_id: null,
        action_type: 'account_created',
        details: { name: plan.name, source: 'hubspot', via: 'llamaton' },
      });
      if (auditError) console.error('[llamaton] audit insert failed', auditError.message);
      return accountId;
    },
    updateAccount: async (accountId, patch) => {
      const { error } = await admin.from('accounts').update(patch).eq('id', accountId);
      if (error) throw new Error(`actualizar ficha: ${error.message}`);
    },
    readMetadata: async (accountId) => {
      const { data, error } = await admin.from('accounts').select('metadata').eq('id', accountId).maybeSingle();
      if (error) throw new Error(`leer ficha: ${error.message}`);
      return (data?.metadata as Record<string, unknown> | null) ?? {};
    },
    insertAudit: async ({ accountId, actionType, details }) => {
      const { error } = await admin
        .from('account_audit')
        .insert({ account_id: accountId, actor_user_id: null, action_type: actionType, details });
      if (error) console.error('[llamaton] audit insert failed', error.message);
    },
    enrich: async ({ accountId, hubspotCompanyId, ownerId, writeHubSpot, nowIso }) => {
      const { data: before } = await admin.from('accounts').select(SNAPSHOT_SELECT).eq('id', accountId).maybeSingle();
      // Con responsable: la ficha de HubSpot completa lo que tenga (sin dueño no se toca el responsable).
      if (ownerId) {
        await step('hubspot profile sync', accountId, () =>
          syncAccountFromHubSpotProfile(admin, { accountId, hubspotCompanyId, searcherUserId: ownerId, actorUserId: null, nowIso }),
        );
      }
      await step('profile completion', accountId, () =>
        completeAccountProfile(admin, { accountId, actorUserId: ownerId, nowIso, writeHubSpot }),
      );
      await step('official sources', accountId, () =>
        enrichAccountWithOfficialSources(admin, { accountId, actorUserId: ownerId, nowIso }),
      );
      const { data: after } = await admin.from('accounts').select(SNAPSHOT_SELECT).eq('id', accountId).maybeSingle();
      const missingBefore = before ? missingEnrichmentFields(before as unknown as EnrichmentSnapshot) : [];
      const stillMissing = after ? missingEnrichmentFields(after as unknown as EnrichmentSnapshot) : missingBefore;
      return { filled: missingBefore.filter((field) => !stillMissing.includes(field)), stillMissing };
    },
    searchContact: async ({ accountId, plan, ownerId }) => {
      try {
        const run = await startContactEnrichmentRun({
          confirmedCompany: {
            source: 'sellup',
            sellupAccountId: accountId,
            hubspotCompanyId: plan.hubspotCompanyId,
            name: plan.name,
            domain: plan.domain,
            matchConfidence: 1,
          },
          originalInput: {
            companyName: plan.name,
            companyDomain: plan.domain ?? undefined,
            hubspotCompanyId: plan.hubspotCompanyId,
            sellupAccountId: accountId,
          },
          triggeredBy: ownerId,
        });
        const result = await executeContactEnrichmentApolloRun(run.runId, ownerId, {
          runApollo: (input) =>
            searchApolloPeopleForCompany(
              { ...input, maxCandidates: Math.min(input.maxCandidates ?? LLAMATON_CONTACT_SEARCH_MAX_PROFILES, LLAMATON_CONTACT_SEARCH_MAX_PROFILES) },
              { resolveOrganization: async () => null },
            ),
          // Decisión 1: como mucho 1 contacto por revisar.
          writeCandidates: (runId, candidates, options) =>
            writeContactCandidates(runId, candidates.slice(0, LLAMATON_MAX_CONTACT_CANDIDATES), options),
          completeContact: llamatonNoReveal,
          fillMissingEmails: llamatonNoLusha,
        });
        if (result.candidatesCreated > 0) return { status: 'searched', candidates: result.candidatesCreated };
        return result.status === 'error' ? { status: 'error', candidates: 0, error: 'apollo' } : { status: 'no_results', candidates: 0 };
      } catch (err) {
        return { status: 'error', candidates: 0, error: err instanceof Error ? err.message : String(err) };
      }
    },
    writeHubSpotStatus: async (hubspotCompanyId, propertyName, value) => {
      const result = await updateHubSpotCompanyProperties(hubspotCompanyId, { [propertyName]: value });
      return result.ok;
    },
    countPreviousPending: (input) => countLlamatonPreviousPending(admin, input),
  };
}

/** Sólo cuenta (head + count): no lee datos de contactos ni escribe nada. Fallo ⇒ 0. */
async function countRows(label: string, query: PromiseLike<{ count: number | null; error: { message: string } | null }>): Promise<number> {
  const { count, error } = await query;
  if (error) {
    console.error(`[llamaton] previous pending ${label} failed`, error.message);
    return 0;
  }
  return count ?? 0;
}

/** Decisión 5 — lo que el responsable anterior dejó pendiente en la empresa. */
export async function countLlamatonPreviousPending(
  admin: SupabaseClient,
  { accountId, previousOwnerId }: { accountId: string; previousOwnerId: string },
): Promise<LlamatonPreviousPending> {
  const [candidates, firstCalls, alerts, contacts] = await Promise.all([
    countRows(
      'candidates',
      admin
        .from('contact_enrichment_candidates')
        .select('id, run:contact_enrichment_runs!inner(account_id, triggered_by)', { count: 'exact', head: true })
        .eq('status', 'pending_review')
        .eq('run.account_id', accountId)
        .eq('run.triggered_by', previousOwnerId),
    ),
    countRows(
      'first calls',
      admin
        .from('first_call_packs')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', accountId)
        .eq('created_by', previousOwnerId)
        .in('status', ['draft', 'needs_review']),
    ),
    countRows(
      'alerts',
      admin
        .from('record_comments')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', accountId)
        .eq('author_id', previousOwnerId)
        .eq('kind', 'alert')
        .is('resolved_at', null),
    ),
    countRows(
      'contacts',
      admin
        .from('contacts')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', accountId)
        .eq('created_by', previousOwnerId)
        .is('archived_at', null),
    ),
  ]);
  return { candidates, firstCalls, alerts, contacts };
}
