// LLAMATON-1 — Textos de los avisos del modo real (puros). Cada aviso va por Slack
// (decisión 8); uno por persona al final de la corrida, no uno por empresa.

import { llamatonPendingTotal, type LlamatonApplyResult } from './llamaton-apply';
import type { SlackNotificationInput } from '@/modules/notifications/slack-notification-message';

const MAX_NAMES = 5;

function names(list: readonly string[]): string {
  const shown = list.slice(0, MAX_NAMES).join(', ');
  const rest = list.length - MAX_NAMES;
  return rest > 0 ? `${shown} y ${rest} más` : shown;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** «2 traen trabajo pendiente de Luis (5)»: lo que hereda el vendedor (decisión 5). */
function inheritedText(inherited: ReadonlyArray<{ from: string; pending: number }>): string {
  if (inherited.length === 0) return '';
  const byPerson = new Map<string, number>();
  for (const item of inherited) byPerson.set(item.from, (byPerson.get(item.from) ?? 0) + item.pending);
  const who = names([...byPerson.entries()].map(([from, pending]) => `${from} (${pending})`));
  return ` ${plural(inherited.length, 'trae', 'traen')} trabajo pendiente de ${who}: lo ves en la ficha con la etiqueta «De …».`;
}

export type LlamatonNoticePlan = {
  sellers: Array<{ userId: string; input: SlackNotificationInput }>;
  previousOwners: Array<{ userId: string; input: SlackNotificationInput }>;
  growth: SlackNotificationInput | null;
};

/** Pasadas en las que no se hizo nada con la empresa. */
const UNTOUCHED_STATUSES: ReadonlySet<LlamatonApplyResult['status']> = new Set(['recent', 'held']);

/**
 * El último resultado de cada empresa (una corrida puede pasar varias veces por la misma).
 * 🔴 Una pasada que no hizo nada no tapa lo que ya se hizo: mientras la empresa siga en «Envío
 * SellUp», cada ronda la vuelve a ver como «recent» y su vendedor se quedaría sin aviso.
 */
export function latestResultPerCompany(results: readonly LlamatonApplyResult[]): LlamatonApplyResult[] {
  const byId = new Map<string, LlamatonApplyResult>();
  for (const result of results) {
    if (byId.has(result.hubspotCompanyId) && UNTOUCHED_STATUSES.has(result.status)) continue;
    byId.set(result.hubspotCompanyId, result);
  }
  return [...byId.values()];
}

export function buildLlamatonNotices(label: string, allResults: readonly LlamatonApplyResult[]): LlamatonNoticePlan {
  const results = latestResultPerCompany(allResults);
  const sellers = new Map<string, { companies: string[]; contacts: number; inherited: Array<{ from: string; pending: number }> }>();
  const previous = new Map<string, Array<{ company: string; to: string; pending: number }>>();
  for (const result of results) {
    if (result.status !== 'done') continue;
    const owner = result.owner;
    if (owner.action === 'assign' || owner.action === 'reassign') {
      const entry = sellers.get(owner.toUserId) ?? { companies: [], contacts: 0, inherited: [] };
      entry.companies.push(result.name);
      entry.contacts += result.candidates;
      const pending = llamatonPendingTotal(result.previousPending);
      if (owner.action === 'reassign' && pending > 0) entry.inherited.push({ from: owner.fromName ?? 'otra persona', pending });
      sellers.set(owner.toUserId, entry);
    }
    if (owner.action === 'reassign') {
      const entry = previous.get(owner.fromUserId) ?? [];
      entry.push({ company: result.name, to: owner.toName, pending: llamatonPendingTotal(result.previousPending) });
      previous.set(owner.fromUserId, entry);
    }
  }

  const count = (status: LlamatonApplyResult['status'], outcome?: LlamatonApplyResult['outcome']) =>
    results.filter((r) => r.status === status && (!outcome || r.outcome === outcome)).length;
  const ready = results.filter((r) => r.status === 'done' && r.outcome === 'ready').length;
  const failedStatus = (r: LlamatonApplyResult) => r.status === 'error' || r.status === 'gave_up';
  const pendingUser = results.filter((r) => r.outcome === 'pending_user' && !failedStatus(r)).length;
  const noOwner = results.filter((r) => r.outcome === 'no_owner' && !failedStatus(r)).length;
  const errors = count('error');
  const gaveUp = results.filter((r) => r.status === 'gave_up');
  const total = ready + pendingUser + noOwner + errors + gaveUp.length;

  return {
    sellers: [...sellers.entries()].map(([userId, entry]) => ({
      userId,
      input: {
        title: `${label}: te llegaron ${plural(entry.companies.length, 'empresa', 'empresas')}`,
        message:
          `${names(entry.companies)}. Ya están en tu Lista de empresas con la etiqueta «${label}».` +
          (entry.contacts > 0 ? ` Te dejé ${plural(entry.contacts, 'contacto', 'contactos')} por revisar.` : '') +
          inheritedText(entry.inherited),
        actionLabel: 'Ver mis empresas',
        actionUrl: '/accounts',
        footer: 'Aviso automático de SellUp',
      },
    })),
    previousOwners: [...previous.entries()].map(([userId, moved]) => ({
      userId,
      input: {
        title: `${label}: ${plural(moved.length, 'empresa tuya pasó', 'empresas tuyas pasaron')} a otra persona`,
        message:
          `${names(moved.map((m) => `${m.company} → ${m.to}`))}. Growth la asignó en HubSpot; tu trabajo pendiente queda visible para quien la recibe` +
          (sum(moved.map((m) => m.pending)) > 0 ? ` (${plural(sum(moved.map((m) => m.pending)), 'pendiente', 'pendientes')}).` : '.'),
        actionLabel: 'Ver empresas',
        actionUrl: '/accounts',
        footer: 'Aviso automático de SellUp',
      },
    })),
    growth:
      total === 0
        ? null
        : {
            title: `${label}: ${plural(ready, 'empresa lista', 'empresas listas')} para vendedores`,
            message: [
              pendingUser > 0
                ? `${plural(pendingUser, 'tiene', 'tienen')} dueño sin usuario en SellUp. Cuando lo invites, vuelve a marcar «Envío SellUp» en HubSpot`
                : null,
              noOwner > 0 ? `${plural(noOwner, 'no tiene', 'no tienen')} dueño en HubSpot` : null,
              errors > 0 ? `${plural(errors, 'falló', 'fallaron')} (se reintenta mañana)` : null,
              gaveUp.length > 0
                ? `${plural(gaveUp.length, 'ya no se reintenta', 'ya no se reintentan')} tras 3 días con error, revisar a mano: ${names(gaveUp.map((r) => r.name))}`
                : null,
            ]
              .filter(Boolean)
              .join(' · ') || 'Todo quedó asignado.',
            actionLabel: 'Ver el llamatón',
            actionUrl: '/llamaton',
            footer: 'Aviso automático de SellUp',
          },
  };
}
