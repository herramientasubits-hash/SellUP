/**
 * Corrección 14-12 — buscar el número fiscal oficial (RUT, NIT, RUC, RFC…) de las
 * empresas de la bolsa libre de HubSpot que ya están «Por revisar» sin él.
 *
 * Antes del #995 la bolsa libre guardaba sin consultar el registro oficial. Este
 * script hace la MISMA consulta que hoy hace la bolsa libre al guardar
 * (`withTavilyOfficialIdentity` + `buildColombiaOfficialSourceResolvers`): fuentes
 * oficiales gratuitas y de sólo lectura (catálogo de fuentes en SellUp y, en
 * Colombia, el registro de las cámaras). No llama a Apollo, Lusha, Claude ni
 * Tavily, no gasta créditos y NUNCA escribe en HubSpot.
 *
 * Sólo escribe una identidad FUERTE con número fiscal, sólo en filas que siguen
 * sin él (`tax_identifier is null`) y en «Por revisar»; nunca pisa razón social ni
 * estado legal existentes. No cambia el estado, el responsable ni el chequeo de
 * duplicados de la fila.
 *
 * Uso (simulación, por defecto — no escribe nada):
 *   node --env-file=../../../.env.local --import tsx scripts/agent1/backfill-free-pool-official-tax-id.ts --countries=CL
 * Escribir en SellUp (Producción) exige las dos banderas:
 *   ... --apply --confirm-free-pool-tax-id-backfill [--report=/ruta/informe.json]
 *
 * Opciones:
 *   --countries=CL,PE   países (código ISO-2); por defecto CL
 *   --scope=free_pool   free_pool (por defecto) = sólo la bolsa libre de HubSpot;
 *                       all = toda empresa «Por revisar» sin número fiscal (p. ej.
 *                       importaciones buscadas antes de que existieran las tablas de hoy)
 *   --limit=N           sólo las N primeras filas (para probar)
 *   --report=<ruta>     guarda el detalle por fila (trae nombres reales: fuera del repo)
 */

import { writeFileSync } from 'node:fs';
import { createSupabaseAdminClient } from '../../src/lib/supabase/admin';
import { withTavilyOfficialIdentity } from '../../src/server/agents/prospecting-toolkit/tavily-official-identity';
import { buildColombiaOfficialSourceResolvers } from '../../src/server/prospect-batches/official-source-resolvers';
import type { ProspectingPipelineCandidate } from '../../src/server/agents/prospecting-toolkit/types';
import {
  decideFreePoolTaxIdPatch,
  type FreePoolTaxIdRow,
} from '../../src/server/prospect-batches/hubspot-free-pool/free-pool-tax-id-backfill';

const argv = process.argv.slice(2);
const flag = (name: string): string | null => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const APPLY = argv.includes('--apply');
const CONFIRMED = argv.includes('--confirm-free-pool-tax-id-backfill');
const COUNTRIES = (flag('countries') ?? 'CL').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
const SCOPE = flag('scope') ?? 'free_pool';
if (SCOPE !== 'free_pool' && SCOPE !== 'all') {
  console.error('scope_invalido: usa --scope=free_pool o --scope=all');
  process.exit(1);
}
const LIMIT = flag('limit') ? Number(flag('limit')) : null;
const REPORT_PATH = flag('report');
const CONCURRENCY = 3;

if (APPLY && !CONFIRMED) {
  console.error('confirmation_required: --apply exige --confirm-free-pool-tax-id-backfill');
  process.exit(1);
}

interface Row extends FreePoolTaxIdRow {
  batch_id: string;
  name: string;
  website: string | null;
  domain: string | null;
  country: string | null;
  country_code: string;
  industry: string | null;
}

function toCandidate(row: Row): ProspectingPipelineCandidate {
  // Sólo los campos que lee la búsqueda oficial; el resto no se usa ni se escribe.
  return {
    name: row.name,
    website: row.website,
    domain: row.domain,
    country: row.country ?? row.country_code,
    countryCode: row.country_code,
    industry: row.industry ?? '',
    sourceUrl: row.website,
    sourceTitle: null,
    sourceSnippet: null,
    websiteVerification: null,
    duplicateCheck: null,
  } as unknown as ProspectingPipelineCandidate;
}

async function main(): Promise<void> {
  const admin = createSupabaseAdminClient();
  let query = admin
    .from('prospect_candidates')
    .select('id, batch_id, name, website, domain, country, country_code, industry, tax_identifier, legal_name, legal_status, metadata')
    .eq('status', 'needs_review')
    .is('tax_identifier', null)
    .in('country_code', COUNTRIES)
    .order('created_at', { ascending: true });
  if (SCOPE === 'free_pool') query = query.not('metadata->hubspot_free_pool', 'is', null);
  if (LIMIT) query = query.limit(LIMIT);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Row[];

  const resolvers = buildColombiaOfficialSourceResolvers();
  if (resolvers.length === 0) throw new Error('sin fuentes oficiales: falta el cliente de servicio');
  const noSecondCheck = () => Promise.reject(new Error('backfill_keeps_its_duplicate_check'));

  console.log(`${rows.length} empresas ${SCOPE === 'all' ? '«Por revisar»' : 'de la bolsa libre'} sin número fiscal (${COUNTRIES.join(', ')}) · modo ${APPLY ? 'ESCRIBIR' : 'simulación'}`);
  const totals: Record<string, number> = {};
  const report: Array<Record<string, unknown>> = [];
  const nowIso = new Date().toISOString();

  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < rows.length) {
      const row = rows[next++];
      const criteria = { country: row.country ?? row.country_code, countryCode: row.country_code, sector: row.industry ?? '' };
      const enriched = await withTavilyOfficialIdentity(toCandidate(row), criteria, {
        resolvers,
        checkDuplicate: noSecondCheck,
      }).catch((err: unknown) => {
        console.error(`  ${row.id} búsqueda falló: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      });
      const decision = decideFreePoolTaxIdPatch(row, enriched?.officialSourceIdentity ?? null, nowIso);
      let outcome: string = decision.kind === 'write' ? 'found' : decision.reason;
      if (decision.kind === 'write' && APPLY) {
        const { error: updateError, count } = await admin
          .from('prospect_candidates')
          .update({ ...decision.patch, updated_at: nowIso }, { count: 'exact' })
          .eq('id', row.id)
          .eq('status', 'needs_review')
          .is('tax_identifier', null);
        outcome = updateError ? `error:${updateError.message}` : count === 1 ? 'written' : 'changed_meanwhile';
      }
      totals[`${row.country_code}:${outcome}`] = (totals[`${row.country_code}:${outcome}`] ?? 0) + 1;
      report.push({
        id: row.id,
        batch_id: row.batch_id,
        country: row.country_code,
        name: row.name,
        domain: row.domain,
        outcome,
        tax_identifier: decision.kind === 'write' ? decision.patch.tax_identifier : null,
        legal_name: decision.kind === 'write' ? (decision.patch.legal_name ?? row.legal_name) : null,
        official: enriched?.officialSourceIdentity?.officialSourceMetadata ?? null,
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker));

  console.log('Resultado por país:');
  for (const [key, value] of Object.entries(totals).sort()) console.log(`  ${key} = ${value}`);
  if (REPORT_PATH) {
    writeFileSync(REPORT_PATH, JSON.stringify({ apply: APPLY, countries: COUNTRIES, totals, rows: report }, null, 2));
    console.log(`Informe: ${REPORT_PATH}`);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
