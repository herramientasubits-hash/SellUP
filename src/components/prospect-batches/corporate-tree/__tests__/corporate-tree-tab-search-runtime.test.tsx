/**
 * Propuesta 08-12 · botón «Buscar árbol» dentro de la pestaña Árbol (ficha y página de la
 * empresa) — contrato RUNTIME:
 *  - el clic lanza la búsqueda SIN preguntas, con las 3 ramas y todos los países;
 *  - no lanza dos veces (doble montaje de React, búsqueda ya en curso);
 *  - la pestaña se recarga sola al terminar;
 *  - la pestaña aparece sin árbol, con el mensaje y el botón;
 *  - el menú «Buscar con Rumbo IA» → «Buscar en árbol» sigue preguntando.
 */

import '../../../settings/__tests__/jsdom-bootstrap';

import * as React from 'react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentRun } from '@/modules/prospect-batches/agent-runs/agent-runs-store';
import type { CorporateTreeAssociationsResponse } from '@/modules/prospect-batches/corporate-tree/corporate-tree-associations';

type StartRunInput = { title: string; concurrencyKey?: string; payload: Record<string, unknown> };

const started: StartRunInput[] = [];
let currentRuns: readonly AgentRun[] = [];
let treeEnabled = true;

const fakeStore = {
  startRun: (input: StartRunInput) => {
    started.push(input);
    // La corrida sigue en vuelo durante la prueba.
    return new Promise(() => {});
  },
  reconcile: () => {},
};

mock.module('@/modules/prospect-batches/agent-runs/agent-runs-client', {
  namedExports: {
    executeWizardRunViaRoute: async () => {
      throw new Error('no se ejecuta nada de verdad');
    },
    executeAgentRunViaRoute: async () => {
      throw new Error('no se ejecuta nada de verdad');
    },
    fetchCorporateTreeEnabled: async () => treeEnabled,
    useCorporateTreeEnabled: () => treeEnabled,
    fetchAgentRunsStatus: async () => [],
    fetchAgentRunsHistory: async () => ({ runs: [] }),
    findPendingApolloContinuationViaRoute: async () => null,
    continueApolloRoundViaRoute: async () => ({ status: 'finished', pendingOrganizationCount: 0, retryAfterMs: null }),
    finishAgentRunViaRoute: async () => ({ closedJobs: 0, batchStatus: null }),
    APOLLO_CONTINUATION_RETRY_EVENT: 'sellup:apollo-continuation:retry',
    getAgentRunsStore: () => fakeStore,
    useAgentRuns: () => currentRuns,
  },
});
mock.module('@/components/prospect-batches/agent-runs-tray/agent-runs-tray', {
  namedExports: { AGENT_RUNS_PROCESS_CENTER_OPEN_EVENT: 'sellup:agent-runs:open-process-center' },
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
let CorporateTreeTabContent: (typeof import('../candidate-corporate-tree-tab'))['CorporateTreeTabContent'];
let EMPTY_WITH_SEARCH: string;
let QUICK_COST: string;
let CorporateTreeFlow: (typeof import('../corporate-tree-flow'))['CorporateTreeFlow'];
let useAccountCorporateTreeSearch: (typeof import('../account-corporate-tree-search'))['useAccountCorporateTreeSearch'];
let isCorporateTreeRunActive: (typeof import('../corporate-tree-search-panel'))['isCorporateTreeRunActive'];
let LATAM_CODES: string[];

const ROOT = { name: 'Grupo Éxito', website: 'grupoexito.com.co', countryCode: 'CO', accountId: 'acc-1' };

const EMPTY: CorporateTreeAssociationsResponse = { available: true, trees: [] };
const WITH_TREE: CorporateTreeAssociationsResponse = {
  available: true,
  trees: [
    {
      batchId: 'batch-1',
      rootName: 'Grupo Éxito',
      selfRelation: 'root',
      createdAt: '2026-12-01T00:00:00.000Z',
      groups: [
        {
          relation: 'subsidiary',
          label: 'Filiales',
          items: [
            { name: 'Almacenes Éxito', countryCode: 'CO', candidateId: null, status: null, hubspotCompanyId: null, relationDetail: null, evidenceUrl: null, isSelf: false },
          ],
        },
      ],
    },
  ],
} as CorporateTreeAssociationsResponse;

function run(status: AgentRun['status'], name = ROOT.name): AgentRun {
  return {
    clientRequestId: `run-${status}`,
    title: `Árbol · ${name}`,
    concurrencyKey: `tree:${name.toLowerCase()}`,
    status,
    createdAtMs: 1,
    startedAtMs: status === 'queued' ? null : 2,
    finishedAtMs: status === 'succeeded' || status === 'failed' ? 3 : null,
    batchId: null,
    redirectPath: null,
    candidateCount: null,
    message: null,
    detached: false,
  };
}

before(async () => {
  rtl = await import('@testing-library/react');
  const tab = await import('../candidate-corporate-tree-tab');
  CorporateTreeTabContent = tab.CorporateTreeTabContent;
  EMPTY_WITH_SEARCH = tab.CORPORATE_TREE_TAB_EMPTY_WITH_SEARCH;
  QUICK_COST = tab.CORPORATE_TREE_QUICK_SEARCH_COST;
  ({ CorporateTreeFlow } = await import('../corporate-tree-flow'));
  ({ useAccountCorporateTreeSearch } = await import('../account-corporate-tree-search'));
  ({ isCorporateTreeRunActive } = await import('../corporate-tree-search-panel'));
  const { LATAM_COUNTRIES } = await import('@/modules/prospect-batches/types');
  LATAM_CODES = LATAM_COUNTRIES.map((c) => c.code);
});

beforeEach(() => {
  started.length = 0;
  currentRuns = [];
  treeEnabled = true;
  document.body.innerHTML = '';
});
afterEach(() => rtl.cleanup());

describe('pestaña Árbol · botón «Buscar árbol»', () => {
  it('sin empresas relacionadas: mensaje corto, el botón y el costo (la pestaña ya no se esconde)', () => {
    const onSearch: { refresh: boolean }[] = [];
    rtl.render(
      <CorporateTreeTabContent state={{ kind: 'ready', data: EMPTY }} search={{ running: false, onSearch: (o) => onSearch.push(o) }} />,
    );
    assert.ok(rtl.screen.getByText(EMPTY_WITH_SEARCH));
    assert.equal(EMPTY_WITH_SEARCH, 'Esta empresa todavía no tiene empresas relacionadas. Rumbo puede buscar su grupo, filiales y otros países.');
    assert.ok(rtl.screen.getByText(QUICK_COST));
    assert.equal(QUICK_COST, '≈US$0,60 + 1 crédito (3 ramas, todos los países)');
    rtl.fireEvent.click(rtl.screen.getByRole('button', { name: 'Buscar árbol' }));
    assert.deepEqual(onSearch, [{ refresh: false }]);
  });

  it('con un árbol ya buscado en SellUp dice «Buscar de nuevo» y fuerza una búsqueda nueva', () => {
    const onSearch: { refresh: boolean }[] = [];
    rtl.render(
      <CorporateTreeTabContent state={{ kind: 'ready', data: WITH_TREE }} search={{ running: false, onSearch: (o) => onSearch.push(o) }} />,
    );
    assert.ok(rtl.screen.getByText('Árbol de Grupo Éxito'));
    rtl.fireEvent.click(rtl.screen.getByRole('button', { name: 'Buscar de nuevo' }));
    assert.deepEqual(onSearch, [{ refresh: true }]);
  });

  it('con una búsqueda de esa empresa en curso: «Buscando…», deshabilitado, no lanza otra', () => {
    const onSearch: { refresh: boolean }[] = [];
    rtl.render(
      <CorporateTreeTabContent state={{ kind: 'ready', data: EMPTY }} search={{ running: true, onSearch: (o) => onSearch.push(o) }} />,
    );
    const button = rtl.screen.getByTestId('corporate-tree-tab-search') as HTMLButtonElement;
    assert.match(button.textContent ?? '', /Buscando…/);
    assert.equal(button.disabled, true);
    rtl.fireEvent.click(button);
    assert.deepEqual(onSearch, []);
  });

  it('sin `search` (ficha de candidato) queda como antes: sin botón', () => {
    rtl.render(<CorporateTreeTabContent state={{ kind: 'ready', data: EMPTY }} />);
    assert.ok(rtl.screen.getByText('Esta empresa todavía no tiene empresas relacionadas.'));
    assert.equal(rtl.screen.queryByTestId('corporate-tree-tab-search'), null);
  });
});

describe('Rumbo «Árbol de [empresa]» al hacer clic', () => {
  it('empieza buscando: sin preguntas, con las 3 ramas y todos los países, y lanza UNA vez (modo estricto)', async () => {
    rtl.render(
      <React.StrictMode>
        <CorporateTreeFlow initialRoot={ROOT} autoLaunch />
      </React.StrictMode>,
    );
    await rtl.waitFor(() => assert.equal(started.length, 1));
    const [{ payload, concurrencyKey, title }] = started;
    assert.equal(title, 'Árbol · Grupo Éxito');
    assert.equal(concurrencyKey, 'tree:grupo éxito');
    assert.deepEqual(payload.branches, ['group', 'subsidiary', 'other_country']);
    assert.deepEqual(payload.countryCodes, LATAM_CODES);
    assert.equal(payload.rootAccountId, 'acc-1');
    assert.equal(payload.refresh, undefined);
    assert.equal(rtl.screen.queryByText('¿Qué ramas busco?'), null);
    assert.equal(rtl.screen.queryByText(/¿Busco el árbol de/), null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(started.length, 1, 'no lanza una segunda búsqueda');
  });

  it('«Buscar de nuevo» manda `refresh` (no reutiliza el árbol guardado)', async () => {
    rtl.render(<CorporateTreeFlow initialRoot={ROOT} autoLaunch refresh />);
    await rtl.waitFor(() => assert.equal(started.length, 1));
    assert.equal(started[0].payload.refresh, true);
  });

  it('el menú «Buscar con Rumbo IA» → «Buscar en árbol» sigue preguntando (sin autoLaunch)', async () => {
    rtl.render(<CorporateTreeFlow initialRoot={ROOT} />);
    assert.ok(rtl.screen.getAllByText('¿Qué ramas busco?').length > 0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(started.length, 0);
  });
});

describe('el candado por empresa y la recarga al terminar', () => {
  it('reconoce una búsqueda de árbol de la misma empresa en cola o en curso (sin importar mayúsculas)', () => {
    assert.equal(isCorporateTreeRunActive([run('queued')], 'GRUPO ÉXITO'), true);
    assert.equal(isCorporateTreeRunActive([run('running')], 'Grupo Éxito'), true);
    assert.equal(isCorporateTreeRunActive([run('succeeded')], 'Grupo Éxito'), false);
    assert.equal(isCorporateTreeRunActive([run('running', 'Otra')], 'Grupo Éxito'), false);
  });

  function Harness({ onReload, onState }: { onReload: () => void; onState: (s: { running: boolean | null }) => void }) {
    const reload = React.useCallback(() => onReload(), [onReload]);
    const { search } = useAccountCorporateTreeSearch({ root: ROOT, reload });
    onState({ running: search ? search.running : null });
    return null;
  }

  it('el botón se ve «Buscando…» mientras corre y la pestaña se recarga sola al terminar', () => {
    let reloads = 0;
    let last: { running: boolean | null } = { running: null };
    const onReload = () => {
      reloads += 1;
    };
    const onState = (s: { running: boolean | null }) => {
      last = s;
    };
    currentRuns = [run('running')];
    const view = rtl.render(<Harness onReload={onReload} onState={onState} />);
    assert.equal(last.running, true);
    assert.equal(reloads, 0);
    currentRuns = [run('succeeded')];
    view.rerender(<Harness onReload={onReload} onState={onState} />);
    assert.equal(last.running, false);
    assert.equal(reloads, 1);
  });

  it('con el Agente 1 · árbol apagado no hay botón', () => {
    treeEnabled = false;
    let last: { running: boolean | null } = { running: false };
    rtl.render(<Harness onReload={() => {}} onState={(s) => (last = s)} />);
    assert.equal(last.running, null);
  });
});

describe('las dos vistas montan el botón (estático)', () => {
  const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
  const read = (path: string) => readFileSync(join(SRC, path), 'utf8');

  it('ficha: pestaña siempre visible, botón y Rumbo al lado (la ficha no se cierra)', () => {
    const sheet = read('components/accounts/account-detail-sheet.tsx');
    assert.doesNotMatch(sheet, /corporateTree\.visible &&/);
    assert.match(sheet, /<TabsTrigger value="asociaciones">/);
    assert.match(sheet, /useAccountCorporateTreeSearch\(\{ root: treeRoot, reload: corporateTree\.reload, besideDetail: true \}\)/);
    // Propuesta 09-12: además, el nombre de cada empresa del árbol abre su ficha encima.
    assert.match(sheet, /<CorporateTreeTabContent state=\{corporateTree\.state\} search=\{treeSearch\.search\} onOpenCompany=\{openTreeCompany\} \/>/);
    assert.match(sheet, /\{treeSearch\.panel\}/);
  });

  it('página: pestaña siempre visible y el mismo botón', () => {
    const tabs = read('components/accounts/account-profile/account-page-tabs.tsx');
    assert.match(tabs, /useAccountCorporateTreeSearch\(\{ root: treeRoot, reload: corporateTree\.reload \}\)/);
    assert.match(tabs, /\{treeSearch\.panel\}/);
  });

  it('la ficha de candidato no cambia (sin botón)', () => {
    const candidate = read('components/prospect-batches/candidate-detail-sheet.tsx');
    // Sin «Buscar árbol» (sin `search`); propuesta 09-12: el nombre abre la ficha encima.
    assert.match(candidate, /<CorporateTreeTabContent state=\{corporateTree\.state\} onOpenCompany=\{openTreeCompany\} \/>/);
  });
});
