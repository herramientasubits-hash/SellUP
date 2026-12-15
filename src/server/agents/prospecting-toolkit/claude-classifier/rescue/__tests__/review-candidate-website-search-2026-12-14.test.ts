/**
 * Dueña 14-12 — «Claude no puede completar el enriquecimiento de esas empresas como lo
 * haría en la búsqueda». Las importadas llegan sin web y el completado de Claude no las
 * miraba. Ahora Claude busca la web primero y sigue el completado. Puro: cero E/S.
 *
 * Correr: node --import tsx --test <este archivo>
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { needsCandidateRescue, rescueBatchWithClaude, type RescueBatchDeps } from '../rescue-batch';
import {
  candidateAsDomainSearchRow,
  candidateClaimedWebsiteHint,
  candidateWebsiteSearchPending,
  isUncompletedImport,
  restoreRescueMarker,
} from '../candidate-website-search';
import type { ClassifiableCandidateRow } from '../../classification-metadata';
import type { CandidateRescuePatch } from '../rescue-patch';
import type { CompanyClassificationResult } from '../../types';

const NOW = Date.parse('2026-12-14T23:00:00.000Z');
const AT = '2026-12-14T23:00:00.000Z';
const MODEL = 'claude-haiku-4-5-20251001';
const USAGE = { inputTokens: 1000, outputTokens: 200, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, webSearchRequests: 1, webFetchRequests: 0 };

/** Fila real del lote EC 2fec329c (importación pegada, sin web, tamaño oficial 1.161). */
function imported(overrides: Partial<ClassifiableCandidateRow> = {}): ClassifiableCandidateRow {
  return {
    id: 'c-ec-1',
    industry_id: null,
    industry: null,
    source_primary: 'external_import',
    name: 'CORPORACION FAVORITA C.A.',
    website: null,
    domain: null,
    country_code: 'EC',
    country: 'Ecuador',
    status: 'needs_review',
    metadata: {
      import: { origen: 'external_import' },
      icp_size_gate: { decision: 'pass', threshold: 200, size_status: 'estimated_above_threshold', source: 'official_registry_workers' },
    },
    tax_identifier: '1790016919001',
    employee_count: null,
    company_size: null,
    ...overrides,
  };
}

function classified(company: { candidateId: string }): CompanyClassificationResult {
  return {
    candidateId: company.candidateId,
    outcome: 'classified',
    sector: {
      industryId: 'retail',
      industryName: 'Retail',
      subindustryId: null,
      subindustryName: null,
      matchesCurrentIndustry: true,
      quote: 'Supermercados en todo el Ecuador',
      sourceUrl: 'https://corporacionfavorita.com/',
      confidence: 0.9,
      verification: 'quote_verified',
    },
    employeeRange: { min: 1001, max: 5000, label: '1001-5000', confidence: 0.8, sourceUrl: 'https://corporacionfavorita.com/', quote: 'Más de 1.000 colaboradores', verification: 'quote_verified' },
    rejected: [],
    isOperatingCompany: true,
    pageFinalUrl: 'https://corporacionfavorita.com/',
    usage: { model: MODEL, ...USAGE, estimatedCostUsd: 0.035, pricingSource: 'table' },
    errorCode: null,
    durationMs: 1000,
  } as unknown as CompanyClassificationResult;
}

const FOUND = {
  found: true as const,
  website: 'https://corporacionfavorita.com',
  domain: 'corporacionfavorita.com',
  verification: 'linkedin_cross_link' as const,
  inSearchResults: true,
  usage: { model: MODEL, ...USAGE, estimatedCostUsd: 0.027, pricingSource: 'table' as const },
};

function fakeDeps(rows: ClassifiableCandidateRow[], overrides: Partial<RescueBatchDeps> = {}) {
  const state = new Map(rows.map((r) => [r.id, { ...r }]));
  const patches: Array<{ id: string; patch: CandidateRescuePatch }> = [];
  const classifiedCompanies: Array<{ websiteOrDomain: string | null }> = [];
  const searches: unknown[] = [];
  const rechecked: string[] = [];
  const logs: Array<{ operation_key: string; metadata?: Record<string, unknown> }> = [];
  const deps: RescueBatchDeps = {
    resolveActiveModel: async () => ({ model: MODEL, apiKey: 'test-key' }),
    checkQuota: async () => ({ allowed: true }),
    loadCatalog: async () => [{ industryId: 'retail', industryName: 'Retail', industryDescription: null, subindustries: [] }],
    loadReviewCandidates: async () => [...state.values()],
    loadDispositions: async () => [],
    loadBatchIndustryId: async () => null,
    classify: async (company) => (classifiedCompanies.push(company), classified(company)),
    logUsage: async (input) => (logs.push(input as never), true),
    patchCandidate: async (id, build) => {
      const current = state.get(id)!;
      const patch = build(current.metadata);
      if (!patch) return false;
      patches.push({ id, patch });
      state.set(id, {
        ...current,
        metadata: patch.metadata,
        ...(patch.website ? { website: patch.website } : {}),
        ...(patch.domain ? { domain: patch.domain } : {}),
      });
      return true;
    },
    patchDispositionEvidence: async () => false,
    admitDisposition: async () => null,
    claimIdentities: async () => undefined,
    recheckCandidateDuplicates: async (id) => void rechecked.push(id),
    domainSearch: {
      findWebsite: async (input) => (searches.push(input), FOUND),
      checkDuplicate: async () => ({ status: 'new_candidate', summary: 'Nueva' }),
    },
    nowIso: () => AT,
    nowMs: () => NOW,
    ...overrides,
  };
  return { deps, state, patches, classifiedCompanies, searches, rechecked, logs };
}

describe('¿qué candidatas sin web entran?', () => {
  it('una importada sin web entra sólo si hay buscador de web', () => {
    assert.equal(needsCandidateRescue(imported(), NOW), false);
    assert.equal(needsCandidateRescue(imported(), NOW, { canSearchWebsite: true }), true);
  });

  it('una importada CON web también entra aunque el registro oficial ya midiera el tamaño', () => {
    assert.equal(isUncompletedImport(imported()), true);
    assert.equal(needsCandidateRescue(imported({ website: 'https://x.com', domain: 'x.com' }), NOW), true);
  });

  it('una importada que Claude ya completó no se vuelve a pagar', () => {
    const done = imported({ metadata: { ...imported().metadata, claude_classification: { outcome: 'classified' } } });
    assert.equal(isUncompletedImport(done), false);
  });

  it('las de búsquedas sin web siguen igual (no se buscan por esta regla)', () => {
    assert.equal(isUncompletedImport(imported({ source_primary: 'apollo' })), false);
  });

  it('un «no encontrado» final no se repite; un error pasajero sí, hasta 3 intentos', () => {
    assert.equal(candidateWebsiteSearchPending(null), true);
    assert.equal(candidateWebsiteSearchPending({ claude_domain_search: { found: false, attempts: 1, reason: 'no_candidate' } }), false);
    assert.equal(candidateWebsiteSearchPending({ claude_domain_search: { found: false, attempts: 1, retryable: true } }), true);
    assert.equal(candidateWebsiteSearchPending({ claude_domain_search: { found: false, attempts: 3, retryable: true } }), false);
    assert.equal(candidateWebsiteSearchPending({ claude_domain_search: { found: true } }), false);
  });

  it('restoreRescueMarker deja la marca anterior (o ninguna)', () => {
    assert.deepEqual(restoreRescueMarker({ a: 1, claude_rescue: { decision: 'in_progress' } }, {}), { a: 1 });
    assert.deepEqual(
      restoreRescueMarker({ claude_rescue: { decision: 'in_progress' } }, { claude_rescue: { decision: 'retryable' } }),
      { claude_rescue: { decision: 'retryable' } },
    );
  });
});

describe('rescate de una importada sin web', () => {
  it('encuentra la web, la guarda, revisa duplicados y completa con Claude', async () => {
    const f = fakeDeps([imported()]);
    const s = await rescueBatchWithClaude({ batchId: 'b-ec', triggeredBy: 'u1', includeUnassessed: true }, f.deps);
    assert.ok(s.ok);
    assert.equal(f.searches.length, 1);
    const after = f.state.get('c-ec-1')!;
    assert.equal(after.website, 'https://corporacionfavorita.com');
    assert.equal(after.domain, 'corporacionfavorita.com');
    assert.equal((after.metadata?.claude_domain_search as { found: boolean }).found, true);
    assert.ok(after.metadata?.claude_classification, 'Claude completó la empresa');
    assert.deepEqual(f.rechecked, ['c-ec-1']);
    assert.equal(f.classifiedCompanies[0].websiteOrDomain, 'https://corporacionfavorita.com');
    assert.deepEqual(f.logs.map((l) => l.operation_key), ['company_domain_search', 'company_classification']);
    assert.equal(f.logs[0].metadata?.for_review_candidate, true);
    assert.ok(s.ok && Math.abs(s.estimatedCostUsd - 0.062) < 1e-9);
  });

  it('sin web encontrada queda en revisión como estaba, anotado y sin clasificar', async () => {
    const f = fakeDeps([imported()], {
      domainSearch: {
        findWebsite: async () => ({ found: false, reason: 'no_candidate', usage: FOUND.usage }),
        checkDuplicate: async () => ({ status: 'new_candidate', summary: 'Nueva' }),
      },
    });
    const s = await rescueBatchWithClaude({ batchId: 'b-ec', triggeredBy: 'u1' }, f.deps);
    assert.ok(s.ok && s.candidatesUnchanged === 1);
    const after = f.state.get('c-ec-1')!;
    assert.equal(after.status, 'needs_review');
    assert.equal(after.website, null);
    assert.equal(f.classifiedCompanies.length, 0);
    assert.equal(after.metadata?.claude_rescue, undefined, 'sin marca «en proceso» colgada');
    assert.equal((after.metadata?.claude_domain_search as { for_review_candidate: boolean }).for_review_candidate, true);
    assert.equal(needsCandidateRescue(after, NOW + 3_600_000, { canSearchWebsite: true }), false, 'no se vuelve a pagar');
  });

  it('un error pasajero queda para reintentar', async () => {
    const f = fakeDeps([imported()], {
      domainSearch: {
        findWebsite: async () => ({ found: false, reason: 'model_error', errorCode: 'rate_limited', usage: null }),
        checkDuplicate: async () => ({ status: 'new_candidate', summary: 'Nueva' }),
      },
    });
    await rescueBatchWithClaude({ batchId: 'b-ec', triggeredBy: 'u1' }, f.deps);
    const after = f.state.get('c-ec-1')!;
    assert.equal(needsCandidateRescue(after, NOW + 3_600_000, { canSearchWebsite: true }), true);
  });

  it('una web .gob de OTRA entidad no se guarda', async () => {
    const f = fakeDeps([imported({ name: 'BANCO DEL PACIFICO S.A.' })], {
      domainSearch: {
        findWebsite: async () => ({ ...FOUND, website: 'https://www.sri.gob.ec', domain: 'sri.gob.ec' }),
        checkDuplicate: async () => ({ status: 'new_candidate', summary: 'Nueva' }),
      },
    });
    await rescueBatchWithClaude({ batchId: 'b-ec', triggeredBy: 'u1' }, f.deps);
    const after = f.state.get('c-ec-1')!;
    assert.equal(after.website, null);
    assert.equal(f.classifiedCompanies.length, 0);
  });

  it('respeta el tope de búsquedas de web del lote', async () => {
    const rows = [imported(), imported({ id: 'c-ec-2', name: 'PRONACA' }), imported({ id: 'c-ec-3', name: 'DIFARE' })];
    const f = fakeDeps(rows);
    const s = await rescueBatchWithClaude({ batchId: 'b-ec', triggeredBy: 'u1', maxDomainSearches: 2 }, f.deps);
    assert.equal(f.searches.length, 2);
    assert.ok(s.ok && s.dispositionsSearchCapped === 1);
    const capped = [...f.state.values()].find((r) => !r.website)!;
    assert.equal(capped.metadata?.claude_rescue, undefined, 'la que no se buscó queda libre para la próxima vuelta');
  });

  it('sin buscador de web (bandera apagada) no se toca ninguna importada sin web', async () => {
    const f = fakeDeps([imported()], { domainSearch: undefined });
    await rescueBatchWithClaude({ batchId: 'b-ec', triggeredBy: 'u1' }, f.deps);
    assert.equal(f.patches.length, 0);
  });
});

describe('Dueña 14-12 «súbelo» — tope de una importación crece con su tamaño', async () => {
  const { importRescueCaps, isImportBatchMetadata, IMPORT_RESCUE_MAX_COST_USD, IMPORT_RESCUE_MAX_CONTINUATIONS } = await import(
    '../import-rescue-caps'
  );
  const { decideRescueContinuation, parseRescueContinuationRequest } = await import('../rescue-chain');
  const BASE = { costUsd: 5, domainSearches: 40 };

  it('~US$0,08 por empresa, nunca menos que el de siempre ni más de US$60', () => {
    assert.deepEqual(importRescueCaps(10, BASE), { costUsd: 5, domainSearches: 40 });
    assert.deepEqual(importRescueCaps(380, BASE), { costUsd: 30.4, domainSearches: 380 });
    assert.equal(importRescueCaps(5000, BASE).costUsd, IMPORT_RESCUE_MAX_COST_USD);
    assert.deepEqual(importRescueCaps(Number.NaN, BASE), BASE);
  });

  it('sólo los lotes de «Importar prospectos» (también búsqueda por nombre)', () => {
    assert.equal(isImportBatchMetadata({ import_type: 'paste' }), true);
    assert.equal(isImportBatchMetadata({ import_type: 'name_search' }), true);
    assert.equal(isImportBatchMetadata({ claude_company_search: true }), false);
    assert.equal(isImportBatchMetadata(null), false);
  });

  it('el rescate usa el tope de la importación y lo informa', async () => {
    const rows = [imported(), imported({ id: 'c-ec-2', name: 'PRONACA' })];
    const f = fakeDeps(rows, {
      loadBatchImportCaps: async () => ({ costUsd: 30, domainSearches: 1 }),
      loadBatchRescueSpentUsd: async () => 6,
    });
    const s = await rescueBatchWithClaude({ batchId: 'b-ec', triggeredBy: 'u1' }, f.deps);
    assert.ok(s.ok);
    assert.equal(s.batchCostCapUsd, 30);
    assert.equal(s.batchBudgetReached, undefined, 'US$6 gastados ya no frenan una importación con tope de US$30');
    assert.equal(f.searches.length, 1, 'y el tope de búsquedas de web es el de la importación');
  });

  it('una búsqueda normal sigue con su tope de US$5', async () => {
    const f = fakeDeps([imported()], { loadBatchImportCaps: async () => null, loadBatchRescueSpentUsd: async () => 6 });
    const s = await rescueBatchWithClaude({ batchId: 'b-x', triggeredBy: 'u1' }, f.deps);
    assert.ok(s.ok && s.batchBudgetReached === true && s.batchCostCapUsd === undefined);
  });

  it('la cadena de vueltas deja seguir a una importación pasado US$5 y 4 vueltas', () => {
    const base = {
      ok: true as const, candidatesCompleted: 20, candidatesDiscarded: 0, candidatesUnchanged: 0, dispositionsAdmitted: 0,
      dispositionsKept: 0, reassigned: 0, failed: 0, remaining: 100, estimatedCostUsd: 2,
    };
    assert.deepEqual(decideRescueContinuation({ summary: { ...base, batchCostCapUsd: 30 }, continuationsDone: 6, spentUsd: 12 }), {
      continue: true,
      nextContinuation: 7,
    });
    assert.equal(decideRescueContinuation({ summary: { ...base, batchCostCapUsd: 30 }, continuationsDone: 6, spentUsd: 30 }).continue, false);
    assert.equal(
      decideRescueContinuation({ summary: { ...base, batchCostCapUsd: 30 }, continuationsDone: IMPORT_RESCUE_MAX_CONTINUATIONS, spentUsd: 1 }).continue,
      false,
    );
    assert.equal(decideRescueContinuation({ summary: base, continuationsDone: 4, spentUsd: 1 }).continue, false, 'búsqueda: 4 vueltas');
    assert.ok(parseRescueContinuationRequest({ batchId: '0ef658fd-8842-4df7-bf8b-f2b4a7dc9c48', continuation: 7, spentUsd: 12 }));
  });
});

describe('Dueña 14-12 «mejorar lo de encontrarlas» — web propuesta que no se pudo comprobar', () => {
  const miss = (reason: string, claimedUrl: string) =>
    ({ found: false, reason, claimedUrl, usage: null }) as never;
  const hintFor = (name: string, reason: string, url: string) =>
    candidateClaimedWebsiteHint(candidateAsDomainSearchRow(imported({ name })), miss(reason, url));

  it('la página no abrió y el dominio lleva el nombre ⇒ pista (casos reales de Prod 14-12)', () => {
    assert.deepEqual(hintFor('COMPANIA AZUCARERA VALDEZ SA', 'page_unreachable', 'https://www.azucareravaldez.com'), {
      website: 'https://azucareravaldez.com',
      domain: 'azucareravaldez.com',
      verification: 'unverified_hint',
    });
    assert.equal(
      hintFor('ECUAQUIMICA ECUATORIANA DE PRODUCTOS QUIMICOS CA', 'page_unreachable', 'https://www.ecuaquimica.com.ec')?.domain,
      'ecuaquimica.com.ec',
    );
  });

  it('abrió sin confirmar identidad: el dominio es su palabra distintiva; la web del grupo no', () => {
    assert.equal(hintFor('EXPORTADORA LANGOSMAR SA', 'identity_not_confirmed', 'www.langosmar.com')?.domain, 'langosmar.com');
    // La web del grupo (Toni) no es la de la distribuidora.
    assert.equal(hintFor('DISTRIBUIDORA IMPORTADORA DIPOR S.A.', 'identity_not_confirmed', 'www.tonicorp.com'), null);
  });

  it('nunca si redirige a otro sitio, si es gobierno, una red social u otra entidad pública', () => {
    assert.equal(hintFor('Swissotel', 'redirected_offsite', 'https://www.swissotel.com/hotels/quito/'), null);
    assert.equal(hintFor('Fondo Nacional de Garantias SA', 'page_unreachable', 'https://www.fng.gov.co'), null);
    assert.equal(hintFor('EXPORTADORA LANGOSMAR SA', 'page_unreachable', 'https://www.facebook.com/langosmar'), null);
    assert.equal(hintFor('EXPORTADORA LANGOSMAR SA', 'no_candidate', 'https://www.langosmar.com'), null);
  });

  it('el rescate guarda la pista, revisa duplicados y completa con Claude', async () => {
    const f = fakeDeps([imported({ name: 'COMPANIA AZUCARERA VALDEZ SA' })], {
      domainSearch: {
        findWebsite: async () => ({ found: false, reason: 'page_unreachable', claimedUrl: 'https://www.azucareravaldez.com', usage: FOUND.usage }),
        checkDuplicate: async () => ({ status: 'new_candidate', summary: 'Nueva' }),
      },
    });
    const s = await rescueBatchWithClaude({ batchId: 'b-ec', triggeredBy: 'u1' }, f.deps);
    assert.ok(s.ok);
    const after = f.state.get('c-ec-1')!;
    assert.equal(after.website, 'https://azucareravaldez.com');
    assert.equal((after.metadata?.claude_domain_search as { verification: string }).verification, 'unverified_hint');
    assert.deepEqual(f.rechecked, ['c-ec-1']);
    assert.equal(f.classifiedCompanies[0].websiteOrDomain, 'https://azucareravaldez.com');
  });

  it('una web propuesta sin el nombre sigue quedando sin web', async () => {
    const f = fakeDeps([imported({ name: 'DISTRIBUIDORA IMPORTADORA DIPOR S.A.' })], {
      domainSearch: {
        findWebsite: async () => ({ found: false, reason: 'identity_not_confirmed', claimedUrl: 'https://www.tonicorp.com', usage: FOUND.usage }),
        checkDuplicate: async () => ({ status: 'new_candidate', summary: 'Nueva' }),
      },
    });
    await rescueBatchWithClaude({ batchId: 'b-ec', triggeredBy: 'u1' }, f.deps);
    assert.equal(f.state.get('c-ec-1')!.website, null);
    assert.equal(f.classifiedCompanies.length, 0);
  });
});
