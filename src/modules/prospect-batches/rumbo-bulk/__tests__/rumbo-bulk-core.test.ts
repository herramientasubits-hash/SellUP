/**
 * Propuesta 15-12 — Rumbo «para una empresa» o «para empresas por lotes».
 * Reglas puras: la tabla, las respuestas, la búsqueda interna por ID y nombre, el costo,
 * el estado del grupo y la sección 6 con el ajuste de Bryan (libre por reglas → aprueba y
 * se le asigna; si no, solo lectura).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  RUMBO_BULK_MAX_COMPANIES,
  countRumboBulkItems,
  describeRumboBulkCounts,
  describeRumboBulkSummary,
  estimateRumboBulkCost,
  isRumboBulkRunSettled,
  itemCountryCodes,
  mergeBulkResolution,
  parseRumboBulkAnswers,
  parseRumboBulkRows,
  parseRumboBulkTable,
  resolveFoundCompanyAccess,
  rumboBulkRunTitle,
  rumboCompanyCountOptions,
  type RumboBulkAnswers,
} from '../rumbo-bulk-core';

describe('sección 1 — la pregunta nueva', () => {
  it('ofrece «[Proceso] para una empresa» y «[Proceso] para empresas por lotes»', () => {
    const labels = rumboCompanyCountOptions('competitors').map((o) => o.label);
    assert.deepEqual(labels, ['Competidores para una empresa', 'Competidores para empresas por lotes']);
    assert.equal(rumboCompanyCountOptions('corporate_tree')[1].label, 'Árbol para empresas por lotes');
    assert.equal(rumboBulkRunTitle('suppliers'), 'Proveedores por lotes');
  });
});

describe('sección 2 — la tabla de entrada', () => {
  it('lee dos columnas pegadas desde Sheets/Excel, con o sin encabezados', () => {
    const parsed = parseRumboBulkTable('Company ID\tNombre\n50517964104\tGrupo Bimbo\n61234567890\tEmpresa 2\n71234567890\n\tEmpresa 4');
    assert.deepEqual(parsed.rows, [
      { hubspotId: '50517964104', name: 'Grupo Bimbo' },
      { hubspotId: '61234567890', name: 'Empresa 2' },
      { hubspotId: '71234567890', name: null },
      { hubspotId: null, name: 'Empresa 4' },
    ]);
    assert.equal(parsed.overLimit, false);
  });

  it('con una sola columna detecta si es ID (dígitos o enlace de HubSpot) o nombre', () => {
    const parsed = parseRumboBulkTable('https://app.hubspot.com/contacts/123/record/0-2/50517964104\nAcme Ltda\n99999999');
    assert.deepEqual(parsed.rows, [
      { hubspotId: '50517964104', name: null },
      { hubspotId: null, name: 'Acme Ltda' },
      { hubspotId: '99999999', name: null },
    ]);
  });

  it('ignora filas vacías y junta las repetidas (mismo ID o mismo nombre)', () => {
    const parsed = parseRumboBulkTable('\n123456\tBimbo\n\n123456\n bimbo \nÁcme\nacme\n');
    assert.deepEqual(parsed.rows, [
      { hubspotId: '123456', name: 'Bimbo' },
      { hubspotId: null, name: 'Ácme' },
    ]);
  });

  it(`más de ${RUMBO_BULK_MAX_COMPANIES} no deja seguir`, () => {
    const text = Array.from({ length: 21 }, (_, i) => `Empresa ${i + 1}`).join('\n');
    assert.equal(parseRumboBulkTable(text).overLimit, true);
    assert.deepEqual(parseRumboBulkRows(Array.from({ length: 21 }, (_, i) => ({ name: `Empresa ${i + 1}` }))), {
      ok: false,
      message: 'Máximo 20 empresas por lote.',
    });
    assert.equal(parseRumboBulkRows([{ hubspotId: '', name: '' }]).ok, false);
  });
});

describe('sección 4 — las respuestas comunes', () => {
  it('Árbol exige ramas y países', () => {
    assert.equal(parseRumboBulkAnswers({ mode: 'corporate_tree', branches: [], countryCodes: ['CO'] }).ok, false);
    const ok = parseRumboBulkAnswers({ mode: 'corporate_tree', branches: ['group', 'nope'], countryCodes: ['CO', 'XX'] });
    assert.deepEqual(ok, { ok: true, answers: { mode: 'corporate_tree', branches: ['group'], countryCodes: ['CO'] } });
  });

  it('Competidores: el país de cada empresa por defecto o hasta 3 fijos', () => {
    const each = parseRumboBulkAnswers({ mode: 'competitors', catalogVersion: 'v1' });
    assert.ok(each.ok && each.answers.mode === 'competitors' && each.answers.countryMode === 'each');
    assert.equal(parseRumboBulkAnswers({ mode: 'competitors', countryMode: 'fixed', countryCodes: ['CO', 'MX', 'PE', 'CL'], catalogVersion: 'v1' }).ok, false);
    assert.equal(parseRumboBulkAnswers({ mode: 'competitors', countryMode: 'fixed', countryCodes: ['CO'] }).ok, false, 'sin catálogo');
  });

  it('Proveedores: un país fijo o el de cada empresa; Enriquecer no pregunta nada', () => {
    assert.equal(parseRumboBulkAnswers({ mode: 'suppliers', countryMode: 'fixed', catalogVersion: 'v1' }).ok, false);
    assert.deepEqual(parseRumboBulkAnswers({ mode: 'hubspot_enrichment' }), { ok: true, answers: { mode: 'hubspot_enrichment' } });
    assert.equal(parseRumboBulkAnswers({ mode: 'exploratory' }).ok, false);
  });

  it('el país de cada empresa sale de la empresa; sin país conocido no se inventa', () => {
    const each: RumboBulkAnswers = { mode: 'competitors', countryMode: 'each', countryCodes: [], additionalCriteriaRaw: null, catalogVersion: 'v1' };
    assert.deepEqual(itemCountryCodes(each, 'MX'), ['MX']);
    assert.deepEqual(itemCountryCodes(each, null), []);
    const fixed: RumboBulkAnswers = { mode: 'competitors', countryMode: 'fixed', countryCodes: ['CO', 'PE'], additionalCriteriaRaw: null, catalogVersion: 'v1' };
    assert.deepEqual(itemCountryCodes(fixed, 'MX'), ['CO', 'PE']);
  });

  it('resumen con costo, una sola vez', () => {
    const answers: RumboBulkAnswers = { mode: 'corporate_tree', branches: ['group', 'subsidiary', 'other_country'], countryCodes: ['CO'] };
    assert.deepEqual(estimateRumboBulkCost(answers, 2), { usd: 1.2000000000000002, credits: 2 });
    const text = describeRumboBulkSummary(
      { mode: 'competitors', countryMode: 'each', countryCodes: [], additionalCriteriaRaw: null, catalogVersion: 'v1' },
      12,
      (c) => c,
    );
    assert.match(text, /^Competidores de 12 empresas, en el país de cada una\. Costo estimado: ≈US\$\d+,\d{2}\.$/);
  });
});

describe('sección 3 — búsqueda interna por ID y por nombre', () => {
  const hit = (id: string, name: string, extra: Partial<{ domain: string; countryCode: string; ownerName: string }> = {}) => ({
    id,
    name,
    domain: extra.domain ?? null,
    countryCode: extra.countryCode ?? null,
    ownerName: extra.ownerName ?? null,
  });

  it('solo ID: la identidad la da el ID', () => {
    const r = mergeBulkResolution({ row: { hubspotId: '1', name: null }, byId: hit('1', 'Bimbo SA de CV', { domain: 'bimbo.com', countryCode: 'MX' }), hubspotByName: [], sellUp: [] });
    assert.ok(r.ok);
    assert.equal(r.company.hubspotId, '1');
    assert.equal(r.company.countryCode, 'MX');
    assert.deepEqual(r.company.domains, ['bimbo.com']);
  });

  it('ID + nombre: se suman como alias (Grupo Bimbo + Bimbo SA de CV)', () => {
    const r = mergeBulkResolution({
      row: { hubspotId: '1', name: 'Grupo Bimbo' },
      byId: hit('1', 'Grupo Bimbo SA de CV', { domain: 'grupobimbo.com' }),
      hubspotByName: [hit('2', 'Grupo Bimbo', { domain: 'bimbo.com.mx' })],
      sellUp: [],
    });
    assert.ok(r.ok);
    assert.equal(r.company.name, 'Grupo Bimbo SA de CV');
    assert.deepEqual(r.company.aliases, ['Grupo Bimbo']);
    assert.deepEqual(r.company.domains, ['grupobimbo.com', 'bimbo.com.mx']);
    assert.equal(r.company.note, null);
  });

  it('solo nombre: la mejor coincidencia de HubSpot; si no hay clara, el nombre escrito', () => {
    const withHit = mergeBulkResolution({ row: { hubspotId: null, name: 'Acme' }, byId: null, hubspotByName: [hit('9', 'Acme Ltda')], sellUp: [] });
    assert.ok(withHit.ok && withHit.company.hubspotId === '9');
    const alone = mergeBulkResolution({ row: { hubspotId: null, name: 'Empresa 4' }, byId: null, hubspotByName: [hit('9', 'Otra cosa')], sellUp: [] });
    assert.ok(alone.ok);
    assert.equal(alone.company.name, 'Empresa 4');
    assert.equal(alone.company.hubspotId, null);
  });

  it('ID inexistente sin nombre → «No encontrada»; con nombre → se busca por el nombre con nota', () => {
    const missing = mergeBulkResolution({ row: { hubspotId: '99999999', name: null }, byId: null, hubspotByName: [], sellUp: [] });
    assert.equal(missing.ok, false);
    const byName = mergeBulkResolution({ row: { hubspotId: '99999999', name: 'Acme' }, byId: null, hubspotByName: [], sellUp: [] });
    assert.ok(byName.ok);
    assert.match(byName.company.note ?? '', /No encontré el Company ID 99999999/);
  });

  it('ID y nombre de empresas distintas: se usa el ID y queda la nota (no frena el lote)', () => {
    const r = mergeBulkResolution({ row: { hubspotId: '1', name: 'Coca-Cola' }, byId: hit('1', 'Grupo Bimbo'), hubspotByName: [hit('5', 'Coca-Cola FEMSA')], sellUp: [] });
    assert.ok(r.ok);
    assert.equal(r.company.name, 'Grupo Bimbo');
    assert.equal(r.company.hubspotId, '1');
    assert.match(r.company.note ?? '', /se buscó con el ID/);
    assert.ok(!r.company.aliases.includes('Coca-Cola'), 'el nombre escrito es otra empresa: no es alias');
  });

  it('la cuenta de SellUp se enlaza de quien sea (sólo para enlazar)', () => {
    const r = mergeBulkResolution({
      row: { hubspotId: '1', name: null },
      byId: hit('1', 'Bimbo'),
      hubspotByName: [],
      sellUp: [{ accountId: 'acc-1', name: 'Bimbo', domain: 'bimbo.com', countryCode: 'MX', hubspotCompanyId: '1', ownerName: 'Ana P.' }],
    });
    assert.ok(r.ok);
    assert.equal(r.company.accountId, 'acc-1');
    assert.equal(r.company.ownerName, 'Ana P.');
  });
});

describe('sección 6 — qué puede hacer cada persona con lo encontrado (ajuste de Bryan 15-12)', () => {
  const base = { viewerCanReview: true, account: null, hubspot: null, candidateResponsibleName: 'Sharon V.' };

  it('es de quien buscó → edita y aprueba', () => {
    assert.deepEqual(
      resolveFoundCompanyAccess({ ...base, account: { ownerIsViewer: true, hasOwner: true, ownerActive: true, ownerName: 'Yo' } }),
      { kind: 'edit', assignsToViewer: false },
    );
  });

  it('libre (sin dueño, dueño desactivado, libre por la regla de HubSpot) → aprueba y queda a su nombre', () => {
    assert.deepEqual(resolveFoundCompanyAccess({ ...base, account: { ownerIsViewer: false, hasOwner: false, ownerActive: false, ownerName: null } }), { kind: 'edit', assignsToViewer: true });
    assert.deepEqual(resolveFoundCompanyAccess({ ...base, account: { ownerIsViewer: false, hasOwner: true, ownerActive: false, ownerName: 'Ex' } }), { kind: 'edit', assignsToViewer: true });
    assert.deepEqual(resolveFoundCompanyAccess({ ...base, hubspot: { free: true, ownerName: null } }), { kind: 'edit', assignsToViewer: true });
  });

  it('otro dueño activo PERO libre por las reglas (p. ej. Recycled sin actividad) → aprueba y se le asigna', () => {
    assert.deepEqual(
      resolveFoundCompanyAccess({ ...base, account: { ownerIsViewer: false, hasOwner: true, ownerActive: true, ownerName: 'Juan R.' }, hubspot: { free: true, ownerName: 'Juan R.' } }),
      { kind: 'edit', assignsToViewer: true },
    );
  });

  it('no está libre por las reglas → solo lectura «La trabaja [responsable]»', () => {
    assert.deepEqual(
      resolveFoundCompanyAccess({ ...base, account: { ownerIsViewer: false, hasOwner: true, ownerActive: true, ownerName: 'Juan R.' } }),
      { kind: 'read_only', responsibleName: 'Juan R.' },
    );
    assert.deepEqual(resolveFoundCompanyAccess({ ...base, hubspot: { free: false, ownerName: null } }), { kind: 'read_only', responsibleName: null });
  });

  it('no está en HubSpot ni es de nadie en SellUp → edita y queda a nombre de quien buscó', () => {
    assert.deepEqual(resolveFoundCompanyAccess(base), { kind: 'edit', assignsToViewer: true });
  });

  it('en la búsqueda de otra persona (no la puede decidir) → solo lectura', () => {
    assert.deepEqual(resolveFoundCompanyAccess({ ...base, viewerCanReview: false }), { kind: 'read_only', responsibleName: 'Sharon V.' });
  });
});

describe('sección 7 — estado del grupo', () => {
  it('«10 listas · 1 buscando · 1 falló» y termina cuando no queda nada en espera ni corriendo', () => {
    const items = [
      ...Array.from({ length: 10 }, () => ({ status: 'done' as const })),
      { status: 'running' as const },
      { status: 'failed' as const },
      { status: 'not_found' as const },
    ];
    const counts = countRumboBulkItems(items);
    assert.equal(describeRumboBulkCounts(counts), '10 listas · 1 buscando · 1 falló · 1 no encontrada');
    assert.equal(isRumboBulkRunSettled(counts), false);
    assert.equal(isRumboBulkRunSettled(countRumboBulkItems([{ status: 'done' }, { status: 'failed' }])), true);
  });
});
