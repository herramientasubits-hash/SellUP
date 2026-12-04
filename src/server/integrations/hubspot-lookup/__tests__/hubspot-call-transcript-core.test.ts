/**
 * Pedido de la dueña 04-12 — transcripción y audio de las llamadas en SellUp (núcleo puro).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  HUBSPOT_TRANSCRIPT_MAX_UTTERANCES,
  mapHubSpotActivity,
  mapHubSpotTranscript,
  transcriptPlainText,
} from '../hubspot-lookup-core';

describe('transcripción de una llamada', () => {
  it('trae hablante, texto y minuto desde el inicio; descarta lo vacío', () => {
    const rows = mapHubSpotTranscript({
      transcriptUtterances: [
        { speaker: { name: 'Ana Ruiz' }, text: ' Hola, ¿cómo vas? ', startTimeMillis: 1980 },
        { speaker: { name: '' , email: 'cliente@acme.co' }, text: 'Bien, gracias', startTimeMillis: 4000 },
        { speaker: { name: 'Ana Ruiz' }, text: '   ', startTimeMillis: 5000 },
        { speaker: null, text: 'Sin nadie', startTimeMillis: 'x' },
      ],
    });
    assert.deepEqual(rows, [
      { speaker: 'Ana Ruiz', text: 'Hola, ¿cómo vas?', startMs: 1980 },
      { speaker: 'cliente@acme.co', text: 'Bien, gracias', startMs: 4000 },
      { speaker: 'Sin nombre', text: 'Sin nadie', startMs: null },
    ]);
  });

  it('si HubSpot da marcas de tiempo absolutas, cuenta desde la primera intervención', () => {
    const t0 = Date.UTC(2026, 11, 4, 15, 0, 0);
    const rows = mapHubSpotTranscript({
      transcriptUtterances: [
        { speaker: { name: 'A' }, text: 'uno', startTimeMillis: t0 },
        { speaker: { name: 'B' }, text: 'dos', startTimeMillis: t0 + 65_000 },
      ],
    });
    assert.deepEqual(rows.map((r) => r.startMs), [0, 65_000]);
  });

  it('sin intervenciones o con basura devuelve una lista vacía', () => {
    assert.deepEqual(mapHubSpotTranscript(null), []);
    assert.deepEqual(mapHubSpotTranscript({}), []);
    assert.deepEqual(mapHubSpotTranscript({ transcriptUtterances: 'no' }), []);
  });

  it('tiene un tope de intervenciones', () => {
    const many = Array.from({ length: HUBSPOT_TRANSCRIPT_MAX_UTTERANCES + 10 }, (_, i) => ({ speaker: { name: 'A' }, text: `t${i}`, startTimeMillis: i }));
    assert.equal(mapHubSpotTranscript({ transcriptUtterances: many }).length, HUBSPOT_TRANSCRIPT_MAX_UTTERANCES);
  });

  it('el texto plano va «Nombre: lo que dijo», una línea por intervención', () => {
    assert.equal(
      transcriptPlainText([
        { speaker: 'Ana', text: 'Hola', startMs: 0 },
        { speaker: 'Luis', text: 'Qué tal', startMs: 1000 },
      ]),
      'Ana: Hola\nLuis: Qué tal',
    );
  });
});

describe('llamada en la actividad', () => {
  it('sin resumen de la llamada usa el resumen de IA de HubSpot', () => {
    const item = mapHubSpotActivity('call', '1', { hs_ai_summary: 'Hablaron de licencias', hs_call_has_transcript: 'true' });
    assert.equal(item.call?.summary, 'Hablaron de licencias');
    assert.equal(item.call?.hasTranscript, true);
  });

  it('el resumen de la llamada manda sobre el de IA', () => {
    const item = mapHubSpotActivity('call', '1', { hs_call_summary: 'Propio', hs_ai_summary: 'IA' });
    assert.equal(item.call?.summary, 'Propio');
  });

  it('la grabación sólo se acepta por https', () => {
    assert.equal(mapHubSpotActivity('call', '1', { hs_call_recording_url: 'http://x.co/a.mp3' }).call?.recordingUrl, null);
    assert.equal(
      mapHubSpotActivity('call', '1', { hs_call_recording_url: 'https://api-na1.hubspot.com/recording/1' }).call?.recordingUrl,
      'https://api-na1.hubspot.com/recording/1',
    );
  });
});
