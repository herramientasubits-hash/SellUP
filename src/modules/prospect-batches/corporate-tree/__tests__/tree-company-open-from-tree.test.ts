/**
 * Propuesta 09-12 — «Clic en una empresa del árbol abre su ficha» (Parte A).
 *
 * Reglas puras (qué abre cada fila y cuándo la etiqueta ofrece «Aprobar») y comprobaciones
 * estáticas de que ver no afloja las reglas de actuar: el servidor sólo entrega la ficha si la
 * empresa está en un árbol que la persona puede ver, y la ficha de quien no decide sale en
 * solo lectura.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  canOfferApproveFromTreeLabel,
  resolveTreeRowOpenTarget,
  treeBackLabel,
  treeReadOnlyNotice,
  treeRowAccountId,
} from '../tree-company-view';
import {
  buildCorporateTreeViews,
  type CorporateTreeRelationshipRecord,
} from '../corporate-tree-associations';
import { groupBatchCandidatesByTreeRelation, type CorporateTreeBatchCandidateInput } from '../corporate-tree-batch-groups';

const read = (rel: string) => readFileSync(rel, 'utf8');

describe('qué abre el nombre de una fila del árbol', () => {
  it('una ficha de «Por revisar» abre esa ficha, en cualquier estado', () => {
    for (const status of ['needs_review', 'discarded', 'approved', 'validated', null]) {
      assert.deepEqual(resolveTreeRowOpenTarget({ name: 'A', candidateId: 'c1', status }), {
        kind: 'candidate',
        candidateId: 'c1',
      });
    }
  });

  it('la que ya es cuenta abre su ficha de cuenta', () => {
    assert.deepEqual(resolveTreeRowOpenTarget({ name: 'A', candidateId: 'c1', accountId: 'a1', status: 'converted_to_account' }), {
      kind: 'account',
      accountId: 'a1',
    });
  });

  it('«· esta empresa» y la que no tiene ficha no abren nada', () => {
    assert.equal(resolveTreeRowOpenTarget({ name: 'A', candidateId: 'c1', status: 'needs_review', isSelf: true }), null);
    assert.equal(resolveTreeRowOpenTarget({ name: 'A', candidateId: null, status: null }), null);
  });
});

describe('la etiqueta «Por revisar»', () => {
  it('sólo se ofrece con ficha por revisar, sin cuenta y que no sea «esta empresa»', () => {
    assert.equal(canOfferApproveFromTreeLabel({ name: 'A', candidateId: 'c1', status: 'needs_review' }), true);
    assert.equal(canOfferApproveFromTreeLabel({ name: 'A', candidateId: 'c1', status: 'discarded' }), false);
    assert.equal(canOfferApproveFromTreeLabel({ name: 'A', candidateId: 'c1', status: 'needs_review', accountId: 'a1' }), false);
    assert.equal(canOfferApproveFromTreeLabel({ name: 'A', candidateId: 'c1', status: 'needs_review', isSelf: true }), false);
    assert.equal(canOfferApproveFromTreeLabel({ name: 'A', candidateId: null, status: null }), false);
  });
});

describe('la cuenta de una empresa del árbol', () => {
  it('la convertida o la duplicada de una cuenta; las demás no', () => {
    assert.equal(treeRowAccountId({ status: 'converted_to_account', converted_account_id: 'a1' }), 'a1');
    assert.equal(treeRowAccountId({ status: 'duplicate', matched_account_id: 'a2' }), 'a2');
    assert.equal(treeRowAccountId({ status: 'needs_review', matched_account_id: 'a2' }), null);
    assert.equal(treeRowAccountId({ status: 'needs_review' }), null);
  });

  it('la pestaña «Árbol» y la tarjeta del lote la llevan en cada fila', () => {
    const record: CorporateTreeRelationshipRecord = {
      batch_id: 'b1',
      root_name: 'Smart Fit',
      root_candidate_id: null,
      root_account_id: null,
      related_candidate_id: 'c1',
      related_name: 'Smart Fit Perú',
      related_country_code: 'PE',
      relation_type: 'other_country',
      relation_detail: null,
      evidence_url: null,
      matched_hubspot_company_id: null,
      created_at: '2026-12-09T00:00:00Z',
    };
    const [view] = buildCorporateTreeViews([record], 'x', new Map([['c1', 'converted_to_account']]), new Map(), new Map([['c1', 'a1']]));
    assert.equal(view.groups[0].items[0].accountId, 'a1');

    const candidate: CorporateTreeBatchCandidateInput = {
      id: 'c1',
      name: 'Smart Fit Perú',
      country_code: 'PE',
      status: 'converted_to_account',
      matched_hubspot_company_id: null,
      metadata: { corporate_tree: { relation: 'other_country' } },
      converted_account_id: 'a1',
    };
    const [group] = groupBatchCandidatesByTreeRelation([candidate]);
    assert.equal(group.items[0].accountId, 'a1');
    assert.equal(group.items[0].status, 'converted_to_account');
  });
});

describe('textos', () => {
  it('aviso de solo lectura y «Volver»', () => {
    assert.equal(treeReadOnlyNotice('Ana'), 'La trabaja Ana. Puedes verla, pero las decisiones son de su responsable.');
    assert.equal(treeReadOnlyNotice(null), 'La trabaja su responsable. Puedes verla, pero las decisiones son de su responsable.');
    assert.equal(treeBackLabel('Smart Fit'), 'Volver a Smart Fit');
  });
});

describe('ver no da permiso de actuar (servidor)', () => {
  const action = read('src/modules/prospect-batches/corporate-tree/tree-company-view-actions.ts');
  const route = read('src/app/api/prospect-batches/corporate-tree-runs/associations/route.ts');
  const provider = read('src/components/prospect-batches/corporate-tree/tree-company-nav-provider.tsx');
  const sheet = read('src/components/prospect-batches/candidate-detail-sheet.tsx');

  it('la lectura exige usuario activo, árbol visible y que la empresa sea de ese árbol', () => {
    assert.match(action, /^'use server';/);
    assert.match(action, /await requireActiveUser\(\)/);
    const visible = action.indexOf('isTreeBatchVisible(treeBatchId)');
    const readAt = action.indexOf(".from('prospect_candidates')");
    assert.ok(visible > 0 && readAt > visible, 'comprueba el árbol antes de leer la ficha');
    assert.match(action, /isCandidateInTree\(treeBatchId, candidateId\)/);
    assert.match(action, /isAccountInTree\(treeBatchId, accountId\)/);
  });

  it('reutiliza las reglas de decidir y actuar de hoy', () => {
    assert.match(action, /canReviewCandidateId\(candidateId\)/);
    assert.match(action, /canActOnCandidate\(candidateId\)/);
    assert.match(action, /canActOnAccount\(accountId\)/);
    // No escribe nada.
    assert.doesNotMatch(action, /\.(insert|update|upsert|delete)\(/);
  });

  it('propuesta 15-12 (regla final): la pestaña «Árbol» de cualquier empresa la lee cualquier usuario activo', () => {
    // Sigue exigiendo usuario activo; fuera de su alcance se lee con el cliente de servicio.
    assert.match(route, /access_status', 'active'/);
    assert.match(route, /const reader: Reader = inScope \? supabase : \(createSupabaseAdminClient\(\)/);
    assert.doesNotMatch(route, /error: 'forbidden'/);
    // Leer no escribe nada.
    assert.doesNotMatch(route, /\.(insert|update|upsert|delete)\(/);
  });

  it('quien no decide la ve en solo lectura: sin acciones en el pie', () => {
    assert.match(provider, /readOnly=\{!view\.canDecide\}/);
    assert.match(sheet, /readOnly \? \(/);
    assert.match(sheet, /treeReadOnlyNotice\(ownerName\)/);
  });

  it('la etiqueta «Por revisar» no abre nada si no puede decidir, y nunca aprueba sola', () => {
    assert.match(provider, /request\.intent === 'approve' && view\.kind === 'candidate' && !view\.canDecide/);
    assert.match(provider, /initialApproveIntent=\{entry\.approveIntent && view\.canDecide\}/);
  });
});
