'use server';

// LLAMATON-1 — La pantalla Llamatón: cómo está y sus corridas. Sólo admin y Growth (decisión 4).
// El ensayo («Ensayar ahora») se quitó el 16-12 a pedido de la dueña: el modo real ya corre.

import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getAccessSnapshot } from '@/modules/access/capabilities.server';
import { isGrowthRole } from '@/modules/access/capabilities';
import { canWriteLlamatonStatus, readLlamatonSwitches } from './llamaton-flags';
import { loadLlamatonRealRuns } from './llamaton-history.server';
import type { LlamatonRealRun } from './llamaton-history';

/** Cómo está el modo real (sólo para mostrarlo: las banderas se cambian en Vercel). */
export type LlamatonMode = {
  enabled: boolean;
  contactSearch: boolean;
  hubspotStatus: boolean;
  hubspotData: boolean;
  /** Etiquetas que escribe en «Enrichment status» al terminar cada empresa. */
  statusLabels: { assigned: string; failed: string };
};

export async function canSeeLlamaton(): Promise<boolean> {
  const access = await getAccessSnapshot();
  return Boolean(access.userId) && (access.isAdmin || isGrowthRole(access.roleKey));
}

/** Modo real + corridas reales, para la pantalla (sólo admin y Growth). */
export async function loadLlamatonOverview(): Promise<{ mode: LlamatonMode; runs: LlamatonRealRun[] }> {
  const switches = readLlamatonSwitches();
  const mode: LlamatonMode = {
    enabled: switches.enabled,
    contactSearch: switches.contactSearch,
    hubspotStatus: canWriteLlamatonStatus(switches),
    hubspotData: switches.hubspotData,
    statusLabels: { assigned: switches.assignedValueLabel, failed: switches.failedValueLabel },
  };
  if (!(await canSeeLlamaton())) return { mode, runs: [] };
  return { mode, runs: await loadLlamatonRealRuns(createSupabaseAdminClient()) };
}
