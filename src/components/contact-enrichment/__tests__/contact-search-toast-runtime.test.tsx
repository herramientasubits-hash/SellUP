/**
 * Bryan 01-12 — aviso de búsqueda terminada en dos bloques: el texto a lo ancho y los
 * botones en su propia fila, debajo. Contrato RUNTIME con el `ThemaToaster` real.
 */

import '../../settings/__tests__/jsdom-bootstrap';

import * as React from 'react';
import { describe, it, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';

let render: (typeof import('@testing-library/react'))['render'];
let act: (typeof import('@testing-library/react'))['act'];
let waitFor: (typeof import('@testing-library/react'))['waitFor'];
let cleanup: (typeof import('@testing-library/react'))['cleanup'];
let ThemaToaster: (typeof import('../../feedback/thema-toaster'))['ThemaToaster'];
let client: typeof import('@/modules/contact-enrichment/contact-search-runs-client');
let toast: (typeof import('sonner'))['toast'];

const h = React.createElement;

before(async () => {
  (globalThis as unknown as Record<string, unknown>).matchMedia ??= () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
  (window as unknown as Record<string, unknown>).matchMedia ??= (globalThis as unknown as Record<string, unknown>).matchMedia;
  ({ render, act, waitFor, cleanup } = await import('@testing-library/react'));
  ({ ThemaToaster } = await import('../../feedback/thema-toaster'));
  client = await import('@/modules/contact-enrichment/contact-search-runs-client');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ({ toast } = require('sonner') as typeof import('sonner'));
});

afterEach(() => {
  act(() => {
    toast.dismiss();
  });
  cleanup();
});

const LINES = '0 contactos aprobados | 0 contactos nuevos\n2 contactos por aprobar | 0 encontrados, 2 de ejecuciones anteriores';

async function show(notice: Parameters<typeof client.showContactSearchNotice>[0]): Promise<HTMLElement> {
  render(h(ThemaToaster));
  act(() => {
    client.showContactSearchNotice(notice);
  });
  return waitFor(() => {
    const node = document.querySelector('[data-contact-search-toast]');
    assert.ok(node, 'el aviso debe pintarse');
    return node as HTMLElement;
  });
}

describe('aviso de búsqueda terminada: botones debajo del texto', () => {
  it('una empresa con algo por revisar: texto completo y los dos botones en una fila debajo', async () => {
    const node = await show({
      kind: 'success',
      title: 'La Flor de Mayo S.A.S. Comercializadora Internacional de Flores',
      description: LINES,
      review: true,
      reviewAccountId: 'acc-1',
    });
    const title = node.querySelector('[data-contact-search-toast-title]') as HTMLElement;
    const description = node.querySelector('[data-contact-search-toast-description]') as HTMLElement;
    const actions = node.querySelector('[data-contact-search-toast-actions]') as HTMLElement;
    assert.match(title.className, /truncate/, 'el nombre va en una línea con elipsis');
    assert.equal(title.getAttribute('title'), 'La Flor de Mayo S.A.S. Comercializadora Internacional de Flores');
    assert.equal(description.textContent, LINES);
    assert.doesNotMatch(description.className, /line-clamp/);
    assert.ok(actions, 'los botones van en su propio bloque');
    // El bloque de botones es hermano del texto (debajo), no de la fila del icono y la X.
    assert.equal(actions.parentElement, description.parentElement);
    assert.equal(description.nextElementSibling, actions);
    const buttons = [...actions.querySelectorAll('button')].map((b) => b.textContent);
    assert.deepEqual(buttons, [client.CONTACT_SEARCH_REVIEW_ACCOUNT_LABEL, client.CONTACT_SEARCH_REVIEW_QUEUE_LABEL]);
    const [primary, secondary] = [...actions.querySelectorAll('button')];
    assert.equal(primary.getAttribute('data-variant'), 'default');
    assert.equal(secondary.getAttribute('data-variant'), 'outline');
  });

  it('lote: un solo botón, sin hueco vacío', async () => {
    const node = await show({ kind: 'success', title: 'Lote de HubSpot IDs', description: LINES, review: true, reviewAccountId: null });
    const buttons = [...node.querySelectorAll('[data-contact-search-toast-actions] button')].map((b) => b.textContent);
    assert.deepEqual(buttons, [client.CONTACT_SEARCH_REVIEW_QUEUE_LABEL]);
  });

  it('sin nada por revisar: sin fila de botones', async () => {
    const node = await show({ kind: 'success', title: 'Acme', description: LINES, review: false, reviewAccountId: null });
    assert.equal(node.querySelector('[data-contact-search-toast-actions]'), null);
  });

  it('error: motivo completo, sin botones', async () => {
    const motivo = 'No pudimos buscar contactos: el proveedor no respondió a tiempo, vuelve a intentarlo en unos minutos.';
    const node = await show({ kind: 'error', title: 'Acme', description: motivo, review: false, reviewAccountId: null });
    assert.equal(node.getAttribute('role'), 'alert');
    assert.equal(node.querySelector('[data-contact-search-toast-description]')?.textContent, motivo);
    assert.equal(node.querySelector('[data-contact-search-toast-actions]'), null);
  });

  it('la X arriba a la derecha cierra el aviso', async () => {
    const node = await show({ kind: 'success', title: 'Acme', description: LINES, review: true, reviewAccountId: 'acc-1' });
    const close = node.querySelector('button[aria-label="Cerrar aviso"]') as HTMLButtonElement;
    assert.ok(close);
    assert.equal(close.parentElement, node, 'la X va en la fila de arriba, fuera del bloque de texto');
    act(() => {
      close.click();
    });
    await waitFor(() => {
      const li = document.querySelector('[data-sonner-toast]');
      assert.ok(!li || li.getAttribute('data-removed') === 'true');
    });
  });
});
