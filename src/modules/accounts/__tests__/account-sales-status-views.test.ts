/**
 * Propuesta 03-12 «Tus vistas» (migración 175): estados comerciales compartidos
 * y vistas personales en la Lista de empresas.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  ACCOUNT_SALES_STATUSES,
  buildStatusMenu,
  canChangeSalesStatusManually,
  cleanAccountIds,
  combineOrClauses,
  describeSalesStatusAudit,
  hasReturnedToList,
  isInMainList,
  isInStatusView,
  mainListStatusOrClause,
  normalizeAccountViewName,
  normalizeSalesStatusInput,
  notInterestedCutoff,
  parseAccountsListSelection,
  type SalesStatusSnapshot,
} from '../sales-status';

const NOW = new Date('2026-12-04T15:00:00Z');
const TODAY = '2026-12-04';
const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';

function snap(partial: Partial<SalesStatusSnapshot>): SalesStatusSnapshot {
  return { sales_status: null, sales_status_at: null, sales_status_retry_at: null, ...partial };
}

describe('Lista de empresas: qué sale y qué vuelve (V-2)', () => {
  it('sin estado y los que se están trabajando siguen en la lista', () => {
    assert.equal(isInMainList(snap({}), TODAY, NOW), true);
    for (const status of ['in_conversation', 'meeting_scheduled', 'open_deal'] as const) {
      assert.equal(isInMainList(snap({ sales_status: status }), TODAY, NOW), true, status);
    }
  });

  it('No es buen momento, No contesta, No le interesa y Cliente salen (sin archivarse)', () => {
    for (const status of ['bad_timing', 'no_answer', 'not_interested', 'customer'] as const) {
      const s = snap({ sales_status: status, sales_status_at: NOW.toISOString(), sales_status_retry_at: '2027-01-15' });
      assert.equal(isInMainList(s, TODAY, NOW), false, status);
      assert.equal(isInStatusView(s, status, TODAY, NOW), true, status);
    }
  });

  it('«No es buen momento» vuelve sola cuando llega la fecha', () => {
    const before = snap({ sales_status: 'bad_timing', sales_status_retry_at: '2026-12-05' });
    const due = snap({ sales_status: 'bad_timing', sales_status_retry_at: '2026-12-04' });
    assert.equal(hasReturnedToList(before, TODAY, NOW), false);
    assert.equal(hasReturnedToList(due, TODAY, NOW), true);
    assert.equal(isInMainList(due, TODAY, NOW), true);
    assert.equal(isInStatusView(due, 'bad_timing', TODAY, NOW), false);
  });

  it('«No le interesa» vuelve a los 120 días', () => {
    const recent = snap({ sales_status: 'not_interested', sales_status_at: '2026-10-01T00:00:00Z' });
    const old = snap({ sales_status: 'not_interested', sales_status_at: '2026-08-01T00:00:00Z' });
    assert.equal(hasReturnedToList(recent, TODAY, NOW), false);
    assert.equal(hasReturnedToList(old, TODAY, NOW), true);
    assert.equal(notInterestedCutoff(NOW), '2026-08-06T15:00:00.000Z');
  });

  it('el filtro de PostgREST dice lo mismo que las reglas', () => {
    const clause = mainListStatusOrClause(TODAY, NOW);
    assert.match(clause, /^sales_status\.is\.null,/);
    assert.match(clause, /sales_status\.in\.\(in_conversation,meeting_scheduled,open_deal\)/);
    assert.match(clause, /and\(sales_status\.eq\.bad_timing,sales_status_retry_at\.lte\.2026-12-04\)/);
    assert.match(clause, /and\(sales_status\.eq\.not_interested,sales_status_at\.lte\.2026-08-06T15:00:00\.000Z\)/);
    assert.doesNotMatch(clause, /no_answer|customer/);
  });

  it('junta el alcance y el estado en UN solo filtro', () => {
    assert.equal(combineOrClauses([null, undefined]), null);
    assert.equal(combineOrClauses(['a.eq.1,b.eq.2']), 'a.eq.1,b.eq.2');
    assert.equal(combineOrClauses(['a.eq.1,b.eq.2', 'c.is.null']), 'and(or(a.eq.1,b.eq.2),or(c.is.null))');
  });
});

describe('Parámetros de la URL', () => {
  it('estado, vista, todas o la lista normal', () => {
    assert.deepEqual(parseAccountsListSelection({}), { kind: 'main' });
    assert.deepEqual(parseAccountsListSelection({ estado: 'no_answer' }), { kind: 'status', status: 'no_answer' });
    assert.deepEqual(parseAccountsListSelection({ estado: 'todas' }), { kind: 'all' });
    assert.deepEqual(parseAccountsListSelection({ estado: 'archived' }), { kind: 'main' });
    assert.deepEqual(parseAccountsListSelection({ vista: ID_A.toUpperCase() }), { kind: 'view', viewId: ID_A });
    assert.deepEqual(parseAccountsListSelection({ vista: 'x; drop' }), { kind: 'main' });
  });
});

describe('Cambiar estado: lo que pide cada uno', () => {
  it('Negocio abierto y Cliente no se marcan a mano', () => {
    const result = normalizeSalesStatusInput({ status: 'customer' as never }, TODAY);
    assert.equal(result.ok, false);
  });

  it('No es buen momento pide una fecha futura', () => {
    assert.equal(normalizeSalesStatusInput({ status: 'bad_timing' }, TODAY).ok, false);
    assert.equal(normalizeSalesStatusInput({ status: 'bad_timing', date: '2026-12-04' }, TODAY).ok, false);
    const ok = normalizeSalesStatusInput({ status: 'bad_timing', date: '2027-01-15' }, TODAY);
    assert.ok(ok.ok);
    assert.equal(ok.update.sales_status_retry_at, '2027-01-15');
    assert.equal(ok.update.sales_status_source, 'manual');
  });

  it('No le interesa pide motivo (y «Otro», cuál)', () => {
    assert.equal(normalizeSalesStatusInput({ status: 'not_interested' }, TODAY).ok, false);
    assert.equal(normalizeSalesStatusInput({ status: 'not_interested', reason: 'other' }, TODAY).ok, false);
    const ok = normalizeSalesStatusInput({ status: 'not_interested', reason: 'no_budget', note: '  para 2027 ' }, TODAY);
    assert.ok(ok.ok);
    assert.equal(ok.update.sales_status_reason, 'Sin presupuesto · para 2027');
    assert.equal(ok.update.sales_status_retry_at, null);
  });

  it('No contesta: intentos opcionales, de 1 a 99', () => {
    assert.equal(normalizeSalesStatusInput({ status: 'no_answer', attempts: 0 }, TODAY).ok, false);
    const ok = normalizeSalesStatusInput({ status: 'no_answer', attempts: 3 }, TODAY);
    assert.ok(ok.ok);
    assert.equal(ok.update.sales_status_reason, '3 intentos');
    const none = normalizeSalesStatusInput({ status: 'no_answer' }, TODAY);
    assert.ok(none.ok);
    assert.equal(none.update.sales_status_reason, null);
  });

  it('HubSpot gana: con negocio abierto o cliente no se cambia a mano', () => {
    assert.equal(canChangeSalesStatusManually({ sales_status: 'open_deal', sales_status_source: 'hubspot' }), false);
    assert.equal(canChangeSalesStatusManually({ sales_status: 'customer', sales_status_source: null }), false);
    assert.equal(canChangeSalesStatusManually({ sales_status: 'no_answer', sales_status_source: 'manual' }), true);
    assert.equal(canChangeSalesStatusManually({ sales_status: null, sales_status_source: null }), true);
  });

  it('el historial lo cuenta en palabras', () => {
    assert.equal(
      describeSalesStatusAudit({ from: 'no_answer', to: 'not_interested', reason: 'Sin presupuesto', source: 'manual' }),
      'De «No contesta» a «No le interesa» · Sin presupuesto',
    );
    assert.equal(describeSalesStatusAudit({ from: 'no_answer', to: null }), 'Se quitó «No contesta»');
  });
});

describe('Tus vistas', () => {
  const mine = [{ id: 'v1', name: 'Prioridad diciembre' }];

  it('nombre obligatorio, hasta 60 caracteres y único por persona', () => {
    assert.equal(normalizeAccountViewName('   ', mine).ok, false);
    assert.equal(normalizeAccountViewName('x'.repeat(61), mine).ok, false);
    assert.equal(normalizeAccountViewName('  prioridad   DICIEMBRE ', mine).ok, false);
    assert.deepEqual(normalizeAccountViewName('Prioridad diciembre', mine, 'v1'), { ok: true, name: 'Prioridad diciembre' });
    assert.deepEqual(normalizeAccountViewName('  Eventos   y ferias ', mine), { ok: true, name: 'Eventos y ferias' });
  });

  it('selección: ids válidos, sin repetir, hasta 200', () => {
    assert.deepEqual(cleanAccountIds([ID_A, ID_A, 'nope', ID_B]), [ID_A, ID_B]);
    assert.equal(cleanAccountIds([]), null);
    assert.equal(cleanAccountIds('x'), null);
  });

  it('menú: Negocio abierto y Cliente sólo aparecen cuando HubSpot ya puso alguna', () => {
    const empty = buildStatusMenu({});
    assert.deepEqual(
      empty.map((e) => e.status),
      ['in_conversation', 'meeting_scheduled', 'bad_timing', 'no_answer', 'not_interested'],
    );
    const withCustomers = buildStatusMenu({ customer: 15, no_answer: 21 });
    assert.equal(withCustomers.find((e) => e.status === 'customer')?.count, 15);
    assert.equal(withCustomers.find((e) => e.status === 'customer')?.fromHubSpot, true);
    assert.equal(ACCOUNT_SALES_STATUSES.length, 7);
  });
});

describe('El historial de estados no se pierde en silencio', () => {
  it('si falla el registro en account_audit, se informa', () => {
    const src = readFileSync(path.join(process.cwd(), 'src', 'modules', 'accounts', 'sales-status-actions.ts'), 'utf8');
    const fn = src.slice(src.indexOf('async function logSalesStatusAudit'));
    assert.match(fn, /const \{ error \} = await supabase\.from\('account_audit'\)\.insert\(/);
    assert.match(fn, /if \(error\) \{\s*console\.error\('\[logSalesStatusAudit\]/);
  });
});

describe('Migración 175', () => {
  const sql = readFileSync(
    path.join(process.cwd(), 'supabase/migrations/175_account_sales_status_and_views.sql'),
    'utf8',
  );

  it('una empresa, una vista por persona (V-3)', () => {
    assert.match(sql, /UNIQUE \(owner_id, account_id\)/);
  });

  it('las vistas personales sólo las toca el servidor', () => {
    assert.match(sql, /REVOKE ALL ON public\.account_views\s+FROM anon, authenticated/);
    assert.match(sql, /REVOKE ALL ON public\.account_view_items FROM anon, authenticated/);
  });

  it('Negocio abierto y Cliente sólo con origen HubSpot', () => {
    assert.match(sql, /sales_status IN \('open_deal', 'customer'\) AND sales_status_source IS NOT DISTINCT FROM 'hubspot'/);
  });

  it('🔴 con estado, el origen es obligatorio: un origen NULL no puede colarse por el CHECK', () => {
    // `source = 'manual'` con source NULL da NULL, y un CHECK que da NULL deja pasar la fila.
    const shape = sql.slice(sql.indexOf('ADD CONSTRAINT accounts_sales_status_shape_check'));
    const check = shape.slice(0, shape.indexOf(');'));
    assert.doesNotMatch(check, /sales_status_source = '/);
    assert.match(check, /sales_status_source IS NOT DISTINCT FROM 'manual'/);
  });

  it('el historial admite la acción nueva y no toca pipeline_status', () => {
    assert.match(sql, /'account_sales_status_changed'/);
    assert.doesNotMatch(sql, /pipeline_status\s*=/);
    assert.doesNotMatch(sql, /archived_at\s*=/);
  });

  it('eliminar una vista no toca la empresa (CASCADE sólo de la vista a sus filas)', () => {
    assert.match(sql, /view_id\s+uuid\s+NOT NULL REFERENCES public\.account_views\(id\) ON DELETE CASCADE/);
  });
});
