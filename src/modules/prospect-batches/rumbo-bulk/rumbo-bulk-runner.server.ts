import 'server-only';
import { createClient } from '@/lib/supabase/server';
import { isAgent1CorporateTreeSearchEnabled, isAgent1SupplierSearchEnabled } from '@/lib/feature-flags.server';
import { enrichHubSpotCompanyFromReference } from '@/modules/accounts/hubspot-enrichment-request-actions';
import { executeProspectWizardGenerationAction } from '@/modules/prospect-batches/chat-wizard-execution';
import type { WizardExecutionActionResult } from '@/modules/prospect-batches/chat-wizard-execution/wizard-execution-types';
import { resolveCompetitorReferenceAction } from '@/modules/prospect-batches/competitor-search/actions';
import type { CompetitorReferenceCard } from '@/modules/prospect-batches/competitor-search/competitor-reference';
import { stampBatchReferenceCompany } from '@/modules/prospect-batches/reference-company/reference-company-link.server';
import { parseCorporateTreeRequest } from '@/server/prospect-batches/corporate-tree/corporate-tree-run';
import { executeCorporateTreeRun } from '@/server/prospect-batches/corporate-tree/corporate-tree-execute.server';
import {
  itemCountryCodes,
  type ResolvedBulkCompany,
  type RumboBulkAnswers,
} from './rumbo-bulk-core';
import { resolveBulkReferenceRow } from './rumbo-bulk-resolve.server';

/**
 * Sección 5 — cada empresa del lote corre LA MISMA corrida que «para una empresa»
 * (mismo motor, mismas compuertas, árbol guardado de 30 días). No se toca la lógica
 * de ningún agente.
 *
 * Por fases, cada una en su propio paso (una corrida vive hasta 300 s):
 *   1. `resolve` — búsqueda interna por ID y nombre; en Competidores y Proveedores,
 *      además, la ficha de referencia (sin confirmarla, D6) con su industria y país.
 *   2. una corrida por país (Competidores con países fijos: hasta 3) o una sola.
 * Lo hecho queda en `result`: un reintento sigue desde la fase que falló.
 *
 * Corre con la sesión de quien lanzó el lote (la de su navegador o la prestada del
 * servidor): sus permisos, su alcance y su presupuesto, como siempre.
 */

export interface RumboBulkLeg {
  countryCode: string | null;
  status: 'pending' | 'done' | 'failed';
  batchId: string | null;
  candidateCount: number | null;
  message: string | null;
}

export interface RumboBulkItemResult {
  /** Ficha de referencia (Competidores / Proveedores), armada una sola vez. */
  card?: CompetitorReferenceCard | null;
  legs?: RumboBulkLeg[];
  /** Enriquecer: la cuenta y lo que pasó. */
  accountId?: string | null;
  summary?: string | null;
}

export interface RumboBulkItemState {
  id: string;
  runId: string;
  inputHubSpotId: string | null;
  inputName: string | null;
  resolved: ResolvedBulkCompany | null;
  result: RumboBulkItemResult | null;
  clientRequestId: string;
}

/** Lo que el paso deja escrito en la fila. */
export type RumboBulkStepOutcome =
  | { status: 'pending' | 'done'; resolved: ResolvedBulkCompany | null; result: RumboBulkItemResult; batchIds: string[]; note: string | null }
  | { status: 'failed' | 'not_found'; resolved: ResolvedBulkCompany | null; result: RumboBulkItemResult | null; batchIds: string[]; error: string; note: string | null };

function batchIdsOf(result: RumboBulkItemResult | null): string[] {
  return [...new Set((result?.legs ?? []).map((leg) => leg.batchId).filter((id): id is string => !!id))];
}

function failed(state: RumboBulkItemState, error: string, result: RumboBulkItemResult | null = state.result): RumboBulkStepOutcome {
  return { status: 'failed', resolved: state.resolved, result, batchIds: batchIdsOf(result), error, note: state.resolved?.note ?? null };
}

function legOutcome(result: WizardExecutionActionResult): Pick<RumboBulkLeg, 'status' | 'batchId' | 'candidateCount' | 'message'> {
  if (result.ok) {
    return {
      status: 'done',
      batchId: result.batchId,
      candidateCount:
        typeof result.reviewableCandidateCount === 'number'
          ? result.reviewableCandidateCount
          : typeof result.candidateCount === 'number'
            ? result.candidateCount
            : null,
      message: null,
    };
  }
  return {
    status: 'failed',
    batchId: result.freeContribution?.batchId ?? null,
    candidateCount: null,
    message: result.message ?? 'No fue posible completar la búsqueda.',
  };
}

/** Fase 1 — resolver la empresa (y su ficha) y planear las corridas. */
async function resolvePhase(state: RumboBulkItemState, answers: RumboBulkAnswers): Promise<RumboBulkStepOutcome> {
  const resolution = await resolveBulkReferenceRow({ hubspotId: state.inputHubSpotId, name: state.inputName });
  if (!resolution.ok) {
    return { status: 'not_found', resolved: null, result: null, batchIds: [], error: resolution.message, note: null };
  }
  const company = resolution.company;
  const next: RumboBulkItemState = { ...state, resolved: company };

  switch (answers.mode) {
    case 'hubspot_enrichment': {
      if (!company.hubspotId) {
        return { status: 'not_found', resolved: company, result: null, batchIds: [], error: 'No está en HubSpot.', note: company.note };
      }
      return { status: 'pending', resolved: company, result: { legs: [emptyLeg(null)] }, batchIds: [], note: company.note };
    }
    case 'corporate_tree':
      return { status: 'pending', resolved: company, result: { legs: [emptyLeg(null)] }, batchIds: [], note: company.note };
    case 'competitors':
    case 'suppliers': {
      // D6 — la ficha de referencia se arma sola (sin confirmarla). Por la web si se
      // conoce: es la identidad más estable; si no, por el nombre.
      const query = company.domains[0] ?? company.name;
      const card = await resolveCompetitorReferenceAction({ query }).catch(() => null);
      if (!card || !card.ok) {
        return failed(next, card && !card.ok ? card.message : 'No pude armar la ficha de esta empresa.', null);
      }
      const reference = { ...card.reference, name: company.name };
      const countries = itemCountryCodes(answers, company.countryCode ?? reference.countryCode ?? reference.homeCountryCode ?? null);
      if (countries.length === 0) {
        return failed(next, 'No sé en qué país está esta empresa. Vuelve a lanzarla con países fijos.', { card: reference });
      }
      if (!reference.industryId) {
        return failed(next, 'No pude saber la industria de esta empresa.', { card: reference });
      }
      return {
        status: 'pending',
        resolved: company,
        result: { card: reference, legs: countries.map((code) => emptyLeg(code)) },
        batchIds: [],
        note: company.note,
      };
    }
  }
}

function emptyLeg(countryCode: string | null): RumboBulkLeg {
  return { countryCode, status: 'pending', batchId: null, candidateCount: null, message: null };
}

/** Fase 2 — la siguiente corrida pendiente (o fallida, en un reintento). */
async function runNextLeg(
  state: RumboBulkItemState & { resolved: ResolvedBulkCompany; result: RumboBulkItemResult },
  answers: RumboBulkAnswers,
  context: { runId: string; internalUserId: string; actionStartedAtMs: number },
): Promise<RumboBulkStepOutcome> {
  const legs = [...(state.result.legs ?? [])];
  const index = legs.findIndex((leg) => leg.status !== 'done');
  if (index === -1) {
    return { status: 'done', resolved: state.resolved, result: state.result, batchIds: batchIdsOf(state.result), note: state.resolved.note };
  }
  const company = state.resolved;
  const leg = legs[index];
  // Una corrida, una identidad: la primera usa la de la fila; las demás derivan la suya.
  const clientRequestId = index === 0 ? state.clientRequestId : crypto.randomUUID();
  const referenceInput = {
    name: company.name,
    domains: company.domains,
    accountId: company.accountId,
    hubspotCompanyId: company.hubspotId,
    aliases: company.aliases,
  };

  let outcome: Pick<RumboBulkLeg, 'status' | 'batchId' | 'candidateCount' | 'message'>;
  let extra: Partial<RumboBulkItemResult> = {};
  switch (answers.mode) {
    case 'corporate_tree': {
      if (!isAgent1CorporateTreeSearchEnabled()) {
        outcome = { status: 'failed', batchId: null, candidateCount: null, message: 'La búsqueda en árbol todavía no está activada.' };
        break;
      }
      const parsed = parseCorporateTreeRequest({
        clientRequestId,
        rootName: company.name,
        rootWebsite: company.domains[0] ?? null,
        rootCountryCode: company.countryCode,
        rootAccountId: company.accountId,
        branches: answers.branches,
        countryCodes: answers.countryCodes,
        aliases: company.aliases,
      });
      if (!parsed.ok) {
        outcome = { status: 'failed', batchId: null, candidateCount: null, message: 'No pude armar la búsqueda en árbol de esta empresa.' };
        break;
      }
      outcome = legOutcome(
        await executeCorporateTreeRun({
          request: parsed.request,
          supabase: await createClient(),
          internalUserId: context.internalUserId,
          actionStartedAtMs: context.actionStartedAtMs,
        }),
      );
      break;
    }
    case 'competitors': {
      const card = state.result.card;
      if (!card || !card.industryId || !leg.countryCode) {
        outcome = { status: 'failed', batchId: null, candidateCount: null, message: 'Falta la ficha de esta empresa.' };
        break;
      }
      outcome = legOutcome(
        await executeProspectWizardGenerationAction({
          countryCode: leg.countryCode,
          industryId: card.industryId,
          subindustryIds: [],
          additionalCriteriaRaw: answers.additionalCriteriaRaw,
          catalogVersion: answers.catalogVersion,
          clientRequestId,
          searchMode: 'competitors',
          referenceCompany: {
            name: card.name,
            domain: card.domain,
            description: card.description,
            accountId: card.accountId,
            ...(card.keywords && card.keywords.length > 0 ? { keywords: [...card.keywords] } : {}),
            ...(card.countryCode ? { homeCountryCode: card.countryCode } : {}),
          },
        }),
      );
      break;
    }
    case 'suppliers': {
      const card = state.result.card;
      if (!isAgent1SupplierSearchEnabled()) {
        outcome = { status: 'failed', batchId: null, candidateCount: null, message: 'La búsqueda de proveedores todavía no está activada.' };
        break;
      }
      if (!card || !card.industryId || !leg.countryCode) {
        outcome = { status: 'failed', batchId: null, candidateCount: null, message: 'Falta la ficha de esta empresa.' };
        break;
      }
      outcome = legOutcome(
        await executeProspectWizardGenerationAction({
          countryCode: leg.countryCode,
          industryId: card.industryId,
          subindustryIds: [],
          additionalCriteriaRaw: null,
          catalogVersion: answers.catalogVersion,
          clientRequestId,
          searchMode: 'suppliers',
          referenceCompanyName: company.name,
        }),
      );
      break;
    }
    case 'hubspot_enrichment': {
      const enriched = company.hubspotId
        ? await enrichHubSpotCompanyFromReference(company.hubspotId).catch(() => null)
        : null;
      if (enriched && enriched.success) {
        outcome = { status: 'done', batchId: null, candidateCount: null, message: null };
        extra = { accountId: enriched.accountId, summary: enriched.summary.message };
      } else {
        outcome = {
          status: 'failed',
          batchId: null,
          candidateCount: null,
          message: enriched && !enriched.success ? enriched.error : 'No pude enriquecer la empresa.',
        };
      }
      break;
    }
  }

  legs[index] = { ...leg, ...outcome };
  const result: RumboBulkItemResult = { ...state.result, ...extra, legs };
  // Sección 8 — lo encontrado queda enlazado a la empresa (y al grupo por lotes).
  if (outcome.batchId) {
    await stampBatchReferenceCompany(outcome.batchId, referenceInput, { bulkParentId: context.runId });
  }
  if (outcome.status === 'failed') return failed({ ...state, result }, outcome.message ?? 'No fue posible completar la búsqueda.', result);
  const remaining = legs.some((l) => l.status !== 'done');
  return {
    status: remaining ? 'pending' : 'done',
    resolved: company,
    result,
    batchIds: batchIdsOf(result),
    note: company.note,
  };
}

/** Un paso de una fila: su fase siguiente. Nunca lanza. */
export async function runRumboBulkItemStep(
  state: RumboBulkItemState,
  answers: RumboBulkAnswers,
  context: { runId: string; internalUserId: string; actionStartedAtMs: number },
): Promise<RumboBulkStepOutcome> {
  try {
    if (!state.resolved || !state.result?.legs) {
      // Competidores / Proveedores fallidos en la ficha: un reintento vuelve a armarla.
      return await resolvePhase(state, answers);
    }
    return await runNextLeg({ ...state, resolved: state.resolved, result: state.result }, answers, context);
  } catch (error) {
    console.error('[rumbo-bulk] paso fallido', state.id, error instanceof Error ? error.message : error);
    return failed(state, 'No fue posible completar la búsqueda de esta empresa.');
  }
}
