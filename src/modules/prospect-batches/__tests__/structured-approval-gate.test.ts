/**
 * Fuente pública sin «Marcar revisado» (dueña 04-12): quien aprueba ES la revisión.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  STRUCTURED_APPROVAL_BLOCK_MESSAGES as MSG,
  friendlyApprovalBlockMessage,
  structuredApprovalBlock,
} from '../structured-approval-gate';

describe('structuredApprovalBlock', () => {
  it('una candidata de fuente pública pendiente se aprueba sin «Marcar revisado»', () => {
    assert.equal(structuredApprovalBlock('needs_manual_review', []), null);
    assert.equal(structuredApprovalBlock('needs_manual_review', ['no_tax_id', 'size_unknown']), null);
    assert.equal(structuredApprovalBlock('ready_for_approval', null), null);
  });

  it('las no estructuradas no se tocan', () => {
    assert.equal(structuredApprovalBlock(null, ['liquidation_signal']), null);
    assert.equal(structuredApprovalBlock(undefined, null), null);
  });

  it('liquidación e inactividad siguen frenando', () => {
    assert.equal(structuredApprovalBlock('needs_manual_review', ['liquidation_signal']), MSG.liquidation);
    assert.equal(structuredApprovalBlock('needs_manual_review', ['inactive_company']), MSG.inactive);
  });

  it('una revisión cerrada no se aprueba', () => {
    for (const status of ['rejected', 'blocked_duplicate', 'blocked_customer']) {
      assert.equal(structuredApprovalBlock(status, []), MSG.closed);
    }
  });
});

describe('friendlyApprovalBlockMessage', () => {
  it('sólo deja pasar mensajes conocidos', () => {
    assert.equal(friendlyApprovalBlockMessage(MSG.liquidation, {}), MSG.liquidation);
    assert.equal(friendlyApprovalBlockMessage('Duplicado exacto', { exact_duplicate: 'Duplicado exacto' }), 'Duplicado exacto');
    assert.equal(friendlyApprovalBlockMessage('duplicate key value violates unique constraint', {}), null);
    assert.equal(friendlyApprovalBlockMessage(undefined, {}), null);
  });
});

describe('ya no se exige «Marcar revisado»', () => {
  const ACTIONS = readFileSync(join(process.cwd(), 'src/modules/prospect-batches/actions.ts'), 'utf8');
  const ROW = readFileSync(join(process.cwd(), 'src/components/prospect-batches/candidate-row-actions.tsx'), 'utf8');

  it('ninguna aprobación pide marcarla como lista', () => {
    assert.doesNotMatch(ACTIONS, /Primero debe marcarse como listo para aprobación/);
    assert.equal((ACTIONS.match(/structuredApprovalBlock\(/g) ?? []).length, 2);
  });

  it('el menú ya no ofrece «Marcar revisado»', () => {
    assert.doesNotMatch(ROW, /Marcar revisado<|markCandidateReadyForApprovalAction/);
    assert.match(ROW, /structuredApprovalBlock\(/);
  });
});
