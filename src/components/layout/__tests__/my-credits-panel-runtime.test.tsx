/** «Mis créditos» en el menú de SellUp: carga, estados y lo que ve la persona. */
import '../../settings/__tests__/jsdom-bootstrap';

import * as React from 'react';
import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MyCreditsResult, MyCreditsRow } from '../../../modules/my-credits/core';

let next: () => Promise<MyCreditsResult | null> = async () => null;
let calls = 0;

mock.module('next/navigation', { namedExports: { useRouter: () => ({ refresh() {}, push() {} }) } });
mock.module('../../../modules/access/role-preview-actions', {
  namedExports: {
    getRolePreviewOptions: async () => [],
    startRolePreview: async () => ({ ok: true }),
    stopRolePreview: async () => ({ ok: true }),
  },
});
mock.module('../../../modules/my-credits/actions', {
  namedExports: {
    getMyCreditUsage: async () => {
      calls += 1;
      return next();
    },
  },
});

let render: (typeof import('@testing-library/react'))['render'];
let screen: (typeof import('@testing-library/react'))['screen'];
let fireEvent: (typeof import('@testing-library/react'))['fireEvent'];
let cleanup: (typeof import('@testing-library/react'))['cleanup'];
let panel: typeof import('../my-credits-panel');

before(async () => {
  ({ render, screen, fireEvent, cleanup } = await import('@testing-library/react'));
  panel = await import('../my-credits-panel');
});
beforeEach(() => {
  panel.resetMyCreditsCache();
  calls = 0;
});
afterEach(() => cleanup());

function row(overrides: Partial<MyCreditsRow> = {}): MyCreditsRow {
  return {
    providerKey: 'lusha',
    displayName: 'Lusha',
    unit: 'credits',
    used: 38,
    limit: 100,
    percent: 38,
    tone: 'normal',
    shared: false,
    ownUsed: null,
    exhausted: false,
    onExceed: 'block',
    periodType: 'monthly',
    extras: null,
    account: null,
    ...overrides,
  };
}

function result(rows: MyCreditsRow[], partial = false): MyCreditsResult {
  return { periodStart: '2026-11-01T00:00:00.000Z', periodEnd: '2026-12-01T00:00:00.000Z', rows, partial };
}

describe('MyCreditsPanel', () => {
  it('muestra el mes, «usados de total» con su anillo y cuándo se renueva (hora de Colombia)', async () => {
    next = async () => result([row()]);
    render(<panel.MyCreditsPanel />);
    assert.ok(await screen.findByText('Mis créditos · noviembre'));
    assert.ok(screen.getByText('38 de 100'));
    assert.ok(screen.getByRole('img', { name: 'Lusha: 38 % usado' }));
    assert.ok(screen.getByText(/Se renueva el 30 de nov, 7:00/));
  });

  it('sin tope ni saldo de cuenta: «… este mes» (ya no «sin límite») y anillo vacío; USD con formato de la app', async () => {
    next = async () =>
      result([
        row({ providerKey: 'anthropic', displayName: 'Claude (Anthropic)', unit: 'usd', used: 0.03, limit: null, percent: null }),
        row({ providerKey: 'tavily', displayName: 'Tavily', unit: 'usd', used: 3.2, limit: 10, percent: 32 }),
      ]);
    render(<panel.MyCreditsPanel />);
    assert.ok(await screen.findByText('US$0,03 este mes'));
    assert.equal(screen.queryByText(/sin límite/), null);
    assert.ok(screen.getByRole('img', { name: 'Claude (Anthropic): sin tope propio' }));
    assert.ok(screen.getByText('US$3,20 de US$10,00'));
  });

  it('admin sin cupo propio: el anillo y «Cuenta: usados de total» vienen del proveedor; abajo lo suyo', async () => {
    next = async () =>
      result([
        row({ providerKey: 'apollo', displayName: 'Apollo.io', used: 63, limit: null, percent: null, account: { used: 3109, total: 10000 } }),
      ]);
    render(<panel.MyCreditsPanel />);
    assert.ok(await screen.findByText('Cuenta: 3.109 de 10.000'));
    assert.ok(screen.getByText('Quedan 6.891 · tú usaste 63 este mes'));
    assert.ok(screen.getByRole('img', { name: 'Apollo.io: 31 % usado' }));
  });

  it('Claude, Lusha y Tavily: gastado y queda de la cuenta de SellUp (USD para Claude) y lo propio del mes', async () => {
    next = async () =>
      result([
        row({ providerKey: 'lusha', displayName: 'Lusha', used: 15, limit: null, percent: null, account: { used: 56287, total: 61270, unit: 'credits', source: 'provider' } }),
        row({ providerKey: 'anthropic', displayName: 'Claude (Anthropic)', unit: 'usd', used: 3.54, limit: null, percent: null, account: { used: 108.99, total: 500, unit: 'usd', source: 'sellup' } }),
        row({ providerKey: 'tavily', displayName: 'Tavily Search', used: 2, limit: null, percent: null, account: { used: 91, total: 1000, unit: 'credits', source: 'sellup' } }),
      ]);
    render(<panel.MyCreditsPanel />);
    assert.ok(await screen.findByText('Cuenta: 56.287 de 61.270'));
    assert.ok(screen.getByText('Quedan 4.983 · tú usaste 15 este mes'));
    assert.ok(screen.getByRole('img', { name: 'Lusha: 92 % usado' }));
    assert.ok(screen.getByText('SellUp este mes: US$108,99 de US$500,00'));
    assert.ok(screen.getByText('Quedan US$391,01 · tú usaste US$3,54 este mes'));
    assert.ok(screen.getByRole('img', { name: 'Claude (Anthropic): 22 % usado' }));
    assert.ok(screen.getByText('SellUp este mes: 91 de 1.000'));
    assert.ok(screen.getByText('Quedan 909 · tú usaste 2 este mes'));
    assert.ok(screen.getByRole('img', { name: 'Tavily Search: 9 % usado' }));
    assert.equal(screen.queryByText(/sin límite/), null);
  });

  it('cupo compartido y extras del límite', async () => {
    next = async () =>
      result([row({ shared: true, ownUsed: 120, extras: { grantsForUser: 20, carriedIn: 30, topUps: 0 } })]);
    render(<panel.MyCreditsPanel />);
    assert.ok(await screen.findByText('Cupo de equipo · tú usaste 120 · Incluye 20 aprobados para ti, 30 del mes anterior'));
  });

  it('al límite: con aprobación la fila lleva a pedir más; con bloqueo remite al líder', async () => {
    next = async () =>
      result([
        row({ exhausted: true, tone: 'danger', percent: 100, used: 100, onExceed: 'require_approval' }),
        row({ providerKey: 'apollo', displayName: 'Apollo', exhausted: true, tone: 'danger', percent: 100, used: 100 }),
      ]);
    render(<panel.MyCreditsPanel />);
    const link = await screen.findByRole('link', { name: /Pedir más créditos/ });
    assert.equal(link.getAttribute('href'), '/credit-approvals');
    assert.ok(screen.getByText('Sin créditos este mes, habla con tu líder'));
  });

  it('sin filas: lo dice', async () => {
    next = async () => result([]);
    render(<panel.MyCreditsPanel />);
    assert.ok(await screen.findByText('Este mes aún no has usado créditos.'));
  });

  it('error: mensaje y «Reintentar» vuelve a consultar', async () => {
    next = async () => {
      throw new Error('boom');
    };
    render(<panel.MyCreditsPanel />);
    const retry = await screen.findByRole('button', { name: 'Reintentar' });
    assert.ok(screen.getByText('No pudimos cargar tus créditos.'));
    next = async () => result([row()]);
    fireEvent.click(retry);
    assert.ok(await screen.findByText('38 de 100'));
    assert.equal(calls, 2);
  });

  it('mientras carga: esqueleto con forma de filas (anillo + líneas)', async () => {
    let release: (v: MyCreditsResult) => void = () => {};
    next = () => new Promise((resolve) => (release = resolve));
    render(<panel.MyCreditsPanel />);
    const skeleton = screen.getByRole('list', { name: 'Cargando tus créditos' });
    assert.equal(skeleton.getAttribute('aria-busy'), 'true');
    assert.equal(skeleton.querySelectorAll('li').length, 3);
    // Visible dentro del menú también en oscuro (--popover = --muted ahí).
    for (const bone of skeleton.querySelectorAll('[data-slot="skeleton"]')) {
      assert.match(bone.className, /bg-foreground\/10/);
    }
    release(result([row()]));
    assert.ok(await screen.findByText('38 de 100'));
    assert.equal(screen.queryByRole('list', { name: 'Cargando tus créditos' }), null);
  });

  it('precarga al pasar por la marca: el panel reutiliza esa misma consulta', async () => {
    next = async () => result([row()]);
    panel.prefetchMyCredits();
    panel.prefetchMyCredits();
    render(<panel.MyCreditsPanel />);
    assert.ok(await screen.findByText('38 de 100'));
    assert.equal(calls, 1);
  });

  it('caché de 60 s: volver a abrir no consulta de nuevo', async () => {
    next = async () => result([row()]);
    const first = render(<panel.MyCreditsPanel />);
    await screen.findByText('38 de 100');
    first.unmount();
    render(<panel.MyCreditsPanel />);
    assert.ok(screen.getByText('38 de 100'));
    assert.equal(calls, 1);
  });
});

describe('«Mis créditos» vive en el menú de SellUp, no en el del avatar', () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');
  it('el menú de la marca lo monta primero; el de la cuenta ya no', () => {
    const sidebar = read('src/components/layout/app-sidebar.tsx');
    assert.match(sidebar, /extra=\{\s*<>\s*<MyCreditsPanel \/>/);
    assert.match(sidebar, /onPointerEnter: prefetchMyCredits, onFocus: prefetchMyCredits/);
    assert.doesNotMatch(read('src/components/layout/app-header.tsx'), /MyCreditsPanel|creditsSlot/);
    assert.doesNotMatch(read('src/components/layout/account-menu.tsx'), /creditsSlot/);
  });
});
