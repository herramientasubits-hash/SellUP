/**
 * Pedido de la dueña 04-12: «traer la transcripción y el audio y hacer un resumen de la reunión,
 * pero que no lleve a HubSpot, sino aquí en SellUp». Contrato RUNTIME de una llamada en la
 * actividad: la grabación se escucha en la ficha; la transcripción se lee al pedirla; el
 * resumen con IA sólo se genera al pulsar «Resumir con IA».
 */

import '../../settings/__tests__/jsdom-bootstrap';

import * as React from 'react';
import { describe, it, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

let render: (typeof import('@testing-library/react'))['render'];
let screen: (typeof import('@testing-library/react'))['screen'];
let fireEvent: (typeof import('@testing-library/react'))['fireEvent'];
let cleanup: (typeof import('@testing-library/react'))['cleanup'];
let HubSpotActivityTimelineItem: (typeof import('../hubspot-activity'))['HubSpotActivityTimelineItem'];

const h = React.createElement;
const requests: Array<{ url: string; method: string }> = [];
let transcriptResponse: unknown = { status: 'ok', utterances: [] };
let summaryResponse: unknown = { status: 'unavailable' };

const CALL = {
  id: '122717424402',
  kind: 'call' as const,
  title: 'Llamada con Acme',
  body: null,
  details: ['Saliente'],
  occurredAt: '2026-12-04T17:24:46Z',
  ownerId: '1',
  ownerName: 'Ana Ruiz',
  call: { summary: null, recordingUrl: 'https://api-na1.hubspot.com/recording/auth/1', hasTranscript: true },
};

before(async () => {
  (globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, method: init?.method ?? 'GET' });
    const payload = url.includes('call-summary') ? summaryResponse : transcriptResponse;
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  ({ render, screen, fireEvent, cleanup } = await import('@testing-library/react'));
  ({ HubSpotActivityTimelineItem } = await import('../hubspot-activity'));
});

beforeEach(() => {
  requests.length = 0;
});

afterEach(() => {
  cleanup();
});

const renderCall = () => render(h('ul', null, h(HubSpotActivityTimelineItem, { item: CALL, hubspotUrl: 'https://app.hubspot.com/contacts/1/record/0-2/9' })));

describe('Llamada de HubSpot en la ficha', () => {
  it('la grabación se escucha aquí y nada se pide a HubSpot hasta que alguien lo pide', () => {
    renderCall();
    const audio = document.querySelector('audio');
    assert.ok(audio, 'hay reproductor');
    assert.equal(audio?.getAttribute('src'), CALL.call.recordingUrl);
    assert.equal(audio?.getAttribute('preload'), 'none');
    assert.ok(screen.getByRole('button', { name: 'Ver transcripción' }));
    assert.ok(screen.getByRole('button', { name: /Resumir con IA/ }));
    assert.equal(requests.length, 0);
  });

  it('«Ver transcripción» la lee en SellUp, con quién habló y en qué minuto', async () => {
    transcriptResponse = {
      status: 'ok',
      utterances: [
        { speaker: 'Ana Ruiz', text: 'Hola, ¿cómo vas?', startMs: 2000 },
        { speaker: 'Carlos', text: 'Somos 200 personas', startMs: 65_000 },
      ],
    };
    renderCall();
    fireEvent.click(screen.getByRole('button', { name: 'Ver transcripción' }));
    assert.ok(await screen.findByText('Somos 200 personas'));
    assert.ok(screen.getByText('1:05'));
    assert.match(requests[0].url, /op=call-transcript&id=122717424402/);
    assert.equal(requests[0].method, 'GET');
  });

  it('sin el permiso de HubSpot lo explica y deja verla allá mientras tanto', async () => {
    transcriptResponse = { status: 'missing_scope' };
    renderCall();
    fireEvent.click(screen.getByRole('button', { name: 'Ver transcripción' }));
    assert.ok(await screen.findByText(/todavía no tiene permiso para leer transcripciones/));
    assert.ok(screen.getByRole('link', { name: /verla en HubSpot/ }));
  });

  it('«Resumir con IA» genera (POST) y muestra el resumen de la reunión', async () => {
    summaryResponse = {
      status: 'ok',
      cached: false,
      stored: {
        model: 'claude-x',
        generatedAt: '2026-12-04T18:00:00Z',
        summary: { overview: 'Quieren formar a 200 líderes.', keyPoints: ['200 personas'], nextSteps: ['Demo el lunes'], objections: ['Precio'] },
      },
    };
    renderCall();
    fireEvent.click(screen.getByRole('button', { name: /Resumir con IA/ }));
    assert.ok(await screen.findByText('Quieren formar a 200 líderes.'));
    assert.ok(screen.getByRole('region', { name: 'Resumen de la reunión con IA' }));
    assert.ok(screen.getByText('Demo el lunes'));
    assert.ok(screen.getByText('Precio'));
    const call = requests.find((r) => r.url.includes('call-summary'));
    assert.equal(call?.method, 'POST');
    assert.match(call?.url ?? '', /id=122717424402/);
  });

  it('sin presupuesto lo dice y no se queda cargando', async () => {
    summaryResponse = { status: 'no_budget' };
    renderCall();
    fireEvent.click(screen.getByRole('button', { name: /Resumir con IA/ }));
    assert.ok(await screen.findByText(/No queda presupuesto de IA este mes/));
    assert.ok(screen.getByRole('button', { name: /Intentar de nuevo/ }));
  });
});
