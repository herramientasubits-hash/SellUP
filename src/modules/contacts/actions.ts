'use server';

import { canActOnAccount, canActOnContact, OUT_OF_SCOPE_MESSAGE } from '@/modules/access/record-scope.server';
import { createClient } from '@/lib/supabase/server';
import { getVisibleSince } from '@/lib/visible-since';
import { readAllAccountRows } from '@/modules/accounts/account-rows-read';
import { redirect } from 'next/navigation';
import { isCommercialScopeEnabled } from '@/lib/feature-flags.server';
import { resolveCommercialScope } from '@/modules/access/commercial-scope';
import { resolveScopedUserIds } from '@/modules/access/commercial-scope-logic';
import {
  contactAccountScopeOrClause,
  isContactAccountInScope,
  type ContactAccountOwnership,
} from './contact-scope';
import type {
  Contact,
  ContactAuditEntry,
  ContactsSummary,
  CreateContactInput,
  UpdateContactInput,
  ContactStatus,
} from './types';
import {
  buildManualContactPhoneEditPatch,
  resolveManualContactPhoneEdit,
} from './contact-phone-provenance';
import type { SyncContactToHubSpotResult } from './contact-hubspot-sync-core';
import {
  runContactHubSpotAutoPhoneUpdateWired,
  runContactHubSpotSyncWired,
} from './contact-hubspot-sync-runner';
import type { ContactAutoPhoneUpdateReport } from './contact-hubspot-auto-phone-update-core';
import { logContactAudit } from './contact-audit.server';
import { requireActiveActor } from '@/modules/contact-enrichment/current-actor.server';
import { loadDirectoryUsers } from '@/modules/access/user-directory.server';

// ============================================================
// Auth helpers
// ============================================================

async function requireActiveUser(): Promise<{ internalUserId: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const { data: internalUser } = await supabase
    .from('internal_users')
    .select('id')
    .eq('auth_user_id', user.id)
    .eq('access_status', 'active')
    .single();

  if (!internalUser) redirect('/login');
  return { internalUserId: internalUser.id };
}

async function requireAdmin(): Promise<{ internalUserId: string }> {
  // Respeta «Ver como…»: mientras se prueba otro rol no se actúa como admin.
  const actor = await requireActiveActor();
  if (!actor.isAdmin) {
    throw new Error('Acceso restringido: se requiere rol admin');
  }
  return { internalUserId: actor.internalUserId };
}

/** Archivar es sólo de admin y va por `archiveContact`: ni el cambio de estado ni la edición lo hacen. */
const ARCHIVE_ONLY_VIA_ARCHIVE_MESSAGE = 'Sólo un administrador puede archivar contactos (usa «Archivar contacto»).';

// ============================================================
// Commercial scope
// ============================================================

/**
 * internal_users.ids whose accounts' contacts the current user may see — same
 * contract as `resolveAccountScopeIds` in Empresas:
 *  - `null` → no constraint (flag off, or admin / view-all).
 *  - `[]`   → see nothing.
 *  - `[ids]`→ contacts whose account is owned/created by these ids.
 */
async function resolveContactScopeIds(): Promise<string[] | null> {
  if (!isCommercialScopeEnabled()) return null;
  const scope = await resolveCommercialScope();
  if (!scope) return []; // authenticated-but-no-scope → see nothing, never all
  return resolveScopedUserIds(scope);
}

/**
 * Whether the current user may see the contacts of `accountId`. These actions
 * are callable from the client with any id, so the account's own scope check
 * (getAccountById) is not enough on its own.
 */
async function canSeeAccountContacts(
  supabase: Awaited<ReturnType<typeof createClient>>,
  accountId: string,
): Promise<boolean> {
  const scopeIds = await resolveContactScopeIds();
  if (scopeIds === null) return true;
  if (scopeIds.length === 0) return false;

  const { data, error } = await supabase
    .from('accounts')
    .select('owner_id, created_by')
    .eq('id', accountId)
    .maybeSingle();
  if (error) throw new Error(`canSeeAccountContacts: ${error.message}`);
  return isContactAccountInScope(data as ContactAccountOwnership | null, scopeIds);
}

// ============================================================
// Validaciones puras
// ============================================================
//
// Se IMPORTAN, no se reexportan. Este módulo lleva `'use server'`, y Next
// convierte en Server Action todo lo que salga de él exigiendo que sea una
// función async; `checkAccountActiveForContact` es una función SÍNCRONA y pura.
// Quien la necesite —los tests incluidos— la toma de `./account-active-guard`,
// que es donde vive y donde ya la buscan.

import {
  HUBSPOT_SYNC_STALE_SOURCES,
  markContactHubSpotSyncStaleForPhoneChange,
} from './contact-hubspot-sync-state';
import { checkAccountActiveForContact } from './account-active-guard';

import { findContactDuplicate, dedupErrorMessage } from './contact-dedup';
export type { ExistingContactForDedup, ContactDedupInput, DedupMatch } from './contact-dedup';

// ============================================================
// Utilidades
// ============================================================

function buildFullName(firstName?: string, lastName?: string, explicitFullName?: string): string {
  if (explicitFullName?.trim()) return explicitFullName.trim();
  const parts = [firstName?.trim(), lastName?.trim()].filter(Boolean);
  return parts.join(' ');
}

function sanitizeEmail(email?: string): string | null {
  if (!email?.trim()) return null;
  const trimmed = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return null;
  return trimmed;
}

// ============================================================
// getAllContacts — vista global
// ============================================================

export interface ContactListItem extends Contact {
  account_name: string | null;
  /**
   * AGENT2-CONTACTS-TABLE-COLUMNS: datos de la empresa para las columnas del grupo «Empresa»
   * de la tabla (las mismas que ofrece «Por revisar»). Vienen de la cuenta SellUp.
   */
  account_domain: string | null;
  account_website: string | null;
  account_country: string | null;
  account_hubspot_company_id: string | null;
}

/** Lo que la lista lee de la cuenta de cada contacto. */
const CONTACT_LIST_ACCOUNT_FIELDS = 'name, domain, website, country, hubspot_company_id';

interface ContactListAccountEmbed {
  name: string | null;
  domain: string | null;
  website: string | null;
  country: string | null;
  hubspot_company_id: string | null;
}

export async function getAllContacts(): Promise<ContactListItem[]> {
  await requireActiveUser();
  const scopeIds = await resolveContactScopeIds();
  if (scopeIds !== null && scopeIds.length === 0) return [];

  const supabase = await createClient();

  // With a scope, the account embed becomes an inner join filtered by the
  // account's owner/creator, so only contacts of visible companies come back.
  //
  // Sin tope (16-12; antes 500): la búsqueda y los filtros de la tabla y ⌘K corren en el
  // navegador, así que necesitan todos. Se leen de a 1.000.
  const visibleSince = getVisibleSince();
  const readPage = (from: number, to: number) => {
    let query = supabase
      .from('contacts')
      .select(
        scopeIds
          ? `*, account:account_id!inner ( ${CONTACT_LIST_ACCOUNT_FIELDS}, owner_id, created_by )`
          : `*, account:account_id ( ${CONTACT_LIST_ACCOUNT_FIELDS} )`,
      )
      .is('archived_at', null);
    // Corte de visibilidad: los contactos de antes de la entrega siguen guardados (banco de
    // contactos de las empresas archivadas) pero no aparecen en la lista.
    if (visibleSince) query = query.gte('created_at', visibleSince);
    if (scopeIds) {
      query = query.or(contactAccountScopeOrClause(scopeIds), { referencedTable: 'account' });
    }
    return query.order('created_at', { ascending: false }).order('id', { ascending: true }).range(from, to);
  };

  const { rows, error } = await readAllAccountRows<Contact & { account: ContactListAccountEmbed | null }>(readPage);

  if (error) throw new Error(`getAllContacts: ${error.message}`);

  return rows.map((row) => {
    const { account } = row;
    return {
      ...row,
      account_name: account?.name ?? null,
      account_domain: account?.domain ?? null,
      account_website: account?.website ?? null,
      account_country: account?.country ?? null,
      account_hubspot_company_id: account?.hubspot_company_id ?? null,
    };
  });
}

// ============================================================
// getContactsByAccount
// ============================================================

export async function getContactsByAccount(accountId: string): Promise<Contact[]> {
  await requireActiveUser();
  const supabase = await createClient();
  if (!(await canSeeAccountContacts(supabase, accountId))) return [];

  const { data, error } = await supabase
    .from('contacts')
    .select('*')
    .eq('account_id', accountId)
    .order('is_primary', { ascending: false })
    .order('created_at', { ascending: true });

  if (error) throw new Error(`getContactsByAccount: ${error.message}`);
  return (data ?? []) as Contact[];
}

// ============================================================
// getContactsSummary
// ============================================================

export async function getContactsSummary(accountId: string): Promise<ContactsSummary> {
  await requireActiveUser();
  const supabase = await createClient();
  const inScope = await canSeeAccountContacts(supabase, accountId);

  const { data, error } = inScope
    ? await supabase
        .from('contacts')
        .select('contact_status, role_in_account, is_primary')
        .eq('account_id', accountId)
    : { data: [], error: null };

  if (error) throw new Error(`getContactsSummary: ${error.message}`);

  const rows = data ?? [];
  return {
    total: rows.length,
    decision_makers: rows.filter((r) => r.role_in_account === 'decision_maker').length,
    champions: rows.filter((r) => r.role_in_account === 'champion').length,
    primary: rows.filter((r) => r.is_primary).length,
    inactive_or_archived: rows.filter((r) =>
      ['inactive', 'archived', 'left_company', 'do_not_contact'].includes(r.contact_status),
    ).length,
  };
}

// ============================================================
// getContactById
// ============================================================

export async function getContactById(id: string): Promise<Contact | null> {
  await requireActiveUser();
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('contacts')
    .select('*, scope_account:account_id ( owner_id, created_by )')
    .eq('id', id)
    .single();

  if (error) {
    if (error.code === 'PGRST116') return null;
    throw new Error(`getContactById: ${error.message}`);
  }

  // Enforce scope on direct id access: a non-admin must not open a contact of
  // a company outside their scope by guessing its id.
  const { scope_account: scopeAccount, ...contact } = data as unknown as Contact & {
    scope_account: ContactAccountOwnership | null;
  };
  const scopeIds = await resolveContactScopeIds();
  if (!isContactAccountInScope(scopeAccount, scopeIds)) return null;

  return contact as Contact;
}

// ============================================================
// createContact
// ============================================================

export async function createContact(
  input: CreateContactInput,
): Promise<{ success: true; id: string } | { success: false; error: string }> {
  const { internalUserId } = await requireActiveUser();
  const supabase = await createClient();

  if (!input.account_id) return { success: false, error: 'account_id es requerido' };
  if (!(await canActOnAccount(input.account_id))) return { success: false, error: OUT_OF_SCOPE_MESSAGE };

  const { data: account } = await supabase
    .from('accounts')
    .select('id, archived_at, pipeline_status')
    .eq('id', input.account_id)
    .single();

  const accountCheck = checkAccountActiveForContact(
    account as { archived_at: string | null; pipeline_status: string } | null,
  );
  if (!accountCheck.ok) return { success: false, error: accountCheck.error };

  const fullName = buildFullName(input.first_name, input.last_name, input.full_name);
  if (!fullName) return { success: false, error: 'El nombre completo es requerido' };

  const email = sanitizeEmail(input.email);

  // ── Deduplicación server-side (Hito 17A.7D) ─────────────────────
  const { data: existingContacts } = await supabase
    .from('contacts')
    .select('id, email, linkedin_url, full_name')
    .eq('account_id', input.account_id)
    .is('archived_at', null);

  const dupMatch = findContactDuplicate(
    { email: input.email, linkedin_url: input.linkedin_url, full_name: fullName },
    existingContacts ?? [],
  );
  if (dupMatch) return { success: false, error: dedupErrorMessage(dupMatch.matchedBy) };
  // ────────────────────────────────────────────────────────────────

  const isPrimary = input.is_primary ?? false;

  if (isPrimary) {
    await supabase
      .from('contacts')
      .update({ is_primary: false })
      .eq('account_id', input.account_id)
      .eq('is_primary', true);
  }

  const payload = {
    account_id: input.account_id,
    first_name: input.first_name?.trim() || null,
    last_name: input.last_name?.trim() || null,
    full_name: fullName,
    email,
    // 4O-H0.5 — el número y su procedencia entran en el MISMO INSERT, con el contrato
    // que ya usa `updateContact`: un teléfono tecleado por un humano es `'manual'` y no
    // arrastra metadata de proveedor. Sin teléfono, la tupla entera queda NULL (no hay
    // dato del que declarar origen). Antes de H0.5 el INSERT escribía `phone` y dejaba
    // `phone_source` en NULL, es decir «se desconoce»: un teléfono demostrablemente
    // manual quedaba indistinguible de uno sin procedencia conocida.
    // NO se declara nada sobre `mobile_phone`: esa columna sigue sin procedencia propia
    // (`MOBILE_PHONE_PROVENANCE_PENDING`) y `phone_source` describe `phone`, no a ella.
    ...buildManualContactPhoneEditPatch(input.phone?.trim() || null),
    mobile_phone: input.mobile_phone?.trim() || null,
    linkedin_url: input.linkedin_url?.trim() || null,
    job_title: input.job_title?.trim() || null,
    department: input.department?.trim() || null,
    seniority: input.seniority || null,
    role_in_account: input.role_in_account || null,
    contact_status: (input.contact_status ?? 'active') as ContactStatus,
    source: 'manual' as const,
    is_primary: isPrimary,
    notes: input.notes?.trim() || null,
    created_by: internalUserId,
    updated_by: internalUserId,
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
  };

  const { data, error } = await supabase.from('contacts').insert(payload).select('id').single();
  if (error) return { success: false, error: error.message };

  await logContactAudit({
    contactId: data.id,
    accountId: input.account_id,
    actorUserId: internalUserId,
    actionType: 'contact_created',
    details: { full_name: fullName, source: 'manual' },
  });

  if (isPrimary) {
    await logContactAudit({
      contactId: data.id,
      accountId: input.account_id,
      actorUserId: internalUserId,
      actionType: 'contact_primary_changed',
      details: { is_primary: true },
    });
  }

  return { success: true, id: data.id };
}

// ============================================================
// createOrLinkContactFromHubSpot — «Traer a SellUp» desde la consulta de HubSpot
// ============================================================

export interface HubSpotContactImportInput {
  account_id: string;
  hubspot_contact_id: string;
  first_name: string | null;
  last_name: string | null;
  full_name: string;
  email: string | null;
  linkedin_url: string | null;
  job_title: string | null;
}

/**
 * Consulta de HubSpot (dueña 17-11): trae a SellUp un contacto que sólo estaba en HubSpot.
 *
 * Escribe SÓLO identidad y el vínculo con HubSpot: nunca teléfono (ni `phone_source` ni el
 * móvil). Un número de HubSpot no tiene procedencia de proveedor en SellUp y las auditorías
 * de escritores de teléfono (R1 / 4O-E4.1) no admiten escritores nuevos; el teléfono se sigue
 * viendo en la ficha de HubSpot.
 *
 * Si ya hay en la empresa un contacto con ese correo, se le pone el vínculo (si no lo tenía)
 * en vez de duplicarlo.
 */
export async function createOrLinkContactFromHubSpot(
  input: HubSpotContactImportInput,
): Promise<{ success: true; id: string; created: boolean } | { success: false; error: string }> {
  const { internalUserId } = await requireActiveUser();
  const supabase = await createClient();

  if (!input.account_id) return { success: false, error: 'account_id es requerido' };
  if (!/^\d{1,20}$/.test(input.hubspot_contact_id ?? '')) {
    return { success: false, error: 'Ese contacto de HubSpot no es válido.' };
  }
  if (!(await canActOnAccount(input.account_id))) return { success: false, error: OUT_OF_SCOPE_MESSAGE };

  const { data: account } = await supabase
    .from('accounts')
    .select('id, archived_at, pipeline_status')
    .eq('id', input.account_id)
    .single();
  const accountCheck = checkAccountActiveForContact(
    account as { archived_at: string | null; pipeline_status: string } | null,
  );
  if (!accountCheck.ok) return { success: false, error: accountCheck.error };

  const fullName = input.full_name.trim();
  if (!fullName) return { success: false, error: 'El nombre completo es requerido' };
  const email = sanitizeEmail(input.email ?? undefined);

  if (email) {
    const { data: sameEmail } = await supabase
      .from('contacts')
      .select('id, email, hubspot_contact_id')
      .eq('account_id', input.account_id)
      .is('archived_at', null);
    const match = ((sameEmail ?? []) as Array<{ id: string; email: string | null; hubspot_contact_id: string | null }>).find(
      (c) => c.email?.trim().toLowerCase() === email,
    );
    if (match) {
      if (!match.hubspot_contact_id) {
        await supabase
          .from('contacts')
          .update({ hubspot_contact_id: input.hubspot_contact_id, updated_by: internalUserId })
          .eq('id', match.id)
          .is('hubspot_contact_id', null);
      }
      return { success: true, id: match.id, created: false };
    }
  }

  const { data, error } = await supabase
    .from('contacts')
    .insert({
      account_id: input.account_id,
      first_name: input.first_name?.trim() || null,
      last_name: input.last_name?.trim() || null,
      full_name: fullName,
      email,
      linkedin_url: input.linkedin_url?.trim() || null,
      job_title: input.job_title?.trim() || null,
      contact_status: 'active' as ContactStatus,
      source: 'hubspot' as const,
      hubspot_contact_id: input.hubspot_contact_id,
      is_primary: false,
      created_by: internalUserId,
      updated_by: internalUserId,
      metadata: { created_from: 'hubspot_lookup_import', source_hubspot_contact_id: input.hubspot_contact_id },
    })
    .select('id')
    .single();
  if (error || !data) return { success: false, error: error?.message ?? 'No se pudo crear el contacto' };

  await logContactAudit({
    contactId: data.id,
    accountId: input.account_id,
    actorUserId: internalUserId,
    actionType: 'contact_created',
    details: { full_name: fullName, source: 'hubspot', hubspot_contact_id: input.hubspot_contact_id },
  });

  return { success: true, id: data.id, created: true };
}

// ============================================================
// updateContact
// ============================================================

/**
 * CUT-3C — resultado de `updateContact`.
 *
 * `hubspotAutoPhoneUpdate` está deliberadamente FUERA de `success`: `success` describe si el
 * contacto se guardó, y en el momento en que este informe existe eso ya está decidido y escrito.
 * Ninguna pantalla debe leerlo para decidir si la edición falló —un HubSpot caído no es una
 * edición fallida—; está aquí para que la fase automática sea auditable en vez de invisible.
 *
 * Ausente cuando la edición no llegó a escribir (validación, permisos, error de base de datos):
 * sin escritura no hay segunda fase, y afirmar un informe sería inventarlo.
 */
export type UpdateContactActionResult =
  | { success: true; hubspotAutoPhoneUpdate?: ContactAutoPhoneUpdateReport }
  | { success: false; error: string };

export async function updateContact(
  id: string,
  input: UpdateContactInput,
): Promise<UpdateContactActionResult> {
  const { internalUserId } = await requireActiveUser();
  if (input.contact_status === 'archived') {
    return { success: false, error: ARCHIVE_ONLY_VIA_ARCHIVE_MESSAGE };
  }
  const supabase = await createClient();

  const current = await getContactById(id);
  if (!current) return { success: false, error: 'Contacto no encontrado' };

  const roleChanged =
    input.role_in_account !== undefined && input.role_in_account !== current.role_in_account;
  const statusChanged =
    input.contact_status !== undefined && input.contact_status !== current.contact_status;
  const primaryChanged =
    input.is_primary !== undefined && input.is_primary !== current.is_primary;

  if (input.is_primary === true && !current.is_primary) {
    await supabase
      .from('contacts')
      .update({ is_primary: false })
      .eq('account_id', current.account_id)
      .eq('is_primary', true)
      .neq('id', id);
  }

  const fullName = buildFullName(
    input.first_name ?? current.first_name ?? undefined,
    input.last_name ?? current.last_name ?? undefined,
    input.full_name,
  );

  const payload: Partial<Contact> & { updated_by: string } = {
    updated_by: internalUserId,
  };

  if (input.first_name !== undefined) payload.first_name = input.first_name?.trim() || null;
  if (input.last_name !== undefined) payload.last_name = input.last_name?.trim() || null;
  if (fullName !== current.full_name) payload.full_name = fullName;
  if (input.email !== undefined) payload.email = sanitizeEmail(input.email);

  // 4O-E4.1-R1 — el número y su procedencia viajan JUNTOS o no viajan.
  //
  // `contacts.phone_source` es la única evidencia que la supresión de privacidad
  // acepta para borrar el teléfono oficial. Antes de R1 esta acción escribía `phone`
  // sin tocar la procedencia, así que un número tecleado a mano heredaba el
  // `apollo_reveal` / `lusha_reveal` del proveedor y una DSAR posterior lo borraba.
  //
  // El patch va dentro del MISMO `update()` de abajo a propósito: dos escrituras
  // dejarían una ventana con el número nuevo y la procedencia vieja, que es
  // exactamente el estado que borra el dato equivocado. Y la decisión compara con el
  // valor guardado, no con la presencia del campo: el formulario reenvía `phone` en
  // cada guardado, así que reaccionar a la presencia convertiría en `manual` la
  // procedencia de todos los teléfonos de proveedor al editar cualquier otro campo.
  const phoneEdit = resolveManualContactPhoneEdit({
    currentPhone: current.phone,
    inputPhone: input.phone,
  });
  if (phoneEdit.kind === 'replaced' || phoneEdit.kind === 'cleared') {
    Object.assign(payload, phoneEdit.patch);
  }

  // `mobile_phone` NO participa de esta procedencia: no la escribe ningún proveedor
  // y `phone_source` no la describe (4O-E4.1). Se escribe tal cual, como siempre.
  if (input.mobile_phone !== undefined) payload.mobile_phone = input.mobile_phone?.trim() || null;
  if (input.linkedin_url !== undefined) payload.linkedin_url = input.linkedin_url?.trim() || null;
  if (input.job_title !== undefined) payload.job_title = input.job_title?.trim() || null;
  if (input.department !== undefined) payload.department = input.department?.trim() || null;
  if (input.seniority !== undefined) payload.seniority = input.seniority;
  if (input.role_in_account !== undefined) payload.role_in_account = input.role_in_account;
  if (input.contact_status !== undefined) payload.contact_status = input.contact_status;
  if (input.is_primary !== undefined) payload.is_primary = input.is_primary;
  if (input.notes !== undefined) payload.notes = input.notes?.trim() || null;
  if (input.metadata !== undefined) payload.metadata = input.metadata;

  // AGENT2-CONTACT-HUBSPOT-UPDATE-CUT2 — si este guardado cambia el teléfono que HubSpot
  // recibiría y el contacto YA estaba sincronizado, la ficha pasa a `stale`.
  //
  // La decisión la toma la autoridad central, no esta acción: los caminos que tocan el
  // teléfono oficial son varios y una copia de la regla por escritor acabaría con fichas que
  // discrepan sobre si HubSpot está al día.
  //
  // Va DENTRO del mismo `update()` a propósito. Una segunda escritura dejaría una ventana en
  // la que el teléfono nuevo ya está guardado y el estado sigue diciendo `synced`, que es
  // exactamente la mentira que este corte existe para eliminar. Y NO llama a HubSpot: marcar
  // pendiente es un hecho local; enviarlo sigue siendo un clic humano.
  const staleDecision = markContactHubSpotSyncStaleForPhoneChange({
    // La metadata base es la que este guardado va a dejar escrita, no la de la fila: si el
    // formulario trae metadata propia, el bloque debe proyectarse sobre ESA.
    metadata: (payload.metadata ?? current.metadata) as Record<string, unknown> | null,
    hubspotContactId: current.hubspot_contact_id,
    previous: current,
    // La fila TAL COMO QUEDARÁ tras este guardado. Se compone con el spread y no campo a campo
    // a propósito: un campo ausente en el payload es un campo NO tocado, así que hereda el
    // valor guardado y editar el cargo no puede parecer que borra el teléfono.
    next: { ...current, ...payload },
    nowIso: new Date().toISOString(),
    // CUT-3C — este formulario es, literalmente, una persona editando. `user_edit` es lo que
    // ocurrió, y se declara aquí en vez de heredarse de un defecto: el día que este camino
    // dejara de ser el de una persona, el compilador no avisaría de nada si el valor viniera
    // implícito.
    source: HUBSPOT_SYNC_STALE_SOURCES.userEdit,
  });
  if (staleDecision.marked) payload.metadata = staleDecision.metadata;

  const { error } = await supabase.from('contacts').update(payload).eq('id', id);
  if (error) return { success: false, error: error.message };

  // ── CUT-3C · SEGUNDA FASE — PATCH automático hacia HubSpot ────
  //
  // Empieza AQUÍ, después del `if (error)`, y ese orden es todo el corte: en este punto la
  // edición ya está guardada. Nada de lo que ocurra a continuación puede revertirla —no hay
  // transacción abierta que pudiera arrastrarla— y por eso el resultado que se devuelve más
  // abajo sigue siendo `{ success: true }` sea cual sea el desenlace de HubSpot.
  //
  // Es deliberado que el informe NO viaje en el resultado de esta acción. `updateContact` la
  // usan varios formularios y su contrato es «¿se guardó el contacto?»; meter ahí el veredicto
  // de un tercero invitaría a que alguna pantalla lo leyera como un fallo de guardado y le
  // dijera a la persona que su edición no entró. Cuando el PATCH falla, la ficha lo cuenta ella
  // sola: `stale` sobrevive y el badge ofrece «Reintentar actualización».
  //
  // Se dispara SIEMPRE que hubo escritura, sin comprobar nada aquí: el portero se planta solo si
  // no hay vínculo o no hay pendiente —el caso normal—, y duplicar esa comprobación en este
  // sitio crearía una segunda regla capaz de discrepar de la durable.
  const hubspotAutoPhoneUpdate = await runContactHubSpotAutoPhoneUpdateWired(id, {
    actorId: internalUserId,
    nowIso: new Date().toISOString(),
    logAudit: async (entry) => {
      await logContactAudit({
        contactId: entry.contactId,
        accountId: entry.accountId,
        actorUserId: entry.actorUserId,
        actionType: 'contact_updated',
        details: {
          hubspot_sync: {
            mode: entry.mode,
            hubspot_contact_id: entry.hubspotContactId,
            hubspot_company_id: entry.hubspotCompanyId,
            company_association: entry.companyAssociation,
            // Sin esto una fila de auditoría automática sería indistinguible de un clic.
            method: 'auto',
          },
        },
      });
    },
  });

  if (statusChanged) {
    await logContactAudit({
      contactId: id,
      accountId: current.account_id,
      actorUserId: internalUserId,
      actionType: 'contact_status_changed',
      details: { from: current.contact_status, to: input.contact_status },
    });
  } else if (roleChanged) {
    await logContactAudit({
      contactId: id,
      accountId: current.account_id,
      actorUserId: internalUserId,
      actionType: 'contact_role_changed',
      details: { from: current.role_in_account, to: input.role_in_account },
    });
  } else if (primaryChanged) {
    await logContactAudit({
      contactId: id,
      accountId: current.account_id,
      actorUserId: internalUserId,
      actionType: 'contact_primary_changed',
      details: { is_primary: input.is_primary },
    });
  } else {
    await logContactAudit({
      contactId: id,
      accountId: current.account_id,
      actorUserId: internalUserId,
      actionType: 'contact_updated',
      details: {},
    });
  }

  return { success: true, hubspotAutoPhoneUpdate };
}

// ============================================================
// archiveContact
// ============================================================

export async function archiveContact(
  id: string,
): Promise<{ success: true } | { success: false; error: string }> {
  let internalUserId: string;
  try {
    ({ internalUserId } = await requireAdmin());
  } catch {
    return { success: false, error: 'Se requiere rol admin para archivar contactos' };
  }

  const supabase = await createClient();

  const current = await getContactById(id);
  if (!current) return { success: false, error: 'Contacto no encontrado' };

  const { error } = await supabase
    .from('contacts')
    .update({
      archived_at: new Date().toISOString(),
      archived_by: internalUserId,
      contact_status: 'archived' as ContactStatus,
      is_primary: false,
      updated_by: internalUserId,
    })
    .eq('id', id)
    .is('archived_at', null);

  if (error) return { success: false, error: error.message };

  await logContactAudit({
    contactId: id,
    accountId: current.account_id,
    actorUserId: internalUserId,
    actionType: 'contact_archived',
    details: {},
  });

  return { success: true };
}

// ============================================================
// setPrimaryContact
// ============================================================

export async function setPrimaryContact(
  accountId: string,
  contactId: string,
): Promise<{ success: true } | { success: false; error: string }> {
  const { internalUserId } = await requireActiveUser();
  if (!(await canActOnAccount(accountId))) return { success: false, error: OUT_OF_SCOPE_MESSAGE };
  const supabase = await createClient();

  await supabase
    .from('contacts')
    .update({ is_primary: false, updated_by: internalUserId })
    .eq('account_id', accountId)
    .eq('is_primary', true);

  const { error } = await supabase
    .from('contacts')
    .update({ is_primary: true, updated_by: internalUserId })
    .eq('id', contactId)
    .eq('account_id', accountId);

  if (error) return { success: false, error: error.message };

  await logContactAudit({
    contactId,
    accountId,
    actorUserId: internalUserId,
    actionType: 'contact_primary_changed',
    details: { is_primary: true },
  });

  return { success: true };
}

// ============================================================
// changeContactStatus
// ============================================================

export async function changeContactStatus(
  id: string,
  newStatus: ContactStatus,
): Promise<{ success: true } | { success: false; error: string }> {
  const { internalUserId } = await requireActiveUser();
  if (newStatus === 'archived') return { success: false, error: ARCHIVE_ONLY_VIA_ARCHIVE_MESSAGE };
  const supabase = await createClient();

  const current = await getContactById(id);
  if (!current) return { success: false, error: 'Contacto no encontrado' };

  const { error } = await supabase
    .from('contacts')
    .update({ contact_status: newStatus, updated_by: internalUserId })
    .eq('id', id);

  if (error) return { success: false, error: error.message };

  await logContactAudit({
    contactId: id,
    accountId: current.account_id,
    actorUserId: internalUserId,
    actionType: 'contact_status_changed',
    details: { from: current.contact_status, to: newStatus },
  });

  return { success: true };
}

// ============================================================
// getContactAudit
// ============================================================

export async function getContactAudit(contactId: string): Promise<ContactAuditEntry[]> {
  await requireActiveUser();
  // Callable from the client with any id: the contact's own scope check gates it.
  if (!(await getContactById(contactId))) return [];
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('contact_audit')
    .select('*')
    .eq('contact_id', contactId)
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) throw new Error(`getContactAudit: ${error.message}`);
  // La RLS de internal_users sólo deja leer la fila propia: los nombres de quien hizo
  // cada cambio salen del directorio (cliente de servicio), ya comprobado el alcance.
  const rows = (data ?? []) as Array<Record<string, unknown> & { actor_user_id?: string | null }>;
  const people = await loadDirectoryUsers(rows.map((row) => row.actor_user_id ?? null));
  return rows.map((row) => {
    const person = row.actor_user_id ? people.get(row.actor_user_id) : undefined;
    return {
      ...row,
      actor: person ? { full_name: person.fullName, email: person.email ?? '' } : null,
    };
  }) as unknown as ContactAuditEntry[];
}

// ============================================================
// syncContactToHubSpot — Hito 17A.4C
// ============================================================
// Sincronización MANUAL, controlada, uno a uno, de un contacto aprobado hacia
// HubSpot. NO es automática al aprobar. NO hace bulk. NO crea empresas/deals/
// notas. NO llama a Apollo ni toca candidatos. La lógica vive en el core puro
// contact-hubspot-sync-core.ts; aquí se cablean las dependencias reales.

export type { SyncContactToHubSpotResult } from './contact-hubspot-sync-core';

export async function syncContactToHubSpot(
  contactId: string,
): Promise<SyncContactToHubSpotResult> {
  let internalUserId: string;
  try {
    ({ internalUserId } = await requireActiveUser());
  } catch {
    return { ok: false, errorCode: 'UNKNOWN_ERROR', message: 'Sesión no válida.' };
  }
  if (!(await canActOnContact(contactId))) {
    return { ok: false, errorCode: 'UNKNOWN_ERROR', message: OUT_OF_SCOPE_MESSAGE };
  }

  try {
    return await runContactHubSpotSyncWired(contactId, {
      actorId: internalUserId,
      nowIso: new Date().toISOString(),
      // CUT-3B — este camino es, y sigue siendo, el del BOTÓN. Una persona miró la ficha y
      // pulsó: `manual` es literalmente lo que ocurrió, y por eso se declara aquí en vez de
      // heredarse de un valor por defecto que un día podría cambiar bajo los pies.
      method: 'manual',
      logAudit: async (entry) => {
        await logContactAudit({
          contactId: entry.contactId,
          accountId: entry.accountId,
          actorUserId: entry.actorUserId,
          actionType: 'contact_updated',
          details: {
            hubspot_sync: {
              mode: entry.mode,
              hubspot_contact_id: entry.hubspotContactId,
              // `null` en un PATCH: la empresa no participa, y escribir el id de todos modos
              // haría parecer que la asociación se revisó en este intento.
              hubspot_company_id: entry.hubspotCompanyId,
              company_association: entry.companyAssociation,
            },
          },
        });
      },
    });
  } catch {
    // No exponer detalles crípticos/sensibles a la UI (token, payload, HTTP raw).
    return {
      ok: false,
      errorCode: 'HUBSPOT_ERROR',
      message: 'No fue posible sincronizar el contacto con HubSpot.',
    };
  }
}
