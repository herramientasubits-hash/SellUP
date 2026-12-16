'use server';

/**
 * Consulta de HubSpot desde SellUp — «Traer a SellUp» (dueña 17-11).
 *
 * Crea la empresa —y el contacto— en SellUp, vinculados a HubSpot, con la misma
 * resolución que ya usan los agentes (por Company ID, luego por dominio, y si no,
 * nueva). Lo usan el botón «Traer a SellUp» y, antes de seguir, «Buscar contactos» y
 * «Preparar primer contacto» desde una ficha que sólo estaba en HubSpot.
 *
 *  - No escribe en HubSpot.
 *  - Si ya está en SellUp y la lleva alguien fuera del alcance de quien pide, no se
 *    duplica ni se le quita: se dice quién la lleva.
 *
 * Las LECTURAS (buscar, ver, actividad) van por `/api/hubspot-lookup` (`lookup.server.ts`).
 */

import { createClient } from '@/lib/supabase/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { canActOnAccount, canActOnAccountFollowingHubSpot, canActOnContact } from '@/modules/access/record-scope.server';
import { resolveAccountForEnrichmentRequest } from '@/modules/contact-enrichment/request-account-resolution-core';
import { importHubSpotContactAsApprovedCandidate } from '@/modules/contact-enrichment/hubspot-contact-import.server';
import { missingChannelsLabel } from '@/modules/contact-enrichment/hubspot-contact-import-core';
import {
  openHubSpotContactForReviewOnServer,
  rejectHubSpotContactOnServer,
} from '@/modules/contact-enrichment/hubspot-contact-review.server';
import { getContactCandidateSheetFlags, type AccountOtherSourcesSheetFlags } from '@/modules/contact-enrichment/actions';
import { buildHubSpotAccountResolutionDeps } from '@/server/agents/contact-enrichment-toolkit/hubspot-account-resolution-deps';
import { mapCountryToCode } from '@/server/agents/contact-enrichment-toolkit/company-resolver-core';
import {
  isHubSpotObjectId,
  type HubSpotCompanyView,
  type HubSpotContactView,
  type SellUpPresence,
} from '@/server/integrations/hubspot-lookup/hubspot-lookup-core';
import { readHubSpotCompany, readHubSpotContact } from '@/server/integrations/hubspot-lookup/hubspot-lookup.server';
import { lookupUnavailable } from './lookup.server';
import { sellUpPresenceForCompanies, sellUpPresenceForContacts, sellUpPresenceForDomain } from './presence.server';
import type { ImportHubSpotCompanyResult, ImportHubSpotContactResult } from './types';

const NONE: SellUpPresence = { status: 'none' };
const HUBSPOT_DOWN = 'HubSpot no respondió. Vuelve a intentarlo en un momento.';

async function currentInternalUserId(): Promise<string | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase
    .from('internal_users')
    .select('id')
    .eq('auth_user_id', user.id)
    .eq('access_status', 'active')
    .maybeSingle();
  return (data as { id: string } | null)?.id ?? null;
}

function otherOwnerError(name: string | null): string {
  return name
    ? `Esa empresa ya está en SellUp y la lleva ${name}. Pídele que te la asigne.`
    : 'Esa empresa ya está en SellUp y la lleva otra persona. Pide que te la asignen.';
}

async function findAccountIdByHubSpotId(hubspotCompanyId: string): Promise<string | null> {
  const { data } = await createSupabaseAdminClient()
    .from('accounts')
    .select('id')
    .eq('hubspot_company_id', hubspotCompanyId)
    .is('archived_at', null)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  return (data?.id as string | undefined) ?? null;
}

async function importCompany(userId: string, hubspotCompanyId: string): Promise<ImportHubSpotCompanyResult> {
  let company: HubSpotCompanyView | null;
  try {
    company = await readHubSpotCompany(hubspotCompanyId);
  } catch (error) {
    lookupUnavailable(error, 'traer empresa');
    return { success: false, error: HUBSPOT_DOWN };
  }
  if (!company) return { success: false, error: 'Esa empresa ya no existe en HubSpot.' };

  // Ya está en SellUp: se abre la de siempre (o se dice quién la lleva). Nunca se duplica.
  const existing = (await sellUpPresenceForCompanies([hubspotCompanyId])).get(hubspotCompanyId) ?? NONE;
  if (existing.status === 'visible') return { success: true, accountId: existing.id, created: false };
  if (existing.status === 'other_owner') {
    // Si en HubSpot ya la pasaron a quien pide, SellUp actualiza el responsable y se abre.
    const accountId = await findAccountIdByHubSpotId(hubspotCompanyId);
    if (accountId && (await canActOnAccountFollowingHubSpot(accountId))) return { success: true, accountId, created: false };
    return { success: false, error: otherOwnerError(existing.ownerName) };
  }

  // La misma empresa por dominio (sin el ID de HubSpot): si la lleva otra persona, se dice
  // ANTES de tocarla (la resolución le pondría el vínculo y completaría su ficha).
  if (company.domain) {
    const byDomain = await sellUpPresenceForDomain(company.domain);
    if (byDomain.status === 'other_owner') return { success: false, error: otherOwnerError(byDomain.ownerName) };
  }

  const resolution = await resolveAccountForEnrichmentRequest(
    {
      source: 'hubspot',
      sellupAccountId: null,
      hubspotCompanyId,
      name: company.name,
      domain: company.domain,
      countryCode: mapCountryToCode(company.country),
    },
    buildHubSpotAccountResolutionDeps(createSupabaseAdminClient(), userId, 'hubspot_lookup_import'),
  );
  if (!resolution.accountId) {
    console.error('[hubspot-lookup] traer empresa falló:', 'reason' in resolution ? resolution.reason : resolution.outcome);
    return { success: false, error: 'No pudimos traer la empresa a SellUp. Vuelve a intentarlo.' };
  }
  // Se vinculó por dominio a una empresa de otra persona: no se le quita.
  if (!(await canActOnAccountFollowingHubSpot(resolution.accountId))) {
    const again = (await sellUpPresenceForCompanies([hubspotCompanyId])).get(hubspotCompanyId);
    return { success: false, error: otherOwnerError(again?.status === 'other_owner' ? again.ownerName : null) };
  }
  return { success: true, accountId: resolution.accountId, created: resolution.outcome === 'created' };
}

/** Trae la empresa de HubSpot a SellUp (o devuelve la que ya estaba). */
export async function importHubSpotCompany(hubspotCompanyId: string): Promise<ImportHubSpotCompanyResult> {
  const userId = await currentInternalUserId();
  if (!userId) return { success: false, error: 'Tu sesión se cerró. Vuelve a iniciar sesión.' };
  if (!isHubSpotObjectId(hubspotCompanyId)) return { success: false, error: 'Esa empresa de HubSpot no es válida.' };
  return importCompany(userId, hubspotCompanyId);
}

/** El contacto ya está en SellUp: el que se puede abrir, o por qué no. */
async function existingContact(
  hubspotContactId: string,
): Promise<ImportHubSpotContactResult | null> {
  const already = (await sellUpPresenceForContacts([hubspotContactId])).get(hubspotContactId) ?? NONE;
  if (already.status === 'none') return null;
  if (already.status === 'other_owner') {
    return {
      success: false,
      error: already.ownerName
        ? `Ese contacto ya está en SellUp, en una empresa que lleva ${already.ownerName}.`
        : 'Ese contacto ya está en SellUp, en una empresa que lleva otra persona.',
    };
  }
  const { data } = await createSupabaseAdminClient().from('contacts').select('account_id').eq('id', already.id).maybeSingle();
  const accountId = (data as { account_id: string } | null)?.account_id;
  if (!accountId || !(await canActOnContact(already.id))) return null;
  return { success: true, accountId, contactId: already.id, created: false };
}

/**
 * Lo que le falta al contacto ya guardado («correo · teléfono»), para el aviso. El teléfono se
 * mira en `phone`: la aprobación proyecta ahí el principal (y nunca escribe el celular).
 */
async function missingOnContact(contactId: string): Promise<string | null> {
  const { data } = await createSupabaseAdminClient()
    .from('contacts')
    .select('email, linkedin_url, phone')
    .eq('id', contactId)
    .maybeSingle();
  if (!data) return null;
  const r = data as { email: string | null; linkedin_url: string | null; phone: string | null };
  return missingChannelsLabel({ email: r.email, linkedinUrl: r.linkedin_url, hasPhone: Boolean(r.phone?.trim()) });
}

/**
 * Trae el contacto de HubSpot a SellUp, con su empresa. Si el contacto ya está (por su
 * Contact ID o por su correo en esa empresa), se usa el que estaba y se le pone el vínculo.
 *
 * `hubspotCompanyId`: la empresa desde cuya ficha se trae. Un contacto de HubSpot puede
 * estar asociado a varias; queda en la que se estaba mirando, no en su «principal».
 * `sellupAccountId`: la empresa de SellUp abierta (si se trae desde su ficha): queda ahí.
 */
export async function importHubSpotContact(
  hubspotContactId: string,
  hubspotCompanyId?: string | null,
  sellupAccountId?: string | null,
): Promise<ImportHubSpotContactResult> {
  const userId = await currentInternalUserId();
  if (!userId) return { success: false, error: 'Tu sesión se cerró. Vuelve a iniciar sesión.' };
  if (!isHubSpotObjectId(hubspotContactId)) return { success: false, error: 'Ese contacto de HubSpot no es válido.' };

  const already = await existingContact(hubspotContactId);
  if (already) return already;

  let contact: HubSpotContactView | null;
  try {
    contact = await readHubSpotContact(hubspotContactId);
  } catch (error) {
    lookupUnavailable(error, 'traer contacto');
    return { success: false, error: HUBSPOT_DOWN };
  }
  if (!contact) return { success: false, error: 'Ese contacto ya no existe en HubSpot.' };
  const companyId = isHubSpotObjectId(hubspotCompanyId) ? hubspotCompanyId : contact.companyId;
  if (!companyId) {
    return { success: false, error: 'Este contacto no tiene empresa en HubSpot. Asócialo a su empresa en HubSpot y vuelve a intentarlo.' };
  }

  let accountId: string;
  if (sellupAccountId && (await canActOnAccount(sellupAccountId))) {
    accountId = sellupAccountId;
  } else {
    const company = await importCompany(userId, companyId);
    if (!company.success) return company;
    accountId = company.accountId;
  }

  // AGENT2A-HUBSPOT-IMPORT-APPROVED-CANDIDATE (Bryan 17-11): el contacto entra como un candidato
  // de HubSpot aprobado al instante, para que su ficha pueda revelar correo, LinkedIn y teléfono
  // (y enviarlos a HubSpot). Si ya esperaba en «Por revisar», se aprueba ése.
  const saved = await importHubSpotContactAsApprovedCandidate({
    accountId,
    triggeredBy: userId,
    contact: {
      hubspotContactId,
      firstName: contact.firstName,
      lastName: contact.lastName,
      fullName: contact.fullName,
      email: contact.email,
      linkedinUrl: contact.linkedinUrl,
      jobTitle: contact.jobTitle,
    },
  });
  if (!saved.ok) {
    console.error('[hubspot-lookup] crear contacto falló:', saved.error);
    return { success: false, error: saved.error };
  }
  return {
    success: true,
    accountId,
    contactId: saved.contactId,
    created: saved.created,
    missing: await missingOnContact(saved.contactId),
    approvedFromReview: saved.via === 'pending_candidate_approved',
  };
}

// ============================================================================
// AGENT1-HUBSPOT-CONTACTS-REVIEW (Bryan 01-12) — «Contactos en HubSpot» de la empresa con la
// misma interacción que «Contactos de otras fuentes»: abrir para revisar (ficha del 2A, con
// revelar), Aprobar (= «Traer», arriba) y Rechazar con motivo.
// ============================================================================

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_CLOSED = 'Tu sesión se cerró. Vuelve a iniciar sesión.';
const NO_ACCESS = 'No tienes acceso a esta empresa.';

export type OpenHubSpotContactForReviewActionResult =
  | { status: 'candidate'; candidateId: string; flags: AccountOtherSourcesSheetFlags }
  | { status: 'contact'; contactId: string }
  | { status: 'error'; error: string };

/**
 * Clic en el nombre de un contacto de HubSpot en la empresa: devuelve el candidato a revisar.
 * Primero mira si ya hay uno de esa persona en la empresa («Por revisar» o «Posible duplicado»)
 * para no duplicar; si no, lo crea en la corrida interna oculta. Si ya está en SellUp, devuelve
 * el contacto. Abrir no gasta créditos: sólo revelar.
 */
export async function openHubSpotContactForReview(
  accountId: string,
  hubspotContactId: string,
): Promise<OpenHubSpotContactForReviewActionResult> {
  const userId = await currentInternalUserId();
  if (!userId) return { status: 'error', error: SESSION_CLOSED };
  if (typeof accountId !== 'string' || !UUID.test(accountId) || !isHubSpotObjectId(hubspotContactId)) {
    return { status: 'error', error: 'Ese contacto de HubSpot no es válido.' };
  }
  if (!(await canActOnAccount(accountId))) return { status: 'error', error: NO_ACCESS };

  // Ya está en SellUp (en esta u otra empresa que quien mira puede abrir).
  const already = await existingContact(hubspotContactId);
  if (already?.success) return { status: 'contact', contactId: already.contactId };
  if (already && !already.success) return { status: 'error', error: already.error };

  try {
    const opened = await openHubSpotContactForReviewOnServer({ accountId, triggeredBy: userId, hubspotContactId });
    if (opened.status !== 'candidate') return opened;
    return { status: 'candidate', candidateId: opened.candidateId, flags: await getContactCandidateSheetFlags() };
  } catch (error) {
    lookupUnavailable(error, 'revisar contacto');
    return { status: 'error', error: HUBSPOT_DOWN };
  }
}

/** «Rechazar» un contacto de HubSpot desde la empresa: queda en «Rechazados» del 2A. No toca HubSpot. */
export async function rejectHubSpotContactFromAccount(
  accountId: string,
  hubspotContactId: string,
  reason: string,
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const userId = await currentInternalUserId();
  if (!userId) return { ok: false, error: SESSION_CLOSED };
  if (typeof accountId !== 'string' || !UUID.test(accountId) || !isHubSpotObjectId(hubspotContactId)) {
    return { ok: false, error: 'Ese contacto de HubSpot no es válido.' };
  }
  if (!(await canActOnAccount(accountId))) return { ok: false, error: NO_ACCESS };
  const already = await existingContact(hubspotContactId);
  if (already?.success) return { ok: false, error: 'Este contacto ya está en SellUp.' };
  try {
    const result = await rejectHubSpotContactOnServer({
      accountId,
      triggeredBy: userId,
      hubspotContactId,
      reason: typeof reason === 'string' && reason.trim() ? reason.trim() : 'Otro',
    });
    return result.ok ? { ok: true, message: result.message } : { ok: false, error: result.error };
  } catch (error) {
    lookupUnavailable(error, 'rechazar contacto');
    return { ok: false, error: HUBSPOT_DOWN };
  }
}
