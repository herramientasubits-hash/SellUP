/**
 * Bryan 01-12 — el aviso de una búsqueda de UNA empresa lleva «Revisar en empresa» (principal)
 * y «Ver en Por revisar» (secundaria); el de un lote, sólo «Ver en Por revisar».
 * Requiere --experimental-test-module-mocks (sonner simulado).
 */
import { before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

mock.module('sonner', {
  namedExports: { toast: { success: () => {}, info: () => {}, error: () => {}, custom: () => {}, dismiss: () => {} } },
});

let client: typeof import('../contact-search-runs-client');

describe('acciones del aviso de búsqueda', () => {
  before(async () => {
    client = await import('../contact-search-runs-client');
  });

  it('una empresa con algo por revisar: dos acciones', () => {
    const actions = client.contactSearchNoticeActions({ review: true, reviewAccountId: 'acc-1' }) as {
      action?: { label: string };
      cancel?: { label: string };
    };
    assert.equal(actions.action?.label, client.CONTACT_SEARCH_REVIEW_ACCOUNT_LABEL);
    assert.equal(actions.cancel?.label, client.CONTACT_SEARCH_REVIEW_QUEUE_LABEL);
  });

  it('lote (o sin empresa): una sola, «Ver en Por revisar»', () => {
    const actions = client.contactSearchNoticeActions({ review: true, reviewAccountId: null }) as {
      action?: { label: string };
      cancel?: unknown;
    };
    assert.equal(actions.action?.label, client.CONTACT_SEARCH_REVIEW_QUEUE_LABEL);
    assert.equal(actions.cancel, undefined);
  });

  it('sin nada por revisar: ninguna', () => {
    assert.deepEqual(client.contactSearchNoticeActions({ review: false, reviewAccountId: 'acc-1' }), {});
  });
});
