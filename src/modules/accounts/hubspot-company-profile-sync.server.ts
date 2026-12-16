// HUBSPOT-ACCOUNT-SYNC-1 — Copiar la ficha de HubSpot a una empresa de SellUp
//
// Cableado de E/S del núcleo `hubspot-company-profile-mapping`: lee la ficha en HubSpot
// (solo lectura), resuelve el dueño de HubSpot a un usuario de SellUp por correo y completa
// la empresa SIN pisar lo que ya tiene. Lo usan los tres caminos que crean o vinculan una
// empresa con HubSpot: Agente 2 (buscar contactos), aprobación del Agente 1 cuando la
// empresa ya existía en HubSpot, y el script de completado de empresas existentes.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getHubSpotCompanyProfileById } from '@/server/integrations/hubspot-company-search';
import { getCountryNameFromCode } from '@/server/integrations/hubspot-company-create';
import { mapCountryToCode } from '@/server/agents/contact-enrichment-toolkit/company-resolver-core';
import {
  HUBSPOT_COMPANY_PROFILE_PROPERTIES,
  buildAccountFillPatch,
  decideAccountOwner,
  mapHubSpotCompanyProfile,
  type AccountFillPatch,
  type AccountOwnerSource,
  type HubSpotCompanyProfileMapping,
} from './hubspot-company-profile-mapping';
import { buildHubSpotOwnerSnapshot } from './account-owner-hubspot';
import { safeAccountDomain, sameDomainList } from './account-domain-filter';
import { isAccountOwnerProtected, loadHubSpotActivityOwner } from './account-owner-recent-activity.server';
import { decideActivityOwnerChange } from './account-owner-recent-activity';
import { isAccountOwnerFromActivityEnabled } from '@/lib/feature-flags.server';
import { getHubSpotToken } from '@/server/integrations/hubspot-company-create';
import { HUBSPOT_FREE_POLICY_PROPERTIES } from '@/server/integrations/hubspot-free-company-policy';
import { loadHubSpotOwnerDirectory } from '@/server/integrations/hubspot-free-company-pool.server';
import { handedOverAtMs, resolveHubSpotOwnerFollow } from './account-owner-hubspot-follow.server';
import { classifyHubSpotCompanyOwnership, type HubSpotCompanyOwnership } from './hubspot-owner-guard';

export type HubSpotAccountProfileLoad =
  | {
      status: 'found';
      mapping: HubSpotCompanyProfileMapping;
      hubspotOwnerUserId: string | null;
      /** HUBSPOT-OWNER-GUARD-1 — libre / de una persona / no se pudo comprobar. */
      ownership: HubSpotCompanyOwnership;
    }
  | { status: 'not_found' }
  | { status: 'unavailable'; reason: string };

/** Usuario activo de SellUp con ese correo (el dueño de HubSpot), o `null`. */
export async function findActiveInternalUserIdByEmail(
  admin: SupabaseClient,
  email: string | null,
): Promise<string | null> {
  if (!email) return null;
  const { data, error } = await admin
    .from('internal_users')
    .select('id')
    // `_` y `%` son comodines de ILIKE: «juan_perez@…» no debe casar con «juanXperez@…».
    .ilike('email', email.trim().replace(/[\\%_]/g, (char) => `\\${char}`))
    .eq('access_status', 'active')
    .is('archived_at', null)
    .is('suspended_at', null)
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error('[hubspot-company-profile-sync] internal user lookup failed', { error: error.message });
    return null;
  }
  return (data?.id as string | undefined) ?? null;
}

/** Ficha + lo que la regla de «libre» necesita, en UNA sola lectura. */
const PROFILE_AND_POLICY_PROPERTIES: readonly string[] = [
  ...new Set<string>([...HUBSPOT_COMPANY_PROFILE_PROPERTIES, ...HUBSPOT_FREE_POLICY_PROPERTIES]),
];

/** Directorio de dueños de HubSpot (activos, bolsas, desactivados), o `null` si no responde. */
async function loadOwnerDirectoryOrNull() {
  const token = await getHubSpotToken();
  if (!token) return null;
  return loadHubSpotOwnerDirectory(token);
}

/** Lee la ficha de HubSpot y la traduce. Nunca escribe en HubSpot. */
export async function loadHubSpotAccountProfile(
  admin: SupabaseClient,
  hubspotCompanyId: string,
): Promise<HubSpotAccountProfileLoad> {
  const result = await getHubSpotCompanyProfileById(hubspotCompanyId, PROFILE_AND_POLICY_PROPERTIES);
  if (result.status !== 'found') return result;
  const mapping = mapHubSpotCompanyProfile(result.properties, mapCountryToCode, getCountryNameFromCode);
  const [hubspotOwnerUserId, owners] = await Promise.all([
    findActiveInternalUserIdByEmail(admin, mapping.hubspotOwnerEmail),
    loadOwnerDirectoryOrNull(),
  ]);
  const ownership = classifyHubSpotCompanyOwnership({
    properties: result.properties,
    owners,
    ownerEmail: mapping.hubspotOwnerEmail,
    ownerUserId: hubspotOwnerUserId,
    now: new Date(),
  });
  return { status: 'found', mapping, hubspotOwnerUserId, ownership };
}

/**
 * HUBSPOT-OWNER-GUARD-1 — ¿de quién es esta empresa en HubSpot? Una ficha que ya no existe
 * en HubSpot no tiene dueño que proteger; si HubSpot no responde, `unknown` (se frena).
 */
export async function loadHubSpotCompanyOwnership(
  admin: SupabaseClient,
  hubspotCompanyId: string,
): Promise<HubSpotCompanyOwnership> {
  const load = await loadHubSpotAccountProfile(admin, hubspotCompanyId);
  if (load.status === 'found') return load.ownership;
  if (load.status === 'not_found') return { kind: 'open', reason: 'not_in_hubspot' };
  return { kind: 'unknown', reason: load.reason };
}

export interface AccountProfileSnapshot {
  id: string;
  owner_id: string | null;
  domain: string | null;
  website: string | null;
  country: string | null;
  country_code: string | null;
  city: string | null;
  region: string | null;
  industry: string | null;
  company_size: string | null;
  tax_identifier: string | null;
  linkedin_url: string | null;
  /** Migración 171 — dominios secundarios (copia de HubSpot). */
  additional_domains?: string[] | null;
  metadata: Record<string, unknown> | null;
}

export const ACCOUNT_PROFILE_SNAPSHOT_SELECT =
  'id, owner_id, domain, website, country, country_code, city, region, industry, company_size, tax_identifier, linkedin_url, additional_domains, metadata';

export interface AccountProfileUpdate {
  patch: AccountFillPatch & { owner_id?: string; additional_domains?: string[] };
  ownerSource: AccountOwnerSource | null;
}

/**
 * Qué escribir en la empresa: lo vacío que HubSpot completa y, si no tiene responsable,
 * el dueño de HubSpot o quien buscó (ver `decideAccountOwner`).
 *
 * ALWAYS-OWNER-ON-CREATE-1 — una empresa recién creada ya nace con responsable
 * (quien buscó / quien la crea). Ese responsable es PROVISIONAL
 * (`ownerIsProvisional`): si HubSpot trae un dueño que es usuario de SellUp, manda
 * HubSpot, igual que antes cuando la empresa nacía sin responsable. Un responsable
 * que no es provisional nunca se toca.
 */
export function buildAccountProfileUpdate(
  account: AccountProfileSnapshot,
  profile: Extract<HubSpotAccountProfileLoad, { status: 'found' }> | null,
  searcherUserId: string | null,
  options: { ownerIsProvisional?: boolean; ignoreHubSpotOwner?: boolean } = {},
): AccountProfileUpdate {
  const fill: AccountProfileUpdate['patch'] = profile ? buildAccountFillPatch(account, profile.mapping.fields) : {};
  // Fase 2 (migración 171) — los secundarios son copia de HubSpot: se reescriben cuando
  // cambian (no sólo si están vacíos), sin el dominio principal que la empresa queda teniendo.
  if (profile) {
    const primary = fill.domain ?? account.domain;
    const additional = profile.mapping.additionalDomains.filter((d) => d !== safeAccountDomain(primary));
    if (!sameDomainList(account.additional_domains, additional)) fill.additional_domains = additional;
  }
  // AUDIT-HARDENING-1 — una empresa que estaba LIBRE en HubSpot (Recycled, bolsa,
  // dueño desactivado) sigue a nombre del vendedor anterior mientras la toma no se
  // escriba. Ese dueño no manda: el responsable es quien la aprobó.
  // HUBSPOT-OWNER-GUARD-1 — pero SÓLO si sigue libre: si al leerla ahora es de una persona
  // (dejó de estar libre), manda ese dueño.
  const ownership = profile?.ownership ?? null;
  const ignoreHubSpotOwner = shouldIgnoreHubSpotOwner(options.ignoreHubSpotOwner, ownership);
  const hubspotOwnerUserId = ignoreHubSpotOwner ? null : (profile?.hubspotOwnerUserId ?? null);
  if (account.owner_id) {
    const hubspotOwner = hubspotOwnerUserId;
    if (options.ownerIsProvisional && hubspotOwner && hubspotOwner !== account.owner_id) {
      return { patch: { ...fill, owner_id: hubspotOwner }, ownerSource: 'hubspot_owner' };
    }
    return { patch: fill, ownerSource: null };
  }
  // De una persona en HubSpot que no usa SellUp: nunca se le da a quien buscó.
  if (ownership?.kind === 'person' && !ownership.ownerUserId && !ignoreHubSpotOwner) {
    return { patch: fill, ownerSource: null };
  }
  const owner = decideAccountOwner({
    hubspotOwnerUserId,
    searcherUserId,
  });
  return {
    patch: owner.ownerId ? { ...fill, owner_id: owner.ownerId } : fill,
    ownerSource: owner.source,
  };
}

/** La toma de una empresa libre sólo ignora al dueño de HubSpot si sigue sin ser de una persona. */
export function shouldIgnoreHubSpotOwner(
  requested: boolean | undefined,
  ownership: HubSpotCompanyOwnership | null,
): boolean {
  return requested === true && ownership?.kind !== 'person';
}

export interface SyncAccountFromHubSpotResult {
  status: 'updated' | 'unchanged' | 'not_found' | 'unavailable' | 'account_unavailable';
  columns: string[];
  ownerSource: AccountOwnerSource | null;
}

/**
 * Completa una empresa de SellUp con su ficha de HubSpot y le pone responsable.
 * Fail-soft: si HubSpot no responde, igual asigna a quien buscó.
 */
export async function syncAccountFromHubSpotProfile(
  admin: SupabaseClient,
  input: {
    accountId: string;
    hubspotCompanyId: string | null;
    searcherUserId: string | null;
    actorUserId: string | null;
    nowIso: string;
    /** ALWAYS-OWNER-ON-CREATE-1 — la empresa se acaba de crear con responsable provisional. */
    ownerIsProvisional?: boolean;
    /** AUDIT-HARDENING-1 — empresa libre en HubSpot cuya toma no se escribió. */
    ignoreHubSpotOwner?: boolean;
  },
): Promise<SyncAccountFromHubSpotResult> {
  const { data, error } = await admin
    .from('accounts')
    .select(ACCOUNT_PROFILE_SNAPSHOT_SELECT)
    .eq('id', input.accountId)
    .maybeSingle();
  if (error || !data) return { status: 'account_unavailable', columns: [], ownerSource: null };
  const account = data as unknown as AccountProfileSnapshot;

  const load = input.hubspotCompanyId
    ? await loadHubSpotAccountProfile(admin, input.hubspotCompanyId)
    : null;
  const profile = load?.status === 'found' ? load : null;
  const ignoreHubSpotOwner = shouldIgnoreHubSpotOwner(input.ignoreHubSpotOwner, profile?.ownership ?? null);
  const decided = buildAccountProfileUpdate(account, profile, input.searcherUserId, {
    ownerIsProvisional: input.ownerIsProvisional === true,
    ignoreHubSpotOwner,
  });
  // HUBSPOT-OWNER-FOLLOW-1 (16-12): si en HubSpot la pasaron a otra persona después de que
  // SellUp decidiera el responsable, manda ese cambio.
  const followedOwnerId =
    profile && !ignoreHubSpotOwner && !decided.patch.owner_id
      ? await resolveHubSpotOwnerFollow(admin, account, profile)
      : null;
  // Regla comercial 04-12: quien trabajó la empresa en HubSpot en los últimos 3 meses puede
  // quedar de responsable, con la bandera. HUBSPOT-OWNER-GUARD-1: SÓLO si la empresa está
  // libre (o sin persona dueña); si es de una persona en HubSpot, manda ese dueño.
  const activityOwner =
    profile && input.hubspotCompanyId && !ignoreHubSpotOwner
      ? await loadHubSpotActivityOwner(admin, input.hubspotCompanyId, input.nowIso)
      : null;
  const ownerChange = decideActivityOwnerChange({
    currentOwnerId: followedOwnerId ?? decided.patch.owner_id ?? account.owner_id,
    activity: activityOwner
      ? { hubspotOwnerId: activityOwner.hubspot_owner_id, count: activityOwner.count, total: activityOwner.total, lastActivityAt: activityOwner.last_activity_at }
      : null,
    activityOwnerUserId: activityOwner?.sellup_user_id ?? null,
    ownership: profile?.ownership ?? null,
    handedOverAtMs: profile ? handedOverAtMs(profile, followedOwnerId ?? decided.patch.owner_id ?? account.owner_id) : null,
  });
  // Si alguien asignó la empresa a su responsable, la actividad de otro no se la quita (16-12).
  const byActivity =
    !followedOwnerId &&
    ownerChange.change &&
    isAccountOwnerFromActivityEnabled() &&
    (decided.patch.owner_id || !(await isAccountOwnerProtected(admin, account)))
      ? ownerChange.ownerId
      : null;
  const newOwnerId = followedOwnerId ?? byActivity;
  const patch = newOwnerId ? { ...decided.patch, owner_id: newOwnerId } : decided.patch;
  const ownerSource: AccountOwnerSource | null = followedOwnerId
    ? 'hubspot_owner_changed'
    : byActivity
      ? 'recent_activity'
      : decided.ownerSource;
  const columns = Object.keys(patch);

  // ACCOUNT-OWNER-HUBSPOT-NOTICE-1 — con la ficha de HubSpot leída se guarda quién es el dueño
  // allí (aunque no haya nada que completar), para que la ficha avise si no coincide.
  if (columns.length === 0 && !profile) {
    const status = load && load.status !== 'found' ? load.status : 'unchanged';
    return { status, columns, ownerSource };
  }
  // Una empresa LIBRE en HubSpot (toma no escrita) sigue a nombre del vendedor anterior: ese
  // dueño no cuenta y no se guarda para no avisar de más.
  const hubspotOwner = profile && !ignoreHubSpotOwner
    ? buildHubSpotOwnerSnapshot({
        hubspotOwnerId: profile.mapping.hubspotOwnerId,
        hubspotOwnerEmail: profile.mapping.hubspotOwnerEmail,
        hubspotOwnerUserId: profile.hubspotOwnerUserId,
        nowIso: input.nowIso,
      })
    : null;

  const { error: updateError } = await admin
    .from('accounts')
    .update({
      ...patch,
      ...(input.actorUserId ? { updated_by: input.actorUserId } : {}),
      metadata: {
        ...(account.metadata ?? {}),
        hubspot_profile_sync: {
          synced_at: input.nowIso,
          hubspot_company_id: input.hubspotCompanyId,
          profile_status: load?.status ?? 'no_hubspot_id',
          filled_columns: columns,
          owner_source: ownerSource,
        },
        ...(hubspotOwner ? { hubspot_owner: hubspotOwner } : {}),
        ...(activityOwner ? { hubspot_activity_owner: activityOwner } : {}),
        // De dónde salió el responsable: sólo cuando esta sincronización lo eligió.
        ...(ownerSource ? { owner_origin: { source: ownerSource, decided_at: input.nowIso } } : {}),
      },
    })
    .eq('id', input.accountId);
  if (updateError) {
    console.error('[hubspot-company-profile-sync] account update failed', {
      accountId: input.accountId,
      error: updateError.message,
    });
    return { status: 'account_unavailable', columns: [], ownerSource: null };
  }
  if (patch.owner_id && patch.owner_id !== account.owner_id) {
    await insertOwnerChangeAudit(admin, {
      accountId: input.accountId,
      actorUserId: input.actorUserId,
      from: account.owner_id,
      to: patch.owner_id,
      source: ownerSource,
    });
  }
  return { status: columns.length > 0 ? 'updated' : 'unchanged', columns, ownerSource };
}

/**
 * HUBSPOT-OWNER-GUARD-1 — todo cambio automático de responsable queda en la historia de la
 * empresa (el de Coppel por actividad, 09-12, no dejó rastro). Nunca tumba la sincronización.
 */
export async function insertOwnerChangeAudit(
  admin: SupabaseClient,
  row: { accountId: string; actorUserId: string | null; from: string | null; to: string; source: string | null },
): Promise<void> {
  const { error } = await admin.from('account_audit').insert({
    account_id: row.accountId,
    actor_user_id: row.actorUserId,
    action_type: 'account_owner_changed',
    details: { from: row.from, to: row.to, source: row.source ?? 'hubspot_sync', automatic: true },
  });
  if (error) {
    console.error('[hubspot-company-profile-sync] owner change audit failed', { accountId: row.accountId, error: error.message });
  }
}
