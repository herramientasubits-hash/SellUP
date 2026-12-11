// Lecturas de HubSpot con `fetch` falso: páginas, propiedad por etiqueta y fallos.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readLlamatonHubSpotOwners, readLlamatonStatusFilter, searchLlamatonCompanies } from '../llamaton-hubspot.server';

type Call = { url: string; method: string; body: unknown };

function fakeFetch(handler: (call: Call) => { status?: number; body: unknown }): { fetchFn: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const call = { url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    const { status = 200, body } = handler(call);
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { fetchFn, calls };
}

const FILTER = { propertyName: 'enrichment_status', propertyLabel: 'Enrichment status', value: 'envio', valueLabel: 'Envío SellUp' };

describe('llamatón · lecturas de HubSpot', () => {
  it('busca con el filtro EQ y recorre todas las páginas', async () => {
    const { fetchFn, calls } = fakeFetch((call) => {
      const after = (call.body as { after?: string }).after;
      return after
        ? { body: { results: [{ id: '2', properties: { name: 'Dos', website: 'https://www.dos.com/x', num_associated_contacts: '0' } }] } }
        : { body: { results: [{ id: '1', properties: { name: 'Uno', domain: 'UNO.com', hubspot_owner_id: '7', num_associated_contacts: '4' } }], paging: { next: { after: 'p2' } } } };
    });
    const result = await searchLlamatonCompanies('tok', FILTER, { fetchFn });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.companies, [
      { hubspotCompanyId: '1', name: 'Uno', domain: 'uno.com', hubspotOwnerId: '7', associatedContacts: 4 },
      { hubspotCompanyId: '2', name: 'Dos', domain: 'dos.com', hubspotOwnerId: null, associatedContacts: 0 },
    ]);
    assert.equal(result.truncated, false);
    assert.deepEqual((calls[0]!.body as { filterGroups: unknown }).filterGroups, [
      { filters: [{ propertyName: 'enrichment_status', operator: 'EQ', value: 'envio' }] },
    ]);
    assert.ok(calls.every((c) => c.method === 'POST' && c.url.endsWith('/crm/v3/objects/companies/search')));
  });

  it('con tope, avisa que quedó cortado', async () => {
    const { fetchFn } = fakeFetch(() => ({ body: { results: [{ id: '1', properties: {} }, { id: '2', properties: {} }], paging: { next: { after: 'x' } } } }));
    const result = await searchLlamatonCompanies('tok', FILTER, { fetchFn, maxCompanies: 2 });
    assert.equal(result.ok && result.truncated, true);
  });

  it('la búsqueda caída vuelve como fallo, no como lista vacía', async () => {
    const { fetchFn } = fakeFetch(() => ({ status: 403, body: {} }));
    const result = await searchLlamatonCompanies('tok', FILTER, { fetchFn });
    assert.deepEqual(result, { ok: false, failure: { stage: 'search', httpStatus: 403, message: null } });
  });

  it('propiedad con otro nombre interno: la encuentra por la etiqueta', async () => {
    const { fetchFn } = fakeFetch((call) => {
      if (call.url.includes('/properties/companies/enrichment_status')) return { status: 404, body: {} };
      return {
        body: {
          results: [
            { name: 'estado_enriquecimiento', label: 'Enrichment status', type: 'enumeration', options: [{ label: 'Envío SellUp', value: 'v1' }] },
          ],
        },
      };
    });
    const result = await readLlamatonStatusFilter('tok', { fetchFn });
    assert.deepEqual(result, {
      ok: true,
      filter: { propertyName: 'estado_enriquecimiento', propertyLabel: 'Enrichment status', value: 'v1', valueLabel: 'Envío SellUp' },
    });
  });

  it('dueños activos y desactivados con su correo', async () => {
    const { fetchFn } = fakeFetch((call) =>
      call.url.includes('archived=true')
        ? { body: { results: [{ id: 9, firstName: 'Ex', lastName: 'Dueño', email: 'ex@ubits.co' }] } }
        : { body: { results: [{ id: 7, firstName: 'Ana', lastName: 'G', email: 'ana@ubits.co' }] } },
    );
    const result = await readLlamatonHubSpotOwners('tok', { fetchFn });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.owners.get('7'), { id: '7', name: 'Ana G', email: 'ana@ubits.co', archived: false });
    assert.deepEqual(result.owners.get('9'), { id: '9', name: 'Ex Dueño', email: 'ex@ubits.co', archived: true });
  });
});
