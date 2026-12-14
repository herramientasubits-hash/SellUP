// LLAMATON-1 — El banner de la ficha (decisiones 5 y 6): de qué llamatón llegó y qué tenía
// antes (archivada, con estado, de otra persona, descartada). Puro: lee `metadata.llamaton`.

import { ACCOUNT_SALES_STATUS_LABELS } from '@/modules/accounts/sales-status';

export type LlamatonAccountNotice = {
  title: string;
  lines: string[];
  pending: boolean;
};

type Block = {
  label?: unknown;
  outcome?: unknown;
  hubspot_owner_name?: unknown;
  processed_at?: unknown;
  pending_since?: unknown;
  previous_status?: { archivedAt?: unknown; salesStatus?: unknown; reason?: unknown; at?: unknown } | null;
  previously_discarded?: { searchOwnerName?: unknown } | null;
  previous_owner?: { id?: unknown; name?: unknown; pending?: Record<string, unknown> | null } | null;
};

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

function blockOf(metadata: unknown): Block | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const block = (metadata as { llamaton?: Block | null }).llamaton;
  return block && typeof block === 'object' ? block : null;
}

/**
 * Decisión 5 — quién era el responsable antes de que el llamatón la reasignara. Con esto la
 * ficha marca «De X» lo que dejó (contactos que creó, primeros contactos que preparó).
 */
export function readLlamatonPreviousOwner(metadata: unknown): { id: string; name: string } | null {
  const previous = blockOf(metadata)?.previous_owner;
  const id = text(previous?.id);
  if (!id) return null;
  return { id, name: text(previous?.name) ?? 'el responsable anterior' };
}

/** «2 contactos por revisar, 1 primer contacto preparado y 1 alerta sin resolver». */
export function describeLlamatonPreviousPending(pending: Record<string, unknown> | null | undefined): string | null {
  if (!pending) return null;
  const parts = [
    [count(pending.candidates), 'contacto por revisar', 'contactos por revisar'],
    [count(pending.firstCalls), 'primer contacto preparado', 'primeros contactos preparados'],
    [count(pending.alerts), 'alerta sin resolver', 'alertas sin resolver'],
  ]
    .filter(([n]) => (n as number) > 0)
    .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
  if (parts.length === 0) return null;
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}`;
}

function formatDay(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

export function describeLlamatonAccountNotice(metadata: unknown): LlamatonAccountNotice | null {
  const block = blockOf(metadata);
  if (!block) return null;
  const label = text(block.label);
  if (!label) return null;

  const lines: string[] = [];
  const outcome = text(block.outcome);
  const pending = outcome === 'pending_user' || outcome === 'no_owner';
  if (outcome === 'pending_user') {
    const owner = text(block.hubspot_owner_name);
    lines.push(`Espera que su dueño en HubSpot${owner ? ` (${owner})` : ''} tenga usuario activo en SellUp; entonces se le asigna.`);
  }
  if (outcome === 'no_owner') lines.push('No tiene dueño en HubSpot: Growth debe asignarlo allí.');

  const previous = block.previous_status;
  if (previous && typeof previous === 'object') {
    const status = text(previous.salesStatus);
    const since = formatDay(text(previous.at));
    const reason = text(previous.reason);
    if (status) {
      const statusLabel = ACCOUNT_SALES_STATUS_LABELS[status as keyof typeof ACCOUNT_SALES_STATUS_LABELS] ?? status;
      lines.push(`Antes estaba en «${statusLabel}»${since ? ` desde el ${since}` : ''}${reason ? `: «${reason}»` : ''}.`);
    } else if (text(previous.archivedAt)) {
      lines.push(`Antes estaba archivada${since ? ` desde el ${since}` : ''}.`);
    }
  }
  const previousOwner = text(block.previous_owner?.name);
  if (previousOwner) {
    const pendingText = describeLlamatonPreviousPending(block.previous_owner?.pending);
    lines.push(
      pendingText
        ? `Era de ${previousOwner}. Te dejó ${pendingText}: lo ves marcado «De ${previousOwner}».`
        : `Era de ${previousOwner}: no dejó trabajo pendiente en esta empresa.`,
    );
  }
  if (block.previously_discarded && typeof block.previously_discarded === 'object') {
    const searcher = text(block.previously_discarded.searchOwnerName);
    lines.push(`Había quedado descartada en «Por revisar»${searcher ? ` (búsqueda de ${searcher})` : ''}.`);
  }

  return { title: `Llegó por el ${label}`, lines, pending };
}
