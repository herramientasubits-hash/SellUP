/**
 * El cupo de Apollo y Lusha sale de su saldo real (dueña 16-12): el caso que lo
 * originó es un cupo manual de 500 agotado con ~5.000 créditos en la cuenta.
 */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  evaluateLiveBalanceAlert,
  isLastKnownUsable,
  liveBalanceAlertMessage,
  liveBalanceAlertTitle,
  resolveAvailableFromReading,
} from '../live-balance-core';
import { readProviderBalance, resetLiveBalanceFailures, type LiveBalanceDeps } from '../live-balance.server';

const NOW = new Date('2026-12-16T15:00:00Z');
const entry = (over: Record<string, unknown> = {}) => ({
  providerKey: 'apollo',
  creditsRemainingExternal: 9071,
  quotaSyncedAt: '2026-11-10T16:45:55Z',
  billingPeriodEnd: '2027-10-13',
  ...over,
});

function deps(over: Partial<LiveBalanceDeps> = {}) {
  const calls = { fetch: 0, saved: [] as unknown[] };
  const value: LiveBalanceDeps = {
    now: () => NOW,
    fetchLive: async () => {
      calls.fetch += 1;
      return { remaining: 5300, total: 10_000, billingPeriodEnd: '2027-10-13' };
    },
    save: async (_key, reading) => {
      calls.saved.push(reading);
    },
    ...over,
  };
  return { value, calls };
}

describe('readProviderBalance', () => {
  beforeEach(() => resetLiveBalanceFailures());

  it('🔴 con un saldo guardado viejo, pregunta al proveedor y lo guarda', async () => {
    const d = deps();
    const reading = await readProviderBalance(entry(), d.value);
    assert.deepEqual(reading, { remaining: 5300, total: 10_000, readAt: NOW.toISOString(), source: 'live' });
    assert.equal(d.calls.saved.length, 1);
  });

  it('con un saldo de hace menos de 10 minutos no vuelve a preguntar', async () => {
    const d = deps();
    const reading = await readProviderBalance(entry({ quotaSyncedAt: '2026-12-16T14:55:00Z', creditsRemainingExternal: 5200 }), d.value);
    assert.equal(reading?.remaining, 5200);
    assert.equal(reading?.source, 'live');
    assert.equal(d.calls.fetch, 0);
  });

  it('si se pide fresco, pregunta aunque haya uno reciente', async () => {
    const d = deps();
    await readProviderBalance(entry({ quotaSyncedAt: '2026-12-16T14:55:00Z' }), d.value, { forceFresh: true });
    assert.equal(d.calls.fetch, 1);
  });

  it('si el proveedor falla usa el último saldo conocido, y no insiste enseguida', async () => {
    let attempts = 0;
    const d = deps({ fetchLive: async () => { attempts += 1; return null; } });
    const first = await readProviderBalance(entry(), d.value);
    assert.deepEqual(first, { remaining: 9071, total: null, readAt: '2026-11-10T16:45:55Z', source: 'last_known' });
    await readProviderBalance(entry(), d.value);
    assert.equal(attempts, 1);
  });

  it('una excepción del proveedor o del guardado no tumba el control', async () => {
    const failing = deps({ fetchLive: async () => { throw new Error('red'); } });
    assert.equal((await readProviderBalance(entry(), failing.value))?.source, 'last_known');
    resetLiveBalanceFailures();
    const unsaved = deps({ save: async () => { throw new Error('bd'); } });
    assert.equal((await readProviderBalance(entry(), unsaved.value))?.remaining, 5300);
  });

  it('sin lectura ni último saldo utilizable: null (manda la cuota configurada)', async () => {
    const d = deps({ fetchLive: async () => null });
    assert.equal(await readProviderBalance(entry({ creditsRemainingExternal: null, quotaSyncedAt: null }), d.value), null);
    resetLiveBalanceFailures();
    // El ciclo se renovó después de esa lectura: ya no dice nada del saldo de hoy.
    assert.equal(await readProviderBalance(entry({ billingPeriodEnd: '2026-11-25' }), d.value), null);
  });

  it('otros proveedores siguen con la cuota configurada', async () => {
    const d = deps();
    assert.equal(await readProviderBalance(entry({ providerKey: 'tavily' }), d.value), null);
    assert.equal(d.calls.fetch, 0);
  });
});

describe('resolveAvailableFromReading', () => {
  it('descuenta lo gastado desde la lectura y lo reservado en curso', () => {
    assert.equal(resolveAvailableFromReading({ remaining: 9071, spentSince: 3603, reserved: 8 }), 5460);
    assert.equal(resolveAvailableFromReading({ remaining: 5, spentSince: 9, reserved: 0 }), -4);
  });
});

describe('isLastKnownUsable', () => {
  it('vale hasta el fin del ciclo en que se leyó', () => {
    assert.equal(isLastKnownUsable({ readAt: '2026-11-10T00:00:00Z', billingPeriodEnd: '2027-10-13' }, NOW), true);
    assert.equal(isLastKnownUsable({ readAt: '2026-09-24T00:00:00Z', billingPeriodEnd: '2026-11-25' }, NOW), false);
    assert.equal(isLastKnownUsable({ readAt: '2026-12-01T00:00:00Z', billingPeriodEnd: '2026-11-25' }, NOW), true);
    assert.equal(isLastKnownUsable({ readAt: '2026-12-01T00:00:00Z', billingPeriodEnd: null }, NOW), true);
  });
});

describe('aviso de saldo bajo', () => {
  const base = { proveedor: 'Apollo', total: 10_000, spentLast14Days: 1400, billingPeriodEnd: '2027-10-13' };

  it('avisa al 20 % y al 10 %, no antes', () => {
    assert.equal(evaluateLiveBalanceAlert({ ...base, remaining: 2001 }, NOW), null);
    assert.equal(evaluateLiveBalanceAlert({ ...base, remaining: 2000 }, NOW)?.umbral, 20);
    assert.equal(evaluateLiveBalanceAlert({ ...base, remaining: 1000 }, NOW)?.umbral, 10);
    assert.equal(evaluateLiveBalanceAlert({ ...base, remaining: 0 }, NOW)?.umbral, 10);
  });

  it('dice cuánto queda, cuándo se agota y cuándo renueva', () => {
    const alert = evaluateLiveBalanceAlert({ ...base, remaining: 2000 }, NOW)!;
    assert.equal(alert.agotamiento, '2027-01-05');
    assert.equal(liveBalanceAlertTitle(alert), 'A Apollo le queda menos del 20 % de sus créditos');
    const text = liveBalanceAlertMessage(alert);
    assert.match(text, /Quedan 2\.000 de 10\.000 créditos \(20 %\)/);
    assert.match(text, /se agotan cerca del 5 de enero de 2027/);
    assert.match(text, /renueva el 13 de octubre de 2027/);
  });

  it('no proyecta un agotamiento posterior a la renovación ni sin gasto, ni avisa sin total', () => {
    assert.equal(evaluateLiveBalanceAlert({ ...base, remaining: 2000, spentLast14Days: 0 }, NOW)?.agotamiento, null);
    assert.equal(evaluateLiveBalanceAlert({ ...base, remaining: 2000, billingPeriodEnd: '2026-12-20' }, NOW)?.agotamiento, null);
    assert.equal(evaluateLiveBalanceAlert({ ...base, remaining: 2000, total: null }, NOW), null);
  });
});

describe('cableado', () => {
  const read = (p: string) => readFileSync(p, 'utf8');

  it('🔴 el control de cupo y el panel usan el mismo cálculo', () => {
    const src = read('src/modules/budgets/budget-resolution.ts');
    const gate = src.slice(src.indexOf('export async function checkProviderQuotaAvailable'), src.indexOf('export async function checkConfiguredProviderLimit'));
    const panel = src.slice(src.indexOf('export async function getAdminBudgetSummary'));
    assert.match(gate, /resolveLiveAvailability\(/);
    assert.match(panel, /resolveLiveAvailability\(/);
  });

  it('el guardado sólo toca el saldo leído: nunca la cuota ni las reglas', () => {
    const src = read('src/modules/budgets/live-balance.server.ts');
    assert.doesNotMatch(src, /monthly_credits_allowance|quota_override_manual|budget_rules|budget_credits/);
    assert.match(src, /remainingScope !== 'user_cap'/);
  });

  it('la búsqueda extendida distingue cupo, límite y error', () => {
    const src = read('src/modules/contact-enrichment/apollo-extended-search.server.ts');
    assert.match(src, /configuredLimitMessage\('apollo', decision\)/);
    assert.match(src, /errorCode: 'budget_check_failed'/);
  });
});
