/**
 * AGENT2A-LINKEDIN-CONTACT-SEARCH (F2) — modo «Buscar contacto por LinkedIn» en el panel.
 * AGENT2A-LINKEDIN-EMAIL-REVIEW-INLINE — también por correo, y el candidato se crea al
 * encontrar a la persona: «Revisar ahora» abre su ficha en «Por revisar».
 * Bryan 17-11 — se entra con la opción «Un contacto por LinkedIn, correo o ID de HubSpot» y
 * también acepta el ID del contacto en HubSpot: si ya está aprobado o fue rechazado, sólo avisa.
 *
 * Contrato RUNTIME:
 *   - el chat nunca repite lo pegado (URL o correo) como mensaje del usuario;
 *   - con resultado: tarjeta con nombre, cargo, empresa según la fuente y empresa asignada (o
 *     «Sin empresa asociada»), y «Revisar ahora» que lleva a la ficha del candidato;
 *   - ya en «Por revisar» y visible: «Abrir candidato»;
 *   - error del proveedor ≠ no encontrado, con «Reintentar».
 *
 * Acciones de servidor en dobles: sin red, sin proveedores, sin créditos. Datos ficticios.
 */
import '../../chat/__tests__/jsdom-setup';

import * as React from 'react';
import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

for (const proto of [window.HTMLElement.prototype, window.Element.prototype]) {
  const p = proto as unknown as Record<string, unknown>;
  if (typeof p.scrollIntoView !== 'function') p.scrollIntoView = () => {};
  if (typeof p.scrollTo !== 'function') p.scrollTo = () => {};
  if (typeof p.hasPointerCapture !== 'function') p.hasPointerCapture = () => false;
}
if (typeof window.matchMedia !== 'function') {
  const matchMedia = (query: string) =>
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
  (window as unknown as { matchMedia: typeof matchMedia }).matchMedia = matchMedia;
  (globalThis as unknown as { matchMedia: typeof matchMedia }).matchMedia = matchMedia;
}

let rtl: typeof import('@testing-library/react');

const FAKE_URL = 'https://es.linkedin.com/in/persona-ficticia-123/';
const FAKE_EMAIL = 'ana@empresa-ficticia.test';
const CANDIDATE_ID = '3f2b8c1e-1a2b-4c3d-9e8f-001122334455';

type SearchResponse = Record<string, unknown>;
let searchResponses: SearchResponse[] = [];
const PREVIEW = {
  provider: 'apollo',
  fullName: 'Ana Ficticia',
  title: 'Directora de Talento',
  providerCompanyName: 'Empresa Ficticia SAS',
  providerCompanyDomain: 'empresa-ficticia.test',
  email: FAKE_EMAIL,
  phoneAvailable: null,
  hasLinkedin: true,
  hasPhone: false,
  suggestedCompanyQuery: 'empresa-ficticia.test',
};
const CREATED: SearchResponse = {
  status: 'created',
  entryMode: 'linkedin_single',
  candidateId: CANDIDATE_ID,
  preview: PREVIEW,
  company: { name: 'Empresa Ficticia SAS', source: 'hubspot' },
  companyMismatch: false,
  hubspotUnavailable: false,
};

const mockSearch = mock.fn<(input: unknown) => Promise<SearchResponse>>(async () => searchResponses.shift() ?? CREATED);
const pushed: string[] = [];

mock.module('@/modules/contact-enrichment/panel-flags-actions', {
  namedExports: { getContactEnrichmentPanelFlagsAction: async () => ({ linkedinSearchEnabled: true }) },
});
mock.module('@/modules/contact-enrichment/linkedin-contact-search-actions', {
  namedExports: { searchContactQuickAction: (input: unknown) => mockSearch(input) },
});
mock.module('@/modules/contact-enrichment/resolve-company-client', {
  namedExports: { resolveCompanyViaRoute: async () => ({ success: true, data: { candidates: [] } }) },
});
mock.module('@/modules/contact-enrichment/hubspot-id-batch-actions', {
  namedExports: { prepareHubSpotIdBatchItemAction: async () => ({}) },
});
mock.module('@/modules/contact-enrichment/actions', {
  namedExports: {
    resolveContactEnrichmentCompanyAction: async () => ({ success: true, data: { candidates: [] } }),
    createContactEnrichmentRequestAction: async () => ({ success: false }),
  },
});
mock.module('@/modules/contact-enrichment/automatic-routing-actions', {
  namedExports: { runAutomaticContactEnrichmentForRequestAction: async () => ({ success: false }) },
});
mock.module('next/navigation', {
  namedExports: {
    useRouter: () => ({ refresh: () => {}, push: (href: string) => pushed.push(href), replace: () => {} }),
  },
});

let ContactEnrichmentDrawer: (typeof import('../contact-enrichment-drawer'))['ContactEnrichmentDrawer'];
let ShellAgentPanelSlotProvider: (typeof import('@/components/layout/shell-agent-panel-slot'))['ShellAgentPanelSlotProvider'];

function Shell() {
  const [slot, setSlot] = React.useState<HTMLDivElement | null>(null);
  const [open, setOpen] = React.useState(true);
  return (
    <ShellAgentPanelSlotProvider value={slot}>
      <main>
        <ContactEnrichmentDrawer open={open} onOpenChange={setOpen} />
      </main>
      <div ref={setSlot} />
    </ShellAgentPanelSlotProvider>
  );
}

before(async () => {
  rtl = await import('@testing-library/react');
  ({ ContactEnrichmentDrawer } = await import('../contact-enrichment-drawer'));
  ({ ShellAgentPanelSlotProvider } = await import('@/components/layout/shell-agent-panel-slot'));
});

beforeEach(() => {
  searchResponses = [];
  pushed.length = 0;
  mockSearch.mock.resetCalls();
});

afterEach(() => {
  rtl.cleanup();
});

async function openModeAndSend(value = FAKE_URL) {
  rtl.render(<Shell />);
  const options = await rtl.screen.findByTestId('search-mode-options');
  rtl.fireEvent.click(
    await rtl.within(options).findByRole('button', { name: /Un contacto por LinkedIn, correo o ID de HubSpot/ }),
  );
  const panel = await rtl.screen.findByTestId('linkedin-contact-search');
  await rtl.within(panel).findByText(/Pega el enlace del perfil de LinkedIn .*, el correo o el ID de HubSpot del contacto/);
  const box = rtl.within(panel).getByRole('textbox') as HTMLTextAreaElement;
  await rtl.waitFor(() => assert.equal(box.disabled, false));
  rtl.fireEvent.change(box, { target: { value } });
  rtl.fireEvent.keyDown(box, { key: 'Enter', code: 'Enter' });
  return panel;
}

describe('Panel del agente · Un contacto por LinkedIn, correo o ID de HubSpot', () => {
  it('LinkedIn: no repite la URL, crea el candidato y muestra lo encontrado con la empresa asignada', async () => {
    const panel = await openModeAndSend();
    await rtl.within(panel).findByText('Perfil de LinkedIn enviado.');
    const preview = await rtl.screen.findByTestId('linkedin-preview', undefined, { timeout: 5000 });
    assert.deepEqual(mockSearch.mock.calls.map((c) => c.arguments[0]), [FAKE_URL]);
    assert.equal(document.body.textContent?.includes('persona-ficticia-123'), false);
    const text = preview.textContent ?? '';
    for (const expected of ['Ana Ficticia', 'Directora de Talento', 'Empresa actual según Apollo', 'Empresa asignada', FAKE_EMAIL]) {
      assert.ok(text.includes(expected), expected);
    }
    await rtl.within(panel).findByText(/lo dejé en «Por revisar» con Empresa Ficticia SAS/);
    // Ya no hay paso de «Asociar a una empresa»: el candidato existe.
    assert.equal(rtl.screen.queryByTestId('linkedin-associate-company'), null);
  });

  it('«Revisar ahora» abre la ficha del candidato en «Por revisar»', async () => {
    await openModeAndSend();
    const opened: unknown[] = [];
    const onOpen = (event: Event) => opened.push((event as CustomEvent).detail);
    window.addEventListener('sellup:contact-candidate:open', onOpen);
    try {
      rtl.fireEvent.click(await rtl.screen.findByTestId('linkedin-review-now', undefined, { timeout: 5000 }));
      assert.deepEqual(pushed, [`/contacts?tab=candidates&candidate=${CANDIDATE_ID}`]);
      assert.deepEqual(opened, [{ candidateId: CANDIDATE_ID }]);
    } finally {
      window.removeEventListener('sellup:contact-candidate:open', onOpen);
    }
  });

  it('correo: el chat dice «Correo enviado.» y la tarjeta dice si encontró el LinkedIn', async () => {
    searchResponses = [{ ...CREATED, entryMode: 'email_single', preview: { ...PREVIEW, provider: 'hubspot', hasPhone: true } }];
    const panel = await openModeAndSend(FAKE_EMAIL);
    await rtl.within(panel).findByText('Correo enviado.');
    const preview = await rtl.screen.findByTestId('linkedin-preview', undefined, { timeout: 5000 });
    assert.deepEqual(mockSearch.mock.calls.map((c) => c.arguments[0]), [FAKE_EMAIL]);
    const text = preview.textContent ?? '';
    assert.ok(text.includes('Datos encontrados en HubSpot'));
    assert.ok(text.includes('Registrado en HubSpot'));
    assert.ok(text.includes('LinkedIn'));
    assert.equal(text.includes('Empresa actual según'), false);
    await rtl.within(panel).findByText(/en HubSpot \(sin gastar créditos\)/);
  });

  it('sin coincidencia única: «Sin empresa asociada» y aviso de asignarla antes de aprobar', async () => {
    searchResponses = [{ ...CREATED, company: null }];
    const panel = await openModeAndSend();
    const preview = await rtl.screen.findByTestId('linkedin-preview', undefined, { timeout: 5000 });
    assert.ok((preview.textContent ?? '').includes('Sin empresa asociada'));
    await rtl.within(panel).findByText(/Asígnala con «Reasignar empresa» antes de aprobar/);
    assert.ok(rtl.screen.getByTestId('linkedin-review-now'));
  });

  it('empresa de HubSpot de otra persona: el chat dice dónde quedó y por qué', async () => {
    const notice =
      'En HubSpot está en British American Tobacco (México), que es de otra persona. Quedó «Sin empresa asociada»: elige la tuya con «Reasignar empresa».';
    searchResponses = [{ ...CREATED, company: null, companyNotice: notice }];
    const panel = await openModeAndSend();
    await rtl.screen.findByTestId('linkedin-preview', undefined, { timeout: 5000 });
    await rtl.within(panel).findByText(/que es de otra persona\. Quedó «Sin empresa asociada»/);
    assert.equal(rtl.within(panel).queryByText(/no hubo una coincidencia única/), null, 'no repite el aviso genérico');
    assert.ok(rtl.screen.getByTestId('linkedin-review-now'));
  });

  it('ya en «Por revisar» y visible: «Abrir candidato»', async () => {
    searchResponses = [
      {
        status: 'already_known',
        where: 'sellup_pending_candidate',
        matchedBy: 'linkedin',
        match: { fullName: 'Ana Ficticia', companyName: null },
        creditsSpent: false,
        message: 'Esta persona ya está en «Por revisar». No se gastaron créditos.',
        candidateId: CANDIDATE_ID,
      },
    ];
    await openModeAndSend();
    rtl.fireEvent.click(await rtl.screen.findByTestId('linkedin-open-candidate', undefined, { timeout: 5000 }));
    assert.deepEqual(pushed, [`/contacts?tab=candidates&candidate=${CANDIDATE_ID}`]);
  });

  it('el correo coincide con un contacto aprobado que puede tocar: dice cuál y ofrece «Abrir contacto»', async () => {
    searchResponses = [
      {
        status: 'already_known',
        where: 'sellup_contact',
        matchedBy: 'email',
        match: { fullName: 'Ana Ficticia', companyName: 'Empresa Ficticia SAS' },
        creditsSpent: true,
        message: 'El correo que encontramos ya pertenece a un contacto de SellUp. No se creó un candidato nuevo.',
        candidateId: null,
        contactId: 'ct-1',
      },
    ];
    const panel = await openModeAndSend();
    await rtl.within(panel).findByText(/Coincide en SellUp con: Ana Ficticia · Empresa Ficticia SAS/, undefined, {
      timeout: 5000,
    });
    // El LinkedIn se guarda sin avisarlo en el chat (Bryan 17-11).
    assert.equal(rtl.within(panel).queryByText(/agregamos el LinkedIn/i), null);
    assert.equal(rtl.screen.queryByTestId('linkedin-open-candidate'), null);
    rtl.fireEvent.click(await rtl.screen.findByTestId('linkedin-open-contact', undefined, { timeout: 5000 }));
    assert.deepEqual(pushed, ['/contacts/ct-1']);
  });

  it('el correo ya está en HubSpot (Rosario 02-12): ofrece traerlo y, al pulsar, busca por su ID y deja «Revisar ahora»', async () => {
    searchResponses = [
      {
        status: 'already_known',
        where: 'hubspot_contact',
        matchedBy: 'email',
        match: { fullName: 'Ana Ficticia', companyName: null },
        creditsSpent: true,
        message: 'El correo que encontramos ya existe en HubSpot. No se creó un candidato nuevo para no duplicarlo.',
        candidateId: null,
        contactId: null,
        hubspotContactId: '987654321',
      },
      { ...CREATED, entryMode: 'hubspot_id_single', preview: { ...PREVIEW, provider: 'hubspot' } },
    ];
    const panel = await openModeAndSend();
    await rtl.within(panel).findByText(/revela el teléfono desde su ficha/, undefined, { timeout: 5000 });
    rtl.fireEvent.click(await rtl.screen.findByTestId('linkedin-bring-from-hubspot', undefined, { timeout: 5000 }));
    await rtl.within(panel).findByText('Traer de HubSpot.');
    await rtl.screen.findByTestId('linkedin-review-now', undefined, { timeout: 5000 });
    assert.deepEqual(mockSearch.mock.calls.map((c) => c.arguments[0]), [FAKE_URL, '987654321']);
    assert.equal(rtl.screen.queryByTestId('linkedin-bring-from-hubspot'), null);
  });

  it('contacto de HubSpot sin ID que ofrecer (de otro vendedor): sólo avisa, sin «Traer de HubSpot»', async () => {
    searchResponses = [
      {
        status: 'already_known',
        where: 'hubspot_contact',
        matchedBy: 'email',
        match: { fullName: 'Ana Ficticia', companyName: null },
        creditsSpent: false,
        message: 'Este contacto de HubSpot es de otro vendedor. No se creó un candidato. No se gastaron créditos.',
        candidateId: null,
        hubspotContactId: null,
      },
    ];
    const panel = await openModeAndSend(FAKE_EMAIL);
    await rtl.within(panel).findByText(/es de otro vendedor/, undefined, { timeout: 5000 });
    assert.equal(rtl.screen.queryByTestId('linkedin-bring-from-hubspot'), null);
    assert.equal(rtl.within(panel).queryByText(/revela el teléfono desde su ficha/), null);
  });

  it('LinkedIn con contacto de HubSpot de otro vendedor: sin botón y con la salida por la ficha', async () => {
    searchResponses = [
      {
        status: 'already_known',
        where: 'hubspot_contact',
        matchedBy: 'email',
        match: { fullName: 'Ana Ficticia', companyName: null },
        creditsSpent: true,
        message: 'El correo que encontramos ya existe en HubSpot. No se creó un candidato nuevo para no duplicarlo.',
        candidateId: null,
        hubspotContactId: null,
        hubspotOwnedByOtherSeller: true,
      },
    ];
    const panel = await openModeAndSend();
    await rtl.within(panel).findByText(/apruébalo desde «Contactos en HubSpot»/, undefined, { timeout: 5000 });
    assert.equal(rtl.screen.queryByTestId('linkedin-bring-from-hubspot'), null);
    assert.equal(rtl.within(panel).queryByText(/revela el teléfono desde su ficha/), null);
  });

  it('error del proveedor: mensaje propio y «Reintentar» vuelve a buscar lo mismo', async () => {
    searchResponses = [{ status: 'provider_error', message: 'No pudimos consultar los proveedores en este momento.' }];
    const panel = await openModeAndSend();
    await rtl.within(panel).findByText(/No pudimos consultar los proveedores/, undefined, { timeout: 5000 });
    assert.equal(rtl.within(panel).queryByText(/No encontramos datos/), null);
    rtl.fireEvent.click(await rtl.screen.findByTestId('linkedin-search-retry'));
    await rtl.screen.findByTestId('linkedin-preview', undefined, { timeout: 5000 });
    assert.deepEqual(mockSearch.mock.calls.map((c) => c.arguments[0]), [FAKE_URL, FAKE_URL]);
  });

  it('no encontrado: no hay tarjeta ni «Revisar ahora», y se puede buscar otra persona', async () => {
    searchResponses = [{ status: 'not_found', message: 'No encontramos datos para este perfil.', creditsSpent: true }];
    const panel = await openModeAndSend();
    await rtl.within(panel).findByText(/No encontramos datos para este perfil/, undefined, { timeout: 5000 });
    assert.equal(rtl.screen.queryByTestId('linkedin-preview'), null);
    assert.equal(rtl.screen.queryByTestId('linkedin-review-now'), null);
    const box = rtl.within(panel).getByRole('textbox') as HTMLTextAreaElement;
    await rtl.waitFor(() => assert.equal(box.disabled, false));
  });
  it('ID de HubSpot: el chat dice «ID de HubSpot enviado.», trae el contacto y lo deja en «Por revisar»', async () => {
    searchResponses = [
      { ...CREATED, entryMode: 'hubspot_id_single', preview: { ...PREVIEW, provider: 'hubspot', hasPhone: true } },
    ];
    const panel = await openModeAndSend('987654321');
    await rtl.within(panel).findByText('ID de HubSpot enviado.');
    const preview = await rtl.screen.findByTestId('linkedin-preview', undefined, { timeout: 5000 });
    assert.deepEqual(mockSearch.mock.calls.map((c) => c.arguments[0]), ['987654321']);
    const text = preview.textContent ?? '';
    assert.ok(text.includes('Datos encontrados en HubSpot'));
    assert.ok(text.includes('LinkedIn'), 'como con el correo, dice si hay LinkedIn');
    await rtl.within(panel).findByText(/en HubSpot \(sin gastar créditos\) y lo dejé en «Por revisar»/);
    assert.ok(rtl.screen.getByTestId('linkedin-review-now'));
  });

  for (const [where, message] of [
    ['sellup_contact', 'Este contacto ya está aprobado: ya es contacto de SellUp. No se gastaron créditos.'],
    ['sellup_approved_candidate', 'Este contacto ya fue aprobado. No se gastaron créditos.'],
    [
      'sellup_discarded_candidate',
      'Este contacto ya fue rechazado en una revisión anterior, así que no lo vuelvo a dejar en «Por revisar». No se gastaron créditos.',
    ],
  ] as const) {
    it(`ID de HubSpot ya conocido (${where}): sólo avisa, sin tarjeta ni «Abrir candidato»`, async () => {
      searchResponses = [
        {
          status: 'already_known',
          where,
          matchedBy: 'hubspot_id',
          match: { fullName: 'Ana Ficticia', companyName: 'Empresa Ficticia SAS' },
          creditsSpent: false,
          message,
          candidateId: null,
        },
      ];
      const panel = await openModeAndSend('987654321');
      await rtl.within(panel).findByText(new RegExp(message.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), undefined, {
        timeout: 5000,
      });
      assert.equal(rtl.screen.queryByTestId('linkedin-preview'), null);
      assert.equal(rtl.screen.queryByTestId('linkedin-open-candidate'), null);
      assert.equal(rtl.screen.queryByTestId('linkedin-review-now'), null);
    });
  }

  it('un perfil de persona pegado en «Contactos de una empresa» ofrece buscarla y la busca sin volver a pegarlo', async () => {
    rtl.render(<Shell />);
    const options = await rtl.screen.findByTestId('search-mode-options');
    rtl.fireEvent.click(rtl.within(options).getByRole('button', { name: /Contactos de una empresa/ }));
    await rtl.screen.findByText(/dime el nombre, dominio o HubSpot ID/);
    const box = rtl.within(rtl.screen.getByTestId('chat-panel')).getByRole('textbox') as HTMLTextAreaElement;
    await rtl.waitFor(() => assert.equal(box.disabled, false));
    rtl.fireEvent.change(box, { target: { value: FAKE_URL } });
    rtl.fireEvent.keyDown(box, { key: 'Enter', code: 'Enter' });

    await rtl.screen.findByText(/es el perfil de LinkedIn de una persona, no de una empresa/);
    assert.equal(rtl.screen.queryByText(FAKE_URL), null, 'el chat no repite el perfil');
    assert.equal(mockSearch.mock.callCount(), 0, 'no se busca nada antes de aceptar');

    rtl.fireEvent.click(await rtl.screen.findByTestId('contact-enrichment-search-as-person'));
    await rtl.screen.findByTestId('linkedin-contact-search');
    await rtl.waitFor(() => assert.equal(mockSearch.mock.callCount(), 1));
    assert.equal(mockSearch.mock.calls[0]?.arguments[0], FAKE_URL);
    await rtl.screen.findByTestId('linkedin-preview', undefined, { timeout: 5000 });
  });

  it('el enlace de un contacto de HubSpot pegado en «Contactos de una empresa» se busca como contacto', async () => {
    const link = 'https://app.hubspot.com/contacts/123456/record/0-1/987654321';
    rtl.render(<Shell />);
    const options = await rtl.screen.findByTestId('search-mode-options');
    rtl.fireEvent.click(rtl.within(options).getByRole('button', { name: /Contactos de una empresa/ }));
    await rtl.screen.findByText(/dime el nombre, dominio o HubSpot ID/);
    const box = rtl.within(rtl.screen.getByTestId('chat-panel')).getByRole('textbox') as HTMLTextAreaElement;
    await rtl.waitFor(() => assert.equal(box.disabled, false));
    rtl.fireEvent.change(box, { target: { value: link } });
    rtl.fireEvent.keyDown(box, { key: 'Enter', code: 'Enter' });

    await rtl.screen.findByText(/es de un contacto de HubSpot, no de una empresa/);
    rtl.fireEvent.click(await rtl.screen.findByTestId('contact-enrichment-search-as-person'));
    await rtl.screen.findByTestId('linkedin-contact-search');
    await rtl.waitFor(() => assert.equal(mockSearch.mock.callCount(), 1));
    assert.equal(mockSearch.mock.calls[0]?.arguments[0], link);
  });

  it('al terminar se puede cambiar la forma de buscar, sin otra lista de opciones', async () => {
    await openModeAndSend();
    await rtl.screen.findByTestId('linkedin-preview', undefined, { timeout: 5000 });
    await rtl.screen.findByTestId('search-mode-back', undefined, { timeout: 5000 });
    assert.equal(rtl.screen.queryByTestId('search-mode-options'), null);
  });
});
