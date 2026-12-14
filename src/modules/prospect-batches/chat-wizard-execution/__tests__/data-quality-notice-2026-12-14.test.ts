import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWizardDataQualityNotice, buildWizardShortfallReasons } from '../wizard-shortfall-reasons';

test('sin cupo de Apollo se avisa aunque se haya llegado a la meta', () => {
  assert.match(buildWizardDataQualityNotice({ apolloNotStartedReason: 'quota_exhausted' }) ?? '', /Apollo no tenía cupo/);
  assert.equal(buildWizardDataQualityNotice({ apolloNotStartedReason: null }), null);
  assert.equal(buildWizardDataQualityNotice({ apolloNotStartedReason: 'no_time' }), null);
});

test('el motivo de meta incompleta nombra a Apollo', () => {
  const reasons = buildWizardShortfallReasons({
    targetReached: false, freeLayerFailed: false, tavilyFirstOutcome: null, apolloNotStartedReason: 'quota_exhausted',
    lushaSkipReason: null, lushaFailureCode: null, claudeSkipReason: null, claudeProviderFailure: null,
  } as Parameters<typeof buildWizardShortfallReasons>[0]);
  assert.match(reasons.map((r) => r.message).join(' '), /Apollo/);
});
