/**
 * AGENT3-WRITER-ROBUST-1 — el panel del Agente 3 mientras trabaja: la espera ocupa
 * TODO el panel (como en el Agente 1), sin la conversación ni los pasos arriba.
 * Pedido de la dueña tras la corrida de Grupo Ciisa (18-10).
 */
import '../../chat/__tests__/jsdom-setup';

import * as React from 'react';
import { describe, it, before, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

mock.module('@/modules/speech/actions', {
  namedExports: {
    getFirstCallProgress: async () => 'reading_news',
    getFirstContactRunsLive: async () => ({}),
    // El servidor tarda: «Abrir» no lo espera.
    getFirstContactLaunchData: () => new Promise(() => {}),
  },
});
const pushed: string[] = [];
mock.module('next/navigation', {
  namedExports: { useRouter: () => ({ push: (href: string) => pushed.push(href), refresh: () => {}, replace: () => {} }) },
});

let rtl: typeof import('@testing-library/react');
let FirstContactAgentPanel: (typeof import('../first-contact-agent-panel'))['FirstContactAgentPanel'];
const realFetch = globalThis.fetch;

before(async () => {
  rtl = await import('@testing-library/react');
  ({ FirstContactAgentPanel } = await import('../first-contact-agent-panel'));
});

afterEach(async () => {
  rtl.cleanup();
  globalThis.fetch = realFetch;
  // Cada prueba con un registro de preparaciones limpio (vive fuera del panel).
  window.localStorage.clear();
  const { resetFirstContactRunsStoreForTests } = await import('@/modules/speech/first-contact-runs-client');
  resetFirstContactRunsStoreForTests(null);
});

const CONTACTS = [{ id: '11111111-1111-4111-8111-111111111111', name: 'Emily Cerdas', title: 'Head of Human Resources' }];

function clickButton(name: string | RegExp) {
  rtl.fireEvent.click(rtl.screen.getByRole('button', { name }));
}

describe('Agente 3 · panel mientras trabaja', () => {
  it('la espera ocupa todo el panel: sin la conversación ni los pasos', async () => {
    // La API no responde todavía: el panel queda trabajando.
    globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
    rtl.render(
      React.createElement(FirstContactAgentPanel, {
        open: true,
        onOpenChange: () => {},
        accountId: '7d2b8c5e-1f3a-4b6c-9d8e-0a1b2c3d4e5f',
        accountName: 'Grupo Ciisa',
        contacts: CONTACTS,
        hasFreshBrief: false,
      }),
    );
    // Decisores → Canales → Objetivo → Enfoque → Productos → Resumen.
    for (let i = 0; i < 5; i += 1) clickButton('Continuar');
    assert.ok(rtl.screen.getByText(/Primero investigo la empresa/));
    clickButton(/^Preparar\s*Con lo que elegiste/);

    const running = await rtl.screen.findByTestId('first-contact-running');
    assert.ok(running);
    assert.equal(rtl.screen.queryByTestId('first-contact-agent'), null, 'la conversación no se ve mientras trabaja');
    assert.equal(rtl.screen.queryByText(/Primero investigo la empresa/), null);
    assert.equal(rtl.screen.queryByRole('list', { name: /Pasos del primer contacto/ }), null);
    assert.ok(rtl.within(running).getByText(/Puedes minimizar o cerrar este panel/));
    // Se puede minimizar: sigue en el Centro de procesos.
    assert.ok(rtl.screen.getByTestId('chat-panel-minimize'));
  });

  it('cerrar mientras trabaja es como minimizar: abre el Centro de procesos (dueña 19-10)', async () => {
    globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
    const closed: boolean[] = [];
    let centerOpened = 0;
    const { AGENT_RUNS_PROCESS_CENTER_OPEN_EVENT } = await import('@/components/prospect-batches/agent-runs-tray/agent-runs-tray');
    const onCenter = () => (centerOpened += 1);
    window.addEventListener(AGENT_RUNS_PROCESS_CENTER_OPEN_EVENT, onCenter);
    try {
      rtl.render(
        React.createElement(FirstContactAgentPanel, {
          open: true,
          onOpenChange: (open: boolean) => closed.push(open),
          accountId: '7d2b8c5e-1f3a-4b6c-9d8e-0a1b2c3d4e5f',
          accountName: 'Grupo Ciisa',
          contacts: CONTACTS,
          hasFreshBrief: false,
        }),
      );
      for (let i = 0; i < 5; i += 1) clickButton('Continuar');
      clickButton(/^Preparar\s*Con lo que elegiste/);
      await rtl.screen.findByTestId('first-contact-running');
      rtl.fireEvent.click(rtl.screen.getByRole('button', { name: /Cerrar/ }));
      assert.deepEqual(closed, [false]);
      assert.equal(centerOpened, 1);
    } finally {
      window.removeEventListener(AGENT_RUNS_PROCESS_CENTER_OPEN_EVENT, onCenter);
    }
  });

  it('si se pierde la respuesta (recarga, red), no muestra error: sigue esperando y toma el final del registro', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    rtl.render(
      React.createElement(FirstContactAgentPanel, {
        open: true,
        onOpenChange: () => {},
        accountId: '7d2b8c5e-1f3a-4b6c-9d8e-0a1b2c3d4e5f',
        accountName: 'Grupo Ciisa',
        contacts: CONTACTS,
        hasFreshBrief: false,
      }),
    );
    for (let i = 0; i < 5; i += 1) clickButton('Continuar');
    clickButton(/^Preparar\s*Con lo que elegiste/);
    await rtl.screen.findByTestId('first-contact-running');
    const { getFirstContactRunsStore } = await import('@/modules/speech/first-contact-runs-client');
    const store = getFirstContactRunsStore()!;
    await rtl.waitFor(() => assert.equal(store.getSnapshot()[0]?.detached, true));
    assert.ok(rtl.screen.getByTestId('first-contact-running'), 'sigue esperando, sin error');
    assert.equal(rtl.screen.queryByText(/No pudimos conectar/), null);
    rtl.act(() => store.settleDetached(store.getSnapshot()[0].id, { status: 'succeeded', packStatuses: ['draft', 'draft'] }));
    await rtl.screen.findByText('¿Qué hacemos ahora?');
  });

  it('al terminar cierra el panel y lleva al resultado (como el Agente 1)', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: true, packIds: ['a', 'b'], packStatuses: ['draft', 'needs_review'], reusedBrief: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const closed: boolean[] = [];
    let viewed = 0;
    let done = 0;
    rtl.render(
      React.createElement(FirstContactAgentPanel, {
        open: true,
        onOpenChange: (open: boolean) => closed.push(open),
        accountId: '7d2b8c5e-1f3a-4b6c-9d8e-0a1b2c3d4e5f',
        accountName: 'Grupo Ciisa',
        contacts: CONTACTS,
        hasFreshBrief: false,
        onDone: () => (done += 1),
        onViewResult: () => (viewed += 1),
      }),
    );
    for (let i = 0; i < 5; i += 1) clickButton('Continuar');
    clickButton(/^Preparar\s*Con lo que elegiste/);
    await rtl.waitFor(() => assert.equal(viewed, 1));
    assert.equal(done, 1);
    assert.deepEqual(closed, [false]);
  });
});

describe('Centro de procesos · «Abrir» una preparación (dueña 19-10)', () => {
  const RUN = {
    id: 'r1',
    accountId: '7d2b8c5e-1f3a-4b6c-9d8e-0a1b2c3d4e5f',
    accountName: 'Davivienda Colombia',
    title: 'Fabian Martinez · Llamada',
    expected: 1,
    startedAtMs: Date.now(),
    finishedAtMs: null,
    packStatuses: [],
    message: null,
    detached: false,
  };

  it('en curso abre el panel de Rumbo con el avance, sin cambiar de página; terminada lleva a su página', async () => {
    const { FirstContactRunRows } = await import('../first-contact-run-rows');
    const { FIRST_CONTACT_PANEL_OPEN_EVENT } = await import('@/modules/speech/first-contact-runs-client');
    const opened: string[] = [];
    const onOpen = (event: Event) => opened.push((event as CustomEvent<{ accountId: string }>).detail.accountId);
    window.addEventListener(FIRST_CONTACT_PANEL_OPEN_EVENT, onOpen);
    pushed.length = 0;
    try {
      const view = rtl.render(React.createElement(FirstContactRunRows, { runs: [{ ...RUN, status: 'running' as const }], onNavigate: () => {} }));
      rtl.fireEvent.click(rtl.screen.getByRole('button', { name: /^Abrir/ }));
      assert.deepEqual(opened, [RUN.accountId]);
      assert.deepEqual(pushed, []);
      view.rerender(React.createElement(FirstContactRunRows, { runs: [{ ...RUN, status: 'succeeded' as const, packStatuses: ['draft'] }], onNavigate: () => {} }));
      rtl.fireEvent.click(rtl.screen.getByRole('button', { name: /^Ver/ }));
      assert.equal(pushed.length, 1);
      assert.match(pushed[0], /\/accounts\/7d2b8c5e-1f3a-4b6c-9d8e-0a1b2c3d4e5f\?tab=primer-contacto/);
    } finally {
      window.removeEventListener(FIRST_CONTACT_PANEL_OPEN_EVENT, onOpen);
    }
  });
});

describe('Centro de procesos · el panel se abre al instante (dueña 19-10)', () => {
  it('«Abrir» muestra el panel de Rumbo con la espera sin esperar al servidor', async () => {
    globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
    const { FirstContactGlobalPanelHost } = await import('../first-contact-global-panel-host');
    const { getFirstContactRunsStore, requestOpenFirstContactPanel } = await import('@/modules/speech/first-contact-runs-client');
    const accountId = '7d2b8c5e-1f3a-4b6c-9d8e-0a1b2c3d4e5f';
    void getFirstContactRunsStore()!.startRun({ id: 'r1', accountId, accountName: 'Davivienda Colombia', title: 'Fabian · Llamada', expected: 1, body: {} });
    rtl.render(React.createElement(FirstContactGlobalPanelHost));
    rtl.act(() => requestOpenFirstContactPanel(accountId, 'Davivienda Colombia'));
    assert.ok(await rtl.screen.findByTestId('first-contact-running'));
    assert.ok(rtl.screen.getByText(/Davivienda Colombia/));
  });
});

describe('al terminar, Rumbo se cierra y queda la empresa en «Primer contacto» (dueña 19-10)', () => {
  it('un panel que muestra una preparación que NO lanzó se cierra y lleva al resultado al terminar', async () => {
    let finish: (value: Response) => void = () => {};
    globalThis.fetch = ((input: RequestInfo | URL) =>
      String(input).includes('/live')
        ? new Promise(() => {})
        : new Promise<Response>((resolve) => {
            finish = resolve;
          })) as typeof fetch;
    const { getFirstContactRunsStore } = await import('@/modules/speech/first-contact-runs-client');
    const accountId = '7d2b8c5e-1f3a-4b6c-9d8e-0a1b2c3d4e5f';
    // La lanzó otro panel (o el mismo antes de minimizar).
    void getFirstContactRunsStore()!.startRun({ id: 'r-ajena', accountId, accountName: 'Davivienda Colombia', title: 'Fabian · Llamada', expected: 1, body: {} });
    const closed: boolean[] = [];
    let viewed = 0;
    rtl.render(
      React.createElement(FirstContactAgentPanel, {
        open: true,
        onOpenChange: (open: boolean) => closed.push(open),
        accountId,
        accountName: 'Davivienda Colombia',
        contacts: CONTACTS,
        hasFreshBrief: true,
        onViewResult: () => (viewed += 1),
      }),
    );
    assert.ok(rtl.screen.getByTestId('first-contact-running'));
    await rtl.act(async () => {
      finish(new Response(JSON.stringify({ ok: true, packIds: ['a'], packStatuses: ['draft'], reusedBrief: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    });
    await rtl.waitFor(() => assert.equal(viewed, 1));
    assert.deepEqual(closed, [false]);
  });

  it('el resultado se muestra donde la pantalla lo atienda (Empresas abre su ficha); si nadie, hay que navegar', async () => {
    const { FIRST_CONTACT_VIEW_RESULT_EVENT, requestViewFirstContactResult } = await import('@/modules/speech/first-contact-runs-client');
    assert.equal(requestViewFirstContactResult('a1'), false);
    const handled: string[] = [];
    const listener = (event: Event) => {
      event.preventDefault();
      handled.push((event as CustomEvent<{ accountId: string }>).detail.accountId);
    };
    window.addEventListener(FIRST_CONTACT_VIEW_RESULT_EVENT, listener);
    try {
      assert.equal(requestViewFirstContactResult('a1'), true);
      assert.deepEqual(handled, ['a1']);
    } finally {
      window.removeEventListener(FIRST_CONTACT_VIEW_RESULT_EVENT, listener);
    }
  });
});

describe('sólo el panel abierto pregunta el avance (Prod 03-12, Coca-Cola FEMSA Guatemala)', () => {
  it('los paneles cerrados de cada «Preparar» no consultan; el abierto sí', async () => {
    const liveCalls: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL) => {
      if (String(input).includes('/live')) liveCalls.push(String(input));
      return new Promise(() => {});
    }) as typeof fetch;
    const { getFirstContactRunsStore } = await import('@/modules/speech/first-contact-runs-client');
    const accountId = '7d2b8c5e-1f3a-4b6c-9d8e-0a1b2c3d4e5f';
    void getFirstContactRunsStore()!.startRun({ id: 'r-curso', accountId, accountName: 'Coca-Cola FEMSA Guatemala', title: 'Emily · Llamada', expected: 1, body: {} });

    // Reloj a mano: se guardan los intervalos de la página y se disparan cuando queremos.
    const realSetInterval = window.setInterval;
    const realClearInterval = window.clearInterval;
    const intervals = new Map<number, { fn: () => void; ms: number }>();
    let nextId = 1;
    window.setInterval = ((fn: () => void, ms: number) => {
      const id = nextId++;
      intervals.set(id, { fn, ms });
      return id;
    }) as typeof window.setInterval;
    window.clearInterval = ((id: number) => void intervals.delete(id)) as typeof window.clearInterval;
    const firePolls = async () => {
      await rtl.act(async () => {
        for (const { fn, ms } of [...intervals.values()]) if (ms === 2_500) fn();
      });
    };
    try {
      const panel = (open: boolean, key: string) =>
        React.createElement(FirstContactAgentPanel, {
          key,
          open,
          onOpenChange: () => {},
          accountId,
          accountName: 'Coca-Cola FEMSA Guatemala',
          contacts: CONTACTS,
          hasFreshBrief: true,
        });
      // Como la cuadrícula «Lo preparado y lo que falta»: un panel oculto por celda.
      const panels = (openIndex: number | null) =>
        React.createElement(React.Fragment, null, ...Array.from({ length: 8 }, (_, i) => panel(i === openIndex, `c${i}`)));
      const view = rtl.render(panels(null));
      await firePolls();
      assert.equal(liveCalls.length, 0, 'ningún panel cerrado consulta el avance');

      view.rerender(panels(0));
      await firePolls();
      await firePolls();
      assert.equal(liveCalls.length, 2, 'sólo el abierto consulta: una vez por ciclo');
    } finally {
      window.setInterval = realSetInterval;
      window.clearInterval = realClearInterval;
    }
  });
});
