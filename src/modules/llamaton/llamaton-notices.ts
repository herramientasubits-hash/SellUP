// LLAMATON-1 — Textos de los avisos del modo real (puros). Cada aviso va por Slack
// (decisión 8); uno por persona al final de la corrida, no uno por empresa.

import type { LlamatonApplyResult } from './llamaton-apply';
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

export type LlamatonNoticePlan = {
  sellers: Array<{ userId: string; input: SlackNotificationInput }>;
  previousOwners: Array<{ userId: string; input: SlackNotificationInput }>;
  growth: SlackNotificationInput | null;
};

/** El último resultado de cada empresa (una corrida puede pasar varias veces por la misma). */
export function latestResultPerCompany(results: readonly LlamatonApplyResult[]): LlamatonApplyResult[] {
  const byId = new Map<string, LlamatonApplyResult>();
  for (const result of results) byId.set(result.hubspotCompanyId, result);
  return [...byId.values()];
}

export function buildLlamatonNotices(label: string, allResults: readonly LlamatonApplyResult[]): LlamatonNoticePlan {
  const results = latestResultPerCompany(allResults);
  const sellers = new Map<string, { companies: string[]; contacts: number }>();
  const previous = new Map<string, Array<{ company: string; to: string }>>();
  for (const result of results) {
    if (result.status !== 'done') continue;
    const owner = result.owner;
    if (owner.action === 'assign' || owner.action === 'reassign') {
      const entry = sellers.get(owner.toUserId) ?? { companies: [], contacts: 0 };
      entry.companies.push(result.name);
      entry.contacts += result.candidates;
      sellers.set(owner.toUserId, entry);
    }
    if (owner.action === 'reassign') {
      const entry = previous.get(owner.fromUserId) ?? [];
      entry.push({ company: result.name, to: owner.toName });
      previous.set(owner.fromUserId, entry);
    }
  }

  const count = (status: LlamatonApplyResult['status'], outcome?: LlamatonApplyResult['outcome']) =>
    results.filter((r) => r.status === status && (!outcome || r.outcome === outcome)).length;
  const ready = results.filter((r) => r.status === 'done' && r.outcome === 'ready').length;
  const pendingUser = results.filter((r) => r.outcome === 'pending_user' && r.status !== 'error').length;
  const noOwner = results.filter((r) => r.outcome === 'no_owner' && r.status !== 'error').length;
  const errors = count('error');
  const total = ready + pendingUser + noOwner + errors;

  return {
    sellers: [...sellers.entries()].map(([userId, entry]) => ({
      userId,
      input: {
        title: `${label}: te llegaron ${plural(entry.companies.length, 'empresa', 'empresas')}`,
        message:
          `${names(entry.companies)}. Ya están en tu Lista de empresas con la etiqueta «${label}».` +
          (entry.contacts > 0 ? ` Te dejé ${plural(entry.contacts, 'contacto', 'contactos')} por revisar.` : ''),
        actionLabel: 'Ver mis empresas',
        actionUrl: '/accounts',
        footer: 'Aviso automático de SellUp',
      },
    })),
    previousOwners: [...previous.entries()].map(([userId, moved]) => ({
      userId,
      input: {
        title: `${label}: ${plural(moved.length, 'empresa tuya pasó', 'empresas tuyas pasaron')} a otra persona`,
        message: `${names(moved.map((m) => `${m.company} → ${m.to}`))}. Growth la asignó en HubSpot; tu trabajo pendiente queda visible para quien la recibe.`,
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
              pendingUser > 0 ? `${plural(pendingUser, 'espera', 'esperan')} que su dueño tenga usuario en SellUp` : null,
              noOwner > 0 ? `${plural(noOwner, 'no tiene', 'no tienen')} dueño en HubSpot` : null,
              errors > 0 ? `${plural(errors, 'falló', 'fallaron')} (se reintenta mañana)` : null,
            ]
              .filter(Boolean)
              .join(' · ') || 'Todo quedó asignado.',
            actionLabel: 'Ver el llamatón',
            actionUrl: '/llamaton',
            footer: 'Aviso automático de SellUp',
          },
  };
}
