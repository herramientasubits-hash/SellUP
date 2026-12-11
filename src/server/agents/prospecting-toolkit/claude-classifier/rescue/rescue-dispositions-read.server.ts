/**
 * Dueña 11-12 — lee TODAS las descartadas rescatables, por páginas.
 *
 * La API de la base devuelve como mucho 1.000 filas por consulta aunque se pida más
 * (`.limit(2000)` traía 1.000). Con 1.968 descartadas candidatas, las 85 más viejas de la
 * recuperación quedaban fuera: el botón «Rescatar con IA» no las veía («No hay
 * descartadas que la IA pueda rescatar ahora») y el panel no las contaba.
 */

import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { isAgent1ClaudeDomainFinderEnabled } from '@/lib/feature-flags.server';
import { RESCUABLE_DISPOSITION_REASON_CODES, type RescuableDispositionRow } from './rescue-dispositions';
import { WEBSITE_SEARCH_REASON_CODES } from './domain-search';

/** Lo que entrega la API por consulta (el tope del servidor). */
export const DISPOSITIONS_PAGE_SIZE = 1_000;
/** Tope total por pasada (10 páginas). */
export const RESCUABLE_DISPOSITIONS_MAX_ROWS = 10_000;

const COLUMNS =
  'id, batch_id, candidate_id, status, name, domain, country_code, industry, reason_code, evidence, round_origin, provider_identifier';

export function rescuableReasonCodes(domainSearchEnabled: boolean): string[] {
  return domainSearchEnabled
    ? [...RESCUABLE_DISPOSITION_REASON_CODES, ...WEBSITE_SEARCH_REASON_CODES]
    : [...RESCUABLE_DISPOSITION_REASON_CODES];
}

/**
 * Las descartadas con motivo rescatable, de la más nueva a la más vieja, en páginas de
 * 1.000 hasta agotarlas (o el tope). `null` si una página falla.
 */
export async function readRescuableDispositionRows(options: { sinceIso?: string } = {}): Promise<RescuableDispositionRow[] | null> {
  const admin = createSupabaseAdminClient();
  const reasonCodes = rescuableReasonCodes(isAgent1ClaudeDomainFinderEnabled());
  const rows: RescuableDispositionRow[] = [];
  for (let from = 0; from < RESCUABLE_DISPOSITIONS_MAX_ROWS; from += DISPOSITIONS_PAGE_SIZE) {
    let query = admin
      .from('prospect_discarded_dispositions')
      .select(COLUMNS)
      .eq('status', 'discarded')
      .in('reason_code', reasonCodes)
      // Orden estable (el id desempata): ninguna fila se salta ni se repite entre páginas.
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + DISPOSITIONS_PAGE_SIZE - 1);
    if (options.sinceIso) query = query.gte('created_at', options.sinceIso);
    const { data, error } = await query;
    if (error) {
      console.error('[claude-rescue] dispositions page read failed:', error.message);
      return null;
    }
    const page = (data ?? []) as RescuableDispositionRow[];
    rows.push(...page);
    if (page.length < DISPOSITIONS_PAGE_SIZE) break;
  }
  return rows;
}
