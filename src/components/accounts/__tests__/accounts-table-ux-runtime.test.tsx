/**
 * UX-EMPRESAS-CONTACTOS — la tabla «Empresas» (AccountsDataTableClient) como
 * se usa: indicadores que filtran, vacíos que dicen qué hacer, celdas con la
 * misma voz que el resto de tablas, menú de estado explícito y vista «Lista».
 *
 * Las acciones de servidor y los drawers son dobles: sin red ni base de datos.
 */

import { JSDOM } from 'jsdom';

// ── jsdom bootstrap (node:test has no DOM environment) ────────────────────────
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
for (const proto of [dom.window.HTMLElement.prototype, dom.window.Element.prototype]) {
  const p = proto as unknown as Record<string, unknown>;
  if (typeof p.hasPointerCapture !== 'function') p.hasPointerCapture = () => false;
  if (typeof p.setPointerCapture !== 'function') p.setPointerCapture = () => {};
  if (typeof p.releasePointerCapture !== 'function') p.releasePointerCapture = () => {};
  if (typeof p.scrollIntoView !== 'function') p.scrollIntoView = () => {};
}

import * as React from 'react';
import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { AccountListItem } from '@/modules/accounts/types';

let render: (typeof import('@testing-library/react'))['render'];
let screen: (typeof import('@testing-library/react'))['screen'];
let within: (typeof import('@testing-library/react'))['within'];
let fireEvent: (typeof import('@testing-library/react'))['fireEvent'];
let cleanup: (typeof import('@testing-library/react'))['cleanup'];

mock.module('next/navigation', {
  namedExports: { useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }) },
});

const statusChanges: Array<{ id: string; status: unknown }> = [];
mock.module('@/modules/accounts/actions', {
  namedExports: {
    updateAccount: async (id: string, patch: { pipeline_status?: unknown }) => {
      statusChanges.push({ id, status: patch.pipeline_status });
      return { success: true };
    },
    archiveAccount: async () => ({ success: true }),
  },
});

let detailOpenFor: string | null = null;
mock.module('@/components/accounts/account-detail-sheet', {
  namedExports: {
    AccountDetailSheet: (props: { accountId: string | null; open: boolean }) => {
      detailOpenFor = props.open ? props.accountId : null;
      return null;
    },
  },
});
mock.module('@/components/accounts/account-edit-drawer', {
  namedExports: { AccountEditDrawer: () => null },
});
mock.module('@/components/contact-enrichment/contact-enrichment-drawer', {
  namedExports: { ContactEnrichmentDrawer: () => null },
});
// Propuesta 17-12 — en cuáles de las marcadas puede buscar contactos (acción de servidor).
mock.module('@/modules/contact-enrichment/actions', {
  namedExports: {
    readContactSearchAccessAction: async (ids: string[]) => ({ success: true, allowedAccountIds: ids }),
  },
});
mock.module('@/components/contact-enrichment/bulk-contact-enrichment-drawer', {
  namedExports: { BulkContactEnrichmentDrawer: () => null },
});

let AccountsDataTableClient: (typeof import('../accounts-data-table-client'))['AccountsDataTableClient'];
let NavAccessProvider: (typeof import('@/components/layout/nav-access-context'))['NavAccessProvider'];

function account(overrides: Partial<AccountListItem>): AccountListItem {
  return {
    id: 'a',
    name: 'Acme',
    country: 'Colombia',
    country_code: 'CO',
    industry: 'Tecnología',
    website: null,
    domain: 'acme.co',
    pipeline_status: 'new',
    source: 'manual',
    created_at: '2026-01-10T15:00:00.000Z',
    owner_id: 'u1',
    owner_name: 'Ana Ruiz',
    ...overrides,
  };
}

// El siguiente paso lo calcula la página (dueña 18-10: «Nueva» en casi todas no decía nada).
const ACCOUNTS = [
  account({ id: 'a1', name: 'Acme', pipeline_status: 'new', next_step: 'find_contacts' }),
  account({ id: 'a2', name: 'Beta', pipeline_status: 'ready_for_research', country_code: 'MX', domain: null, next_step: 'prepare_first_contact' }),
  account({ id: 'a3', name: 'Gamma', pipeline_status: 'ready_for_outreach', country_code: null, industry: null, owner_name: null, owner_id: null, next_step: 'make_first_contact' }),
  account({ id: 'a4', name: 'Delta', pipeline_status: 'ready_for_outreach', source: 'agent_1', next_step: 'make_first_contact' }),
];

before(async () => {
  ({ render, screen, within, fireEvent, cleanup } = await import('@testing-library/react'));
  ({ AccountsDataTableClient } = await import('../accounts-data-table-client'));
  ({ NavAccessProvider } = await import('@/components/layout/nav-access-context'));
});

beforeEach(() => {
  statusChanges.length = 0;
  detailOpenFor = null;
  window.localStorage.clear();
});
afterEach(() => cleanup());

function rowNames(): string[] {
  return Array.from(document.querySelectorAll('tbody tr'))
    .map((row) => row.querySelector('button[title]')?.textContent ?? '')
    .filter(Boolean);
}

function indicators(): HTMLElement {
  return screen.getByRole('group', { name: 'Indicadores de empresas' });
}

function renderTable(accounts: AccountListItem[] = ACCOUNTS, { isAdmin = false }: { isAdmin?: boolean } = {}) {
  return render(
    <NavAccessProvider value={{ isAdmin, roleKey: isAdmin ? 'admin' : 'seller_bd' }}>
      <AccountsDataTableClient accounts={accounts} users={[]} />
    </NavAccessProvider>,
  );
}

describe('Empresas — los indicadores son filtros de un toque', () => {
  it('cada siguiente paso clave es un botón con su recuento', () => {
    renderTable();

    const group = within(indicators());
    assert.match(group.getByRole('button', { name: /Buscar contactos/ }).textContent ?? '', /1/);
    assert.match(group.getByRole('button', { name: /Preparar primer contacto/ }).textContent ?? '', /1/);
    assert.match(group.getByRole('button', { name: /Hacer el primer contacto/ }).textContent ?? '', /2/);
  });

  it('pulsar uno deja solo esas empresas; pulsarlo otra vez las devuelve todas', () => {
    renderTable();
    const button = () => within(indicators()).getByRole('button', { name: /Hacer el primer contacto/ });

    fireEvent.click(button());
    assert.deepEqual(rowNames(), ['Gamma', 'Delta']);
    assert.equal(button().getAttribute('aria-pressed'), 'true');
    assert.ok(screen.getByText('Empresas · Hacer el primer contacto'));

    fireEvent.click(button());
    assert.equal(rowNames().length, 4);
    assert.equal(button().getAttribute('aria-pressed'), 'false');
  });

  it('la tabla no repite una descripción bajo su título', () => {
    renderTable();

    assert.ok(screen.getByText('Listado de empresas'));
    assert.equal(screen.queryByText('Empresas, pipeline, fuente y estado.'), null);
  });
});

describe('Empresas — vacíos', () => {
  it('sin empresas no repite las acciones de la pantalla (Rumbo y «Agregar empresa» ya están) ni pinta indicadores', () => {
    renderTable([]);

    assert.ok(screen.getByText('Todavía no hay empresas'));
    const empty = screen.getByText('Todavía no hay empresas').closest('[data-slot="empty"]') as HTMLElement;
    assert.equal(within(empty).queryAllByRole('button').length, 0);
    assert.equal(within(empty).queryAllByRole('link').length, 0);
    assert.equal(screen.queryByRole('group', { name: 'Indicadores de empresas' }), null);
  });

  it('un indicador sin filas lo dice y ofrece quitarlo', () => {
    renderTable(ACCOUNTS.slice(1));

    fireEvent.click(within(indicators()).getByRole('button', { name: /Buscar contactos/ }));
    assert.ok(screen.getByText('Nada en «Buscar contactos»'));
    assert.equal(screen.queryByText('Todavía no hay empresas'), null, 'no se hace pasar por lista vacía');

    fireEvent.click(screen.getByRole('button', { name: 'Quitar filtro' }));
    assert.equal(rowNames().length, 3);
  });
});

describe('Empresas — celdas', () => {
  it('el país lleva nombre completo; lo que falta es una raya con nombre', () => {
    renderTable();

    assert.ok(screen.getAllByText('Colombia').length >= 1);
    assert.ok(screen.getByText('México'));
    for (const label of ['Sin país', 'Sin industria', 'Sin responsable', 'Sin dominio']) {
      assert.ok(screen.getByText(label), label);
    }
  });

  it('el dominio es un enlace externo que no abre el detalle', () => {
    renderTable();

    const link = screen.getAllByRole('link', { name: /Abrir el sitio web de Acme/ })[0];
    assert.equal(link.getAttribute('href'), 'https://acme.co');
    link.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(link);
    assert.equal(detailOpenFor, null);
  });

  it('solo el siguiente paso va en chip (sin el agente al lado); la fuente es texto', () => {
    renderTable();

    const row = screen.getByRole('button', { name: 'Delta' }).closest('tr');
    assert.ok(row);
    assert.equal(within(row).getByText('Hacer el primer contacto').getAttribute('data-slot'), 'badge');
    assert.equal(within(row).queryByText(/Agente \d/), null);
    assert.equal(row.querySelectorAll('[data-slot="badge"]').length, 1);
  });

  it('el nombre abre el detalle', () => {
    renderTable();

    fireEvent.click(screen.getByRole('button', { name: 'Beta' }));
    assert.equal(detailOpenFor, 'a2');
  });
});

describe('Empresas — el estado no se cambia a mano', () => {
  it('el menú de la fila no ofrece cambiar el estado: lo mueven los agentes', async () => {
    // «Menú en cada fila» (Configurar tabla): las mismas entradas que el clic derecho.
    window.localStorage.setItem('sellup:table:accounts', JSON.stringify({ rowControl: 'menu' }));
    renderTable(ACCOUNTS, { isAdmin: true });

    fireEvent.click(screen.getByRole('button', { name: 'Acciones de Acme' }));

    await screen.findByRole('menuitem', { name: 'Editar empresa' });
    assert.equal(screen.queryByRole('menuitem', { name: /Marcar como/ }), null);
    // Propuesta 03-12: «Cambiar estado» es el estado COMERCIAL (No contesta, No le interesa…),
    // que abre «Mover a…»; el estado del pipeline sigue sin cambiarse a mano.
    assert.ok(screen.getByRole('menuitem', { name: 'Cambiar estado' }));
    assert.ok(screen.getByRole('menuitem', { name: 'Mover a una vista tuya' }));
    assert.ok(screen.getByRole('menuitem', { name: 'Archivar empresa' }));
    assert.deepEqual(statusChanges, []);
  });

  it('archivar también se le ofrece a un vendedor: cada quien archiva lo de su alcance (dueña 25-11)', async () => {
    window.localStorage.setItem('sellup:table:accounts', JSON.stringify({ rowControl: 'menu' }));
    renderTable();

    fireEvent.click(screen.getByRole('button', { name: 'Acciones de Acme' }));

    await screen.findByRole('menuitem', { name: 'Editar empresa' });
    assert.ok(screen.getByRole('menuitem', { name: 'Archivar empresa' }));
  });
});

describe('Empresas — vista «Lista»', () => {
  it('pinta cada empresa como fila de lista con su siguiente paso', () => {
    window.localStorage.setItem('sellup:table:accounts', JSON.stringify({ view: 'list' }));
    renderTable();

    assert.equal(document.querySelector('table'), null);
    const items = screen.getAllByRole('listitem');
    assert.equal(items.length, 4);
    const first = within(items[0]);
    assert.ok(first.getByRole('button', { name: 'Acme' }));
    assert.ok(first.getByText('Colombia · Tecnología · acme.co'));
    assert.ok(first.getByText('Buscar contactos'));
    assert.ok(first.getByRole('checkbox', { name: 'Seleccionar Acme' }));
  });
});

describe('Rumbo desde la barra: «¿Qué hacemos?» con las empresas marcadas (dueña 20-10)', () => {
  it('con una empresa: contactos y primer contacto, más las cuatro «para una empresa» (D1)', async () => {
    const { chooserCopy } = await import('../accounts-agent-chooser');
    const copy = chooserCopy([{ name: 'Davivienda' }], 'none', true, { corporateTree: true, suppliers: true, singleHasHubSpot: true });
    assert.match(copy.intro, /¿Qué hacemos con Davivienda\?/);
    assert.deepEqual(copy.options.map((o) => o.value), ['contacts', 'first-contact', 'corporate_tree', 'competitors', 'suppliers', 'hubspot_enrichment']);
    // Sin HubSpot no hay qué enriquecer; sin las banderas no hay árbol ni proveedores; archivada, ninguno.
    assert.deepEqual(chooserCopy([{ name: 'D' }], 'none', true).options.map((o) => o.value), ['contacts', 'first-contact', 'competitors']);
    assert.deepEqual(
      chooserCopy([{ name: 'D' }], 'none', false, { corporateTree: true, singleHasHubSpot: true, singleArchived: true }).options.map((o) => o.value),
      ['contacts'],
    );
  });

  it('con varias: contactos, árbol, competidores, proveedores (con su bandera) y enriquecer, en lote', async () => {
    const { chooserCopy } = await import('../accounts-agent-chooser');
    const many = chooserCopy([{ name: 'A' }, { name: 'B' }], 'none', true, { corporateTree: true, suppliers: true });
    assert.match(many.intro, /Tienes 2 empresas marcadas\. ¿Qué hacemos con todas\?/);
    assert.deepEqual(many.options.map((o) => o.value), ['contacts', 'corporate_tree', 'competitors', 'suppliers', 'hubspot_enrichment']);
    assert.match(many.options[0].description, /2 empresas, en lote/);
    const noFlags = chooserCopy([{ name: 'A' }, { name: 'B' }], 'none', true);
    assert.deepEqual(noFlags.options.map((o) => o.value), ['contacts', 'competitors', 'hubspot_enrichment']);
  });

  it('contactos según el rol en cada empresa (D3): avisa las que se saltan; sin ninguna, no sale', async () => {
    const { chooserCopy } = await import('../accounts-agent-chooser');
    const companies = [{ name: 'A' }, { name: 'B' }, { name: 'C' }];
    const mixed = chooserCopy(companies, 'none', true, { contactAccess: { allowed: 1, skippedNames: ['B', 'C'] } });
    assert.equal(mixed.options[0].value, 'contacts');
    assert.equal(mixed.options[0].description, 'Busco contactos de 1 empresa · 2 no te corresponden y se saltan (B, C).');
    const all = chooserCopy(companies, 'none', true, { contactAccess: { allowed: 3, skippedNames: [] } });
    assert.match(all.options[0].description, /3 empresas, en lote/);
    const none = chooserCopy(companies, 'none', true, { contactAccess: { allowed: 0, skippedNames: ['A', 'B', 'C'] } });
    assert.ok(!none.options.some((o) => o.value === 'contacts'));
  });

  it('sin nada marcado, el de siempre (prospectar, contactos, primer contacto)', async () => {
    const { chooserCopy } = await import('../accounts-agent-chooser');
    assert.deepEqual(chooserCopy(undefined, 'available', true).options.map((o) => o.value), ['prospect', 'contacts', 'first-contact']);
  });
});

