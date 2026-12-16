// LLAMATON-1 — El plan de cada corrida del llamatón (nació como «ensayo», decisión 3).
//
// Lee las empresas con «Envío SellUp» en HubSpot y arma, para cada una, el plan de
// `planLlamatonCompany`. SÓLO LECTURA: no crea ni cambia nada en SellUp ni en HubSpot, no
// llama a Claude ni a Apollo, no manda avisos. Lo que devuelve es el plan que aplica el
// modo real (`llamaton-run`). La pantalla ya no lo muestra (16-12).

import type { SupabaseClient } from '@supabase/supabase-js';
import { accountDomainOrFilter } from '@/modules/accounts/account-domain-filter';
import { readHubSpotCompanyContacts } from '@/server/integrations/hubspot-lookup/hubspot-lookup.server';
import {
  readLlamatonHubSpotOwners,
  readLlamatonStatusFilter,
  resolveLlamatonToken,
  searchLlamatonCompanies,
  type LlamatonHubSpotFailure,
  type LlamatonHubSpotOwner,
} from './llamaton-hubspot.server';
import type { LlamatonStatusFilter } from './llamaton-hubspot-status';
import {
  hasReach,
  llamatonRunLabel,
  planLlamatonCompany,
  summarizeLlamatonRun,
  type LlamatonCompanyPlan,
  type LlamatonDiscardedCandidate,
  type LlamatonExistingAccount,
  type LlamatonHubSpotCompany,
  type LlamatonOwnerResolution,
  type LlamatonRunSummary,
} from './llamaton-plan';

/** Empresas que se revisan a la vez (HubSpot acepta ~5 pedidos por segundo). */
const CONCURRENCY = 4;

export type LlamatonSellUpContacts = { withReach: number; hubspotContactIds: ReadonlySet<string>; emails: ReadonlySet<string> };
export type LlamatonHubSpotContact = { id: string; email: string | null; phone: string | null; mobilePhone: string | null };

export interface LlamatonShadowDeps {
  resolveToken: () => Promise<string | null>;
  readStatusFilter: (token: string) => ReturnType<typeof readLlamatonStatusFilter>;
  readOwners: (token: string) => ReturnType<typeof readLlamatonHubSpotOwners>;
  searchCompanies: (token: string, filter: LlamatonStatusFilter) => ReturnType<typeof searchLlamatonCompanies>;
  findUserByEmail: (email: string) => Promise<{ id: string; name: string } | null>;
  findAccount: (company: LlamatonHubSpotCompany) => Promise<LlamatonExistingAccount | null>;
  findDiscarded: (domain: string) => Promise<LlamatonDiscardedCandidate | null>;
  loadSellUpContacts: (accountId: string) => Promise<LlamatonSellUpContacts>;
  readHubSpotContacts: (hubspotCompanyId: string) => Promise<LlamatonHubSpotContact[]>;
  now: () => Date;
}

export type LlamatonShadowPlanRow = LlamatonCompanyPlan & { error: string | null };

export type LlamatonShadowReport =
  | {
      status: 'ok';
      generatedAt: string;
      label: string;
      filter: LlamatonStatusFilter;
      truncated: boolean;
      plans: LlamatonShadowPlanRow[];
      summary: LlamatonRunSummary;
      /** Empresas que no se pudieron revisar (se muestran con su error). */
      failed: Array<{ hubspotCompanyId: string; name: string; error: string }>;
    }
  | { status: 'unavailable'; failure: LlamatonHubSpotFailure };

async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await fn(items[index] as T);
    }
  });
  await Promise.all(workers);
  return out;
}

async function resolveOwner(
  company: LlamatonHubSpotCompany,
  owners: ReadonlyMap<string, LlamatonHubSpotOwner>,
  deps: LlamatonShadowDeps,
  cache: Map<string, Promise<{ id: string; name: string } | null>>,
): Promise<LlamatonOwnerResolution> {
  if (!company.hubspotOwnerId) return { kind: 'no_owner' };
  const owner = owners.get(company.hubspotOwnerId) ?? null;
  const email = owner?.email?.toLowerCase() ?? null;
  if (email) {
    if (!cache.has(email)) cache.set(email, deps.findUserByEmail(email));
    const user = await cache.get(email);
    if (user) return { kind: 'sellup_user', userId: user.id, userName: user.name, hubspotOwnerName: owner?.name ?? null };
  }
  return {
    kind: 'owner_without_user',
    hubspotOwnerId: company.hubspotOwnerId,
    hubspotOwnerName: owner?.name ?? null,
    hubspotOwnerEmail: owner?.email ?? null,
  };
}

/** Contactos con correo o teléfono: los de SellUp y los de HubSpot que no están ya en SellUp. */
async function countContacts(
  company: LlamatonHubSpotCompany,
  existing: LlamatonExistingAccount | null,
  deps: LlamatonShadowDeps,
): Promise<{ sellup: number; hubspotOnly: number }> {
  const sellup = existing ? await deps.loadSellUpContacts(existing.id) : null;
  const sellupCount = sellup?.withReach ?? 0;
  // Con contactos suficientes en SellUp, o sin asociados en HubSpot, no hace falta leer HubSpot.
  if (sellupCount > 0 || company.associatedContacts === 0) return { sellup: sellupCount, hubspotOnly: 0 };
  const hubspot = await deps.readHubSpotContacts(company.hubspotCompanyId);
  const hubspotOnly = hubspot.filter((contact) => {
    if (!hasReach(contact)) return false;
    if (sellup?.hubspotContactIds.has(contact.id)) return false;
    const email = contact.email?.trim().toLowerCase();
    return !(email && sellup?.emails.has(email));
  }).length;
  return { sellup: sellupCount, hubspotOnly };
}

export async function buildLlamatonShadowReport(deps: LlamatonShadowDeps): Promise<LlamatonShadowReport> {
  const token = await deps.resolveToken();
  if (!token) return { status: 'unavailable', failure: { stage: 'token', httpStatus: null, message: 'HubSpot no está conectado' } };
  const filter = await deps.readStatusFilter(token);
  if (!filter.ok) return { status: 'unavailable', failure: filter.failure };
  const [owners, search] = await Promise.all([deps.readOwners(token), deps.searchCompanies(token, filter.filter)]);
  if (!owners.ok) return { status: 'unavailable', failure: owners.failure };
  if (!search.ok) return { status: 'unavailable', failure: search.failure };

  const userCache = new Map<string, Promise<{ id: string; name: string } | null>>();
  const failed: Array<{ hubspotCompanyId: string; name: string; error: string }> = [];
  const planOne = async (
    company: LlamatonHubSpotCompany,
    findExisting: LlamatonShadowDeps['findAccount'],
  ): Promise<LlamatonShadowPlanRow | null> => {
    try {
      const [owner, existing] = await Promise.all([
        resolveOwner(company, owners.owners, deps, userCache),
        findExisting(company),
      ]);
      const discarded = !existing && company.domain ? await deps.findDiscarded(company.domain) : null;
      const contacts = await countContacts(company, existing, deps);
      return { ...planLlamatonCompany({ company, owner, existing, discarded, contacts }), error: null };
    } catch (err) {
      failed.push({ hubspotCompanyId: company.hubspotCompanyId, name: company.name, error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  };
  const rows = await mapWithConcurrency(search.companies, CONCURRENCY, (company) => planOne(company, deps.findAccount));
  // Dos empresas de la tanda con el mismo sitio web (Alsea Uruguay / Alsea Sudamérica) no se
  // quedan con la misma ficha: la primera la toma y las demás tienen la suya.
  const takenAccountIds = new Set<string>();
  const plans: LlamatonShadowPlanRow[] = [];
  for (const [index, row] of rows.entries()) {
    const account = row?.account;
    const isTaken = account?.action === 'use_existing' && account.matchedBy === 'domain' && takenAccountIds.has(account.accountId);
    const plan = isTaken ? await planOne(search.companies[index] as LlamatonHubSpotCompany, async () => null) : row;
    if (!plan) continue;
    if (plan.account.action === 'use_existing') takenAccountIds.add(plan.account.accountId);
    plans.push(plan);
  }
  const now = deps.now();
  return {
    status: 'ok',
    generatedAt: now.toISOString(),
    label: llamatonRunLabel(now),
    filter: filter.filter,
    truncated: search.truncated,
    plans,
    summary: summarizeLlamatonRun(plans),
    failed,
  };
}

// ── Lecturas de SellUp (sólo SELECT) ─────────────────────────────────────────

const ACCOUNT_SELECT =
  'id, name, owner_id, archived_at, sales_status, sales_status_reason, sales_status_at, tax_identifier, legal_name, country, industry, company_size, website, linkedin_url, llamaton:metadata->llamaton, owner:internal_users!accounts_owner_id_fkey(full_name)';

type AccountRow = {
  id: string;
  name: string;
  owner_id: string | null;
  archived_at: string | null;
  sales_status: string | null;
  sales_status_reason: string | null;
  sales_status_at: string | null;
  tax_identifier: string | null;
  legal_name: string | null;
  country: string | null;
  industry: string | null;
  company_size: string | null;
  website: string | null;
  linkedin_url: string | null;
  llamaton: { processed_at?: string | null; pending_since?: string | null } | null;
  owner: { full_name: string | null } | Array<{ full_name: string | null }> | null;
};

function toExisting(row: AccountRow, matchedBy: 'hubspot_id' | 'domain'): LlamatonExistingAccount {
  const owner = Array.isArray(row.owner) ? row.owner[0] : row.owner;
  return {
    id: row.id,
    name: row.name,
    matchedBy,
    ownerId: row.owner_id,
    ownerName: owner?.full_name ?? null,
    archivedAt: row.archived_at,
    salesStatus: row.sales_status,
    salesStatusReason: row.sales_status_reason,
    salesStatusAt: row.sales_status_at,
    snapshot: {
      owner_id: row.owner_id,
      tax_identifier: row.tax_identifier,
      legal_name: row.legal_name,
      country: row.country,
      industry: row.industry,
      company_size: row.company_size,
      website: row.website,
      linkedin_url: row.linkedin_url,
    },
    lastLlamatonAt: typeof row.llamaton?.processed_at === 'string' ? row.llamaton.processed_at : null,
    llamatonPendingSince: typeof row.llamaton?.pending_since === 'string' ? row.llamaton.pending_since : null,
  };
}

export function defaultLlamatonShadowDeps(admin: SupabaseClient): LlamatonShadowDeps {
  return {
    resolveToken: () => resolveLlamatonToken(),
    readStatusFilter: (token) => readLlamatonStatusFilter(token),
    readOwners: (token) => readLlamatonHubSpotOwners(token),
    searchCompanies: (token, filter) => searchLlamatonCompanies(token, filter),
    findUserByEmail: async (email) => {
      const { data, error } = await admin
        .from('internal_users')
        .select('id, full_name')
        .ilike('email', email.trim().replace(/[\\%_]/g, (char) => `\\${char}`))
        .eq('access_status', 'active')
        .is('archived_at', null)
        .is('suspended_at', null)
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(`usuario: ${error.message}`);
      return data ? { id: data.id as string, name: (data.full_name as string | null) ?? email } : null;
    },
    findAccount: async (company) => {
      // Decisión 6: también las archivadas — vuelven a la lista. Activas primero.
      const byId = await admin
        .from('accounts')
        .select(ACCOUNT_SELECT)
        .eq('hubspot_company_id', company.hubspotCompanyId)
        .order('archived_at', { ascending: false, nullsFirst: true })
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (byId.error) throw new Error(`ficha: ${byId.error.message}`);
      if (byId.data) return toExisting(byId.data as unknown as AccountRow, 'hubspot_id');
      const domainFilter = accountDomainOrFilter(company.domain);
      if (!domainFilter) return null;
      const byDomain = await admin
        .from('accounts')
        .select(ACCOUNT_SELECT)
        .or(domainFilter)
        // Un sitio web puede ser de varias empresas (Heineken MX y Heineken Ecuador): la ficha ya
        // vinculada a otra empresa de HubSpot es de esa otra, no se toma.
        .is('hubspot_company_id', null)
        .order('archived_at', { ascending: false, nullsFirst: true })
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (byDomain.error) throw new Error(`ficha por dominio: ${byDomain.error.message}`);
      return byDomain.data ? toExisting(byDomain.data as unknown as AccountRow, 'domain') : null;
    },
    findDiscarded: async (domain) => {
      const { data, error } = await admin
        .from('prospect_discarded_dispositions')
        .select('name, reason_code, created_at, batch:prospect_batches(created_by_user:internal_users!prospect_batches_created_by_fkey(full_name))')
        .eq('status', 'discarded')
        .eq('domain', domain)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(`descartadas: ${error.message}`);
      if (!data) return null;
      const batch = (Array.isArray(data.batch) ? data.batch[0] : data.batch) as
        | { created_by_user?: { full_name?: string | null } | Array<{ full_name?: string | null }> | null }
        | null;
      const user = Array.isArray(batch?.created_by_user) ? batch?.created_by_user[0] : batch?.created_by_user;
      return {
        name: (data.name as string | null) ?? domain,
        reasonCode: (data.reason_code as string | null) ?? null,
        discardedAt: (data.created_at as string | null) ?? null,
        searchOwnerName: user?.full_name ?? null,
      };
    },
    loadSellUpContacts: async (accountId) => {
      const { data, error } = await admin
        .from('contacts')
        .select('email, phone, mobile_phone, hubspot_contact_id')
        .eq('account_id', accountId)
        .is('archived_at', null)
        .limit(500);
      if (error) throw new Error(`contactos: ${error.message}`);
      const rows = (data ?? []) as Array<{ email: string | null; phone: string | null; mobile_phone: string | null; hubspot_contact_id: string | null }>;
      return {
        withReach: rows.filter((r) => hasReach({ email: r.email, phone: r.phone, mobilePhone: r.mobile_phone })).length,
        hubspotContactIds: new Set(rows.map((r) => r.hubspot_contact_id).filter((v): v is string => Boolean(v))),
        emails: new Set(rows.map((r) => r.email?.trim().toLowerCase()).filter((v): v is string => Boolean(v))),
      };
    },
    readHubSpotContacts: async (hubspotCompanyId) => {
      const contacts = await readHubSpotCompanyContacts(hubspotCompanyId);
      return contacts.map((c) => ({ id: c.id, email: c.email, phone: c.phone, mobilePhone: c.mobilePhone }));
    },
    now: () => new Date(),
  };
}
