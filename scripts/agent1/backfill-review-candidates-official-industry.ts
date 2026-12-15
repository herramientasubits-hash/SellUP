/**
 * Dueña 14-12 — candidatas de Ecuador en «Por revisar» a las que Claude no les encontró web
 * (no se pudieron completar) pero tienen RUC: la industria sale GRATIS del directorio oficial
 * de la Superintendencia de Compañías (`ec_scvs_directory`, CIIU 4 → macroindustria), igual
 * que la escribe la búsqueda gratuita (`industry` = nombre visible, `metadata.macro_industry_key`).
 *
 * Sin llamadas pagadas. Por defecto SIMULA; para escribir `--apply --confirm-official-industry-backfill`.
 * Sólo escribe si la candidata sigue en revisión y sin industria.
 *
 *   node --env-file=../../../.env.local --import tsx scripts/agent1/backfill-review-candidates-official-industry.ts
 */

import { createSupabaseAdminClient } from '../../src/lib/supabase/admin';
import { getMacroIndustryByKey } from '../../src/modules/macro-industry-catalog/macro-industries';

const SOURCE_KEY = 'ec_scvs_directory';
const MARKER = 'official_industry_backfill_2026_12_14';
const apply = process.argv.includes('--apply');
const confirmed = process.argv.includes('--confirm-official-industry-backfill');

type Row = { id: string; name: string | null; tax_identifier: string; metadata: Record<string, unknown> | null };

async function main() {
  if (apply && !confirmed) throw new Error('Falta --confirm-official-industry-backfill');
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from('prospect_candidates')
    .select('id, name, tax_identifier, metadata')
    .eq('status', 'needs_review')
    .eq('country_code', 'EC')
    .is('industry', null)
    .not('tax_identifier', 'is', null);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Row[];

  const plan: Array<{ row: Row; industry: string; key: string; ciiu: string | null }> = [];
  let noSource = 0;
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const { data: snaps, error: snapError } = await admin
      .from('source_company_snapshots')
      .select('normalized_tax_id, sector, raw_data, source_year')
      .eq('source_key', SOURCE_KEY)
      .in('normalized_tax_id', chunk.map((r) => r.tax_identifier));
    if (snapError) throw new Error(snapError.message);
    const latest = new Map<string, { key: string | null; ciiu: string | null; year: number }>();
    for (const s of (snaps ?? []) as Array<{ normalized_tax_id: string; sector: string | null; raw_data: Record<string, unknown> | null; source_year: number | null }>) {
      const year = s.source_year ?? 0;
      const prev = latest.get(s.normalized_tax_id);
      if (prev && prev.year >= year) continue;
      const key = typeof s.raw_data?.macro_industry_key === 'string' ? s.raw_data.macro_industry_key : null;
      latest.set(s.normalized_tax_id, { key, ciiu: s.sector, year });
    }
    for (const row of chunk) {
      const hit = latest.get(row.tax_identifier);
      const macro = getMacroIndustryByKey(hit?.key ?? null);
      if (!hit || !macro) {
        noSource++;
        continue;
      }
      plan.push({ row, industry: macro.displayName, key: macro.key, ciiu: hit.ciiu });
    }
  }

  const byIndustry = new Map<string, number>();
  for (const p of plan) byIndustry.set(p.industry, (byIndustry.get(p.industry) ?? 0) + 1);
  console.log(`En revisión EC sin industria con RUC: ${rows.length} · con industria oficial: ${plan.length} · sin dato: ${noSource}`);
  console.table([...byIndustry.entries()].sort((a, b) => b[1] - a[1]).map(([industria, n]) => ({ industria, n })));
  if (!apply) return console.log('Simulación: no se escribió nada.');

  const at = new Date().toISOString();
  let written = 0;
  for (const p of plan) {
    const { data: updated, error: updateError } = await admin
      .from('prospect_candidates')
      .update({
        industry: p.industry,
        metadata: {
          ...(p.row.metadata ?? {}),
          macro_industry_key: p.key,
          [MARKER]: { at, source_key: SOURCE_KEY, ciiu_code: p.ciiu, macro_industry_key: p.key },
        },
      })
      .eq('id', p.row.id)
      .eq('status', 'needs_review')
      .is('industry', null)
      .select('id');
    if (updateError) console.error(p.row.id, updateError.message);
    else written += updated?.length ?? 0;
  }
  console.log(`Escritas: ${written}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
