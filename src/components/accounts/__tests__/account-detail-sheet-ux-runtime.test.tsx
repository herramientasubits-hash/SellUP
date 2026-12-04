/**
 * UX-EMPRESAS-CONTACTOS — el panel de detalle de una empresa
 * (AccountDetailSheet) como se lee.
 *
 *   1. Cabecera con nombre y estado; debajo, un resumen de lo esencial
 *      (responsable, ubicación, sitio web, contactos) antes de las pestañas.
 *   2. Lo que está en el resumen no se repite en las secciones.
 *   3. El pie lleva lo secundario a la izquierda y la acción principal a la
 *      derecha.
 *   4. Si la empresa no se puede cargar, lo dice y ofrece reintentar (antes se
 *      quedaba girando para siempre).
 *
 * Acciones de servidor y subpaneles son dobles: sin red ni base de datos.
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
import { mapPackRow } from '@/server/agents/first-call/row-mappers';
import type { FirstCallPack } from '@/server/agents/first-call/types';

let render: (typeof import('@testing-library/react'))['render'];
let screen: (typeof import('@testing-library/react'))['screen'];
let within: (typeof import('@testing-library/react'))['within'];
let fireEvent: (typeof import('@testing-library/react'))['fireEvent'];
let waitFor: (typeof import('@testing-library/react'))['waitFor'];
let cleanup: (typeof import('@testing-library/react'))['cleanup'];

mock.module('next/navigation', {
  namedExports: { useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }) },
});
mock.module('sonner', {
  namedExports: { toast: { success: () => {}, warning: () => {}, error: () => {}, info: () => {} } },
});

const ACCOUNT = {
  id: 'acc-1',
  name: 'Acme',
  legal_name: 'Acme S.A.S.',
  website: 'https://acme.co',
  domain: 'acme.co',
  city: 'Bogotá',
  region: null,
  country: 'Colombia',
  country_code: 'CO',
  industry: 'Tecnología',
  company_size: null,
  tax_identifier: null,
  tax_identifier_type: null,
  source: 'manual',
  pipeline_status: 'ready_for_research',
  created_at: '2026-01-10T15:00:00.000Z',
  hubspot_company_id: null,
  notes: null as string | null,
  metadata: {},
  owner: { id: 'u1', full_name: 'Ana Ruiz', email: 'ana@sellup.co' },
  can_edit: false,
};

let accountToReturn: typeof ACCOUNT | null = ACCOUNT;
let loads = 0;
// Propuesta 03-12 — notas en línea: lo que recibe la acción y lo que responde.
let notesCalls: Array<{ accountId: string; notes: string }> = [];
let notesResult: { success: true; notes: string | null } | { success: false; error: string } | null = null;
mock.module('@/modules/accounts/actions', {
  namedExports: {
    getAccountById: async () => {
      loads += 1;
      return accountToReturn;
    },
    getAccountAudit: async () => [],
    getActiveUsers: async () => [],
    updateAccount: async () => ({ success: true }),
    archiveAccount: async () => ({ success: true }),
    saveAccountNotes: async (accountId: string, notes: string) => {
      notesCalls.push({ accountId, notes });
      return notesResult ?? { success: true, notes: notes.trim() || null };
    },
    // Al abrir la ficha se completan sus vacíos con HubSpot; aquí no llena nada.
    refreshAccountFromHubSpot: async () => false,
  },
});
mock.module('@/modules/contacts/actions', {
  namedExports: {
    getContactsByAccount: async () => [{ id: 'c1' }, { id: 'c2' }],
    getContactsSummary: async () => ({}),
  },
});
// Agente 3: el panel carga su estado con una acción de servidor; aquí se simula para
// aislar el panel (la real también llama a getAccountById y descuadraría `loads`).
let firstCallState: { enabled: boolean; brief: null; packs: FirstCallPack[] } = { enabled: false, brief: null, packs: [] };
mock.module('@/modules/speech/actions', {
  namedExports: {
    getFirstCallState: async () => firstCallState,
    getFirstCallProgress: async () => null,
    markFirstCallPackUsed: async () => ({ success: true }),
    discardFirstCallPack: async () => ({ success: true }),
    saveFirstCallScriptEdit: async () => ({ success: true }),
  },
});
mock.module('@/modules/contact-enrichment/account-run-history-actions', {
  namedExports: { getContactEnrichmentRunsByAccountId: async () => [] },
});
mock.module('@/components/contact-enrichment/account-agents-run-history', {
  namedExports: { AccountAgentsRunHistory: () => null },
});
mock.module('@/components/contact-enrichment/contact-enrichment-drawer', {
  namedExports: { ContactEnrichmentDrawer: () => null },
});
mock.module('@/components/contacts/contacts-tab', {
  namedExports: { ContactsTab: () => null },
});
mock.module('@/components/contacts/contact-detail-sheet', {
  namedExports: { ContactDetailSheet: () => null },
});
mock.module('@/components/accounts/account-edit-drawer', {
  namedExports: { AccountEditDrawer: () => null },
});

let AccountDetailSheet: (typeof import('../account-detail-sheet'))['AccountDetailSheet'];

before(async () => {
  ({ render, screen, within, fireEvent, waitFor, cleanup } = await import('@testing-library/react'));
  ({ AccountDetailSheet } = await import('../account-detail-sheet'));
});

beforeEach(() => {
  accountToReturn = ACCOUNT;
  loads = 0;
  notesCalls = [];
  notesResult = null;
  firstCallState = { enabled: false, brief: null, packs: [] };
});
afterEach(() => cleanup());

function renderSheet(onRequestEnrich: (company: unknown) => void = () => {}) {
  return render(
    <AccountDetailSheet accountId="acc-1" open onClose={() => {}} onRequestEnrich={onRequestEnrich} />,
  );
}

describe('Detalle de empresa — cabecera y resumen', () => {
  // Bryan 01-12: la pestaña del historial se llama «Rumbo», como en la página.
  it('la pestaña del historial se llama «Rumbo» (antes «Agentes»)', async () => {
    renderSheet();
    assert.ok(await screen.findByRole('tab', { name: /Rumbo/ }));
    assert.equal(screen.queryByRole('tab', { name: /Agentes/ }), null);
  });

  // Bryan 01-12: con Rumbo abierto al lado, la ficha sigue a la vista y deja de ser modal.
  it('con el panel de Rumbo abierto la ficha sigue abierta y usable', async () => {
    render(<AccountDetailSheet accountId="acc-1" open onClose={() => assert.fail('no se cierra')} agentPanelOpen />);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('heading', { name: 'Acme' });
    assert.ok(screen.getByRole('button', { name: 'Buscar con Rumbo IA' }));
  });

  it('la cabecera lleva el nombre y el estado', async () => {
    renderSheet();

    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('heading', { name: 'Acme' });
    assert.ok(within(dialog).getByText('Lista para investigar'));
  });

  it('resume lo esencial antes de las pestañas', async () => {
    renderSheet();

    const summary = await screen.findByRole('region', { name: 'Resumen de la empresa' });
    assert.ok(within(summary).getByText('Responsable'));
    assert.ok(within(summary).getByText('Ana Ruiz'));
    assert.ok(within(summary).getByText('Bogotá, Colombia'));
    assert.equal(within(summary).getByRole('link', { name: 'acme.co' }).getAttribute('href'), 'https://acme.co');
    assert.ok(within(summary).getByText('2'));
  });

  it('lo que está en el resumen no se repite en las secciones', async () => {
    renderSheet();
    await screen.findByRole('region', { name: 'Resumen de la empresa' });

    assert.equal(screen.getAllByText('Ubicación').length, 1);
    assert.equal(screen.getAllByText('Sitio web').length, 1);
    assert.equal(screen.queryByText('Estado pipeline'), null, 'el estado ya está en la cabecera');
    assert.equal(screen.queryByText('Owner'), null);
  });

  // Propuesta 03-12: sin permiso no hay controles ni la frase que mandaba al menú.
  it('sin notas y sin permiso: «Sin notas todavía.» y ningún control de edición', async () => {
    renderSheet();

    const notes = await screen.findByTestId('account-notes');
    assert.ok(within(notes).getByText('Sin notas todavía.'));
    assert.equal(screen.queryByText(/Añádelas con «Editar empresa»/), null);
    assert.equal(screen.queryByRole('button', { name: 'Editar notas' }), null);
    assert.equal(screen.queryByRole('button', { name: 'Agregar nota' }), null);
    assert.equal(screen.queryByRole('button', { name: 'Editar empresa' }), null);
    assert.equal(screen.queryAllByTestId('account-add-value').length, 0);
  });
});

describe('Detalle de empresa — notas en línea (propuesta 03-12)', () => {
  it('«Agregar nota» abre el área de texto y Guardar la deja escrita', async () => {
    accountToReturn = { ...ACCOUNT, can_edit: true };
    renderSheet();

    fireEvent.click(await screen.findByRole('button', { name: 'Agregar nota' }));
    const textarea = screen.getByRole('textbox', { name: 'Notas de la empresa' });
    fireEvent.change(textarea, { target: { value: '  Llamar en enero  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await waitFor(() => assert.ok(screen.getByText('Llamar en enero')));
    assert.deepEqual(notesCalls, [{ accountId: 'acc-1', notes: '  Llamar en enero  ' }]);
    assert.equal(screen.queryByRole('textbox', { name: 'Notas de la empresa' }), null);
  });

  it('el lápiz edita las notas existentes; vaciarlas y guardar las borra', async () => {
    accountToReturn = { ...ACCOUNT, can_edit: true, notes: 'Cliente piloto' };
    renderSheet();

    fireEvent.click(await screen.findByRole('button', { name: 'Editar notas' }));
    const textarea = screen.getByRole('textbox', { name: 'Notas de la empresa' }) as HTMLTextAreaElement;
    assert.equal(textarea.value, 'Cliente piloto');
    fireEvent.change(textarea, { target: { value: '' } });
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });

    await waitFor(() => assert.ok(screen.getByText('Sin notas todavía.')));
    assert.deepEqual(notesCalls, [{ accountId: 'acc-1', notes: '' }]);
  });

  it('Esc cancela sin guardar', async () => {
    accountToReturn = { ...ACCOUNT, can_edit: true, notes: 'Cliente piloto' };
    renderSheet();

    fireEvent.click(await screen.findByRole('button', { name: 'Editar notas' }));
    const textarea = screen.getByRole('textbox', { name: 'Notas de la empresa' });
    fireEvent.change(textarea, { target: { value: 'otra cosa' } });
    fireEvent.keyDown(textarea, { key: 'Escape' });

    assert.ok(screen.getByText('Cliente piloto'));
    assert.equal(notesCalls.length, 0);
  });

  it('si falla, se queda editando con el mensaje', async () => {
    accountToReturn = { ...ACCOUNT, can_edit: true };
    notesResult = { success: false, error: 'Solo puede editar esta empresa su responsable, su líder o un administrador.' };
    renderSheet();

    fireEvent.click(await screen.findByRole('button', { name: 'Agregar nota' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Notas de la empresa' }), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    assert.match((await screen.findByRole('alert')).textContent ?? '', /Solo puede editar/);
    assert.ok(screen.getByRole('textbox', { name: 'Notas de la empresa' }));
  });

  it('con cambios sin guardar, cambiar de pestaña pide confirmar', async () => {
    accountToReturn = { ...ACCOUNT, can_edit: true, notes: 'Cliente piloto' };
    renderSheet();

    fireEvent.click(await screen.findByRole('button', { name: 'Editar notas' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Notas de la empresa' }), { target: { value: 'a medias' } });
    fireEvent.click(screen.getByRole('tab', { name: /Actividad/ }));

    assert.ok(await screen.findByText('¿Descartar las notas sin guardar?'));
    // Tras el diálogo el resto queda inerte (oculto a lectores), pero sigue en Resumen, editando.
    const textarea = screen.getByRole('textbox', { name: 'Notas de la empresa', hidden: true }) as HTMLTextAreaElement;
    assert.equal(textarea.value, 'a medias');
  });

  it('con permiso: lápiz en «Datos de la empresa» y «Agregar» en lo vacío', async () => {
    accountToReturn = { ...ACCOUNT, can_edit: true };
    renderSheet();

    assert.ok(await screen.findByRole('button', { name: 'Editar empresa' }));
    assert.ok(screen.getByRole('button', { name: 'Agregar LinkedIn' }));
    assert.ok(screen.getByRole('button', { name: 'Agregar otros dominios' }));
    assert.ok(screen.getByRole('button', { name: 'Agregar ID fiscal' }));
    assert.ok(screen.getByRole('button', { name: 'Agregar tamaño' }));
  });
});

describe('Detalle de empresa — pie', () => {
  // Feedback 04-12: un solo botón «Buscar con Rumbo IA» con todo lo que Rumbo puede buscar.
  it('lo secundario a la izquierda y «Buscar con Rumbo IA» a la derecha, como primaria', async () => {
    const requested: unknown[] = [];
    renderSheet((company) => requested.push(company));

    const primary = await screen.findByRole('button', { name: 'Buscar con Rumbo IA' });
    const more = screen.getByRole('button', { name: 'Más acciones de la empresa' });
    assert.equal(primary.getAttribute('data-variant'), 'ai');
    assert.ok(
      more.compareDocumentPosition(primary) & window.Node.DOCUMENT_POSITION_FOLLOWING,
      'el menú va antes que la primaria',
    );

    fireEvent.click(primary);
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Buscar contactos/ }));
    assert.equal(requested.length, 1);
  });

  it('una empresa archivada no ofrece buscar contactos', async () => {
    accountToReturn = { ...ACCOUNT, pipeline_status: 'archived' };
    renderSheet();

    await screen.findByRole('region', { name: 'Resumen de la empresa' });
    assert.equal(screen.queryByRole('button', { name: 'Buscar contactos con Rumbo IA' }), null);
  });
});

describe('Detalle de empresa — Agente 3 (primera llamada)', () => {
  it('con la bandera apagada no ofrece nada: ni botón ni pestaña con acción', async () => {
    renderSheet();
    await screen.findByRole('region', { name: 'Resumen de la empresa' });
    assert.equal(screen.queryByRole('button', { name: 'Preparar primer contacto con Rumbo IA' }), null);
  });

  // Feedback 04-12: «⋯» · «Buscar con Rumbo IA» (principal), y dentro del menú «Preparar primer contacto».
  it('con la bandera encendida el pie va «⋯» · «Buscar con Rumbo IA», con «Preparar primer contacto» en el menú', async () => {
    firstCallState = { enabled: true, brief: null, packs: [] };
    renderSheet();

    const search = await screen.findByRole('button', { name: 'Buscar con Rumbo IA' });
    assert.equal(search.getAttribute('data-variant'), 'ai');
    const more = screen.getByRole('button', { name: 'Más acciones de la empresa' });
    assert.ok(more.compareDocumentPosition(search) & window.Node.DOCUMENT_POSITION_FOLLOWING);
    // En el mismo grupo, alineado a la derecha.
    const group = screen.getByTestId('account-sheet-actions');
    assert.ok(group.contains(more) && group.contains(search));
    assert.match(group.className, /ml-auto/);
    // Una sola pestaña para la investigación y las preparaciones.
    assert.ok(screen.getByRole('tab', { name: /Primer contacto/ }));
    assert.equal(screen.queryByRole('tab', { name: /Inteligencia/ }), null);
    assert.equal(screen.queryByRole('tab', { name: /Primera llamada/ }), null);
    fireEvent.click(search);
    assert.ok(await screen.findByRole('menuitem', { name: /^Preparar primer contacto/ }));
    assert.ok(screen.getByRole('menuitem', { name: /^Buscar contactos/ }));
  });

  it('con preparaciones hechas, el botón dice «Nueva preparación»', async () => {
    firstCallState = {
      enabled: true,
      brief: null,
      packs: [mapPackRow({ id: 'p1', account_id: ACCOUNT.id, status: 'draft', channel: 'call', goal: 'book_meeting', created_at: '2026-10-18T01:54:00Z', pack: {} })],
    };
    renderSheet();

    fireEvent.click(await screen.findByRole('button', { name: 'Buscar con Rumbo IA' }));
    assert.ok(await screen.findByRole('menuitem', { name: /^Nueva preparación/ }));
    assert.equal(screen.queryByRole('menuitem', { name: /^Preparar primer contacto/ }), null);
  });

  it('una empresa archivada no ofrece preparar el primer contacto', async () => {
    firstCallState = { enabled: true, brief: null, packs: [] };
    accountToReturn = { ...ACCOUNT, pipeline_status: 'archived' };
    renderSheet();

    await screen.findByRole('region', { name: 'Resumen de la empresa' });
    assert.equal(screen.queryByRole('button', { name: 'Preparar primer contacto con Rumbo IA' }), null);
  });
});

describe('Detalle de empresa — si no se puede cargar', () => {
  it('lo dice y permite reintentar, en vez de quedarse cargando', async () => {
    accountToReturn = null;
    renderSheet();

    assert.ok(await screen.findByText('No pudimos cargar esta empresa'));
    assert.equal(loads, 1);

    accountToReturn = ACCOUNT;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

    await screen.findByRole('region', { name: 'Resumen de la empresa' });
    assert.equal(loads, 2);
    await waitFor(() => assert.equal(screen.queryByText('No pudimos cargar esta empresa'), null));
  });
});
