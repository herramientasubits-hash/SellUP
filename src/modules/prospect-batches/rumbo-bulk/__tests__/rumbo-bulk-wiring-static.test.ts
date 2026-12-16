/**
 * Propuesta 15-12 (opción A del 16-12: sin tablas nuevas) — comprobaciones estáticas del
 * cableado de Rumbo por lotes y de los apartados Competidores / Proveedores.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const read = (path: string) => readFileSync(path, 'utf8');

describe('opción A — sin tablas ni migración nuevas', () => {
  it('no hay migración de Rumbo por lotes ni rutas que lean tablas propias', () => {
    assert.ok(!readdirSync('supabase/migrations').some((name) => /rumbo_bulk/.test(name)));
    assert.ok(!existsSync('src/app/api/prospect-batches/rumbo-bulk-runs'));
    assert.ok(!existsSync('src/app/api/cron/rumbo-bulk-runs'));
    for (const file of [
      'src/app/api/prospect-batches/rumbo-bulk-step/route.ts',
      'src/modules/prospect-batches/rumbo-bulk/rumbo-bulk-runner.server.ts',
      'src/modules/prospect-batches/reference-company/reference-company-link.server.ts',
    ]) {
      assert.doesNotMatch(read(file), /rumbo_bulk_(runs|items)|claim_rumbo_bulk_item|merge_prospect_batch_metadata/, file);
    }
  });
  it('el TODO de pasar a tablas propias queda escrito', () => {
    assert.match(read('src/modules/prospect-batches/rumbo-bulk/rumbo-bulk-item-state.ts'), /TODO\(rumbo-por-lotes-tablas\)/);
    assert.match(read('src/modules/prospect-batches/rumbo-bulk/rumbo-bulk-client.ts'), /TODO\(rumbo-por-lotes-tablas\)/);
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
  it('el paso vive lo que una corrida y exige persona activa', () => {
    const route = read('src/app/api/prospect-batches/rumbo-bulk-step/route.ts');
    assert.match(route, /export const maxDuration = 300/);
    assert.match(route, /\.eq\('access_status', 'active'\)/);
    assert.match(route, /parseRumboBulkItemState\(body\.item\)/);
  });
  it('cada empresa llama a la corrida de siempre de su modo, con su identidad estable', () => {
    const runner = read('src/modules/prospect-batches/rumbo-bulk/rumbo-bulk-runner.server.ts');
    assert.match(runner, /executeCorporateTreeRun\(/);
    assert.match(runner, /executeProspectWizardGenerationAction\(/);
    assert.match(runner, /enrichHubSpotCompanyFromReference\(/);
    assert.match(runner, /const clientRequestId = leg\.clientRequestId;/);
    assert.match(runner, /bulkParentId: context\.groupId/);
  });
  it('el Centro de procesos conduce 2 a la vez y una sola pestaña conduce', () => {
    const client = read('src/modules/prospect-batches/rumbo-bulk/rumbo-bulk-client.ts');
    assert.match(client, /nextRumboBulkPositions\(group\)/);
    assert.match(client, /claimDriver\(tabId\.current\)/);
    assert.match(read('src/components/prospect-batches/agent-runs-tray/agent-runs-tray.tsx'), /useRumboBulkDriver\(\)/);
  });
});

describe('secciones 8 y 9 — lo encontrado se ve en la empresa, la vea quien la vea', () => {
  it('Competidores y Proveedores de una empresa quedan enlazados al terminar', () => {
    assert.match(read('src/app/api/prospect-batches/wizard-runs/route.ts'), /stampBatchReferenceCompany\(result\.batchId, reference\)/);
    assert.match(read('src/app/api/prospect-batches/corporate-tree-runs/route.ts'), /stampBatchReferenceCompany\(response\.batchId/);
  });
  it('un lote de Árbol, Competidores o Proveedores lo ve cualquier persona activa', () => {
    assert.match(read('src/modules/prospect-batches/corporate-tree/tree-visibility.server.ts'), /new Set\(\['corporate_tree', 'competitors', 'suppliers'\]\)/);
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
