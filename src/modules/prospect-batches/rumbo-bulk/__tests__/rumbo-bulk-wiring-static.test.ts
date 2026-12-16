/**
 * Propuesta 15-12 — comprobaciones estáticas del cableado de Rumbo por lotes y de los
 * apartados Competidores / Proveedores (secciones 1, 5, 8 y 9).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(path, 'utf8');

describe('migración 177', () => {
  const sql = read('supabase/migrations/177_rumbo_bulk_runs.sql');
  it('tablas sólo para el service_role, con RLS forzada', () => {
    for (const table of ['rumbo_bulk_runs', 'rumbo_bulk_items']) {
      assert.match(sql, new RegExp(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`));
      assert.match(sql, new RegExp(`REVOKE ALL ON TABLE ${table} FROM anon, authenticated`));
    }
    assert.match(sql, /total_items\s+INTEGER\s+NOT NULL CHECK \(total_items BETWEEN 1 AND 20\)/);
  });
  it('el reclamo respeta el tope de corriendo (2 a la vez) y cierra las colgadas', () => {
    assert.match(sql, /CREATE OR REPLACE FUNCTION claim_rumbo_bulk_item/);
    assert.match(sql, /IF v_running >= GREATEST\(p_max_running, 1\) THEN/);
    assert.match(sql, /FOR UPDATE SKIP LOCKED/);
    assert.match(sql, /interval '8 minutes'/);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION claim_rumbo_bulk_item\(UUID, INTEGER\) TO service_role/);
  });
  it('el enlace a la empresa añade claves sin reescribir la metadata', () => {
    assert.match(sql, /COALESCE\(metadata, '\{\}'::jsonb\) \|\| COALESCE\(p_patch, '\{\}'::jsonb\)/);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION merge_prospect_batch_metadata\(UUID, JSONB\) TO service_role/);
  });
});

describe('sección 1 — «¿Para cuántas empresas?» en las cuatro opciones', () => {
  const step = read('src/components/prospect-batches/chat-wizard/wizard-active-step.tsx');
  it('Árbol, Competidores, Proveedores y Enriquecer pasan por la pregunta', () => {
    assert.match(step, /setCountFor\('hubspot_enrichment'\)/);
    assert.match(step, /definition\.mode === 'corporate_tree' \|\| definition\.mode === 'competitors' \|\| definition\.mode === 'suppliers'/);
    assert.match(step, /<CompanyCountQuestion/);
    assert.match(step, /<RumboBulkFlow/);
  });
  it('«para una empresa» sigue exactamente igual', () => {
    assert.match(step, /dispatch\(\{ type: 'SELECT_SEARCH_MODE', mode \}\)/);
    assert.match(step, /setEnrichingFromHubSpot\(true\)/);
  });
});

describe('sección 5 — cómo corre', () => {
  it('el paso vive lo que una corrida y sólo lo conduce quien lanzó el lote', () => {
    assert.match(read('src/app/api/prospect-batches/rumbo-bulk-runs/[id]/step/route.ts'), /export const maxDuration = 300/);
    const service = read('src/modules/prospect-batches/rumbo-bulk/rumbo-bulk-service.server.ts');
    assert.match(service, /if \(!run \|\| run\.created_by !== userId\) return \{ ok: false, message: 'No encontré ese lote\.' \}/);
    assert.match(service, /p_max_running: RUMBO_BULK_CONCURRENCY/);
  });
  it('cada empresa llama a la corrida de siempre de su modo', () => {
    const runner = read('src/modules/prospect-batches/rumbo-bulk/rumbo-bulk-runner.server.ts');
    assert.match(runner, /executeCorporateTreeRun\(/);
    assert.match(runner, /executeProspectWizardGenerationAction\(/);
    assert.match(runner, /enrichHubSpotCompanyFromReference\(/);
    assert.match(runner, /stampBatchReferenceCompany\(outcome\.batchId, referenceInput, \{ bulkParentId: context\.runId \}\)/);
  });
  it('la cadena del servidor va por CRON_SECRET y está excluida del proxy', () => {
    assert.match(read('src/app/api/cron/rumbo-bulk-runs/route.ts'), /authorizeRecoveryCronRequest\(/);
    assert.match(read('src/proxy.ts'), /api\/cron\/rumbo-bulk-runs\(\?:\$\|\/\)/);
  });
});

describe('secciones 8 y 9 — lo encontrado se ve en la empresa, la vea quien la vea', () => {
  it('Competidores y Proveedores de una empresa quedan enlazados al terminar', () => {
    assert.match(read('src/app/api/prospect-batches/wizard-runs/route.ts'), /stampBatchReferenceCompany\(result\.batchId, reference\)/);
    assert.match(read('src/app/api/prospect-batches/corporate-tree-runs/route.ts'), /stampBatchReferenceCompany\(response\.batchId/);
  });
  it('un lote de Árbol, Competidores o Proveedores lo ve cualquier persona activa', () => {
    const visibility = read('src/modules/prospect-batches/corporate-tree/tree-visibility.server.ts');
    assert.match(visibility, /new Set\(\['corporate_tree', 'competitors', 'suppliers'\]\)/);
  });
  it('las pestañas salen en la ficha, en la página, en «Por revisar» y en la ficha de solo lectura', () => {
    assert.match(read('src/components/accounts/account-detail-sheet.tsx'), /<CompanySearchesTabContent mode="competitors"/);
    assert.match(read('src/components/accounts/account-profile/account-page-tabs.tsx'), /ACCOUNT_COMPETITORS_TAB_ID/);
    assert.match(read('src/components/prospect-batches/candidate-detail-sheet.tsx'), /<CompanySearchesTabContent mode="suppliers"/);
    assert.match(read('src/components/prospect-batches/corporate-tree/tree-company-nav-provider.tsx'), /<ReadOnlyCompanySearchTabs/);
  });
  it('«Proveedores» sólo con su bandera', () => {
    assert.match(read('src/modules/prospect-batches/reference-company/company-related-searches.server.ts'), /if \(input\.mode === 'suppliers' && !suppliersEnabled\)/);
    assert.match(read('src/components/accounts/account-detail-sheet.tsx'), /suppliersTabVisible\(supplierSearches\.state\)/);
  });
});
