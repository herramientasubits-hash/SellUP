/**
 * Propuesta 09-12 — más columnas en «Por revisar» y «Descartadas» + «Actividad reciente en
 * HubSpot» en la ficha de «Por revisar».
 *  - Las columnas de hoy no cambian; todas las nuevas entran ocultas en «Configurar tabla».
 *  - Ninguna columna llama a HubSpot.
 *  - La actividad va en la pestaña «Empresa», sólo con Company ID.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickHubSpotCompanyId } from '@/components/hubspot/hubspot-company-link-cell';
import { prospectSizeLabel } from '@/components/prospects/prospect-company-columns';

const read = (rel: string) => readFileSync(rel, 'utf8');

/** El bloque de una columna por su id (desde `id: '<id>'` hasta la siguiente columna). */
function columnBlock(source: string, id: string): string {
  const start = source.indexOf(`id: '${id}'`);
  assert.ok(start >= 0, `falta la columna ${id}`);
  const next = source.indexOf("\n      {\n", start);
  return source.slice(start, next > 0 ? next : undefined);
}

describe('«Por revisar» — columnas nuevas', () => {
  const table = read('src/components/prospects/prospects-data-table-client.tsx');
  const shared = read('src/components/prospects/prospect-company-columns.tsx');

  it('las nuevas propias de «Por revisar» entran ocultas', () => {
    for (const id of ['domain', 'legal_name', 'source', 'search', 'search_created_by', 'already_in_sellup']) {
      assert.match(columnBlock(table, id), /hiddenByDefault: true/, id);
    }
    assert.match(table, /\.\.\.buildProspectCompanyColumns<Row>\(companyFieldsOf\)/);
  });

  it('las compartidas con «Lista» entran ocultas y con su filtro', () => {
    for (const id of ['website', 'city', 'company_size', 'linkedin_url', 'tax_identifier', 'hubspot_company_id']) {
      assert.match(columnBlock(shared, id), /hiddenByDefault: true/, id);
    }
    assert.match(columnBlock(shared, 'linkedin_url'), /LINKEDIN_FILTER/);
    assert.match(columnBlock(shared, 'hubspot_company_id'), /HUBSPOT_LINK_FILTER/);
    assert.match(columnBlock(shared, 'website'), /filterVariant: 'text'/);
    assert.match(columnBlock(shared, 'city'), /unboundedFacets: true/);
  });

  it('las de hoy siguen visibles de entrada', () => {
    for (const id of ['name', 'country_code', 'industry', 'responsible', 'created_at', 'quality', 'display_status']) {
      assert.doesNotMatch(columnBlock(table, id), /hiddenByDefault/, id);
    }
  });

  it('no lee HubSpot: sin Estado comercial, Dueño en HubSpot ni actividad como columnas', () => {
    for (const source of [table, shared]) {
      assert.doesNotMatch(source, /useHubSpotActivity|hubspot_status|hubspot_owner_check|last_activity|next_activity/);
    }
  });
});

describe('«Descartadas» — columnas nuevas', () => {
  const table = read('src/components/prospects/discarded-prospects-data-table-client.tsx');

  it('entran ocultas', () => {
    for (const id of ['discardedAt', 'reasonDetail', 'search', 'source', 'responsible']) {
      assert.match(columnBlock(table, id), /hiddenByDefault: true/, id);
    }
    assert.match(table, /\.\.\.buildProspectCompanyColumns<DiscardedProspectItem>\(discardedCompanyFields\)/);
    assert.match(columnBlock(table, 'discardedAt'), /filterVariant: 'date'/);
  });

  it('las de hoy no cambian', () => {
    for (const id of ['name', 'domain', 'countryCode', 'industry', 'createdAt', 'disposition', 'discardedBy']) {
      assert.doesNotMatch(columnBlock(table, id), /hiddenByDefault/, id);
    }
  });
});

describe('celdas', () => {
  it('Company ID: sólo dígitos', () => {
    assert.equal(pickHubSpotCompanyId(null, ' 123 '), '123');
    assert.equal(pickHubSpotCompanyId('abc', undefined), null);
  });

  it('Tamaño: el rango o, si no, los empleados', () => {
    assert.equal(prospectSizeLabel('51-200', 90), '51-200');
    assert.match(prospectSizeLabel(null, 1200) ?? '', /^1\.?200 empleados$/);
    assert.equal(prospectSizeLabel(null, null), null);
  });
});

describe('ficha de «Por revisar» — «Actividad reciente en HubSpot»', () => {
  const sheet = read('src/components/prospect-batches/candidate-detail-sheet.tsx');
  const section = read('src/components/prospect-batches/candidate-hubspot-activity-section.tsx');

  it('va en la pestaña «Empresa», no en «Validación»', () => {
    const empresa = sheet.indexOf('<TabsContent value="empresa"');
    const validacion = sheet.indexOf('<TabsContent value="validacion"');
    const activity = sheet.indexOf('<CandidateHubSpotActivitySection');
    assert.ok(empresa > 0 && activity > empresa && activity < validacion);
    assert.equal(sheet.split('<CandidateHubSpotActivitySection').length - 1, 1, 'una sola vez');
  });

  it('con el título nuevo y sólo con Company ID (sin ID no lee nada)', () => {
    assert.match(section, /Actividad reciente en HubSpot/);
    assert.match(section, /useHubSpotActivity\('company', id\)/);
    assert.match(section, /if \(!id\) return null/);
  });
});
