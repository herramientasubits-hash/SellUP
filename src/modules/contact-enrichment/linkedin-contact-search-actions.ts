'use server';

// Agente 2A — Búsqueda puntual de un contacto (LinkedIn, correo o ID de HubSpot): acción del
// servidor. F2 · AGENT2A-LINKEDIN-CONTACT-SEARCH, ampliada en AGENT2A-LINKEDIN-EMAIL-REVIEW-INLINE
// y con el ID de contacto de HubSpot (Bryan 17-11).
//
// Una sola acción: detecta si llegó un LinkedIn, un correo o un ID de HubSpot, busca (núcleos
// puros `linkedin-contact-search-core.ts`, `email-contact-search-core.ts` y
// `hubspot-contact-id-search-core.ts`), y si encontró a la
// persona resuelve la empresa (HubSpot primero, luego SellUp; sólo coincidencia única) y CREA
// el candidato `pending_review` en el mismo momento. El usuario lo revisa desde el chat
// («Revisar ahora») o después en «Por revisar».
//
// Todo detrás de CONTACT_ENRICHMENT_LINKEDIN_SEARCH_ENABLED: apagada, responde «no activada»
// antes de leer nada o llamar a un proveedor. No crea contactos finales: la aprobación sigue el
// camino de siempre.
//
// AGENT2A-LINKEDIN-SEARCH-ATTACH-EXISTING (Bryan 17-11): si la búsqueda por LinkedIn descubre por
// el correo que la persona ya es un candidato «Por revisar» o un contacto de SellUp que el
// usuario puede tocar, le guarda el LinkedIn buscado y lo envía a HubSpot (sólo si allá está
// vacío) en `quick-search-linkedin-attach.server.ts`. Es la única escritura a HubSpot de esta
// acción, y va por ese módulo.

import { createClient as createServiceRoleClient, type SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { isContactEnrichmentLinkedInSearchEnabled } from '@/lib/feature-flags.server';
import { logProviderUsage, updateAgentRun } from '@/modules/usage-tracking/logging';
import { estimateLinkedinSearchUsageCostUsd } from './linkedin-contact-search-cost';
import {
  findHubSpotContactByEmail,
  findHubSpotContactProfileByEmail,
  findHubSpotContactProfileById,
} from '@/server/integrations/hubspot-contact-sync';
import {
  isHubSpotContactOfferableForUser,
  pickHubSpotCompanyForCandidate,
  type HubSpotContactOfferDeps,
} from './hubspot-contact-offer-core';
import { EMAIL_SEARCH_COPY } from './email-contact-search-core';
import { HUBSPOT_ID_SEARCH_COPY } from './hubspot-contact-id-search-core';
import { createContactEnrichmentAttempt } from '@/server/agents/contact-enrichment-toolkit/contact-enrichment-attempt-creator';
import {
  defaultGetHubSpotCompanyById,
  defaultSearchByDomain,
  defaultSearchByName,
  defaultSearchHubSpot,
  hubspotMatchToCandidate,
  sellupMatchToCandidate,
} from '@/server/agents/contact-enrichment-toolkit/company-resolver-core';
import { isOfferableHubSpotContact } from '@/server/agents/contact-enrichment-toolkit/hubspot-first-core';
import { resolveHubSpotFirstOwnership } from '@/server/agents/contact-enrichment-toolkit/hubspot-first-stage.server';
import { createContactEnrichmentRequestAction, requireActiveUserForEnrichment } from './actions';
import { canActOnAccount, canActOnContact } from '@/modules/access/record-scope.server';
import { buildHubSpotAccountResolutionDeps } from '@/server/agents/contact-enrichment-toolkit/hubspot-account-resolution-deps';
import { normalizeAccountDomain } from './hubspot-account-resolver';
import {
  describeQuickSearchCompanyScope,
  keepQuickSearchCompanyInScope,
  type LinkedSellUpAccount,
} from './contact-quick-search-company-scope-core';
import type { CompanyCandidate } from './types';
import { canSeeContactCandidate } from './candidate-scope.server';
import { createQuickSearchCandidate } from './contact-quick-search-candidate-core';
import { resolveQuickSearchCompany } from './contact-quick-search-company-core';
import {
  CONTACT_SEARCH_INPUT_COPY,
  detectContactSearchInput,
} from './contact-search-input';
import { searchContactByEmail, type EmailSearchResult } from './email-contact-search-core';
import {
  searchContactByHubSpotId,
  type HubSpotIdKnownWhere,
  type HubSpotIdSearchResult,
  type KnownCandidateMatch,
  type KnownCandidateStatus,
} from './hubspot-contact-id-search-core';
import {
  searchContactByLinkedin,
  type ContactSearchEntryMode,
  type KnownContactMatch,
  type LinkedinProviderUsage,
  type LinkedinSearchPreview,
  type LinkedinSearchResult,
} from './linkedin-contact-search-core';
import {
  lookupApolloByEmail,
  lookupApolloByLinkedin,
  lookupLushaByEmail,
  lookupLushaByLinkedin,
} from './linkedin-contact-search-providers.server';
import { linkedinProfileKey, linkedinSlugIlikePatterns } from './linkedin-profile-url';
import {
  attachSearchedLinkedinToPendingCandidate,
  attachSearchedLinkedinToSellUpContact,
} from './quick-search-linkedin-attach.server';

function getServiceRoleClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase service credentials not configured');
  return createServiceRoleClient(url, key);
}

function escapeLikeValue(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

type Embedded<T> = T | T[] | null;
function one<T>(value: Embedded<T>): T | null {
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

// ── Lecturas en SellUp (globales: deduplicar no depende del dueño) ────────────
//
// Devuelven nombre y empresa: lo justo para decir «ya existe». El id del contacto viaja al
// navegador («Abrir contacto») sólo si el usuario puede tocarlo (`visibleContactId`).

async function findSellUpContactByLinkedin(admin: SupabaseClient, slug: string): Promise<KnownContactMatch | null> {
  for (const pattern of linkedinSlugIlikePatterns(slug)) {
    const { data, error } = await admin
      .from('contacts')
      .select('id, full_name, linkedin_url, account:account_id ( name )')
      .is('archived_at', null)
      .ilike('linkedin_url', pattern)
      .limit(20);
    if (error) throw new Error('linkedin_search_sellup_contacts_failed');
    const row = (data ?? []).find((r) => linkedinProfileKey(r.linkedin_url as string | null) === slug);
    if (row) {
      const account = one(row.account as Embedded<{ name: string | null }>);
      return {
        fullName: (row.full_name as string | null) ?? null,
        companyName: account?.name ?? null,
        contactId: (row.id as string | null) ?? null,
      };
    }
  }
  return null;
}

async function findPendingCandidateByLinkedin(admin: SupabaseClient, slug: string): Promise<KnownContactMatch | null> {
  for (const pattern of linkedinSlugIlikePatterns(slug)) {
    const { data, error } = await admin
      .from('contact_enrichment_candidates')
      .select('id, full_name, linkedin_url, run:enrichment_run_id ( company_name )')
      .eq('status', 'pending_review')
      .ilike('linkedin_url', pattern)
      .limit(20);
    if (error) throw new Error('linkedin_search_pending_candidates_failed');
    const row = (data ?? []).find((r) => linkedinProfileKey(r.linkedin_url as string | null) === slug);
    if (row) {
      const run = one(row.run as Embedded<{ company_name: string | null }>);
      return {
        fullName: (row.full_name as string | null) ?? null,
        companyName: run?.company_name ?? null,
        candidateId: (row.id as string | null) ?? null,
      };
    }
  }
  return null;
}

async function findPendingCandidateByEmail(admin: SupabaseClient, email: string): Promise<KnownContactMatch | null> {
  const { data, error } = await admin
    .from('contact_enrichment_candidates')
    .select('id, full_name, email, run:enrichment_run_id ( company_name )')
    .eq('status', 'pending_review')
    .ilike('email', escapeLikeValue(email))
    .limit(5);
  if (error) throw new Error('quick_search_pending_email_failed');
  const row = (data ?? []).find((r) => (r.email as string | null)?.trim().toLowerCase() === email);
  if (!row) return null;
  const run = one(row.run as Embedded<{ company_name: string | null }>);
  return {
    fullName: (row.full_name as string | null) ?? null,
    companyName: run?.company_name ?? null,
    candidateId: (row.id as string | null) ?? null,
  };
}

async function findSellUpContactByEmail(admin: SupabaseClient, email: string): Promise<KnownContactMatch | null> {
  const { data, error } = await admin
    .from('contacts')
    .select('id, full_name, email, account:account_id ( name )')
    .is('archived_at', null)
    .ilike('email', escapeLikeValue(email))
    .limit(5);
  if (error) throw new Error('linkedin_search_sellup_email_failed');
  const row = (data ?? []).find((r) => (r.email as string | null)?.trim().toLowerCase() === email);
  if (!row) return null;
  const account = one(row.account as Embedded<{ name: string | null }>);
  return {
    fullName: (row.full_name as string | null) ?? null,
    companyName: account?.name ?? null,
    contactId: (row.id as string | null) ?? null,
  };
}

/** Contacto de SellUp vinculado a ese contacto de HubSpot (Bryan 17-11). */
async function findSellUpContactByHubSpotId(admin: SupabaseClient, hubspotContactId: string): Promise<KnownContactMatch | null> {
  const { data, error } = await admin
    .from('contacts')
    .select('id, full_name, account:account_id ( name )')
    .is('archived_at', null)
    .eq('hubspot_contact_id', hubspotContactId)
    .limit(1);
  if (error) throw new Error('quick_search_sellup_hubspot_id_failed');
  const row = data?.[0];
  if (!row) return null;
  const account = one(row.account as Embedded<{ name: string | null }>);
  return {
    fullName: (row.full_name as string | null) ?? null,
    companyName: account?.name ?? null,
    contactId: (row.id as string | null) ?? null,
  };
}

const KNOWN_CANDIDATE_STATUSES: readonly KnownCandidateStatus[] = ['pending_review', 'approved', 'discarded'];

/**
 * El candidato que ya salió de ese contacto de HubSpot (Bryan 17-11): vinculado a él
 * (`matched_hubspot_contact_id`) o sacado de él (`source = 'hubspot'`). Uno por revisar manda;
 * si no, el más reciente (aprobado o rechazado).
 */
async function findCandidateByHubSpotId(admin: SupabaseClient, hubspotContactId: string): Promise<KnownCandidateMatch | null> {
  // El ID ya viene validado como sólo dígitos: es seguro dentro del filtro `or`.
  if (!/^\d+$/.test(hubspotContactId)) return null;
  const { data, error } = await admin
    .from('contact_enrichment_candidates')
    .select('id, status, full_name, created_at, run:enrichment_run_id ( company_name )')
    .or(`matched_hubspot_contact_id.eq.${hubspotContactId},and(source.eq.hubspot,source_contact_id.eq.${hubspotContactId})`)
    .in('status', [...KNOWN_CANDIDATE_STATUSES])
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) throw new Error('quick_search_candidate_hubspot_id_failed');
  const rows = data ?? [];
  const row = rows.find((r) => r.status === 'pending_review') ?? rows[0];
  if (!row) return null;
  const run = one(row.run as Embedded<{ company_name: string | null }>);
  return {
    fullName: (row.full_name as string | null) ?? null,
    companyName: run?.company_name ?? null,
    candidateId: (row.id as string | null) ?? null,
    status: row.status as KnownCandidateStatus,
  };
}

async function findHubSpotContactMatchByEmail(email: string): Promise<KnownContactMatch | null> {
  const match = await findHubSpotContactByEmail(email);
  if (!match) return null;
  const first = match.properties?.firstname?.trim() ?? '';
  const last = match.properties?.lastname?.trim() ?? '';
  return {
    fullName: `${first} ${last}`.trim() || null,
    companyName: null,
    hubspotContactId: match.id?.trim() || null,
  };
}

/**
 * La cuenta de SellUp que tomaría la solicitud para esta empresa: el mismo orden que
 * `resolveAccountForEnrichmentRequest` (id de SellUp; si viene de HubSpot, su id y luego el
 * dominio). Sólo lee.
 */
async function findLinkedSellUpAccount(
  admin: SupabaseClient,
  internalUserId: string,
  company: CompanyCandidate,
): Promise<LinkedSellUpAccount | null> {
  let accountId = company.sellupAccountId ?? null;
  const hubspotCompanyId = company.hubspotCompanyId?.trim();
  if (!accountId && hubspotCompanyId) {
    const lookup = buildHubSpotAccountResolutionDeps(admin, internalUserId, 'contact_enrichment_request');
    accountId = (await lookup.findByHubspotId(hubspotCompanyId))?.id ?? null;
    const domain = !accountId && company.domain ? normalizeAccountDomain(company.domain) : null;
    if (domain) accountId = (await lookup.findByDomain(domain))?.id ?? null;
  }
  if (!accountId) return null;
  const { data, error } = await admin
    .from('accounts')
    .select('id, name, domain, country')
    .eq('id', accountId)
    .maybeSingle();
  if (error) throw new Error('quick_search_linked_account_failed');
  if (!data) return null;
  return {
    id: data.id as string,
    name: (data.name as string | null) ?? company.name,
    domain: (data.domain as string | null) ?? null,
    country: (data.country as string | null) ?? null,
  };
}

// ── Acción ────────────────────────────────────────────────────────────────────

export type ContactQuickSearchResult =
  | { status: 'disabled' }
  | { status: 'invalid_input'; message: string }
  | {
      status: 'already_known';
      where: HubSpotIdKnownWhere;
      matchedBy: 'linkedin' | 'email' | 'hubspot_id';
      match: { fullName: string | null; companyName: string | null };
      creditsSpent: boolean;
      message: string;
      /** Sólo si está en «Por revisar» y el usuario lo puede ver: para «Abrir candidato». */
      candidateId: string | null;
      /** Sólo si es un contacto de SellUp que el usuario puede tocar: para «Abrir contacto». */
      contactId?: string | null;
      /**
       * Sólo si el correo encontrado ya está en HubSpot: su ID, para «Traer de HubSpot». Volver a
       * buscar con ese ID pasa por la regla de dueño y no gasta créditos.
       */
      hubspotContactId?: string | null;
      /**
       * El contacto de HubSpot es de OTRO vendedor: no se ofrece «Traer de HubSpot» (Andrés 02-12:
       * el botón aparecía y al pulsarlo decía «es de otro vendedor»).
       */
      hubspotOwnedByOtherSeller?: boolean;
    }
  | { status: 'not_found'; message: string; creditsSpent: boolean }
  | { status: 'provider_error'; message: string }
  | {
      /** Se encontró a la persona pero no se pudo guardar (ya hubo gasto si vino de un proveedor). */
      status: 'create_failed';
      entryMode: ContactSearchEntryMode;
      preview: LinkedinSearchPreview;
      message: string;
    }
  | {
      status: 'created';
      entryMode: ContactSearchEntryMode;
      candidateId: string;
      preview: LinkedinSearchPreview;
      /** La empresa asignada (coincidencia única); null ⇒ «Sin empresa asociada». */
      company: { name: string; source: 'sellup' | 'hubspot' } | null;
      /** La empresa asignada no coincide con la que dice la fuente (posible cambio de trabajo). */
      companyMismatch: boolean;
      /**
       * La empresa de HubSpot es de otra persona: se usó la gemela del usuario o quedó «Sin
       * empresa asociada». Texto listo para mostrar; null si no pasó.
       */
      companyNotice?: string | null;
      /** HubSpot no respondió en algún paso (revisión de correo o empresa). */
      hubspotUnavailable: boolean;
    };

const UNEXPECTED_ERROR = 'No pudimos completar la búsqueda. Intenta de nuevo.';

function usageLogger(internalUserId: string, entryMode: ContactSearchEntryMode) {
  return async function logUsage(entry: LinkedinProviderUsage): Promise<void> {
    await logProviderUsage({
      provider_key: entry.provider_key,
      operation_key: entry.operation_key,
      // Créditos: null ⇒ desconocido (se omite, queda NULL), nunca 0. Dólares: créditos ×
      // tarifa activa; la búsqueda de Lusha sigue sin precio (17B.4X.4A) ⇒ NULL.
      ...(entry.credits_used === null ? {} : { credits_used: entry.credits_used }),
      estimated_cost_usd: await estimateLinkedinSearchUsageCostUsd(entry),
      results_returned: entry.results_returned,
      status: entry.status,
      ...(entry.error_code ? { error_code: entry.error_code } : {}),
      triggered_by: internalUserId,
      agent_key: 'agent2a',
      agent_step: 'identificar_contacto',
      // Sin la URL de LinkedIn ni el correo: datos personales.
      metadata: { entry_mode: entryMode, hito: 'AGENT2A-LINKEDIN-EMAIL-REVIEW-INLINE' },
    });
  };
}

/**
 * Misma regla de dueño que «Primero HubSpot»: un contacto de otro vendedor activo no se ofrece.
 * Sin dueño ⇒ se ofrece sin preguntar a nadie.
 */
/** Ficha de SellUp vinculada a una empresa de HubSpot (por su ID), y si el usuario la puede tocar. */
const companyInSellUpDeps: Pick<HubSpotContactOfferDeps, 'findAccountIdByHubSpotCompanyId' | 'canActOnAccount'> = {
  async findAccountIdByHubSpotCompanyId(hubspotCompanyId) {
    const { data, error } = await getServiceRoleClient()
      .from('accounts')
      .select('id')
      .eq('hubspot_company_id', hubspotCompanyId)
      .is('archived_at', null)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error('quick_search_account_by_hubspot_company_failed');
    return (data?.id as string | undefined) ?? null;
  },
  canActOnAccount,
};

async function isOfferableForUser(
  internalUserId: string,
  ownerId: string | null,
  associatedCompanyId: string | null = null,
  associatedCompanyIds: readonly string[] | null = null,
): Promise<boolean> {
  // AGENT2A-HUBSPOT-CONTACT-OFFER-ACCOUNT-OWNER (QA Prod 02-12, Anto Yannone · BAT): si alguna
  // de sus empresas en HubSpot ya es ficha de SellUp del usuario o su equipo, se ofrece aunque
  // en HubSpot lo tenga otro vendedor (como «Contactos en HubSpot» de la ficha).
  return isHubSpotContactOfferableForUser(
    { ownerId, associatedCompanyId, associatedCompanyIds },
    {
      ...companyInSellUpDeps,
      async isOfferableByOwnerRule(owner, accountId) {
        const ownership = await resolveHubSpotFirstOwnership(internalUserId, accountId);
        return isOfferableHubSpotContact(owner, ownership);
      },
    },
  );
}

/**
 * AGENT2A-HUBSPOT-BRING-OWNER-CHECK — «Traer de HubSpot» sólo se ofrece si el contacto es de este
 * vendedor (o libre). Misma regla que la búsqueda por ID. Si HubSpot no responde se sigue
 * ofreciendo: la búsqueda por ID vuelve a comprobar el dueño antes de crear nada.
 */
async function resolveBringFromHubSpotOffer(
  hubspotContactId: string | null,
  internalUserId: string,
): Promise<{ hubspotContactId: string | null; ownedByOtherSeller: boolean }> {
  if (!hubspotContactId) return { hubspotContactId: null, ownedByOtherSeller: false };
  try {
    const profile = await findHubSpotContactProfileById(hubspotContactId);
    if (
      profile &&
      !(await isOfferableForUser(internalUserId, profile.ownerId, profile.associatedCompanyId, profile.associatedCompanyIds))
    ) {
      return { hubspotContactId: null, ownedByOtherSeller: true };
    }
  } catch {
    // HubSpot no respondió: se ofrece igual; el camino por ID decide.
  }
  return { hubspotContactId, ownedByOtherSeller: false };
}

/** ¿El candidato que ya está en «Por revisar» lo puede abrir este usuario? Si no, sin id. */
async function visibleCandidateId(candidateId: string | null | undefined): Promise<string | null> {
  if (!candidateId) return null;
  try {
    const supabase = await createClient();
    return (await canSeeContactCandidate(supabase, candidateId)) ? candidateId : null;
  } catch {
    return null;
  }
}

/** ¿El contacto de SellUp lo puede tocar este usuario? Si no, sin id (ni «Abrir», ni guardado). */
async function visibleContactId(contactId: string | null | undefined): Promise<string | null> {
  if (!contactId) return null;
  try {
    return (await canActOnContact(contactId)) ? contactId : null;
  } catch {
    return null;
  }
}

/**
 * Busca a la persona por su LinkedIn o su correo y, si la encuentra, crea el candidato en
 * «Por revisar» con la empresa resuelta (o sin empresa) en el mismo momento.
 */
export async function searchContactQuickAction(rawInput: unknown): Promise<ContactQuickSearchResult> {
  if (!isContactEnrichmentLinkedInSearchEnabled()) return { status: 'disabled' };
  const input = detectContactSearchInput(rawInput);
  if (input.kind === 'empty') return { status: 'invalid_input', message: CONTACT_SEARCH_INPUT_COPY.empty };
  if (input.kind === 'unknown') return { status: 'invalid_input', message: CONTACT_SEARCH_INPUT_COPY.unknown };
  if (input.kind === 'hubspot_company_link') {
    return { status: 'invalid_input', message: CONTACT_SEARCH_INPUT_COPY.hubspotCompanyLink };
  }

  const { internalUserId } = await requireActiveUserForEnrichment();
  const admin = getServiceRoleClient();
  const nowIso = () => new Date().toISOString();

  // 1. Buscar.
  let found: LinkedinSearchResult | EmailSearchResult | HubSpotIdSearchResult;
  try {
    if (input.kind === 'linkedin') {
      found = await searchContactByLinkedin(input.raw, {
        isEnabled: isContactEnrichmentLinkedInSearchEnabled,
        findSellUpContactByLinkedin: (slug) => findSellUpContactByLinkedin(admin, slug),
        findPendingCandidateByLinkedin: (slug) => findPendingCandidateByLinkedin(admin, slug),
        lookupApollo: (url) => lookupApolloByLinkedin(url),
        lookupLusha: (url) => lookupLushaByLinkedin(url),
        findSellUpContactByEmail: (email) => findSellUpContactByEmail(admin, email),
        // AGENT2A-LINKEDIN-SEARCH-ATTACH-EXISTING: «Por revisar» por correo, antes que HubSpot.
        findPendingCandidateByEmail: (email) => findPendingCandidateByEmail(admin, email),
        // Decisión de Bryan (29-10): el duplicado por correo contra HubSpot sigue como estaba.
        findHubSpotContactByEmail: findHubSpotContactMatchByEmail,
        logUsage: usageLogger(internalUserId, 'linkedin_single'),
        nowIso,
      });
    } else if (input.kind === 'hubspot_contact_id') {
      // Bryan 17-11: sólo SellUp y HubSpot, nunca un proveedor (cero créditos).
      found = await searchContactByHubSpotId(input.id, {
        isEnabled: isContactEnrichmentLinkedInSearchEnabled,
        findSellUpContactByHubSpotId: (id) => findSellUpContactByHubSpotId(admin, id),
        findCandidateByHubSpotId: (id) => findCandidateByHubSpotId(admin, id),
        findHubSpotContactById: (id) => findHubSpotContactProfileById(id),
        isHubSpotContactOfferable: (contact) =>
          isOfferableForUser(internalUserId, contact.ownerId, contact.associatedCompanyId, contact.associatedCompanyIds),
        findSellUpContactByEmail: (email) => findSellUpContactByEmail(admin, email),
        findPendingCandidateByEmail: (email) => findPendingCandidateByEmail(admin, email),
        findSellUpContactByLinkedin: (slug) => findSellUpContactByLinkedin(admin, slug),
        findPendingCandidateByLinkedin: (slug) => findPendingCandidateByLinkedin(admin, slug),
        nowIso,
      });
    } else {
      found = await searchContactByEmail(input.email, {
        isEnabled: isContactEnrichmentLinkedInSearchEnabled,
        findSellUpContactByEmail: (email) => findSellUpContactByEmail(admin, email),
        findPendingCandidateByEmail: (email) => findPendingCandidateByEmail(admin, email),
        findHubSpotContactByEmail: (email) => findHubSpotContactProfileByEmail(email),
        isHubSpotContactOfferable: (contact) =>
          isOfferableForUser(internalUserId, contact.ownerId, contact.associatedCompanyId, contact.associatedCompanyIds),
        lookupApollo: (email) => lookupApolloByEmail(email),
        lookupLusha: (email) => lookupLushaByEmail(email),
        findSellUpContactByLinkedin: (slug) => findSellUpContactByLinkedin(admin, slug),
        findPendingCandidateByLinkedin: (slug) => findPendingCandidateByLinkedin(admin, slug),
        logUsage: usageLogger(internalUserId, 'email_single'),
        nowIso,
      });
    }
  } catch {
    // Nunca se reenvía el mensaje crudo: podría citar la URL o el correo.
    return { status: 'provider_error', message: UNEXPECTED_ERROR };
  }

  if (found.status === 'invalid_url') return { status: 'invalid_input', message: found.message };
  if (found.status === 'already_known') {
    const candidateId =
      found.where === 'sellup_pending_candidate' ? await visibleCandidateId(found.match.candidateId) : null;
    const contactId = found.where === 'sellup_contact' ? await visibleContactId(found.match.contactId) : null;
    // AGENT2A-LINKEDIN-SEARCH-ATTACH-EXISTING — el LinkedIn buscado se guarda en quien ya existía
    // (sin avisarlo en el chat). Sólo si el usuario puede ver/tocar ese registro.
    const searchedLinkedinUrl = 'searchedLinkedinUrl' in found ? found.searchedLinkedinUrl : undefined;
    if (searchedLinkedinUrl) {
      if (candidateId) await attachSearchedLinkedinToPendingCandidate(candidateId, searchedLinkedinUrl);
      else if (contactId) await attachSearchedLinkedinToSellUpContact(contactId, searchedLinkedinUrl);
    }
    const hubspotOffer = await resolveBringFromHubSpotOffer(
      found.where === 'hubspot_contact' && found.matchedBy === 'email' ? (found.match.hubspotContactId ?? null) : null,
      internalUserId,
    );
    const hubspotContactId = hubspotOffer.hubspotContactId;
    return {
      status: 'already_known',
      where: found.where,
      matchedBy: found.matchedBy,
      match: { fullName: found.match.fullName, companyName: found.match.companyName },
      creditsSpent: found.creditsSpent,
      message: found.message,
      candidateId,
      contactId,
      hubspotContactId,
      // Correo o ID: el núcleo ya lo frenó por dueño; el chat da la misma salida.
      ...(hubspotOffer.ownedByOtherSeller ||
      (found.where === 'hubspot_contact' &&
        (found.message === EMAIL_SEARCH_COPY.hubspotOtherSeller ||
          found.message === HUBSPOT_ID_SEARCH_COPY.hubspotOtherSeller))
        ? { hubspotOwnedByOtherSeller: true }
        : {}),
    };
  }
  if (found.status !== 'found') return found;

  const { data, preview } = found;

  // 2. Empresa: HubSpot primero, luego SellUp; sólo coincidencia única.
  const resolution = await resolveQuickSearchCompany(
    {
      // Dueña 02-12 (caso BAT): de sus empresas en HubSpot, la que ya es ficha del usuario.
      hubspotCompanyId: data.hubspotContact
        ? await pickHubSpotCompanyForCandidate(data.hubspotContact, companyInSellUpDeps)
        : null,
      companyDomain: data.profile.providerCompanyDomain,
      companyName: data.profile.providerCompanyName,
      email: data.profile.email,
    },
    {
      getHubSpotCompanyById: defaultGetHubSpotCompanyById,
      searchHubSpotByDomain: (domain) => defaultSearchHubSpot({ domain }),
      searchHubSpotByName: (name) => defaultSearchHubSpot({ name }),
      searchSellUpByDomain: defaultSearchByDomain,
      searchSellUpByName: defaultSearchByName,
      toHubSpotCandidate: (match) => hubspotMatchToCandidate(match, 1),
      toSellUpCandidate: (match) => sellupMatchToCandidate(match, 1),
    },
  ).catch(() => ({ status: 'none' as const, hubspotUnavailable: true }));
  const resolvedCompany = resolution.status === 'resolved' ? resolution.company : null;

  // 2b. Empresa de otra persona (duplicada por país): su gemela del usuario o «Sin empresa».
  const scope = await keepQuickSearchCompanyInScope(resolvedCompany, {
    findLinkedAccount: (candidate) => findLinkedSellUpAccount(admin, internalUserId, candidate),
    canActOnAccount,
    searchSellUpByName: defaultSearchByName,
    toSellUpCandidate: (match) => sellupMatchToCandidate(match, 1),
  }).catch(() => ({ status: 'kept' as const, company: resolvedCompany }));
  const company = scope.status === 'unassigned' ? null : scope.company;
  const companyMatchedBy =
    scope.status === 'swapped'
      ? ('sellup_in_scope_sibling' as const)
      : resolution.status === 'resolved' && company
        ? resolution.matchedBy
        : null;
  const companyNotice = describeQuickSearchCompanyScope(scope);
  const companyScopeNote =
    scope.status !== 'kept' && companyNotice ? { outOfScope: scope.outOfScope, message: companyNotice } : null;

  // 3. Crear el candidato (siempre, con o sin empresa).
  const agentRunByRun = new Map<string, string | null>();
  try {
    const created = await createQuickSearchCandidate(
      { data, company, companyMatchedBy, companyScopeNote },
      {
        findPendingCandidateByLinkedin: (slug) => findPendingCandidateByLinkedin(admin, slug),
        findPendingCandidateByEmail: (email) => findPendingCandidateByEmail(admin, email),
        createRequest: (selected) => createContactEnrichmentRequestAction(selected),
        async loadRequestAccountId(requestId) {
          const { data: request, error } = await admin
            .from('contact_enrichment_requests')
            .select('account_id')
            .eq('id', requestId)
            .maybeSingle();
          if (error) return null;
          return (request?.account_id as string | null | undefined) ?? null;
        },
        async createRun({ requestId, provider }) {
          const attempt = await createContactEnrichmentAttempt({
            requestId,
            attemptOrder: 1,
            intendedProvider: provider,
            triggeredBy: internalUserId,
          });
          if ((attempt.status !== 'created' && attempt.status !== 'already_exists') || !attempt.attemptId) {
            return { runId: null };
          }
          agentRunByRun.set(attempt.attemptId, attempt.agentRunId ?? null);
          return { runId: attempt.attemptId };
        },
        async insertCandidate(row) {
          const { data: inserted, error } = await admin
            .from('contact_enrichment_candidates')
            .insert(row)
            .select('id')
            .single();
          if (error || !inserted) return { candidateId: null };
          return { candidateId: inserted.id as string };
        },
        async finalizeRun({ runId, entryMode, source, providersCalled, creditsSpent, companyConsistency, companyMatchedBy }) {
          const { data: current } = await admin
            .from('contact_enrichment_runs')
            .select('summary')
            .eq('id', runId)
            .maybeSingle();
          const summary = (current?.summary as Record<string, unknown> | null) ?? {};
          await admin
            .from('contact_enrichment_runs')
            .update({
              status: 'ready_for_review',
              providers_used: providersCalled,
              summary: {
                ...summary,
                entry_mode: entryMode,
                totalCandidates: 1,
                candidates_created: 1,
                candidate_provider: source,
                // El gasto se registró al buscar (provider_usage_logs); aquí sólo el total.
                credits_spent_at_search: creditsSpent,
                company_consistency: companyConsistency,
                company_auto_assignment: companyMatchedBy ?? 'unassigned',
                hito: 'AGENT2A-LINKEDIN-EMAIL-REVIEW-INLINE',
              },
              updated_at: new Date().toISOString(),
            })
            .eq('id', runId);
          const agentRunId = agentRunByRun.get(runId);
          if (agentRunId) {
            await updateAgentRun(agentRunId, {
              status: 'completed',
              results_generated: 1,
              finished_at: new Date().toISOString(),
            });
          }
        },
      },
    );

    if (!created.ok) {
      if (created.error === 'already_pending') {
        // Entró a «Por revisar» por otro camino mientras se buscaba: también se le guarda el
        // LinkedIn buscado (AGENT2A-LINKEDIN-SEARCH-ATTACH-EXISTING).
        const attachOnRace = async (visibleId: string | null): Promise<string | null> => {
          if (visibleId && data.entryMode === 'linkedin_single' && data.linkedinUrl) {
            await attachSearchedLinkedinToPendingCandidate(visibleId, data.linkedinUrl);
          }
          return visibleId;
        };
        const pending =
          (data.linkedinSlug ? await findPendingCandidateByLinkedin(admin, data.linkedinSlug) : null) ??
          (data.profile.email ? await findPendingCandidateByEmail(admin, data.profile.email) : null);
        return {
          status: 'already_known',
          where: 'sellup_pending_candidate',
          matchedBy:
            data.entryMode === 'email_single' ? 'email' : data.entryMode === 'hubspot_id_single' ? 'hubspot_id' : 'linkedin',
          match: { fullName: pending?.fullName ?? preview.fullName, companyName: pending?.companyName ?? null },
          creditsSpent: data.providersCalled.length > 0,
          message: created.message,
          candidateId: await attachOnRace(await visibleCandidateId(pending?.candidateId)),
        };
      }
      return { status: 'create_failed', entryMode: data.entryMode, preview, message: created.message };
    }

    return {
      status: 'created',
      entryMode: data.entryMode,
      candidateId: created.candidateId,
      preview,
      company:
        created.company && (created.company.source === 'sellup' || created.company.source === 'hubspot')
          ? { name: created.company.name, source: created.company.source }
          : null,
      companyMismatch: created.companyConsistency?.status === 'possible_mismatch',
      companyNotice,
      hubspotUnavailable: found.hubspotCheck === 'unavailable' || resolution.hubspotUnavailable,
    };
  } catch {
    return { status: 'create_failed', entryMode: data.entryMode, preview, message: UNEXPECTED_ERROR };
  }
}
