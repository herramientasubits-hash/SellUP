// Agente 2A — Cableado REAL de `resolveAccountHubSpotCompany`
// (AGENT2A-HUBSPOT-CONTACT-APPROVAL-AUTOSYNC)
//
// Construye las dependencias sobre Supabase (service role, vía la fábrica fail-closed
// `createSupabaseAdminClient` — NUNCA un `createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, ...)`
// inline, ese patrón está deliberadamente cerrado en este repo) y sobre los DOS motores de
// HubSpot que ya existen y no se tocan: `checkHubSpotCompanyCommercialStatus` y
// `createHubSpotCompany`.

import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { checkHubSpotCompanyCommercialStatus } from '@/server/agents/prospecting-toolkit/hubspot-commercial-checker';
import { createHubSpotCompany, searchHubSpotCompaniesBeforeCreate } from '@/server/integrations/hubspot-company-create';
import { runHubSpotPreCreateGuard } from '@/modules/prospect-batches/hubspot-precreate-guard';
import { decideAccountPreCreate, type AccountPreCreateDecision } from './hubspot-account-precreate';
import { buildPendingMatchReviewMetadata, readPendingHubSpotMatch } from './hubspot-company-resolution-state';
import {
  resolveAccountHubSpotCompany,
  type AccountForHubSpotResolution,
  type HubSpotCompanyMatchCheck,
  type HubSpotCompanyResolutionDeps,
  type HubSpotCompanyResolutionOutcome,
} from './hubspot-company-resolution-runtime';

const ACCOUNT_SELECT =
  'id, name, domain, website, linkedin_url, industry, country, country_code, city, region, tax_identifier, legal_name, company_size, hubspot_company_id, metadata, owner:internal_users!accounts_owner_id_fkey ( email, full_name )';

async function loadAccountForHubSpotResolution(
  admin: SupabaseClient,
  accountId: string,
): Promise<AccountForHubSpotResolution | null> {
  const { data, error } = await admin
    .from('accounts')
    .select(ACCOUNT_SELECT)
    .eq('id', accountId)
    .maybeSingle();
  if (error) {
    console.error('[hubspot-company-resolution-wiring] loadAccount query failed', { accountId, error });
    return null;
  }
  if (!data) return null;
  const row = data as Record<string, unknown>;
  const ownerRaw = row.owner;
  const owner = (Array.isArray(ownerRaw) ? ownerRaw[0] : ownerRaw) as
    | { email: string | null; full_name: string | null }
    | null
    | undefined;
  return {
    id: row.id as string,
    name: row.name as string,
    domain: (row.domain as string | null) ?? null,
    country: (row.country as string | null) ?? null,
    countryCode: (row.country_code as string | null) ?? null,
    city: (row.city as string | null) ?? null,
    region: (row.region as string | null) ?? null,
    taxIdentifier: (row.tax_identifier as string | null) ?? null,
    legalName: (row.legal_name as string | null) ?? null,
    companySize: (row.company_size as string | null) ?? null,
    hubspotCompanyId: (row.hubspot_company_id as string | null) ?? null,
    metadata: (row.metadata as Record<string, unknown> | null) ?? {},
    industry: (row.industry as string | null) ?? null,
    website: (row.website as string | null) ?? null,
    linkedinUrl: (row.linkedin_url as string | null) ?? null,
    ownerEmail: owner?.email ?? null,
    ownerName: owner?.full_name ?? null,
  };
}

type CreateCompanyResult =
  | { ok: true; hubspotCompanyId: string }
  | { ok: false; error: string; liveMatch?: HubSpotCompanyMatchCheck['match'] };

/** La coincidencia de la búsqueda en vivo, con la forma que guarda la revisión pendiente. */
function toPendingMatch(
  liveMatch: Extract<AccountPreCreateDecision, { error: 'blocked_duplicate' }>['liveMatch'],
): NonNullable<HubSpotCompanyMatchCheck['match']> {
  return {
    hubspotCompanyId: liveMatch.hubspotCompanyId,
    name: null,
    domain: null,
    matchMethod: liveMatch.matchedBy.join('+') || 'live_search',
    confidence: 0,
    reason: 'hubspot_live_match',
  };
}

/** Empresas de HubSpot que una persona ya dijo que NO son esta cuenta. */
function readRejectedHubSpotCompanyIds(metadata: Record<string, unknown> | null): string[] {
  const raw = metadata?.hubspot_rejected_company_ids;
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : [];
}

async function createCompanyForAccount(
  account: AccountForHubSpotResolution,
  { rejectedCompanyIds = [] }: { rejectedCompanyIds?: readonly string[] } = {},
): Promise<CreateCompanyResult> {
  // La misma guarda que la aprobación de prospectos, justo antes del POST: liquidación,
  // búsqueda en vivo por dominio/NIT/nombre y falla cerrada. Lo único que crea es un
  // «no_match» explícito (o que sólo aparezcan empresas ya descartadas por una persona).
  const decision = decideAccountPreCreate(
    await runHubSpotPreCreateGuard(
      {
        name: account.name,
        legalName: account.legalName,
        domain: account.domain,
        taxIdentifier: account.taxIdentifier,
        countryCode: account.countryCode,
        linkedinUrl: account.linkedinUrl,
      },
      { liveDuplicateCheck: (query) => searchHubSpotCompaniesBeforeCreate(query) },
    ),
    { rejectedCompanyIds },
  );
  if (!decision.ok) {
    return 'liveMatch' in decision
      ? { ok: false, error: decision.error, liveMatch: toPendingMatch(decision.liveMatch) }
      : { ok: false, error: decision.error };
  }

  const result = await createHubSpotCompany({
    name: account.name,
    country: account.country,
    countryCode: account.countryCode,
    taxIdentifier: account.taxIdentifier,
    domain: account.domain,
    city: account.city,
    region: account.region,
    legalName: account.legalName,
    numberOfEmployees: account.companySize,
    // HUBSPOT-ACCOUNT-SYNC-1 — antes la empresa llegaba a HubSpot sin industria, web,
    // LinkedIn ni dueño. El dueño es el responsable de la empresa en SellUp, buscado por
    // correo entre los usuarios de HubSpot.
    industry: account.industry ?? null,
    website: account.website ?? null,
    linkedinUrl: account.linkedinUrl ?? null,
    approvedByEmail: account.ownerEmail ?? null,
    approvedByName: account.ownerName ?? null,
  });
  return result.ok && result.hubspotCompanyId
    ? { ok: true, hubspotCompanyId: result.hubspotCompanyId }
    : { ok: false, error: result.error ?? 'HUBSPOT_CREATE_FAILED' };
}

function buildDeps(nowIso: string): HubSpotCompanyResolutionDeps {
  const admin = createSupabaseAdminClient();

  return {
    loadAccount: (accountId) => loadAccountForHubSpotResolution(admin, accountId),

    checkCompanyMatch: async (account): Promise<HubSpotCompanyMatchCheck> => {
      const result = await checkHubSpotCompanyCommercialStatus({
        name: account.name,
        domain: account.domain,
        taxId: account.taxIdentifier,
        countryCode: account.countryCode,
      });
      return {
        hubspotMatchStatus: result.hubspotMatchStatus,
        match: result.match
          ? {
              hubspotCompanyId: result.match.hubspotCompanyId,
              name: result.match.name,
              domain: result.match.domain,
              matchMethod: result.match.matchMethod,
              confidence: result.match.matchConfidence,
              reason: result.match.recyclableReason ?? '',
            }
          : null,
      };
    },

    createCompany: createCompanyForAccount,

    updateAccount: async (accountId, patch) => {
      const { error } = await admin.from('accounts').update(patch).eq('id', accountId);
      if (error) {
        console.error('[hubspot-company-resolution-wiring] updateAccount failed', { accountId, error });
      }
    },

    nowIso,
  };
}

/**
 * Entrypoint real, invocado desde la aprobación de contacto (Task E1).
 * Nota: puede RECHAZAR (no sólo resolver) si `createSupabaseAdminClient()`
 * detecta configuración insegura/faltante — el caller debe manejarlo explícitamente.
 */
export async function resolveAccountHubSpotCompanyWired(
  accountId: string,
  nowIso: string,
): Promise<HubSpotCompanyResolutionOutcome> {
  return resolveAccountHubSpotCompany(accountId, buildDeps(nowIso));
}

/**
 * Fuerza la creación de una empresa en HubSpot para esta cuenta, SIN volver a evaluar
 * coincidencias (`checkCompanyMatch`/clasificador). Uso exclusivo: el humano YA decidió,
 * en la revisión de `hubspot_pending_match`, que la empresa candidata NO es la misma
 * (decisión "different") — re-evaluar el match aquí re-encontraría el mismo pendiente y
 * jamás llegaría a crear nada. Puede RECHAZAR igual que `resolveAccountHubSpotCompanyWired`.
 */
export async function createHubSpotCompanyForAccountWired(
  accountId: string,
): Promise<{ ok: true; hubspotCompanyId: string } | { ok: false; error: string }> {
  const admin = createSupabaseAdminClient();
  const account = await loadAccountForHubSpotResolution(admin, accountId);
  if (!account) return { ok: false, error: 'account_unavailable' };

  // La búsqueda en vivo sí corre, pero sin volver a bloquear por la empresa que la persona
  // acaba de descartar. Si aparece OTRA, queda como la nueva revisión pendiente.
  const pending = readPendingHubSpotMatch(account.metadata);
  const rejected = [
    ...new Set([
      ...readRejectedHubSpotCompanyIds(account.metadata),
      ...(pending ? [pending.hubspotCompanyId] : []),
    ]),
  ];
  const result = await createCompanyForAccount(account, { rejectedCompanyIds: rejected });
  if (!result.ok && result.liveMatch) {
    const { error } = await admin
      .from('accounts')
      .update({
        metadata: {
          ...buildPendingMatchReviewMetadata({
            existing: account.metadata,
            match: result.liveMatch,
            nowIso: new Date().toISOString(),
          }),
          hubspot_rejected_company_ids: rejected,
        },
      })
      .eq('id', accountId);
    if (error) {
      console.error('[hubspot-company-resolution-wiring] pending match update failed', { accountId, error });
    }
  }
  return result.ok ? result : { ok: false, error: result.error };
}
