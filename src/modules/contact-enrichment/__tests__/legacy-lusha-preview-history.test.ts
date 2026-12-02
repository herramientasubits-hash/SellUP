/**
 * Agente 2A — «Buscar en Lusha» no se ofrece si el arranque lo va a rechazar por historial
 * (LEGACY-LUSHA-PREVIEW-HISTORY-1)
 *
 * Prueba en Prod del 02-12-2026: la ficha de un contacto aprobado ofreció «Buscar en
 * Lusha» (hasta 5 créditos), el operador confirmó y recibió «No fue posible completar la
 * operación». El arranque legacy rechazó con `incompatible_historical_run`: la última
 * corrida del candidato era un `full_waterfall` terminal (Apollo y Lusha ya intentados).
 * La vista previa no miraba el historial; el arranque sí. Ahora la vista previa recibe el
 * MISMO veredicto de historial y dice lo mismo que el arranque.
 *
 * Offline y puro.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildLegacyPhoneRevealAuthorizationPreview,
  classifyPhoneRevealWaterfallLegacyHistory,
  type PhoneRevealWaterfallHistoricalRun,
  type PhoneRevealWaterfallLegacyEvidence,
} from '../phone-reveal-waterfall-core';

/** Candidato aprobado, Apollo cerró sin teléfono, con identidad Lusha ya persistida. */
const EVIDENCE: PhoneRevealWaterfallLegacyEvidence = {
  candidateStatus: 'approved',
  matchedContactsId: 'contact-1',
  phoneRevealStatus: 'no_phone_found',
  phoneRevealProvider: 'apollo',
  phoneRevealCompletedAt: '2026-10-30T14:27:06.000Z',
  hasPhone: false,
  source: 'lusha',
  sourceContactId: 'lusha-contact-1',
  providerIdentities: [],
};

function preview(latestRun: PhoneRevealWaterfallHistoricalRun | null) {
  return buildLegacyPhoneRevealAuthorizationPreview(EVIDENCE, {
    identitySearchAuthorized: true,
    history: classifyPhoneRevealWaterfallLegacyHistory(latestRun),
  });
}

describe('vista previa legacy con historial', () => {
  it('sin historial la evidencia sola ya es elegible (control)', () => {
    assert.equal(buildLegacyPhoneRevealAuthorizationPreview(EVIDENCE).eligible, true);
    assert.equal(preview(null).eligible, true);
  });

  it('el caso de Prod: full_waterfall terminal ⇒ NO elegible, con el motivo del arranque', () => {
    const result = preview({
      status: 'exhausted',
      runMode: 'full_waterfall',
      lushaOutcome: 'no_phone_found',
      finalProvider: 'none',
    });
    assert.equal(result.eligible, false);
    assert.equal(result.reason, 'incompatible_historical_run');
  });

  it('corrida viva ⇒ NO elegible (active_run_exists)', () => {
    const result = preview({
      status: 'apollo_in_flight',
      runMode: 'full_waterfall',
      lushaOutcome: null,
      finalProvider: null,
    });
    assert.equal(result.reason, 'active_run_exists');
  });

  it('legacy terminal sin teléfono sigue siendo reautorizable', () => {
    const result = preview({
      status: 'exhausted',
      runMode: 'legacy_lusha_only',
      lushaOutcome: 'no_phone_found',
      finalProvider: 'none',
    });
    assert.equal(result.eligible, true);
  });

  it('si la evidencia ya no es elegible, manda su motivo y no el del historial', () => {
    const result = buildLegacyPhoneRevealAuthorizationPreview(
      { ...EVIDENCE, hasPhone: true },
      {
        history: classifyPhoneRevealWaterfallLegacyHistory({
          status: 'exhausted',
          runMode: 'full_waterfall',
          lushaOutcome: null,
          finalProvider: 'none',
        }),
      },
    );
    assert.equal(result.reason, 'existing_phone_present');
  });
});
