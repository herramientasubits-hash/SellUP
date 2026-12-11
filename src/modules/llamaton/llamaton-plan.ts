// LLAMATON-1 — Llamatón HubSpot → SellUp (núcleo puro)
//
// Growth marca empresas en HubSpot con «Enrichment status = Envío SellUp» (workflow de
// Nantel, corrido a mano). Cada mañana SellUp las toma y, por cada una, decide qué hacer:
// usar la ficha que ya existe o crearla, a quién asignarla (el dueño de HubSpot si es
// usuario de SellUp), si vuelve desde archivada o con estado, qué datos le faltan, si hay
// que buscarle un contacto y a quién avisar.
//
// Aquí sólo hay decisiones: sin E/S. El ensayo (modo sombra) muestra este plan sin cambiar
// nada; el modo real lo ejecuta detrás de sus banderas (decisiones de la dueña 10-12).

import { missingEnrichmentFields, type EnrichmentField, type EnrichmentSnapshot } from '@/modules/accounts/hubspot-enrichment-request';

/** Contactos con correo o teléfono que una empresa necesita para no buscar más (decisión 1). */
export const LLAMATON_MIN_CONTACTS_WITH_REACH = 1;

/** Una empresa marcada en HubSpot, tal como la trae la búsqueda. */
export type LlamatonHubSpotCompany = {
  hubspotCompanyId: string;
  name: string;
  domain: string | null;
  hubspotOwnerId: string | null;
  /** `num_associated_contacts` de HubSpot: con 0 no hace falta leer sus contactos. */
  associatedContacts: number;
};

/** El dueño de HubSpot traducido a SellUp. */
export type LlamatonOwnerResolution =
  | { kind: 'sellup_user'; userId: string; userName: string; hubspotOwnerName: string | null }
  /** Dueño en HubSpot que aún no tiene usuario activo en SellUp (decisión 7). */
  | { kind: 'owner_without_user'; hubspotOwnerId: string; hubspotOwnerName: string | null; hubspotOwnerEmail: string | null }
  /** La empresa no tiene dueño en HubSpot (decisión 13). */
  | { kind: 'no_owner' };

/** La ficha de SellUp que ya existe para esa empresa (incluso archivada). */
export type LlamatonExistingAccount = {
  id: string;
  name: string;
  matchedBy: 'hubspot_id' | 'domain';
  /** Encontrada por dominio pero vinculada a OTRA ficha de HubSpot. */
  linkedToOtherHubSpotId: string | null;
  ownerId: string | null;
  ownerName: string | null;
  archivedAt: string | null;
  salesStatus: string | null;
  salesStatusReason: string | null;
  salesStatusAt: string | null;
  snapshot: EnrichmentSnapshot;
  /** Cuándo la tomó el último llamatón (`metadata.llamaton.processed_at`). */
  lastLlamatonAt?: string | null;
  /** Desde cuándo espera usuario/dueño (`metadata.llamaton.pending_since`). */
  llamatonPendingSince?: string | null;
};

/** Una descartada de «Por revisar» con el mismo dominio (cuando no hay ficha). */
export type LlamatonDiscardedCandidate = {
  name: string;
  reasonCode: string | null;
  discardedAt: string | null;
  searchOwnerName: string | null;
};

export type LlamatonContactCounts = {
  /** Contactos de SellUp de la ficha con correo o teléfono. */
  sellup: number;
  /** Contactos asociados en HubSpot con correo o teléfono que no están ya en SellUp. */
  hubspotOnly: number;
};

export type LlamatonCompanyInput = {
  company: LlamatonHubSpotCompany;
  owner: LlamatonOwnerResolution;
  existing: LlamatonExistingAccount | null;
  discarded: LlamatonDiscardedCandidate | null;
  contacts: LlamatonContactCounts;
};

/** Avisos que dispararía (cada uno también por Slack, decisión 8). */
export type LlamatonNotice =
  /** Al vendedor: le llegó una empresa del llamatón. */
  | 'seller_new_company'
  /** Al responsable anterior: la empresa pasó a otra persona (decisión 5). */
  | 'previous_owner_reassigned'
  /** A Growth y admins: el dueño de HubSpot aún no tiene usuario (decisión 7). */
  | 'growth_owner_without_user'
  /** A Growth y admins: la empresa no tiene dueño en HubSpot (decisión 13). */
  | 'growth_no_owner';

export const LLAMATON_NOTICE_LABELS: Record<LlamatonNotice, string> = {
  seller_new_company: 'Al vendedor: empresa nueva del llamatón',
  previous_owner_reassigned: 'Al responsable anterior: pasó a otra persona',
  growth_owner_without_user: 'A Growth y admins: dueño sin usuario en SellUp',
  growth_no_owner: 'A Growth y admins: sin dueño en HubSpot',
};

export type LlamatonOutcome =
  /** Va a la Lista de empresas del vendedor. */
  | 'ready'
  /** Grupo «Pendientes de usuario»: se enriquece y espera a que el dueño tenga usuario. */
  | 'pending_user'
  /** Grupo «Sin owner»: se enriquece y espera a que tenga dueño en HubSpot. */
  | 'no_owner';

export const LLAMATON_OUTCOME_LABELS: Record<LlamatonOutcome, string> = {
  ready: 'Lista para el vendedor',
  pending_user: 'Pendiente de usuario',
  no_owner: 'Sin owner en HubSpot',
};

export type LlamatonOwnerAction =
  | { action: 'assign'; toUserId: string; toName: string }
  | { action: 'keep'; userId: string; name: string }
  | { action: 'reassign'; toUserId: string; toName: string; fromUserId: string; fromName: string | null }
  | { action: 'none' };

export type LlamatonCompanyPlan = {
  hubspotCompanyId: string;
  name: string;
  domain: string | null;
  account:
    | { action: 'use_existing'; accountId: string; accountName: string; matchedBy: 'hubspot_id' | 'domain'; linkHubSpotId: boolean }
    | { action: 'create' };
  /** Estado previo que se le quita al volver a la lista (decisión 6); `null` si estaba activa. */
  restore: { archivedAt: string | null; salesStatus: string | null; reason: string | null; at: string | null } | null;
  /** Era una descartada de «Por revisar» (sólo para mostrar en el banner). */
  previouslyDiscarded: LlamatonDiscardedCandidate | null;
  owner: LlamatonOwnerAction;
  hubspotOwnerName: string | null;
  missingFields: EnrichmentField[];
  contacts: LlamatonContactCounts & { withReach: number; willSearch: boolean };
  notices: LlamatonNotice[];
  outcome: LlamatonOutcome;
  /** Cuándo la tomó el último llamatón; el modo real no la repite dentro de la ventana. */
  lastLlamatonAt: string | null;
  /** Desde cuándo espera usuario/dueño: mientras siga esperando no se vuelve a enriquecer. */
  llamatonPendingSince: string | null;
};

const EMPTY_SNAPSHOT: EnrichmentSnapshot = {
  tax_identifier: null,
  legal_name: null,
  country: null,
  industry: null,
  company_size: null,
  website: null,
  linkedin_url: null,
  owner_id: null,
};

function decideOwner(owner: LlamatonOwnerResolution, existing: LlamatonExistingAccount | null): LlamatonOwnerAction {
  if (owner.kind !== 'sellup_user') return { action: 'none' };
  const current = existing?.ownerId ?? null;
  if (!current) return { action: 'assign', toUserId: owner.userId, toName: owner.userName };
  if (current === owner.userId) return { action: 'keep', userId: owner.userId, name: owner.userName };
  return { action: 'reassign', toUserId: owner.userId, toName: owner.userName, fromUserId: current, fromName: existing?.ownerName ?? null };
}

/** Estados que vienen de HubSpot (negocio abierto, cliente): no se quitan al volver. */
const HUBSPOT_SALES_STATUSES = new Set(['open_deal', 'customer']);

function decideRestore(existing: LlamatonExistingAccount | null): LlamatonCompanyPlan['restore'] {
  if (!existing) return null;
  const manualStatus = existing.salesStatus && !HUBSPOT_SALES_STATUSES.has(existing.salesStatus) ? existing.salesStatus : null;
  if (!existing.archivedAt && !manualStatus) return null;
  return {
    archivedAt: existing.archivedAt,
    salesStatus: manualStatus,
    reason: manualStatus ? existing.salesStatusReason : null,
    at: existing.salesStatusAt ?? existing.archivedAt,
  };
}

function hubspotOwnerName(owner: LlamatonOwnerResolution): string | null {
  if (owner.kind === 'no_owner') return null;
  return owner.hubspotOwnerName;
}

/** Qué haría el llamatón con UNA empresa. */
export function planLlamatonCompany(input: LlamatonCompanyInput): LlamatonCompanyPlan {
  const { company, owner, existing } = input;
  const ownerAction = decideOwner(owner, existing);
  const outcome: LlamatonOutcome =
    owner.kind === 'sellup_user' ? 'ready' : owner.kind === 'owner_without_user' ? 'pending_user' : 'no_owner';
  const withReach = Math.max(0, input.contacts.sellup) + Math.max(0, input.contacts.hubspotOnly);
  // Decisión 7: sin usuario (o sin dueño) no se buscan contactos hasta que lo tenga.
  const willSearch = outcome === 'ready' && withReach < LLAMATON_MIN_CONTACTS_WITH_REACH;

  const notices: LlamatonNotice[] = [];
  if (ownerAction.action === 'assign' || ownerAction.action === 'reassign') notices.push('seller_new_company');
  if (ownerAction.action === 'reassign') notices.push('previous_owner_reassigned');
  if (outcome === 'pending_user') notices.push('growth_owner_without_user');
  if (outcome === 'no_owner') notices.push('growth_no_owner');

  return {
    hubspotCompanyId: company.hubspotCompanyId,
    name: company.name,
    domain: company.domain,
    account: existing
      ? {
          action: 'use_existing',
          accountId: existing.id,
          accountName: existing.name,
          matchedBy: existing.matchedBy,
          linkHubSpotId: existing.matchedBy === 'domain' && existing.linkedToOtherHubSpotId === null,
        }
      : { action: 'create' },
    restore: decideRestore(existing),
    previouslyDiscarded: existing ? null : input.discarded,
    owner: ownerAction,
    hubspotOwnerName: hubspotOwnerName(owner),
    missingFields: missingEnrichmentFields(existing?.snapshot ?? EMPTY_SNAPSHOT),
    contacts: { ...input.contacts, withReach, willSearch },
    notices,
    outcome,
    lastLlamatonAt: existing?.lastLlamatonAt ?? null,
    llamatonPendingSince: existing?.llamatonPendingSince ?? null,
  };
}

export type LlamatonRunSummary = {
  total: number;
  byOutcome: Record<LlamatonOutcome, number>;
  toCreate: number;
  restored: number;
  reassigned: number;
  contactSearches: number;
  /** Por vendedor que recibiría empresas, de más a menos. */
  perSeller: Array<{ userId: string; name: string; companies: number }>;
};

export function summarizeLlamatonRun(plans: readonly LlamatonCompanyPlan[]): LlamatonRunSummary {
  const byOutcome: Record<LlamatonOutcome, number> = { ready: 0, pending_user: 0, no_owner: 0 };
  const sellers = new Map<string, { userId: string; name: string; companies: number }>();
  let toCreate = 0;
  let restored = 0;
  let reassigned = 0;
  let contactSearches = 0;
  for (const plan of plans) {
    byOutcome[plan.outcome] += 1;
    if (plan.account.action === 'create') toCreate += 1;
    if (plan.restore) restored += 1;
    if (plan.owner.action === 'reassign') reassigned += 1;
    if (plan.contacts.willSearch) contactSearches += 1;
    const seller =
      plan.owner.action === 'assign' || plan.owner.action === 'reassign'
        ? { userId: plan.owner.toUserId, name: plan.owner.toName }
        : plan.owner.action === 'keep'
          ? { userId: plan.owner.userId, name: plan.owner.name }
          : null;
    if (seller) {
      const entry = sellers.get(seller.userId) ?? { ...seller, companies: 0 };
      entry.companies += 1;
      sellers.set(seller.userId, entry);
    }
  }
  const perSeller = [...sellers.values()].sort((a, b) => b.companies - a.companies || a.name.localeCompare(b.name, 'es'));
  return { total: plans.length, byOutcome, toCreate, restored, reassigned, contactSearches, perSeller };
}

/** Correo o teléfono: sin ninguno, el contacto no cuenta (decisión 10). */
export function hasReach(contact: { email?: string | null; phone?: string | null; mobilePhone?: string | null }): boolean {
  return [contact.email, contact.phone, contact.mobilePhone].some((value) => typeof value === 'string' && value.trim().length > 0);
}

/** Etiqueta de la corrida, «Llamatón dd/mm» (decisión 4), en hora de Bogotá. */
export function llamatonRunLabel(now: Date): string {
  const parts = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: '2-digit' }).formatToParts(now);
  const day = parts.find((p) => p.type === 'day')?.value ?? '';
  const month = parts.find((p) => p.type === 'month')?.value ?? '';
  return `Llamatón ${day}/${month}`;
}
