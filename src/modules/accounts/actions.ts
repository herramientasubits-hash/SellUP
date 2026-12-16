'use server';

import { checkAccountsAssignableTo } from './account-owner-assign-guard.server';
import { loadHubSpotCompanyOwnership } from './hubspot-company-profile-sync.server';
import type { HubSpotCompanyOwnership } from './hubspot-owner-guard';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import { isCurrentUserAdmin } from '@/modules/access/actions';
import { anyInScope, canActOnAccount, currentScopeUserIds, OUT_OF_SCOPE_MESSAGE } from '@/modules/access/record-scope.server';
import { loadDirectoryNames, loadDirectoryUsers } from '@/modules/access/user-directory.server';
import { isCommercialScopeEnabled } from '@/lib/feature-flags.server';
import { resolveCommercialScope } from '@/modules/access/commercial-scope';
import { resolveScopedUserIds } from '@/modules/access/commercial-scope-logic';
import { revalidatePath } from 'next/cache';
import { requireOwnerForCreate } from '@/lib/ownership/resolve-owner-for-create';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { findExistingAccountForCandidate } from '@/modules/prospect-batches/approval-idempotency';
import { checkHubSpotCompanyCommercialStatus } from '@/server/agents/prospecting-toolkit/hubspot-commercial-checker';
import {
  decideManualAccountHubSpot,
  decideManualLinkedOwner,
  manualAccountIdentityError,
  MANUAL_ACCOUNT_MESSAGES,
} from './manual-account-checks';
import {
  partitionByCurrentOwner,
  validateAssignmentRequest,
  type AssignmentActionResult,
} from '@/modules/assignment/assignment-core';
import {
  assignmentUserName,
  loadActiveAssignmentUser,
  loadAssignmentActor,
  loadAssignmentTarget,
  listAssignableUsers,
  notifyAssignment,
} from '@/modules/assignment/assignment.server';
import type {
  Account,
  AccountWithOwner,
  AccountAuditEntry,
  AccountListItem,
  AccountsSummary,
  CreateAccountInput,
  UpdateAccountInput,
  InternalUserOption,
  AccountAuditAction,
  PipelineStatus,
  TaxIdentifierType,
} from './types';
import type { AccountProfileEditContext, AccountProfileEditInput, AccountProfileEditResult } from './types';
import { describeAccountOwnerCheck } from './account-owner-hubspot';
import { requireActiveActor } from '@/modules/contact-enrichment/current-actor.server';
import {
  combineOrClauses,
  hasReturnedToList,
  isAccountSalesStatus,
  mainListStatusOrClause,
  notInterestedCutoff,
  type AccountsListSelection,
} from './sales-status';
import { accountIdsHiddenByViews, appToday, isSalesStatusSchemaMissing, loadMyAccountViews } from './sales-status.server';
import { refreshAccountFromHubSpotIfStale } from './account-hubspot-refresh.server';
import {
  ACCOUNT_EDIT_FORBIDDEN_MESSAGE,
  HUBSPOT_HAS_VALUE_NOTE,
  HUBSPOT_PROFILE_EDIT_PROPERTIES,
  NOT_IN_TAXONOMY_NOTE,
  canEditAccountProfile,
  describeDomainReject,
  hubSpotSyncedFieldLabel,
  mergeAccountAdditionalDomains,
  newAdditionalDomains,
  normalizeAdditionalDomainsInput,
  normalizeLinkedInCompanyInput,
  planHubSpotProfileEdit,
  sameLinkedInCompany,
} from './account-profile-edit';
import { planAccountNotesSave } from './account-notes';
import { resolveMacroIndustryByDisplayName } from '@/modules/macro-industry-catalog/macro-industries';
import { readHubSpotCompanyProperties } from '@/server/integrations/hubspot-company-create';
import { updateHubSpotCompanyProperties } from '@/server/integrations/hubspot-company-update';
import { hubSpotPaisForCountryCode } from '@/server/integrations/hubspot-free-company-policy';
import { findOtherHubSpotCompanyWithDomain } from '@/server/integrations/hubspot-company-search';
import {
  archiveAuditDetails,
  restoreConflictMessage,
  restoredPipelineStatus,
  type ActiveTwin,
} from './account-restore-core';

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


// ============================================================
// Commercial scope
// ============================================================

// Columns on `accounts` that attribute a row to an internal user. A non-admin
// sees an account when they (or someone in their scope) own it.
// HUBSPOT-OWNER-GUARD-1 (dueña 11-12): haber CREADO la empresa ya no da acceso; sólo ser su responsable (o tener al responsable en tu alcance).
const ACCOUNT_OWNER_COLUMNS = ['owner_id'] as const;

/**
 * Resolve the internal_users.ids whose accounts the current user may see.
 *
 * Returns:
 *  - `null` → apply no constraint (scope flag off, or admin / view-all).
 *  - `[]`   → constraint that matches nothing (e.g. requested a user outside scope).
 *  - `[ids]`→ restrict to accounts owned/created by these ids.
 *
 * Gated behind ENABLE_COMMERCIAL_SCOPE: when the flag is off the result is
 * always `null`, preserving the pre-scope behaviour (all active users see all
 * accounts).
 */
async function resolveAccountScopeIds(
  requestedUserId?: string,
): Promise<string[] | null> {
  if (!isCommercialScopeEnabled()) return null;
  const scope = await resolveCommercialScope();
  if (!scope) return []; // authenticated-but-no-scope → see nothing, never all
  return resolveScopedUserIds(scope, requestedUserId);
}

/** Build a PostgREST `.or()` clause matching any owner column against `ids`. */
function ownerOrClause(ids: string[]): string {
  return ACCOUNT_OWNER_COLUMNS.map((col) => `${col}.in.(${ids.join(',')})`).join(
    ',',
  );
}

// ============================================================
// Utilidades
// ============================================================

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractDomain(website: string): string | null {
  try {
    const url = website.startsWith('http') ? website : `https://${website}`;
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
}

// ============================================================
// getAccountsSummary
// ============================================================

export async function getAccountsSummary(): Promise<AccountsSummary> {
  await requireActiveUser();
  const supabase = await createClient();

  const scopeIds = await resolveAccountScopeIds();
  // Empty scope → no accounts visible; return a zeroed summary.
  if (scopeIds !== null && scopeIds.length === 0) {
    return { total: 0, new: 0, ready_for_research: 0, ready_for_outreach: 0, archived: 0 };
  }

  const { rows: data, error } = await readAllAccountRows<{ id: string; pipeline_status: string }>((from, to) => {
    const summaryQuery = supabase
      .from('accounts')
      .select('id, pipeline_status')
      .is('archived_at', null)
      .order('id', { ascending: true })
      .range(from, to);
    return scopeIds ? summaryQuery.or(ownerOrClause(scopeIds)) : summaryQuery;
  });

  if (error) throw new Error(`getAccountsSummary: ${error.message}`);

  const counts = data.reduce(
    (acc, row) => {
      const s = row.pipeline_status as PipelineStatus;
      acc.total += 1;
      if (s === 'new') acc.new += 1;
      if (s === 'ready_for_research') acc.ready_for_research += 1;
      if (s === 'ready_for_outreach') acc.ready_for_outreach += 1;
      return acc;
    },
    { total: 0, new: 0, ready_for_research: 0, ready_for_outreach: 0, archived: 0 },
  );

  let archivedQuery = supabase
    .from('accounts')
    .select('id', { count: 'exact', head: true })
    .not('archived_at', 'is', null);
  if (scopeIds) archivedQuery = archivedQuery.or(ownerOrClause(scopeIds));

  const { count: archivedCount } = await archivedQuery;

  counts.archived = archivedCount ?? 0;

  return counts;
}

// ============================================================
// getAccountsList
// ============================================================

/**
 * Las empresas activas de quien mira (con su alcance), de la más nueva a la más vieja.
 *
 * Sin tope (16-12): sus filtros, indicadores y búsqueda son del navegador, así que
 * necesitan todas. Se leen de a 1.000 (`readAllAccountRows`).
 */
export async function getAccountsList(
  requestedSelection?: AccountsListSelection,
): Promise<AccountListItem[]> {
  // Sin selección (Contactos, Pipeline, buscador de la cabecera): todas las empresas activas,
  // como siempre. La Lista de empresas pide la suya (`main`, un estado o una vista tuya).
  const selection: AccountsListSelection = requestedSelection ?? { kind: 'all' };
  await requireActiveUser();
  const supabase = await createClient();

  const scopeIds = await resolveAccountScopeIds();
  if (scopeIds !== null && scopeIds.length === 0) return [];

  // Estados y «Tus vistas» (migración 175). Sin la migración, la lista es la de siempre.
  const viewsLoad: Awaited<ReturnType<typeof loadMyAccountViews>> = requestedSelection
    ? await loadMyAccountViews((await requireActiveActor()).internalUserId)
    : { available: false };
  if (!viewsLoad.available && selection.kind !== 'main' && selection.kind !== 'all') return [];

  const now = new Date();
  const today = appToday(now);
  const scopeClause = scopeIds ? ownerOrClause(scopeIds) : null;

  // Las de una vista van por trozos: los ids viajan en la dirección.
  const viewIds =
    selection.kind === 'view' && viewsLoad.available && viewsLoad.views.some((view) => view.id === selection.viewId)
      ? viewsLoad.items.filter((item) => item.view_id === selection.viewId).map((item) => item.account_id)
      : [];

  const buildQuery = (withSales: boolean, idsOfView: readonly string[] | null) => {
    let listQuery = supabase
      .from('accounts')
      .select(withSales ? `${ACCOUNT_LIST_COLUMNS}, ${ACCOUNT_LIST_SALES_COLUMNS}` : ACCOUNT_LIST_COLUMNS)
      .is('archived_at', null)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true });

    let statusClause: string | null = null;
    if (withSales && viewsLoad.available) {
      if (selection.kind === 'main') {
        statusClause = mainListStatusOrClause(today, now);
        const hidden = [...accountIdsHiddenByViews(viewsLoad)].slice(0, MAX_IDS_IN_URL);
        if (hidden.length > 0) listQuery = listQuery.not('id', 'in', `(${hidden.join(',')})`);
      } else if (selection.kind === 'status') {
        listQuery = listQuery.eq('sales_status', selection.status);
        if (selection.status === 'bad_timing') listQuery = listQuery.gt('sales_status_retry_at', today);
        if (selection.status === 'not_interested') listQuery = listQuery.gt('sales_status_at', notInterestedCutoff(now));
      }
    }
    if (idsOfView) listQuery = listQuery.in('id', [...idsOfView]);
    const combined = combineOrClauses([scopeClause, statusClause]);
    if (combined) listQuery = listQuery.or(combined);
    return listQuery;
  };

  const runQuery = async (withSales: boolean) => {
    const read = (idsOfView: readonly string[] | null) =>
      readAllAccountRows<AccountListRow>((from, to) => buildQuery(withSales, idsOfView).range(from, to));
    if (selection.kind !== 'view') return read(null);
    const parts = await Promise.all(chunkValues(viewIds, MAX_IDS_IN_URL).map(read));
    return {
      rows: parts.flatMap((part) => part.rows).sort((a, b) => b.created_at.localeCompare(a.created_at)),
      error: parts.find((part) => part.error)?.error ?? null,
    };
  };

  let result = await runQuery(true);
  if (isSalesStatusSchemaMissing(result.error)) {
    if (selection.kind !== 'main' && selection.kind !== 'all') return [];
    result = await runQuery(false);
  }
  if (result.error) throw new Error(`getAccountsList: ${result.error.message}`);
  let data = result.rows;
  // Si una vista saca más empresas de las que caben en la dirección, se terminan de quitar aquí.
  if (selection.kind === 'main' && viewsLoad.available) {
    const hidden = accountIdsHiddenByViews(viewsLoad);
    if (hidden.size > MAX_IDS_IN_URL) data = data.filter((row) => !hidden.has(row.id));
  }

  const viewNames = new Map(viewsLoad.available ? viewsLoad.views.map((view) => [view.id, view.name]) : []);
  const personalView = new Map(
    viewsLoad.available
      ? viewsLoad.items.map((item) => [item.account_id, { id: item.view_id, name: viewNames.get(item.view_id) ?? '' }])
      : [],
  );

  // Nombres por el directorio (cliente de servicio): la RLS de `internal_users`
  // no deja a un no-admin leer el nombre de otra persona. Las filas ya vienen
  // filtradas por alcance.
  const ownerNames = await loadDirectoryNames(
    data.flatMap((row) => [row.owner_id, row.created_by]),
  );

  return data.map((row) => {
    const ownerId = row.owner_id ?? null;
    const ownerCheck = describeAccountOwnerCheck(ownerId, row.hubspot_owner);
    const salesStatus = isAccountSalesStatus(row.sales_status) ? row.sales_status : null;
    return {
      id: row.id,
      name: row.name,
      country: row.country,
      country_code: row.country_code,
      industry: row.industry,
      website: row.website,
      domain: row.domain,
      pipeline_status: row.pipeline_status as PipelineStatus,
      source: row.source as Account['source'],
      created_at: row.created_at,
      owner_id: ownerId,
      owner_name: ownerId ? ownerNames.get(ownerId) ?? null : null,
      hubspot_company_id: row.hubspot_company_id ?? null,
      city: row.city ?? null,
      company_size: row.company_size ?? null,
      linkedin_url: row.linkedin_url ?? null,
      tax_identifier: row.tax_identifier ?? null,
      tax_identifier_type: (row.tax_identifier_type as TaxIdentifierType | null) ?? null,
      created_by_name: row.created_by ? ownerNames.get(row.created_by) ?? null : null,
      hubspot_owner_check: ownerCheck.check,
      hubspot_owner_email: ownerCheck.email,
      sales_status: salesStatus,
      sales_status_reason: row.sales_status_reason ?? null,
      sales_status_retry_at: row.sales_status_retry_at ?? null,
      sales_status_returned: hasReturnedToList(
        {
          sales_status: salesStatus,
          sales_status_at: row.sales_status_at ?? null,
          sales_status_retry_at: row.sales_status_retry_at ?? null,
        },
        today,
        now,
      ),
      personal_view: personalView.get(row.id) ?? null,
      llamaton_label: row.llamaton_label ?? null,
      llamaton_previous: readPreviousPending(row),
    };
  });
}

/** LLAMATON-2 — «De Luis · 4»: sólo si dejó algo pendiente (filtro «Con pendientes del anterior»). */
function readPreviousPending(row: AccountListRow): { name: string; pending: number } | null {
  const pending = Number(row.llamaton_previous_pending ?? 0);
  if (!Number.isFinite(pending) || pending <= 0) return null;
  return { name: row.llamaton_previous_owner?.trim() || 'el responsable anterior', pending };
}

const ACCOUNT_LIST_COLUMNS = `id, name, country, country_code, industry, website, domain,
       pipeline_status, source, created_at, owner_id,
       hubspot_company_id, city, company_size, linkedin_url,
       tax_identifier, tax_identifier_type, created_by,
       hubspot_owner:metadata->hubspot_owner,
       llamaton_label:metadata->llamaton->>label,
       llamaton_previous_owner:metadata->llamaton->previous_owner->>name,
       llamaton_previous_pending:metadata->llamaton->previous_owner->pending->>total`;

/** Migración 175: el estado comercial (si la base todavía no la tiene, la lista sigue sin ellas). */
const ACCOUNT_LIST_SALES_COLUMNS = 'sales_status, sales_status_reason, sales_status_at, sales_status_retry_at';

/** Cuántos ids caben en un filtro `in` de la dirección sin que se haga demasiado larga. */
const MAX_IDS_IN_URL = 300;

/** Una fila de `accounts` tal como la lee la lista. */
interface AccountListRow {
  id: string;
  name: string;
  country: string | null;
  country_code: string | null;
  industry: string | null;
  website: string | null;
  domain: string | null;
  pipeline_status: string;
  source: string;
  created_at: string;
  owner_id: string | null;
  hubspot_company_id: string | null;
  city: string | null;
  company_size: string | null;
  linkedin_url: string | null;
  tax_identifier: string | null;
  tax_identifier_type: string | null;
  created_by: string | null;
  hubspot_owner: unknown;
  /** LLAMATON-1 — etiqueta del último llamatón que la trajo (`metadata.llamaton.label`). */
  llamaton_label?: string | null;
  /** LLAMATON-2 (decisión 5) — de quién era antes del llamatón y cuánto dejó pendiente. */
  llamaton_previous_owner?: string | null;
  llamaton_previous_pending?: string | number | null;
  sales_status?: string | null;
  sales_status_reason?: string | null;
  sales_status_at?: string | null;
  sales_status_retry_at?: string | null;
}

// ============================================================
// getActiveAccountsForPicker
// ============================================================
// Returns only non-archived accounts for use in contact-creation pickers.
// Deduplicates by normalized domain via dedupAccountsForPicker (pure, testable).

export type { AccountPickerOption } from './account-picker-dedup';
import { dedupAccountsForPicker } from './account-picker-dedup';
import { readAllAccountRows } from './account-rows-read';
import { chunkValues } from '@/lib/supabase/paginated-read';

export async function getActiveAccountsForPicker(): Promise<import('./account-picker-dedup').AccountPickerOption[]> {
  await requireActiveUser();
  const supabase = await createClient();

  const scopeIds = await resolveAccountScopeIds();
  if (scopeIds !== null && scopeIds.length === 0) return [];

  const { rows, error } = await readAllAccountRows<import('./account-picker-dedup').PickerRow>((from, to) => {
    const query = supabase
      .from('accounts')
      .select('id, name, domain, hubspot_company_id')
      .is('archived_at', null)
      .neq('pipeline_status', 'archived')
      .order('name', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to);
    return scopeIds ? query.or(ownerOrClause(scopeIds)) : query;
  });
  if (error) throw new Error(`getActiveAccountsForPicker: ${error.message}`);

  return dedupAccountsForPicker(rows);
}

// ============================================================
// getAccountById
// ============================================================

export async function getAccountById(id: string): Promise<AccountWithOwner | null> {
  await requireActiveUser();
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('accounts')
    .select('*')
    .eq('id', id)
    .single();

  if (error) {
    if (error.code === 'PGRST116') return null;
    throw new Error(`getAccountById: ${error.message}`);
  }

  // Enforce scope on direct id access: a non-admin must not open an account
  // outside their allowed owner/creator set by guessing its id.
  const scopeIds = await resolveAccountScopeIds();
  if (scopeIds !== null) {
    const allowed = new Set(scopeIds);
    const acct = data as unknown as AccountWithOwner;
    const ownerInScope = acct.owner_id != null && allowed.has(acct.owner_id);
    // HUBSPOT-OWNER-GUARD-1 — haber creado la empresa ya no da acceso.
    if (!ownerInScope) return null;
  }

  // Responsable y creador por el directorio, DESPUÉS del alcance (la RLS no deja
  // a un no-admin leer a otra persona). Misma forma que el embed de antes.
  const acct = data as unknown as Account;
  const people = await loadDirectoryUsers([acct.owner_id, acct.created_by]);
  const owner = acct.owner_id ? people.get(acct.owner_id) : undefined;
  const creator = acct.created_by ? people.get(acct.created_by) : undefined;
  return {
    ...acct,
    owner: owner ? { id: owner.id, full_name: owner.fullName, email: owner.email ?? '' } : null,
    created_by_user: creator ? { id: creator.id, full_name: creator.fullName } : null,
    can_edit: canEditAccountProfile(scopeIds, acct.owner_id),
  };
}

// ============================================================
// getAccountAudit
// ============================================================

export async function getAccountAudit(accountId: string): Promise<AccountAuditEntry[]> {
  await requireActiveUser();
  // Callable from the client with any id: the account's own scope check gates it.
  if (!(await getAccountById(accountId))) return [];
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('account_audit')
    .select('*')
    .eq('account_id', accountId)
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) throw new Error(`getAccountAudit: ${error.message}`);

  const rows = (data ?? []) as unknown as AccountAuditEntry[];
  const actors = await loadDirectoryUsers(rows.map((row) => row.actor_user_id));
  return rows.map((row) => {
    const actor = row.actor_user_id ? actors.get(row.actor_user_id) : undefined;
    return { ...row, actor: actor ? { full_name: actor.fullName, email: actor.email ?? '' } : null };
  });
}

// ============================================================
// createAccount
// ============================================================

/**
 * Un responsable elegido que no es quien crea pasa por la misma regla que
 * «Asignar a…» (vendedor: sólo a sí mismo; activo). `null` si vale.
 */
async function checkChosenOwner(chosenOwnerId: string | null | undefined, actorUserId: string): Promise<string | null> {
  if (!chosenOwnerId || chosenOwnerId === actorUserId) return null;
  const actor = await loadAssignmentActor();
  if (!actor) return 'Tu sesión no está activa. Vuelve a entrar.';
  const check = await loadAssignmentTarget(actor, chosenOwnerId);
  return check.ok ? null : check.error;
}

export async function createAccount(
  input: CreateAccountInput,
): Promise<{ success: true; id: string } | { success: false; error: string }> {
  const { internalUserId } = await requireActiveUser();
  const supabase = await createClient();

  const name = input.name.trim();
  if (!name) return { success: false, error: 'El nombre es requerido' };

  const ownerError = await checkChosenOwner(input.owner_id, internalUserId);
  if (ownerError) return { success: false, error: ownerError };

  const domain = input.website ? extractDomain(input.website) : null;
  const normalizedName = normalizeText(name);

  const payload = {
    name,
    legal_name: input.legal_name?.trim() || null,
    normalized_name: normalizedName,
    website: input.website?.trim() || null,
    domain,
    country: input.country?.trim() || null,
    country_code: input.country_code?.trim() || null,
    city: input.city?.trim() || null,
    region: input.region?.trim() || null,
    industry: input.industry || null,
    company_size: input.company_size || null,
    tax_identifier: input.tax_identifier?.trim() || null,
    tax_identifier_type: input.tax_identifier_type || null,
    // ALWAYS-OWNER-ON-CREATE-1 — sin responsable elegido, el responsable es quien la crea.
    owner_id: requireOwnerForCreate(
      { chosenOwnerId: input.owner_id, actorUserId: internalUserId },
      'la empresa',
    ),
    notes: input.notes?.trim() || null,
    source: 'manual' as const,
    pipeline_status: 'new' as const,
    created_by: internalUserId,
    updated_by: internalUserId,
  };

  const { data, error } = await supabase
    .from('accounts')
    .insert(payload)
    .select('id')
    .single();

  if (error) return { success: false, error: error.message };

  await logAccountAudit({
    accountId: data.id,
    actorUserId: internalUserId,
    actionType: 'account_created',
    details: { name, source: 'manual' },
  });

  return { success: true, id: data.id };
}

// ============================================================
// addAccountManually — «Agregar empresa» con revisión de duplicados
// ============================================================

/**
 * Lo que usa el drawer «Agregar empresa». Antes de crear: exige sitio web o NIT, busca la
 * empresa en SellUp (NIT + país o dominio, la misma búsqueda de la aprobación de
 * prospectos, sobre TODAS las cuentas, no sólo las que el usuario ve) y en HubSpot. Lo que
 * ya existe no se duplica: se ofrece abrirla o se vincula a la empresa de HubSpot.
 */
export async function addAccountManually(
  input: CreateAccountInput,
): Promise<
  | { success: true; id: string; notice: string | null }
  | { success: false; error: string; existingAccountId?: string }
> {
  const { internalUserId } = await requireActiveUser();

  const name = input.name.trim();
  if (!name) return { success: false, error: 'El nombre es requerido' };
  const ownerError = await checkChosenOwner(input.owner_id, internalUserId);
  if (ownerError) return { success: false, error: ownerError };
  const domain = input.website ? extractDomain(input.website) : null;
  const taxIdentifier = input.tax_identifier?.trim() || null;
  const countryCode = input.country_code?.trim() || null;

  const identityError = manualAccountIdentityError({ domain, taxIdentifier });
  if (identityError) return { success: false, error: identityError };

  const existing = await findExistingAccountForCandidate(createSupabaseAdminClient(), {
    tax_identifier: taxIdentifier,
    country_code: countryCode,
    domain,
  });
  if (existing) {
    // Sólo se ofrece abrirla si quien agrega puede verla.
    const visible = await getAccountById(existing.accountId);
    return visible
      ? {
          success: false,
          error: MANUAL_ACCOUNT_MESSAGES.existsVisible(visible.name),
          existingAccountId: visible.id,
        }
      : { success: false, error: MANUAL_ACCOUNT_MESSAGES.existsOtherSeller };
  }

  let hubspot: ReturnType<typeof decideManualAccountHubSpot>;
  try {
    hubspot = decideManualAccountHubSpot(
      await checkHubSpotCompanyCommercialStatus({ name, domain, taxId: taxIdentifier, countryCode }),
    );
  } catch (err) {
    console.error('[addAccountManually] HubSpot check failed:', err instanceof Error ? err.message : err);
    hubspot = { kind: 'block', error: MANUAL_ACCOUNT_MESSAGES.hubspotUnavailable };
  }
  if (hubspot.kind === 'block') return { success: false, error: hubspot.error };

  // HUBSPOT-OWNER-GUARD-1 — vincular a una ficha de HubSpot que es de otra persona (y no está
  // libre) se la daría a quien la agrega: se mira su dueño en vivo ANTES de crear.
  if (hubspot.kind === 'link') {
    const ownership = await loadHubSpotCompanyOwnership(createSupabaseAdminClient(), hubspot.hubspotCompanyId).catch(
      (err: unknown): HubSpotCompanyOwnership => {
        console.error('[addAccountManually] HubSpot owner check failed:', err instanceof Error ? err.message : err);
        return { kind: 'unknown', reason: 'owner_check_failed' };
      },
    );
    const ownerDecision = decideManualLinkedOwner(ownership, input.owner_id || internalUserId, name);
    if (ownerDecision.kind === 'block') return { success: false, error: ownerDecision.error };
  }

  const created = await createAccount(input);
  if (!created.success) return created;

  if (hubspot.kind === 'link') {
    const supabase = await createClient();
    const { error } = await supabase
      .from('accounts')
      .update({ hubspot_company_id: hubspot.hubspotCompanyId })
      .eq('id', created.id);
    if (error) {
      console.error('[addAccountManually] link HubSpot failed:', error.message);
      return { success: true, id: created.id, notice: MANUAL_ACCOUNT_MESSAGES.hubspotPossible };
    }
  }
  return { success: true, id: created.id, notice: hubspot.notice };
}

// ============================================================
// updateAccount
// ============================================================

export async function updateAccount(
  id: string,
  input: UpdateAccountInput,
): Promise<{ success: true } | { success: false; error: string }> {
  const { internalUserId } = await requireActiveUser();
  const supabase = await createClient();

  const current = await getAccountById(id);
  if (!current) return { success: false, error: 'Cuenta no encontrada' };

  const payload: Partial<Account> & { updated_by: string } = {
    updated_by: internalUserId,
  };

  if (input.name !== undefined) {
    payload.name = input.name.trim();
    payload.normalized_name = normalizeText(input.name);
  }
  if (input.legal_name !== undefined) payload.legal_name = input.legal_name.trim() || null;
  if (input.website !== undefined) {
    payload.website = input.website.trim() || null;
    payload.domain = input.website ? extractDomain(input.website) : null;
  }
  if (input.country !== undefined) payload.country = input.country.trim() || null;
  if (input.country_code !== undefined) payload.country_code = input.country_code.trim() || null;
  if (input.city !== undefined) payload.city = input.city.trim() || null;
  if (input.region !== undefined) payload.region = input.region.trim() || null;
  if (input.industry !== undefined) payload.industry = input.industry || null;
  if (input.company_size !== undefined) payload.company_size = input.company_size || null;
  if (input.tax_identifier !== undefined) payload.tax_identifier = input.tax_identifier.trim() || null;
  if (input.tax_identifier_type !== undefined) payload.tax_identifier_type = input.tax_identifier_type || null;
  if (input.notes !== undefined) payload.notes = input.notes.trim() || null;
  if (input.metadata !== undefined) payload.metadata = input.metadata;
  if (input.linkedin_url !== undefined) payload.linkedin_url = input.linkedin_url?.trim() || null;
  if (input.additional_domains !== undefined) payload.additional_domains = input.additional_domains;

  const ownerChanged = input.owner_id !== undefined && input.owner_id !== current.owner_id;
  // Dejar una empresa sin responsable sólo lo hace un admin: sin dueño nadie del
  // equipo la ve (y en HubSpot queda huérfana).
  if (ownerChanged && !input.owner_id && !(await isCurrentUserAdmin().catch(() => false))) {
    return { success: false, error: 'Elige un responsable: la empresa no puede quedar sin dueño.' };
  }
  if (ownerChanged && input.owner_id) {
    const assigner = await loadAssignmentActor();
    const check = assigner ? await loadAssignmentTarget(assigner, input.owner_id) : null;
    if (!check?.ok) return { success: false, error: check?.error ?? 'Tu sesión no está activa. Vuelve a entrar.' };
    // HUBSPOT-OWNER-GUARD-1 — si en HubSpot es de una persona y no está libre, sólo a esa persona.
    const hubspotGuard = await checkAccountsAssignableTo(
      createSupabaseAdminClient(),
      [{ id, name: current.name ?? null, hubspot_company_id: current.hubspot_company_id ?? null }],
      input.owner_id,
    );
    if (hubspotGuard.blocked.length > 0) return { success: false, error: hubspotGuard.blocked[0].message };
  }
  const statusChanged =
    input.pipeline_status !== undefined && input.pipeline_status !== current.pipeline_status;

  if (input.owner_id !== undefined) payload.owner_id = input.owner_id || null;
  if (input.pipeline_status !== undefined) payload.pipeline_status = input.pipeline_status;
  if (input.pipeline_substatus !== undefined) payload.pipeline_substatus = input.pipeline_substatus;

  // Migración 166: si cambia el responsable, la empresa puede salir del alcance de quien
  // la edita y con la sesión Postgres lo rechaza. `getAccountById` ya comprobó el alcance
  // y `loadAssignmentTarget` la regla de a quién se asigna.
  const writer = ownerChanged ? createSupabaseAdminClient() : supabase;
  const { error } = await writer.from('accounts').update(payload).eq('id', id);
  if (error) return { success: false, error: error.message };

  if (statusChanged) {
    await logAccountAudit({
      accountId: id,
      actorUserId: internalUserId,
      actionType: 'account_status_changed',
      details: { from: current.pipeline_status, to: input.pipeline_status },
    });
  }
  // Siempre, aunque también cambie el estado: de esta fila sale cuándo se decidió el
  // responsable (`account-owner-hubspot-follow`).
  if (ownerChanged) {
    await logAccountAudit({
      accountId: id,
      actorUserId: internalUserId,
      actionType: 'account_owner_changed',
      details: { from: current.owner_id, to: input.owner_id },
    });
  }
  if (!statusChanged && !ownerChanged) {
    await logAccountAudit({
      accountId: id,
      actorUserId: internalUserId,
      actionType: 'account_updated',
      details: {},
    });
  }

  return { success: true };
}

// ============================================================
// Ficha de empresa — editar y llevar a HubSpot (propuesta 02-12)
// ============================================================

/**
 * Bryan 02-12 — al abrir la ficha o la página de una empresa, completa sus vacíos con HubSpot
 * (p. ej. la Macro industria que alguien llenó allá después). Sólo lectura de HubSpot, sólo
 * vacíos en SellUp, como mucho una vez cada 10 minutos. `true` si cambió algo visible (hay que releer).
 */
export async function refreshAccountFromHubSpot(accountId: string): Promise<boolean> {
  try {
    await requireActiveUser();
    const account = await getAccountById(accountId);
    if (!account?.hubspot_company_id) return false;
    const result = await refreshAccountFromHubSpotIfStale(createSupabaseAdminClient(), {
      accountId: account.id,
      hubspotCompanyId: account.hubspot_company_id,
      nowIso: new Date().toISOString(),
    });
    return result.status === 'filled' || result.status === 'notice_changed';
  } catch (error) {
    console.error('[refreshAccountFromHubSpot] failed', { accountId, error: error instanceof Error ? error.message : error });
    return false;
  }
}

/** Lo que el formulario necesita al abrirse: si puede editar y qué ya tiene valor en HubSpot. */
export async function getAccountProfileEditContext(accountId: string): Promise<AccountProfileEditContext> {
  const account = await getAccountById(accountId);
  if (!account) return { canEdit: false, hubspotFilled: null };
  const canEdit = account.can_edit === true;
  if (!canEdit || !account.hubspot_company_id) return { canEdit, hubspotFilled: null };
  const read = await readHubSpotCompanyProperties(account.hubspot_company_id, ['numberofemployees', 'industriaespecifica', 'pais']);
  if (!read.ok || !read.properties) return { canEdit, hubspotFilled: null };
  const filled = (value: string | null | undefined) => typeof value === 'string' && value.trim().length > 0;
  return {
    canEdit,
    hubspotFilled: {
      company_size: filled(read.properties.numberofemployees),
      industry: filled(read.properties.industriaespecifica),
      country: filled(read.properties.pais),
    },
  };
}

function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a?.trim() || null) === (b?.trim() || null);
}

/**
 * Guarda «Editar empresa» y escribe en HubSpot lo que el usuario cambió (reglas en
 * `account-profile-edit.ts`). Sólo el responsable, su líder o un admin. Si HubSpot falla, lo de
 * SellUp ya quedó y se avisa; un dominio sólo se guarda si se puede llevar a HubSpot (si no, la
 * siguiente sincronización lo borraría).
 */
export async function saveAccountProfileEdit(
  id: string,
  input: AccountProfileEditInput,
): Promise<AccountProfileEditResult> {
  await requireActiveUser();
  const current = await getAccountById(id);
  if (!current) return { success: false, error: 'Cuenta no encontrada' };
  if (current.can_edit !== true) return { success: false, error: ACCOUNT_EDIT_FORBIDDEN_MESSAGE };

  const notices: string[] = [];
  const hubspotId = current.hubspot_company_id?.trim() || null;

  // LinkedIn
  let linkedin: string | null | undefined;
  if (input.linkedin_url !== undefined) {
    const parsed = normalizeLinkedInCompanyInput(input.linkedin_url);
    if (!parsed.ok) return { success: false, error: parsed.error };
    linkedin = parsed.url;
  }
  const linkedinChanged =
    linkedin !== undefined && linkedin !== null && !sameLinkedInCompany(linkedin, current.linkedin_url ?? null);

  // Otros dominios: sólo se suman (borrar queda para más adelante).
  const primaryDomain = input.website !== undefined ? extractDomain(input.website) : current.domain;
  const accepted: string[] = [];
  if (input.new_additional_domains && input.new_additional_domains.length > 0) {
    const normalized = normalizeAdditionalDomainsInput(input.new_additional_domains, primaryDomain);
    if (normalized.rejected.length > 0) {
      const first = normalized.rejected[0];
      return { success: false, error: describeDomainReject(first.value, first.reason) };
    }
    for (const domain of newAdditionalDomains(current.additional_domains, normalized.domains)) {
      if (!hubspotId) {
        accepted.push(domain);
        continue;
      }
      const owner = await findOtherHubSpotCompanyWithDomain(domain, hubspotId);
      if (owner.status === 'free') accepted.push(domain);
      else if (owner.status === 'taken') {
        notices.push(`${domain} no se agregó: ya es de la empresa ${owner.name ?? `n.º ${owner.hubspotCompanyId}`} en HubSpot.`);
      } else {
        notices.push(`${domain} no se agregó: no pudimos comprobarlo en HubSpot. Inténtalo de nuevo.`);
      }
    }
  }

  const { linkedin_url: _linkedinInput, new_additional_domains: _domainsInput, ...base } = input;
  void _linkedinInput;
  void _domainsInput;
  const saved = await updateAccount(id, {
    ...base,
    ...(linkedin !== undefined ? { linkedin_url: linkedin } : {}),
    ...(accepted.length > 0 ? { additional_domains: mergeAccountAdditionalDomains(current.additional_domains, accepted) } : {}),
  });
  if (!saved.success) return saved;

  if (!hubspotId) return { success: true, notices };

  // Qué cambió el usuario (sólo eso viaja).
  const sizeChanged = input.company_size !== undefined && !!input.company_size && !sameText(input.company_size, current.company_size);
  const industryChanged = input.industry !== undefined && !!input.industry && !sameText(input.industry, current.industry);
  const countryChanged =
    input.country_code !== undefined && !!input.country_code && !sameText(input.country_code, current.country_code);
  const websiteChanged = input.website !== undefined && !!input.website && !sameText(input.website, current.website);
  // Bryan 02-12: aunque no haya cambiado nada, lo que SellUp tiene y HubSpot no, viaja. Por eso
  // ya no se sale aquí cuando no hubo cambios: se lee HubSpot y se llenan sus vacíos.
  const after = {
    website: input.website !== undefined ? input.website.trim() || null : current.website,
    industry: input.industry !== undefined ? input.industry || null : current.industry,
    company_size: input.company_size !== undefined ? input.company_size || null : current.company_size,
    country: input.country !== undefined ? input.country?.trim() || null : current.country,
    country_code: input.country_code !== undefined ? input.country_code || null : current.country_code,
  };

  const failNotice = 'Se guardó en SellUp, pero no pudimos escribir en HubSpot. Vuelve a guardar para reintentar.';
  // Se lee HubSpot AHORA, no con lo que tenía SellUp: alguien pudo llenarlo entre tanto.
  let read = await readHubSpotCompanyProperties(hubspotId, [...HUBSPOT_PROFILE_EDIT_PROPERTIES]);
  if (!read.ok) read = await readHubSpotCompanyProperties(hubspotId, [...HUBSPOT_PROFILE_EDIT_PROPERTIES]);
  if (!read.ok || !read.properties) {
    console.error('[saveAccountProfileEdit] HubSpot read failed', { accountId: id, error: read.error ?? null });
    return { success: true, notices: [...notices, failNotice] };
  }

  const plan = planHubSpotProfileEdit({
    current: read.properties,
    changed: {
      ...(sizeChanged ? { company_size: input.company_size } : {}),
      industryChanged,
      industryMacro: industryChanged ? (resolveMacroIndustryByDisplayName(input.industry)?.displayName ?? null) : null,
      ...(countryChanged
        ? { country: input.country?.trim() || null, pais: hubSpotPaisForCountryCode(input.country_code) }
        : {}),
      linkedinChanged,
      linkedin: linkedin ?? null,
      additionalDomains: accepted,
      websiteChanged,
      website: websiteChanged ? after.website : null,
    },
    sellup: {
      company_size: after.company_size,
      industryMacro: resolveMacroIndustryByDisplayName(after.industry)?.displayName ?? null,
      country: after.country,
      pais: hubSpotPaisForCountryCode(after.country_code),
      website: after.website,
    },
  });
  // El dominio principal no puede ser el de otra ficha de HubSpot: si lo es, ni sitio ni dominio.
  if (plan.properties.domain) {
    const owner = await findOtherHubSpotCompanyWithDomain(plan.properties.domain, hubspotId);
    if (owner.status !== 'free') {
      const domain = plan.properties.domain;
      delete plan.properties.domain;
      delete plan.properties.website;
      notices.push(
        owner.status === 'taken'
          ? `Sitio web: ${domain} ya es de la empresa ${owner.name ?? `n.º ${owner.hubspotCompanyId}`} en HubSpot; queda solo en SellUp.`
          : `Sitio web: no pudimos comprobar ${domain} en HubSpot. Vuelve a guardar para reintentar.`,
      );
    }
  }
  for (const item of plan.localOnly) {
    const note = item.reason === 'hubspot_has_value' ? HUBSPOT_HAS_VALUE_NOTE : NOT_IN_TAXONOMY_NOTE;
    notices.push(`${hubSpotSyncedFieldLabel(item.field)}: ${note}`);
  }
  if (Object.keys(plan.properties).length === 0) return { success: true, notices };

  let written = await updateHubSpotCompanyProperties(hubspotId, plan.properties);
  if (!written.ok) written = await updateHubSpotCompanyProperties(hubspotId, plan.properties);
  if (!written.ok || written.rejected.length > 0) {
    console.error('[saveAccountProfileEdit] HubSpot write failed', {
      accountId: id,
      error: written.error ?? null,
      rejected: written.rejected,
    });
    notices.push(failNotice);
  }
  return { success: true, notices };
}

// ============================================================
// Notas en línea (propuesta 03-12)
// ============================================================

/**
 * Guarda sólo las notas, desde la tarjeta «Notas» de la ficha o de la página. Misma regla de
 * permiso que «Editar empresa»; texto vacío las borra; hasta 5.000 caracteres. No lee ni escribe
 * HubSpot (las notas no viajan), por eso no pasa por `saveAccountProfileEdit`. `updateAccount`
 * deja la auditoría.
 */
export async function saveAccountNotes(
  accountId: string,
  notes: string,
): Promise<{ success: true; notes: string | null } | { success: false; error: string }> {
  await requireActiveUser();
  const current = await getAccountById(accountId);
  if (!current) return { success: false, error: 'Cuenta no encontrada' };
  const plan = planAccountNotesSave({ canEdit: current.can_edit === true, notes });
  if (!plan.ok) return { success: false, error: plan.error };
  const saved = await updateAccount(accountId, { notes: plan.notes ?? '' });
  if (!saved.success) return saved;
  return { success: true, notes: plan.notes };
}

// ============================================================
// archiveAccount
// ============================================================

/**
 * Archivar (dueña 25-11): cualquier usuario activo, sobre las empresas de su alcance —admin todo;
 * manager/líder lo suyo y lo de su gente; vendedor/Growth lo suyo—. La RLS de `accounts` (166)
 * exige lo mismo al actualizar; aquí se revisa antes para dar un mensaje claro.
 */
export async function archiveAccount(
  id: string,
): Promise<{ success: true } | { success: false; error: string }> {
  const { internalUserId } = await requireActiveUser();
  if (!(await canActOnAccount(id))) return { success: false, error: OUT_OF_SCOPE_MESSAGE };

  const supabase = await createClient();
  // El estado que tenía: «Restaurar» la devuelve ahí.
  const { data: before } = await supabase.from('accounts').select('pipeline_status').eq('id', id).maybeSingle();

  const { error } = await supabase
    .from('accounts')
    .update({
      archived_at: new Date().toISOString(),
      archived_by: internalUserId,
      pipeline_status: 'archived',
      updated_by: internalUserId,
    })
    .eq('id', id)
    .is('archived_at', null);

  if (error) return { success: false, error: error.message };

  await logAccountAudit({
    accountId: id,
    actorUserId: internalUserId,
    actionType: 'account_archived',
    details: archiveAuditDetails((before as { pipeline_status?: string } | null)?.pipeline_status),
  });

  return { success: true };
}

/** Tope de una selección en lote (la lista puede mostrar más). */
const ARCHIVE_ACCOUNTS_MAX = 200;

/**
 * Archiva varias empresas de una vez (barra de selección de la tabla). Mismas reglas
 * que `archiveAccount`: cualquier usuario activo sobre las de su alcance, salen del pipeline
 * activo y cada una queda en auditoría. Las que ya estaban archivadas no cuentan; si alguna
 * seleccionada está fuera del alcance, no se archiva ninguna (se dice por qué).
 */
export async function archiveAccounts(
  ids: string[],
): Promise<{ success: true; archived: number } | { success: false; error: string }> {
  const { internalUserId } = await requireActiveUser();

  const uniqueIds = [...new Set(ids.filter((id) => typeof id === 'string' && id.length > 0))];
  if (uniqueIds.length === 0) return { success: false, error: 'No hay empresas seleccionadas' };
  if (uniqueIds.length > ARCHIVE_ACCOUNTS_MAX) {
    return { success: false, error: `Puedes archivar hasta ${ARCHIVE_ACCOUNTS_MAX} empresas a la vez` };
  }
  if (!(await allAccountsInScope(uniqueIds))) return { success: false, error: OUT_OF_SCOPE_MESSAGE };

  const supabase = await createClient();
  const { data: before } = await supabase.from('accounts').select('id, pipeline_status').in('id', uniqueIds);
  const previousStatus = new Map(
    ((before ?? []) as Array<{ id: string; pipeline_status: string | null }>).map((row) => [row.id, row.pipeline_status]),
  );
  const { data, error } = await supabase
    .from('accounts')
    .update({
      archived_at: new Date().toISOString(),
      archived_by: internalUserId,
      pipeline_status: 'archived',
      updated_by: internalUserId,
    })
    .in('id', uniqueIds)
    .is('archived_at', null)
    .select('id');

  if (error) return { success: false, error: error.message };

  const archivedIds = (data ?? []).map((row) => row.id as string);
  await Promise.all(
    archivedIds.map((accountId) =>
      logAccountAudit({
        accountId,
        actorUserId: internalUserId,
        actionType: 'account_archived',
        details: archiveAuditDetails(previousStatus.get(accountId), { bulk: true, selection_size: uniqueIds.length }),
      }),
    ),
  );

  return { success: true, archived: archivedIds.length };
}

/** ¿Todas estas empresas están en el alcance de quien pide? Falla cerrado si alguna no existe. */
async function allAccountsInScope(ids: string[]): Promise<boolean> {
  const scopeIds = await currentScopeUserIds();
  if (scopeIds === null) return true;
  const { data, error } = await createSupabaseAdminClient()
    .from('accounts')
    .select('id, owner_id')
    .in('id', ids);
  if (error || !data || data.length !== ids.length) return false;
  // HUBSPOT-OWNER-GUARD-1 — sólo el responsable (haber creado la empresa ya no da acceso).
  return (data as Array<{ owner_id: string | null }>).every((row) => anyInScope(scopeIds, [row.owner_id]));
}

/**
 * Una ficha activa de la misma empresa (mismo Company ID de HubSpot o mismo dominio). Se busca
 * con el cliente de servicio: la de otra persona fuera del alcance también cuenta, si no un
 * vendedor podría restaurar un duplicado que no ve.
 */
async function findActiveTwin(
  supabase: ReturnType<typeof createSupabaseAdminClient>,
  account: { id: string; hubspot_company_id: string | null; domain: string | null },
): Promise<ActiveTwin | null> {
  const checks: Array<['hubspot_company_id' | 'domain', string]> = [];
  if (account.hubspot_company_id) checks.push(['hubspot_company_id', account.hubspot_company_id]);
  if (account.domain) checks.push(['domain', account.domain]);
  for (const [column, value] of checks) {
    const { data } = await supabase
      .from('accounts')
      .select('id, name')
      .eq(column, value)
      .is('archived_at', null)
      .neq('id', account.id)
      .limit(1)
      .maybeSingle();
    if (data) return data as ActiveTwin;
  }
  return null;
}

/**
 * «Restaurar empresa» (dueña 25-11): deshace «Archivar». Quien puede archivarla (cualquier usuario
 * activo, sobre las de su alcance) puede restaurarla. Vuelve
 * al estado que tenía al archivarla (o «Nueva» si no quedó registrado), con su responsable,
 * contactos e historial intactos: archivar no borra nada. Si la empresa ya volvió a entrar
 * con otra ficha activa, no se restaura (quedaría duplicada) y se dice cuál es.
 */
export async function restoreAccount(
  id: string,
): Promise<{ success: true } | { success: false; error: string }> {
  const { internalUserId } = await requireActiveUser();
  if (!(await canActOnAccount(id))) return { success: false, error: OUT_OF_SCOPE_MESSAGE };

  const supabase = await createClient();
  const { data: account, error: readError } = await supabase
    .from('accounts')
    .select('id, hubspot_company_id, domain, archived_at')
    .eq('id', id)
    .maybeSingle();
  if (readError) return { success: false, error: readError.message };
  if (!account) return { success: false, error: 'No encontramos la empresa.' };
  const row = account as { id: string; hubspot_company_id: string | null; domain: string | null; archived_at: string | null };
  if (!row.archived_at) return { success: true };

  const conflict = restoreConflictMessage(await findActiveTwin(createSupabaseAdminClient(), row));
  if (conflict) return { success: false, error: conflict };

  const { data: lastArchive } = await supabase
    .from('account_audit')
    .select('details')
    .eq('account_id', id)
    .eq('action_type', 'account_archived')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const status = restoredPipelineStatus(
    (lastArchive as { details?: Record<string, unknown> } | null)?.details?.previous_pipeline_status,
  );

  const { error } = await supabase
    .from('accounts')
    .update({ archived_at: null, archived_by: null, pipeline_status: status, updated_by: internalUserId })
    .eq('id', id)
    .not('archived_at', 'is', null);
  if (error) return { success: false, error: error.message };

  // La tabla de auditoría sólo admite sus tipos de siempre (migración 038): se registra como
  // cambio de estado, marcado como restauración.
  await logAccountAudit({
    accountId: id,
    actorUserId: internalUserId,
    actionType: 'account_status_changed',
    details: { restored: true, from: 'archived', to: status },
  });
  revalidatePath('/accounts');
  return { success: true };
}

// ============================================================
// assignAccountsToUser — «Asignar a…» (BULK-COMPANY-ASSIGNMENT-1)
// ============================================================

/**
 * Cambia el responsable de una o varias empresas. Dueña 12-11: admin, manager,
 * líder y Growth asignan a cualquier usuario activo; el vendedor, sólo a sí
 * mismo (`loadAssignmentTarget`). Con el alcance comercial encendido, solo se
 * asigna lo que quien asigna puede ver (en cascada).
 * Cada empresa que cambia queda en auditoría y quien recibe tiene un aviso en la
 * campanita. No escribe en HubSpot.
 */
export async function assignAccountsToUser(
  accountIds: string[],
  targetUserId: string,
): Promise<AssignmentActionResult> {
  const { internalUserId } = await requireActiveUser();

  const request = validateAssignmentRequest({ ids: accountIds, targetUserId });
  if (!request.ok) return { success: false, error: request.error };

  const supabase = await createClient();
  const assigner = await loadAssignmentActor();
  if (!assigner || assigner.id !== internalUserId) return { success: false, error: 'Tu sesión no está activa. Vuelve a entrar.' };
  const [targetResult, actor] = await Promise.all([
    loadAssignmentTarget(assigner, request.targetUserId),
    loadActiveAssignmentUser(createSupabaseAdminClient(), internalUserId),
  ]);
  if (!targetResult.ok) return { success: false, error: targetResult.error };
  const target = targetResult.user;

  const { data: rows, error: loadError } = await supabase
    .from('accounts')
    .select('id, name, owner_id, hubspot_company_id')
    .in('id', request.ids)
    .is('archived_at', null);
  if (loadError) return { success: false, error: loadError.message };

  const scopeIds = await resolveAccountScopeIds();
  const allowed = scopeIds === null ? null : new Set(scopeIds);
  const visible = (rows ?? []).filter(
    (row) =>
      allowed === null ||
      // HUBSPOT-OWNER-GUARD-1 — sólo el responsable (haber creado la empresa ya no da acceso).
      (row.owner_id != null && allowed.has(row.owner_id as string)),
  );

  const { toChange, alreadyOwned } = partitionByCurrentOwner(
    visible.map((row) => ({
      id: row.id as string,
      name: row.name as string,
      currentOwnerId: (row.owner_id as string | null) ?? null,
    })),
    target.id,
  );

  // HUBSPOT-OWNER-GUARD-1 — las que en HubSpot son de otra persona (y no están libres) no se
  // reasignan; si ninguna se pudo, se dice por qué.
  const hubspotGuard = await checkAccountsAssignableTo(
    createSupabaseAdminClient(),
    toChange.map((row) => {
      const source = visible.find((v) => v.id === row.id);
      return { id: row.id, name: row.name, hubspot_company_id: (source?.hubspot_company_id as string | null) ?? null };
    }),
    target.id,
  );
  if (toChange.length > 0 && hubspotGuard.allowedIds.size === 0) {
    return {
      success: false,
      error:
        hubspotGuard.blocked.length === 1
          ? hubspotGuard.blocked[0].message
          : `Ninguna se reasignó: ${hubspotGuard.blocked.length} empresas son de otra persona en HubSpot y no están libres (o no se pudo comprobar).`,
    };
  }
  const assignable = toChange.filter((row) => hubspotGuard.allowedIds.has(row.id));

  let changed: typeof toChange = [];
  if (assignable.length > 0) {
    // Migración 166: reasignar a alguien de fuera saca la empresa del alcance de quien
    // asigna, y con la sesión Postgres lo rechaza. El alcance ya se filtró arriba
    // (`visible`) y la regla de a quién se puede asignar también (`loadAssignmentTarget`).
    const { data: updated, error: updateError } = await createSupabaseAdminClient()
      .from('accounts')
      .update({ owner_id: target.id, updated_by: internalUserId })
      .in('id', assignable.map((row) => row.id))
      .is('archived_at', null)
      .select('id');
    if (updateError) return { success: false, error: updateError.message };

    const updatedIds = new Set((updated ?? []).map((row) => row.id as string));
    changed = assignable.filter((row) => updatedIds.has(row.id));

    if (changed.length > 0) {
      const { error: auditError } = await supabase.from('account_audit').insert(
        changed.map((row) => ({
          account_id: row.id,
          actor_user_id: internalUserId,
          action_type: 'account_owner_changed' as const,
          details: {
            from: row.currentOwnerId,
            to: target.id,
            via: 'assign_action',
            selection_size: request.ids.length,
          },
        })),
      );
      if (auditError) {
        console.error('[assignAccountsToUser] audit insert failed:', auditError.message);
      }
    }
  }

  await notifyAssignment({
    kind: 'accounts',
    actor,
    target,
    count: changed.length,
    sampleNames: changed.map((row) => row.name),
  });

  revalidatePath('/accounts');

  return {
    success: true,
    assigned: changed.length,
    alreadyOwned: alreadyOwned.length,
    skipped: request.ids.length - changed.length - alreadyOwned.length,
    targetName: assignmentUserName(target),
  };
}

// ============================================================
// logAccountAudit — interno
// ============================================================

// Sin `export`: en un archivo 'use server' sería una acción con un actor cualquiera.
async function logAccountAudit({
  accountId,
  actorUserId,
  actionType,
  details,
}: {
  accountId: string;
  actorUserId: string | null;
  actionType: AccountAuditAction;
  details: Record<string, unknown>;
}): Promise<void> {
  const supabase = await createClient();
  await supabase.from('account_audit').insert({
    account_id: accountId,
    actor_user_id: actorUserId,
    action_type: actionType,
    details,
  });
}

// ============================================================
// getActiveUsers — para selector de owner
// ============================================================

/**
 * Personas elegibles como responsable o en «Asignar a…», según el rol de quien
 * pide (dueña 12-11): admin, manager, líder y Growth ven a todos los usuarios
 * activos; el vendedor, sólo a sí mismo.
 */
export async function getActiveUsers(): Promise<InternalUserOption[]> {
  await requireActiveUser();
  return (await listAssignableUsers()) as InternalUserOption[];
}
