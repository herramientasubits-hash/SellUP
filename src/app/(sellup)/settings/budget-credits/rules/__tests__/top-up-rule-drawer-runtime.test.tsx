/** Panel «Agregar créditos este mes»: varias personas, cada una con su cantidad, y editar o quitar lo dado. */
import '../../../../../../components/settings/__tests__/jsdom-bootstrap';

import * as React from 'react';
import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { BudgetRuleRow } from '@/modules/budgets/rule-queries';
import type { CreditIncreaseRow } from '@/modules/budgets/credit-increase-actions';

type Call = { action: string; input: unknown };
let calls: Call[] = [];
let increases: CreditIncreaseRow[] = [];
const record = (action: string) => async (input: unknown) => {
  calls.push({ action, input });
  return { success: true };
};

mock.module('../../../../../../modules/budgets/approval-actions', { namedExports: { topUpBudgetRule: record('topUp') } });
mock.module('../../../../../../modules/budgets/credit-increase-actions', {
  namedExports: {
    getRuleCreditIncreases: async () => ({
      people: [
        { id: 'u-ana', name: 'Ana Pérez', email: 'ana@ubits.co' },
        { id: 'u-noe', name: 'Noé Sánchez', email: 'noe@ubits.co' },
      ],
      increases,
    }),
    grantCreditsToPeople: record('grant'),
    updateCreditIncrease: record('update'),
    removeCreditIncrease: record('remove'),
  },
});

let rtl: typeof import('@testing-library/react');
let TopUpRuleDrawer: (typeof import('../top-up-rule-drawer'))['TopUpRuleDrawer'];

before(async () => {
  rtl = await import('@testing-library/react');
  ({ TopUpRuleDrawer } = await import('../top-up-rule-drawer'));
});
beforeEach(() => {
  calls = [];
  increases = [];
});
afterEach(() => rtl.cleanup());

const RULE = {
  id: 'rule', scope_type: 'group', period_type: 'monthly', providerDisplayName: 'Apollo', scopeLabel: 'Chile',
} as BudgetRuleRow;

const open = () => rtl.render(React.createElement(TopUpRuleDrawer, { rule: RULE, onClose: () => {} }));
const type = (label: string, value: string) => {
  const input = rtl.screen.getByLabelText(label);
  rtl.fireEvent.change(input, { target: { value } });
  rtl.fireEvent.blur(input);
};

async function pick(...names: string[]) {
  await rtl.waitFor(() => assert.equal((rtl.screen.getByRole('combobox', { name: /Personas/ }) as HTMLButtonElement).disabled, false));
  rtl.fireEvent.click(rtl.screen.getByRole('combobox', { name: /Personas/ }));
  for (const name of names) rtl.fireEvent.click(await rtl.screen.findByRole('option', { name: new RegExp(name) }));
}

describe('TopUpRuleDrawer', () => {
  it('da la misma cantidad a varias personas y deja cambiar la de una', async () => {
    open();
    await pick('Ana', 'Noé');
    type('Créditos para cada persona*', '200');
    type('Créditos para Noé Sánchez', '50');
    rtl.fireEvent.click(rtl.screen.getByText('Agregar créditos', { selector: 'button' }));
    await rtl.waitFor(() => assert.equal(calls.length, 1));
    assert.deepEqual(calls[0], {
      action: 'grant',
      input: { ruleId: 'rule', note: '', entries: [{ userId: 'u-ana', credits: 200 }, { userId: 'u-noe', credits: 50 }] },
    });
  });

  it('pasar por el campo de alguien sin cambiarlo no le fija la cantidad', async () => {
    open();
    await pick('Ana', 'Noé');
    type('Créditos para cada persona*', '200');
    type('Créditos para Ana Pérez', '200');
    type('Créditos para cada persona*', '300');
    assert.equal((rtl.screen.getByLabelText('Créditos para Ana Pérez') as HTMLInputElement).value, '300');
  });

  it('edita un aumento ya dado', async () => {
    increases = [{ id: 'inc', beneficiaryName: 'Ana Pérez', credits: 100, note: null, createdByName: 'Admin', createdAt: '2026-12-16T15:00:00Z', fromRequest: false, isOwn: false }];
    open();
    rtl.fireEvent.click(await rtl.screen.findByLabelText('Editar el aumento de Ana Pérez'));
    type('Créditos del aumento*', '300');
    rtl.fireEvent.click(rtl.screen.getByText('Guardar cambio'));
    await rtl.waitFor(() => assert.deepEqual(calls[0], { action: 'update', input: { increaseId: 'inc', credits: 300, note: '' } }));
  });

  it('quita un aumento sólo después de confirmar', async () => {
    increases = [{ id: 'inc', beneficiaryName: 'Ana Pérez', credits: 100, note: null, createdByName: null, createdAt: '2026-12-16T15:00:00Z', fromRequest: false, isOwn: false }];
    open();
    rtl.fireEvent.click(await rtl.screen.findByLabelText('Quitar el aumento de Ana Pérez'));
    assert.equal(calls.length, 0);
    rtl.fireEvent.click(await rtl.screen.findByText('Quitar aumento'));
    await rtl.waitFor(() => assert.deepEqual(calls[0], { action: 'remove', input: 'inc' }));
  });
});
