/**
 * Agente 2A — Cobro real del teléfono de Apollo (APOLLO-PHONE-CREDITS-TOP-LEVEL-1)
 *
 * Prueba en Prod del 02-12-2026: dos reveals de Apollo terminaron `revealed` y las
 * dos filas de `provider_usage_logs` quedaron con `credits_used = NULL`. Igual que
 * las 645 filas de `person_phone_reveal` de los 60 días anteriores.
 *
 * La causa: la documentación de Apollo («Retrieve mobile phone numbers»,
 * «Webhook Response») pone `credits_consumed` SOLO en la raíz del webhook, junto a
 * `people[]`. SellUp lo buscaba únicamente dentro de cada `phone_numbers[j]`,
 * donde Apollo nunca lo manda.
 *
 * Offline: sin red, sin Supabase, sin créditos. Números sintéticos 555.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildApolloPhoneCollectionCapture,
  readApolloTopLevelCredits,
  type ApolloPhoneCaptureSourceContext,
} from '../apollo-phone-collection-capture';
import type { ApolloPhoneRevealWebhookPayload } from '../phone-reveal-webhook-core';

const CONTEXT: ApolloPhoneCaptureSourceContext = {
  phase: 'webhook',
  waterfallRunId: null,
  reservationId: null,
  providerUsageLogId: null,
  observedAt: '2026-12-02T15:00:00.000Z',
};

function credits(payload: ApolloPhoneRevealWebhookPayload | null): number | null {
  return buildApolloPhoneCollectionCapture({ payload, context: CONTEXT }).credits;
}

describe('cobro de Apollo en la raíz del webhook', () => {
  it('la forma documentada por Apollo (cobro en la raíz, teléfonos sin cobro) registra 8', () => {
    const payload: ApolloPhoneRevealWebhookPayload = {
      status: 'success',
      credits_consumed: 8,
      people: [
        {
          id: 'person-1',
          phone_numbers: [
            { sanitized_number: '+15550000001', type_cd: 'mobile', status_cd: 'valid_number' },
            { sanitized_number: '+15550000002', type_cd: 'work_direct', status_cd: 'valid_number' },
          ],
        },
      ],
    };
    assert.equal(credits(payload), 8);
  });

  it('sin teléfono, un cobro de 0 en la raíz se registra como 0 y no como desconocido', () => {
    assert.equal(credits({ status: 'success', credits_consumed: 0, people: [{ id: 'p' }] }), 0);
  });

  it('si vienen los dos, manda el total de la raíz: es el cobro de la operación', () => {
    const payload: ApolloPhoneRevealWebhookPayload = {
      credits_consumed: 8,
      phone_numbers: [{ sanitized_number: '+15550000001', type_cd: 'mobile', credits_consumed: 4 }],
    };
    assert.equal(credits(payload), 8);
  });

  it('sin cobro en la raíz se mantiene la suma por teléfono de antes', () => {
    const payload: ApolloPhoneRevealWebhookPayload = {
      phone_numbers: [{ sanitized_number: '+15550000001', type_cd: 'mobile', credits_consumed: 4 }],
    };
    assert.equal(credits(payload), 4);
  });

  it('sin cobro en ningún lado sigue siendo null: la ausencia de dato no es cero', () => {
    assert.equal(credits({ people: [{ phone_numbers: [{ sanitized_number: '+15550000001' }] }] }), null);
    assert.equal(credits(null), null);
  });

  it('un cobro en la raíz que no es un número válido se ignora', () => {
    for (const bad of ['8', -1, Number.NaN, Number.POSITIVE_INFINITY, null] as unknown[]) {
      const payload = { credits_consumed: bad } as ApolloPhoneRevealWebhookPayload;
      assert.equal(readApolloTopLevelCredits(payload), null, String(bad));
    }
  });
});
