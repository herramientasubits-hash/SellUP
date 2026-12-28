/**
 * AGENT2A D1 — Búsqueda por lotes con ID de HubSpot: núcleo puro.
 *
 * Parseo de la entrada (espacios, comas, repetidos, 1–10 IDs) y el recorrido por
 * empresa: resolver por ID → request → la búsqueda de una empresa sola (Bryan 04-11). Dobles en memoria:
 * sin Supabase, sin HubSpot, sin proveedores.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  HUBSPOT_ID_BATCH_MAX_IDS,
  parseHubSpotIdBatchInput,
  buildHubSpotIdBatchNotice,
  pickCandidateForHubSpotId,
  prepareHubSpotIdBatchItem,
  processHubSpotIdBatchItem,
  runHubSpotIdBatch,
  summarizeHubSpotIdBatch,
  type HubSpotIdBatchItemDeps,
  type HubSpotIdBatchPrepareDeps,
} from '../hubspot-id-batch-core';
import type { CompanyCandidate, CompanyResolutionResult } from '../types';
import type { RunAutomaticContactEnrichmentForRequestResult } from '../automatic-routing-action-core';

// ── Parseo ────────────────────────────────────────────────────────────────────

describe('parseHubSpotIdBatchInput', () => {
  it('quita todos los espacios y separa por comas (ejemplo del enunciado)', () => {
    const parsed = parseHubSpotIdBatchInput(' 65498491, 65498497 ,\n984654 ');
    assert.deepEqual(parsed, { ok: true, ids: ['65498491', '65498497', '984654'], duplicatesRemoved: 0 });
  });

  it('un ID por fila (columna pegada de Excel) sin comas → cada fila es un ID', () => {
    const parsed = parseHubSpotIdBatchInput('65498491\n65498497\r\n984654\n');
    assert.deepEqual(parsed, { ok: true, ids: ['65498491', '65498497', '984654'], duplicatesRemoved: 0 });
  });

  it('espacios, tabulaciones y punto y coma también separan', () => {
    const parsed = parseHubSpotIdBatchInput('111 222\t333;444');
    assert.deepEqual(parsed, { ok: true, ids: ['111', '222', '333', '444'], duplicatesRemoved: 0 });
  });

  it('acepta 1 solo ID', () => {
    const parsed = parseHubSpotIdBatchInput('984654');
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.ok && parsed.ids, ['984654']);
  });

  it('ignora comas sobrantes y tramos vacíos', () => {
    const parsed = parseHubSpotIdBatchInput(',111,,222,');
    assert.deepEqual(parsed, { ok: true, ids: ['111', '222'], duplicatesRemoved: 0 });
  });

  it('busca cada ID repetido una sola vez y conserva el orden', () => {
    const parsed = parseHubSpotIdBatchInput('222,111,222,111');
    assert.deepEqual(parsed, { ok: true, ids: ['222', '111'], duplicatesRemoved: 2 });
  });

  it('vacío o solo comas/espacios → empty', () => {
    assert.deepEqual(parseHubSpotIdBatchInput(''), { ok: false, reason: 'empty' });
    assert.deepEqual(parseHubSpotIdBatchInput(' , ,  '), { ok: false, reason: 'empty' });
  });

  it('rechaza lo que no sea solo dígitos (sin buscar nada)', () => {
    const parsed = parseHubSpotIdBatchInput('123,abc,45-6,abc');
    assert.deepEqual(parsed, { ok: false, reason: 'invalid', invalid: ['abc', '45-6'] });
  });

  it('el máximo es 10 IDs distintos', () => {
    assert.equal(HUBSPOT_ID_BATCH_MAX_IDS, 10);
    const ten = Array.from({ length: 10 }, (_, i) => String(1000 + i)).join(',');
    assert.equal(parseHubSpotIdBatchInput(ten).ok, true);

    const eleven = Array.from({ length: 11 }, (_, i) => String(1000 + i)).join(',');
    assert.deepEqual(parseHubSpotIdBatchInput(eleven), { ok: false, reason: 'too_many', count: 11 });
  });

  it('11 IDs con un repetido son 10 distintos: se aceptan', () => {
    const ids = Array.from({ length: 10 }, (_, i) => String(1000 + i));
    const parsed = parseHubSpotIdBatchInput([...ids, ids[0]].join(','));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.ok && parsed.duplicatesRemoved, 1);
  });
});

// ── Dobles ────────────────────────────────────────────────────────────────────

function resolution(candidates: CompanyCandidate[], skippedHubSpot = false): CompanyResolutionResult {
  return {
    resolved: candidates.length > 0,
    singleMatch: candidates.length === 1,
    candidates,
    selected: candidates.length === 1 ? candidates[0] : undefined,
    skippedHubSpot,
  };
}

function routing(
  overrides: Partial<RunAutomaticContactEnrichmentForRequestResult> = {},
): RunAutomaticContactEnrichmentForRequestResult {
  return {
    success: true,
    status: 'no_fallback_needed',
    automaticRoutingEnabled: true,
    fallbackExecuted: false,
    attempt1AttemptId: 'att-1',
    attempt2AttemptId: null,
    blockedReason: null,
    reusedExistingCandidates: 0,
    providerCandidatesCreated: { apollo: 3, lusha: null },
    failedProviders: [],
    ...overrides,
  } as RunAutomaticContactEnrichmentForRequestResult;
}

const HUBSPOT_ACME: CompanyCandidate = {
  source: 'hubspot',
  hubspotCompanyId: '65498491',
  name: 'Acme SAS',
  domain: 'acme.co',
  country: 'Colombia',
  countryCode: 'CO',
  matchConfidence: 1,
};

interface Harness {
  resolveCompany: HubSpotIdBatchPrepareDeps['resolveCompany'];
  createRequest: HubSpotIdBatchPrepareDeps['createRequest'];
  loadRequestAccountId: HubSpotIdBatchPrepareDeps['loadRequestAccountId'];
  /** La búsqueda por la ruta (en el panel, el registro de búsquedas en segundo plano). */
  search: HubSpotIdBatchItemDeps['search'];
}

function makeDeps(overrides: Partial<Harness> = {}) {
  const calls: string[] = [];
  const h: Harness = {
    resolveCompany: async (id) => {
      calls.push(`resolve:${id}`);
      return resolution([HUBSPOT_ACME]);
    },
    createRequest: async (candidate) => {
      calls.push(`request:${candidate.name}`);
      return { success: true, requestId: 'req-1' };
    },
    loadRequestAccountId: async (requestId) => {
      calls.push(`account:${requestId}`);
      return 'acc-1';
    },
    search: async (prepared) => {
      calls.push(`search:${prepared.requestId}`);
      return { ok: true, result: routing({ previousPendingReviewCandidates: 2 }) };
    },
    ...overrides,
  };
  const deps: HubSpotIdBatchItemDeps = {
    prepare: (id) =>
      prepareHubSpotIdBatchItem(id, {
        resolveCompany: h.resolveCompany,
        createRequest: h.createRequest,
        loadRequestAccountId: h.loadRequestAccountId,
      }),
    search: (prepared) => h.search(prepared),
  };
  return { deps, calls };
}

// ── Recorrido por empresa ─────────────────────────────────────────────────────

describe('países elegidos para el lote (28-12)', () => {
  it('cada empresa va con el suyo más los elegidos, en el pedido y en la búsqueda', async () => {
    const seen: string[][] = [];
    const prepared = await prepareHubSpotIdBatchItem(
      '65498491',
      {
        resolveCompany: async () => resolution([HUBSPOT_ACME]),
        createRequest: async (_candidate, searchCountryCodes) => {
          seen.push(searchCountryCodes);
          return { success: true, requestId: 'req-1' };
        },
        loadRequestAccountId: async () => 'acc-1',
      },
      ['COMPANY', 'MX'],
    );
    assert.deepEqual(seen, [['CO', 'MX']]);
    assert.deepEqual(prepared.status === 'ready' && prepared.searchCountryCodes, ['CO', 'MX']);
  });
});

describe('processHubSpotIdBatchItem — el mismo camino que una empresa sola', () => {
  it('empresa encontrada: prepara (resolver + request) y busca por la ruta; trae aprobados y por aprobar', async () => {
    const { deps, calls } = makeDeps({
      search: async (prepared) => {
        calls.push(`search:${prepared.requestId}:${prepared.accountId}:${prepared.name}`);
        return {
          ok: true,
          result: routing({
            providerCandidatesCreated: { apollo: 3, lusha: 2 },
            hubspotFirstCandidates: 3,
            hubspotAutoApprovedContacts: 1,
            previousPendingReviewCandidates: 2,
            approvedContactsTotal: 6,
          }),
        };
      },
    });
    const result = await processHubSpotIdBatchItem('65498491', deps);

    assert.deepEqual(calls, ['resolve:65498491', 'request:Acme SAS', 'account:req-1', 'search:req-1:acc-1:Acme SAS']);
    assert.deepEqual(result, {
      hubspotCompanyId: '65498491',
      status: 'processed',
      name: 'Acme SAS',
      country: 'Colombia',
      accountId: 'acc-1',
      approvedContacts: 6,
      approvedNow: 1,
      // 2 de HubSpot por aprobar + 3 de Apollo + 2 de Lusha
      contactsFound: 7,
      previousPendingContacts: 2,
      routingDisabled: false,
      errorMessage: null,
    });
  });

  it('ID inexistente en SellUp y HubSpot: se salta sin crear request ni gastar créditos', async () => {
    const { deps, calls } = makeDeps({
      resolveCompany: async (id) => {
        calls.push(`resolve:${id}`);
        return resolution([]);
      },
    });
    const result = await processHubSpotIdBatchItem('999999999999', deps);
    assert.equal(result.status, 'not_found');
    assert.deepEqual(calls, ['resolve:999999999999']);
  });

  it('HubSpot caído no se confunde con «no existe»: queda como error', async () => {
    const { deps, calls } = makeDeps({
      resolveCompany: async () => resolution([], true),
    });
    const result = await processHubSpotIdBatchItem('65498491', deps);
    assert.equal(result.status, 'error');
    assert.match(result.errorMessage ?? '', /HubSpot/);
    assert.ok(!calls.some((c) => c.startsWith('request:')));
  });

  it('si la request no se crea, no se busca y se informa el motivo', async () => {
    const { deps, calls } = makeDeps({
      createRequest: async () => ({ success: false, error: 'Ya hay un enriquecimiento en curso' }),
    });
    const result = await processHubSpotIdBatchItem('65498491', deps);
    assert.equal(result.status, 'error');
    assert.equal(result.name, 'Acme SAS');
    assert.equal(result.errorMessage, 'Ya hay un enriquecimiento en curso');
    assert.ok(!calls.some((c) => c.startsWith('search:')));
  });

  it('búsqueda bloqueada → error con el motivo, conservando el nombre', async () => {
    const { deps } = makeDeps({
      search: async () => ({ ok: true, result: routing({ success: false, blockedReason: 'budget_exceeded' }) }),
    });
    const result = await processHubSpotIdBatchItem('65498491', deps);
    assert.equal(result.status, 'error');
    assert.equal(result.errorMessage, 'budget_exceeded');
    assert.equal(result.name, 'Acme SAS');
  });

  it('la ruta no respondió (conexión perdida): error con su mensaje', async () => {
    const { deps } = makeDeps({ search: async () => ({ ok: false, message: 'Perdimos la conexión' }) });
    const result = await processHubSpotIdBatchItem('65498491', deps);
    assert.equal(result.status, 'error');
    assert.equal(result.errorMessage, 'Perdimos la conexión');
  });

  it('búsqueda automática apagada: se marca, 0 contactos', async () => {
    const { deps } = makeDeps({
      search: async () => ({
        ok: true,
        result: routing({ automaticRoutingEnabled: false, providerCandidatesCreated: { apollo: null, lusha: null } }),
      }),
    });
    const result = await processHubSpotIdBatchItem('65498491', deps);
    assert.equal(result.status, 'processed');
    assert.equal(result.routingDisabled, true);
    assert.equal(result.contactsFound, 0);
  });

  it('una excepción inesperada no tumba el lote: fila error', async () => {
    const { deps } = makeDeps({
      resolveCompany: async () => {
        throw new Error('boom');
      },
    });
    const result = await processHubSpotIdBatchItem('65498491', deps);
    assert.equal(result.status, 'error');
    assert.equal(result.errorMessage, 'boom');
  });

  it('el país cae al código ISO si es lo único que hay', async () => {
    const { deps } = makeDeps({
      resolveCompany: async () =>
        resolution([{ ...HUBSPOT_ACME, source: 'sellup', sellupAccountId: 'acc-9', country: null, countryCode: 'MX' }]),
      loadRequestAccountId: async () => null,
    });
    const result = await processHubSpotIdBatchItem('65498491', deps);
    assert.equal(result.country, 'MX');
    assert.equal(result.accountId, 'acc-9');
  });
});

describe('pickCandidateForHubSpotId', () => {
  it('prefiere la cuenta de SellUp vinculada al ID', () => {
    const sellup: CompanyCandidate = { ...HUBSPOT_ACME, source: 'sellup', sellupAccountId: 'acc-1' };
    assert.equal(pickCandidateForHubSpotId('65498491', resolution([HUBSPOT_ACME, sellup])), sellup);
  });

  it('ignora candidatos con otro ID', () => {
    assert.equal(
      pickCandidateForHubSpotId('1', resolution([{ ...HUBSPOT_ACME, hubspotCompanyId: '2' }])),
      null,
    );
  });
});

describe('summarizeHubSpotIdBatch y el aviso único del lote', () => {
  it('separa procesadas, no encontradas y errores, y suma las cifras', async () => {
    const { deps } = makeDeps();
    const ok = await processHubSpotIdBatchItem('65498491', deps);
    const summary = summarizeHubSpotIdBatch([
      ok,
      { ...ok, hubspotCompanyId: '777', status: 'not_found', name: null, contactsFound: 0, previousPendingContacts: 0 },
      { ...ok, hubspotCompanyId: '888', status: 'error', errorMessage: 'x' },
    ]);
    assert.equal(summary.processed.length, 1);
    assert.deepEqual(summary.notFoundIds, ['777']);
    assert.equal(summary.errors.length, 1);
    assert.deepEqual(summary.counts, { approvedTotal: 0, approvedNow: 0, foundForReview: 3, previousPending: 2 });
  });

  it('el aviso suma las empresas con las dos líneas de siempre', () => {
    const row = {
      hubspotCompanyId: '1', status: 'processed' as const, name: 'A', country: null, accountId: 'a',
      approvedContacts: 5, approvedNow: 1, contactsFound: 2, previousPendingContacts: 3,
      routingDisabled: false, errorMessage: null,
    };
    const notice = buildHubSpotIdBatchNotice([row, { ...row, hubspotCompanyId: '2', approvedNow: 0 }], false);
    assert.equal(notice.title, 'Lote terminado · 2 empresas');
    assert.equal(
      notice.description,
      '10 contactos aprobados | 1 contacto nuevo\n10 contactos por aprobar | 4 encontrados, 6 de ejecuciones anteriores',
    );
    assert.equal(notice.review, true);
    assert.equal(notice.kind, 'success');
  });

  it('el aviso de un lote sin empresas existentes no ofrece revisar', () => {
    const notice = buildHubSpotIdBatchNotice(
      [{
        hubspotCompanyId: '9', status: 'not_found', name: null, country: null, accountId: null,
        approvedContacts: 0, approvedNow: 0, contactsFound: 0, previousPendingContacts: 0,
        routingDisabled: false, errorMessage: null,
      }],
      false,
    );
    assert.equal(notice.review, false);
    assert.equal(notice.kind, 'info');
  });
});

// ── F1 · Cancelar el lote desde «Nueva conversación» ──────────────────────────

describe('runHubSpotIdBatch (cancelación)', () => {
  it('cancelar un lote de 3 IDs durante el primero: el 2 y el 3 no llaman a Apollo ni a Lusha', async () => {
    let cancelled = false;
    const { deps, calls } = makeDeps({
      resolveCompany: async (id) => {
        calls.push(`resolve:${id}`);
        return resolution([{ ...HUBSPOT_ACME, hubspotCompanyId: id }]);
      },
      search: async (prepared) => {
        calls.push(`search:${prepared.requestId}`);
        // El usuario pulsa «Nueva conversación» mientras la PRIMERA empresa está buscando.
        cancelled = true;
        return { ok: true, result: routing() };
      },
    });
    const outcome = await runHubSpotIdBatch(['111', '222', '333'], {
      runItem: (id) => processHubSpotIdBatchItem(id, deps),
      isCancelled: () => cancelled,
    });

    // La empresa en curso termina: su resultado se conserva.
    assert.equal(outcome.results.length, 1);
    assert.equal(outcome.results[0].hubspotCompanyId, '111');
    assert.equal(outcome.cancelled, true);
    assert.deepEqual(outcome.notStartedIds, ['222', '333']);
    // La búsqueda (único camino a Apollo y Lusha) corrió UNA vez: sólo para la primera.
    assert.equal(calls.filter((c) => c.startsWith('search:')).length, 1);
    assert.equal(calls.filter((c) => c.startsWith('resolve:')).length, 1);
    assert.ok(!calls.some((c) => c.includes('222') || c.includes('333')));
  });

  it('sin cancelar recorre todos los IDs en orden y no queda nada sin iniciar', async () => {
    const started: string[] = [];
    const outcome = await runHubSpotIdBatch(['1', '2', '3'], {
      runItem: async (id) => ({ ...(await processHubSpotIdBatchItem('65498491', makeDeps().deps)), hubspotCompanyId: id }),
      isCancelled: () => false,
      onItemStart: ({ hubspotCompanyId }) => started.push(hubspotCompanyId),
    });
    assert.deepEqual(started, ['1', '2', '3']);
    assert.equal(outcome.cancelled, false);
    assert.deepEqual(outcome.notStartedIds, []);
  });

  it('cancelado durante la ÚLTIMA empresa: no quedó nada sin iniciar, se reporta como terminado', async () => {
    let cancelled = false;
    const outcome = await runHubSpotIdBatch(['1', '2'], {
      runItem: async (id) => {
        if (id === '2') cancelled = true;
        return { ...(await processHubSpotIdBatchItem('65498491', makeDeps().deps)), hubspotCompanyId: id };
      },
      isCancelled: () => cancelled,
    });
    assert.equal(outcome.cancelled, false);
    assert.equal(outcome.results.length, 2);
  });

  it('un runItem que lanza deja la empresa como error y sigue', async () => {
    const outcome = await runHubSpotIdBatch(['1', '2'], {
      runItem: async (id) => {
        if (id === '1') throw new Error('boom');
        return { ...(await processHubSpotIdBatchItem('65498491', makeDeps().deps)), hubspotCompanyId: id };
      },
      isCancelled: () => false,
    });
    assert.deepEqual(outcome.results.map((r) => r.status), ['error', 'processed']);
  });
});
