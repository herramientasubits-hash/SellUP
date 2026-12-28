/**
 * Bryan 01-12 — spec `claude/propuesta-buscar-contactos-rumbo-desde-empresa.md` §2.2–2.3.
 * Asistente de «Contactos de una empresa» abierto desde una empresa. Requiere
 * --experimental-test-module-mocks. Datos ficticios; 0 servidor, 0 créditos.
 */

import { JSDOM } from 'jsdom';

// ── jsdom bootstrap (mismo patrón que el resto de tests de UI del módulo) ─────

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});

function defineGlobal(name: string, value: unknown): void {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
}

defineGlobal('window', dom.window);
defineGlobal('document', dom.window.document);
defineGlobal('navigator', dom.window.navigator);
defineGlobal('IS_REACT_ACT_ENVIRONMENT', true);

function copyWindowPropsToGlobal(): void {
  const target = globalThis as unknown as Record<string, unknown>;
  const source = dom.window as unknown as Record<string, unknown>;
  for (const prop of Object.getOwnPropertyNames(dom.window)) {
    if (prop in target) continue;
    const descriptor = Object.getOwnPropertyDescriptor(source, prop);
    if (descriptor) Object.defineProperty(target, prop, descriptor);
  }
}

copyWindowPropsToGlobal();

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver =
  (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver ?? ResizeObserverStub;

if (!dom.window.matchMedia) {
  (dom.window as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia = (
    query: string,
  ) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList;
}
(globalThis as unknown as { matchMedia: unknown }).matchMedia = dom.window.matchMedia;

for (const proto of [dom.window.HTMLElement.prototype, dom.window.Element.prototype]) {
  const p = proto as unknown as Record<string, unknown>;
  if (typeof p.hasPointerCapture !== 'function') p.hasPointerCapture = () => false;
  if (typeof p.setPointerCapture !== 'function') p.setPointerCapture = () => {};
  if (typeof p.releasePointerCapture !== 'function') p.releasePointerCapture = () => {};
  if (typeof p.scrollIntoView !== 'function') p.scrollIntoView = () => {};
  if (typeof p.scrollTo !== 'function') p.scrollTo = () => {};
}

// ── Imports dependientes del entorno DOM ─────────────────────────────────────

import * as React from 'react';
import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

let render: (typeof import('@testing-library/react'))['render'];
let screen: (typeof import('@testing-library/react'))['screen'];
let cleanup: (typeof import('@testing-library/react'))['cleanup'];
let act: (typeof import('@testing-library/react'))['act'];

// ── Mocks de boundary (0 servidor, 0 proveedores, 0 créditos) ────────────────

const createRequest = mock.fn(async (company: { countryCode?: string }, options?: { searchCountryCodes?: string[] | null }) => {
  void company;
  void options;
  return { success: true, requestId: 'req-new' };
});
mock.module('@/modules/contact-enrichment/actions', {
  namedExports: { createContactEnrichmentRequestAction: createRequest },
});
mock.module('@/modules/contact-enrichment/resolve-company-client', {
  namedExports: { resolveCompanyViaRoute: async () => ({ success: true, data: { candidates: [], skippedHubSpot: false } }) },
});
mock.module('sonner', {
  namedExports: { toast: { success: () => {}, warning: () => {}, error: () => {}, info: () => {} } },
});

type Response = { ok: true; result: Record<string, unknown> } | { ok: false; code: string; message: string };
type FakeRun = { id: string; requestId: string; accountId: string | null; startedAtMs: number };

let activeRun: FakeRun | null = null;
let followPromise: Promise<Response> | null = null;
let startResponse: () => Promise<Response> = async () => ({ ok: true, result: RESULT });
const startRun = mock.fn((input: { id: string; requestId: string; accountId: string | null }) => {
  void input;
  return startResponse();
});

const RESULT = {
  success: true,
  status: 'attempt1_succeeded',
  automaticRoutingEnabled: true,
  fallbackExecuted: false,
  attempt1AttemptId: 'a1',
  attempt2AttemptId: null,
  blockedReason: null,
  reusedExistingCandidates: 0,
  providerCandidatesCreated: { apollo: 3, lusha: null },
  failedProviders: [],
};

mock.module('@/modules/contact-enrichment/contact-search-runs-client', {
  namedExports: {
    CONTACT_SEARCH_REVIEW_ACCOUNT_LABEL: 'Revisar en empresa',
    CONTACT_SEARCH_REVIEW_QUEUE_LABEL: 'Ver en Por revisar',
    CONTACT_SEARCH_REVIEW_HREF: '/contacts?tab=candidates',
    newContactSearchRunId: () => 'run-new',
    useContactSearchProgress: () => ({ stage: 'checking', label: 'Buscando…', percent: 10, found: 0, done: false }),
    getContactSearchRunsStore: () => ({
      startRun,
      activeRunForAccount: (accountId: string) => (activeRun && activeRun.accountId === accountId ? activeRun : null),
      followRun: (id: string) => (activeRun && activeRun.id === id ? followPromise : null),
    }),
  },
});

let ContactEnrichmentChatWizard: (typeof import('../contact-enrichment-chat-wizard'))['ContactEnrichmentChatWizard'];

const COMPANY = { name: 'Citibank', domain: 'citi.com', country: 'Colombia', countryCode: 'CO', sellupAccountId: 'acc-1' };

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Elige los países (viene marcado el de la empresa) y busca. */
async function searchNow(): Promise<void> {
  await act(async () => screen.getByRole('button', { name: 'Buscar contactos' }).click());
  await settle();
}

describe('Rumbo desde la empresa — elige los países y busca (Bryan 01-12, dueña 28-12)', () => {
  before(async () => {
    const rtl = await import('@testing-library/react');
    render = rtl.render;
    screen = rtl.screen;
    cleanup = rtl.cleanup;
    act = rtl.act;
    ContactEnrichmentChatWizard = (await import('../contact-enrichment-chat-wizard')).ContactEnrichmentChatWizard;
  });

  beforeEach(() => {
    createRequest.mock.resetCalls();
    startRun.mock.resetCalls();
    activeRun = null;
    followPromise = null;
    startResponse = async () => ({ ok: true, result: RESULT });
  });

  afterEach(() => cleanup());

  it('pregunta los países y lanza UNA sola búsqueda, también con StrictMode, sin «Confirmar empresa»', async () => {
    render(
      <React.StrictMode>
        <ContactEnrichmentChatWizard initialCompany={COMPANY} layout="panel" />
      </React.StrictMode>,
    );
    await settle();
    assert.equal(createRequest.mock.callCount(), 0, 'no busca antes de elegir');
    assert.equal(screen.getAllByText(/Elige en qué países busco/).length, 1, 'pregunta una sola vez');
    await searchNow();
    assert.equal(createRequest.mock.callCount(), 1);
    assert.deepEqual(createRequest.mock.calls[0].arguments[1], { searchCountryCodes: ['CO'] });
    assert.equal(startRun.mock.callCount(), 1);
    assert.equal(startRun.mock.calls[0].arguments[0].accountId, 'acc-1');
    assert.equal(screen.queryByRole('button', { name: /Confirmar empresa/ }), null);
    assert.equal(screen.queryByRole('button', { name: /Buscar contactos con IA/ }), null);
  });

  it('al terminar con algo por revisar: «Revisar en empresa» y «Ver en Por revisar», con la invitación debajo', async () => {
    render(<ContactEnrichmentChatWizard initialCompany={COMPANY} layout="panel" />);
    await settle();
    await searchNow();
    const actions = await screen.findByTestId('contact-search-review-actions');
    assert.ok(screen.getByRole('button', { name: /Revisar en empresa/ }));
    assert.ok(screen.getByRole('button', { name: /Ver en Por revisar/ }));
    assert.match(actions.textContent ?? '', /Escribe otra empresa abajo y la busco\./);
  });

  it('sin nada por revisar no salen los botones', async () => {
    startResponse = async () => ({ ok: true, result: { ...RESULT, providerCandidatesCreated: { apollo: 0, lusha: 0 } } });
    render(<ContactEnrichmentChatWizard initialCompany={COMPANY} layout="panel" />);
    await settle();
    await searchNow();
    assert.equal(screen.queryByTestId('contact-search-review-actions'), null);
  });

  it('ya hay una búsqueda en curso de esa empresa: la muestra y no lanza otra', async () => {
    const pending = deferred<Response>();
    activeRun = { id: 'run-old', requestId: 'req-old', accountId: 'acc-1', startedAtMs: Date.now() };
    followPromise = pending.promise;
    render(<ContactEnrichmentChatWizard initialCompany={COMPANY} layout="panel" />);
    await settle();
    assert.equal(createRequest.mock.callCount(), 0);
    assert.equal(startRun.mock.callCount(), 0);
    assert.ok(screen.getByTestId('contact-search-loader'));
    assert.ok(screen.getByRole('button', { name: 'Cambiar empresa' }));
    await act(async () => pending.resolve({ ok: true, result: RESULT }));
    await settle();
    assert.ok(screen.getByTestId('contact-search-review-actions'));
  });

  it('en curso pero de antes de recargar: no lanza otra y ofrece revisar', async () => {
    activeRun = { id: 'run-old', requestId: 'req-old', accountId: 'acc-1', startedAtMs: Date.now() };
    followPromise = null;
    render(<ContactEnrichmentChatWizard initialCompany={COMPANY} layout="panel" />);
    await settle();
    assert.equal(startRun.mock.callCount(), 0);
    assert.ok(screen.getByTestId('contact-search-review-actions'));
  });

  it('caso Gensler: viene marcado el de la empresa y admite varios', async () => {
    const gensler = { name: 'Gensler', domain: 'gensler.com', country: 'United States', countryCode: 'US', sellupAccountId: 'acc-2' };
    render(<ContactEnrichmentChatWizard initialCompany={gensler} layout="panel" />);
    await settle();
    assert.equal(createRequest.mock.callCount(), 0, 'no busca antes de elegir');
    assert.match(document.body.textContent ?? '', /Ya marqué Estados Unidos/);
    const option = (name: RegExp) => screen.getByRole('button', { name });
    assert.equal(option(/Estados Unidos/).getAttribute('aria-pressed'), 'true', 'viene marcado el de la empresa');
    assert.equal(option(/México/).getAttribute('aria-pressed'), 'false');
    await act(async () => option(/México/).click());
    await act(async () => screen.getByRole('button', { name: 'Buscar contactos' }).click());
    await settle();
    assert.equal(createRequest.mock.callCount(), 1);
    const [company, options] = createRequest.mock.calls[0].arguments;
    assert.equal(company.countryCode, 'US', 'la empresa conserva su país');
    assert.deepEqual(options, { searchCountryCodes: ['US', 'MX'] });
    assert.equal(startRun.mock.callCount(), 1, 'busca de una vez');
    const launched = startRun.mock.calls[0].arguments as unknown as [{ searchCountryCodes?: string[] }];
    assert.deepEqual(launched[0].searchCountryCodes, ['US', 'MX'], 'la búsqueda lleva todos los países');
    assert.ok(screen.getByTestId('contact-search-review-actions'));
  });

  it('empresa sin país: nada marcado y se puede buscar en cualquiera', async () => {
    render(<ContactEnrichmentChatWizard initialCompany={{ name: 'Acme', sellupAccountId: 'acc-3' }} layout="panel" />);
    await settle();
    assert.equal(startRun.mock.callCount(), 0);
    assert.match(document.body.textContent ?? '', /Esta empresa no tiene país/);
    await act(async () => screen.getByRole('button', { name: 'Cualquier país' }).click());
    await settle();
    assert.equal(startRun.mock.callCount(), 1);
    assert.deepEqual(createRequest.mock.calls[0].arguments[1], { searchCountryCodes: [] });
  });

  it('sin empresa precargada sigue pidiendo la empresa (no busca solo)', async () => {
    render(<ContactEnrichmentChatWizard layout="panel" />);
    await settle();
    assert.equal(createRequest.mock.callCount(), 0);
    assert.equal(startRun.mock.callCount(), 0);
  });
});
