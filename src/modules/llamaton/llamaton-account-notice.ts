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
  previous_owner?: { name?: unknown } | null;
};

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

function formatDay(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

export function describeLlamatonAccountNotice(metadata: unknown): LlamatonAccountNotice | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const block = (metadata as { llamaton?: Block | null }).llamaton;
  if (!block || typeof block !== 'object') return null;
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
  if (previousOwner) lines.push(`Era de ${previousOwner}: su trabajo pendiente en esta empresa queda a la vista para ti.`);
  if (block.previously_discarded && typeof block.previously_discarded === 'object') {
    const searcher = text(block.previously_discarded.searchOwnerName);
    lines.push(`Había quedado descartada en «Por revisar»${searcher ? ` (búsqueda de ${searcher})` : ''}.`);
  }

  return { title: `Llegó por el ${label}`, lines, pending };
}
