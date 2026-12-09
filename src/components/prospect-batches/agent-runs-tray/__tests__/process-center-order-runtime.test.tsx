/**
 * Centro de procesos · una sola lista por fecha y panel de 420 px (spec 08-12) — RUNTIME:
 *  - una búsqueda de empresas que terminó hace poco sale ARRIBA de un «Buscar contactos»
 *    que terminó antes (antes salía debajo por ir por tipo);
 *  - lo que sigue en curso va arriba de todo;
 *  - la continuación de Apollo va de primera;
 *  - el panel usa 420 px y el título no usa `truncate`.
 */

import '../../../settings/__tests__/jsdom-bootstrap';

import * as React from 'react';
import { describe, it, before, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentRun } from '@/modules/prospect-batches/agent-runs/agent-runs-store';
import type { ContactSearchRun } from '@/modules/contact-enrichment/contact-search-runs-store';
import type { FirstContactRun } from '@/modules/speech/first-contact-runs-store';

const MIN = 60_000;
const NOW = Date.now();

const COMPANY_RUN: AgentRun = {
  clientRequestId: 'run-empresas',
  title: 'Colombia · Retail',
  status: 'succeeded',
  createdAtMs: NOW - 31 * MIN,
  startedAtMs: NOW - 30 * MIN,
  finishedAtMs: NOW - 5 * MIN,
  batchId: 'batch-1',
  redirectPath: '/prospect-batches/batch-1',
  candidateCount: 4,
  message: null,
  detached: false,
};

const CONTACT_RUN: ContactSearchRun = {
  id: 'cs-1',
  requestId: 'req-1',
  accountId: 'acc-1',
  companyName: 'Grupo Gilinski con un nombre larguísimo para ver que no se corta',
  status: 'succeeded',
  startedAtMs: NOW - 2 * 24 * 60 * MIN - MIN,
  finishedAtMs: NOW - 2 * 24 * 60 * MIN,
  found: 0,
  message: null,
  detached: false,
};

const FIRST_CONTACT_RUN: FirstContactRun = {
  id: 'fc-1',
  accountId: 'acc-2',
  accountName: 'Bancolombia',
  title: 'Ana · Llamada',
  expected: 1,
  status: 'running',
  startedAtMs: NOW - 60 * MIN,
  finishedAtMs: null,
  packStatuses: [],
  message: null,
  detached: false,
};

// Los módulos reales, para dejar todo igual salvo lo que la prueba fija (CJS: `require`).
/* eslint-disable @typescript-eslint/no-require-imports */
const realAgentRuns = require('@/modules/prospect-batches/agent-runs/agent-runs-client') as typeof import('@/modules/prospect-batches/agent-runs/agent-runs-client');
mock.module('@/modules/prospect-batches/agent-runs/agent-runs-client', {
  namedExports: {
    ...realAgentRuns,
    getAgentRunsStore: () => null,
    useAgentRuns: () => [COMPANY_RUN],
    fetchAgentRunsStatus: async () => [],
    useCorporateTreeEnabled: () => false,
    fetchCorporateTreeEnabled: async () => false,
    // La continuación de Apollo a medias: se ve y espera (no termina durante la prueba).
    findPendingApolloContinuationViaRoute: async () => ({ batchId: 'batch-paused', status: 'pending_continuation', pendingOrganizationCount: 3 }),
    continueApolloRoundViaRoute: async () => ({ status: 'pending_continuation', pendingOrganizationCount: 3, retryAfterMs: 60 * MIN }),
  },
});
const realContactSearch = require('@/modules/contact-enrichment/contact-search-runs-client') as typeof import('@/modules/contact-enrichment/contact-search-runs-client');
mock.module('@/modules/contact-enrichment/contact-search-runs-client', {
  namedExports: {
    ...realContactSearch,
    getContactSearchRunsStore: () => null,
    useContactSearchRuns: () => [CONTACT_RUN],
  },
});
const realFirstContact = require('@/modules/speech/first-contact-runs-client') as typeof import('@/modules/speech/first-contact-runs-client');
mock.module('@/modules/speech/first-contact-runs-client', {
  namedExports: {
    ...realFirstContact,
    getFirstContactRunsStore: () => null,
    useFirstContactRuns: () => [FIRST_CONTACT_RUN],
    fetchFirstContactLive: async () => ({}),
  },
});
const realBulk = require('@/modules/prospect-batches/bulk-search/bulk-search-client') as typeof import('@/modules/prospect-batches/bulk-search/bulk-search-client');
/* eslint-enable @typescript-eslint/no-require-imports */
mock.module('@/modules/prospect-batches/bulk-search/bulk-search-client', {
  namedExports: {
    ...realBulk,
    listBulkSearchesViaRoute: async () => ({ ok: false, code: 'FORBIDDEN', message: 'no' }),
  },
});
mock.module('@/components/first-call/first-contact-global-panel-host', {
  namedExports: { FirstContactGlobalPanelHost: () => null },
});
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
    usePathname: () => '/accounts',
    useSearchParams: () => new URLSearchParams(),
    redirect: () => {},
  },
});

let rtl: typeof import('@testing-library/react');
let AgentRunsProcessCenter: (typeof import('../agent-runs-tray'))['AgentRunsProcessCenter'];

before(async () => {
  rtl = await import('@testing-library/react');
  ({ AgentRunsProcessCenter } = await import('../agent-runs-tray'));
});
afterEach(() => rtl.cleanup());

/** Qué fila es cada `<li>` de la lista, en el orden del DOM. */
function rowKinds(): string[] {
  const list = document.querySelector('[data-testid="process-center-list"]');
  assert.ok(list, 'la lista del Centro de procesos está montada');
  return Array.from(list.children).map((li) => {
    const testId = li.getAttribute('data-testid');
    if (testId) return testId;
    return li.textContent?.includes(COMPANY_RUN.title) ? 'agent-run-row' : 'otra';
  });
}

describe('Centro de procesos · orden por fecha', () => {
  it('continuación primero, luego lo que corre, y la búsqueda de empresas reciente arriba de «Buscar contactos» viejo', async () => {
    rtl.render(<AgentRunsProcessCenter />);
    await rtl.waitFor(() => assert.ok(document.querySelector('[data-testid="wizard-apollo-continuation"]')));
    assert.deepEqual(rowKinds(), [
      'wizard-apollo-continuation',
      'first-contact-run-row',
      'agent-run-row',
      'contact-search-run-row',
    ]);
  });

  it('el panel usa 420 px y los títulos van en 2 líneas, sin truncate', async () => {
    rtl.render(<AgentRunsProcessCenter />);
    await rtl.waitFor(() => assert.ok(document.querySelector('[data-testid="process-center-list"]')));
    const list = document.querySelector('[data-testid="process-center-list"]') as HTMLElement;
    const panel = list.closest('[class*="w-[min("]');
    assert.ok(panel, 'el contenedor del panel lleva el ancho');
    assert.match(panel.className, /w-\[min\(420px,calc\(100vw-1rem\)\)\]/);
    const title = rtl.screen.getByTitle(`Buscar contactos · ${CONTACT_RUN.companyName}`);
    assert.ok(title.className.includes('line-clamp-2'));
    assert.ok(!title.className.split(/\s+/).includes('truncate'));
  });
});
