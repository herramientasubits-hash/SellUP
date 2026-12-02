/**
 * Agente 2A — Dólares de la búsqueda por LinkedIn o correo (LINKEDIN-SEARCH-USD-1)
 *
 * Hasta este hito el logger escribía `estimated_cost_usd: null` en TODA fila, y
 * «Consumo de IA» la mostraba como «costo desconocido». Ahora:
 *   · Apollo `person_match` y Lusha `lusha_contact_enrich` ⇒ créditos × tarifa activa;
 *   · Lusha `lusha_contact_search` ⇒ SIEMPRE null (contrato 17B.4X.4A: sin precio autorizado);
 *   · créditos o tarifa desconocidos ⇒ null, nunca un 0 inventado.
 *
 * Offline: la tarifa se inyecta.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { estimateLinkedinSearchUsageCostUsd } from '../linkedin-contact-search-cost';
import type { LinkedinProviderUsage } from '../linkedin-contact-search-core';

const RATES: Record<string, number> = { apollo: 0.00867168, lusha: 0.06821193 };

function usage(partial: Partial<LinkedinProviderUsage>): LinkedinProviderUsage {
  return {
    provider_key: 'apollo',
    operation_key: 'person_match',
    credits_used: 1,
    status: 'success',
    results_returned: 1,
    ...partial,
  };
}

async function usd(entry: LinkedinProviderUsage, rates: Record<string, number> = RATES) {
  const calls: string[] = [];
  const value = await estimateLinkedinSearchUsageCostUsd(entry, async (provider, operation) => {
    calls.push(`${provider}/${operation}`);
    return rates[provider] ?? null;
  });
  return { value, calls };
}

describe('dólares de la búsqueda por LinkedIn o correo', () => {
  it('Apollo person_match: créditos × tarifa de Apollo', async () => {
    const { value, calls } = await usd(usage({ credits_used: 1 }));
    assert.equal(value, 0.00867168);
    assert.deepEqual(calls, ['apollo/credit']);
  });

  it('Lusha enrich: créditos × tarifa de Lusha', async () => {
    const { value } = await usd(
      usage({ provider_key: 'lusha', operation_key: 'lusha_contact_enrich', credits_used: 2 }),
    );
    assert.equal(value, 2 * 0.06821193);
  });

  it('Lusha contact search queda SIEMPRE sin precio (17B.4X.4A) y ni siquiera lee la tarifa', async () => {
    const { value, calls } = await usd(
      usage({ provider_key: 'lusha', operation_key: 'lusha_contact_search', credits_used: 1 }),
    );
    assert.equal(value, null);
    assert.deepEqual(calls, []);
  });

  it('créditos desconocidos ⇒ null; 0 créditos ⇒ US$0', async () => {
    assert.equal((await usd(usage({ credits_used: null }))).value, null);
    assert.equal((await usd(usage({ credits_used: 0 }))).value, 0);
  });

  it('sin tarifa activa ⇒ null, nunca 0', async () => {
    assert.equal((await usd(usage({ credits_used: 1 }), {})).value, null);
  });
});
