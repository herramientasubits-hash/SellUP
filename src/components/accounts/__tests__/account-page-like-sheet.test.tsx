/**
 * Propuesta 03-12 — «Página de empresa igual a la ficha».
 *
 *  1. Piezas compartidas (`account-profile/`): «Agregar» donde falta un dato abre «Editar empresa»
 *     con el foco en ese campo; sin permiso no hay controles y los vacíos muestran «—».
 *  2. La página usa las mismas piezas, suma Árbol y Comentarios, y no repite datos entre la franja
 *     y las tarjetas.
 */

import { JSDOM } from 'jsdom';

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
{
  const target = globalThis as unknown as Record<string, unknown>;
  const source = dom.window as unknown as Record<string, unknown>;
  for (const prop of Object.getOwnPropertyNames(dom.window)) {
    if (prop in target) continue;
    const descriptor = Object.getOwnPropertyDescriptor(source, prop);
    if (descriptor) Object.defineProperty(target, prop, descriptor);
  }
}

import * as React from 'react';
import { describe, it, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACCOUNT_EDIT_REQUEST_EVENT,
  type AccountEditRequestDetail,
} from '@/modules/accounts/account-edit-request-link';

let render: (typeof import('@testing-library/react'))['render'];
let screen: (typeof import('@testing-library/react'))['screen'];
let fireEvent: (typeof import('@testing-library/react'))['fireEvent'];
let cleanup: (typeof import('@testing-library/react'))['cleanup'];
let AccountKeyFacts: (typeof import('../account-profile/account-key-facts'))['AccountKeyFacts'];
let AccountCompanyDataCard: (typeof import('../account-profile/account-company-data-card'))['AccountCompanyDataCard'];

before(async () => {
  ({ render, screen, fireEvent, cleanup } = await import('@testing-library/react'));
  ({ AccountKeyFacts } = await import('../account-profile/account-key-facts'));
  ({ AccountCompanyDataCard } = await import('../account-profile/account-company-data-card'));
});
afterEach(() => cleanup());

// Bass Guatemala, como en los criterios de aceptación: sin LinkedIn, otros dominios ni ID fiscal.
const BASS = {
  id: 'acc-bass',
  owner: { id: 'u1', full_name: 'Ana Ruiz', email: 'ana@sellup.co' },
  city: null,
  region: null,
  country: 'Guatemala',
  website: 'https://bass.com.gt',
  domain: 'bass.com.gt',
  additional_domains: [] as string[],
  linkedin_url: null,
  industry: 'Retail',
  company_size: null,
  tax_identifier: null,
  tax_identifier_type: null,
  source: 'manual' as const,
  hubspot_company_id: '123',
  created_at: '2026-01-10T15:00:00.000Z',
  can_edit: true,
};

function captureEditRequests(): { fields: Array<string | null>; stop: () => void } {
  const fields: Array<string | null> = [];
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<AccountEditRequestDetail>).detail;
    fields.push(detail.field);
    detail.handled = true; // como el menú «⋯» de la página
  };
  window.addEventListener(ACCOUNT_EDIT_REQUEST_EVENT, listener);
  return { fields, stop: () => window.removeEventListener(ACCOUNT_EDIT_REQUEST_EVENT, listener) };
}

describe('Piezas compartidas — con permiso', () => {
  it('«Agregar» de LinkedIn, otros dominios e ID fiscal abren «Editar empresa» con el foco en su campo', () => {
    const requests = captureEditRequests();
    try {
      render(
        <>
          <AccountKeyFacts account={BASS} contactsCount={3} decisionMakers={1} />
          <AccountCompanyDataCard account={BASS} surface="page" showTracking={false} />
        </>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Agregar LinkedIn' }));
      fireEvent.click(screen.getByRole('button', { name: 'Agregar otros dominios' }));
      fireEvent.click(screen.getByRole('button', { name: 'Agregar ID fiscal' }));
      fireEvent.click(screen.getByRole('button', { name: 'Editar empresa' }));
      assert.deepEqual(requests.fields, ['linkedin', 'additional_domains', 'tax_identifier', null]);
    } finally {
      requests.stop();
    }
  });

  it('la franja trae Sitio web, Otros dominios y LinkedIn; los contactos con sus decisores', () => {
    render(<AccountKeyFacts account={BASS} contactsCount={3} decisionMakers={1} />);
    for (const label of ['Responsable', 'Ubicación', 'Sitio web', 'Otros dominios', 'LinkedIn', 'Contactos']) {
      assert.ok(screen.getByText(label), label);
    }
    assert.equal(screen.queryByText('Industria'), null, 'Industria va en «Datos de la empresa»');
    assert.ok(screen.getByText(/1 decisor/));
  });

  it('en la página, «Datos de la empresa» no repite Fuente, HubSpot ni Creada (van en Seguimiento)', () => {
    render(<AccountCompanyDataCard account={BASS} surface="page" showTracking={false} />);
    assert.ok(screen.getByText('Industria'));
    for (const label of ['Fuente', 'HubSpot', 'Creada']) assert.equal(screen.queryByText(label), null, label);
  });
});

describe('Piezas compartidas — sin permiso', () => {
  it('no hay lápiz ni «Agregar»; los vacíos muestran «—»', () => {
    const readOnly = { ...BASS, can_edit: false };
    render(
      <>
        <AccountKeyFacts account={readOnly} contactsCount={0} />
        <AccountCompanyDataCard account={readOnly} surface="page" showTracking={false} />
      </>,
    );
    assert.equal(screen.queryAllByTestId('account-add-value').length, 0);
    assert.equal(screen.queryByRole('button', { name: 'Editar empresa' }), null);
    assert.ok(screen.getAllByText('—').length >= 4, 'LinkedIn, otros dominios, tamaño e ID fiscal');
  });
});

describe('Página de empresa (estático)', () => {
  const page = readFileSync('src/app/(sellup)/accounts/[accountId]/page.tsx', 'utf8');
  const tabs = readFileSync('src/components/accounts/account-profile/account-page-tabs.tsx', 'utf8');
  const sheet = readFileSync('src/components/accounts/account-detail-sheet.tsx', 'utf8');

  it('usa las mismas piezas que la ficha', () => {
    for (const piece of [
      '<AccountKeyFacts',
      '<AccountCompanyDataCard',
      '<AccountPageNotesCard',
      '<AccountPageRecentActivity',
      '<AccountLegalValidation',
      '<AccountCommentsProvider',
    ]) {
      assert.ok(page.includes(piece), piece);
    }
    for (const piece of ['<AccountKeyFacts', '<AccountCompanyDataCard', '<AccountNotesCard', '<AccountRecentActivity', '<AccountLegalValidation']) {
      assert.ok(sheet.includes(piece), `ficha: ${piece}`);
    }
  });

  it('pestañas Árbol (siempre, con «Buscar árbol», propuesta 08-12) y Comentarios (sólo con la 168)', () => {
    assert.match(page, /<AccountPageTabs\s+accountId=\{account\.id\}/);
    assert.match(page, /company=\{\{ name: account\.name, domain: account\.domain, countryCode: account\.country_code \}\}/);
    assert.match(tabs, /useCorporateTreeTab\(\{ accountId \}\)/);
    assert.match(tabs, /\{ id: ACCOUNT_TREE_TAB_ID, label: 'Árbol' \},/);
    assert.doesNotMatch(tabs, /treeVisible/);
    // Propuesta 09-12: además, el nombre de cada empresa del árbol abre su ficha encima.
    assert.match(tabs, /<CorporateTreeTabContent state=\{corporateTree\.state\} search=\{treeSearch\.search\} onOpenCompany=\{openTreeCompany\} \/>/);
    assert.match(tabs, /available \? \[\{ id: ACCOUNT_COMMENTS_TAB_ID, label: 'Comentarios', count: comments\?\.openAlertCount/);
    assert.match(tabs, /<RecordCommentsPanel target="account"/);
  });

  it('nada sale dos veces: Seguimiento sin Responsable y sin Notas; la franja sin Industria', () => {
    const seguimiento = page.slice(page.indexOf('title="Seguimiento"'), page.indexOf('</SurfaceCard>', page.indexOf('title="Seguimiento"')));
    assert.doesNotMatch(seguimiento, /label="Responsable"|Notas/);
    assert.match(page, /showTracking=\{false\}/);
    assert.doesNotMatch(page, /<DetailItem icon=\{Briefcase\} label="Industria">/);
  });

  it('las notas ya no mandan al menú «Editar empresa»', () => {
    assert.doesNotMatch(page, /Añádelas con «Editar empresa»/);
    assert.doesNotMatch(sheet, /Añádelas con «Editar empresa»/);
  });
});
