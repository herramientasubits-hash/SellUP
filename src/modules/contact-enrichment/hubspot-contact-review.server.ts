// Cableado de «Contactos en HubSpot» con revisar / aprobar / rechazar desde la empresa
// (AGENT1-HUBSPOT-CONTACTS-REVIEW, Bryan 01-12). La decisión vive en `hubspot-contact-review-core.ts`.
//
// Las escrituras van con el cliente de servicio, como las de «Traer»; quien llama ya validó la
// sesión y que puede actuar sobre la empresa. Rechazar pasa por `discardContactCandidate` (con la
// sesión de quien rechaza), el mismo rechazo de las colas del 2A.

import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { readHubSpotContact } from '@/server/integrations/hubspot-lookup/hubspot-lookup.server';
import { discardContactCandidate } from './actions';
import {
  HUBSPOT_REVIEW_TRACKED_STATUSES,
  runOpenHubSpotContactForReview,
  runRejectHubSpotContact,
  summarizeHubSpotReviewStatuses,
  type HubSpotContactReviewDeps,
  type HubSpotReviewBlockStatus,
  type HubSpotReviewCandidateRow,
  type OpenHubSpotContactForReviewResult,
  type RejectHubSpotContactResult,
} from './hubspot-contact-review-core';
import { CANDIDATE_COMPANY_REASSIGNMENT_KEY } from './candidate-company-reassignment-core';

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

const REVIEW_ROW_SELECT = 'id, status, source_contact_id, matched_hubspot_contact_id, enrichment_metadata, created_at';
/** Tope de lectura para el bloque de una empresa (una empresa no tiene miles de contactos de HubSpot). */
const ACCOUNT_REVIEW_LIMIT = 1000;

function toReviewRow(raw: unknown, runAccountId: string | null): HubSpotReviewCandidateRow {
  const r = raw as Record<string, unknown>;
  const runRaw = r.run;
  const run = (Array.isArray(runRaw) ? runRaw[0] : runRaw) as { account_id?: unknown } | null | undefined;
  return {
    id: r.id as string,
    status: String(r.status ?? ''),
    hubspotContactId: str(r.matched_hubspot_contact_id) ?? str(r.source_contact_id),
    runAccountId: runAccountId ?? str(run?.account_id),
    enrichmentMetadata: r.enrichment_metadata ?? null,
    createdAt: str(r.created_at),
  };
}

function buildDeps(): HubSpotContactReviewDeps {
  const admin = createSupabaseAdminClient();
  return {
    async findAccountContactId(accountId, hubspotContactId) {
      const { data, error } = await admin
        .from('contacts')
        .select('id')
        .eq('account_id', accountId)
        .eq('hubspot_contact_id', hubspotContactId)
        .is('archived_at', null)
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return (data as { id: string } | null)?.id ?? null;
    },

    async loadCandidates(hubspotContactId) {
      const { data, error } = await admin
        .from('contact_enrichment_candidates')
        .select(`${REVIEW_ROW_SELECT}, run:contact_enrichment_runs ( account_id )`)
        .eq('source', 'hubspot')
        .eq('source_contact_id', hubspotContactId)
        .in('status', [...HUBSPOT_REVIEW_TRACKED_STATUSES]);
      if (error) throw new Error(error.message);
      return ((data ?? []) as unknown[]).map((row) => toReviewRow(row, null));
    },

    async loadAccount(accountId) {
      const { data, error } = await admin
        .from('accounts')
        .select('id, name, domain, country_code, hubspot_company_id')
        .eq('id', accountId)
        .maybeSingle();
      if (error || !data) return null;
      const r = data as Record<string, unknown>;
      return {
        id: r.id as string,
        name: str(r.name) ?? 'Empresa',
        domain: str(r.domain),
        countryCode: str(r.country_code),
        hubspotCompanyId: str(r.hubspot_company_id),
      };
    },

    async readHubSpotContact(hubspotContactId) {
      const contact = await readHubSpotContact(hubspotContactId);
      if (!contact) return null;
      return {
        hubspotContactId,
        firstName: contact.firstName,
        lastName: contact.lastName,
        fullName: contact.fullName,
        email: contact.email,
        linkedinUrl: contact.linkedinUrl,
        jobTitle: contact.jobTitle,
      };
    },

    async createRun(row) {
      const { data, error } = await admin.from('contact_enrichment_runs').insert(row).select('id').single();
      if (error || !data) {
        console.error('[hubspot-contact-review] run insert failed:', error?.message);
        return null;
      }
      return data.id as string;
    },

    async insertCandidate(row) {
      const { data, error } = await admin.from('contact_enrichment_candidates').insert(row).select('id').single();
      if (error || !data) {
        console.error('[hubspot-contact-review] candidate insert failed:', error?.message);
        return null;
      }
      return data.id as string;
    },

    async discardCreated({ runId, candidateId }) {
      // Sólo lo recién creado y nunca un aprobado (su contacto apuntaría a él).
      if (candidateId) {
        await admin.from('contact_enrichment_candidates').delete().eq('id', candidateId).neq('status', 'approved');
      }
      if (runId) {
        const { count } = await admin
          .from('contact_enrichment_candidates')
          .select('id', { count: 'exact', head: true })
          .eq('enrichment_run_id', runId);
        if (count === 0) await admin.from('contact_enrichment_runs').delete().eq('id', runId);
      }
    },

    rejectCandidate: (candidateId, reason) => discardContactCandidate(candidateId, reason),

    log: (event, detail) => console.error(`[hubspot-contact-review] ${event}`, detail),
  };
}

export function openHubSpotContactForReviewOnServer(input: {
  accountId: string;
  triggeredBy: string;
  hubspotContactId: string;
}): Promise<OpenHubSpotContactForReviewResult> {
  return runOpenHubSpotContactForReview(input, buildDeps());
}

export function rejectHubSpotContactOnServer(input: {
  accountId: string;
  triggeredBy: string;
  hubspotContactId: string;
  reason: string;
}): Promise<RejectHubSpotContactResult> {
  return runRejectHubSpotContact(input, buildDeps());
}

/**
 * Estado en el 2A de cada contacto de HubSpot de la empresa (por revisar, posible duplicado o
 * rechazado). Dos lecturas, como «Contactos de otras fuentes»: por la empresa de la búsqueda y por
 * la reasignada a mano. Sólo lectura.
 */
export async function readAccountHubSpotReviewStatuses(
  accountId: string,
): Promise<Record<string, HubSpotReviewBlockStatus>> {
  const admin = createSupabaseAdminClient();
  const base = (embed: string) =>
    admin
      .from('contact_enrichment_candidates')
      .select(`${REVIEW_ROW_SELECT}, ${embed}`)
      .eq('source', 'hubspot')
      .in('status', [...HUBSPOT_REVIEW_TRACKED_STATUSES])
      .order('created_at', { ascending: false })
      .limit(ACCOUNT_REVIEW_LIMIT);

  const [byRun, byReassignment] = await Promise.all([
    base('run:contact_enrichment_runs!inner ( account_id )').eq('run.account_id', accountId),
    base('run:contact_enrichment_runs ( account_id )').eq(
      `enrichment_metadata->${CANDIDATE_COMPANY_REASSIGNMENT_KEY}->>account_id`,
      accountId,
    ),
  ]);
  if (byRun.error) throw new Error(byRun.error.message);
  if (byReassignment.error) {
    console.warn('[hubspot-contact-review] reassignment_read_failed', { code: byReassignment.error.code });
  }
  const rows = [
    ...((byRun.data ?? []) as unknown[]),
    ...((byReassignment.error ? [] : byReassignment.data ?? []) as unknown[]),
  ].map((row) => toReviewRow(row, null));
  return summarizeHubSpotReviewStatuses(rows, accountId);
}
