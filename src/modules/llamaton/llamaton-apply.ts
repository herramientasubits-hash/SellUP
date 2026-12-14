// LLAMATON-1 — Modo real: aplica el plan de UNA empresa (decisiones de la dueña 10-12).
//
// Orden: ficha (crear o usar la que existe, devolverla a la lista, vincular HubSpot) →
// responsable (dueño de HubSpot) → completar datos → ≤1 contacto → estado en HubSpot.
// Todo lo que toca la base o un proveedor llega por `deps`: aquí sólo está el orden y las
// reglas, para probarlo sin base. Sólo corre con ENABLE_LLAMATON (ver llamaton-flags).

import { canWriteLlamatonStatus, type LlamatonSwitches } from './llamaton-flags';
import type { LlamatonCompanyPlan, LlamatonOwnerAction } from './llamaton-plan';

/** Una empresa tomada por un llamatón no se repite antes de esto (las tandas son quincenales). */
export const LLAMATON_REPROCESS_DAYS = 14;
/** Historial de llamatones que se guarda en la ficha (decisión 4: el historial va en la ficha). */
export const LLAMATON_HISTORY_MAX = 10;

export type LlamatonApplyContext = {
  label: string;
  runId: string | null;
  now: Date;
  switches: LlamatonSwitches;
  /** Valores internos de las opciones finales en HubSpot; `null` si no se pueden escribir. */
  statusValues: { propertyName: string; partial: string; complete: string } | null;
};

export type LlamatonContactSearchOutcome =
  | 'not_needed'
  | 'pending_owner'
  | 'off'
  | 'searched'
  | 'no_results'
  | 'error';

/** Trabajo pendiente del responsable anterior en la empresa (decisión 5), contado al reasignar. */
export type LlamatonPreviousPending = {
  /** Candidatos a contacto que pidió y siguen por revisar. */
  candidates: number;
  /** Primeros contactos (Rumbo) que preparó y no usó ni descartó. */
  firstCalls: number;
  /** Alertas suyas sin resolver (teléfono que no existe, no contesta…). */
  alerts: number;
  /** Contactos que creó en la empresa (para la etiqueta «De X»; no son «pendientes»). */
  contacts: number;
};

export function llamatonPendingTotal(pending: LlamatonPreviousPending | null | undefined): number {
  if (!pending) return 0;
  return pending.candidates + pending.firstCalls + pending.alerts;
}

export type LlamatonApplyResult = {
  hubspotCompanyId: string;
  name: string;
  accountId: string | null;
  /**
   * done = procesada; held = espera (sin usuario/sin dueño y sin ficha); recent = ya la tomó un
   * llamatón; error = falló, se reintenta mañana; gave_up = falló 3 días seguidos, ya no se reintenta.
   */
  status: 'done' | 'held' | 'recent' | 'error' | 'gave_up';
  outcome: LlamatonCompanyPlan['outcome'];
  created: boolean;
  restored: boolean;
  owner: LlamatonOwnerAction;
  filled: string[];
  stillMissing: string[];
  /** Contactos con correo o teléfono que ya tenía (SellUp + HubSpot): uno basta para «Completa». */
  contactsWithReach: number;
  contactSearch: LlamatonContactSearchOutcome;
  candidates: number;
  /** Lo que dejó el responsable anterior (sólo al reasignar). */
  previousPending: LlamatonPreviousPending | null;
  hubspotStatus: 'off' | 'written' | 'failed';
  error: string | null;
};

export interface LlamatonApplyDeps {
  createAccount: (input: { plan: LlamatonCompanyPlan; ownerId: string; nowIso: string }) => Promise<string>;
  updateAccount: (accountId: string, patch: Record<string, unknown>) => Promise<void>;
  readMetadata: (accountId: string) => Promise<Record<string, unknown>>;
  insertAudit: (row: { accountId: string; actionType: 'account_owner_changed' | 'account_updated'; details: Record<string, unknown> }) => Promise<void>;
  enrich: (input: {
    accountId: string;
    hubspotCompanyId: string;
    ownerId: string | null;
    writeHubSpot: boolean;
    nowIso: string;
  }) => Promise<{ filled: string[]; stillMissing: string[] }>;
  searchContact: (input: { accountId: string; plan: LlamatonCompanyPlan; ownerId: string }) => Promise<{
    status: 'searched' | 'no_results' | 'error';
    candidates: number;
    error?: string | null;
  }>;
  writeHubSpotStatus: (hubspotCompanyId: string, propertyName: string, value: string) => Promise<boolean>;
  countPreviousPending: (input: { accountId: string; previousOwnerId: string }) => Promise<LlamatonPreviousPending>;
}

/**
 * ¿Cómo quedó la empresa? «Completa» = los 7 datos y al menos un contacto con correo o
 * teléfono (decisiones 10 y 12, dueña 14-12). Los candidatos que encontró el llamatón no
 * cuentan todavía: hasta que el vendedor los aprueba no son contactos.
 */
export function llamatonCompleteness(stillMissing: readonly string[], contactsWithReach: number): 'complete' | 'partial' {
  return stillMissing.length === 0 && contactsWithReach > 0 ? 'complete' : 'partial';
}

export function isRecentLlamaton(lastLlamatonAt: string | null, now: Date): boolean {
  if (!lastLlamatonAt) return false;
  const at = Date.parse(lastLlamatonAt);
  if (Number.isNaN(at)) return false;
  return now.getTime() - at < LLAMATON_REPROCESS_DAYS * 24 * 60 * 60 * 1000;
}

function ownerIdOf(owner: LlamatonOwnerAction): string | null {
  if (owner.action === 'assign' || owner.action === 'reassign') return owner.toUserId;
  if (owner.action === 'keep') return owner.userId;
  return null;
}

/** Lo que se cambia en una ficha que ya existe. */
export function existingAccountPatch(plan: LlamatonCompanyPlan, nowIso: string): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (plan.account.action === 'use_existing' && plan.account.linkHubSpotId) patch.hubspot_company_id = plan.hubspotCompanyId;
  if (plan.restore?.archivedAt) {
    patch.archived_at = null;
    patch.archived_by = null;
    patch.pipeline_status = 'new';
  }
  if (plan.restore?.salesStatus) {
    // La forma del estado exige que todo vaya junto (accounts_sales_status_shape_check).
    patch.sales_status = null;
    patch.sales_status_source = null;
    patch.sales_status_reason = null;
    patch.sales_status_retry_at = null;
    patch.sales_status_at = null;
    patch.sales_status_by = null;
  }
  if (plan.owner.action === 'assign' || plan.owner.action === 'reassign') patch.owner_id = plan.owner.toUserId;
  if (Object.keys(patch).length > 0) patch.updated_at = nowIso;
  return patch;
}

/** El bloque `metadata.llamaton` (banner de la ficha, etiqueta de la lista) + su historial. */
export function llamatonMetadata(
  current: Record<string, unknown>,
  plan: LlamatonCompanyPlan,
  ctx: LlamatonApplyContext,
  previousPending: LlamatonPreviousPending | null = null,
): Record<string, unknown> {
  const nowIso = ctx.now.toISOString();
  const block = {
    label: ctx.label,
    run_id: ctx.runId,
    outcome: plan.outcome,
    hubspot_company_id: plan.hubspotCompanyId,
    hubspot_owner_name: plan.hubspotOwnerName,
    // Sólo lo que llegó a un vendedor cuenta como «tomada»: lo pendiente se vuelve a mirar mañana.
    processed_at: plan.outcome === 'ready' ? nowIso : null,
    pending_since: plan.outcome === 'ready' ? null : nowIso,
    previous_status: plan.restore,
    previously_discarded: plan.previouslyDiscarded,
    previous_owner:
      plan.owner.action === 'reassign'
        ? {
            id: plan.owner.fromUserId,
            name: plan.owner.fromName,
            pending: previousPending ? { ...previousPending, total: llamatonPendingTotal(previousPending) } : null,
          }
        : null,
  };
  const history = Array.isArray(current.llamaton_history) ? (current.llamaton_history as unknown[]) : [];
  return {
    ...current,
    llamaton: block,
    llamaton_history: [{ label: ctx.label, at: nowIso, outcome: plan.outcome, run_id: ctx.runId }, ...history].slice(0, LLAMATON_HISTORY_MAX),
  };
}

export function baseResult(plan: LlamatonCompanyPlan): LlamatonApplyResult {
  return {
    hubspotCompanyId: plan.hubspotCompanyId,
    name: plan.name,
    accountId: plan.account.action === 'use_existing' ? plan.account.accountId : null,
    status: 'done',
    outcome: plan.outcome,
    created: false,
    restored: false,
    owner: plan.owner,
    filled: [],
    stillMissing: plan.missingFields,
    contactsWithReach: plan.contacts.withReach,
    contactSearch: 'not_needed',
    candidates: 0,
    previousPending: null,
    hubspotStatus: 'off',
    error: null,
  };
}

async function auditChanges(accountId: string, plan: LlamatonCompanyPlan, ctx: LlamatonApplyContext, deps: LlamatonApplyDeps): Promise<void> {
  const via = { via: 'llamaton', label: ctx.label, run_id: ctx.runId };
  if (plan.owner.action === 'assign' || plan.owner.action === 'reassign') {
    await deps.insertAudit({
      accountId,
      actionType: 'account_owner_changed',
      details: { ...via, from: plan.owner.action === 'reassign' ? plan.owner.fromUserId : null, to: plan.owner.toUserId },
    });
  }
  if (plan.restore || (plan.account.action === 'use_existing' && plan.account.linkHubSpotId)) {
    await deps.insertAudit({
      accountId,
      actionType: 'account_updated',
      details: {
        ...via,
        restored_from: plan.restore,
        linked_hubspot_company_id: plan.account.action === 'use_existing' && plan.account.linkHubSpotId ? plan.hubspotCompanyId : null,
      },
    });
  }
}

async function searchContactStep(
  accountId: string,
  plan: LlamatonCompanyPlan,
  ownerId: string | null,
  ctx: LlamatonApplyContext,
  deps: LlamatonApplyDeps,
): Promise<Pick<LlamatonApplyResult, 'contactSearch' | 'candidates'>> {
  if (plan.outcome !== 'ready' || !ownerId) return { contactSearch: plan.contacts.withReach > 0 ? 'not_needed' : 'pending_owner', candidates: 0 };
  if (!plan.contacts.willSearch) return { contactSearch: 'not_needed', candidates: 0 };
  if (!ctx.switches.contactSearch) return { contactSearch: 'off', candidates: 0 };
  const found = await deps.searchContact({ accountId, plan, ownerId });
  return { contactSearch: found.status, candidates: found.candidates };
}

/** Aplica el plan de una empresa. Nunca lanza: un error queda en el resultado y se reintenta mañana. */
export async function applyLlamatonPlan(
  plan: LlamatonCompanyPlan,
  ctx: LlamatonApplyContext,
  deps: LlamatonApplyDeps,
): Promise<LlamatonApplyResult> {
  const result = baseResult(plan);
  if (plan.outcome === 'ready' && isRecentLlamaton(plan.lastLlamatonAt, ctx.now)) return { ...result, status: 'recent' };
  // Sigue esperando usuario/dueño y ya se enriqueció: no se repite cada día.
  if (plan.outcome !== 'ready' && isRecentLlamaton(plan.llamatonPendingSince, ctx.now)) return { ...result, status: 'held' };
  const ownerId = ownerIdOf(plan.owner);
  const nowIso = ctx.now.toISOString();
  try {
    let accountId: string;
    if (plan.account.action === 'create') {
      // Decisión 7/13 + «todo nace con responsable» (#691): sin usuario no se crea; espera.
      if (!ownerId) return { ...result, status: 'held' };
      accountId = await deps.createAccount({ plan, ownerId, nowIso });
      result.created = true;
    } else {
      accountId = plan.account.accountId;
      const patch = existingAccountPatch(plan, nowIso);
      if (Object.keys(patch).length > 0) await deps.updateAccount(accountId, patch);
      result.restored = plan.restore !== null;
    }
    result.accountId = accountId;
    await auditChanges(accountId, plan, ctx, deps);

    const enriched = await deps.enrich({
      accountId,
      hubspotCompanyId: plan.hubspotCompanyId,
      ownerId,
      writeHubSpot: ctx.switches.hubspotData,
      nowIso,
    });
    result.filled = enriched.filled;
    result.stillMissing = enriched.stillMissing;

    Object.assign(result, await searchContactStep(accountId, plan, ownerId, ctx, deps));

    // Decisión 5: lo que dejó el anterior se cuenta para el banner, la lista y el aviso.
    if (plan.owner.action === 'reassign' && plan.owner.fromUserId && !result.created) {
      result.previousPending = await deps.countPreviousPending({ accountId, previousOwnerId: plan.owner.fromUserId });
    }

    // Al final, para no pisar lo que escribieron los pasos anteriores.
    const metadata = await deps.readMetadata(accountId);
    await deps.updateAccount(accountId, { metadata: llamatonMetadata(metadata, plan, ctx, result.previousPending) });

    if (plan.outcome === 'ready' && ctx.statusValues && canWriteLlamatonStatus(ctx.switches)) {
      const value =
        llamatonCompleteness(result.stillMissing, plan.contacts.withReach) === 'complete'
          ? ctx.statusValues.complete
          : ctx.statusValues.partial;
      const ok = await deps.writeHubSpotStatus(plan.hubspotCompanyId, ctx.statusValues.propertyName, value);
      result.hubspotStatus = ok ? 'written' : 'failed';
    }
    return result;
  } catch (err) {
    return { ...result, status: 'error', error: err instanceof Error ? err.message : String(err) };
  }
}
