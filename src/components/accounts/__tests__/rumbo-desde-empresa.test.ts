/**
 * Bryan 01-12 — Rumbo desde la empresa sin pasos de más y sin perder la empresa.
 * Spec: `claude/propuesta-buscar-contactos-rumbo-desde-empresa.md` (§3.4).
 *
 * Puro: reducer del chat, registro de búsquedas, aviso, convivencia ficha/Rumbo, «Revisar en
 * empresa», «Ver en HubSpot» de la empresa y la vuelta a la lista. 0 red, 0 servidor.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { AutomaticRoutingUiResult } from '@/components/contact-enrichment/contact-enrichment-chat-types';
import {
  contactEnrichmentChatReducer,
  contactSearchReviewTarget,
  createInitialContactEnrichmentChatState,
  isComposerUnlocked,
  preloadedSearchIntro,
  SEARCH_ALREADY_RUNNING,
} from '@/components/contact-enrichment/contact-enrichment-chat-reducer';
import {
  buildContactSearchNotice,
  createContactSearchRunsStore,
  type ContactSearchRun,
  type ContactSearchRunResponse,
} from '@/modules/contact-enrichment/contact-search-runs-store';
import { shouldCloseFor } from '@/lib/exclusive-panels';
import {
  DRAWER_BESIDE_AGENT_MIN_VIEWPORT_PX,
  drawerBesideAgentFits,
  drawerBesideAgentProps,
  shouldKeepDrawerBesideAgent,
} from '@/components/ai/agent-panel-companion';
import { AGENT_PANEL_SHELL_FRAME, AGENT_PANEL_GUTTER } from '@/components/ai/agent-panel-motion';
import {
  ACCOUNT_REVIEW_CONTACTS_EVENT,
  accountContactsReviewHref,
  onAccountReviewContacts,
  requestAccountContactsReview,
} from '@/modules/accounts/account-contacts-review-link';
import { viewCompanyInHubSpotHref } from '@/components/hubspot/view-in-hubspot-button';
import {
  ACCOUNTS_LIST_LEFT_KEY,
  ACCOUNTS_LIST_RETURN_WINDOW_MS,
  consumeCameFromAccountsList,
  markAccountsListLeft,
} from '@/modules/accounts/accounts-list-return';

const COMPANY = { name: 'Citibank', domain: 'citi.com', country: 'Colombia', countryCode: 'CO', sellupAccountId: 'acc-1' };

function result(over: Partial<AutomaticRoutingUiResult> = {}): AutomaticRoutingUiResult {
  return {
    success: true,
    status: 'fallback_executed',
    automaticRoutingEnabled: true,
    fallbackExecuted: false,
    attempt1AttemptId: 'a1',
    attempt2AttemptId: null,
    blockedReason: null,
    reusedExistingCandidates: 0,
    providerCandidatesCreated: { apollo: 3, lusha: null },
    failedProviders: [],
    ...over,
  } as AutomaticRoutingUiResult;
}

// ── Reducer ───────────────────────────────────────────────────────────────────

describe('reducer — con empresa precargada Rumbo busca de una vez', () => {
  it('no pasa por «Confirmar empresa»: arranca creando el pedido, con la empresa elegida', () => {
    const state = createInitialContactEnrichmentChatState(COMPANY);
    assert.equal(state.step, 'creating_run');
    assert.equal(state.autoSearch, true);
    assert.equal(state.selectedCandidate?.sellupAccountId, 'acc-1');
    assert.equal(state.messages.length, 1);
    assert.equal(state.messages[0].content, preloadedSearchIntro('Citibank'));
    assert.doesNotMatch(state.messages[0].content, /Confirmas/);
  });

  it('sin empresa sigue el saludo de siempre (y luego «Confirmar empresa»)', () => {
    const state = createInitialContactEnrichmentChatState();
    assert.equal(state.step, 'await_company');
    assert.ok(!state.autoSearch);
  });

  it('pedido creado → busca sin «Buscar contactos con IA» ni «Cuando quieras, busco»', () => {
    const created = contactEnrichmentChatReducer(createInitialContactEnrichmentChatState(COMPANY), {
      type: 'REQUEST_CREATED',
      requestId: 'req-1',
    });
    assert.equal(created.step, 'done');
    assert.equal(created.requestId, 'req-1');
    assert.equal(created.messages.length, 1, 'no añade «Preparé el contexto…»');
    const searching = contactEnrichmentChatReducer(created, { type: 'AUTOMATIC_ROUTING_START' });
    assert.equal(searching.step, 'searching_contacts');
    assert.ok(!searching.messages.some((m) => m.role === 'user'), 'nadie pulsó un botón');
  });

  it('sin empresa precargada el flujo manual sigue igual (burbuja «Buscar contactos con IA»)', () => {
    const base = { ...createInitialContactEnrichmentChatState(), step: 'done' as const, requestId: 'r' };
    const searching = contactEnrichmentChatReducer(base, { type: 'AUTOMATIC_ROUTING_START' });
    assert.equal(searching.messages.at(-2)?.content, 'Buscar contactos con IA');
  });

  it('búsqueda en curso de la empresa: la muestra (no lanza otra)', () => {
    const next = contactEnrichmentChatReducer(createInitialContactEnrichmentChatState(COMPANY), {
      type: 'ATTACH_RUNNING_SEARCH',
      requestId: 'req-old',
    });
    assert.equal(next.step, 'searching_contacts');
    assert.equal(next.requestId, 'req-old');
    assert.equal(next.messages.at(-1)?.content, SEARCH_ALREADY_RUNNING);
  });

  it('en curso pero lanzada antes de recargar: no lanza otra, ofrece revisar y deja escribir', () => {
    const next = contactEnrichmentChatReducer(createInitialContactEnrichmentChatState(COMPANY), {
      type: 'SEARCH_RUNNING_ELSEWHERE',
    });
    assert.equal(next.step, 'done');
    assert.deepEqual(next.reviewTarget, { accountId: 'acc-1' });
    assert.equal(isComposerUnlocked(next), true);
  });

  it('final con algo por revisar: botones de revisar y la invitación va debajo de ellos', () => {
    const searching = contactEnrichmentChatReducer(
      contactEnrichmentChatReducer(createInitialContactEnrichmentChatState(COMPANY), { type: 'REQUEST_CREATED', requestId: 'r' }),
      { type: 'AUTOMATIC_ROUTING_START' },
    );
    const done = contactEnrichmentChatReducer(searching, { type: 'AUTOMATIC_ROUTING_SETTLED', result: result() });
    assert.deepEqual(done.reviewTarget, { accountId: 'acc-1' });
    assert.doesNotMatch(done.messages.at(-1)?.content ?? '', /Escribe otra empresa/);
  });

  it('final sin nada por revisar: sin botones; la invitación sigue en el mensaje', () => {
    const searching = contactEnrichmentChatReducer(
      contactEnrichmentChatReducer(createInitialContactEnrichmentChatState(COMPANY), { type: 'REQUEST_CREATED', requestId: 'r' }),
      { type: 'AUTOMATIC_ROUTING_START' },
    );
    const empty = result({ providerCandidatesCreated: { apollo: 0, lusha: 0 } });
    const done = contactEnrichmentChatReducer(searching, { type: 'AUTOMATIC_ROUTING_SETTLED', result: empty });
    assert.equal(done.reviewTarget, null);
    assert.match(done.messages.at(-1)?.content ?? '', /Escribe otra empresa abajo y la busco\.$/);
  });

  it('cuenta los pendientes de búsquedas anteriores (#940) como «algo por revisar»', () => {
    const onlyPrevious = result({ providerCandidatesCreated: { apollo: 0, lusha: 0 }, previousPendingReviewCandidates: 20 } as Partial<AutomaticRoutingUiResult>);
    assert.deepEqual(contactSearchReviewTarget(onlyPrevious, 'acc-1'), { accountId: 'acc-1' });
    assert.equal(contactSearchReviewTarget(result({ automaticRoutingEnabled: false }), 'acc-1'), null);
    assert.deepEqual(contactSearchReviewTarget(result(), null), { accountId: null });
  });
});

// ── Registro de búsquedas y aviso ────────────────────────────────────────────

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe('registro de búsquedas — no duplicar la de una empresa en curso', () => {
  it('activeRunForAccount devuelve la que corre; followRun da su respuesta', async () => {
    const pending = deferred<ContactSearchRunResponse>();
    const store = createContactSearchRunsStore({ execute: () => pending.promise, nowMs: () => 1000 });
    void store.startRun({ id: 'run-1', requestId: 'req-1', accountId: 'acc-1', companyName: 'Citibank' });
    const active = store.activeRunForAccount('acc-1');
    assert.equal(active?.id, 'run-1');
    assert.equal(store.activeRunForAccount('acc-2'), null);
    const follow = store.followRun('run-1');
    assert.ok(follow);
    pending.resolve({ ok: true, result: result() as never });
    const response = await follow;
    assert.equal(response?.ok, true);
    assert.equal(store.activeRunForAccount('acc-1'), null, 'terminada ya no está en curso');
    assert.equal(store.followRun('run-1'), null);
  });

  it('las de un lote no cuentan como «en curso de la empresa»', () => {
    const store = createContactSearchRunsStore({ execute: () => new Promise(() => {}), nowMs: () => 1 });
    void store.startRun({ id: 'b-1', requestId: 'req-b', accountId: 'acc-1', companyName: 'X', quiet: true });
    assert.equal(store.activeRunForAccount('acc-1'), null);
  });
});

describe('aviso de una búsqueda terminada', () => {
  const run = (over: Partial<ContactSearchRun> = {}): ContactSearchRun => ({
    id: 'r',
    requestId: 'q',
    accountId: 'acc-1',
    companyName: 'Citibank',
    status: 'succeeded',
    startedAtMs: 0,
    finishedAtMs: 1,
    found: 3,
    message: null,
    detached: false,
    result: result() as never,
    ...over,
  });

  it('una empresa con algo por revisar: «Revisar en empresa» además de «Ver en Por revisar»', () => {
    const notice = buildContactSearchNotice(run());
    assert.equal(notice.review, true);
    assert.equal(notice.reviewAccountId, 'acc-1');
  });

  it('de lote o sin empresa: sólo «Ver en Por revisar»', () => {
    assert.equal(buildContactSearchNotice(run({ quiet: true })).reviewAccountId, null);
    assert.equal(buildContactSearchNotice(run({ accountId: null })).reviewAccountId, null);
  });

  it('sin nada por revisar no hay acciones', () => {
    const empty = run({ result: result({ providerCandidatesCreated: { apollo: 0, lusha: 0 } }) as never });
    const notice = buildContactSearchNotice(empty);
    assert.equal(notice.review, false);
    assert.equal(notice.reviewAccountId, null);
  });
});

// ── Ficha y Rumbo a la vez ─────────────────────────────────────────────────────

describe('un solo panel — salvo Rumbo al lado de la ficha', () => {
  it('Rumbo al lado (agent-side) y la ficha no se cierran entre sí', () => {
    assert.equal(shouldCloseFor('detail', 'agent-side'), false);
    assert.equal(shouldCloseFor('agent-side', 'detail'), false);
  });

  it('sigue habiendo un solo panel de IA: buscar reemplaza a primer contacto y al revés', () => {
    assert.equal(shouldCloseFor('agent-side', 'agent-side'), true);
    assert.equal(shouldCloseFor('agent', 'agent-side'), true);
    assert.equal(shouldCloseFor('agent-side', 'agent'), true);
  });

  it('los demás paneles de IA siguen cerrando la ficha; fichas entre sí no', () => {
    assert.equal(shouldCloseFor('detail', 'agent'), true);
    assert.equal(shouldCloseFor('agent', 'detail'), true);
    assert.equal(shouldCloseFor('detail', 'detail'), false);
  });
});

/** Un elemento falso que responde a `closest` como si estuviera dentro de `inside`. */
const el = (...inside: string[]) => ({ closest: (selector: string) => (inside.some((s) => selector.includes(s)) ? {} : null) });

describe('la ficha al lado de Rumbo no se cierra por lo que pasa en el panel', () => {
  it('sin el panel abierto, todo cierra como siempre', () => {
    assert.equal(shouldKeepDrawerBesideAgent(false, 'outside-press', el('agent-panel-frame')), false);
    assert.equal(shouldKeepDrawerBesideAgent(false, 'escape-key', el()), false);
  });

  it('con el panel: escribir en Rumbo (foco fuera) o hacer clic en él no la cierra', () => {
    assert.equal(shouldKeepDrawerBesideAgent(true, 'focus-out', el()), true);
    assert.equal(shouldKeepDrawerBesideAgent(true, 'outside-press', el('agent-panel-frame')), true);
  });

  it('con el panel: un clic en el velo (la lista) sí la cierra', () => {
    assert.equal(shouldKeepDrawerBesideAgent(true, 'outside-press', el('sheet-overlay')), false);
  });

  it('con el panel: Escape cierra sólo si se pulsó dentro de la ficha', () => {
    assert.equal(shouldKeepDrawerBesideAgent(true, 'escape-key', el('agent-panel-frame')), true);
    assert.equal(shouldKeepDrawerBesideAgent(true, 'escape-key', el('sheet-content')), false);
  });

  it('su botón de cerrar sigue cerrando', () => {
    assert.equal(shouldKeepDrawerBesideAgent(true, 'close-press', el('sheet-content')), false);
  });

  it('en ventanas angostas (menos de 1120 px) una ficha a la vez; desde ahí, las dos', () => {
    assert.equal(drawerBesideAgentFits(1366), true);
    assert.equal(drawerBesideAgentFits(1120), true);
    assert.equal(drawerBesideAgentFits(1100), false);
    assert.equal(drawerBesideAgentFits(1024), false);
    // En el umbral la ficha mínima (660 px, o 58 % de la ventana) cabe junto a Rumbo (400 px)
    // con su marco y al menos el aire de la izquierda.
    const w = DRAWER_BESIDE_AGENT_MIN_VIEWPORT_PX;
    const ficha = Math.max(660, 0.58 * w);
    assert.ok(w - (400 + AGENT_PANEL_SHELL_FRAME) - ficha >= AGENT_PANEL_GUTTER);
  });

  it('con el panel deja de ser modal y se corre; sin él, modal como siempre', () => {
    const beside = drawerBesideAgentProps(true);
    assert.equal(beside.modal, false);
    assert.ok(beside.contentStyle?.right && String(beside.contentStyle.right).includes('400px'));
    assert.ok(beside.overlayStyle?.right, 'el velo deja libre el panel');
    assert.deepEqual(drawerBesideAgentProps(false), { modal: true });
  });
});

// ── «Revisar en empresa» ─────────────────────────────────────────────────────

function fakeWindow() {
  const target = new EventTarget();
  return {
    dispatchEvent: target.dispatchEvent.bind(target),
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    CustomEvent: globalThis.CustomEvent,
  } as unknown as Parameters<typeof requestAccountContactsReview>[2];
}

describe('«Revisar en empresa»', () => {
  it('la ruta es la pestaña Contactos de la empresa', () => {
    assert.equal(accountContactsReviewHref('acc-1'), '/accounts/acc-1?tab=contactos');
    assert.equal(ACCOUNT_REVIEW_CONTACTS_EVENT, 'sellup:account:review-contacts');
  });

  it('nadie la tiene abierta → navega a la página', () => {
    const navigated: string[] = [];
    const handled = requestAccountContactsReview('acc-1', (href) => navigated.push(href), fakeWindow());
    assert.equal(handled, false);
    assert.deepEqual(navigated, ['/accounts/acc-1?tab=contactos']);
  });

  it('la ficha o la página de ESA empresa abierta → cambia de pestaña y no navega', () => {
    const win = fakeWindow();
    let switched = 0;
    const stop = onAccountReviewContacts('acc-1', () => (switched += 1), win);
    const other = onAccountReviewContacts('acc-2', () => assert.fail('otra empresa no reacciona'), win);
    const navigated: string[] = [];
    assert.equal(requestAccountContactsReview('acc-1', (href) => navigated.push(href), win), true);
    assert.equal(switched, 1);
    assert.equal(navigated.length, 0);
    stop();
    other();
    assert.equal(requestAccountContactsReview('acc-1', (href) => navigated.push(href), win), false);
  });
});

// ── «Ver en HubSpot» de la empresa ────────────────────────────────────────────

describe('«Ver en HubSpot» de la empresa', () => {
  it('con Company ID válido y portal: abre el registro de la empresa', () => {
    assert.equal(viewCompanyInHubSpotHref('22069687728', '3296735'), 'https://app.hubspot.com/contacts/3296735/record/0-2/22069687728');
  });

  it('sin ID válido o sin portal no se pinta', () => {
    assert.equal(viewCompanyInHubSpotHref(null, '3296735'), null);
    assert.equal(viewCompanyInHubSpotHref('hs-123', '3296735'), null);
    assert.equal(viewCompanyInHubSpotHref('123456789012345678901', '3296735'), null);
    assert.equal(viewCompanyInHubSpotHref('22069687728', null), null);
  });
});

// ── La flecha ← vuelve a la lista como estaba ──────────────────────────────────

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    map,
  };
}

describe('volver a la lista de empresas', () => {
  it('se vino directo desde la lista → «Atrás» (y la marca se consume)', () => {
    const storage = memoryStorage();
    markAccountsListLeft(storage, 1000);
    assert.equal(consumeCameFromAccountsList(storage, 1500), true);
    assert.equal(storage.map.has(ACCOUNTS_LIST_LEFT_KEY), false);
    assert.equal(consumeCameFromAccountsList(storage, 1600), false);
  });

  it('marca vieja o sin marca → a /accounts', () => {
    const storage = memoryStorage();
    markAccountsListLeft(storage, 0);
    assert.equal(consumeCameFromAccountsList(storage, ACCOUNTS_LIST_RETURN_WINDOW_MS + 1), false);
    assert.equal(consumeCameFromAccountsList(null, 1), false);
  });
});
